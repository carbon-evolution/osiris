import { describe, it, expect, vi, beforeEach } from 'vitest';

// In-memory stand-ins for the Redis hot layer and the Postgres snapshot store.
const redisData = new Map<string, string>();
const redis = {
  get: vi.fn(async (k: string) => redisData.get(k) ?? null),
  set: vi.fn(async (k: string, v: string) => { redisData.set(k, v); return 'OK'; }),
};
vi.mock('./db/redis', () => ({ getRedis: () => redis }));

type Snap = { data: unknown; fetchedAt: number; sourceOk: boolean };
const snaps = new Map<string, Snap>();
const store = {
  readSnapshot: vi.fn(async (k: string) => snaps.get(k) ?? null),
  writeSnapshot: vi.fn(async (k: string, data: unknown, ok: boolean) => { snaps.set(k, { data, fetchedAt: Date.now(), sourceOk: ok }); }),
  markSourceDown: vi.fn(async (k: string) => { const s = snaps.get(k); if (s) s.sourceOk = false; }),
};
vi.mock('./snapshotStore', () => store);

const { cacheFirst, forceRefresh } = await import('./cacheFirst');
const { withCache, withQueryCache, serveFeed } = await import('./feeds/serve');

const flush = () => new Promise(r => setTimeout(r, 0));

beforeEach(() => {
  redisData.clear();
  snaps.clear();
  vi.clearAllMocks();
});

describe('cacheFirst', () => {
  it('cold miss: fetches once, stores in Postgres and Redis', async () => {
    const fetchFn = vi.fn(async () => ({ n: 1 }));
    const r = await cacheFirst('k', 60_000, fetchFn);
    expect(r).toMatchObject({ data: { n: 1 }, status: 'miss', sourceOk: true });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(store.writeSnapshot).toHaveBeenCalledWith('k', { n: 1 }, true);
    expect(JSON.parse(redisData.get('snap:k')!)).toMatchObject({ data: { n: 1 }, sourceOk: true });
  });

  it('serves a fresh Redis entry without touching Postgres or upstream', async () => {
    redisData.set('snap:k', JSON.stringify({ data: 'hot', fetchedAt: Date.now() - 1_000, sourceOk: true }));
    const fetchFn = vi.fn();
    const r = await cacheFirst('k', 60_000, fetchFn);
    expect(r.status).toBe('hit');
    expect(r.data).toBe('hot');
    expect(r.ageMs).toBeGreaterThanOrEqual(1_000);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(store.readSnapshot).not.toHaveBeenCalled();
  });

  it('falls through an expired Redis entry to a fresh Postgres one and re-warms Redis', async () => {
    redisData.set('snap:k', JSON.stringify({ data: 'old', fetchedAt: Date.now() - 120_000, sourceOk: true }));
    snaps.set('k', { data: 'pg', fetchedAt: Date.now() - 5_000, sourceOk: false });
    const r = await cacheFirst('k', 60_000, vi.fn());
    expect(r).toMatchObject({ data: 'pg', status: 'hit', sourceOk: false });
    await flush();
    expect(JSON.parse(redisData.get('snap:k')!).data).toBe('pg');
  });

  it('stale: serves the snapshot now and refreshes in the background', async () => {
    snaps.set('k', { data: 'stale', fetchedAt: Date.now() - 120_000, sourceOk: true });
    const fetchFn = vi.fn(async () => 'fresh');
    const r = await cacheFirst('k', 60_000, fetchFn);
    expect(r).toMatchObject({ data: 'stale', status: 'stale' });
    await flush();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(snaps.get('k')!.data).toBe('fresh');
  });

  it('stale + failed refresh keeps the old data and flags the source down', async () => {
    snaps.set('k', { data: 'stale', fetchedAt: Date.now() - 120_000, sourceOk: true });
    await cacheFirst('k', 60_000, async () => { throw new Error('upstream 500'); });
    await flush();
    expect(snaps.get('k')).toMatchObject({ data: 'stale', sourceOk: false });
  });

  it('bypasses the cache when Postgres is unreachable', async () => {
    store.readSnapshot.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const r = await cacheFirst('k', 60_000, async () => 'direct');
    expect(r).toEqual({ data: 'direct', status: 'bypass', ageMs: 0, sourceOk: true });
    expect(store.writeSnapshot).not.toHaveBeenCalled();
  });

  it('survives Redis being down (reads Postgres instead)', async () => {
    redis.get.mockRejectedValueOnce(new Error('redis down'));
    snaps.set('k', { data: 'pg', fetchedAt: Date.now(), sourceOk: true });
    expect((await cacheFirst('k', 60_000, vi.fn())).data).toBe('pg');
  });

  it('cold miss with a degraded payload stores it flagged sourceOk=false', async () => {
    const r = await cacheFirst('k', 60_000, async () => [1], { minValid: (d) => d.length >= 3 });
    expect(r.sourceOk).toBe(false);
    expect(store.writeSnapshot).toHaveBeenCalledWith('k', [1], false);
  });
});

