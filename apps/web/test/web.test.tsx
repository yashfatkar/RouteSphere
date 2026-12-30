import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { NewShipment } from '@/components/new-shipment';
import { Problem, Status } from '@/components/ui';
import { api, ApiError, ask } from '@/lib/api';

vi.mock('@/components/shell', () => ({ useSession: () => ({ user: { role: 'customer' } }) }));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const calls: [string, RequestInit | undefined][] = [];
let answer: (url: string, init?: RequestInit) => Response;
beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => { calls.push([url, init]); return answer(url, init); });
});

it('shows plain status names and the late mark', () => {
  render(<Status value="in_transit" late />);
  expect(screen.getByText('On the way')).toBeTruthy();
  expect(screen.getByText('Late')).toBeTruthy();
});

it('shows server messages but never raw technical errors', () => {
  const { rerender } = render(<Problem error={new ApiError(409, 'CONFLICT', 'Driver is busy')} />);
  expect(screen.getByRole('alert').textContent).toContain('Driver is busy');
  rerender(<Problem error={new TypeError('x is undefined')} />);
  expect(screen.getByRole('alert').textContent).toContain('Cannot reach the server');
});

it('checks the new shipment form before sending anything', async () => {
  answer = () => json({ data: [] });
  render(<QueryClientProvider client={new QueryClient()}><NewShipment done={() => {}} /></QueryClientProvider>);
  fireEvent.click(screen.getByText('Create shipment'));
  await waitFor(() => expect(screen.getByText('Choose an area')).toBeTruthy());
  expect(calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

it('renews the session once and repeats the request', async () => {
  let expired = true;
  answer = (url) => {
    if (url.endsWith('/auth/refresh')) { expired = false; return json({ accessToken: 'new', user: {} }); }
    return expired ? json({ error: { message: 'Please sign in' } }, 401) : json({ ok: true });
  };
  expect(await Promise.all([api('/a'), api('/b')])).toEqual([{ ok: true }, { ok: true }]);
  expect(calls.filter(([u]) => u.endsWith('/auth/refresh'))).toHaveLength(1);
});

it('reads a streamed answer and reports one that is cut off', async () => {
  answer = () => new Response('event: text\ndata: "Hello "\n\nevent: text\ndata: "there"\n\nevent: done\ndata: {"id":"1"}\n\n');
  let text = '';
  expect(await ask('hi', new AbortController().signal, (p) => { text += p; })).toEqual({ id: '1' });
  expect(text).toBe('Hello there');
  answer = () => new Response('event: text\ndata: "Hel"\n\n');
  await expect(ask('hi', new AbortController().signal, () => {})).rejects.toThrow('cut off');
});
