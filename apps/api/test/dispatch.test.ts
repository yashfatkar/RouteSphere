import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { one, pool, rows } from '../src/db.js';
import { sign } from '../src/modules/integrations.js';
import { markDelayed, MAX_ATTEMPTS, sendDueMessages } from '../src/worker.js';
import { app, as, driverId, key, received, reset, SIGNATURE, vehicleId } from './helpers.js';

beforeEach(reset);
afterAll(() => pool.end());

async function startedTrip(count = 2) {
  const [dispatcher, driver] = [await as('dispatcher'), await as('driver')];
  const shipmentIds = (await received()).slice(0, count);
  const { body: trip } = await dispatcher.post('/trips', { driverId: await driverId('driver'), vehicleId: await vehicleId('van'), shipmentIds }, key()).expect(201);
  await driver.post(`/trips/${trip.id}/start`).expect(200);
  return { dispatcher, driver, trip, shipmentIds };
}
const gps = (over = {}) => ({ eventId: `evt-${Math.random()}`, lat: 12.9716, lng: 77.5946, recordedAt: new Date().toISOString(), ...over });
const ago = (sec: number) => new Date(Date.now() - sec * 1000).toISOString();

describe('delivery from start to finish', () => {
  it('assign, start, deliver, fail, and close the trip', async () => {
    const { driver, dispatcher, trip, shipmentIds: [a, b] } = await startedTrip();
    await driver.post(`/shipments/${a}/deliver`, { receivedBy: 'Asha', signaturePng: 'nope' }).expect(400);
    await driver.post(`/shipments/${a}/deliver`, { receivedBy: 'Asha', signaturePng: SIGNATURE }).expect(200);
    const done = await driver.get(`/shipments/${a}`).expect(200);
    expect(done.body.proof.received_by).toBe('Asha');
    expect(done.body.history.map((h: any) => h.status)).toEqual(['created', 'received', 'assigned', 'in_transit', 'delivered']);

    await driver.post(`/shipments/${b}/fail`, { note: 'Nobody home' }).expect(200);
    expect((await dispatcher.get(`/trips/${trip.id}`)).body.status).toBe('completed');
    await (await as('warehouse')).post(`/shipments/${b}/receive`).expect(200);
  });

  it('keeps a failed parcel out of a new trip until the van is back', async () => {
    const { driver, shipmentIds: [a] } = await startedTrip();
    await driver.post(`/shipments/${a}/fail`, { note: 'Nobody home' }).expect(200);
    await (await as('warehouse')).post(`/shipments/${a}/receive`).expect(409);
  });

  it('refuses wrong status moves', async () => {
    const { driver, shipmentIds: [a] } = await startedTrip();
    await driver.post(`/shipments/${a}/deliver`, { receivedBy: 'A', signaturePng: SIGNATURE }).expect(200);
    await driver.post(`/shipments/${a}/deliver`, { receivedBy: 'A', signaturePng: SIGNATURE }).expect(409);
    await (await as('dispatcher')).post(`/shipments/${a}/cancel`, { note: 'x' }).expect(409);
  });
});

