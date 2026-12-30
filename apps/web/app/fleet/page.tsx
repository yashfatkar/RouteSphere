'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useSession } from '@/components/shell';
import { Button, Card, Field, Loading, Problem, Status, Table } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

type Input = { name: string; label: string; type?: string; options?: [string, string][] };

/** A small add form. The server checks the values and its messages show under each field. */
function AddForm({ title, path, inputs, numbers = [] }: { title: string; path: string; inputs: Input[]; numbers?: string[] }) {
  const client = useQueryClient();
  const save = useMutation({ mutationFn: (body: object) => api(path, 'POST', body), onSuccess: () => client.invalidateQueries() });
  const fields = save.error instanceof ApiError ? save.error.fields : {};
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const body = Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, numbers.includes(k) ? Number(v) : v]));
    save.mutate(body, { onSuccess: () => form.reset() });
  };
  return (
    <details className="mt-5 border-t border-line pt-4"><summary className="cursor-pointer font-semibold text-road">{title}</summary>
      <form className="mt-4 grid gap-4 sm:grid-cols-2" onSubmit={submit}>
        {inputs.map((i) => <Field key={i.name} label={i.label} error={fields[i.name]}>{i.options ? <select name={i.name} required>{i.options.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select> : <input name={i.name} type={i.type ?? 'text'} required />}</Field>)}
        <div className="space-y-3 sm:col-span-2"><Problem error={save.error} /><Button type="submit" busy={save.isPending}>Save</Button></div>
      </form>
    </details>
  );
}

export default function Fleet() {
  const { user } = useSession();
  const client = useQueryClient();
  const [error, setError] = useState<unknown>();
  const admin = user!.role === 'admin';
  const vehicles = useQuery({ queryKey: ['vehicles'], queryFn: () => api('/vehicles') });
  const drivers = useQuery({ queryKey: ['drivers'], queryFn: () => api('/drivers') });
  const jobs = useQuery({ queryKey: ['maintenance'], queryFn: () => api('/maintenance') });
  const change = useMutation({
    mutationFn: ([path, body]: [string, object]) => api(path, 'PATCH', body),
    onMutate: () => setError(undefined), onError: setError, onSettled: () => client.invalidateQueries(),
  });
  const show = (q: typeof vehicles, body: () => ReactNode) => (q.isPending ? <Loading /> : q.error ? <Problem error={q.error} retry={q.refetch} /> : body());
  return (
    <>
      <h1 className="text-4xl">Fleet</h1>
      <Problem error={error} />
      <Card title="Vehicles">
        {show(vehicles, () => <Table head={['Number', 'Type', 'Can carry', 'Status']}>{vehicles.data!.data.map((v: any) => <tr key={v.id}><td className="font-semibold">{v.plate}</td><td className="capitalize">{v.type}</td><td>{v.capacity_kg} kg</td><td>{v.on_trip ? <Status value="active" /> : v.status === 'active' ? 'Free' : <Status value={v.status} />}</td></tr>)}</Table>)}
        {admin && <AddForm title="Add a vehicle" path="/vehicles" numbers={['capacityKg']} inputs={[{ name: 'plate', label: 'Vehicle number' }, { name: 'type', label: 'Type', options: [['bike', 'Bike'], ['van', 'Van'], ['truck', 'Truck']] }, { name: 'capacityKg', label: 'Can carry (kg)', type: 'number' }]} />}
      </Card>
      <Card title="Drivers">
        {show(drivers, () => <Table head={['Name', 'Phone', 'Licence', 'Status', ...(admin ? ['Action'] : [])]}>{drivers.data!.data.map((d: any) => <tr key={d.id}><td className="font-semibold">{d.name}</td><td className="whitespace-nowrap">{d.phone}</td><td className="whitespace-nowrap">{d.licence_no}</td><td>{d.on_trip ? <Status value="active" /> : d.available ? 'Free' : 'Off duty'}</td>{admin && <td><Button tone="plain" onClick={() => change.mutate([`/drivers/${d.id}`, { available: !d.available }])}>{d.available ? 'Set off duty' : 'Set on duty'}</Button></td>}</tr>)}</Table>)}
        {admin && <AddForm title="Add a driver" path="/drivers" inputs={[{ name: 'name', label: 'Name' }, { name: 'phone', label: 'Phone', type: 'tel' }, { name: 'licenceNo', label: 'Licence number' }, { name: 'email', label: 'Email for sign-in', type: 'email' }, { name: 'password', label: 'First password', type: 'password' }]} />}
      </Card>
      <Card title="Maintenance">
        {show(jobs, () => <Table head={['Vehicle', 'Work', 'Due', 'Status', ...(admin ? ['Action'] : [])]}>{jobs.data!.data.map((m: any) => <tr key={m.id}><td className="font-semibold">{m.plate}</td><td>{m.title}</td><td className="whitespace-nowrap">{m.due_on}{m.overdue && <b className="text-stop"> overdue</b>}</td><td><Status value={m.status} /></td>{admin && <td>{m.status !== 'done' && <Button tone="plain" onClick={() => change.mutate([`/maintenance/${m.id}`, { status: m.status === 'scheduled' ? 'in_shop' : 'done' }])}>{m.status === 'scheduled' ? 'Send to workshop' : 'Mark as done'}</Button>}</td>}</tr>)}</Table>)}
        {admin && vehicles.data && <AddForm title="Plan maintenance" path="/maintenance" inputs={[{ name: 'vehicleId', label: 'Vehicle', options: vehicles.data.data.map((v: any) => [v.id, v.plate]) }, { name: 'title', label: 'Work to do' }, { name: 'dueOn', label: 'Due date', type: 'date' }]} />}
      </Card>
    </>
  );
}
