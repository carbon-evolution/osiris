import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The module keeps the parsed list in module state, so each test re-imports it.
async function load() {
  vi.resetModules();
  return import('./sanctions');
}

const HEADER = 'id,schema,name,aliases,countries,program_ids,sanctions,first_seen,last_seen';
const CSV = [
  HEADER,
  'ofac-1,Organization,"Acme Holdings, Ltd.",Acme Group;ACME-HOLD,ir;ae,IRAN;SDGT,"OFAC ""SDN"" list",2020-01-01,2026-01-01',
  'ofac-2,Person,Ivan Petrov,"Petrov, Ivan",ru,RUSSIA-EO14024,OFAC,2022-03-01,2026-01-01',
  'ofac-3,Vessel,Sea Star,"Star of the\nSea",kp,DPRK,OFAC,2019-01-01,2026-01-01',
  'ofac-4,Company,Acme Shipping,,,,,,',
  ',Person,,,,,,,', // no name: skipped
].join('\r\n');

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => new Response(CSV, { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('normName', () => {
  it('lower-cases, strips punctuation and collapses whitespace (Unicode-aware)', async () => {
    const { normName } = await load();
    expect(normName('  Acme Holdings, Ltd.  ')).toBe('acme holdings ltd');
    expect(normName('Petrov,\tIvan')).toBe('petrov ivan');
    expect(normName('Société Générale')).toBe('société générale');
    expect(normName('!!!')).toBe('');
  });
});

describe('CSV loading', () => {
  it('parses quoted commas, escaped quotes, embedded newlines and ;-lists', async () => {
    const { matchExact, indexSize } = await load();
    expect(await indexSize()).toBe(4);
    const [acme] = await matchExact('acme holdings ltd');
    expect(acme).toMatchObject({
      id: 'ofac-1', schema: 'Organization', name: 'Acme Holdings, Ltd.',
      aliases: ['Acme Group', 'ACME-HOLD'], countries: ['ir', 'ae'], programs: ['IRAN', 'SDGT'],
      sanctions: 'OFAC "SDN" list', first_seen: '2020-01-01',
    });
    const [vessel] = await matchExact('star of the sea');
    expect(vessel.aliases).toEqual(['Star of the\nSea']);
  });

  it('downloads the list once for concurrent callers (single flight)', async () => {
    const { matchExact } = await load();
    await Promise.all([matchExact('Ivan Petrov'), matchExact('Sea Star'), matchExact('Acme Group')]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws on first load if the source is down', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 503 }));
    const { matchExact } = await load();
    await expect(matchExact('Ivan Petrov')).rejects.toThrow('OpenSanctions HTTP 503');
  });

  it('rejects an empty CSV', async () => {
    fetchMock.mockResolvedValue(new Response(HEADER, { status: 200 }));
    const { indexSize } = await load();
    await expect(indexSize()).rejects.toThrow('CSV empty');
  });

  it('keeps serving the old list when a refresh after 24h fails', async () => {
    const t0 = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(t0);
    const { matchExact } = await load();
    expect(await matchExact('Ivan Petrov')).toHaveLength(1);
    fetchMock.mockResolvedValue(new Response('', { status: 500 }));
    now.mockReturnValue(t0 + 25 * 3600_000);
    expect(await matchExact('Ivan Petrov')).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('matchExact', () => {
  it('matches names and aliases after normalisation only', async () => {
    const { matchExact } = await load();
    expect((await matchExact('PETROV, IVAN')).map(e => e.id)).toEqual(['ofac-2']);
    expect((await matchExact('acme-hold')).map(e => e.id)).toEqual(['ofac-1']);
    // No substring matches here: "Acme" must not hit "Acme Holdings".
    expect(await matchExact('Acme')).toEqual([]);
  });

  it('ignores queries shorter than 3 characters without loading the list', async () => {
    const { matchExact } = await load();
    expect(await matchExact('ab')).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('search', () => {
  it('ranks exact name, exact alias, then substrings', async () => {
    const { search } = await load();
    expect((await search('acme')).map(e => e.id)).toEqual(['ofac-1', 'ofac-4']);
    expect((await search('Acme Shipping')).map(e => e.id)).toEqual(['ofac-4']);
    expect((await search('Acme Group'))[0].id).toBe('ofac-1');
  });

  it('filters by schema and honours the limit', async () => {
    const { search } = await load();
    expect((await search('acme', { schema: 'Company' })).map(e => e.id)).toEqual(['ofac-4']);
    expect(await search('acme', { limit: 1 })).toHaveLength(1);
  });

  it('ignores queries shorter than 4 characters', async () => {
    const { search } = await load();
    expect(await search('acm')).toEqual([]);
  });
});
