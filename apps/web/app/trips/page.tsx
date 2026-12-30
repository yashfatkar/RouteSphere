'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { useSession } from '@/components/shell';
import { Card, Empty, Loading, Pager, Problem, Status, Table } from '@/components/ui';
import { api, type List, time } from '@/lib/api';

export default function Trips() {
  const { user } = useSession();
  const [page, setPage] = useState(1);
  const list = useQuery({ queryKey: ['trips', page], queryFn: () => api<List>(`/trips?page=${page}`), refetchInterval: 8000 });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-4xl">Trips</h1>{user!.role === 'dispatcher' && <Link href="/new-trip" className="rounded bg-road px-4 py-2 font-semibold text-white hover:bg-road-dark">Plan a trip</Link>}</div>
      <Card>
        <Problem error={list.error} retry={list.refetch} />
        {list.isPending ? <Loading /> : !list.data?.data.length ? <Empty>No trips yet.</Empty> : (
          <>
            <Table head={['Trip', 'Driver', 'Vehicle', 'Stops', 'Distance', 'Created', 'Status']}>
              {list.data.data.map((t) => <tr key={t.id}><td><Link className="font-semibold text-road underline" href={`/trip?id=${t.id}`}>{t.code}</Link></td><td>{t.driver_name}</td><td className="whitespace-nowrap">{t.plate}</td><td>{t.stops_total}</td><td>{t.total_km} km</td><td className="whitespace-nowrap">{time(t.created_at)}</td><td><Status value={t.status} /></td></tr>)}
            </Table>
            <Pager {...list.data} go={setPage} />
          </>
        )}
      </Card>
    </>
  );
}
