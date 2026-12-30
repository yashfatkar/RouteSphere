import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { need } from '../auth.js';
import { config } from '../config.js';
import { one, tx } from '../db.js';
import { AppError, id, notFound, Page, paged } from '../http.js';
import { findVisible } from './shipments.js';

// ---- Address search (mock map provider: a fixed list of Bangalore areas) ----
export const PLACES = [
  ['MG Road', 12.9756, 77.6069], ['Indiranagar', 12.9784, 77.6408], ['Koramangala', 12.9352, 77.6245],
  ['HSR Layout', 12.9116, 77.6389], ['Whitefield', 12.9698, 77.75], ['Electronic City', 12.8452, 77.6602],
  ['Jayanagar', 12.925, 77.5938], ['JP Nagar', 12.9063, 77.5857], ['BTM Layout', 12.9166, 77.6101],
  ['Marathahalli', 12.9569, 77.7011], ['Bellandur', 12.9304, 77.6784], ['Hebbal', 13.0358, 77.597],
  ['Yelahanka', 13.1007, 77.5963], ['Malleshwaram', 13.0031, 77.5643], ['Rajajinagar', 12.9982, 77.553],
  ['Banashankari', 12.9255, 77.5468], ['Basavanagudi', 12.9422, 77.5747], ['Yeshwanthpur', 13.0285, 77.5409],
] as const;

const geoLimit = rateLimit({
  windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => req.user.id,
  handler: () => { throw new AppError(429, 'TOO_MANY_REQUESTS', 'Address search limit reached. Wait one minute.'); },
});

// ---- Message sender (mock SMS/email provider) ----
export async function sendMessage(message: { id: string; message: string }): Promise<string> {
  if (config.NOTIFY_FAIL) throw new Error('Message provider is not answering');
  return `mock-${message.id.slice(0, 8)}`;
}

export const sign = (raw: string | Buffer) => createHmac('sha256', config.WEBHOOK_SECRET).update(raw).digest('hex');
export const Receipt = z.object({ eventId: z.string().min(8).max(100), receipt: z.string().max(100), delivered: z.boolean() });

export const integrationsRouter = Router()
  .get('/places', need(), geoLimit, (req, res) => {
    const q = z.string().max(100).default('').parse(req.query.q).toLowerCase();
    res.json({ data: PLACES.filter(([name]) => name.toLowerCase().includes(q)).map(([name, lat, lng]) => ({ name, lat, lng })) });
  })
  .get('/shipments/:id/label', need('warehouse', 'dispatcher'), async (req, res) => {
    const s = await findVisible(req.user, String(req.params.id));
    res.type('text/plain').send([
      'ROUTESPHERE  (sample label)', '-'.repeat(32), `Code:      ${s.code}`, `From:      ${s.warehouse_name}`,
      `To:        ${s.receiver_name}`, `Address:   ${s.address}`, `Weight:    ${s.weight_kg} kg`, '-'.repeat(32),
    ].join('\n'));
  })
  .get('/notifications', need(), async (req, res) => {
    const f = Page.extend({ status: z.enum(['pending', 'sent', 'failed']).optional() }).parse(req.query);
    // Staff who fix sending problems see every message; other people see their own.
    const all = ['dispatcher', 'admin'].includes(req.user.role);
    const p: unknown[] = [];
    const where = [all ? 'TRUE' : `n.user_id = $${p.push(req.user.id)}`];
    if (f.status) where.push(`n.status = $${p.push(f.status)}`);
    res.json(await paged(
      `SELECT n.id, n.message, n.status, n.attempts, n.created_at, n.shipment_id, u.name AS user_name${all ? ', n.last_error' : ''}
       FROM notifications n JOIN users u ON u.id = n.user_id WHERE ${where.join(' AND ')}`, p, 'created_at DESC, id', f,
    ));
  })
  .post('/notifications/:id/retry', need('dispatcher', 'admin'), async (req, res) => {
    const n = await one(`UPDATE notifications SET status = 'pending', attempts = 0, next_attempt_at = now() WHERE id = $1 AND status = 'failed' RETURNING id, status`, [id.parse(req.params.id)]);
    if (!n) throw notFound('Failed notification');
    res.json(n);
  })
  // The provider tells us later if a message really arrived. The signature proves who sent it.
  .post('/webhooks/messages', async (req, res) => {
    const given = Buffer.from(String(req.headers['x-signature'] ?? ''));
    const wanted = Buffer.from(sign(req.rawBody ?? ''));
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) throw new AppError(401, 'BAD_SIGNATURE', 'The signature is wrong');
    const b = Receipt.parse(req.body);
    const duplicate = await tx(async (db) => {
      const first = await db.query('INSERT INTO webhook_events (event_id) VALUES ($1) ON CONFLICT DO NOTHING', [b.eventId]);
      if (!first.rowCount) return true;
      if (!b.delivered) {
        await db.query(`UPDATE notifications SET status = 'failed', last_error = 'Provider could not deliver it' WHERE receipt = $1`, [b.receipt]);
      }
      return false;
    });
    res.json({ ok: true, duplicate });
  });
