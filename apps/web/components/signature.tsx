'use client';
import { useRef } from 'react';
import { Button } from './ui';

/** A box to sign in with a finger or mouse. A typed name works too, for people who cannot draw. */
export function Signature({ onChange, name }: { onChange: (png: string | null) => void; name: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const pen = () => {
    const c = canvas.current!.getContext('2d')!;
    c.lineWidth = 3; c.lineCap = 'round'; c.strokeStyle = c.fillStyle = '#14231e';
    return c;
  };
  const at = (e: React.PointerEvent): [number, number] => {
    const box = canvas.current!.getBoundingClientRect();
    return [((e.clientX - box.left) / box.width) * 600, ((e.clientY - box.top) / box.height) * 180];
  };
  const save = () => onChange(canvas.current!.toDataURL('image/png'));
  const clear = () => { pen().clearRect(0, 0, 600, 180); onChange(null); };
  return (
    <div>
      <p className="mb-1 font-medium">Signature</p>
      <canvas ref={canvas} width={600} height={180} aria-label="Sign here" role="img" className="w-full touch-none rounded border border-soft/60 bg-white"
        onPointerDown={(e) => { drawing.current = true; e.currentTarget.setPointerCapture(e.pointerId); const c = pen(); c.beginPath(); c.moveTo(...at(e)); }}
        onPointerMove={(e) => { if (drawing.current) { const c = pen(); c.lineTo(...at(e)); c.stroke(); } }}
        onPointerUp={() => { if (drawing.current) { drawing.current = false; save(); } }} />
      <div className="mt-2 flex gap-2">
        <Button tone="plain" onClick={clear}>Clear</Button>
        <Button tone="plain" disabled={!name.trim()} onClick={() => { clear(); const c = pen(); c.font = 'italic 48px cursive'; c.fillText(name, 30, 110, 540); save(); }}>Sign with typed name</Button>
      </div>
    </div>
  );
}
