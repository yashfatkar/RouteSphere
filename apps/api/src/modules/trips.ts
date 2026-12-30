import { createHash, randomUUID } from 'node:crypto';
import { type Request, Router } from 'express';
import { z } from 'zod';
import { need, type User } from '../auth.js';
import { type Db, one, rows, type Row, tx } from '../db.js';
import { AppError, audit, conflict, id, lat, lng, notFound, Page, paged } from '../http.js';
import { tracking } from '../tracking-client.js';
import { moveShipment } from './shipments.js';

export const NewTrip = z.object({
  driverId: id,
  vehicleId: id,
  shipmentIds: z.array(id).min(1).max(40).refine((v) => new Set(v).size === v.length, 'A shipment is listed twice'),
});
export type NewTrip = z.infer<typeof NewTrip>;
export const PreviewTrip = NewTrip.omit({ driverId: true });
const IdemKey = z.string().min(8).max(100);

type Plan = { stops: { id: string; seq: number; leg_km: number; eta_at: string; late: boolean }[]; total_km: number; total_min: number };

/** Asks the route service for the best order. Nothing is saved. */
export async function planRoute(input: Omit<NewTrip, 'driverId'>, requestId?: string) {
  const vehicle = await one('SELECT * FROM vehicles WHERE id = $1', [input.vehicleId]);
  if (!vehicle) throw notFound('Vehicle');
  const list = await rows(
    `SELECT s.*, w.lat AS wlat, w.lng AS wlng FROM shipments s JOIN warehouses w ON w.id = s.warehouse_id WHERE s.id = ANY($1)`,
    [input.shipmentIds],
  );
  if (list.length !== input.shipmentIds.length) throw notFound('One of the shipments');
  const waiting = list.find((s) => s.status !== 'received');
  if (waiting) throw conflict(`${waiting.code} is not waiting in the warehouse`);
  if (new Set(list.map((s) => s.warehouse_id)).size > 1) throw conflict('All shipments on a trip must start from the same warehouse');
  const plan = await tracking<Plan>('/route/optimize', {
    requestId,
    body: {
      start: { lat: list[0]!.wlat, lng: list[0]!.wlng },
      start_at: new Date().toISOString(),
      capacity_kg: vehicle.capacity_kg,
      stops: list.map((s) => ({ id: s.id, lat: s.lat, lng: s.lng, weight_kg: s.weight_kg, window_start: s.window_start, window_end: s.window_end })),
    },
  });
  const code = new Map(list.map((s) => [s.id, s.code]));
  return { ...plan, warehouseId: list[0]!.warehouse_id as string, stops: plan.stops.map((s) => ({ ...s, code: code.get(s.id) as string })) };
}

/**
 * Creates a trip. The same idempotency key always gives back the same trip, so a
 * double click or a retry cannot book twice. The route is worked out first (slow,
 * no locks held); then every rule is checked again under row locks.
 */
