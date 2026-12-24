import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { passThroughCache } from '@/test/http';

const limit = vi.fn(async () => ({ allowed: false, remaining: 0, backend: 'memory' as const }));
vi.mock('@/lib/rateLimit', async (orig) => ({ ...(await orig<object>()), limit }));
vi.mock('@/lib/audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('@/lib/feeds/serve', () => passThroughCache());

const upstream = vi.fn(async () => Response.json({}));
beforeEach(() => { upstream.mockClear(); vi.stubGlobal('fetch', upstream); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

type Route = { GET: (r: NextRequest) => Promise<Response> };
const LOOKUPS: [string, string, () => Promise<unknown>][] = [
  ['osint/otx', 'domain=example.com', () => import('./osint/otx/route')],
  ['osint/urlscan', 'domain=example.com', () => import('./osint/urlscan/route')],
  ['osint/phone', 'number=%2B886212345678', () => import('./osint/phone/route')],
  ['region-dossier', 'lat=25&lng=121', () => import('./region-dossier/route')],
  ['sentinel', 'lat=25&lng=121', () => import('./sentinel/route')],
  ['geo', '', () => import('./geo/route')],
  ['flight/enrich', 'callsign=EVA25', () => import('./flight/enrich/route')],
  ['flights/tracks', 'icao24=899123', () => import('./flights/tracks/route')],
  ['satellites/enrich', 'noradId=25544', () => import('./satellites/enrich/route')],
  ['climate', 'lat=25&lng=121.5', () => import('./climate/route')],
  ['climate/history', 'lat=25&lng=121.5', () => import('./climate/history/route')],
  ['temperature/point', 'lat=25&lon=121', () => import('./temperature/point/route')],
];

describe('lookups that call a third party are rate limited (#132)', () => {
  it.each(LOOKUPS)('%s answers 429 without an upstream request', async (name, qs, load) => {
    const { GET } = (await load()) as Route;
    const res = await GET(new NextRequest(`http://x/api/${name}?${qs}`));
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBeTruthy();
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe('flights/tracks', () => {
  it('refuses an icao24 that would add parameters to the upstream URL', async () => {
    limit.mockResolvedValueOnce({ allowed: true, remaining: 1, backend: 'memory' });
    const { GET } = (await import('./flights/tracks/route')) as unknown as Route;
    const res = await GET(new NextRequest(`http://x/api/flights/tracks?icao24=${encodeURIComponent('899123&time=0')}`));
    expect(res.status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe('withQueryCache routes name every parameter they read', () => {
  const root = path.join(process.cwd(), 'src/app/api');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('route.ts'))
    .map(f => [f, readFileSync(path.join(root, f), 'utf8')] as const).filter(([, s]) => s.includes('= withQueryCache('));
  it('covers the lookup routes', () => expect(files.length).toBeGreaterThan(15));
  it.each(files)('%s', (_f, src) => {
    const read = new Set([...src.matchAll(/[sS]earchParams\.get(?:All)?\('(\w+)'\)/g)].map(m => m[1]));
    const listed = /withQueryCache\('[^']+', \d+, \[([^\]]*)\]/.exec(src)?.[1] ?? 'none';
    expect(new Set([...listed.matchAll(/'(\w+)'/g)].map(m => m[1]))).toEqual(read);
    expect(listed).not.toBe('none');
  });
});

describe('private intel needs the operator token (#132)', () => {
  const TOKEN = ['operator', 'token'].join('-');
  const routes: [string, () => Promise<unknown>][] = [
    ['findings', () => import('./intel/findings/route')],
    ['recon', () => import('./intel/recon/route')],
  ];
  const call = async (load: () => Promise<unknown>, name: string, headers: Record<string, string> = {}) =>
    ((await load()) as Route).GET(new NextRequest(`http://osiris.example.com/api/intel/${name}`, { headers: { host: 'osiris.example.com', ...headers } }));

  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DEFECTDOJO_TOKEN', 'dojo');
    vi.stubEnv('SCANNER_ALLOW_ANONYMOUS', undefined as unknown as string);
    vi.stubEnv('SCANNER_ACCESS_TOKEN', undefined as unknown as string);
  });

  it.each(routes)('%s: closed when no token is configured', async (name, load) => {
    expect((await call(load, name)).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });
  it.each(routes)('%s: asks for the token, refuses a wrong one, accepts the right one', async (name, load) => {
    vi.stubEnv('SCANNER_ACCESS_TOKEN', TOKEN);
    expect((await call(load, name)).status).toBe(401);
    expect((await call(load, name, { 'x-scanner-token': 'wrong' })).status).toBe(401);
    expect([401, 403]).not.toContain((await call(load, name, { 'x-scanner-token': TOKEN })).status);
  });
  it.each(routes)('%s: a public scanner does not make it public', async (name, load) => {
    vi.stubEnv('SCANNER_ALLOW_ANONYMOUS', 'true');
    expect((await call(load, name)).status).toBe(403);
  });
});
