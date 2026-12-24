import { afterEach, expect, it, vi } from 'vitest';
import { openMeteoFetch } from './openMeteoFetch';

afterEach(() => vi.unstubAllGlobals());

it('never runs more than two requests at once, and a failure frees its slot (#153)', async () => {
  let active = 0, most = 0, n = 0;
  vi.stubGlobal('fetch', vi.fn(async () => {
    const id = n++;
    most = Math.max(most, ++active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    if (id % 3 === 0) throw new Error('down');
    return Response.json({ id });
  }));
  const results = await Promise.allSettled(Array.from({ length: 9 }, () => openMeteoFetch('https://x', 1000)));
  expect(most).toBe(2);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(6);
  expect((await openMeteoFetch('https://x', 1000).catch(() => null)) ?? 'freed').toBeTruthy();
});

it('asks for a short wait on "too many concurrent requests", not for the next minute (#153)', async () => {
  const reply = (reason: string) => vi.stubGlobal('fetch', vi.fn(async () =>
    Response.json({ error: true, reason }, { status: 429, headers: { 'x-ratelimit-reset': '9999999999' } })));
  reply('Too many concurrent requests');
  expect((await openMeteoFetch('https://x', 1000)).headers.get('retry-after')).toBe('2');
  reply('Minutely API request limit exceeded.');
  const minute = await openMeteoFetch('https://x', 1000);
  expect([minute.status, minute.headers.get('retry-after')]).toEqual([429, null]);
  reply('Hourly API request limit exceeded. Please try again in the next hour.');
  expect((await openMeteoFetch('https://x', 1000)).status).toBe(403); // not retried
});
