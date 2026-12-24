import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/feeds/serve', () => ({ withCache: (_k: string, _t: number, h: unknown) => h }));
import { CITIES } from './cities';
import { airQualityUrl, pm25Level, toStations } from './pm25';
import { GET } from './route';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const call = () => (GET as () => Promise<Response>)();

describe('air quality (#145)', () => {
  it('uses the EPA PM2.5 breakpoints', () => {
    expect([9, 9.1, 35.5, 55.5, 125.5, 225.5].map((v) => pm25Level(v).level)).toEqual(
      ['Good', 'Moderate', 'Unhealthy (Sensitive)', 'Unhealthy', 'Very Unhealthy', 'Hazardous']);
  });
  it('asks for every city and maps results in order, skipping cities with no value', () => {
    expect(new URL(airQualityUrl()).searchParams.get('latitude')?.split(',')).toHaveLength(CITIES.length);
    const s = toStations([{ current: { time: '2026-12-24T03:00', pm2_5: 8.8 } }, { current: { pm2_5: null } }, { current: { pm2_5: 0 } }]);
    expect(s.map((x) => [x.name, x.pm25])).toEqual([[CITIES[0][0], 8.8], [CITIES[2][0], 0]]);
    expect(s[0].lastUpdated).toBe('2026-12-24T03:00Z');
  });
  it('has unique ids', () => {
    expect(new Set(CITIES.map((c) => c[1] + c[0])).size).toBe(CITIES.length);
  });
  it('returns stations marked as modelled', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(CITIES.map(() => ({ current: { pm2_5: 12 } })))));
    expect(await (await call()).json()).toMatchObject({ total: CITIES.length, modelled: true });
  });
  it.each([[410, {}], [200, []]])('answers with an error, never an empty success (status %i)', async (status, body) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(body, { status })));
    const res = await call();
    expect(res.status).toBe(502);
    expect(await res.json()).toHaveProperty('error');
  });
});
