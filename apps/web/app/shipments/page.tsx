'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { NewShipment } from '@/components/new-shipment';
import { useSession } from '@/components/shell';
import { Button, Card, Empty, input, Loading, Pager, Problem, Status, Table } from '@/components/ui';
import { api, type List, time } from '@/lib/api';

function Shipments() {
  const { user } = useSession();
  const params = useSearchParams();
  const [f, setF] = useState({ status: params.get('status') ?? '', delayed: params.get('delayed') ?? '', search: '', page: 1 });
  const [adding, setAdding] = useState(false);
  const query = new URLSearchParams(Object.entries(f).filter(([, v]) => v).map(([k, v]) => [k, String(v)]));
  const list = useQuery({ queryKey: ['shipments', query.toString()], queryFn: () => api<List>(`/shipments?${query}`), placeholderData: (old) => old, refetchInterval: 10_000 });
  const canAdd = user!.role === 'customer' || user!.role === 'dispatcher';
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-4xl">Shipments</h1>{canAdd && <Button onClick={() => setAdding(!adding)}>{adding ? 'Close form' : 'New shipment'}</Button>}</div>
      {adding && <NewShipment done={() => setAdding(false)} />}
      <Card>
        <div className="mb-5 flex flex-wrap gap-3">
          <input aria-label="Search" placeholder="Search code, name or address" className={`${input} sm:max-w-xs`} value={f.search} onChange={(e) => setF({ ...f, search: e.target.value, page: 1 })} />
          <select aria-label="Status" className={`${input} sm:max-w-44`} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value, page: 1 })}>
            <option value="">All statuses</option>
            {[['created', 'New'], ['received', 'In warehouse'], ['assigned', 'Assigned'], ['in_transit', 'On the way'], ['delivered', 'Delivered'], ['failed', 'Failed'], ['cancelled', 'Cancelled']].map(([v, n]) => <option key={v} value={v}>{n}</option>)}
          </select>
          <label className="flex items-center gap-2"><input type="checkbox" className="size-5 accent-road" checked={f.delayed === 'true'} onChange={(e) => setF({ ...f, delayed: e.target.checked ? 'true' : '', page: 1 })} />Late only</label>
        </div>
        <Problem error={list.error} retry={list.refetch} />
        {list.isPending && <Loading />}
        {list.data && (list.data.data.length ? (
          <>
            <Table head={['Code', 'Receiver', 'Address', 'Deliver by', 'Status']}>
              {list.data.data.map((s) => <tr key={s.id}><td><Link className="whitespace-nowrap font-semibold text-road underline" href={`/shipment?id=${s.id}`}>{s.code}</Link></td><td>{s.receiver_name}</td><td className="min-w-52">{s.address}</td><td className="whitespace-nowrap">{time(s.window_end)}</td><td><Status value={s.status} late={s.delayed} /></td></tr>)}
            </Table>
            <Pager {...list.data} go={(page) => setF({ ...f, page })} />
          </>
        ) : <Empty>No shipments match.</Empty>)}
      </Card>
    </>
  );
}
export default function Page() { return <Suspense><Shipments /></Suspense>; }
