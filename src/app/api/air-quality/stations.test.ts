import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/feeds/serve', () => ({ withCache: (_k: string, _t: number, h: unknown) => h }));
import { DATASETS, EUROPE_DATASETS, GLOBAL_DATASETS, levelOf, MAP_DATASETS } from '@/lib/airQuality';
import { CITIES } from './cities';
import { airQualityUrl, ALL_CITIES, EUROPE_CITIES, mergeForecasts, toForecasts, toStations } from './stations';
import { GET } from './route';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const call = () => GET(new Request('http://x/api/air-quality'));
const levels = (key: string, values: number[]) => values.map((v) => levelOf(key, v)?.level);

describe('air quality levels', () => {
  it('uses the published bands', () => {
    expect(levels('pm2_5', [9, 9.1, 35.5, 55.5, 125.5, 225.5])).toEqual(
      ['Good', 'Moderate', 'Unhealthy (Sensitive)', 'Unhealthy', 'Very Unhealthy', 'Hazardous']);
    expect(levels('us_aqi', [50, 51, 301, 1371])).toEqual(['Good', 'Moderate', 'Hazardous', 'Hazardous']);
    expect(levels('ozone', [60, 61, 120, 181])).toEqual(['Good', 'Fair', 'Moderate', 'Extremely poor']);
    expect(levels('uv_index', [0, 2.4, 2.5, 11])).toEqual(['Low', 'Low', 'Moderate', 'Extreme']);
  });
  it('gives no level to a dataset without an official scale', () => {
    expect(levelOf('methane', 1400)).toBeNull();
    expect(MAP_DATASETS.every((d) => d.bands && d.scale)).toBe(true);
  });
  it('has unique keys, and stays within 2 calls per city', () => {
    expect(new Set(DATASETS.map((d) => d.key)).size).toBe(DATASETS.length);
    expect(GLOBAL_DATASETS.length).toBeLessThanOrEqual(20);
    expect(EUROPE_DATASETS.length).toBeLessThanOrEqual(10);
  });
});

describe('air quality stations', () => {
  const time = ['2026-12-24T04:00', '2026-12-24T05:00', '2026-12-24T06:00'];
  const at = (t: string) => Date.parse(t);

  it('asks for every city, and has unique city ids', () => {
    expect(new URL(airQualityUrl(ALL_CITIES, GLOBAL_DATASETS)).searchParams.get('latitude')?.split(',')).toHaveLength(CITIES.length);
    expect(new Set(CITIES.map((c) => c[1] + c[0])).size).toBe(CITIES.length);
    const europe = EUROPE_CITIES.map((c) => CITIES[c.city][0]);
    expect(europe).toContain('Berlin');
    expect(europe).not.toContain('Taipei');
  });

  it('picks the value for the current hour, and the last one when the forecast has run out', () => {
    const f = toForecasts(ALL_CITIES, GLOBAL_DATASETS, [{ hourly: { time, pm2_5: [8, 12, 40], ozone: [null, 0, null], dust: [null, null, null] } }]);
    expect(toStations(f, at('2026-12-24T05:59:00Z'))[0]).toMatchObject({
      name: CITIES[0][0], values: { pm2_5: 12, ozone: 0 }, pm25: 12, level: 'Moderate', lastUpdated: '2026-12-24T05:00Z',
    });
    expect(toStations(f, at('2026-12-24T04:10:00Z'))[0].values).toEqual({ pm2_5: 8 });
    expect(toStations(f, at('2026-12-26T00:00:00Z'))[0]).toMatchObject({ pm25: 40, lastUpdated: '2026-12-24T06:00Z' });
  });

  it('adds the Europe-only values to the right city, and only for the same hours', () => {
    const world = [{ city: 0, time, values: { ozone: [1, 1, 1] } }, { city: 5, time, values: { ozone: [2, 2, 2] } }];
    const extra = { city: 5, time, values: { ammonia: [3, 3, 3] } };
    expect(mergeForecasts(world, [extra]).map((f) => Object.keys(f.values))).toEqual([['ozone'], ['ozone', 'ammonia']]);
    expect(mergeForecasts(world, [{ ...extra, time: time.slice(1) }])[1].values).toEqual({ ozone: [2, 2, 2] });
  });
});

describe('/api/air-quality', () => {
  const now = new Date().toISOString().slice(0, 13) + ':00';
  const stub = (europeStatus: number) => vi.stubGlobal('fetch', vi.fn(async (u: string) => {
    const q = new URL(u).searchParams;
    const n = q.get('latitude')!.split(',').length;
    const keys = q.get('hourly')!.split(',');
    if (keys.includes('ammonia') && europeStatus !== 200) return Response.json({}, { status: europeStatus });
    return Response.json(Array.from({ length: n }, () => ({ hourly: { time: [now], ...Object.fromEntries(keys.map((k) => [k, [1]])) } })));
  }));

  it('returns all datasets, marked as modelled', async () => {
    stub(200);
    const body = await (await call()).json();
    expect(body).toMatchObject({ total: CITIES.length, modelled: true });
    const count = (name: string) => Object.keys(body.stations.find((s: { name: string }) => s.name === name).values).length;
    expect([count('Taipei'), count('Berlin')]).toEqual([GLOBAL_DATASETS.length, DATASETS.length]);
  });
  it('still works when the Europe-only request fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stub(400);
    expect(await (await call()).json()).toMatchObject({ total: CITIES.length });
  });
  it.each([[410, {}], [200, []]])('answers with an error, never an empty success (status %i)', async (status, body) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(body, { status })));
    const res = await call();
    expect(res.status).toBe(502);
    expect(await res.json()).toHaveProperty('error');
  });
});
