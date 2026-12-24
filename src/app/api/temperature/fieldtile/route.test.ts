import { afterEach, expect, it, vi } from 'vitest';
// No disk cache: maps drawn earlier on this machine must not answer for the source.
vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>();
  return { ...real, promises: { ...real.promises, stat: async () => { throw new Error('ENOENT'); } } };
});
import { GET } from './route';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const tile = (qs: string) => GET(new Request(`http://x/api/temperature/fieldtile?z=0&x=0&y=0&${qs}`));

it('refuses a day the source does not have, without a request (#153)', async () => {
  const f = vi.fn();
  vi.stubGlobal('fetch', f);
  for (const d of ['1984-12-31', '2999-01-01', '../x']) expect((await tile(`domain=ocean&source=noaa-coraltemp&date=${encodeURIComponent(d)}`)).status).toBe(404);
  expect(f).not.toHaveBeenCalled();
});

it('never draws the latest map for a past day when the source fails (#153)', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const urls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (u: string) => { urls.push(decodeURIComponent(u)); return new Response('', { status: 404 }); }));
  expect((await tile('domain=ocean&source=noaa-coraltemp&date=1998-01-15')).status).toBe(500);
  expect(urls.length).toBeGreaterThan(0);
  expect(urls.every((u) => u.includes('(1998-01-15T12:00:00Z)'))).toBe(true);
});

it('check=1 answers at once while a map is still being drawn, and reports a failure (#153)', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  expect((await tile('domain=ocean&source=noaa-oisst&date=1999-01-15&check=1')).status).toBe(202);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
  expect((await tile('domain=ocean&source=noaa-coraltemp&date=1999-01-15&check=1')).status).toBe(502);
});
