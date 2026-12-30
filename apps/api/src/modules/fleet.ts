import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { need } from '../auth.js';
import { cached } from '../cache.js';
import { one, rows, tx } from '../db.js';
import { audit, conflict, id, notFound, text } from '../http.js';
import { tracking } from '../tracking-client.js';

export const NewVehicle = z.object({
  plate: z.string().trim().toUpperCase().regex(/^[A-Z0-9 -]{4,15}$/, 'Use 4 to 15 letters, numbers, spaces or dashes'),
  type: z.enum(['bike', 'van', 'truck']),
  capacityKg: z.number().int().positive().max(20_000),
});
export const NewDriver = z.object({
  name: text(100),
  email: z.email().toLowerCase(),
  password: z.string().min(8, 'Use at least 8 characters').max(72),
  licenceNo: text(30),
  phone: z.string().trim().regex(/^\+?[0-9 ]{8,15}$/, 'Enter a valid phone number'),
});
export const Duty = z.object({ available: z.boolean() });
export const NewJob = z.object({ vehicleId: id, title: text(120), dueOn: z.iso.date() });
export const JobStep = z.object({ status: z.enum(['in_shop', 'done']) });

const openTrip = (column: string) => `EXISTS (SELECT 1 FROM trips t WHERE t.${column} AND t.status IN ('planned','active')) AS on_trip`;

