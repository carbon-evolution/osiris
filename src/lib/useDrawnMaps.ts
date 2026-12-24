'use client';

import { useEffect, useState } from 'react';
import { hasDay } from './temperatureDates';
import { mapQuery, type TempLayer } from './temperatureLayers';

const POLL_MS = 3000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Which temperature maps the server has finished drawing (#153). A new map takes up to
 * two minutes; tile requests left open that long use up all of the browser's connections
 * to OSIRIS and stall every other panel. So this asks with short requests, and the map
 * loads tiles only when they are ready.
 */
export function useDrawnMaps(layers: readonly TempLayer[], date: string): Record<string, 'ready' | 'failed'> {
  const [state, setState] = useState<Record<string, 'ready' | 'failed'>>({});
  const wanted = layers.filter((l) => !date || hasDay(l.source, date)).map((l) => mapQuery(l, date)).join(' ');

  useEffect(() => {
    let live = true;
    const watch = async (query: string) => {
      for (;;) {
        const status = await fetch(`/api/temperature/fieldtile?${query}&check=1`).then((r) => r.status, () => 0);
        if (!live) return;
        if (status !== 202) {
          setState((s) => ({ ...s, [query]: status === 200 ? 'ready' : 'failed' }));
          return;
        }
        await wait(POLL_MS);
        if (!live) return;
      }
    };
    if (wanted) wanted.split(' ').forEach((q) => void watch(q));
    return () => { live = false; };
  }, [wanted]);

  return state;
}
