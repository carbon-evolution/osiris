import { describe, expect, it, vi } from 'vitest';
import { clampStep, fetchTemps, LAND_VAR, omPick, omQuery, SEA_VAR } from './route';
import type { ClassifiedPoint } from './grid';

// 250 ocean points → 3 batches of 100/100/50.
const points: ClassifiedPoint[] = Array.from({ length: 250 }, (_, i) => ({
  lat: -75 + (i % 31) * 5,
  lng: -180 + Math.floor(i / 31) * 5,
  kind: 'ocean',
}));

describe('clampStep (#130)', () => {
  it('accepts only the fixed grid sizes', () => {
    expect(['5', '10', '20'].map(clampStep)).toEqual([5, 10, 20]);
  });

  it('turns every other value into the default, so it cannot create new cache entries', () => {
    const junk = [null, '', 'abc', 'NaN', 'Infinity', '-5', '0', '1', '5.0001', '7', '19.99', '21'];
    expect(new Set(junk.map(clampStep))).toEqual(new Set([5]));
  });
});

describe('fetchTemps (#109)', () => {
  it('reports zero failed batches when every batch succeeds', async () => {
    const batch = vi.fn(async (_u: string, _f: unknown, pts: ClassifiedPoint[]) => pts.map(() => 20));
    const r = await fetchTemps(points, 'u', SEA_VAR, batch);
    expect(r.failedBatches).toBe(0);
    expect(r.features).toHaveLength(250);
    expect(batch).toHaveBeenCalledTimes(3);
  });

  it('counts a failed batch instead of silently dropping it', async () => {
    let n = 0;
    const batch = vi.fn(async (_u: string, _f: unknown, pts: ClassifiedPoint[]) => {
      if (n++ === 1) throw new Error('Open-Meteo 429');
      return pts.map(() => 20);
    });
    const r = await fetchTemps(points, 'u', SEA_VAR, batch);
    expect(r.failedBatches).toBe(1);
    expect(r.features).toHaveLength(150);
  });

  it('keeps per-point nulls (no data at that point) without counting a failure', async () => {
    const batch = vi.fn(async (_u: string, _f: unknown, pts: ClassifiedPoint[]) => pts.map((_, i) => (i % 2 ? null : 25)));
    const r = await fetchTemps(points, 'u', SEA_VAR, batch);
    expect(r.failedBatches).toBe(0);
    expect(r.features).toHaveLength(125);
    expect(r.features.every((f) => f.properties.temp === 25 && f.properties.kind === 'ocean')).toBe(true);
  });
});

describe('Open-Meteo variables (#113)', () => {
  it('land asks for today\'s daily mean in local time; sea for current SST', () => {
    expect(omQuery(LAND_VAR)).toBe('daily=temperature_2m_mean&timezone=auto&forecast_days=1');
    expect(omQuery(SEA_VAR)).toBe('current=sea_surface_temperature');
  });

  it('asks for exactly one past day when a date is given (#153)', () => {
    expect(omQuery({ ...LAND_VAR, date: '1985-07-01' })).toBe('daily=temperature_2m_mean&timezone=auto&start_date=1985-07-01&end_date=1985-07-01');
  });

  it('picks the daily value or the current value', () => {
    expect(omPick({ daily: { temperature_2m_mean: [24.5] } }, LAND_VAR)).toBe(24.5);
    expect(omPick({ current: { sea_surface_temperature: 28.1 } }, SEA_VAR)).toBe(28.1);
  });

  it('returns null for missing or non-numeric values', () => {
    expect(omPick({ daily: { temperature_2m_mean: [null] } }, LAND_VAR)).toBeNull();
    expect(omPick({ daily: {} }, LAND_VAR)).toBeNull();
    expect(omPick({ current: { sea_surface_temperature: null } }, SEA_VAR)).toBeNull();
    expect(omPick(undefined, LAND_VAR)).toBeNull();
  });
});
