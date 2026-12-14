import { describe, expect, it, vi } from 'vitest';
import { createGridServer, isDomainComplete, type GridMeta } from './serve';

type P = { meta: GridMeta; tag: string };
const grid = (tag: string, meta: Partial<GridMeta> = {}): P => ({ tag, meta: { step: 5, complete: true, ...meta } });
const partial = (tag: string, land = true, ocean = false): P =>
  grid(tag, { complete: false, landComplete: land, oceanComplete: ocean });

/** A build whose result the test settles by hand. */
function manualBuild() {
  const pending: { resolve: (p: P) => void; reject: (e: unknown) => void }[] = [];
  const build = vi.fn(() => new Promise<P>((resolve, reject) => pending.push({ resolve, reject })));
  return { build, pending };
}

function server(over: Partial<Parameters<typeof createGridServer<P>>[0]> = {}) {
  let t = 0;
  const deps = {
    readFresh: vi.fn(async () => null as P | null),
    readStale: vi.fn(async () => null as P | null),
    build: vi.fn(async () => grid('built')),
    write: vi.fn(async () => {}),
    incompleteTtlMs: 300_000,
    failTtlMs: 60_000,
    now: () => t,
    ...over,
  };
  return { get: createGridServer<P>(deps), deps, advance: (ms: number) => (t += ms) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('isDomainComplete (#111)', () => {
  it('uses the per-domain flags', () => {
    const m: GridMeta = { step: 5, complete: false, landComplete: true, oceanComplete: false };
    expect(isDomainComplete(m, 'land')).toBe(true);
    expect(isDomainComplete(m, 'ocean')).toBe(false);
  });

  it('falls back to the whole-grid flag for older grids', () => {
    expect(isDomainComplete({ step: 5, complete: false }, 'land')).toBe(false);
    expect(isDomainComplete({ step: 5, complete: true }, 'ocean')).toBe(true);
    expect(isDomainComplete({ step: 5 }, 'ocean')).toBe(true);
  });
});

describe('createGridServer', () => {
  it('serves a fresh cache without building', async () => {
    const { get, deps } = server({ readFresh: vi.fn(async () => grid('fresh')) });
    expect((await get(5)).tag).toBe('fresh');
    expect(deps.build).not.toHaveBeenCalled();
  });

  it('with nothing to show, waits for the build and caches a complete grid', async () => {
    const { get, deps } = server();
    expect((await get(5)).tag).toBe('built');
    expect(deps.write).toHaveBeenCalledTimes(1);
  });

  it('serves the last complete grid at once and rebuilds in the background', async () => {
    const { build, pending } = manualBuild();
    const { get, deps } = server({ readStale: vi.fn(async () => grid('stale')), build });
    expect((await get(5)).tag).toBe('stale'); // did not wait for the build
    expect(build).toHaveBeenCalledTimes(1);
    pending[0].resolve(grid('new'));
    await flush();
    expect(deps.write).toHaveBeenCalledWith(5, expect.objectContaining({ tag: 'new' }));
  });

  it('shares one background rebuild between concurrent requests', async () => {
    const { build } = manualBuild();
    const { get } = server({ readStale: vi.fn(async () => grid('stale')), build });
    await Promise.all([get(5), get(5), get(5)]);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('never caches a partial build, and serves it when there is nothing better', async () => {
    const { get, deps } = server({ build: vi.fn(async () => partial('part')) });
    const first = await get(5);
    expect(first.tag).toBe('part');
    expect(isDomainComplete(first.meta, 'land')).toBe(true);
    expect(isDomainComplete(first.meta, 'ocean')).toBe(false);
    expect(deps.write).not.toHaveBeenCalled();
  });

  it('after a partial build, serves it without rebuilding until the TTL passes', async () => {
    const { get, deps, advance } = server({ build: vi.fn(async () => partial('part')) });
    await get(5);
    advance(60_000);
    expect((await get(5)).tag).toBe('part');
    expect(deps.build).toHaveBeenCalledTimes(1);
    advance(300_000);
    expect((await get(5)).tag).toBe('part'); // still served at once…
    await flush();
    expect(deps.build).toHaveBeenCalledTimes(2); // …while the retry runs behind it
  });

  it('prefers the last complete grid over a partial build', async () => {
    const stale = vi.fn(async () => null as P | null);
    const { get } = server({ readStale: stale, build: vi.fn(async () => partial('part')) });
    await get(5);
    stale.mockResolvedValue(grid('stale'));
    expect((await get(5)).tag).toBe('stale');
  });

  it('reports a failed background rebuild and keeps serving the fallback', async () => {
    const onBackgroundError = vi.fn();
    const { get } = server({
      readStale: vi.fn(async () => grid('stale')),
      build: vi.fn(async () => {
        throw new Error('land file missing');
      }),
      onBackgroundError,
    });
    expect((await get(5)).tag).toBe('stale');
    await flush();
    expect(onBackgroundError).toHaveBeenCalledTimes(1);
  });
});
