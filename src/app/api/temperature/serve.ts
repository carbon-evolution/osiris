/**
 * OSIRIS — how the temperature grid is served: cache, fallback and background rebuild.
 *
 * Kept free of fs/fetch so the policy can be tested on its own (#109, #111).
 */
import { createSingleFlight } from './fetching';

export type GridDomain = 'land' | 'ocean';

export interface GridMeta {
  step: number;
  /** True only when every Open-Meteo batch (land and ocean) succeeded. */
  complete?: boolean;
  landComplete?: boolean;
  oceanComplete?: boolean;
}

/**
 * Whether a grid can be drawn for one domain. A grid whose only failures were ocean
 * batches still has every land point, and vice versa. Grids written before the
 * per-domain flags fall back to the whole-grid flag (absent = not known to be partial).
 */
export function isDomainComplete(meta: GridMeta, domain: GridDomain): boolean {
  const own = domain === 'land' ? meta.landComplete : meta.oceanComplete;
  if (own !== undefined) return own;
  return meta.complete !== false;
}

export interface GridServerDeps<P extends { meta: GridMeta }> {
  /** The cached grid if it is complete and within its TTL. */
  readFresh(step: number): Promise<P | null>;
  /** The last complete grid on disk, however old. */
  readStale(step: number): Promise<P | null>;
  build(step: number): Promise<P>;
  write(step: number, payload: P): Promise<void>;
  /** After a partial build, wait this long before trying again. */
  incompleteTtlMs: number;
  /** A build that throws is remembered this long (no rebuild per request). */
  failTtlMs: number;
  now?: () => number;
  onBackgroundError?: (error: unknown) => void;
}

/**
 * Grid server, stale-while-revalidate:
 * - a fresh complete cache is served as is;
 * - otherwise, if anything is available to show (the last complete grid on disk, or the
 *   last partial build in memory), it is returned at once and a rebuild starts in the
 *   background; a partial build is not retried before `incompleteTtlMs`;
 * - only with nothing to show does the caller wait for the build.
 * Concurrent rebuilds share one build. Only complete grids are written.
 */
export function createGridServer<P extends { meta: GridMeta }>(deps: GridServerDeps<P>) {
  const now = deps.now ?? Date.now;
  const flight = createSingleFlight<P>(deps.failTtlMs, now);
  const lastPartial = new Map<number, { payload: P; at: number }>();

  function rebuild(step: number): Promise<P> {
    return flight(String(step), async () => {
      const payload = await deps.build(step);
      if (payload.meta.complete) {
        lastPartial.delete(step);
        await deps.write(step, payload);
        return payload;
      }
      lastPartial.set(step, { payload, at: now() });
      return (await deps.readStale(step)) ?? payload;
    });
  }

  return async function get(step: number): Promise<P> {
    const fresh = await deps.readFresh(step);
    if (fresh) return fresh;

    const partial = lastPartial.get(step);
    const fallback = (await deps.readStale(step)) ?? partial?.payload ?? null;
    if (!fallback) return rebuild(step);

    const waitingOutPartial = partial !== undefined && now() - partial.at < deps.incompleteTtlMs;
    if (!waitingOutPartial) rebuild(step).catch((e) => deps.onBackgroundError?.(e));
    return fallback;
  };
}
