import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// A fake ioredis client whose behaviour each test sets. No real Redis needed.
const fake = {
  status: 'ready' as string,
  incr: vi.fn<(k: string) => Promise<number>>(),
  pexpire: vi.fn<(k: string, ms: number) => Promise<number>>(),
};
vi.mock('./db/redis', () => ({ getRedis: () => fake }));

const { limit, isDegraded, resetRateLimitState, FALLBACK_SHARE, FALLBACK_MAX_KEYS, REDIS_TIMEOUT_MS } =
  await import('./rateLimit');

let warn: ReturnType<typeof vi.spyOn>;
let info: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetRateLimitState();
  fake.status = 'ready';
  fake.incr.mockReset();
  fake.pexpire.mockReset().mockResolvedValue(1);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('limit() with Redis healthy', () => {
  it('counts in Redis and sets the window TTL on the first hit only', async () => {
    fake.incr.mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    const a = await limit('k', 2, 60_000);
    const b = await limit('k', 2, 60_000);
    expect(a).toEqual({ allowed: true, remaining: 1, backend: 'redis' });
    expect(b).toEqual({ allowed: true, remaining: 0, backend: 'redis' });
    expect(fake.incr).toHaveBeenCalledWith('rl:k');
    expect(fake.pexpire).toHaveBeenCalledTimes(1);
    expect(fake.pexpire).toHaveBeenCalledWith('rl:k', 60_000);
  });

  it('refuses once the Redis count exceeds max', async () => {
    fake.incr.mockResolvedValueOnce(3);
    expect(await limit('k', 2, 60_000)).toEqual({ allowed: false, remaining: 0, backend: 'redis' });
  });
});

describe('limit() with Redis down (no longer fails open)', () => {
  beforeEach(() => { fake.incr.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:6379')); });

  it('falls back to an in-memory limit at FALLBACK_SHARE of max', async () => {
    const max = 20;
    const cap = Math.floor(max * FALLBACK_SHARE);
    const results = [];
    for (let i = 0; i < cap + 1; i++) results.push(await limit('ip:1', max, 60_000));
    expect(results.slice(0, cap).every(r => r.allowed && r.backend === 'memory')).toBe(true);
    expect(results[cap]).toEqual({ allowed: false, remaining: 0, backend: 'memory' });
  });

  it('keeps separate counters per key', async () => {
    for (let i = 0; i < 10; i++) await limit('ip:a', 2, 60_000);
    expect((await limit('ip:a', 2, 60_000)).allowed).toBe(false);
    expect((await limit('ip:b', 2, 60_000)).allowed).toBe(true);
  });

  it('allows at least one request per window even for max=1', async () => {
    expect((await limit('tiny', 1, 60_000)).allowed).toBe(true);
    expect((await limit('tiny', 1, 60_000)).allowed).toBe(false);
  });

  it('resets the fallback window after windowMs', async () => {
    vi.useFakeTimers();
    for (let i = 0; i < 5; i++) await limit('w', 2, 1_000);
    expect((await limit('w', 2, 1_000)).allowed).toBe(false);
    vi.advanceTimersByTime(1_001);
    expect((await limit('w', 2, 1_000)).allowed).toBe(true);
  });

  it('logs the degraded state once, not per request', async () => {
    for (let i = 0; i < 25; i++) await limit('log', 100, 60_000);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/Redis unavailable .*ECONNREFUSED/);
    expect(isDegraded()).toBe(true);
  });

  it('logs recovery once and returns to Redis counting', async () => {
    await limit('r', 10, 60_000);
    fake.incr.mockReset().mockResolvedValue(1);
    const back = await limit('r', 10, 60_000);
    await limit('r', 10, 60_000);
    expect(back.backend).toBe('redis');
    expect(isDegraded()).toBe(false);
    expect(info).toHaveBeenCalledTimes(1);
  });

  it('skips Redis entirely while ioredis is reconnecting (no queued commands)', async () => {
    fake.status = 'reconnecting';
    fake.incr.mockReset();
    const r = await limit('q', 10, 60_000);
    expect(r.backend).toBe('memory');
    expect(fake.incr).not.toHaveBeenCalled();
  });

  it('refuses new keys once the fallback map is full (bounded memory)', async () => {
    for (let i = 0; i < FALLBACK_MAX_KEYS; i++) await limit(`fill:${i}`, 100, 60_000);
    expect((await limit('one-too-many', 100, 60_000)).allowed).toBe(false);
    // Existing keys keep their own counters.
    expect((await limit('fill:0', 100, 60_000)).allowed).toBe(true);
  });

  it('reclaims expired keys when the map is full', async () => {
    vi.useFakeTimers();
    for (let i = 0; i < FALLBACK_MAX_KEYS; i++) await limit(`old:${i}`, 100, 1_000);
    vi.advanceTimersByTime(1_001);
    expect((await limit('fresh', 100, 1_000)).allowed).toBe(true);
  });
});

describe('limit() with Redis hanging', () => {
  it('gives up after REDIS_TIMEOUT_MS and uses the fallback', async () => {
    vi.useFakeTimers();
    fake.incr.mockReturnValue(new Promise<number>(() => {}));
    const pending = limit('slow', 10, 60_000);
    await vi.advanceTimersByTimeAsync(REDIS_TIMEOUT_MS + 1);
    const r = await pending;
    expect(r).toMatchObject({ allowed: true, backend: 'memory' });
    expect(String(warn.mock.calls[0][0])).toMatch(/did not answer/);
  });
});
