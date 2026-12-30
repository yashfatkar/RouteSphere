import { type Request, Router } from 'express';
import { z } from 'zod';
import { need } from '../auth.js';
import { config } from '../config.js';
import { one, rows, type Row } from '../db.js';
import { AppError, audit, conflict, id, notFound } from '../http.js';
import { callTool, readTools, ToolCall } from './tools.js';

/**
 * Dispatch helper: observe -> plan -> await_approval -> execute -> done.
 * Other endings: rejected (a person said no) and escalated (it could not finish, a person must act).
 * Each step is saved, so the work can continue after a restart. The planning is rule based.
 */
const MAX_STEPS = 8;
const LOAD_LIMIT = 15; // stops per trip

async function step(runId: string, state: string, note: string, extra: Row = {}) {
  const run = await one(
    `UPDATE helper_runs SET state = $2, steps = steps || $3::jsonb, updated_at = now(), message = $4,
       proposal = coalesce($5, proposal), trip_id = coalesce($6, trip_id) WHERE id = $1 RETURNING *`,
    [runId, state, JSON.stringify([{ state, note, at: new Date().toISOString() }]), note, extra.proposal ?? null, extra.tripId ?? null],
  );
  if (run!.steps.length > MAX_STEPS + 1 && !['escalated', 'done', 'rejected'].includes(state)) throw new Error('Too many steps');
  return run!;
}

const reason = (err: unknown) => (err instanceof AppError ? err.message : 'Something went wrong');

async function propose(req: Request, runId: string) {
  try {
    const waiting: Row[] = await callTool(req, 'find_shipments', { status: 'received' });
    const { drivers, vehicles } = await callTool(req, 'free_fleet', {});
    await step(runId, 'observe', `Found ${waiting.length} waiting shipments, ${drivers.length} free drivers and ${vehicles.length} free vehicles`);
    if (!waiting.length) return step(runId, 'escalated', 'No shipment is waiting in a warehouse');
    if (!drivers.length || !vehicles.length) return step(runId, 'escalated', 'No free driver or vehicle right now');

    // Most urgent shipment decides the warehouse. Then fill the largest vehicle by deadline.
    const big = vehicles.at(-1);
    let load = 0;
    const picked = waiting.filter((s) => s.warehouse_id === waiting[0]!.warehouse_id).filter((s) => {
      if (load + s.weight_kg > big.capacity_kg) return false;
      load += s.weight_kg;
      return true;
    }).slice(0, LOAD_LIMIT);
    if (!picked.length) return step(runId, 'escalated', 'The waiting shipments are too heavy for the free vehicles');
    const total = picked.reduce((sum, s) => sum + s.weight_kg, 0);
    const vehicle = vehicles.find((v: Row) => v.capacity_kg >= total); // smallest one that fits
    const driver = drivers[0];
    await step(runId, 'plan', `Chose ${picked.length} shipments (${total} kg), vehicle ${vehicle.plate} and driver ${driver.name}`);

    const shipmentIds = picked.map((s) => s.id);
    const route = await callTool(req, 'preview_route', { vehicleId: vehicle.id, shipmentIds });
    const lateCount = route.stops.filter((s: Row) => s.late).length;
    return step(runId, 'await_approval', 'Please check this plan', {
      proposal: {
        driverId: driver.id, vehicleId: vehicle.id, shipmentIds, driver: driver.name, plate: vehicle.plate,
        totalKg: total, totalKm: route.total_km, totalMin: route.total_min, late: lateCount, stops: route.stops.map((s: Row) => s.code),
      },
    });
  } catch (err) {
    return step(runId, 'escalated', `Could not make a plan: ${reason(err)}`);
  }
}

export const helperRouter = Router()
  .get('/runs', need('dispatcher'), async (_req, res) => { res.json({ data: await rows('SELECT * FROM helper_runs ORDER BY created_at DESC LIMIT 20') }); })
  .post('/runs', need('dispatcher'), async (req, res) => {
    if (!config.ASSIST_ENABLED) throw new AppError(503, 'ASSISTANT_OFF', 'The helper is turned off. You can still create trips yourself.');
    const run = await one(`INSERT INTO helper_runs (user_id, state) VALUES ($1, 'observe') RETURNING id`, [req.user.id]);
    res.status(201).json(await propose(req, run!.id));
  })
  .post('/runs/:id/approve', need('dispatcher'), async (req, res) => {
    // Works again on a run that stopped in "execute"; the idempotency key prevents a second trip.
    const run = await one(
      `UPDATE helper_runs SET state = 'execute', decided_by = $2, updated_at = now()
       WHERE id = $1 AND (state = 'await_approval' OR (state = 'execute' AND decided_by = $2)) RETURNING *`, [id.parse(req.params.id), req.user.id]);
    if (!run) throw conflict('This plan is not waiting for approval');
    await audit(req, 'helper.approve', run.id, run.proposal);
    const { driverId, vehicleId, shipmentIds } = run.proposal;
    try {
      const trip = await callTool(req, 'create_trip', { runId: run.id, driverId, vehicleId, shipmentIds });
      res.json(await step(run.id, 'done', 'Trip created', { tripId: trip.id }));
    } catch (err) {
      if (err instanceof AppError && err.status === 503) throw err; // still approved: press Approve again later
      res.json(await step(run.id, 'escalated', `The trip was not created: ${reason(err)}`));
    }
  })
  .post('/runs/:id/reject', need('dispatcher'), async (req, res) => {
    const run = await one(`UPDATE helper_runs SET decided_by = $2, state = 'rejected' WHERE id = $1 AND state = 'await_approval' RETURNING id`, [id.parse(req.params.id), req.user.id]);
    if (!run) throw notFound('Plan waiting for approval');
    await audit(req, 'helper.reject', run.id);
    res.json(await step(run.id, 'rejected', 'A dispatcher rejected this plan'));
  })
  // Lets other approved software use the read-only tools, in the Model Context Protocol message format.
  .post('/mcp', need(), async (req, res) => {
    if (!config.ASSIST_ENABLED) throw new AppError(503, 'ASSISTANT_OFF', 'The helper is turned off');
    const { id: callId, method, params } = ToolCall.parse(req.body);
    const ok = (result: unknown) => res.json({ jsonrpc: '2.0', id: callId, result });
    const fail = (code: number, message: string) => res.json({ jsonrpc: '2.0', id: callId, error: { code, message } });
    if (callId === undefined) return void res.status(202).end(); // a notification needs no answer
    if (method === 'initialize') return void ok({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'routesphere', version: '1.0.0' } });
    const allowed = readTools().filter(([, t]) => t.roles.includes(req.user.role));
    if (method === 'tools/list') return void ok({ tools: allowed.map(([name, t]) => ({ name, description: t.description, inputSchema: z.toJSONSchema(t.input), annotations: { readOnlyHint: true } })) });
    if (method !== 'tools/call') return void fail(-32601, 'Unknown method');
    if (!allowed.some(([name]) => name === params.name)) return void fail(-32602, 'Unknown tool');
    try {
      ok({ content: [{ type: 'text', text: JSON.stringify(await callTool(req, String(params.name), params.arguments ?? {})) }] });
    } catch (err) {
      ok({ isError: true, content: [{ type: 'text', text: err instanceof z.ZodError ? 'The input is not valid' : reason(err) }] });
    }
  });
