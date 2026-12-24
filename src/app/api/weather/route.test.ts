import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/feeds/serve', () => ({ withCache: (_k: string, _t: number, h: unknown) => h }));
vi.mock('@/lib/stealthFetch', () => ({ stealthFetch: (u: string, i?: RequestInit) => fetch(u, i) }));
import { createLastGood } from './lastGood';
import { GET } from './route';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const HOUR = 3600_000;
type E = { provider: 'A' | 'B'; id: number; expires?: string };

describe('weather sources (#146)', () => {
  it('keeps a failed source for 6 hours, without expired alerts', () => {
    let t = 0;
    const fill = createLastGood<'A' | 'B', E>(['A', 'B'], () => t);
    const a: E = { provider: 'A', id: 1 };
    const b: E[] = [{ provider: 'B', id: 2, expires: new Date(HOUR).toISOString() }, { provider: 'B', id: 3 }];
    expect(fill([a, ...b], new Set(['A', 'B'] as const)).failed).toEqual([]);
    t = 2 * HOUR;
    expect(fill([a], new Set(['A'] as const))).toEqual({ events: [a, b[1]], failed: ['B'] });
    t = 7 * HOUR;
    expect(fill([a], new Set(['A'] as const)).events).toEqual([a]);
  });

  it('keeps US alerts when the NWS body is cut off', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let cut = false;
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      const host = new URL(u).hostname;
      if (host === 'api.weather.gov') {
        if (cut) return { ok: true, json: async () => { throw new DOMException('aborted', 'AbortError'); } };
        return Response.json({ features: [{ geometry: { type: 'Point', coordinates: [-97, 35] }, properties: { id: 'x', event: 'Tornado Warning' } }] });
      }
      return Response.json(host === 'www.gdacs.org' ? { features: [] } : { events: [] });
    }));
    const get = async () => (await (GET as () => Promise<Response>)()).json();
    expect(await get()).toMatchObject({ total: 1, failedSources: [] });
    cut = true;
    expect(await get()).toMatchObject({ total: 1, failedSources: ['NOAA/NWS'], events: [{ id: 'nws-x' }] });
  });
});
