import { log, rows, tx } from './db.js';
import { embedPending } from './modules/assistant.js';
import { sendMessage } from './modules/integrations.js';
import { notify } from './modules/shipments.js';

export const MAX_ATTEMPTS = 5;

/** Sends waiting messages. SKIP LOCKED lets several workers run without sending one twice. */
export async function sendDueMessages(send = sendMessage) {
  return tx(async (db) => {
    const due = await rows(
      `SELECT * FROM notifications WHERE status = 'pending' AND next_attempt_at <= now() ORDER BY created_at LIMIT 20 FOR UPDATE SKIP LOCKED`, [], db,
    );
    for (const n of due) {
      try {
        const receipt = await send(n as { id: string; message: string });
        await db.query(`UPDATE notifications SET status = 'sent', attempts = attempts + 1, receipt = $2, last_error = NULL WHERE id = $1`, [n.id, receipt]);
      } catch (err) {
        // Wait 5s, 10s, 20s, 40s, then stop and show it on the screen for a person to retry.
        await db.query(
          `UPDATE notifications SET attempts = attempts + 1, last_error = $2,
             status = CASE WHEN attempts + 1 >= $3 THEN 'failed' ELSE 'pending' END,
             next_attempt_at = now() + interval '5 seconds' * power(2, attempts) WHERE id = $1`,
          [n.id, (err as Error).message, MAX_ATTEMPTS],
        );
      }
    }
    return due.length;
  });
}

/** Marks shipments whose delivery time has passed and tells the customer once. */
export async function markDelayed() {
  return tx(async (db) => {
    const late = await rows(
      `UPDATE shipments SET delayed = true WHERE NOT delayed AND window_end < now()
         AND status NOT IN ('delivered','cancelled') RETURNING id, code, customer_id`, [], db,
    );
    for (const s of late) await notify(db, s.customer_id, s.id, `${s.code} is running late. We are sorry.`, `delayed:${s.id}`);
    return late.length;
  });
}

export function startWorker() {
  const jobs = { sendDueMessages, markDelayed, embedPending };
  let stopped = false;
  let timer: NodeJS.Timeout;
  let running: Promise<void> = Promise.resolve();
  const round = async () => {
    for (const [name, job] of Object.entries(jobs)) {
      await job().catch((err) => log({ level: 'error', msg: 'job failed', job: name, error: err.message }));
    }
    if (!stopped) timer = setTimeout(() => { running = round(); }, 3000);
  };
  running = round();
  return async () => { stopped = true; clearTimeout(timer); await running; };
}
