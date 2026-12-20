import { describe, expect, it, vi } from 'vitest';
import { createCostLimiter, createLruCache, createSingleFlight, fetchWithRetry, isRetryableStatus, retryAfterMs } from './fetching';

const res = (status: number, headers: Record<string, string> = {}) => new Response('x', { status, headers });
const noSleep = vi.fn(async () => {});

describe('fetchWithRetry', () => {
  it('returns the first non-retryable response without retrying', async () => {
    const f = vi.fn(async () => res(200));
    expect((await fetchWithRetry(f, { sleep: noSleep })).status).toBe(200);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('retries 429 until it succeeds', async () => {
    const f = vi.fn().mockResolvedValueOnce(res(429)).mockResolvedValueOnce(res(429)).mockResolvedValueOnce(res(200));
    const sleep = vi.fn(async () => {});
    expect((await fetchWithRetry(f, { sleep })).status).toBe(200);
    expect(f).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('honours Retry-After (capped)', async () => {
    const sleep = vi.fn(async () => {});
    const f = vi.fn().mockResolvedValueOnce(res(429, { 'retry-after': '3' })).mockResolvedValueOnce(res(200));
    await fetchWithRetry(f, { sleep, maxDelayMs: 8000 });
    expect(sleep).toHaveBeenCalledWith(3000);
    const g = vi.fn().mockResolvedValueOnce(res(429, { 'retry-after': '120' })).mockResolvedValueOnce(res(200));
    const sleep2 = vi.fn(async () => {});
    await fetchWithRetry(g, { sleep: sleep2, maxDelayMs: 8000 });
    expect(sleep2).toHaveBeenCalledWith(8000);
  });

  it('gives up after `attempts` and returns the last response', async () => {
    const f = vi.fn(async () => res(503));
    expect((await fetchWithRetry(f, { attempts: 3, sleep: noSleep })).status).toBe(503);
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('does not retry client errors other than 429', async () => {
    const f = vi.fn(async () => res(400));
    expect((await fetchWithRetry(f, { sleep: noSleep })).status).toBe(400);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('retries network errors and rethrows the last one', async () => {
    const f = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(fetchWithRetry(f, { attempts: 2, sleep: noSleep })).rejects.toThrow('fetch failed');
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('classifies statuses and parses Retry-After', () => {
    expect([429, 502, 503, 504].every(isRetryableStatus)).toBe(true);
    expect([200, 400, 404, 500].some(isRetryableStatus)).toBe(false);
    expect(retryAfterMs(res(429, { 'retry-after': '2' }))).toBe(2000);
    expect(retryAfterMs(res(429))).toBeNull();
    expect(retryAfterMs(res(429, { 'retry-after': 'soon' }))).toBeNull();
  });
});

describe('createSingleFlight', () => {
  it('shares one in-flight call between concurrent callers', async () => {
    const run = createSingleFlight<number>(1000);
    let resolve!: (v: number) => void;
    const fn = vi.fn(() => new Promise<number>((r) => (resolve = r)));
    const a = run('k', fn);
    const b = run('k', fn);
    resolve(7);
    expect(await Promise.all([a, b])).toEqual([7, 7]);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('calls again after a success (successes are not cached here)', async () => {
    const run = createSingleFlight<number>(1000);
    const fn = vi.fn(async () => 1);
    await run('k', fn);
    await run('k', fn);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('remembers a failure for the TTL, then tries again', async () => {
    let t = 0;
    const run = createSingleFlight<number>(1000, () => t);
    const fn = vi.fn(async () => {
      throw new Error('upstream down');
    });
    await expect(run('k', fn)).rejects.toThrow('upstream down');
    t = 500;
    await expect(run('k', fn)).rejects.toThrow('upstream down');
    expect(fn).toHaveBeenCalledTimes(1);
    t = 1500;
    await expect(run('k', fn)).rejects.toThrow('upstream down');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('keeps keys independent', async () => {
    const run = createSingleFlight<string>(1000);
    expect(await Promise.all([run('a', async () => 'A'), run('b', async () => 'B')])).toEqual(['A', 'B']);
  });
});

describe('createCostLimiter', () => {
  it('lets spending through while under capacity, then waits for the window', async () => {
    let t = 0;
    const waits: number[] = [];
    const take = createCostLimiter(600, 60_000, () => t, async (ms) => {
      waits.push(ms);
      t += ms;
    });
    for (let i = 0; i < 6; i++) await take(100); // 600 in the window: no wait
    expect(waits).toEqual([]);
    await take(100); // 7th batch must wait for the first to leave the window
    expect(waits).toHaveLength(1);
    expect(t).toBeGreaterThanOrEqual(60_000);
  });

  it('serves callers in order', async () => {
    let t = 0;
    const take = createCostLimiter(200, 1000, () => t, async (ms) => {
      t += ms;
    });
    const order: number[] = [];
    await Promise.all([1, 2, 3, 4].map((n) => take(100).then(() => order.push(n))));
    expect(order).toEqual([1, 2, 3, 4]);
  });

  it('never blocks a single request larger than the capacity', async () => {
    const take = createCostLimiter(50, 1000, () => 0, async () => {
      throw new Error('should not sleep');
    });
    await expect(take(100)).resolves.toBeUndefined();
  });
});

describe('retryAfterMs with X-RateLimit-Reset', () => {
  it('uses the reset time when Retry-After is absent', () => {
    const r = new Response('', { status: 429, headers: { 'x-ratelimit-reset': '1000' } });
    expect(retryAfterMs(r, () => 990_000)).toBe(10_000);
    expect(retryAfterMs(r, () => 2_000_000)).toBe(0);
  });
});

describe('createLruCache (#130)', () => {
  it('never holds more than its maximum', () => {
    const c = createLruCache<number>(2);
    for (let i = 0; i < 50; i++) c.set(`k${i}`, i);
    expect(c.size()).toBe(2);
    expect(c.get('k49')).toBe(49);
    expect(c.get('k0')).toBeUndefined();
  });

  it('drops the entry used longest ago, not the oldest one', () => {
    const c = createLruCache<string>(2);
    c.set('a', '1');
    c.set('b', '2');
    c.get('a');
    c.set('c', '3');
    expect([c.get('a'), c.get('b'), c.get('c')]).toEqual(['1', undefined, '3']);
  });

  it('replacing a key does not evict another', () => {
    const c = createLruCache<number>(2);
    c.set('a', 1);
    c.set('b', 2);
    c.set('b', 3);
    expect([c.get('a'), c.get('b')]).toEqual([1, 3]);
  });
});
