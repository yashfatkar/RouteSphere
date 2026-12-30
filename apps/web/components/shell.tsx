'use client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { ApiError, home, logout, renew, type Role, type User } from '@/lib/api';
import { Loading } from './ui';

const Session = createContext<{ user: User | null; setUser: (u: User | null) => void }>({ user: null, setUser: () => {} });
export const useSession = () => useContext(Session);

const PAGES: [path: string, name: string, roles: Role[]][] = [
  ['/dashboard', 'Overview', ['dispatcher', 'admin']],
  ['/driver', 'My trip', ['driver']],
  ['/warehouse', 'Warehouse', ['warehouse']],
  ['/shipments', 'Shipments', ['dispatcher', 'admin', 'warehouse', 'customer', 'driver']],
  ['/trips', 'Trips', ['dispatcher', 'admin']],
  ['/helper', 'Trip helper', ['dispatcher']],
  ['/fleet', 'Fleet', ['admin', 'dispatcher']],
  ['/messages', 'Messages', ['dispatcher', 'admin', 'customer']],
  ['/assistant', 'Ask', ['dispatcher', 'admin', 'warehouse', 'customer', 'driver']],
];

export const Logo = () => (
  <span className="flex items-center gap-2 font-sign text-2xl font-semibold text-white">
    <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><path d="M6 24C6 14 22 16 22 5" fill="none" stroke="#f4b400" strokeWidth="3" strokeLinecap="round" strokeDasharray="1 6" /><circle cx="6" cy="24" r="3" fill="#fff" /><circle cx="22" cy="5" r="4" fill="#f4b400" /></svg>
    RouteSphere
  </span>
);

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({
    defaultOptions: { queries: { retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status < 500), staleTime: 2000 } },
  }));
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => { renew().then((u) => { setUser(u); setReady(true); }); }, []);
  return (
    <QueryClientProvider client={client}>
      <Session.Provider value={{ user, setUser }}>{ready ? <Frame>{children}</Frame> : <div className="p-8"><Loading /></div>}</Session.Provider>
    </QueryClientProvider>
  );
}

function Frame({ children }: { children: ReactNode }) {
  const { user } = useSession();
  const path = usePathname().replace(/\/$/, '') || '/';
  const router = useRouter();
  const page = PAGES.find(([p]) => path === p);
  const allowed = !page || (user && page[2].includes(user.role));

  useEffect(() => {
    if (!user && path !== '/') router.replace('/');
    else if (user && (path === '/' || !allowed)) router.replace(home[user.role]);
  }, [user, path, allowed, router]);

  if (!user) return path === '/' ? <>{children}</> : null;
  if (path === '/' || !allowed) return null;
  const active = ({ '/shipment': '/shipments', '/trip': user.role === 'driver' ? '/driver' : '/trips', '/new-trip': '/trips' } as Record<string, string>)[path] ?? path;
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only">Skip to content</a>
      <header className="bg-road-dark text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 pt-3">
          <Logo />
          <div className="flex items-center gap-4">
            <span>{user.name} <span className="text-white/70">({user.role})</span></span>
            <button type="button" className="underline underline-offset-4" onClick={async () => { await logout(); location.href = '/'; }}>Sign out</button>
          </div>
        </div>
        <nav aria-label="Main" className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-3 pt-2">
          {PAGES.filter(([, , roles]) => roles.includes(user.role)).map(([p, name]) => (
            <Link key={p} href={p} aria-current={active === p ? 'page' : undefined}
              className="whitespace-nowrap border-b-4 border-transparent px-2 pb-2 pt-1 text-white/85 hover:text-white aria-[current=page]:border-lamp aria-[current=page]:font-semibold aria-[current=page]:text-white">{name}</Link>
          ))}
        </nav>
      </header>
      <main id="main" className="mx-auto max-w-6xl space-y-6 px-4 py-8">{children}</main>
    </>
  );
}
