import { NextResponse } from 'next/server';
import { cacheFirst, type CacheResult, type CacheOpts } from '../cacheFirst';
import type { FeedSpec } from './registry';

/**
 * Staleness headers attached to every cache-first response:
 *   X-OSIRIS-Cache:     hit | stale | miss | bypass
 *   X-OSIRIS-Age:       seconds since the served data was fetched upstream
 *   X-OSIRIS-Source-Ok: whether the last upstream refresh succeeded
 */
function staleHeaders(r: CacheResult<unknown>): Record<string, string> {
  return {
    'X-OSIRIS-Cache': r.status,
    'X-OSIRIS-Age': String(Math.round(r.ageMs / 1000)),
    'X-OSIRIS-Source-Ok': String(r.sourceOk),
    'Cache-Control': 'no-store',
  };
}

/** Serve a registered feed (Phase 1 pilots, with their own extracted fetchers). */
export async function serveFeed(spec: FeedSpec): Promise<NextResponse> {
  try {
    const r = await cacheFirst(spec.kind, spec.ttlMs, spec.fetch, { minValid: spec.minValid });
    return NextResponse.json(r.data as Record<string, unknown>, { headers: staleHeaders(r) });
  } catch (err) {
    console.error(`[OSIRIS][feed] ${spec.kind} failed with no cached fallback:`, err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: `Failed to fetch ${spec.kind}`, kind: spec.kind },
      { status: 502, headers: { 'X-OSIRIS-Cache': 'miss', 'X-OSIRIS-Source-Ok': 'false' } },
    );
  }
}

type RouteHandler<TReq extends Request = Request> = (req: TReq) => Promise<Response>;

/** The handler's own answer (a 4xx/5xx or an {error} body) to pass on instead of caching. */
class NotCacheable extends Error {
  constructor(readonly res: Response) { super(`not cacheable (${res.status})`); }
}

/**
 * Run the handler and return its JSON. A non-OK response or an {error} body (some
 * routes return those with HTTP 200) throws NotCacheable, so a good snapshot is kept.
 */
async function cacheableJson(res: Response): Promise<unknown> {
  if (!res.ok) throw new NotCacheable(res);
  const data = (await res.clone().json()) as unknown;
  if (data && typeof data === 'object' && 'error' in data) throw new NotCacheable(res);
  return data;
}

async function serve<TReq extends Request>(
  kind: string, key: string, ttlMs: number, handler: RouteHandler<TReq>, req: TReq, opts?: CacheOpts<unknown>,
): Promise<Response> {
  try {
    const r = await cacheFirst(key, ttlMs, async () => cacheableJson(await handler(req)), opts);
    return NextResponse.json(r.data as Record<string, unknown>, { headers: staleHeaders(r) });
  } catch (err) {
    // Several readers may share this answer, and a body can be read only once.
    if (err instanceof NotCacheable) return err.res.clone();
    console.error(`[OSIRIS][feed] ${kind} failed:`, err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: `Failed to fetch ${kind}`, kind },
      { status: 502, headers: { 'X-OSIRIS-Cache': 'miss', 'X-OSIRIS-Source-Ok': 'false' } },
    );
  }
}

/**
 * Low-touch wrapper: cache a route's own JSON output without extracting its
 * fetch logic. Usage in a route file:
 *
 *   async function _GET(req: Request) { ...existing handler... }
 *   export const GET = withCache('news', 30 * 60_000, _GET);
 *
 * On a cache hit the inner handler is NOT called (no upstream request). On a
 * cold miss it runs once and the JSON body is stored; on stale it serves the
 * cached body and refreshes in the background; if the source is down the last
 * good body keeps serving (flagged via headers).
 */
export function withCache<TReq extends Request>(
  kind: string,
  ttlMs: number,
  handler: RouteHandler<TReq>,
  opts?: CacheOpts<unknown>,
): RouteHandler<TReq> {
  return (req) => serve(kind, kind, ttlMs, handler, req, opts);
}

/**
 * Per-query cache for on-demand lookups (OSINT, geo, dossiers). `params` names every
 * query parameter the handler reads; only those, and only their first value, are part
 * of the key. Others would let one lookup fill the cache under any number of keys.
 */
export function withQueryCache<TReq extends Request>(
  kind: string,
  ttlMs: number,
  params: readonly string[],
  handler: RouteHandler<TReq>,
  opts?: CacheOpts<unknown>,
): RouteHandler<TReq> {
  return (req) => {
    const given = new URL(req.url).searchParams;
    const used = new URLSearchParams();
    for (const p of [...params].sort()) {
      const v = given.get(p);
      if (v !== null) used.set(p, v);
    }
    const qs = used.toString();
    return serve(kind, qs ? `${kind}?${qs}` : kind, ttlMs, handler, req, opts);
  };
}