export const fleetRouter = Router()
  .get('/warehouses', need(), async (_req, res) => { res.json({ data: await rows('SELECT * FROM warehouses ORDER BY name') }); })
  .get('/customers', need('dispatcher'), async (_req, res) => {
    res.json({ data: await rows(`SELECT id, name FROM users WHERE role = 'customer' AND active ORDER BY name`) });
  })
  .get('/vehicles', need('dispatcher', 'admin'), async (_req, res) => {
    res.json({ data: await rows(`SELECT v.*, ${openTrip('vehicle_id = v.id')} FROM vehicles v ORDER BY plate`) });
  })
  .post('/vehicles', need('admin'), async (req, res) => {
    const b = NewVehicle.parse(req.body);
    const v = await one('INSERT INTO vehicles (plate, type, capacity_kg) VALUES ($1,$2,$3) ON CONFLICT (plate) DO NOTHING RETURNING *', [b.plate, b.type, b.capacityKg]);
    if (!v) throw conflict('A vehicle with this number already exists');
    await audit(req, 'vehicle.create', v.id);
    res.status(201).json(v);
  })
  .get('/drivers', need('dispatcher', 'admin'), async (_req, res) => {
    res.json({
      data: await rows(`SELECT d.id, d.licence_no, d.phone, d.available, u.name, u.email, ${openTrip('driver_id = d.id')}
        FROM drivers d JOIN users u ON u.id = d.user_id WHERE u.active ORDER BY u.name`),
    });
  })
  .post('/drivers', need('admin'), async (req, res) => {
    const b = NewDriver.parse(req.body);
    const hash = await bcrypt.hash(b.password, 10);
    const driver = await tx(async (db) => {
      const u = await one(`INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,'driver') ON CONFLICT (email) DO NOTHING RETURNING id`, [b.email, b.name, hash], db);
      if (!u) throw conflict('This email is already used');
      const d = await one('INSERT INTO drivers (user_id, licence_no, phone) VALUES ($1,$2,$3) ON CONFLICT (licence_no) DO NOTHING RETURNING id', [u.id, b.licenceNo, b.phone], db);
      if (!d) throw conflict('This licence number is already used');
      await audit(req, 'driver.create', d.id, {}, db);
      return d;
    });
    res.status(201).json({ id: driver.id, name: b.name });
  })
  .patch('/drivers/:id', need('admin'), async (req, res) => {
    const { available } = Duty.parse(req.body);
    const d = await one('UPDATE drivers SET available = $2 WHERE id = $1 RETURNING id, available', [id.parse(req.params.id), available]);
    if (!d) throw notFound('Driver');
    await audit(req, 'driver.duty', d.id, { available });
    res.json(d);
  })

  .get('/maintenance', need('admin', 'dispatcher'), async (_req, res) => {
    res.json({
      data: await rows(`SELECT m.*, v.plate, (m.status = 'scheduled' AND m.due_on < current_date) AS overdue
        FROM maintenance m JOIN vehicles v ON v.id = m.vehicle_id ORDER BY m.status = 'done', m.due_on LIMIT 200`),
    });
  })
  .post('/maintenance', need('admin'), async (req, res) => {
    const b = NewJob.parse(req.body);
    if (!(await one('SELECT 1 FROM vehicles WHERE id = $1', [b.vehicleId]))) throw notFound('Vehicle');
    const m = await one('INSERT INTO maintenance (vehicle_id, title, due_on) VALUES ($1,$2,$3) RETURNING *', [b.vehicleId, b.title, b.dueOn]);
    await audit(req, 'maintenance.create', m!.id);
    res.status(201).json(m);
  })
  .patch('/maintenance/:id', need('admin'), async (req, res) => {
    const { status } = JobStep.parse(req.body);
    const job = await tx(async (db) => {
      const m = await one('SELECT * FROM maintenance WHERE id = $1 FOR UPDATE', [id.parse(req.params.id)], db);
      if (!m) throw notFound('Maintenance job');
      if (m.status !== (status === 'in_shop' ? 'scheduled' : 'in_shop')) throw conflict(`A "${m.status}" job cannot become "${status}"`);
      // Same lock as trip creation, so a vehicle cannot be booked and sent for repair together.
      await db.query('SELECT 1 FROM vehicles WHERE id = $1 FOR UPDATE', [m.vehicle_id]);
      if (status === 'in_shop' && (await one(`SELECT 1 FROM trips WHERE vehicle_id = $1 AND status IN ('planned','active')`, [m.vehicle_id], db))) {
        throw conflict('This vehicle has an open trip');
      }
      const updated = await one(`UPDATE maintenance SET status = $2, done_at = CASE WHEN $2 = 'done' THEN now() END WHERE id = $1 RETURNING *`, [m.id, status], db);
      await db.query(
        `UPDATE vehicles SET status = CASE WHEN EXISTS (SELECT 1 FROM maintenance WHERE vehicle_id = $1 AND status = 'in_shop')
           THEN 'maintenance' ELSE 'active' END WHERE id = $1 AND status <> 'retired'`, [m.vehicle_id],
      );
      await audit(req, `maintenance.${status}`, m.id, {}, db);
      return updated;
    });
    res.json(job);
  })

  .get('/analytics', need('admin', 'dispatcher'), async (req, res) => {
    const numbers = await cached('analytics', 10, async () => {
      const [byStatus, [totals], daily] = await Promise.all([
        rows('SELECT status, count(*)::int AS count FROM shipments GROUP BY status'),
        rows(`SELECT count(*) FILTER (WHERE s.delayed AND s.status NOT IN ('delivered','cancelled'))::int AS delayed_now,
                count(p.shipment_id)::int AS delivered,
                count(*) FILTER (WHERE p.created_at <= s.window_end)::int AS on_time
              FROM shipments s LEFT JOIN proofs p ON p.shipment_id = s.id`),
        rows(`SELECT to_char(d, 'YYYY-MM-DD') AS day, count(p.shipment_id)::int AS delivered
              FROM generate_series(current_date - 6, current_date, interval '1 day') d
              LEFT JOIN proofs p ON p.created_at >= d AND p.created_at < d + interval '1 day' GROUP BY d ORDER BY d`),
      ]);
      return { byStatus, totals, daily };
    });
    const fleet = await tracking('/fleet/report', { requestId: req.id }).catch(() => null);
    res.json({ ...numbers, fleet }); // fleet = null means the tracking service is down
  });
