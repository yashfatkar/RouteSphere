'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { Legend, Map, type Pin } from '@/components/map';
import { useSession } from '@/components/shell';
import { Button, Card, Loading, Problem, Status, Table } from '@/components/ui';
import { api, type List, time } from '@/lib/api';

function Trip() {
  const id = useSearchParams().get('id') ?? '';
  const { user } = useSession();
  const client = useQueryClient();
  const staff = user!.role !== 'driver';
  const trip = useQuery({ queryKey: ['trip', id], queryFn: () => api(`/trips/${id}`), refetchInterval: 4000 });
  const path = useQuery({ queryKey: ['path', id], queryFn: () => api<List>(`/trips/${id}/path`), enabled: staff, refetchInterval: 8000 });
  const act = useMutation({ mutationFn: (what: string) => api(`/trips/${id}/${what}`, 'POST'), onSettled: () => client.invalidateQueries() });
  if (trip.isPending) return <Loading />;
  if (trip.error) return <Problem error={trip.error} retry={trip.refetch} />;
  const t = trip.data;
  const pins: Pin[] = [
    { lat: t.warehouse_lat, lng: t.warehouse_lng, label: t.warehouse_name, kind: 'warehouse' },
    ...t.stops.map((s: any) => ({ lat: s.lat, lng: s.lng, label: `${s.seq}. ${s.receiver_name}`, kind: ['assigned', 'in_transit'].includes(s.status) ? 'stop' : 'done' })),
    ...(t.lat != null ? [{ lat: t.lat, lng: t.lng, label: t.plate, kind: 'vehicle' as const }] : []),
  ];
  const planned: [number, number][] = [[t.warehouse_lat, t.warehouse_lng], ...t.stops.map((s: any) => [s.lat, s.lng])];
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-4"><h1 className="text-4xl">{t.code}</h1><Status value={t.status} /></div>
        {user!.role === 'dispatcher' && t.status === 'planned' && <Button tone="danger" busy={act.isPending} onClick={() => act.mutate('cancel')}>Cancel trip</Button>}
        {user!.role === 'dispatcher' && t.status === 'active' && <Button tone="plain" busy={act.isPending} onClick={() => act.mutate('simulate')}>Demo: move vehicle</Button>}
      </div>
      <Problem error={act.error} />
      <p className="text-lg">{t.driver_name} with {t.plate}. {t.total_km} km, about {Math.round(t.total_min)} minutes.{t.position_at && ` Last seen ${time(t.position_at)}.`}</p>
      <Card title="Map"><Map pins={pins} lines={[{ points: planned }, { points: (path.data?.data ?? []).map((p) => [p.lat, p.lng]), solid: true }]} /><Legend /><p className="mt-2 text-sm text-soft">Dotted line: planned order. Solid line: where the vehicle really went.</p></Card>
      <Card title="Stops"><Table head={['Order', 'Shipment', 'Receiver', 'Planned time', 'Status']}>{t.stops.map((s: any) => <tr key={s.id}><td className="font-sign text-xl font-semibold text-road">{s.seq}</td><td><Link className="font-semibold text-road underline" href={`/shipment?id=${s.id}`}>{s.code}</Link></td><td>{s.receiver_name}</td><td className="whitespace-nowrap">{time(s.eta_at)}</td><td><Status value={s.status} /></td></tr>)}</Table></Card>
    </>
  );
}
export default function Page() { return <Suspense><Trip /></Suspense>; }
