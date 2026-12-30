'use client';
import { type ButtonHTMLAttributes, cloneElement, type ReactElement, type ReactNode, useId } from 'react';
import { ApiError } from '@/lib/api';

export function Button({ tone = 'main', busy, className = '', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'main' | 'plain' | 'danger'; busy?: boolean }) {
  const look = { main: 'bg-road text-white hover:bg-road-dark', plain: 'bg-white text-road border border-road hover:bg-road/10', danger: 'bg-white text-stop border border-stop hover:bg-stop/10' }[tone];
  return <button type="button" {...p} disabled={p.disabled || busy} aria-busy={busy} className={`min-h-10 rounded px-4 py-2 font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${look} ${className}`} />;
}

export function Card({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded border border-line bg-white p-5">
      {(title || action) && <div className="mb-4 flex flex-wrap items-center justify-between gap-3">{title && <h2 className="text-2xl">{title}</h2>}{action}</div>}
      {children}
    </section>
  );
}

export const input = 'w-full min-h-10 rounded border border-soft/60 bg-white px-3 py-2 aria-invalid:border-stop';
export function Field({ label, error, children }: { label: string; error?: string; children: ReactElement<any> }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block font-medium">{label}</label>
      {cloneElement(children, { id, className: `${input} ${children.props.className ?? ''}`, 'aria-invalid': error ? true : undefined, 'aria-describedby': error ? `${id}-e` : undefined })}
      {error && <p id={`${id}-e`} className="mt-1 text-sm text-stop">{error}</p>}
    </div>
  );
}

const LOOK: Record<string, string> = {
  created: 'bg-line text-ink', received: 'bg-sky-100 text-sky-900', assigned: 'bg-indigo-100 text-indigo-900', planned: 'bg-indigo-100 text-indigo-900',
  in_transit: 'bg-lamp text-ink', active: 'bg-lamp text-ink', delivered: 'bg-road text-white', completed: 'bg-road text-white', sent: 'bg-road text-white',
  failed: 'bg-red-100 text-stop', cancelled: 'bg-white text-soft border border-line', pending: 'bg-line text-ink', maintenance: 'bg-red-100 text-stop',
};
const NAME: Record<string, string> = { created: 'New', received: 'In warehouse', in_transit: 'On the way', active: 'Running', in_shop: 'In workshop' };
export function Status({ value, late }: { value: string; late?: boolean }) {
  const name = NAME[value] ?? value[0]!.toUpperCase() + value.slice(1).replace('_', ' ');
  return (
    <span className="inline-flex gap-1 whitespace-nowrap">
      <span className={`rounded-sm px-2 py-0.5 text-sm font-semibold ${LOOK[value] ?? 'bg-line'}`}>{name}</span>
      {late && !['delivered', 'cancelled'].includes(value) && <span className="rounded-sm bg-stop px-2 py-0.5 text-sm font-semibold text-white">Late</span>}
    </span>
  );
}

export function Problem({ error, retry }: { error: unknown; retry?: () => void }) {
  if (!error) return null;
  const message = error instanceof ApiError ? error.message : 'Cannot reach the server. Check your connection and try again.';
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded border border-stop bg-red-50 px-4 py-3 text-stop">
      <p>{message}</p>{retry && <Button tone="danger" onClick={retry}>Try again</Button>}
    </div>
  );
}
export const Loading = () => <p role="status" className="py-6 text-soft">Loading…</p>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="rounded border border-dashed border-line px-4 py-8 text-center text-soft">{children}</p>;

export function Pager({ page, pageSize, total, go }: { page: number; pageSize: number; total: number; go: (page: number) => void }) {
  const last = Math.max(1, Math.ceil(total / pageSize));
  if (last === 1) return null;
  return (
    <nav aria-label="Pages" className="mt-4 flex items-center gap-3">
      <Button tone="plain" disabled={page <= 1} onClick={() => go(page - 1)}>Previous</Button>
      <span>Page {page} of {last}</span>
      <Button tone="plain" disabled={page >= last} onClick={() => go(page + 1)}>Next</Button>
    </nav>
  );
}

export function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left [&_td]:border-t [&_td]:border-line [&_td]:py-3 [&_td]:pr-4 [&_th]:whitespace-nowrap [&_th]:pb-2 [&_th]:pr-4 [&_th]:font-medium [&_th]:text-soft">
        <thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
