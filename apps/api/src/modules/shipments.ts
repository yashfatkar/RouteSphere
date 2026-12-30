import { Router } from 'express';
import { z } from 'zod';
import { need, type User } from '../auth.js';
import { type Db, one, rows, type Row, tx } from '../db.js';
import { AppError, audit, conflict, id, lat, lng, notFound, Page, paged, text } from '../http.js';
import { tracking } from '../tracking-client.js';
import { finishTripIfDone } from './trips.js';

export const STATUSES = ['created', 'received', 'assigned', 'in_transit', 'delivered', 'failed', 'cancelled'] as const;
export type Status = (typeof STATUSES)[number];

/** The only status moves that are allowed. Everything else is refused. */
export const NEXT: Record<Status, Status[]> = {
  created: ['received', 'cancelled'],
  received: ['assigned', 'cancelled'],
  assigned: ['in_transit', 'received'],
  in_transit: ['delivered', 'failed'],
  failed: ['received', 'cancelled'],
  delivered: [],
  cancelled: [],
};

const MESSAGE: Partial<Record<Status, string>> = {
  received: 'has reached our warehouse',
  in_transit: 'is on the way',
  delivered: 'was delivered',
  failed: 'could not be delivered. We will try again',
  cancelled: 'was cancelled',
};

/** Which shipments a user may see. Used by every read, including the assistant. */
export function visibleTo(user: User, params: unknown[]): string {
  if (user.role === 'customer') return `s.customer_id = $${params.push(user.id)}`;
  if (user.role === 'driver') {
    return `EXISTS (SELECT 1 FROM trip_stops ts JOIN trips t ON t.id = ts.trip_id
      WHERE ts.shipment_id = s.id AND t.driver_id = $${params.push(user.driverId)} AND t.status <> 'cancelled')`;
  }
  return 'TRUE';
}

/** Changes a status, writes history and queues the customer message. Call it inside a transaction. */
export async function moveShipment(db: Db, shipmentId: string, to: Status, actor: User, note?: string) {
  const s = await one('SELECT * FROM shipments WHERE id = $1 FOR UPDATE', [shipmentId], db);
  if (!s) throw notFound('Shipment');
  const from = s.status as Status;
  if (!NEXT[from].includes(to)) throw conflict(`${s.code} is "${from}" and cannot become "${to}"`);
  await db.query('UPDATE shipments SET status = $2 WHERE id = $1', [s.id, to]);
  const event = await one(
    'INSERT INTO status_events (shipment_id, from_status, to_status, actor_id, note) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [s.id, from, to, actor.id, note ?? null], db,
  );
  if (MESSAGE[to]) await notify(db, s.customer_id, s.id, `${s.code} ${MESSAGE[to]}.`, `status:${event!.id}`);
  return s;
}

/** The dedupe key means the same message can never be queued twice. */
export const notify = (db: Db, userId: string, shipmentId: string | null, message: string, key: string) =>
  db.query(
    'INSERT INTO notifications (user_id, shipment_id, message, dedupe_key) VALUES ($1,$2,$3,$4) ON CONFLICT (dedupe_key) DO NOTHING',
    [userId, shipmentId, message, key],
  );

export async function findVisible(user: User, shipmentId: string): Promise<Row> {
  const params: unknown[] = [id.parse(shipmentId)];
  const s = await one(
    `SELECT s.*, u.name AS customer_name, w.name AS warehouse_name FROM shipments s
     JOIN users u ON u.id = s.customer_id JOIN warehouses w ON w.id = s.warehouse_id
     WHERE s.id = $1 AND ${visibleTo(user, params)}`,
    params,
  );
  if (!s) throw notFound('Shipment'); // same answer for "missing" and "not yours"
  return s;
}

export const NewShipment = z.object({
  customerId: id.optional(),
  warehouseId: id,
  receiverName: text(100),
  address: text(300),
  lat, lng,
  weightKg: z.number().positive().max(5000),
  windowStart: z.iso.datetime({ offset: true }),
  windowEnd: z.iso.datetime({ offset: true }),
}).refine((v) => Date.parse(v.windowEnd) > Date.parse(v.windowStart), { path: ['windowEnd'], message: 'End time must be after start time' })
  .refine((v) => Date.parse(v.windowEnd) > Date.now(), { path: ['windowEnd'], message: 'End time must be in the future' });

