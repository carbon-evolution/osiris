import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { stubFetch, get, json, fail, nextIp, passThroughCache } from '@/test/http';

// Handlers are tested directly (no Postgres/Redis): the cache wrapper passes
// through, Redis is "down" (so guardRequest uses its in-memory fallback) and
// audit writes are dropped.
vi.mock('@/lib/feeds/serve', () => passThroughCache());
vi.mock('@/lib/db/redis', () => ({ getRedis: () => ({ status: 'end' }) }));
// Stored feeds: empty unless a test fills them.
const stored = vi.hoisted(() => ({ cve: {} as object, indicators: [] as object[] }));
vi.mock('@/lib/storedIntel', () => ({ storedCve: async () => stored.cve, storedIndicators: async () => stored.indicators }));
vi.mock('@/lib/audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('@/lib/sanctions', () => ({
  matchExact: vi.fn(async (v: string) => (v === 'Sanctioned Telecom' ? [{ id: 'ofac-9', name: v }] : [])),
  search: vi.fn(async (q: string, opts: { limit: number }) => [{ id: 'ofac-1', name: q, limit: opts.limit }]),
}));

beforeEach(() => {
  vi.stubEnv('TRUST_PROXY_HEADERS', 'true');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function rateLimitAfter(handler: (r: Request) => Promise<Response>, url: string, allowed: number) {
  const ip = nextIp();
  for (let i = 0; i < allowed; i++) expect((await handler(get(url, ip))).status).not.toBe(429);
  return handler(get(url, ip));
}

describe('osint/github', () => {
  const load = async () => (await import('./github/route')).GET;

  it.each(['', '-lead', 'trail-', 'dou--ble', 'a'.repeat(40), '../orgs/x', 'user?x=1', 'us er'])(
    'rejects username %j without calling GitHub',
    async (user) => {
      const { calls } = stubFetch(() => json({}));
      const res = await (await load())(get(`http://x/api/osint/github?user=${encodeURIComponent(user)}`));
      expect(res.status).toBe(400);
      expect(calls).toHaveLength(0);
    },
  );

  it('maps the profile and recent repos, with timeouts on both calls', async () => {
    const { calls } = stubFetch((url) => url.endsWith('/repos?sort=updated&per_page=5')
      ? json([{ name: 'osiris', language: 'TypeScript', updated_at: '2026-12-01' }])
      : json({ login: 'octo-cat', name: 'Octo', public_repos: 3, followers: 9, twitter_username: 'oc' }));
    const res = await (await load())(get('http://x/api/osint/github?user=octo-cat'));
    expect(await res.json()).toMatchObject({
      username: 'octo-cat', name: 'Octo', twitter: 'oc', public_repos: 3,
      recent_repos: [{ name: 'osiris', language: 'TypeScript', updated: '2026-12-01' }],
    });
    expect(calls.every(c => c.init?.signal instanceof AbortSignal)).toBe(true);
  });

  it('404s for an unknown user and returns a generic 502 on upstream errors', async () => {
    stubFetch(() => fail(404));
    expect((await (await load())(get('http://x/api/osint/github?user=nobody'))).status).toBe(404);
    stubFetch(() => fail(500));
    const res = await (await load())(get('http://x/api/osint/github?user=someone'));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'GitHub lookup failed' });
  });

  it('is rate limited per client', async () => {
    stubFetch(() => json({ login: 'x' }));
    expect((await rateLimitAfter(await load(), 'http://x/api/osint/github?user=x', 20)).status).toBe(429);
  });
});

