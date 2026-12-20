import { vi } from 'vitest';

/**
 * Helpers for route-handler tests: a fetch stub that routes by URL and records
 * calls, and requests that each come from a distinct client IP so the shared
 * in-memory limiter (keyed by IP) doesn't couple unrelated tests.
 */

export interface FetchCall { url: string; init?: RequestInit }

export function stubFetch(route: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return route(url, init);
  });
  vi.stubGlobal('fetch', fn);
  return { fn, calls };
}

let n = 0;
/** A fresh public-looking client IP per call. */
export function nextIp(): string {
  n++;
  return `198.18.${(n >> 8) & 255}.${n & 255}`;
}

/**
 * GET request from `ip` (default: a new one). Requires TRUST_PROXY_HEADERS=true
 * in the test so the X-Forwarded-For entry is used as the client IP.
 */
export function get(url: string, ip = nextIp(), headers: Record<string, string> = {}): Request {
  return new Request(url, { headers: { 'x-forwarded-for': ip, ...headers } });
}

export const json = (body: unknown, status = 200) => Response.json(body, { status });
export const fail = (status = 503) => new Response('upstream error', { status });

/** Route modules wrap handlers in withQueryCache/withCache; tests call the handler directly. */
export const passThroughCache = () => ({
  withQueryCache: (_k: string, _t: number, _p: string[], h: unknown) => h,
  withCache: (_k: string, _t: number, h: unknown) => h,
  serveFeed: vi.fn(),
});
