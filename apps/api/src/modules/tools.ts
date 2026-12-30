import type { Request } from 'express';
import { z } from 'zod';
import type { Role } from '../auth.js';
import { one, rows } from '../db.js';
import { AppError, id, text } from '../http.js';
import { visibleTo } from './shipments.js';
import { createTrip, NewTrip, planRoute, PreviewTrip } from './trips.js';

/**
 * The complete list of things the dispatch helper can do. There is no tool that takes a
 * URL, SQL or a shell command. "write" tools never run without a person's approval.
 */
type Tool = { description: string; access: 'read' | 'write'; roles: Role[]; input: z.ZodType; run: (req: Request, input: any) => Promise<unknown> };

export const tools: Record<string, Tool> = {
  find_shipments: {
    description: 'List shipments the signed-in user may see, by status',
    access: 'read', roles: ['dispatcher', 'admin', 'warehouse', 'customer', 'driver'],
    input: z.object({ status: z.enum(['created', 'received', 'assigned', 'in_transit', 'delivered', 'failed', 'cancelled']) }).strict(),
    run: (req, { status }) => {
      const p: unknown[] = [status];
      return rows(
        `SELECT s.id, s.code, s.status, s.weight_kg, s.warehouse_id, s.window_end, s.delayed FROM shipments s
         WHERE s.status = $1 AND ${visibleTo(req.user, p)} ORDER BY s.window_end, s.code LIMIT 100`, p);
    },
  },
  free_fleet: {
    description: 'List drivers and vehicles that are ready for a new trip',
    access: 'read', roles: ['dispatcher', 'admin'],
    input: z.object({}).strict(),
    run: async () => ({
      drivers: await rows(`SELECT d.id, u.name FROM drivers d JOIN users u ON u.id = d.user_id WHERE d.available AND u.active
        AND NOT EXISTS (SELECT 1 FROM trips t WHERE t.driver_id = d.id AND t.status IN ('planned','active')) ORDER BY u.name`),
      vehicles: await rows(`SELECT v.id, v.plate, v.capacity_kg FROM vehicles v WHERE v.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM trips t WHERE t.vehicle_id = v.id AND t.status IN ('planned','active')) ORDER BY v.capacity_kg`),
    }),
  },
  preview_route: {
    description: 'Work out the best stop order for some shipments and a vehicle. Saves nothing',
    access: 'read', roles: ['dispatcher'], input: PreviewTrip.strict(),
    run: (req, input) => planRoute(input, req.id),
  },
  create_trip: {
    description: 'Create a trip. Runs only after a dispatcher approves the exact proposal',
    access: 'write', roles: ['dispatcher'], input: NewTrip.extend({ runId: id }).strict(),
    run: async (req, { runId, ...input }) => {
      const run = await one(`SELECT proposal FROM helper_runs WHERE id = $1 AND state = 'execute' AND decided_by IS NOT NULL`, [runId]);
      const same = run && JSON.stringify(NewTrip.parse(run.proposal)) === JSON.stringify(NewTrip.parse(input));
      if (!same) throw new AppError(403, 'NOT_APPROVED', 'This action was not approved');
      return createTrip(req, input, `helper:${runId}`);
    },
  },
};

export async function callTool(req: Request, name: string, input: unknown): Promise<any> {
  const tool = Object.hasOwn(tools, name) ? tools[name] : undefined;
  if (!tool) throw new AppError(404, 'UNKNOWN_TOOL', 'There is no such tool');
  if (!tool.roles.includes(req.user.role)) throw new AppError(403, 'FORBIDDEN', 'Your role cannot use this tool');
  return tool.run(req, tool.input.parse(input));
}

export const readTools = () => Object.entries(tools).filter(([, t]) => t.access === 'read');
export const ToolCall = z.object({ jsonrpc: z.literal('2.0'), id: z.union([z.string(), z.number()]).optional(), method: text(100), params: z.record(z.string(), z.unknown()).default({}) });
