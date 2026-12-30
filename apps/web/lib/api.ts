export type Role = 'dispatcher' | 'driver' | 'warehouse' | 'customer' | 'admin';
export type User = { id: string; name: string; email: string; role: Role; driverId: string | null };
export type Row = Record<string, any>;
export type List = { data: Row[]; page: number; pageSize: number; total: number };

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public fields: Record<string, string> = {}) { super(message); }
}

const BASE = '/api/v1';
// The token stays in memory only, so other scripts cannot read it from browser storage.
let token: string | null = null;
let renewing: Promise<User | null> | null = null;

async function toError(res: Response) {
  const body = await res.json().catch(() => null);
  return new ApiError(res.status, body?.error?.code ?? 'NETWORK', body?.error?.message ?? 'The server did not answer. Please try again.', body?.error?.fields);
}

/** Uses the refresh cookie to stay signed in. Several calls at once share one renewal. */
export function renew(): Promise<User | null> {
  renewing ??= fetch(`${BASE}/auth/refresh`, { method: 'POST' })
    .then(async (res) => {
      if (!res.ok) { token = null; return null; }
      const body = await res.json();
      token = body.accessToken;
      return body.user as User;
    })
    .catch(() => null)
    .finally(() => { renewing = null; });
  return renewing;
}

export async function send(path: string, init: RequestInit = {}): Promise<Response> {
  const go = () => fetch(BASE + path, { ...init, headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  let res = await go();
  if (res.status === 401 && !path.startsWith('/auth/') && (await renew())) res = await go();
  if (!res.ok) throw await toError(res);
  return res;
}

export async function api<T = Row>(path: string, method = 'GET', body?: unknown, headers?: Record<string, string>): Promise<T> {
  const res = await send(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return (res.status === 204 ? null : await res.json()) as T;
}

export async function login(email: string, password: string): Promise<User> {
  const body = await api<{ accessToken: string; user: User }>('/auth/login', 'POST', { email, password });
  token = body.accessToken;
  return body.user;
}
export async function logout() {
  await api('/auth/logout', 'POST').catch(() => {});
  token = null;
}

/** Reads the assistant's answer piece by piece. */
export async function ask(question: string, signal: AbortSignal, onText: (piece: string) => void): Promise<Row> {
  const res = await send('/assistant/ask', { method: 'POST', body: JSON.stringify({ question }), signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new ApiError(0, 'CUT_OFF', 'The answer was cut off. Please ask again.');
    buffer += value;
    const parts = buffer.split('\n\n');
    buffer = parts.pop()!;
    for (const part of parts) {
      const [event, data] = part.split('\n').map((l) => l.slice(l.indexOf(': ') + 2));
      if (event === 'text') onText(JSON.parse(data!));
      if (event === 'done') return JSON.parse(data!);
    }
  }
}

export const time = (d?: string | null) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '–');
export const home: Record<Role, string> = { dispatcher: '/dashboard', admin: '/dashboard', driver: '/driver', warehouse: '/warehouse', customer: '/shipments' };
