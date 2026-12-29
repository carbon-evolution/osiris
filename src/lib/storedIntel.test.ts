import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { closePool, ensureSchema, getPool } from './db/postgres';
import { upsertRecords } from './feedStore';
import { storedCve, storedIndicators } from './storedIntel';
import { skipPostgres } from '../test/services';

const HASH = 'c'.repeat(64);
const CVE = 'CVE-1999-990001';
const UIDS = ['t-ip', 't-dom', 't-url', HASH, CVE];

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe.skipIf(skipPostgres)('stored feeds', () => {
  const clean = () => getPool().query('DELETE FROM feed_items WHERE uid = ANY($1)', [UIDS]);
  beforeAll(async () => {
    await ensureSchema();
    await clean();
    await upsertRecords('threatfox', [
      { uid: 't-ip', risk: 75, data: { ioc: '192.0.2.77:4433', ioc_type: 'ip:port', malware: 'TestRAT', threat_type: 'botnet_cc' } },
      { uid: 't-dom', risk: 75, data: { ioc: 'c2.osiris-test.example', ioc_type: 'domain', malware: 'TestRAT' } },
    ]);
    await upsertRecords('urlhaus', [{ uid: 't-url', risk: 90, data: { url: 'http://192.0.2.77/x.sh', host: '192.0.2.77', threat: 'malware_download', tags: ['elf'] } }]);
    await upsertRecords('malwarebazaar', [{ uid: HASH, risk: 80, data: { signature: 'TestStealer', tags: null } }]);
    await upsertRecords('epss', [{ uid: CVE, risk: 42, data: { epss: 0.42, percentile: 0.97 } }]);
    await upsertRecords('kev', [{ uid: CVE, risk: 100, data: { dateAdded: '2026-12-01' } }]);
    await upsertRecords('cve', [{ uid: CVE, risk: 98, data: { description: 'a stored flaw', published: '2026-11-30' } }]);
  });
  afterAll(async () => { await clean(); await closePool(); });

  it('finds an address in ip:port indicators and in URLs', async () => {
    const hits = await storedIndicators('192.0.2.77');
    expect(hits.map((h) => [h.feed, h.indicator]).sort()).toEqual([['ThreatFox', '192.0.2.77:4433'], ['URLhaus', 'http://192.0.2.77/x.sh']]);
    expect(hits.find((h) => h.feed === 'URLhaus')).toMatchObject({ threat: 'malware_download', tags: ['elf'] });
  });

  it('finds a domain, a URL and a hash, but no partial or wildcard match', async () => {
    expect(await storedIndicators('C2.osiris-test.example')).toMatchObject([{ malware: 'TestRAT' }]);
    expect(await storedIndicators('http://192.0.2.77/x.sh')).toHaveLength(1);
    expect(await storedIndicators(HASH.toUpperCase())).toMatchObject([{ feed: 'MalwareBazaar', malware: 'TestStealer' }]);
    for (const q of ['192.0.2.7', 'osiris-test.example', '%', '']) expect(await storedIndicators(q)).toEqual([]);
  });

  it('leaves out indicators older than 30 days and scores older than 3', async () => {
    await getPool().query("UPDATE feed_items SET seen_at = now() - interval '31 days' WHERE uid = ANY($1)", [['t-dom']]);
    expect(await storedIndicators('c2.osiris-test.example')).toEqual([]);
    expect(await storedCve(CVE.toLowerCase())).toEqual({
      epss: 0.42, epss_percentile: 0.97, kev_added: '2026-12-01', nvd: { description: 'a stored flaw', published: '2026-11-30', cvss: 9.8 },
    });
    await getPool().query("UPDATE feed_items SET seen_at = now() - interval '4 days' WHERE uid = $1", [CVE]);
    expect(await storedCve(CVE)).toEqual({ nvd: expect.anything() });
  });

  it('reads nothing with LOCAL_FIRST=false', async () => {
    vi.stubEnv('LOCAL_FIRST', 'false');
    expect(await storedIndicators('192.0.2.77')).toEqual([]);
  });
});

it('answers "nothing" when the database fails', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(getPool(), 'query').mockImplementation(() => { throw new Error('down'); });
  expect(await storedIndicators('192.0.2.77')).toEqual([]);
  expect(await storedCve(CVE)).toEqual({});
});