export async function createTrip(req: Request, input: NewTrip, key: string): Promise<{ id: string; replay: boolean }> {
  const requestHash = createHash('sha256').update(JSON.stringify([input.driverId, input.vehicleId, [...input.shipmentIds].sort()])).digest('hex');
  const replay = (old?: Row) => {
    if (!old) return null;
    if (old.request_hash !== requestHash) throw conflict('This idempotency key was used for a different trip');
    return { id: old.trip_id as string, replay: true };
  };
  const findKey = (db?: Db) => one('SELECT * FROM idempotency_keys WHERE user_id = $1 AND key = $2', [req.user.id, key], db);

  const earlier = replay(await findKey());
  if (earlier) return earlier;
  const plan = await planRoute(input, req.id);

  try {
    return await tx(async (db) => {
      const claimed = await db.query('INSERT INTO idempotency_keys (user_id, key, request_hash) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [req.user.id, key, requestHash]);
      if (!claimed.rowCount) return replay(await findKey(db))!;

      const driver = await one('SELECT available FROM drivers WHERE id = $1 FOR UPDATE', [input.driverId], db);
      if (!driver) throw notFound('Driver');
      if (!driver.available) throw conflict('This driver is off duty');
      const vehicle = await one('SELECT status FROM vehicles WHERE id = $1 FOR UPDATE', [input.vehicleId], db);
      if (vehicle?.status !== 'active') throw conflict('This vehicle is not ready for the road');

      const trip = await one(
        'INSERT INTO trips (driver_id, vehicle_id, warehouse_id, total_km, total_min, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, code',
        [input.driverId, input.vehicleId, plan.warehouseId, plan.total_km, plan.total_min, req.user.id], db,
      );
      // Lock shipments in a fixed order so two dispatchers cannot block each other forever.
      for (const shipmentId of [...input.shipmentIds].sort()) await moveShipment(db, shipmentId, 'assigned', req.user, trip!.code);
      for (const s of plan.stops) {
        await db.query('INSERT INTO trip_stops (trip_id, shipment_id, seq, leg_km, eta_at, late) VALUES ($1,$2,$3,$4,$5,$6)', [trip!.id, s.id, s.seq, s.leg_km, s.eta_at, s.late]);
      }
      await db.query('UPDATE idempotency_keys SET trip_id = $3 WHERE user_id = $1 AND key = $2', [req.user.id, key, trip!.id]);
      await audit(req, 'trip.create', trip!.id, { shipments: input.shipmentIds.length }, db);
      return { id: trip!.id as string, replay: false };
    });
  } catch (err: any) {
    if (err.constraint === 'one_open_trip_per_driver') throw conflict('This driver already has an open trip');
    if (err.constraint === 'one_open_trip_per_vehicle') throw conflict('This vehicle already has an open trip');
    throw err;
  }
}

/** The caller holds a lock on the trip row. */
export async function finishTripIfDone(db: Db, tripId: string) {
  await db.query(
    `UPDATE trips SET status = 'completed', ended_at = now() WHERE id = $1 AND NOT EXISTS (
       SELECT 1 FROM trip_stops ts JOIN shipments s ON s.id = ts.shipment_id WHERE ts.trip_id = $1 AND s.status = 'in_transit')`,
    [tripId],
  );
}

const SELECT = `SELECT t.*, u.name AS driver_name, v.plate, v.type AS vehicle_type, w.name AS warehouse_name, w.lat AS warehouse_lat, w.lng AS warehouse_lng,
    p.lat, p.lng, p.recorded_at AS position_at,
    (SELECT count(*)::int FROM trip_stops WHERE trip_id = t.id) AS stops_total,
    (SELECT count(*)::int FROM trip_stops ts JOIN shipments s ON s.id = ts.shipment_id
      WHERE ts.trip_id = t.id AND t.status IN ('planned','active') AND s.status IN ('assigned','in_transit')) AS stops_left
  FROM trips t JOIN drivers d ON d.id = t.driver_id JOIN users u ON u.id = d.user_id
  JOIN vehicles v ON v.id = t.vehicle_id JOIN warehouses w ON w.id = t.warehouse_id
  LEFT JOIN latest_positions p ON p.vehicle_id = t.vehicle_id AND p.trip_id = t.id`;

export async function findTrip(user: User, tripId: string) {
  const params: unknown[] = [id.parse(tripId)];
  const own = user.role === 'driver' ? `AND t.driver_id = $${params.push(user.driverId)}` : '';
  const trip = await one(`${SELECT} WHERE t.id = $1 ${own}`, params);
  if (!trip) throw notFound('Trip');
  return trip;
}

const stopsOf = (tripId: string) =>
  rows(
    `SELECT ts.seq, ts.leg_km, ts.eta_at, ts.late, s.id, s.code, s.receiver_name, s.address, s.lat, s.lng, s.weight_kg, s.status, s.window_end
     FROM trip_stops ts JOIN shipments s ON s.id = ts.shipment_id WHERE ts.trip_id = $1 ORDER BY ts.seq`, [tripId],
  );

export const GpsBody = z.object({ eventId: z.string().min(8).max(100), lat, lng, recordedAt: z.iso.datetime({ offset: true }) });
export const TripQuery = Page.extend({ status: z.enum(['planned', 'active', 'completed', 'cancelled']).optional() });

const sendGps = (req: Request, trip: Row, e: z.infer<typeof GpsBody>, source: 'device' | 'simulator') =>
  tracking<{ result: string; reason: string | null }>('/gps', {
    requestId: req.id,
    body: { event_id: e.eventId, trip_id: trip.id, vehicle_id: trip.vehicle_id, lat: e.lat, lng: e.lng, recorded_at: e.recordedAt, source },
  });

export const tripsRouter = Router()
  .get('/', need('dispatcher', 'admin', 'driver'), async (req, res) => {
    const f = TripQuery.parse(req.query);
    const p: unknown[] = [];
    const where = ['TRUE'];
    if (req.user.role === 'driver') where.push(`t.driver_id = $${p.push(req.user.driverId)}`);
    if (f.status) where.push(`t.status = $${p.push(f.status)}`);
    res.json(await paged(`${SELECT} WHERE ${where.join(' AND ')}`, p, 'created_at DESC', f));
  })
  .post('/preview', need('dispatcher'), async (req, res) => { res.json(await planRoute(PreviewTrip.parse(req.body), req.id)); })
  .post('/', need('dispatcher'), async (req, res) => {
    const key = IdemKey.safeParse(req.headers['idempotency-key']);
    if (!key.success) throw new AppError(400, 'INVALID_INPUT', 'Send an Idempotency-Key header (8 to 100 characters)');
    const made = await createTrip(req, NewTrip.parse(req.body), key.data);
    res.status(made.replay ? 200 : 201).json(await findTrip(req.user, made.id));
  })
  .get('/:id', need('dispatcher', 'admin', 'driver'), async (req, res) => {
    const trip = await findTrip(req.user, String(req.params.id));
    res.json({ ...trip, stops: await stopsOf(trip.id) });
  })
  // Full location history is sensitive: only dispatchers and admins may read it.
  .get('/:id/path', need('dispatcher', 'admin'), async (req, res) => {
    const trip = await findTrip(req.user, String(req.params.id));
    // The page refreshes by itself, so one record per person, trip and hour is enough.
    const noted = await one(`SELECT 1 FROM audit_log WHERE actor_id = $1 AND action = 'trip.path.view' AND entity_id = $2 AND at > now() - interval '1 hour'`, [req.user.id, trip.id]);
    if (!noted) await audit(req, 'trip.path.view', trip.id);
    res.json({ data: await rows(`SELECT lat, lng, recorded_at FROM gps_events WHERE trip_id = $1 AND result = 'accepted' ORDER BY recorded_at LIMIT 2000`, [trip.id]) });
  })
  .post('/:id/start', need('driver'), async (req, res) => {
    const trip = await findTrip(req.user, String(req.params.id));
    await tx(async (db) => {
      const started = await db.query(`UPDATE trips SET status = 'active', started_at = now() WHERE id = $1 AND status = 'planned'`, [trip.id]);
      if (!started.rowCount) throw conflict('Only a planned trip can be started');
      for (const s of await rows('SELECT shipment_id FROM trip_stops WHERE trip_id = $1 ORDER BY shipment_id', [trip.id], db)) {
        await moveShipment(db, s.shipment_id, 'in_transit', req.user);
      }
      await audit(req, 'trip.start', trip.id, {}, db);
    });
    res.json(await findTrip(req.user, trip.id));
  })
  .post('/:id/cancel', need('dispatcher'), async (req, res) => {
    const trip = await findTrip(req.user, String(req.params.id));
    await tx(async (db) => {
      const done = await db.query(`UPDATE trips SET status = 'cancelled', ended_at = now() WHERE id = $1 AND status = 'planned'`, [trip.id]);
      if (!done.rowCount) throw conflict('Only a planned trip can be cancelled');
      for (const s of await rows('SELECT shipment_id FROM trip_stops WHERE trip_id = $1 ORDER BY shipment_id', [trip.id], db)) {
        await moveShipment(db, s.shipment_id, 'received', req.user, 'Trip cancelled');
      }
      await audit(req, 'trip.cancel', trip.id, {}, db);
    });
    res.json(await findTrip(req.user, trip.id));
  })
  .post('/:id/gps', need('driver'), async (req, res) => {
    const body = GpsBody.parse(req.body);
    const trip = await findTrip(req.user, String(req.params.id));
    if (trip.status !== 'active') throw conflict('The trip is not running');
    res.json(await sendGps(req, trip, body, 'device'));
  })
  // Demo helper: moves the vehicle about 1 km toward its next stop. Marked as "simulator" in the data.
  .post('/:id/simulate', need('driver', 'dispatcher'), async (req, res) => {
    const trip = await findTrip(req.user, String(req.params.id));
    if (trip.status !== 'active') throw conflict('The trip is not running');
    const next = (await stopsOf(trip.id)).find((s) => s.status === 'in_transit')!;
    const from = trip.position_at ? { lat: trip.lat, lng: trip.lng } : { lat: trip.warehouse_lat, lng: trip.warehouse_lng };
    const gap = Math.hypot(next.lat - from.lat, next.lng - from.lng);
    const part = trip.position_at ? Math.min(1, 0.009 / (gap || 1)) : 0;
    const at = { lat: from.lat + (next.lat - from.lat) * part, lng: from.lng + (next.lng - from.lng) * part };
    const result = await sendGps(req, trip, { eventId: randomUUID(), ...at, recordedAt: new Date().toISOString() }, 'simulator');
    res.json({ ...result, position: at, arrived: part === 1 || gap === 0, nextStop: next.code });
  });