describe('creating trips', () => {
  it('two dispatch clicks at the same moment book a shipment only once', async () => {
    const d = await as('dispatcher');
    const shipmentIds = (await received()).slice(0, 1);
    const [van, truck, d1, d2] = [await vehicleId('van'), await vehicleId('truck'), await driverId('driver'), await driverId('driver2')];
    const res = await Promise.all([
      d.post('/trips', { driverId: d1, vehicleId: van, shipmentIds }, key()),
      d.post('/trips', { driverId: d2, vehicleId: truck, shipmentIds }, key()),
    ]);
    expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await rows('SELECT 1 FROM trip_stops')).toHaveLength(1);
  });

  it('one driver cannot get two trips at the same moment', async () => {
    const d = await as('dispatcher');
    const [a, b] = await received();
    const driver = await driverId('driver');
    const res = await Promise.all([
      d.post('/trips', { driverId: driver, vehicleId: await vehicleId('van'), shipmentIds: [a] }, key()),
      d.post('/trips', { driverId: driver, vehicleId: await vehicleId('truck'), shipmentIds: [b] }, key()),
    ]);
    expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await one(`SELECT count(*)::int AS n FROM shipments WHERE status = 'assigned'`)).toEqual({ n: 1 });
  });

  it('the same key returns the same trip, and a changed request is refused', async () => {
    const d = await as('dispatcher');
    const [a, b] = await received();
    const body = { driverId: await driverId('driver'), vehicleId: await vehicleId('van'), shipmentIds: [a] };
    const k = key();
    const both = await Promise.all([d.post('/trips', body, k), d.post('/trips', body, k)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(both[0]!.body.id).toBe(both[1]!.body.id);
    await d.post('/trips', { ...body, shipmentIds: [b] }, k).expect(409);
    await d.post('/trips', body).expect(400);
  });

  it('refuses too much weight, off-duty drivers and vehicles in the workshop', async () => {
    const [d, admin] = [await as('dispatcher'), await as('admin')];
    const all = await received();
    const driver = await driverId('driver');
    const heavy = await d.post('/trips', { driverId: driver, vehicleId: await vehicleId('bike'), shipmentIds: all }, key()).expect(422);
    expect(heavy.body.error.message).toMatch(/more than the vehicle limit/);

    await admin.patch(`/drivers/${driver}`, { available: false }).expect(200);
    await d.post('/trips', { driverId: driver, vehicleId: await vehicleId('van'), shipmentIds: all }, key()).expect(409);

    const [job] = (await admin.get('/maintenance')).body.data;
    await admin.patch(`/maintenance/${job.id}`, { status: 'done' }).expect(409);
    await admin.patch(`/maintenance/${job.id}`, { status: 'in_shop' }).expect(200);
    await d.post('/trips', { driverId: await driverId('driver2'), vehicleId: await vehicleId('truck'), shipmentIds: all }, key()).expect(409);
    await admin.patch(`/maintenance/${job.id}`, { status: 'done' }).expect(200);
    await d.post('/trips', { driverId: await driverId('driver2'), vehicleId: await vehicleId('truck'), shipmentIds: all }, key()).expect(201);
  });

  it('cancelling a planned trip puts the shipments back', async () => {
    const d = await as('dispatcher');
    const shipmentIds = await received();
    const { body } = await d.post('/trips', { driverId: await driverId('driver'), vehicleId: await vehicleId('van'), shipmentIds }, key());
    await d.post(`/trips/${body.id}/cancel`).expect(200);
    expect(await received()).toEqual(shipmentIds);
  });

  it('gives a clear error and saves nothing when the route service is down', async () => {
    const d = await as('dispatcher');
    const good = config.TRACKING_URL;
    config.TRACKING_URL = 'http://127.0.0.1:1';
    try {
      const res = await d.post('/trips', { driverId: await driverId('driver'), vehicleId: await vehicleId('van'), shipmentIds: await received() }, key()).expect(503);
      expect(res.body.error.code).toBe('TRACKING_DOWN');
      await d.get('/shipments').expect(200);
    } finally { config.TRACKING_URL = good; }
    expect(await rows('SELECT 1 FROM trips')).toHaveLength(0);
  });
});

describe('GPS events', () => {
  it('handles good, repeated, old, too-fast and impossible events', async () => {
    const { driver, trip } = await startedTrip();
    const send = (over: object) => driver.post(`/trips/${trip.id}/gps`, gps(over));
    const first = { eventId: 'event-first', recordedAt: ago(600) };
    expect((await send(first)).body.result).toBe('accepted');
    expect((await send(first)).body.result).toBe('duplicate');
    expect((await send({ lat: 12.98, recordedAt: ago(300) })).body.result).toBe('accepted');
    expect((await send({ lat: 12.5, recordedAt: ago(500) })).body.result).toBe('out_of_order');
    expect((await send({ lat: 14, recordedAt: ago(290) })).body.result).toBe('suspect');
    await send({ lat: 95 }).expect(400);
    await send({ recordedAt: new Date(Date.now() + 3_600_000).toISOString() }).expect(422);
    expect((await one('SELECT lat FROM latest_positions'))!.lat).toBe(12.98);
  });

  it('ten copies of one event at once are saved once', async () => {
    const { driver, trip } = await startedTrip();
    const event = gps();
    const res = await Promise.all(Array.from({ length: 10 }, () => driver.post(`/trips/${trip.id}/gps`, event)));
    expect(res.filter((r) => r.body.result === 'accepted')).toHaveLength(1);
    expect(await rows('SELECT 1 FROM gps_events')).toHaveLength(1);
  });

  it('gives the customer a live arrival time, and the plan time if tracking is down', async () => {
    const { driver, trip, shipmentIds: [a] } = await startedTrip();
    await driver.post(`/trips/${trip.id}/simulate`).expect(200);
    const customer = await as('customer');
    const live = await customer.get(`/shipments/${a}/tracking`).expect(200);
    expect(live.body).toMatchObject({ etaSource: 'live', position: { lat: expect.any(Number) } });
    const good = config.TRACKING_URL;
    config.TRACKING_URL = 'http://127.0.0.1:1';
    try {
      expect((await customer.get(`/shipments/${a}/tracking`).expect(200)).body.etaSource).toBe('plan');
    } finally { config.TRACKING_URL = good; }
  });
});

