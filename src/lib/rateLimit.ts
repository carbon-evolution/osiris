import { getRedis } from './db/redis';

export interface LimitResult {
  allowed: boolean;
  remaining: number;
  /** 'redis' normally; 'memory' while Redis is unreachable (per-instance fallback). */
  backend: 'redis' | 'memory';
}

// Plan defaults (spec): authenticated 100/min, anonymous 20/min.
export const LIMITS = { user: { max: 100, windowMs: 60_000 }, anon: { max: 20, windowMs: 60_000 } };

/** How long a Redis call may take before the request falls back to the local limiter. */
export const REDIS_TIMEOUT_MS = 500;

/**
 * Share of the normal limit each instance allows while Redis is down. The
 * fallback counts per process, so N instances could together allow N times
 * this; halving keeps a single instance (the Docker default) conservative.
 */
export const FALLBACK_SHARE = 0.5;

/** Upper bound on keys the fallback tracks; beyond it new keys are refused. */
export const FALLBACK_MAX_KEYS = 10_000;

// ── In-memory fixed-window fallback ──────────────────────────────────────────

const memory = new Map<string, { count: number; resetAt: number }>();

function pruneExpired(now: number): void {
  for (const [k, e] of memory) if (now >= e.resetAt) memory.delete(k);
}

function memoryLimit(key: string, max: number, windowMs: number, now = Date.now()): LimitResult {
  const cap = Math.max(1, Math.floor(max * FALLBACK_SHARE));
  let entry = memory.get(key);
  if (!entry || now >= entry.resetAt) {
    if (!entry && memory.size >= FALLBACK_MAX_KEYS) {
      pruneExpired(now);
      // Still full: refuse rather than grow without bound (fail closed).
      if (memory.size >= FALLBACK_MAX_KEYS) return { allowed: false, remaining: 0, backend: 'memory' };
    }
    entry = { count: 0, resetAt: now + windowMs };
    memory.set(key, entry);
  }
  entry.count++;
  return { allowed: entry.count <= cap, remaining: Math.max(0, cap - entry.count), backend: 'memory' };
}

// ── Degraded-state logging (once per transition, not per request) ────────────

let degraded = false;

function markDegraded(err: unknown): void {
  if (degraded) return;
  degraded = true;
  const reason = err instanceof Error ? err.message : String(err);
  console.warn(
    `[rateLimit] Redis unavailable (${reason}); using per-instance in-memory limits at ` +
      `${FALLBACK_SHARE * 100}% of normal until it recovers`,
  );
}

function markHealthy(): void {
  if (!degraded) return;
  degraded = false;
  console.info('[rateLimit] Redis reachable again; shared rate limits restored');
}

/** True while the limiter is running on the in-memory fallback. */
export function isDegraded(): boolean {
  return degraded;
}

/** Test hook: forget fallback counters and the degraded flag. */
export function resetRateLimitState(): void {
  memory.clear();
  degraded = false;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Redis did not answer within ${ms}ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

// ioredis states in which a command would only sit in the offline queue.
const DOWN_STATES = new Set(['reconnecting', 'end', 'close']);

/**
 * Fixed-window rate limit backed by Redis INCR + PEXPIRE.
 * The first hit in a window sets the TTL; the window resets when it expires.
 *
 * Fail-safe, not fail-open: if Redis is unreachable or slow, the request is
 * counted by a per-instance in-memory limiter with a stricter limit
 * (FALLBACK_SHARE of `max`), so the routes stay usable but bounded. The
 * degraded state is logged once when it starts and once when it ends.
 */
export async function limit(key: string, max: number, windowMs: number): Promise<LimitResult> {
  const k = `rl:${key}`;
  try {
    const redis = getRedis();
    if (DOWN_STATES.has(redis.status)) throw new Error(`connection ${redis.status}`);
    const count = await withTimeout(redis.incr(k), REDIS_TIMEOUT_MS);
    if (count === 1) await withTimeout(redis.pexpire(k, windowMs), REDIS_TIMEOUT_MS);
    markHealthy();
    return { allowed: count <= max, remaining: Math.max(0, max - count), backend: 'redis' };
  } catch (err) {
    markDegraded(err);
    return memoryLimit(key, max, windowMs);
  }
}
