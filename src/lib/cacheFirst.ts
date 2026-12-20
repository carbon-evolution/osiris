import { getRedis } from './db/redis';
import { readSnapshot, writeSnapshot, markSourceDown } from './snapshotStore';

/**
 * Cache-first read engine.
 *
 * Data flow:  Resource (live API) → local cache (Redis + Postgres) → caller.
 *
 * A normal read never blocks on the upstream API:
 *   - fresh in Redis or Postgres  → serve immediately
 *   - stale but present           → serve cached now, refresh in the background
 *   - stale + refresh fails        → keep serving cached, flag source_ok=false
 *   - never cached                → one blocking fetch, store, serve
 *   - cache store unreachable      → bypass (behave like the old direct fetch)
 *
 * One upstream request per key at a time: readers that arrive meanwhile share it.
 */

export type CacheStatus = 'hit' | 'stale' | 'miss' | 'bypass';

export interface CacheResult<T> {
  data: T;
  status: CacheStatus;
  ageMs: number;
  sourceOk: boolean;
}

export interface CacheOpts<T> {
  /** Reject a fetched payload as degraded; keeps the prior snapshot instead. */
  minValid?: (data: T) => boolean;
}

const REDIS_PREFIX = 'snap:';

interface HotEntry<T> { data: T; fetchedAt: number; sourceOk: boolean; }

async function warmRedis<T>(kind: string, entry: HotEntry<T>, ttlMs: number): Promise<void> {
  try {
    await getRedis().set(REDIS_PREFIX + kind, JSON.stringify(entry), 'PX', ttlMs);
  } catch { /* best-effort */ }
}

/** A shared request older than this is taken for stuck, and the next reader starts a new one. */
const STUCK_MS = 120_000;
/** After a failed refresh, wait this long (at most one TTL) before the next. */
const RETRY_MS = 60_000;

const running = new Map<string, { since: number; result: Promise<unknown> }>();
const retryAt = new Map<string, number>();

function shared<T>(key: string, run: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const current = running.get(key);
  if (current && now - current.since < STUCK_MS) return current.result as Promise<T>;
  const entry = { since: now, result: run() };
  running.set(key, entry);
  const done = () => { if (running.get(key) === entry) running.delete(key); };
  entry.result.then(done, done);
  return entry.result;
}

function refreshInBackground<T>(kind: string, ttlMs: number, fetchFn: () => Promise<T>, opts?: CacheOpts<T>): void {
  const now = Date.now();
  if ((retryAt.get(kind) ?? 0) > now) return;
  for (const [k, t] of retryAt) if (t <= now) retryAt.delete(k);
  void shared(`refresh:${kind}`, async () => {
    if (!(await forceRefresh(kind, fetchFn, ttlMs, opts))) retryAt.set(kind, Date.now() + Math.min(RETRY_MS, ttlMs));
  });
}

/** Run the upstream fetch and persist the result (used for background + scheduled refresh). */
export async function forceRefresh<T>(
  kind: string,
  fetchFn: () => Promise<T>,
  ttlMs: number,
  opts?: CacheOpts<T>,
): Promise<boolean> {
  try {
    const data = await fetchFn();
    const ok = !opts?.minValid || opts.minValid(data);
    if (!ok) {
      // Degraded payload — don't overwrite good cache; just flag the source.
      try { await markSourceDown(kind); } catch { /* ignore */ }
      return false;
    }
    await writeSnapshot(kind, data, true);
    await warmRedis(kind, { data, fetchedAt: Date.now(), sourceOk: true }, ttlMs);
    return true;
  } catch {
    try { await markSourceDown(kind); } catch { /* ignore */ }
    return false;
  }
}

export async function cacheFirst<T>(
  kind: string,
  ttlMs: number,
  fetchFn: () => Promise<T>,
  opts?: CacheOpts<T>,
): Promise<CacheResult<T>> {
  // 1. Redis hot layer
  try {
    const hot = await getRedis().get(REDIS_PREFIX + kind);
    if (hot) {
      const e = JSON.parse(hot) as HotEntry<T>;
      const age = Date.now() - e.fetchedAt;
      if (age < ttlMs) return { data: e.data, status: 'hit', ageMs: age, sourceOk: e.sourceOk };
    }
  } catch { /* redis down — fall through to Postgres */ }

  // 2. Postgres durable layer
  let snap: Awaited<ReturnType<typeof readSnapshot>> = null;
  try {
    snap = await readSnapshot(kind);
  } catch {
    // Cache store entirely unreachable → bypass, behave like the legacy direct fetch.
    const data = await shared(`fetch:${kind}`, fetchFn);
    return { data, status: 'bypass', ageMs: 0, sourceOk: true };
  }

  if (snap) {
    const age = Date.now() - snap.fetchedAt;
    if (age < ttlMs) {
      void warmRedis(kind, { data: snap.data as T, fetchedAt: snap.fetchedAt, sourceOk: snap.sourceOk }, ttlMs);
      return { data: snap.data as T, status: 'hit', ageMs: age, sourceOk: snap.sourceOk };
    }
    // Stale: serve now, refresh in the background (never block the caller).
    refreshInBackground(kind, ttlMs, fetchFn, opts);
    return { data: snap.data as T, status: 'stale', ageMs: age, sourceOk: snap.sourceOk };
  }

  // 3. Cold miss: one blocking fetch.
  return shared(`fetch:${kind}`, async () => {
    const data = await fetchFn();
    const ok = !opts?.minValid || opts.minValid(data);
    try { await writeSnapshot(kind, data, ok); } catch { /* not stored, but still the answer */ }
    await warmRedis(kind, { data, fetchedAt: Date.now(), sourceOk: ok }, ttlMs);
    return { data, status: 'miss' as const, ageMs: 0, sourceOk: ok };
  });
}
