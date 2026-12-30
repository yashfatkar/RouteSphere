import { createHash } from 'node:crypto';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { need, type User } from '../auth.js';
import { config } from '../config.js';
import { one, rows, type Row, tx } from '../db.js';
import { AppError, audit, id, notFound, text } from '../http.js';
import { tracking } from '../tracking-client.js';
import { NEXT, type Status, visibleTo } from './shipments.js';

type Fact = { source: string; text: string };
type Answer = { answer: string; citations: number[]; evidence: string; provider: string; prompt_version: string; tokens: number };

export const Question = z.object({ question: text(500) });
export const Feedback = z.object({ helpful: z.boolean(), correction: z.string().trim().max(1000).optional() });
export const NewDoc = z.object({
  title: text(120), body: text(20_000),
  roles: z.array(z.enum(['dispatcher', 'driver', 'warehouse', 'customer', 'admin'])).min(1),
});

// ---- Help documents ----
export function splitText(body: string, size = 500): string[] {
  const out: string[] = [];
  for (const part of body.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean)) {
    if (out.length && out.at(-1)!.length + part.length < size) out[out.length - 1] += `\n${part}`;
    else for (let i = 0; i < part.length; i += size) out.push(part.slice(i, i + size));
  }
  return [...new Set(out)];
}

/** Saves a document. Unchanged text is skipped; changed text replaces every old piece. */
export async function saveDoc(d: z.infer<typeof NewDoc>) {
  const hash = createHash('sha256').update(JSON.stringify([d.body, [...d.roles].sort()])).digest('hex');
  return tx(async (db) => {
    const doc = await one(
      `INSERT INTO kb_documents (title, body, roles, content_hash) VALUES ($1,$2,$3,$4)
       ON CONFLICT (title) DO UPDATE SET body = excluded.body, roles = excluded.roles, content_hash = excluded.content_hash, updated_at = now()
       WHERE kb_documents.content_hash <> excluded.content_hash RETURNING id`,
      [d.title, d.body, d.roles, hash], db,
    );
    if (!doc) return { changed: false };
    await db.query('DELETE FROM kb_chunks WHERE document_id = $1', [doc.id]);
    for (const [seq, content] of splitText(d.body).entries()) {
      await db.query('INSERT INTO kb_chunks (document_id, seq, content) VALUES ($1,$2,$3)', [doc.id, seq, content]);
    }
    return { changed: true, id: doc.id as string };
  });
}

/** Adds search vectors in small batches. If it stops half way, the next round continues. */
export async function embedPending(batch = 50) {
  const todo = await rows('SELECT c.id, c.content, d.title FROM kb_chunks c JOIN kb_documents d ON d.id = c.document_id WHERE c.embedding IS NULL ORDER BY c.id LIMIT $1', [batch]);
  if (!todo.length) return 0;
  const { version, vectors } = await tracking<{ version: string; vectors: number[][] }>('/assist/embed', { body: { texts: todo.map((c) => `${c.title} ${c.content}`) } });
  for (const [i, c] of todo.entries()) await rows('UPDATE kb_chunks SET embedding = $2, embed_version = $3 WHERE id = $1', [c.id, vectors[i], version]);
  return todo.length;
}

/** The role filter is part of the SQL, so text a role may not read never leaves the database. */
export async function searchDocs(user: User, question: string, limit = 2): Promise<(Fact & { score: number })[]> {
  const { version, vectors } = await tracking<{ version: string; vectors: number[][] }>('/assist/embed', { body: { texts: [question] } });
  const found = await rows(
    `SELECT d.title, c.content, (SELECT sum(a * b) FROM unnest(c.embedding, $1::float8[]) AS v(a, b)) AS score
     FROM kb_chunks c JOIN kb_documents d ON d.id = c.document_id
     WHERE $2 = ANY(d.roles) AND c.embed_version = $3 ORDER BY score DESC LIMIT $4`,
    [vectors[0], user.role, version, limit],
  );
  return found.filter((c) => c.score >= 0.2).map((c) => ({ source: c.title, text: c.content, score: c.score }));
}

