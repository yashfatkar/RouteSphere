'use client';
import { type FormEvent, useRef, useState } from 'react';
import { useSession } from '@/components/shell';
import { Button, Card, input, Problem } from '@/components/ui';
import { api, ask, type Role, type Row } from '@/lib/api';

type Turn = { question: string; text: string; done?: Row; error?: unknown; stopped?: boolean };
const IDEAS: Record<Role, string[]> = {
  dispatcher: ['Which shipments are running late?', 'How many shipments are waiting?', 'When should a driver take a break?'],
  admin: ['How many shipments are on the way?', 'When does a vehicle need an oil change?'],
  driver: ['What proof do I need for a delivery?', 'When should I take a break while driving?'],
  warehouse: ['How many shipments are waiting?', 'Which shipments failed?'],
  customer: ['How many shipments do I have?', 'Can I cancel a shipment?', 'Which shipments are on the way?'],
};

function Feedback({ id }: { id: string }) {
  const [state, setState] = useState<'ask' | 'fix' | 'saved'>('ask');
  const [text, setText] = useState('');
  const [error, setError] = useState<unknown>();
  const save = (helpful: boolean, correction?: string) => api(`/assistant/${id}/feedback`, 'POST', { helpful, correction }).then(() => setState('saved'), setError);
  if (state === 'saved') return <p className="text-sm text-soft">Thank you, saved.</p>;
  return (
    <div className="space-y-2 text-sm">
      <Problem error={error} />
      {state === 'ask' ? <p className="text-soft">Was this helpful? <button type="button" className="mx-2 text-road underline" onClick={() => save(true)}>Yes</button><button type="button" className="text-road underline" onClick={() => setState('fix')}>No</button></p> : (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); save(false, text); }}><input aria-label="What is the right answer?" placeholder="What is the right answer?" className={input} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} /><Button type="submit" tone="plain">Save</Button></form>
      )}
    </div>
  );
}

export default function Assistant() {
  const { user } = useSession();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState('');
  const [running, setRunning] = useState<AbortController | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const start = async (q: string) => {
    if (!q.trim() || running) return;
    const stop = new AbortController();
    const patch = (fn: (t: Turn) => Turn) => setTurns((all) => [...all.slice(0, -1), fn(all.at(-1)!)]);
    setRunning(stop); setQuestion('');
    setTurns((all) => [...all, { question: q, text: '' }]);
    try {
      const done = await ask(q, stop.signal, (piece) => patch((t) => ({ ...t, text: t.text + piece })));
      patch((t) => ({ ...t, done }));
    } catch (error) { patch((t) => (stop.signal.aborted ? { ...t, stopped: true } : { ...t, error })); }
    setRunning(null);
    box.current?.focus();
  };
  return (
    <>
      <h1 className="text-4xl">Ask about your deliveries</h1>
      <p className="max-w-2xl text-lg">Answers come only from records and help pages you are allowed to see. Always check the shipment page before you act.</p>
      {!turns.length && <div className="flex flex-wrap gap-3">{IDEAS[user!.role].map((i) => <Button key={i} tone="plain" onClick={() => start(i)}>{i}</Button>)}</div>}
      <div aria-live="polite" className="space-y-6">
        {turns.map((t, i) => (
          <Card key={i} title={t.question}>
            <p className="whitespace-pre-line">{t.text || (!t.error && !t.stopped && 'Looking…')}</p>
            {t.stopped && <p className="mt-2 text-soft">Stopped.</p>}
            <Problem error={t.error} />
            {t.done && (
              <div className="mt-4 space-y-3 border-t border-line pt-3">
                {!!t.done.sources.length && <p className="text-sm text-soft">Sources: {t.done.sources.map((s: any) => `[${s.n}] ${s.source}`).join(', ')}</p>}
                <Feedback id={t.done.id} />
              </div>
            )}
          </Card>
        ))}
      </div>
      <form className="flex gap-3" onSubmit={(e: FormEvent) => { e.preventDefault(); start(question); }}>
        <input ref={box} aria-label="Your question" placeholder="Type a question" maxLength={500} className={input} value={question} onChange={(e) => setQuestion(e.target.value)} />
        {running ? <Button tone="danger" onClick={() => running.abort()}>Stop</Button> : <Button type="submit" disabled={!question.trim()}>Ask</Button>}
      </form>
    </>
  );
}
