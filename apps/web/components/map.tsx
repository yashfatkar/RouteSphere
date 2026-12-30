'use client';
import dynamic from 'next/dynamic';

export type { Pin } from './map-view';
// The map library needs a browser, so it is loaded only there.
export const Map = dynamic(() => import('./map-view'), { ssr: false, loading: () => <div className="h-96 rounded bg-line" /> });

export function Legend() {
  return (
    <ul className="mt-3 flex flex-wrap gap-4 text-sm text-soft">
      {[['#14231e', 'Warehouse'], ['#b3261e', 'Stop to visit'], ['#0a5a48', 'Finished stop'], ['#f4b400', 'Vehicle']].map(([c, name]) => (
        <li key={name} className="flex items-center gap-2"><span className="size-3 rounded-full" style={{ background: c }} />{name}</li>
      ))}
    </ul>
  );
}