export const ListQuery = Page.extend({
  status: z.enum(STATUSES).optional(),
  delayed: z.enum(['true', 'false']).optional(),
  search: z.string().trim().max(100).optional(),
});
export const Note = z.object({ note: text(300) });
export const Proof = z.object({
  receivedBy: text(100),
  note: z.string().trim().max(300).optional(),
  signaturePng: z.string().max(200_000).regex(/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+$/, 'A signature is needed'),
});

/** Locks the shipment's running trip and checks that it belongs to this driver. */
async function ownRunningTrip(db: Db, user: User, shipmentId: string) {
  const trip = await one(
    `SELECT t.id FROM trips t JOIN trip_stops ts ON ts.trip_id = t.id
     WHERE ts.shipment_id = $1 AND t.driver_id = $2 AND t.status = 'active' FOR UPDATE OF t`,
    [id.parse(shipmentId), user.driverId], db,
  );
  if (!trip) throw notFound('Running trip for this shipment');
  return trip.id as string;
}

export const shipmentsRouter = Router()
  .get('/', need(), async (req, res) => {
    const f = ListQuery.parse(req.query);
    const p: unknown[] = [];
    const where = [visibleTo(req.user, p)];
    if (f.status) where.push(`s.status = $${p.push(f.status)}`);
    if (f.delayed) where.push(`s.delayed = $${p.push(f.delayed === 'true')}`);
    if (f.search) {
      const n = p.push(`%${f.search.replace(/[\\%_]/g, '\\$&')}%`);
      where.push(`(s.code ILIKE $${n} OR s.receiver_name ILIKE $${n} OR s.address ILIKE $${n})`);
    }
    res.json(await paged(
      `SELECT s.*, u.name AS customer_name FROM shipments s JOIN users u ON u.id = s.customer_id WHERE ${where.join(' AND ')}`,
      p, 'created_at DESC, code DESC', f,
    ));
  })

  .post('/', need('customer', 'dispatcher'), async (req, res) => {
    const b = NewShipment.parse(req.body);
    const customerId = req.user.role === 'customer' ? req.user.id : b.customerId;
    if (!customerId || !(await one(`SELECT 1 FROM users WHERE id = $1 AND role = 'customer'`, [customerId]))) {
      throw new AppError(400, 'INVALID_INPUT', 'Choose a customer');
    }
    if (!(await one('SELECT 1 FROM warehouses WHERE id = $1', [b.warehouseId]))) throw notFound('Warehouse');
    const created = await tx(async (db) => {
      const s = await one(
        `INSERT INTO shipments (customer_id, warehouse_id, receiver_name, address, lat, lng, weight_kg, window_start, window_end)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [customerId, b.warehouseId, b.receiverName, b.address, b.lat, b.lng, b.weightKg, b.windowStart, b.windowEnd], db,
      );
      await db.query(`INSERT INTO status_events (shipment_id, to_status, actor_id) VALUES ($1,'created',$2)`, [s!.id, req.user.id]);
      await audit(req, 'shipment.create', s!.id, {}, db);
      return s;
    });
    res.status(201).json(created);
  })

  .get('/:id', need(), async (req, res) => {
    const s = await findVisible(req.user, String(req.params.id));
    const [history, proof] = await Promise.all([
      rows('SELECT to_status AS status, note, at FROM status_events WHERE shipment_id = $1 ORDER BY id', [s.id]),
      one('SELECT received_by, note, signature_png, created_at FROM proofs WHERE shipment_id = $1', [s.id]),
    ]);
    res.json({ ...s, history, proof: proof ?? null });
  })

  // Position is shared only while the parcel is on the road, and never as a history.
  .get('/:id/tracking', need(), async (req, res) => {
    const s = await findVisible(req.user, String(req.params.id));
    const stop = await one(
      `SELECT ts.*, t.vehicle_id FROM trip_stops ts JOIN trips t ON t.id = ts.trip_id
       WHERE ts.shipment_id = $1 AND t.status IN ('planned','active') AND ($2::uuid IS NULL OR t.driver_id = $2)`,
      [s.id, req.user.driverId],
    );
    const out = { status: s.status, destination: { lat: s.lat, lng: s.lng }, eta: stop?.eta_at ?? null, etaSource: stop ? 'plan' : null, stopsBefore: null as number | null, position: null as Row | null };
    if (s.status === 'in_transit' && stop && req.user.role !== 'warehouse') {
      const before = await rows(
        `SELECT s.lat, s.lng FROM trip_stops ts JOIN shipments s ON s.id = ts.shipment_id
         WHERE ts.trip_id = $1 AND ts.seq < $2 AND s.status = 'in_transit' ORDER BY ts.seq`, [stop.trip_id, stop.seq],
      );
      out.stopsBefore = before.length;
      const pos = await one('SELECT lat, lng, recorded_at FROM latest_positions WHERE vehicle_id = $1 AND trip_id = $2', [stop.vehicle_id, stop.trip_id]);
      if (pos) {
        out.position = pos;
        try {
          const list = await tracking<string[]>('/eta', {
            requestId: req.id, timeoutMs: 2000,
            body: { position: { lat: pos.lat, lng: pos.lng }, from_time: new Date().toISOString(), stops: [...before, { lat: s.lat, lng: s.lng }] },
          });
          out.eta = list.at(-1)!;
          out.etaSource = 'live';
        } catch { /* the planned time is still shown */ }
      }
    }
    res.json(out);
  })

  .post('/:id/receive', need('warehouse'), async (req, res) => {
    await tx(async (db) => {
      const s = await moveShipment(db, id.parse(req.params.id), 'received', req.user);
      // A failed parcel is still in the van until that trip ends, so it cannot be booked again yet.
      const onRoad = await one(`SELECT t.code FROM trips t JOIN trip_stops ts ON ts.trip_id = t.id WHERE ts.shipment_id = $1 AND t.status = 'active'`, [s.id], db);
      if (onRoad) throw conflict(`${s.code} is still in the vehicle. Wait until ${onRoad.code} is finished`);
      await audit(req, 'shipment.receive', String(req.params.id), {}, db);
    });
    res.json(await findVisible(req.user, String(req.params.id)));
  })

  .post('/:id/cancel', need('customer', 'dispatcher'), async (req, res) => {
    const { note } = Note.parse(req.body);
    const s = await findVisible(req.user, String(req.params.id));
    await tx(async (db) => {
      await moveShipment(db, s.id, 'cancelled', req.user, note);
      await audit(req, 'shipment.cancel', s.id, { note }, db);
    });
    res.json(await findVisible(req.user, s.id));
  })

  .post('/:id/deliver', need('driver'), async (req, res) => {
    const b = Proof.parse(req.body);
    const shipmentId = String(req.params.id);
    await tx(async (db) => {
      const tripId = await ownRunningTrip(db, req.user, shipmentId);
      await moveShipment(db, shipmentId, 'delivered', req.user);
      await db.query('INSERT INTO proofs (shipment_id, received_by, note, signature_png, driver_id) VALUES ($1,$2,$3,$4,$5)',
        [shipmentId, b.receivedBy, b.note ?? null, b.signaturePng, req.user.driverId]);
      await audit(req, 'shipment.deliver', shipmentId, { receivedBy: b.receivedBy }, db);
      await finishTripIfDone(db, tripId);
    });
    res.json(await findVisible(req.user, shipmentId));
  })

  .post('/:id/fail', need('driver'), async (req, res) => {
    const { note } = Note.parse(req.body);
    const shipmentId = String(req.params.id);
    await tx(async (db) => {
      const tripId = await ownRunningTrip(db, req.user, shipmentId);
      await moveShipment(db, shipmentId, 'failed', req.user, note);
      await audit(req, 'shipment.fail', shipmentId, { note }, db);
      await finishTripIfDone(db, tripId);
    });
    res.json(await findVisible(req.user, shipmentId));
  });