describe('who can see what', () => {
  it('hides other customers and other drivers', async () => {
    const { trip, shipmentIds: [a] } = await startedTrip();
    const [other, driver2, customer] = [await as('customer2'), await as('driver2'), await as('customer')];
    await other.get(`/shipments/${a}`).expect(404);
    await other.get(`/shipments/${a}/tracking`).expect(404);
    await driver2.get(`/trips/${trip.id}`).expect(404);
    await driver2.post(`/trips/${trip.id}/gps`, gps()).expect(404);
    await driver2.post(`/shipments/${a}/deliver`, { receivedBy: 'X', signaturePng: SIGNATURE }).expect(404);
    await customer.get(`/trips/${trip.id}/path`).expect(403);
    expect((await driver2.get('/shipments')).body.total).toBe(0);
    expect((await customer.get('/shipments')).body.data.every((s: any) => s.customer_id === customer.user.id)).toBe(true);
  });

  it('stops sharing the position after delivery', async () => {
    const { driver, trip, shipmentIds: [a] } = await startedTrip();
    await driver.post(`/trips/${trip.id}/simulate`).expect(200);
    await driver.post(`/shipments/${a}/deliver`, { receivedBy: 'A', signaturePng: SIGNATURE }).expect(200);
    expect((await (await as('customer')).get(`/shipments/${a}/tracking`)).body.position).toBeNull();
  });

  it('checks sign-in, roles and session renewal', async () => {
    await request(app).get('/api/v1/shipments').expect(401);
    await request(app).post('/api/v1/auth/login').send({ email: 'admin@demo.test', password: 'wrong' }).expect(401);
    await (await as('customer')).get('/vehicles').expect(403);
    await (await as('dispatcher')).post('/vehicles', { plate: 'KA 09 ZZ 1', type: 'van', capacityKg: 10 }).expect(403);

    const login = await request(app).post('/api/v1/auth/login').send({ email: 'admin@demo.test', password: 'Demo@1234' });
    const cookie = login.headers['set-cookie']![0]!.split(';')[0]!;
    const renewed = await request(app).post('/api/v1/auth/refresh').set('cookie', cookie).expect(200);
    await request(app).post('/api/v1/auth/refresh').set('cookie', cookie).expect(401);
    const newest = renewed.headers['set-cookie']![0]!.split(';')[0]!;
    // The old cookie coming back later looks like theft, so every session ends.
    await rows(`UPDATE refresh_tokens SET revoked_at = now() - interval '1 minute' WHERE revoked_at IS NOT NULL`);
    await request(app).post('/api/v1/auth/refresh').set('cookie', cookie).expect(401);
    await request(app).post('/api/v1/auth/refresh').set('cookie', newest).expect(401);
  });
});

describe('customer shipments', () => {
  const body = async (over = {}) => ({
    warehouseId: (await one('SELECT id FROM warehouses'))!.id, receiverName: 'Test', address: 'Somewhere', lat: 12.9, lng: 77.6, weightKg: 2,
    windowStart: new Date().toISOString(), windowEnd: new Date(Date.now() + 9e6).toISOString(), ...over,
  });
  it('creates for the signed-in customer only, checks the fields, and allows an early cancel', async () => {
    const [c, other] = [await as('customer'), await as('customer2')];
    const made = await c.post('/shipments', await body({ customerId: other.user.id })).expect(201);
    expect(made.body.customer_id).toBe(c.user.id);
    const bad = await c.post('/shipments', await body({ weightKg: -1, windowEnd: ago(99) })).expect(400);
    expect(bad.body.error.fields).toHaveProperty('weightKg');
    await c.post(`/shipments/${made.body.id}/cancel`, { note: 'Changed my mind' }).expect(200);
  });
});

describe('messages and late shipments', () => {
  it('retries, stops after the limit, and can be sent again by a person', async () => {
    await (await as('warehouse')).post(`/shipments/${(await one(`SELECT id FROM shipments WHERE status = 'created'`))!.id}/receive`).expect(200);
    const down = async () => { throw new Error('provider down'); };
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await sendDueMessages(down);
      expect(await sendDueMessages(down)).toBe(0); // it waits before the next try
      await rows('UPDATE notifications SET next_attempt_at = now()');
    }
    const n = await one('SELECT * FROM notifications');
    expect(n).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS, last_error: 'provider down' });
    await (await as('dispatcher')).post(`/notifications/${n!.id}/retry`).expect(200);
    await sendDueMessages();
    expect((await one('SELECT status FROM notifications'))!.status).toBe('sent');
  });

  it('two workers never send the same message twice', async () => {
    const { shipmentIds } = await startedTrip(4);
    let sent = 0;
    const slow = async () => { sent++; await new Promise((r) => setTimeout(r, 20)); return 'ok'; };
    await Promise.all([sendDueMessages(slow), sendDueMessages(slow)]);
    expect(sent).toBe(shipmentIds.length);
  });

  it('marks late shipments once', async () => {
    await rows(`UPDATE shipments SET window_start = now() - interval '3 hours', window_end = now() - interval '1 hour' WHERE code = (SELECT min(code) FROM shipments)`);
    expect(await markDelayed()).toBe(1);
    expect(await markDelayed()).toBe(0);
    expect(await rows(`SELECT 1 FROM notifications WHERE message LIKE '%running late%'`)).toHaveLength(1);
  });

  it('accepts only signed receipts, and each one once', async () => {
    const raw = JSON.stringify({ eventId: 'receipt-0001', receipt: 'none', delivered: false });
    const post = (signature: string) => request(app).post('/api/v1/webhooks/messages').set('content-type', 'application/json').set('x-signature', signature).send(raw);
    await post('bad').expect(401);
    expect((await post(sign(raw)).expect(200)).body.duplicate).toBe(false);
    expect((await post(sign(raw)).expect(200)).body.duplicate).toBe(true);
  });
});
