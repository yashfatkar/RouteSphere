'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { Button, Card, Empty, Loading, Problem, Status, Table } from '@/components/ui';
import { api, type List, time } from '@/lib/api';

function Section({ title, status, empty, act }: { title: string; status: string; empty: string; act?: string }) {
  const client = useQueryClient();
  const list = useQuery({ queryKey: ['shipments', 'warehouse', status], queryFn: () => api<List>(`/shipments?status=${status}&pageSize=100`), refetchInterval: 8000 });
  const receive = useMutation({ mutationFn: (id: string) => api(`/shipments/${id}/receive`, 'POST'), onSettled: () => client.invalidateQueries({ queryKey: ['shipments'] }) });
  return (
    <Card title={`${title}${list.data ? ` (${list.data.total})` : ''}`}>
      <Problem error={list.error ?? receive.error} />
      {list.isPending ? <Loading /> : !list.data?.data.length ? <Empty>{empty}</Empty> : (
        <Table head={['Code', 'Receiver', 'Weight', 'Deliver by', 'Status', ...(act ? ['Action'] : [])]}>
          {list.data.data.map((s) => <tr key={s.id}><td><Link className="font-semibold text-road underline" href={`/shipment?id=${s.id}`}>{s.code}</Link></td><td>{s.receiver_name}</td><td>{s.weight_kg} kg</td><td className="whitespace-nowrap">{time(s.window_end)}</td><td><Status value={s.status} late={s.delayed} /></td>{act && <td><Button busy={receive.isPending && receive.variables === s.id} onClick={() => receive.mutate(s.id)}>{act}</Button></td>}</tr>)}
        </Table>
      )}
    </Card>
  );
}

export default function Warehouse() {
  return (
    <>
      <h1 className="text-4xl">Warehouse</h1>
      <Section title="Arriving" status="created" empty="No new parcels are expected." act="Receive" />
      <Section title="Came back" status="failed" empty="No parcels came back." act="Receive again" />
      <Section title="Ready to go" status="received" empty="No parcels are waiting." />
      <Section title="Being loaded" status="assigned" empty="No trip is being loaded." />
    </>
  );
}
