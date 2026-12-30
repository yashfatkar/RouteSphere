'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { Legend, Map, type Pin } from '@/components/map';
import { Card, Empty, Loading, Problem, Status, Table } from '@/components/ui';
import { api, type List, time } from '@/lib/api';

export default function Dashboard() {
  const stats = useQuery({ queryKey: ['analytics'], queryFn: () => api('/analytics'), refetchInterval: 10_000 });
  const trips = useQuery({ queryKey: ['trips', 'active'], queryFn: () => api<List>('/trips?status=active&pageSize=100'), refetchInterval: 5000 });
  if (stats.isPending) return <Loading />;
  if (stats.error) return <Problem error={stats.error} retry={stats.refetch} />;
  const { byStatus, totals, daily, fleet } = stats.data;
  const count = (s: string) => byStatus.find((b: any) => b.status === s)?.count ?? 0;
  const most = Math.max(1, ...daily.map((d: any) => d.delivered));
  const tiles: [string, string | number, string][] = [
    ['In warehouse', count('received'), '/shipments?status=received'], ['On the way', count('in_transit'), '/shipments?status=in_transit'],
    ['Running late', totals.delayed_now, '/shipments?delayed=true'], ['On time', totals.delivered ? `${Math.round((totals.on_time / totals.delivered) * 100)}%` : '–', '/shipments?status=delivered'],
  ];
  const pins: Pin[] = (trips.data?.data ?? []).filter((t) => t.lat != null).map((t) => ({ lat: t.lat, lng: t.lng, kind: 'vehicle', label: `${t.plate}, ${t.driver_name}` }));
  return (
    <>
      <h1 className="text-4xl">Overview</h1>
      <dl className="grid grid-cols-2 divide-line rounded border border-line bg-white md:grid-cols-4 md:divide-x">
        {tiles.map(([name, value, href]) => (
          <Link key={name} href={href} className="p-5 hover:bg-paper"><dt className="text-soft">{name}</dt><dd className="font-sign text-5xl font-semibold">{value}</dd></Link>
        ))}
      </dl>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2"><Card title="Vehicles on the road"><Map pins={pins} /><Legend />{!pins.length && <p className="mt-3 text-soft">No vehicle is sending its position right now.</p>}</Card></div>
        <Card title="Delivered, last 7 days">
          <ol className="space-y-3">
            {daily.map((d: any) => (
              <li key={d.day} className="grid grid-cols-[4rem_1fr_2rem] items-center gap-2"><span className="text-soft">{new Date(`${d.day}T00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' })}</span><span className="h-4 rounded-sm bg-road" style={{ width: `${(d.delivered / most) * 100}%` }} /><span className="text-right font-semibold">{d.delivered}</span></li>
            ))}
          </ol>
        </Card>
      </div>
      <Card title="Fleet, last 30 days">
        {fleet ? (
          <Table head={['Vehicle', 'Distance', 'Location events', 'Last seen', 'Signal']}>
            {fleet.map((v: any) => <tr key={v.plate}><td className="font-semibold">{v.plate}</td><td>{v.km} km</td><td>{v.events}</td><td>{time(v.last_seen)}</td><td>{v.stale ? 'No recent signal' : 'Live'}</td></tr>)}
          </Table>
        ) : <Empty>The tracking service is not answering, so the fleet report is missing. Other numbers are correct.</Empty>}
      </Card>
      {!!trips.data?.data.length && (
        <Card title="Running trips"><Table head={['Trip', 'Driver', 'Vehicle', 'Stops left', 'Status']}>{trips.data.data.map((t) => <tr key={t.id}><td><Link className="font-semibold text-road underline" href={`/trip?id=${t.id}`}>{t.code}</Link></td><td>{t.driver_name}</td><td>{t.plate}</td><td>{t.stops_left} of {t.stops_total}</td><td><Status value={t.status} /></td></tr>)}</Table></Card>
      )}
    </>
  );
}
