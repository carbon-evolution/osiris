import { describe, expect, it, vi } from 'vitest';
import { fetchTemps } from './route';
import type { ClassifiedPoint } from './grid';

// 250 ocean points → 3 batches of 100/100/50.
const points: ClassifiedPoint[] = Array.from({ length: 250 }, (_, i) => ({
  lat: -75 + (i % 31) * 5,
  lng: -180 + Math.floor(i / 31) * 5,
  kind: 'ocean',
}));

describe('fetchTemps (#109)', () => {
  it('reports zero failed batches when every batch succeeds', async () => {
    const batch = vi.fn(async (_u: string, _f: string, pts: ClassifiedPoint[]) => pts.map(() => 20));
    const r = await fetchTemps(points, 'u', 'sea_surface_temperature', batch);
    expect(r.failedBatches).toBe(0);
    expect(r.features).toHaveLength(250);
    expect(batch).toHaveBeenCalledTimes(3);
  });

  it('counts a failed batch instead of silently dropping it', async () => {
    let n = 0;
    const batch = vi.fn(async (_u: string, _f: string, pts: ClassifiedPoint[]) => {
      if (n++ === 1) throw new Error('Open-Meteo 429');
      return pts.map(() => 20);
    });
    const r = await fetchTemps(points, 'u', 'sea_surface_temperature', batch);
    expect(r.failedBatches).toBe(1);
    expect(r.features).toHaveLength(150);
  });

  it('keeps per-point nulls (no data at that point) without counting a failure', async () => {
    const batch = vi.fn(async (_u: string, _f: string, pts: ClassifiedPoint[]) => pts.map((_, i) => (i % 2 ? null : 25)));
    const r = await fetchTemps(points, 'u', 'sea_surface_temperature', batch);
    expect(r.failedBatches).toBe(0);
    expect(r.features).toHaveLength(125);
    expect(r.features.every((f) => f.properties.temp === 25 && f.properties.kind === 'ocean')).toBe(true);
  });
});