describe('forceRefresh', () => {
  it('writes good data and reports success', async () => {
    expect(await forceRefresh('k', async () => 'ok', 1_000)).toBe(true);
    expect(snaps.get('k')!.data).toBe('ok');
  });

  it('does not overwrite good cache with a degraded payload', async () => {
    snaps.set('k', { data: [1, 2, 3], fetchedAt: 0, sourceOk: true });
    expect(await forceRefresh('k', async () => [], 1_000, { minValid: (d) => d.length > 0 })).toBe(false);
    expect(snaps.get('k')).toMatchObject({ data: [1, 2, 3], sourceOk: false });
  });

  it('returns false when the upstream throws', async () => {
    expect(await forceRefresh('k', async () => { throw new Error('x'); }, 1_000)).toBe(false);
  });
});

describe('withQueryCache', () => {
  it('keys the cache on the sorted query string and sets staleness headers', async () => {
    const handler = vi.fn(async () => Response.json({ v: 1 }));
    const GET = withQueryCache('osint/x', 60_000, ['q', 'a', 'b'], handler);
    const res = await GET(new Request('http://x/api?b=2&a=1'));
    expect(await res.json()).toEqual({ v: 1 });
    expect(res.headers.get('X-OSIRIS-Cache')).toBe('miss');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(snaps.has('osint/x?a=1&b=2')).toBe(true);

    const again = await GET(new Request('http://x/api?a=1&b=2'));
    expect(again.headers.get('X-OSIRIS-Cache')).toBe('hit');
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('never caches an error response and runs the handler only once for it', async () => {
    const handler = vi.fn(async () => Response.json({ error: 'bad input' }, { status: 400 }));
    const res = await withQueryCache('osint/x', 60_000, ['q', 'a', 'b'], handler)(new Request('http://x/api?q=1'));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'bad input' });
    expect(snaps.size).toBe(0);
    // Previously the wrapper re-ran the handler (and its upstream calls and
    // rate-limit hit) to rebuild the response it had just thrown away.
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does not cache {error} bodies sent with HTTP 200, and runs the handler once', async () => {
    const handler = vi.fn(async () => Response.json({ error: 'upstream said no' }));
    const res = await withQueryCache('osint/x', 60_000, ['q', 'a', 'b'], handler)(new Request('http://x/api?q=1'));
    expect(await res.json()).toEqual({ error: 'upstream said no' });
    expect(snaps.size).toBe(0);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('runs the handler once when the cache store is down and the handler fails', async () => {
    store.readSnapshot.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const handler = vi.fn(async () => Response.json({ error: 'upstream 503' }, { status: 503 }));
    const res = await withQueryCache('osint/x', 60_000, ['q', 'a', 'b'], handler)(new Request('http://x/api?q=2'));
    expect(res.status).toBe(503);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('returns a generic 502 when the handler throws', async () => {
    const handler = vi.fn(async (): Promise<Response> => { throw new Error('secret internal host'); });
    const res = await withQueryCache('osint/x', 60_000, ['q', 'a', 'b'], handler)(new Request('http://x/api?q=1'));
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body).toEqual({ error: 'Failed to fetch osint/x', kind: 'osint/x' });
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe('withCache', () => {
  it('serves a cached body without calling the handler again', async () => {
    const handler = vi.fn(async () => Response.json({ items: [1] }));
    const GET = withCache('news', 60_000, handler);
    await GET(new Request('http://x/api/news'));
    const res = await GET(new Request('http://x/api/news?ignored=1'));
    expect(await res.json()).toEqual({ items: [1] });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('returns a failing handler response as-is, without a second call', async () => {
    const handler = vi.fn(async () => Response.json({ error: 'feed down' }, { status: 502 }));
    const res = await withCache('news', 60_000, handler)(new Request('http://x/api/news'));
    expect(res.status).toBe(502);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('falls back to a 502 without detail when everything fails', async () => {
    const handler = vi.fn(async (): Promise<Response> => { throw new Error('boom'); });
    const res = await withCache('news', 60_000, handler)(new Request('http://x/api/news'));
    expect(res.status).toBe(502);
    expect(res.headers.get('X-OSIRIS-Source-Ok')).toBe('false');
  });
});

describe('serveFeed', () => {
  it('serves a registered feed through the cache', async () => {
    const res = await serveFeed({ kind: 'quakes', ttlMs: 1_000, cron: '* * * * *', fetch: async () => ({ total: 2 }) });
    expect(await res.json()).toEqual({ total: 2 });
    expect(res.headers.get('X-OSIRIS-Cache')).toBe('miss');
  });

  it('returns 502 when a cold feed fails', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await serveFeed({ kind: 'quakes', ttlMs: 1_000, cron: '* * * * *', fetch: async () => { throw new Error('down'); } });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Failed to fetch quakes', kind: 'quakes' });
    err.mockRestore();
  });
});

describe('one upstream request at a time (#132)', () => {
  const slow = <T,>(v: T) => vi.fn(() => new Promise<T>(r => setTimeout(() => r(v), 20)));

  it('25 readers of an expired feed cause one refresh', async () => {
    snaps.set('s1', { data: 'old', fetchedAt: Date.now() - 120_000, sourceOk: true });
    const fetchFn = slow('new');
    const all = await Promise.all(Array.from({ length: 25 }, () => cacheFirst('s1', 60_000, fetchFn)));
    expect(all.every(r => r.data === 'old' && r.status === 'stale')).toBe(true);
    await new Promise(r => setTimeout(r, 40));
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect((await cacheFirst('s1', 60_000, fetchFn)).data).toBe('new');
  });

  it('25 first readers share one fetch', async () => {
    const handler = vi.fn(async () => { await new Promise(r => setTimeout(r, 20)); return Response.json({ v: 1 }); });
    const GET = withCache('s2', 60_000, handler);
    const all = await Promise.all(Array.from({ length: 25 }, async () => (await GET(new Request('http://x/'))).json()));
    expect(all).toEqual(Array(25).fill({ v: 1 }));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('a shared error reaches every reader, with its own status', async () => {
    const handler = vi.fn(async () => { await new Promise(r => setTimeout(r, 20)); return Response.json({ error: 'no' }, { status: 404 }); });
    const GET = withCache('s3', 60_000, handler);
    const all = await Promise.all(Array.from({ length: 5 }, () => GET(new Request('http://x/'))));
    expect(all.map(r => r.status)).toEqual(Array(5).fill(404));
    expect(await Promise.all(all.map(r => r.json()))).toEqual(Array(5).fill({ error: 'no' }));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('a source that is down is tried again after a pause, not on every read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      snaps.set('s4', { data: 'old', fetchedAt: Date.now() - 1_200_000, sourceOk: true });
      const fetchFn = vi.fn(async () => { throw new Error('down'); });
      for (let i = 0; i < 10; i++) { await cacheFirst('s4', 600_000, fetchFn); await flush(); }
      expect(fetchFn).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 61_000);
      await cacheFirst('s4', 600_000, fetchFn); await flush();
      expect(fetchFn).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('a refresh that never ends does not block later ones', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      snaps.set('s5', { data: 'old', fetchedAt: Date.now() - 1_200_000, sourceOk: true });
      const fetchFn = vi.fn(() => new Promise<string>(() => {}));
      await cacheFirst('s5', 60_000, fetchFn);
      vi.setSystemTime(Date.now() + 180_000);
      await cacheFirst('s5', 60_000, fetchFn);
      expect(fetchFn).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('an answer that cannot be stored is still returned', async () => {
    store.writeSnapshot.mockRejectedValueOnce(new Error('disk full'));
    const handler = vi.fn(async () => Response.json({ v: 1 }));
    const res = await withCache('s6', 60_000, handler)(new Request('http://x/'));
    expect(await res.json()).toEqual({ v: 1 });
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe('cache keys (#132)', () => {
  it('ignores parameters the route does not read, and repeated ones', async () => {
    const handler = vi.fn(async () => Response.json({ v: 1 }));
    const GET = withQueryCache('osint/ip', 60_000, ['ip'], handler);
    for (const q of ['ip=1.1.1.1', 'ip=1.1.1.1&x=1', 'x=2&ip=1.1.1.1', 'ip=1.1.1.1&ip=9.9.9.9']) await GET(new Request(`http://x/api?${q}`));
    expect([...snaps.keys()]).toEqual(['osint/ip?ip=1.1.1.1']);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('a value cannot pose as another parameter', async () => {
    const handler = vi.fn(async (r: Request) => Response.json({ q: new URL(r.url).search }));
    const GET = withQueryCache('osint/y', 60_000, ['a', 'b'], handler);
    await GET(new Request('http://x/api?a=1&b=2'));
    await GET(new Request(`http://x/api?a=${encodeURIComponent('1&b=2')}`));
    expect(snaps.size).toBe(2);
  });
});
