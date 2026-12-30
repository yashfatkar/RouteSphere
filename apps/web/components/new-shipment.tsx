'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { z } from 'zod';
import { api, ApiError } from '@/lib/api';
import { useSession } from './shell';
import { Button, Card, Field, Problem } from './ui';

export const Form = z.object({
  receiverName: z.string().trim().min(1, 'Enter the receiver’s name').max(100),
  place: z.string().min(1, 'Choose an area'),
  street: z.string().trim().min(1, 'Enter the house and street').max(200),
  weight: z.coerce.number('Enter the weight').positive('Weight must be more than 0').max(5000, 'Weight can be up to 5000 kg'),
  by: z.string().min(1, 'Choose a date and time').refine((v) => new Date(v) > new Date(), 'Choose a time in the future'),
  warehouseId: z.string().min(1, 'Choose a warehouse'),
  customerId: z.string(),
});

export function NewShipment({ done }: { done: () => void }) {
  const { user } = useSession();
  const client = useQueryClient();
  const [v, setV] = useState({ receiverName: '', place: '', street: '', weight: '', by: '', warehouseId: '', customerId: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const places = useQuery({ queryKey: ['places'], queryFn: () => api('/places'), staleTime: Infinity });
  const warehouses = useQuery({ queryKey: ['warehouses'], queryFn: () => api('/warehouses') });
  const staff = user!.role === 'dispatcher';
  const customers = useQuery({ queryKey: ['customers'], queryFn: () => api('/customers'), enabled: staff });
  const save = useMutation({
    mutationFn: (f: z.infer<typeof Form>) => {
      const place = places.data!.data.find((p: any) => p.name === f.place);
      return api('/shipments', 'POST', {
        receiverName: f.receiverName, address: `${f.street}, ${f.place}, Bangalore`, lat: place.lat, lng: place.lng, weightKg: f.weight, warehouseId: f.warehouseId,
        windowStart: new Date().toISOString(), windowEnd: new Date(f.by).toISOString(), ...(staff && { customerId: f.customerId }),
      });
    },
    onSuccess: () => { client.invalidateQueries({ queryKey: ['shipments'] }); done(); },
    onError: (e) => { if (e instanceof ApiError) setErrors({ receiverName: e.fields.receiverName!, weight: e.fields.weightKg!, by: e.fields.windowEnd! }); },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = Form.safeParse(v);
    const problems = r.success ? {} : Object.fromEntries(r.error.issues.map((i) => [String(i.path[0]), i.message]));
    if (staff && !v.customerId) Object.assign(problems, { customerId: 'Choose a customer' });
    setErrors(problems);
    if (r.success && !Object.keys(problems).length) save.mutate(r.data);
  };
  const bind = (k: keyof typeof v) => ({ value: v[k], onChange: (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value }) });
  return (
    <Card title="New shipment">
      <form noValidate onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {staff && <Field label="Customer" error={errors.customerId}><select {...bind('customerId')}><option value="">Choose…</option>{customers.data?.data.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
        <Field label="Receiver’s name" error={errors.receiverName}><input {...bind('receiverName')} /></Field>
        <Field label="House and street" error={errors.street}><input {...bind('street')} /></Field>
        <Field label="Area" error={errors.place}><select {...bind('place')}><option value="">Choose…</option>{places.data?.data.map((p: any) => <option key={p.name}>{p.name}</option>)}</select></Field>
        <Field label="Weight in kg" error={errors.weight}><input type="number" step="0.1" min="0" {...bind('weight')} /></Field>
        <Field label="Deliver by" error={errors.by}><input type="datetime-local" {...bind('by')} /></Field>
        <Field label="Send from" error={errors.warehouseId}><select {...bind('warehouseId')}><option value="">Choose…</option>{warehouses.data?.data.map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>
        <div className="space-y-3 sm:col-span-2"><Problem error={save.error ?? places.error ?? warehouses.error} /><Button type="submit" busy={save.isPending}>Create shipment</Button></div>
      </form>
    </Card>
  );
}
