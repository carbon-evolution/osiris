'use client';

import { useEffect, useRef, useState } from 'react';
import { datedSource, hasDay, lastDay } from '@/lib/temperatureDates';
import { mapQuery, type TempLayer } from '@/lib/temperatureLayers';

/** OSIRIS — past-day picker for the temperature layers (#153), with the state of each map. */
export default function TempDate({ layers, date, onDate, drawn }: {
  layers: readonly TempLayer[]; date: string; onDate: (date: string) => void; drawn: Record<string, 'ready' | 'failed'>;
}) {
  const [value, setValue] = useState(date);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const min = layers.map((l) => datedSource(l.source)?.start ?? '9999').sort()[0];
  const max = layers.map((l) => lastDay(l.source)).sort().at(-1) ?? '';
  useEffect(() => () => clearTimeout(timer.current), []);

  const pick = (next: string) => {
    setValue(next);
    clearTimeout(timer.current);
    if (!next) onDate('');
    // Typing a year passes through other valid dates; wait for the last one.
    else if (next >= min && next <= max) timer.current = setTimeout(() => onDate(next), 700);
  };

  const notes = layers.flatMap((l) => {
    const s = datedSource(l.source);
    if (!s) return [];
    if (date && !hasDay(l.source, date)) return [`${s.label}: no map for this day (has ${s.start} to ${lastDay(l.source)}).`];
    const state = drawn[mapQuery(l, date)];
    if (state === 'ready') return [];
    return [state === 'failed' ? `${s.label}: the source did not answer. Try again in a few minutes.` : `${s.label}: drawing, up to 3 minutes the first time…`];
  });

  return (
    <div className="mt-2 pt-2 border-t border-[var(--border-primary)] text-[10px] font-mono text-[var(--text-primary)] leading-4">
      <label htmlFor="temp-date" className="block mb-1">Map date: <b>{date || 'latest'}</b></label>
      <div className="flex gap-1.5">
        <input
          id="temp-date" type="date" value={value} min={min} max={max}
          onChange={(e) => pick(e.target.value)}
          className="flex-1 min-w-0 px-1.5 py-1 rounded border border-[var(--border-primary)] bg-[var(--bg-panel-solid)] text-[11px] text-[var(--text-primary)]"
        />
        <button onClick={() => pick('')} disabled={!date && !value} className="px-2 rounded border border-[var(--border-primary)] disabled:opacity-40">Latest</button>
      </div>
      <div role="status">{notes.map((n) => <div key={n}>{n}</div>)}</div>
    </div>
  );
}
