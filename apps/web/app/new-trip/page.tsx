'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { Map, type Pin } from '@/components/map';
import { Button, Card, Empty, Field, Loading, Problem } from '@/components/ui';
import { api, type List, time } from '@/lib/api';

export default function NewTrip() {
  const router = useRouter();
  const client = useQueryClient();
  const [picked, setPicked] = useState<string[]>([]);
  const [vehicleId, setVehicle] = useState('');
  const [driverId, setDriver] = useState('');
  const key = useRef(crypto.randomUUID()); // the same key on every retry, so one plan makes one trip
  const ships = useQuery({ queryKey: ['shipments', 'ready'], queryFn: () => api<List>('/shipments?status=received&pageSize=100') });
  const vehicles = useQuery({ queryKey: ['vehicles'], queryFn: () => api('/vehicles') });
  const drivers = useQuery({ queryKey: ['drivers'], queryFn: () => api('/drivers') });
  const warehouses = useQuery({ queryKey: ['warehouses'], queryFn: () => api('/warehouses') });
  const preview = useMutation({ mutationFn: () => api('/trips/preview', 'POST', { vehicleId, shipmentIds: picked }) });
  const create = useMutation({
    mutationFn: () => api('/trips', 'POST', { vehicleId, driverId, shipmentIds: picked }, { 'idempotency-key': key.current }),
    onSuccess: (t) => { client.invalidateQueries(); router.push(`/trip?id=${t.id}`); },
  });
  const change = (fn: () => void) => { fn(); preview.reset(); create.reset(); key.current = crypto.randomUUID(); };
  if (ships.isPending || vehicles.isPending || drivers.isPending) return <Loading />;
  const failed = ships.error ?? vehicles.error ?? drivers.error;
  if (failed) return <Problem error={failed} />;

  const all = ships.data!.data;
  const load = all.filter((s) => picked.includes(s.id)).reduce((n, s) => n + s.weight_kg, 0);
  const plan = preview.data;
  const base = plan && warehouses.data?.data.find((w: any) => w.id === plan.warehouseId);
  const order = plan ? plan.stops.map((p: any) => ({ ...p, ...all.find((s) => s.id === p.id), late: p.late })).filter((s: any) => s.lat != null) : []; // the list refreshes after saving
  const pins: Pin[] = [...(base ? [{ lat: base.lat, lng: base.lng, label: base.name, kind: 'warehouse' as const }] : []), ...order.map((s: any) => ({ lat: s.lat, lng: s.lng, label: `${s.seq}. ${s.receiver_name}`, kind: 'stop' as const }))];
  return (
    <>
      <h1 className="text-4xl">Plan a trip</h1>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="1. Choose shipments" action={!!all.length && <Button tone="plain" onClick={() => change(() => setPicked(picked.length === all.length ? [] : all.map((s) => s.id)))}>{picked.length === all.length ? 'Clear all' : 'Choose all'}</Button>}>
          {all.length ? (
            <ul className="divide-y divide-line">
              {all.map((s) => <li key={s.id}><label className="flex cursor-pointer items-start gap-3 py-3"><input type="checkbox" className="mt-1 size-5 accent-road" checked={picked.includes(s.id)} onChange={(e) => change(() => setPicked(e.target.checked ? [...picked, s.id] : picked.filter((x) => x !== s.id)))} /><span><b className="font-semibold">{s.code}</b> {s.receiver_name}, {s.weight_kg} kg<br /><span className="text-sm text-soft">{s.address}. By {time(s.window_end)}</span></span></label></li>)}
            </ul>
          ) : <Empty>No shipment is waiting in a warehouse.</Empty>}
        </Card>
        <div className="space-y-6">
          <Card title="2. Choose vehicle and driver">
            <div className="space-y-4">
              <Field label="Vehicle"><select value={vehicleId} onChange={(e) => change(() => setVehicle(e.target.value))}><option value="">Choose…</option>{vehicles.data!.data.map((v: any) => <option key={v.id} value={v.id} disabled={v.on_trip || v.status !== 'active'}>{v.plate}, up to {v.capacity_kg} kg{v.on_trip ? ' (on a trip)' : v.status !== 'active' ? ' (workshop)' : ''}</option>)}</select></Field>
              <Field label="Driver"><select value={driverId} onChange={(e) => change(() => setDriver(e.target.value))}><option value="">Choose…</option>{drivers.data!.data.map((d: any) => <option key={d.id} value={d.id} disabled={d.on_trip || !d.available}>{d.name}{d.on_trip ? ' (on a trip)' : !d.available ? ' (off duty)' : ''}</option>)}</select></Field>
              <p>Total load: <b className="font-semibold">{load} kg</b></p>
              <Problem error={preview.error} />
              <Button tone="plain" disabled={!picked.length || !vehicleId} busy={preview.isPending} onClick={() => preview.mutate()}>Find best route</Button>
            </div>
          </Card>
          {plan && (
            <Card title="3. Check the route">
              <p className="mb-3">{plan.total_km} km, about {Math.round(plan.total_min)} minutes. Times are estimates.</p>
              <Map pins={pins} lines={[{ points: pins.map((p) => [p.lat, p.lng]) }]} />
              <ol className="mt-4 space-y-2">{order.map((s: any) => <li key={s.id} className="flex gap-3"><b className="w-6 font-sign text-xl text-road">{s.seq}</b><span>{s.code}, {s.receiver_name}, {time(s.eta_at)} {s.late && <b className="text-stop">(after the promised time)</b>}</span></li>)}</ol>
              <div className="mt-5 space-y-3"><Problem error={create.error} /><Button disabled={!driverId} busy={create.isPending} onClick={() => create.mutate()}>Create trip</Button>{!driverId && <p className="text-soft">Choose a driver first.</p>}</div>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
