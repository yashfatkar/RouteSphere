'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { type FormEvent, Suspense, useState } from 'react';
import { Legend, Map, type Pin } from '@/components/map';
import { useSession } from '@/components/shell';
import { Button, Card, Field, Loading, Problem, Status } from '@/components/ui';
import { api, send, time } from '@/lib/api';

function Shipment() {
  const id = useSearchParams().get('id') ?? '';
  const { user } = useSession();
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const [label, setLabel] = useState('');
  const s = useQuery({ queryKey: ['shipment', id], queryFn: () => api(`/shipments/${id}`), refetchInterval: 5000 });
  const track = useQuery({ queryKey: ['tracking', id], queryFn: () => api(`/shipments/${id}/tracking`), refetchInterval: 5000 });
  const cancel = useMutation({ mutationFn: () => api(`/shipments/${id}/cancel`, 'POST', { note: reason }), onSuccess: () => client.invalidateQueries() });
  const print = useMutation({ mutationFn: async () => setLabel(await (await send(`/shipments/${id}/label`)).text()) });
  if (s.isPending) return <Loading />;
  if (s.error) return <Problem error={s.error} retry={s.refetch} />;
  const d = s.data, t = track.data;
  const pins: Pin[] = [{ lat: d.lat, lng: d.lng, label: `${d.receiver_name}`, kind: d.status === 'delivered' ? 'done' : 'stop' }];
  if (t?.position) pins.push({ ...(t.position as { lat: number; lng: number }), label: 'Vehicle', kind: 'vehicle' });
  return (
    <>
      <div className="flex flex-wrap items-center gap-4"><h1 className="text-4xl">{d.code}</h1><Status value={d.status} late={d.delayed} /></div>
      {t?.eta && (
        <div className="rounded border-l-8 border-lamp bg-white px-5 py-4">
          <p className="text-soft">{t.etaSource === 'live' ? 'Arriving about' : 'Planned arrival'}</p>
          <p className="font-sign text-4xl font-semibold">{time(t.eta)}</p>
          {t.stopsBefore != null && <p className="text-soft">{t.stopsBefore === 0 ? 'This is the next stop.' : `${t.stopsBefore} ${t.stopsBefore === 1 ? 'stop' : 'stops'} before this one.`}</p>}
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2"><Card title="Map"><Map pins={pins} /><Legend /></Card></div>
        <Card title="Journey">
          <ol className="border-l-2 border-dashed border-road pl-5">
            {d.history.map((h: any, i: number) => <li key={i} className="relative pb-5 last:pb-0"><span className="absolute -left-[27px] top-1.5 size-3 rounded-full bg-road" /><Status value={h.status} /><p className="mt-1 text-sm text-soft">{time(h.at)}</p>{h.note && <p className="text-sm">{h.note}</p>}</li>)}
          </ol>
        </Card>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Details">
          <dl className="grid grid-cols-[8rem_1fr] gap-y-3 [&_dt]:text-soft">
            <dt>Receiver</dt><dd>{d.receiver_name}</dd><dt>Address</dt><dd>{d.address}</dd><dt>Customer</dt><dd>{d.customer_name}</dd>
            <dt>From</dt><dd>{d.warehouse_name}</dd><dt>Weight</dt><dd>{d.weight_kg} kg</dd><dt>Deliver by</dt><dd>{time(d.window_end)}</dd>
          </dl>
        </Card>
        {d.proof && <Card title="Proof of delivery"><p>Received by <b className="font-semibold">{d.proof.received_by}</b> on {time(d.proof.created_at)}</p>{d.proof.note && <p className="mt-2">{d.proof.note}</p>}{/* eslint-disable-next-line @next/next/no-img-element */}<img src={d.proof.signature_png} alt={`Signature of ${d.proof.received_by}`} className="mt-3 max-h-36 rounded border border-line" /></Card>}
        {['warehouse', 'dispatcher'].includes(user!.role) && <Card title="Label" action={<Button tone="plain" busy={print.isPending} onClick={() => print.mutate()}>Show label</Button>}><Problem error={print.error} />{label ? <pre className="overflow-x-auto rounded border border-ink p-4 text-sm">{label}</pre> : <p className="text-soft">A sample label to stick on the parcel.</p>}</Card>}
        {['customer', 'dispatcher'].includes(user!.role) && ['created', 'received', 'failed'].includes(d.status) && (
          <Card title="Cancel shipment">
            <form className="space-y-3" onSubmit={(e: FormEvent) => { e.preventDefault(); cancel.mutate(); }}>
              <Field label="Reason"><input required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
              <Problem error={cancel.error} /><Button type="submit" tone="danger" busy={cancel.isPending}>Cancel shipment</Button>
            </form>
          </Card>
        )}
      </div>
    </>
  );
}
export default function Page() { return <Suspense><Shipment /></Suspense>; }
