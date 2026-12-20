/**
 * OSIRIS — temperature upstream helpers: retry with backoff, and single-flight.
 *
 * Open-Meteo answers some parallel requests with 429; NOAA ERDDAP is sometimes
 * unreachable. Retrying the first and sharing (and briefly remembering) the
 * outcome of the second keeps one slow upstream from turning into hundreds of
 * failed tile renders.
 */

export interface RetryOptions {
  attempts?: number; // total tries, including the first
  baseDelayMs?: number; // backoff: base * 2^(try-1), plus jitter
  maxDelayMs?: number; // cap for backoff and Retry-After
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Status codes worth retrying: rate limiting and transient server errors. */
export function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

/**
 * How long the server asks us to wait, in ms: Retry-After (seconds), else Open-Meteo's
 * X-RateLimit-Reset (epoch seconds when the window resets). null when neither is usable.
 */
export function retryAfterMs(res: Response, now: () => number = Date.now): number | null {
  const v = res.headers.get('retry-after');
  if (v) {
    const s = Number(v);
    if (Number.isFinite(s) && s >= 0) return s * 1000;
  }
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) return Math.max(0, reset * 1000 - now());
  return null;
}

/**
 * Sliding-window cost limiter: `take(cost)` resolves once spending `cost` keeps the last
 * `windowMs` at or under `capacity`. Callers are served in order. Open-Meteo's free tier
 * charges one unit per location (a 100-point batch costs 100) against 600 per minute.
 */
export function createCostLimiter(
  capacity: number,
  windowMs: number,
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = defaultSleep,
) {
  const spent: { t: number; c: number }[] = [];
  let chain: Promise<void> = Promise.resolve();
  return function take(cost: number): Promise<void> {
    const turn = chain.then(async () => {
      for (;;) {
        const t = now();
        while (spent.length && t - spent[0].t >= windowMs) spent.shift();
        const used = spent.reduce((a, e) => a + e.c, 0);
        if (spent.length === 0 || used + cost <= capacity) {
          spent.push({ t, c: cost });
          return;
        }
        await sleep(spent[0].t + windowMs - t + 50);
      }
    });
    chain = turn.catch(() => {});
    return turn;
  };
}

/**
 * fetch() that retries 429/502/503/504 and network errors with exponential backoff,
 * honouring Retry-After (capped). Returns the last response, or throws the last
 * network error when every attempt failed to connect.
 */
export async function fetchWithRetry(
  doFetch: () => Promise<Response>,
  { attempts = 4, baseDelayMs = 750, maxDelayMs = 8000, sleep = defaultSleep }: RetryOptions = {},
): Promise<Response> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let res: Response | null = null;
    try {
      res = await doFetch();
    } catch (e) {
      lastError = e;
    }
    if (res && !isRetryableStatus(res.status)) return res;
    if (attempt === attempts) {
      if (res) return res;
      throw lastError;
    }
    const backoff = baseDelayMs * 2 ** (attempt - 1) + Math.floor(Math.random() * baseDelayMs);
    const hinted = res ? retryAfterMs(res) : null;
    await sleep(Math.min(maxDelayMs, hinted ?? backoff));
  }
  throw lastError; // unreachable
}

type Entry<T> = { promise?: Promise<T>; failedAt?: number; error?: unknown };

/**
 * Single-flight with failure memory: concurrent callers for `key` share one call to
 * `fn`; a failure is remembered for `failTtlMs` and rethrown to callers in that window
 * instead of calling `fn` again. Successes are not stored here (callers cache them).
 */
export function createSingleFlight<T>(failTtlMs: number, now: () => number = Date.now) {
  const entries = new Map<string, Entry<T>>();
  return function run(key: string, fn: () => Promise<T>): Promise<T> {
    const e = entries.get(key);
    if (e?.promise) return e.promise;
    if (e?.failedAt !== undefined && now() - e.failedAt < failTtlMs) return Promise.reject(e.error);

    const promise = fn().then(
      (v) => {
        entries.delete(key);
        return v;
      },
      (err) => {
        entries.set(key, { failedAt: now(), error: err });
        throw err;
      },
    );
    entries.set(key, { promise });
    return promise;
  };
}

/** A map that holds at most `max` entries and drops the one used longest ago. */
export function createLruCache<T>(max: number) {
  const entries = new Map<string, T>(); // insertion order = order of last use
  return {
    get(key: string): T | undefined {
      const value = entries.get(key);
      if (value !== undefined) {
        entries.delete(key);
        entries.set(key, value);
      }
      return value;
    },
    set(key: string, value: T): void {
      entries.delete(key);
      entries.set(key, value);
      if (entries.size > max) entries.delete(entries.keys().next().value as string);
    },
    size: () => entries.size,
  };
}
