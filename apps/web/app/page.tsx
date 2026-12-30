'use client';
import { type FormEvent, useState } from 'react';
import { Logo, useSession } from '@/components/shell';
import { Button, Field, Problem } from '@/components/ui';
import { login } from '@/lib/api';

const DEMO = [['dispatcher', 'Dispatcher', 'plans trips'], ['driver', 'Driver', 'delivers parcels'], ['warehouse', 'Warehouse', 'receives parcels'], ['customer', 'Customer', 'sends and tracks parcels'], ['admin', 'Fleet admin', 'looks after vehicles']];

export default function Login() {
  const { setUser } = useSession();
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const signIn = async (email: string, password: string) => {
    setBusy(true); setError(undefined);
    try { setUser(await login(email, password)); } catch (e) { setError(e); setBusy(false); }
  };
  return (
    <main className="grid min-h-screen md:grid-cols-2">
      <div className="flex flex-col justify-between gap-10 bg-road-dark p-8 text-white md:p-12">
        <Logo />
        <div>
          <h1 className="max-w-md text-5xl text-white">Every parcel, from warehouse to doorstep.</h1>
          <p className="mt-4 max-w-md text-lg text-white/80">Plan trips, follow vehicles on the map, and collect proof of delivery.</p>
        </div>
        <p className="text-white/70">Demo project with made-up data.</p>
      </div>
      <div className="flex items-center p-8 md:p-12">
        <div className="w-full max-w-md space-y-8">
          <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); signIn(form.email, form.password); }}>
            <h2 className="text-3xl">Sign in</h2>
            <Field label="Email"><input type="email" required autoComplete="username" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <Field label="Password"><input type="password" required autoComplete="current-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
            <Problem error={error} />
            <Button type="submit" busy={busy} className="w-full">Sign in</Button>
          </form>
          <div>
            <h2 className="mb-3 text-xl">Try it as</h2>
            <ul className="divide-y divide-line border-y border-line">
              {DEMO.map(([email, name, what]) => (
                <li key={email}><button type="button" disabled={busy} className="flex w-full justify-between py-3 text-left hover:bg-white" onClick={() => signIn(`${email}@demo.test`, 'Demo@1234')}><b className="font-semibold text-road">{name}</b><span className="text-soft">{what}</span></button></li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </main>
  );
}
