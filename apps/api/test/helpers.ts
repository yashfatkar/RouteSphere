import request from 'supertest';
import { createApp } from '../src/app.js';
import { one, pool, rows } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { embedPending } from '../src/modules/assistant.js';
import { DEMO_PASSWORD, seed } from '../src/seed.js';

export const app = createApp();
export const SIGNATURE = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString('base64')}`;

/** Fresh demo data for each test file. */
export async function reset() {
  await migrate();
  const tables = await rows(`SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename <> 'migrations'`);
  await pool.query(`TRUNCATE ${tables.map((t) => t.tablename).join(',')} RESTART IDENTITY CASCADE`);
  await seed();
  await embedPending();
}

export async function as(name: string) {
  const res = await request(app).post('/api/v1/auth/login').send({ email: `${name}@demo.test`, password: DEMO_PASSWORD }).expect(200);
  const call = (method: 'get' | 'post' | 'put' | 'patch' | 'delete') => (path: string, body?: object, headers: Record<string, string> = {}) => {
    const r = request(app)[method](`/api/v1${path}`).set('authorization', `Bearer ${res.body.accessToken}`).set(headers);
    return body ? r.send(body) : r;
  };
  return { user: res.body.user, get: call('get'), post: call('post'), put: call('put'), patch: call('patch'), del: call('delete') };
}

export const received = async () => (await rows(`SELECT id FROM shipments WHERE status = 'received' ORDER BY code`)).map((r) => r.id as string);
export const driverId = async (email: string) => (await one(`SELECT d.id FROM drivers d JOIN users u ON u.id = d.user_id WHERE u.email = $1`, [`${email}@demo.test`]))!.id as string;
export const vehicleId = async (type: string) => (await one('SELECT id FROM vehicles WHERE type = $1', [type]))!.id as string;
let n = 0;
export const key = () => ({ 'idempotency-key': `test-key-${++n}-${Date.now()}` });
