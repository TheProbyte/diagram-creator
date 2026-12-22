// Picking several cards at once, on My Diagrams and Recently Deleted.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';
import { isCovered } from './keys';

export interface Picking {
  on: boolean;
  ids: string[];
  has: (id: string) => boolean;
  /** Tap one. With Shift held, everything between it and the last one too. */
  tap: (id: string, range?: boolean) => void;
  start: (id?: string) => void;
  all: () => void;
  stop: () => void;
}

/** `shown` is what is on the page right now, in order: a picked card that a search hides is not counted. */
export function usePicking(shown: string[]): Picking {
  const [on, setOn] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const last = useRef<string | null>(null);
  const stop = () => { setOn(false); setPicked(new Set()); last.current = null; };
  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => {
      if (isCovered() || (e.target as HTMLElement).closest?.('input, textarea, select')) return;
      if (e.key === 'Escape') stop();
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); setPicked(new Set(shown)); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  return {
    on, stop,
    ids: shown.filter((id) => picked.has(id)),
    has: (id) => picked.has(id),
    all: () => setPicked(new Set(shown)),
    start: (id) => { setOn(true); setPicked(new Set(id ? [id] : [])); last.current = id ?? null; },
    tap: (id, range) => {
      const from = range && last.current ? shown.indexOf(last.current) : -1, to = shown.indexOf(id);
      const next = new Set(picked);
      if (from >= 0) shown.slice(Math.min(from, to), Math.max(from, to) + 1).forEach((x) => next.add(x));
      else if (!next.delete(id)) next.add(id);
      last.current = id;
      setPicked(next);
    },
  };
}

/** The round check mark in a card's corner. On a computer it shows up when pointing at the card. */
export function PickMark({ picking: p, id, name }: { picking: Picking; id: string; name: string }) {
  return (
    <button className="pick" role="checkbox" aria-checked={p.has(id)} aria-label={`Select ${name}`} title="Select"
      onClick={(e) => { e.stopPropagation(); if (p.on) p.tap(id, e.shiftKey); else p.start(id); }}><Icon name="check" size={18} /></button>
  );
}

/** Bar at the bottom while picking: how many, and what to do with them. */
export function PickBar({ picking: p, total, children }: { picking: Picking; total: number; children: ReactNode }) {
  if (!p.on) return null;
  const n = p.ids.length;
  return (
    <div className="pick-bar" role="toolbar" aria-label="Selected diagrams">
      <b aria-live="polite">{n ? `${n} selected` : 'Tap the ones you want'}</b>
      {n < total && <button className="btn btn-ghost btn-sm" onClick={p.all}>Select all</button>}
      <span className="pick-do">{children}</span>
      <button className="icon-btn" onClick={p.stop} aria-label="Stop selecting" title="Done (Esc)"><Icon name="close" /></button>
    </div>
  );
}

/** Do the same thing to each one, a few at a time. Returns the ones that worked. */
export async function eachOf(ids: string[], run: (id: string) => Promise<unknown>): Promise<string[]> {
  const done: string[] = [], queue = [...ids];
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      const one = id;
      await run(one).then(() => done.push(one), () => {});
    }
  }));
  return done;
}
