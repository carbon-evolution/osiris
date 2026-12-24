import { afterEach, describe, expect, it, vi } from 'vitest';
import { passThroughCache, stubFetch } from '@/test/http';
vi.mock('@/lib/feeds/serve', () => passThroughCache());
vi.mock('@/lib/guard', () => ({ guardRequest: async () => null }));
import { GET } from './route';
import { GET as HISTORY } from './history/route';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const call = (h: (r: Request) => Promise<Response>, qs = 'lat=25.1&lng=121.5') => h(new Request(`http://x/api/climate?${qs}`));

/** Every day (or hour) asked for, with one constant value per variable. */
function answer(url: string, seaLat = 25.1): Response {
  const q = new URL(url).searchParams;
  const start = Date.parse(q.get('start_date') ?? new Date().toISOString().slice(0, 10));
  const end = Date.parse(q.get('end_date') ?? new Date().toISOString().slice(0, 10));
  const days = Array.from({ length: Math.round((end - start) / 86_400_000) + 1 }, (_, i) => new Date(start + i * 86_400_000).toISOString().slice(0, 10));
  const body: Record<string, unknown> = { latitude: seaLat, longitude: 121.5, elevation: 12 };
  if (q.has('current')) body.current = { sea_surface_temperature: 22, wave_height: null };
  if (q.has('hourly')) body.hourly = { time: days.flatMap((d) => Array.from({ length: 24 }, () => d)), [q.get('hourly')!]: days.flatMap(() => Array(24).fill(7.2)) };
  if (q.has('monthly')) body.monthly = { time: ['2027-01-01'], temperature_2m_mean: [16], temperature_2m_anomaly: [1.1] };
  if (q.has('daily')) {
    const name = q.get('daily')!;
    const models = q.get('models')?.split(',');
    const value = url.includes('climate-api') ? (q.get('start_date')! > '2040' ? 21.5 : 20) : 7.2;
    const keys = url.includes('climate-api') ? models!.map((m) => `${name}_${m}`) : [name];
    body.daily = { time: days, ...Object.fromEntries(keys.map((k) => [k, days.map(() => value)])) };
  }
  return Response.json(body);
}

describe('/api/climate (#153)', () => {
  it('fills every section', async () => {
    stubFetch((u) => answer(u));
    const body = await (await call(GET)).json();
    expect(body).toMatchObject({ elevation: 12, failed: [], seasonal: [{ month: '2027-01', mean: 16, anomaly: 1.1 }], river: { now: 7.2, mean: 7.2 }, sea: { distanceKm: 0, now: { temperature: 22 } } });
    expect(body).not.toHaveProperty('error');
    expect(body.solar[0][1]).toBe(2); // 7.2 MJ/m² = 2 kWh/m²
    expect(body.pm25.length).toBeGreaterThan(12);
  });
  it('leaves the sea out far from the coast', async () => {
    stubFetch((u) => answer(u, 27));
    expect((await (await call(GET)).json()).sea).toBeNull();
  });
  it('names a section that failed and marks the answer so it is not cached', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubFetch((u) => (u.includes('flood-api') ? new Response('', { status: 400 }) : answer(u)));
    expect(await (await call(GET)).json()).toMatchObject({ river: null, failed: ['river'], error: expect.stringContaining('river'), elevation: 12 });
  });
  it.each(['', 'lat=91&lng=0', 'lat=25.123&lng=121', 'lat=25&lng=1e2'])('refuses %j without a request', async (qs) => {
    const { calls } = stubFetch((u) => answer(u));
    expect([(await call(GET, qs)).status, (await call(HISTORY, qs)).status]).toEqual([400, 400]);
    expect(calls).toHaveLength(0);
  });
});

describe('/api/climate/history (#153)', () => {
  it('gives years, a normal year and the change in each model', async () => {
    stubFetch((u) => answer(u));
    const body = await (await call(HISTORY)).json();
    expect(body.yearly[0][0]).toBe('1940');
    expect(body.monthlyNormal).toHaveLength(12);
    expect(body.projection.map((p: { change: number }) => p.change)).toEqual([1.5, 1.5, 1.5]);
  });
  it('is an error when any part fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stubFetch((u) => (u.includes('climate-api') ? new Response('', { status: 400 }) : answer(u)));
    expect((await call(HISTORY)).status).toBe(502);
  });
});
