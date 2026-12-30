import { z } from 'zod';
import { Duty, JobStep, NewDriver, NewJob, NewVehicle } from './modules/fleet.js';
import { Receipt } from './modules/integrations.js';
import { Feedback, NewDoc, Question } from './modules/assistant.js';
import { NewShipment, Note, Proof } from './modules/shipments.js';
import { ToolCall } from './modules/tools.js';
import { GpsBody, NewTrip, PreviewTrip } from './modules/trips.js';

/** One line per endpoint: method, path, who may use it, what it does, and the body it takes. */
type Endpoint = [method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, who: string, summary: string, body?: z.ZodType];
export const endpoints: Endpoint[] = [
  ['post', '/auth/login', 'public', 'Sign in', z.object({ email: z.string(), password: z.string() })],
  ['post', '/auth/refresh', 'public', 'Get a new access token using the refresh cookie'],
  ['post', '/auth/logout', 'public', 'Sign out'],
  ['get', '/shipments', 'any role', 'List the shipments you may see. Filters: status, delayed, search, page, pageSize'],
  ['post', '/shipments', 'customer, dispatcher', 'Create a shipment', NewShipment],
  ['get', '/shipments/{id}', 'any role', 'One shipment with its history and proof of delivery'],
  ['get', '/shipments/{id}/tracking', 'any role', 'Arrival time, and the live position while it is on the road'],
  ['get', '/shipments/{id}/label', 'warehouse, dispatcher', 'Sample shipping label as text'],
  ['post', '/shipments/{id}/receive', 'warehouse', 'Mark as received in the warehouse'],
  ['post', '/shipments/{id}/cancel', 'customer, dispatcher', 'Cancel before it leaves', Note],
  ['post', '/shipments/{id}/deliver', 'driver', 'Deliver with name and signature', Proof],
  ['post', '/shipments/{id}/fail', 'driver', 'Report a failed delivery', Note],
  ['get', '/trips', 'dispatcher, admin, driver', 'List trips. A driver sees only their own'],
  ['post', '/trips/preview', 'dispatcher', 'Work out the best stop order without saving', PreviewTrip],
  ['post', '/trips', 'dispatcher', 'Create a trip. Needs an Idempotency-Key header', NewTrip],
  ['get', '/trips/{id}', 'dispatcher, admin, driver', 'One trip with its stops'],
  ['get', '/trips/{id}/path', 'dispatcher, admin', 'Location history of a trip'],
  ['post', '/trips/{id}/start', 'driver', 'Start a planned trip'],
  ['post', '/trips/{id}/cancel', 'dispatcher', 'Cancel a planned trip'],
  ['post', '/trips/{id}/gps', 'driver', 'Send one location event', GpsBody],
  ['post', '/trips/{id}/simulate', 'driver, dispatcher', 'Demo: move the vehicle a little'],
  ['get', '/warehouses', 'any role', 'List warehouses'],
  ['get', '/customers', 'dispatcher', 'List customers'],
  ['get', '/vehicles', 'dispatcher, admin', 'List vehicles'],
  ['post', '/vehicles', 'admin', 'Add a vehicle', NewVehicle],
  ['get', '/drivers', 'dispatcher, admin', 'List drivers'],
  ['post', '/drivers', 'admin', 'Add a driver with a login', NewDriver],
  ['patch', '/drivers/{id}', 'admin', 'Set on duty or off duty', Duty],
  ['get', '/maintenance', 'admin, dispatcher', 'List maintenance jobs'],
  ['post', '/maintenance', 'admin', 'Plan a maintenance job', NewJob],
  ['patch', '/maintenance/{id}', 'admin', 'Move a job to the workshop or finish it', JobStep],
  ['get', '/analytics', 'admin, dispatcher', 'Totals, on-time numbers and fleet report'],
  ['get', '/places', 'any role', 'Address search (sample map provider)'],
  ['get', '/notifications', 'any role', 'List messages'],
  ['post', '/notifications/{id}/retry', 'dispatcher, admin', 'Send a failed message again'],
  ['post', '/webhooks/messages', 'signed', 'Delivery receipt from the message provider. Needs an X-Signature header (HMAC SHA-256 of the body)', Receipt],
  ['post', '/assistant/ask', 'any role', 'Ask a question. The answer arrives as server-sent events: text, then done', Question],
  ['post', '/assistant/{id}/feedback', 'any role', 'Say if an answer helped, or correct it', Feedback],
  ['get', '/assistant/usage', 'admin', 'Assistant numbers for the last 7 days'],
  ['get', '/assistant/docs', 'admin', 'List help documents'],
  ['put', '/assistant/docs', 'admin', 'Add or change a help document', NewDoc],
  ['delete', '/assistant/docs/{id}', 'admin', 'Delete a help document'],
  ['get', '/helper/runs', 'dispatcher', 'List plans made by the dispatch helper'],
  ['post', '/helper/runs', 'dispatcher', 'Ask the helper for a trip plan'],
  ['post', '/helper/runs/{id}/approve', 'dispatcher', 'Approve a plan and create the trip'],
  ['post', '/helper/runs/{id}/reject', 'dispatcher', 'Reject a plan'],
  ['post', '/helper/mcp', 'any role', 'Read-only tools in Model Context Protocol format', ToolCall],
];

const error = { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };

export function openapi() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [method, path, who, summary, body] of endpoints) {
    const parameters: unknown[] = path.includes('{id}') ? [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }] : [];
    if (method === 'post' && path === '/trips') parameters.push({ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } });
    if (who === 'signed') parameters.push({ name: 'X-Signature', in: 'header', required: true, schema: { type: 'string' } });
    (paths[path] ??= {})[method] = {
      tags: [path.split('/')[1]], summary, description: `Allowed for: ${who}`, parameters,
      security: ['public', 'signed'].includes(who) ? [] : [{ bearer: [] }],
      ...(body && { requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(body, { io: 'input', target: 'draft-2020-12' }) } } } }),
      responses: { '2XX': { description: 'Success' }, '400': error, '401': error, '403': error, '404': error, '409': error, '422': error, '429': error, '503': error },
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'RouteSphere API', version: '1.0.0', description: 'Shipments, trips, live tracking and fleet. Lists return { data, page, pageSize, total }.' },
    servers: [{ url: '/api/v1' }],
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: { Error: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, fields: { type: 'object' }, requestId: { type: 'string' } } } } } },
    },
    paths,
  };
}
