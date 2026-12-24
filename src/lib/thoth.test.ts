import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/feeds/serve', () => ({ withQueryCache: (_k: string, _t: number, _p: string[], h: unknown) => h }));
import { GET } from '@/app/api/thoth/route';
import { thothItems, thothQuery } from './thoth';

const article = { id: 1, url: 'https://x.example/a', title: '工控', title_en: null, publisher: 'X', country: 'TW', language: 'zh-Hant', published_at: '2026-12-24T01:00:00+00:00', severity: 'high', cves: ['CVE-1', 2] };
const get = (qs = '') => (GET as (r: Request) => Promise<Response>)(new Request(`http://o/api/thoth${qs}`));

beforeEach(() => { vi.stubEnv('THOTH_URL', 'http://thoth.test/'); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('THOTH news (#161)', () => {
  it('builds the query for a view and refuses an unknown topic', () => {
    expect(String(thothQuery('ot', false, true))).toBe('days=30&limit=100&category=ot&language=en');
    expect(String(thothQuery('all', true, false))).toBe('days=7&limit=100&severity=critical%2Chigh');
    expect(thothQuery('ot&source=x', false, false)).toBeNull();
  });

  it('keeps only rows with a headline and a web link', () => {
    expect(thothItems([article, { ...article, url: 'javascript:alert(1)' }, { ...article, title: '' }]))
      .toEqual([{ id: 1, title: '工控', url: 'https://x.example/a', source: 'X', country: 'TW', language: 'zh-Hant', published: article.published_at, severity: 'high', cves: ['CVE-1'] }]);
  });

  it('asks THOTH, and answers 503 when it is off and 400 for an unknown topic', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => { calls.push(u); return Response.json({ total: 57, items: [article] }); }));
    expect(await (await get('?topic=ot&lang=en')).json()).toMatchObject({ total: 57, days: 30, items: [{ id: 1 }] });
    expect(calls[0]).toBe('http://thoth.test/api/articles?days=30&limit=100&category=ot&language=en');
    expect((await get('?topic=nope')).status).toBe(400);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    const off = await get();
    expect(off.status).toBe(503);
    expect(await off.json()).toEqual({ error: 'THOTH is not reachable' });
  });
});