describe('osint/leaks', () => {
  const load = async () => (await import('./leaks/route')).GET;

  it.each(['not-an-email', 'a@b', 'a b@c.com', `${'a'.repeat(250)}@x.io`])('rejects %j', async (email) => {
    const { calls } = stubFetch(() => json({}));
    expect((await (await load())(get(`http://x/api/osint/leaks?email=${encodeURIComponent(email)}`))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('summarises breaches and exposed data classes', async () => {
    const { calls } = stubFetch(() => json({
      BreachesSummary: { site: 'Adobe;LinkedIn;' },
      ExposedData: [{ data_classes: ['Passwords', 'Emails'] }, { data_classes: ['Emails'] }, { data_classes: 'bad' }],
    }));
    const res = await (await load())(get('http://x/api/osint/leaks?email=a%2Btag%40example.com'));
    expect(await res.json()).toEqual({
      email: 'a+tag@example.com', breached: true, breaches: ['Adobe', 'LinkedIn'], data_exposed: ['Emails', 'Passwords'],
    });
    expect(calls[0].url).toContain('email=a%2Btag%40example.com');
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('reports not breached on 404 and hides upstream errors', async () => {
    stubFetch(() => fail(404));
    expect(await (await (await load())(get('http://x/api/osint/leaks?email=a@b.co'))).json()).toMatchObject({ breached: false });
    stubFetch(() => fail(500));
    expect(await (await (await load())(get('http://x/api/osint/leaks?email=a@b.co'))).json()).toEqual({ error: 'Leak lookup failed' });
  });
});

describe('osint/mac', () => {
  const load = async () => (await import('./mac/route')).GET;

  it.each(['', 'zz', '00:11', '00:11:22:33:44:55:66:77:88'])('rejects %j', async (mac) => {
    const { calls } = stubFetch(() => new Response('Vendor'));
    expect((await (await load())(get(`http://x/api/osint/mac?mac=${encodeURIComponent(mac)}`))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('normalises the MAC, strips junk and returns the vendor prefix', async () => {
    const { calls } = stubFetch(() => new Response('  Apple, Inc.\n'));
    const res = await (await load())(get('http://x/api/osint/mac?mac=' + encodeURIComponent('a4:83:e7/../x:12:34:56')));
    expect(await res.json()).toEqual({ mac: 'A4:83:E7:12:34:56', vendor: 'Apple, Inc.', prefix: 'A483E7' });
    expect(calls[0].url).toBe('https://api.macvendors.com/A4%3A83%3AE7%3A12%3A34%3A56');
  });

  it('maps 404 to "Not Found" and other errors to a generic 502', async () => {
    stubFetch(() => fail(404));
    expect(await (await (await load())(get('http://x/api/osint/mac?mac=001122'))).json()).toMatchObject({ vendor: 'Not Found' });
    stubFetch(() => fail(429));
    const res = await (await load())(get('http://x/api/osint/mac?mac=001122'));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'MAC lookup failed' });
  });
});

describe('osint/sweep', () => {
  const load = async () => (await import('./sweep/route')).GET;

  it.each([
    ['', 'Missing ip parameter'],
    ['ip=1.2.3', 'Invalid IPv4 address format'],
    ['ip=10.0.0.1', 'Private and reserved IP ranges are not allowed'],
    ['ip=8.8.8.8&cidr=16', 'CIDR must be between 24 and 32'],
    ['ip=8.8.8.8&cidr=abc', 'CIDR must be between 24 and 32'],
  ])('400 for %j', async (qs, error) => {
    const { calls } = stubFetch(() => json({}));
    const res = await (await load())(get(`http://x/api/osint/sweep?${qs}`));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(error);
    expect(calls).toHaveLength(0);
  });

  it('returns the geolocated centre for a public IP', async () => {
    stubFetch(() => json({ status: 'success', lat: 1.5, lon: 2.5, city: 'C', regionName: 'R', country: 'X', countryCode: 'XX', isp: 'I', as: 'AS1 X', org: 'O' }));
    const res = await (await load())(get('http://x/api/osint/sweep?ip=8.8.8.8&cidr=28'));
    expect(await res.json()).toEqual({
      center: { lat: 1.5, lng: 2.5, city: 'C', region: 'R', country: 'X', countryCode: 'XX', isp: 'I', asn: 'AS1 X', org: 'O' },
      target_ip: '8.8.8.8', cidr: 28,
    });
  });

  it('cannot dodge its per-client limit by rotating a forged X-Forwarded-For', async () => {
    vi.stubEnv('TRUST_PROXY_HEADERS', '');
    stubFetch(() => json({ status: 'success' }));
    const GET = await load();
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await GET(get('http://x/api/osint/sweep?ip=8.8.8.8'))).status);
    // Without a trusted proxy every request shares one bucket, whatever XFF says.
    expect(statuses).toContain(429);
  });

  it('maps geolocation failures', async () => {
    stubFetch(() => json({ status: 'fail', message: 'reserved range' }));
    expect((await (await load())(get('http://x/api/osint/sweep?ip=8.8.8.8'))).status).toBe(422);
    stubFetch(() => fail(500));
    expect((await (await load())(get('http://x/api/osint/sweep?ip=8.8.8.8'))).status).toBe(502);
  });
});

describe('osint/sanctions', () => {
  const load = async () => (await import('./sanctions/route')).GET;

  it('validates query length and schema', async () => {
    const GET = await load();
    expect((await GET(get('http://x/api/osint/sanctions'))).status).toBe(400);
    expect((await GET(get('http://x/api/osint/sanctions?query=abc'))).status).toBe(400);
    expect((await GET(get('http://x/api/osint/sanctions?query=acme&schema=constructor'))).status).toBe(400);
  });

  it.each([
    ['', 25], ['&limit=5', 5], ['&limit=0', 1], ['&limit=1000', 100], ['&limit=abc', 25],
  ])('limit%s -> %d', async (qs, limit) => {
    const res = await (await load())(get(`http://x/api/osint/sanctions?query=acme+corp&schema=Company${qs}`));
    const body = await res.json();
    expect(body.matches[0].limit).toBe(limit);
    expect(body.schema).toBe('Company');
  });
});

describe('osint/certs', () => {
  const load = async () => (await import('./certs/route')).GET;

  it('rejects malformed domains before any lookup', async () => {
    const { calls } = stubFetch(() => json([]));
    expect((await (await load())(get('http://x/api/osint/certs?domain=-bad'))).status).toBe(400);
    expect((await (await load())(get('http://x/api/osint/certs'))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('collects subdomains on label boundaries only and dedupes certificates', async () => {
    stubFetch(() => json([
      { id: 1, common_name: 'example.com', serial_number: 'A', issuer_name: 'LE', name_value: '*.example.com\nWWW.example.com\nevilexample.com' },
      { id: 2, common_name: 'example.com', serial_number: 'A', name_value: 'dup.example.com' },
      { id: 3, common_name: 'api.example.com', serial_number: 'B', name_value: 'api.example.com' },
    ]));
    const body = await (await (await load())(get('http://x/api/osint/certs?domain=example.com'))).json();
    expect(body.source).toBe('crt.sh');
    expect(body.subdomains).toEqual(['api.example.com', 'example.com', 'www.example.com']);
    expect(body.certificates.map((c: { id: number }) => c.id)).toEqual([1, 3]);
    expect(body.total_certs).toBe(3);
  });

  it('falls back to certspotter, then 502s when both fail', async () => {
    stubFetch((url) => new URL(url).hostname === 'crt.sh' ? fail(502) : json([{ id: 'cs1', dns_names: ['mail.example.com', 'other.org'], issuer: { name: 'DigiCert' } }]));
    const body = await (await (await load())(get('http://x/api/osint/certs?domain=example.com'))).json();
    expect(body).toMatchObject({ source: 'certspotter', subdomains: ['mail.example.com'] });
    expect(body.certificates[0]).toMatchObject({ issuer: 'DigiCert', common_name: 'mail.example.com' });

    stubFetch(() => fail(503));
    expect((await (await load())(get('http://x/api/osint/certs?domain=example.com'))).status).toBe(502);
  });
});

describe('osint/cve', () => {
  const load = async () => (await import('./cve/route')).GET;

  it.each(['', 'CVE-24-1', 'CVE-2024-12', 'CVE-2024-1234/../x'])('rejects %j', async (cve) => {
    const { calls } = stubFetch(() => json({}));
    expect((await (await load())(get(`http://x/api/osint/cve?cve=${encodeURIComponent(cve)}`))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('parses a MITRE CVE 5.0 record', async () => {
    stubFetch(() => json({
      cveMetadata: { cveId: 'CVE-2024-3094', datePublished: '2024-03-29' },
      containers: { cna: {
        descriptions: [{ lang: 'de', value: 'x' }, { lang: 'en', value: 'xz backdoor' }],
        metrics: [{ cvssV3_1: { baseScore: 10, vectorString: 'CVSS:3.1/AV:N', baseSeverity: 'CRITICAL' } }],
        problemTypes: [{ descriptions: [{ cweId: 'CWE-506' }] }],
        references: [{ url: 'https://a' }, { url: 'https://b' }],
        affected: [{ vendor: 'tukaani', product: 'xz', versions: [{ version: '5.6.0' }, { version: '5.6.1' }] }],
      } },
    }));
    const body = await (await (await load())(get('http://x/api/osint/cve?cve=cve-2024-3094'))).json();
    expect(body).toMatchObject({
      id: 'CVE-2024-3094', description: 'xz backdoor', cvss: 10, severity: 'CRITICAL', cwe: 'CWE-506',
      references: ['https://a', 'https://b'], affected: [{ vendor: 'tukaani', product: 'xz', versions: ['5.6.0', '5.6.1'] }],
      source: 'mitre',
    });
  });

  it('derives severity from a CVSS v2 score', async () => {
    stubFetch(() => json({ containers: { cna: { metrics: [{ cvssV2_0: { baseScore: 7.5 } }] } } }));
    const body = await (await (await load())(get('http://x/api/osint/cve?cve=CVE-2010-0001'))).json();
    expect(body).toMatchObject({ id: 'CVE-2010-0001', cvss: 7.5, severity: 'HIGH', description: 'No description available.' });
  });

  it('falls back to CIRCL, then to an "unavailable" stub', async () => {
    stubFetch((url) => url.includes('mitre') ? fail(404) : json({ id: 'CVE-2020-1', summary: 'from circl', cvss: 5 }));
    expect(await (await (await load())(get('http://x/api/osint/cve?cve=CVE-2020-0001'))).json()).toMatchObject({ source: 'circl', description: 'from circl' });
    stubFetch(() => fail(500));
    expect(await (await (await load())(get('http://x/api/osint/cve?cve=CVE-2020-0001'))).json()).toMatchObject({ source: 'unavailable', cvss: null });
  });

  it('adds stored EPSS and KEV without asking FIRST, and FIRST answers when nothing is stored', async () => {
    const world = () => stubFetch((url) => new URL(url).hostname === 'api.first.org'
      ? json({ data: [{ cve: 'CVE-2020-0001', epss: '0.250000000', percentile: '0.900000000' }] })
      : json({ containers: { cna: {} } }));
    const ask = async () => (await (await load())(get('http://x/api/osint/cve?cve=CVE-2020-0001'))).json();
    let { calls } = world();
    const live = await ask();
    expect(live).toMatchObject({ source: 'mitre', epss: 0.25, epss_percentile: 0.9 });
    expect(live).not.toHaveProperty('kev_added');
    expect(calls).toHaveLength(2);
    stored.cve = { epss: 0.5, epss_percentile: 0.95, kev_added: '2026-01-02' };
    ({ calls } = world());
    expect(await ask()).toMatchObject({ epss: 0.5, kev_added: '2026-01-02' });
    expect(calls).toHaveLength(1);
    stored.cve = {};
  });

  it('answers from the stored NVD record when both sources are down', async () => {
    stored.cve = { epss: 0.5, nvd: { description: 'stored text', published: '2020-01-01', cvss: 9.8 } };
    const ask = async () => (await (await load())(get('http://x/api/osint/cve?cve=CVE-2020-0001'))).json();
    stubFetch(() => fail(503));
    expect(await ask()).toMatchObject({ source: 'nvd (stored)', description: 'stored text', cvss: 9.8, severity: 'CRITICAL', epss: 0.5 });
    stubFetch(() => { throw new Error('network down'); });
    expect(await ask()).toMatchObject({ source: 'nvd (stored)' });
    stored.cve = {};
  });
});

describe('osint/ip', () => {
  const load = async () => (await import('./ip/route')).GET;

  it.each(['', 'example.com', '1.2.3.4/../x', '1.2.3.4?x'])('rejects %j', async (ip) => {
    const { calls } = stubFetch(() => json({}));
    expect((await (await load())(get(`http://x/api/osint/ip?ip=${encodeURIComponent(ip)}`))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('geolocates, rates proxies HIGH and cross-checks the operator against OFAC', async () => {
    stubFetch(() => json({ status: 'success', country: 'X', countryCode: 'XX', isp: 'Sanctioned Telecom', org: 'Org', as: 'AS9', asname: 'NAME', proxy: true, hosting: false, mobile: false }));
    const body = await (await (await load())(get('http://x/api/osint/ip?ip=203.0.113.5'))).json();
    expect(body.geo).toMatchObject({ country: 'X', isp: 'Sanctioned Telecom', as_number: 'AS9' });
    expect(body.reputation).toEqual({ is_proxy: true, is_hosting: false, is_mobile: false, risk_level: 'HIGH' });
    expect(body.sanctions_match).toEqual({ source: 'OFAC SDN', hits: [{ matched_value: 'Sanctioned Telecom', entries: [{ id: 'ofac-9', name: 'Sanctioned Telecom' }] }] });
  });

  it('still answers (LOW risk, no geo) when geolocation fails', async () => {
    stubFetch(() => fail(500));
    const body = await (await (await load())(get('http://x/api/osint/ip?ip=2001:db8::1'))).json();
    expect(body.geo).toBeUndefined();
    expect(body.reputation.risk_level).toBe('LOW');
    expect(body.sanctions_match).toBeNull();
  });
});

describe('osint/dns', () => {
  const load = async () => (await import('./dns/route')).GET;

  it('rejects malformed domains', async () => {
    const { calls } = stubFetch(() => json({}));
    expect((await (await load())(get('http://x/api/osint/dns?domain=localhost'))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('queries each record type over DoH and summarises', async () => {
    const { calls } = stubFetch((url) => {
      const type = new URL(url).searchParams.get('type');
      if (type === 'A') return json({ Status: 0, Answer: [{ name: 'example.com.', type: 1, TTL: 60, data: '93.184.215.14' }] });
      if (type === 'MX') return json({ Status: 0, Answer: [{ name: 'example.com.', type: 15, TTL: 60, data: '10 mail.example.com.' }] });
      if (type === 'TXT') return fail(500);
      return json({ Status: 0 });
    });
    const body = await (await (await load())(get('http://x/api/osint/dns?domain=example.com'))).json();
    expect(calls).toHaveLength(7);
    expect(body.summary).toEqual({ ip_addresses: ['93.184.215.14'], mail_servers: ['10 mail.example.com.'], nameservers: [], total_records: 2 });
    expect(body.records.TXT).toEqual([]);
  });
});

describe('osint/bgp', () => {
  const load = async () => (await import('./bgp/route')).GET;

  it('needs a query and refuses unrecognised formats', async () => {
    const { calls } = stubFetch(() => json({ data: {} }));
    expect((await (await load())(get('http://x/api/osint/bgp'))).status).toBe(400);
    expect((await (await load())(get('http://x/api/osint/bgp?query=example.com'))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('summarises an ASN: holder, v4/v6 prefixes and neighbours', async () => {
    stubFetch((url) => {
      if (url.includes('as-overview')) return json({ data: { holder: 'CLOUDFLARENET' } });
      if (url.includes('announced-prefixes')) return json({ data: { prefixes: [{ prefix: '1.1.1.0/24' }, { prefix: '2606:4700::/32' }, {}] } });
      return json({ data: { neighbours: [{ asn: 1 }, { asn: 2 }] } });
    });
    const body = await (await (await load())(get('http://x/api/osint/bgp?query=AS13335'))).json();
    expect(body).toMatchObject({
      type: 'asn', asn: { asn: 13335, name: 'CLOUDFLARENET' },
      prefixes: { ipv4: [{ prefix: '1.1.1.0/24' }], ipv6: [{ prefix: '2606:4700::/32' }], total_v4: 1, total_v6: 1 },
      peers: { total: 2 },
    });
  });

  it('resolves an IP to its prefix and origin ASNs', async () => {
    const { calls } = stubFetch((url) => url.includes('network-info')
      ? json({ data: { asns: ['13335'], prefix: '1.1.1.0/24' } })
      : json({ data: { holder: 'CLOUDFLARENET' } }));
    const body = await (await (await load())(get('http://x/api/osint/bgp?query=1.1.1.1'))).json();
    expect(body.ip.prefixes).toEqual([{ prefix: '1.1.1.0/24', asn: { asn: 13335, name: 'CLOUDFLARENET', country_code: '', description: 'CLOUDFLARENET' } }]);
    expect(calls[0].url).toContain('resource=1.1.1.1');
  });

  it('hides the upstream error behind a generic 500', async () => {
    stubFetch(() => fail(500));
    const res = await (await load())(get('http://x/api/osint/bgp?query=1.1.1.1'));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'BGP lookup failed' });
  });
});