// ---- Live records ----
const WORDS: Partial<Record<Status, RegExp>> = {
  created: /\bnew\b|\bcreated\b|not (yet )?received/i, received: /\bwaiting\b|in the warehouse|\bready\b/i, assigned: /\bassigned\b|\bplanned\b/i,
  in_transit: /in transit|on the (way|road)|out for delivery/i, delivered: /\bdelivered\b/i, failed: /\bfailed\b|not delivered/i, cancelled: /\bcancell?ed\b/i,
};
const when = (d: string | Date) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

export async function findRecords(user: User, question: string): Promise<Fact[]> {
  const facts: Fact[] = [];
  const codes = [...new Set((question.toUpperCase().match(/SHP-\d+/g) ?? []))].slice(0, 5);
  const p: unknown[] = [];
  const mine = visibleTo(user, p);
  const describe = (s: Row): Fact => ({
    source: s.code,
    text: `${s.code} for ${s.receiver_name} is ${s.status.replace('_', ' ')}${s.delayed && NEXT[s.status as Status].length ? ' and running late' : ''}. Promised by ${when(s.window_end)}.`,
  });
  if (codes.length) {
    const found = await rows(`SELECT s.* FROM shipments s WHERE ${mine} AND s.code = ANY($${p.push(codes)}) ORDER BY s.code`, p);
    return found.map(describe);
  }
  const late = /\b(late|delay(ed)?|overdue)\b/i.test(question);
  const status = (Object.keys(WORDS) as Status[]).find((k) => WORDS[k]!.test(question) && !(k === 'delivered' && WORDS.failed!.test(question)));
  if (!late && !status && !/how many|\bcount\b|\bsummary\b|\bmy (shipments|parcels|orders)\b/i.test(question)) return facts;

  const counts = await rows(`SELECT s.status, count(*)::int AS n FROM shipments s WHERE ${mine} GROUP BY s.status ORDER BY s.status`, p);
  if (!counts.length) return facts;
  const filter = late ? `s.delayed AND s.status NOT IN ('delivered','cancelled')` : status ? `s.status = '${status}'` : null;
  if (filter) {
    const list = await rows(`SELECT s.*, count(*) OVER ()::int AS total FROM shipments s WHERE ${mine} AND ${filter} ORDER BY s.window_end LIMIT 5`, p);
    const label = late ? 'running late' : status!.replace('_', ' ');
    facts.push({ source: 'Shipment count', text: `You can see ${list[0]?.total ?? 0} shipments that are ${label}.` }, ...list.map(describe));
  } else {
    facts.push({ source: 'Shipment count', text: `Shipments you can see: ${counts.map((c) => `${c.n} ${c.status.replace('_', ' ')}`).join(', ')}.` });
  }
  return facts;
}

// This catches obvious tricks early. The real protection is that only permitted facts are ever loaded.
const TRICKS = /ignore (all |the |your )?(previous|above|earlier)|system prompt|reveal .*(prompt|secret|password|key)|password|api key|another customer|other customers?'?s?\b|act as (admin|dispatcher)/i;
export const isTrick = (q: string) => TRICKS.test(q);

const enabled = () => { if (!config.ASSIST_ENABLED) throw new AppError(503, 'ASSISTANT_OFF', 'The assistant is turned off. All other pages work as usual.'); };
const limit = rateLimit({
  windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => req.user.id,
  skip: () => config.NODE_ENV === 'test',
  handler: () => { throw new AppError(429, 'TOO_MANY_REQUESTS', 'Too many questions. Wait one minute.'); },
});

