'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { Button, Card, Empty, Loading, Problem } from '@/components/ui';
import { api, time } from '@/lib/api';

const STATE: Record<string, string> = { observe: 'Looking', plan: 'Planning', await_approval: 'Waiting for you', execute: 'Creating the trip', done: 'Trip created', rejected: 'Rejected', escalated: 'Needs a person' };

export default function Helper() {
  const client = useQueryClient();
  const runs = useQuery({ queryKey: ['runs'], queryFn: () => api('/helper/runs') });
  const act = useMutation({ mutationFn: (path: string) => api(`/helper/runs${path}`, 'POST'), onSettled: () => client.invalidateQueries() });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-4xl">Trip helper</h1><Button busy={act.isPending && act.variables === ''} onClick={() => act.mutate('')}>Suggest a trip</Button></div>
      <p className="max-w-2xl text-lg">The helper looks at waiting shipments, free drivers and free vehicles, then suggests one trip. Nothing happens until you approve it.</p>
      <Problem error={act.error ?? runs.error} />
      {runs.isPending ? <Loading /> : !runs.data?.data.length ? <Empty>No suggestions yet. Press “Suggest a trip”.</Empty> : runs.data.data.map((r: any) => (
        <Card key={r.id} title={STATE[r.state]} action={<span className="text-soft">{time(r.created_at)}</span>}>
          {r.proposal && (
            <dl className="mb-4 grid grid-cols-[7rem_1fr] gap-y-2 [&_dt]:text-soft">
              <dt>Driver</dt><dd>{r.proposal.driver}</dd><dt>Vehicle</dt><dd>{r.proposal.plate}</dd><dt>Load</dt><dd>{r.proposal.totalKg} kg</dd>
              <dt>Route</dt><dd>{r.proposal.totalKm} km, about {Math.round(r.proposal.totalMin)} minutes{r.proposal.late > 0 && <b className="text-stop"> ({r.proposal.late} would be late)</b>}</dd><dt>Stop order</dt><dd>{r.proposal.stops.join(' → ')}</dd>
            </dl>
          )}
          <details><summary className="cursor-pointer text-road">Show steps</summary><ol className="mt-2 list-decimal pl-6">{r.steps.map((s: any, i: number) => <li key={i}>{s.note}</li>)}</ol></details>
          {!r.proposal && <p className="mt-3">{r.message}</p>}
          {['await_approval', 'execute'].includes(r.state) && <div className="mt-4 flex gap-3"><Button busy={act.isPending} onClick={() => act.mutate(`/${r.id}/approve`)}>Approve and create trip</Button>{r.state === 'await_approval' && <Button tone="danger" disabled={act.isPending} onClick={() => act.mutate(`/${r.id}/reject`)}>Reject</Button>}</div>}
          {r.trip_id && <p className="mt-4"><Link className="font-semibold text-road underline" href={`/trip?id=${r.trip_id}`}>Open the trip</Link></p>}
        </Card>
      ))}
    </>
  );
}
