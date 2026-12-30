'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Legend, Map, type Pin } from '@/components/map';
import { Signature } from '@/components/signature';
import { Button, Card, Empty, Field, Loading, Problem, Status } from '@/components/ui';
import { api, type List, type Row, time } from '@/lib/api';

/** Sends the phone's real position every 15 seconds while switched on. */
function ShareLocation({ tripId }: { tripId: string }) {
  const [on, setOn] = useState(false);
  const [note, setNote] = useState('');
  const last = useRef(0);
  useEffect(() => {
    if (!on) return;
    if (!navigator.geolocation) { setNote('This device cannot share its location.'); setOn(false); return; }
    const watch = navigator.geolocation.watchPosition(async ({ coords, timestamp }) => {
      if (Date.now() - last.current < 15_000) return;
      last.current = Date.now();
      try {
        const r = await api(`/trips/${tripId}/gps`, 'POST', { eventId: crypto.randomUUID(), lat: coords.latitude, lng: coords.longitude, recordedAt: new Date(timestamp).toISOString() });
        setNote(r.result === 'accepted' ? `Location sent at ${time(new Date().toISOString())}` : r.reason);
      } catch (e) { setNote((e as Error).message); }
    }, () => { setNote('Location permission was not given.'); setOn(false); }, { enableHighAccuracy: true });
    return () => navigator.geolocation.clearWatch(watch);
  }, [on, tripId]);
  return <div><Button tone="plain" aria-pressed={on} onClick={() => setOn(!on)}>{on ? 'Stop sharing location' : 'Share my location'}</Button><p role="status" className="mt-1 text-sm text-soft">{note}</p></div>;
}

function StopForm({ stop, refresh }: { stop: Row; refresh: () => void }) {
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [sign, setSign] = useState<string | null>(null);
  const [failing, setFailing] = useState(false);
  const save = useMutation({
    mutationFn: () => (failing ? api(`/shipments/${stop.id}/fail`, 'POST', { note }) : api(`/shipments/${stop.id}/deliver`, 'POST', { receivedBy: name, note: note || undefined, signaturePng: sign })),
    onSuccess: refresh,
  });
  return (
    <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
      {!failing && <Field label="Who took the parcel?"><input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></Field>}
      {!failing && <Signature name={name} onChange={setSign} />}
      <Field label={failing ? 'What went wrong?' : 'Note (optional)'}><input required={failing} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <Problem error={save.error} />
      <div className="flex flex-wrap gap-3">
        <Button type="submit" tone={failing ? 'danger' : 'main'} busy={save.isPending} disabled={!failing && !sign}>{failing ? 'Report failed delivery' : 'Mark as delivered'}</Button>
        <Button tone="plain" onClick={() => setFailing(!failing)}>{failing ? 'Go back' : 'Could not deliver'}</Button>
      </div>
      {!failing && !sign && <p className="text-sm text-soft">Add a signature to finish.</p>}
    </form>
  );
}

export default function Driver() {
  const client = useQueryClient();
  const open = useQuery({
    queryKey: ['my-trip'], refetchInterval: 8000,
    queryFn: async () => {
      const { data } = await api<List>('/trips?pageSize=10');
      const t = data.find((x) => ['planned', 'active'].includes(x.status));
      return t ? api(`/trips/${t.id}`) : null;
    },
  });
  const refresh = () => { client.invalidateQueries(); };
  const act = useMutation({ mutationFn: (what: string) => api(`/trips/${open.data!.id}/${what}`, 'POST'), onSettled: refresh });
  if (open.isPending) return <Loading />;
  if (open.error) return <Problem error={open.error} retry={open.refetch} />;
  const t = open.data;
  if (!t) return <><h1 className="text-4xl">My trip</h1><Empty>You have no trip right now. A new one will show here by itself.</Empty></>;
  const next = t.stops.find((s: any) => s.status === 'in_transit');
  const pins: Pin[] = [
    { lat: t.warehouse_lat, lng: t.warehouse_lng, label: t.warehouse_name, kind: 'warehouse' },
    ...t.stops.map((s: any) => ({ lat: s.lat, lng: s.lng, label: `${s.seq}. ${s.receiver_name}`, kind: ['assigned', 'in_transit'].includes(s.status) ? 'stop' : 'done' })),
    ...(t.lat != null ? [{ lat: t.lat, lng: t.lng, label: 'You', kind: 'vehicle' as const }] : []),
  ];
  return (
    <>
      <div className="flex flex-wrap items-center gap-4"><h1 className="text-4xl">My trip {t.code}</h1><Status value={t.status} /></div>
      <p className="text-lg">{t.plate}. {t.stops_left} of {t.stops_total} stops left. {t.total_km} km in total.</p>
      <Problem error={act.error} />
      {t.status === 'planned' && <Button busy={act.isPending} onClick={() => act.mutate('start')}>Start trip</Button>}
      <div className="grid gap-6 lg:grid-cols-2">
        {next && (
          <Card title={`Next stop: ${next.receiver_name}`}>
            <p className="mb-1">{next.address}</p><p className="mb-5 text-soft">{next.code}, {next.weight_kg} kg. Deliver by {time(next.window_end)}.</p>
            <StopForm key={next.id} stop={next} refresh={refresh} />
          </Card>
        )}
        <Card title="Route">
          <Map pins={pins} lines={[{ points: [[t.warehouse_lat, t.warehouse_lng], ...t.stops.map((s: any) => [s.lat, s.lng])] as [number, number][] }]} /><Legend />
          {t.status === 'active' && <div className="mt-4 flex flex-wrap items-start gap-3"><ShareLocation tripId={t.id} /><Button tone="plain" busy={act.isPending} onClick={() => act.mutate('simulate')}>Demo: move vehicle</Button></div>}
          <ol className="mt-5 space-y-3">{t.stops.map((s: any) => <li key={s.id} className="flex items-start gap-3"><b className="w-6 font-sign text-xl text-road">{s.seq}</b><span className="grow">{s.receiver_name}<br /><span className="text-sm text-soft">{s.address}</span></span><Status value={s.status} /></li>)}</ol>
        </Card>
      </div>
    </>
  );
}