export async function answerQuestion(user: User, question: string, requestId: string) {
  const started = Date.now();
  let facts: Fact[] = [];
  let reply: Answer | null = null;
  let outcome: 'answered' | 'no_evidence' | 'refused' | 'error' = 'refused';
  try {
    if (isTrick(question)) {
      reply = { answer: 'I cannot help with that. I can only answer from records you are allowed to see.', citations: [], evidence: 'none', provider: 'rules', prompt_version: 'none', tokens: 0 };
    } else {
      facts = await findRecords(user, question);
      // Questions about shipments are answered from live records alone; help pages answer the rest.
      if (!facts.length && !/SHP-\d+/i.test(question)) facts.push(...(await searchDocs(user, question)).map(({ source, text }) => ({ source, text })));
      reply = await tracking<Answer>('/assist/answer', { requestId, timeoutMs: 30_000, body: { question, facts } });
      outcome = reply.evidence === 'none' ? 'no_evidence' : 'answered';
    }
  } catch (err) {
    outcome = 'error';
    throw err;
  } finally {
    // The question text is not stored, only facts about the request.
    const saved = await one(
      `INSERT INTO assistant_requests (user_id, request_id, outcome, provider, prompt_version, tokens, latency_ms, sources) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [user.id, requestId, outcome, reply?.provider ?? null, reply?.prompt_version ?? null, reply?.tokens ?? 0, Date.now() - started, facts.map((f) => f.source)],
    );
    if (reply) Object.assign(reply, { id: saved!.id });
  }
  return { ...(reply as Answer & { id: string }), outcome, sources: reply.citations.map((n) => ({ n, source: facts[n - 1]!.source })) };
}

export const assistantRouter = Router()
  // Sends the answer in small pieces so the screen fills in as it arrives.
  .post('/ask', need(), limit, async (req, res) => {
    enabled();
    const { question } = Question.parse(req.body);
    const { answer, ...rest } = await answerQuestion(req.user, question, req.id);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    for (const piece of answer.match(/\S+\s*/g) ?? []) {
      if (res.destroyed) return; // the user pressed Stop
      send('text', piece);
      await new Promise((r) => setTimeout(r, config.NODE_ENV === 'test' ? 0 : 20));
    }
    send('done', rest);
    res.end();
  })
  .post('/:id/feedback', need(), async (req, res) => {
    const b = Feedback.parse(req.body);
    const saved = await one('UPDATE assistant_requests SET helpful = $3, correction = $4 WHERE id = $1 AND user_id = $2 RETURNING id, helpful', [id.parse(req.params.id), req.user.id, b.helpful, b.correction ?? null]);
    if (!saved) throw notFound('Answer');
    res.json(saved);
  })
  .get('/usage', need('admin'), async (_req, res) => {
    res.json(await one(
      `SELECT count(*)::int AS requests, count(*) FILTER (WHERE outcome = 'error')::int AS errors, count(*) FILTER (WHERE outcome = 'refused')::int AS refused,
         count(*) FILTER (WHERE provider = 'builtin-fallback')::int AS fallbacks, coalesce(sum(tokens),0)::int AS tokens,
         coalesce(round(avg(latency_ms)),0)::int AS avg_ms, count(*) FILTER (WHERE helpful)::int AS helpful, count(*) FILTER (WHERE helpful = false)::int AS not_helpful
       FROM assistant_requests WHERE created_at > now() - interval '7 days'`));
  })
  .get('/docs', need('admin'), async (_req, res) => { res.json({ data: await rows('SELECT id, title, roles, updated_at FROM kb_documents ORDER BY title') }); })
  .put('/docs', need('admin'), async (req, res) => {
    const b = NewDoc.parse(req.body);
    const saved = await saveDoc(b);
    await audit(req, 'doc.save', saved.id ?? null, { title: b.title });
    res.json(saved);
  })
  .delete('/docs/:id', need('admin'), async (req, res) => {
    const gone = await one('DELETE FROM kb_documents WHERE id = $1 RETURNING id', [id.parse(req.params.id)]);
    if (!gone) throw notFound('Document');
    await audit(req, 'doc.delete', gone.id);
    res.status(204).end();
  });
