import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { stubFetch, get, json, fail, passThroughCache } from '@/test/http';

vi.mock('@/lib/feeds/serve', () => passThroughCache());
// Never the real cache: a local Redis or Postgres would keep the stub's hosts.
vi.mock('@/lib/cacheFirst', () => ({ cacheFirst: async (_k: string, _t: number, load: () => Promise<unknown>) => ({ data: await load() }) }));
// Stored feeds: empty unless a test fills them.
const stored = vi.hoisted(() => ({ indicators: [] as object[] }));
vi.mock('@/lib/storedIntel', () => ({ storedIndicators: async () => stored.indicators }));
vi.mock('@/lib/sanctions', () => ({
  matchExact: vi.fn(async (v: string) => (v === 'Sanctioned Hosting LLC' ? [{ id: 'ofac-7', name: v }] : [])),
}));
// safeFetch (whois HEAD probe) resolves names through this mock.
vi.mock('node:dns/promises', () => ({ lookup: vi.fn(async () => [{ address: '93.184.215.14', family: 4 }]) }));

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

describe('osint/dns-threat', () => {
  // One consistent upstream world for every test (the Spamhaus lists are cached per process).
  const DROP = '; Spamhaus DROP\n203.0.113.0/24 ; AS64500\n198.51.100.0/25 ; SBL2\n';
  const EDROP = '# EDROP\n192.0.2.0/24 ; AS64501\n';
  function world(over: Record<string, () => Response> = {}) {
    return stubFetch((url) => {
      for (const [k, v] of Object.entries(over)) if (url.includes(k)) return v();
      if (url.endsWith('/drop.txt')) return new Response(DROP);
      if (url.endsWith('/edrop.txt')) return new Response(EDROP);
      if (new URL(url).hostname === 'ip-api.com' && new URL(url).pathname === '/json/203.0.113.9') return json({ as: 'AS64500 Bad Net', org: 'Sanctioned Hosting LLC' });
      if (new URL(url).hostname === 'ip-api.com') return json({ as: 'AS15169 Google', org: 'Google' });
      // DNSBL: 203.0.113.9 is listed on zen.spamhaus.org only.
      if (url.includes('name=9.113.0.203.zen.spamhaus.org')) return json({ Answer: [{ type: 1, data: '127.0.0.2' }] });
      if (url.includes('name=good.example')) return json({ Answer: [{ type: 1, data: '8.8.8.8' }, { type: 5, data: 'cname.' }] });
      if (url.includes('name=bad.example')) return json({ Answer: [{ type: 1, data: '203.0.113.9' }] });
      return json({});
    });
  }
  const load = async () => (await import('./dns-threat/route')).GET;

  it('describes itself without a target', async () => {
    world();
    expect(await (await (await load())(get('http://x/api/osint/dns-threat'))).json()).toMatchObject({ usage: expect.stringContaining('?domain=') });
  });

  it.each(['ip=1.2.3.4/../x', 'ip=8.8.8.8%3Ffields%3Dall%23', 'ip=example.com', 'domain=-x', 'domain=a b.com'])(
    'refuses %s before any upstream call', async (qs) => {
      const { calls } = world();
      expect((await (await load())(get(`http://x/api/osint/dns-threat?${qs}`))).status).toBe(400);
      expect(calls).toHaveLength(0);
    },
  );

  it('flags an IP in a DROP CIDR, a listed ASN and a DNSBL hit as HIGH, with an OFAC hit', async () => {
    world();
    const body = await (await (await load())(get('http://x/api/osint/dns-threat?ip=203.0.113.9'))).json();
    expect(body.spamhaus).toMatchObject({
      cidr_blocks_loaded: 3, malicious_asns_loaded: 2, host_in_spamhaus: true,
      cidr_matches: [{ ip: '203.0.113.9', cidr: '203.0.113.0/24' }],
      asn_matches: [{ asn: 64500, org: 'Sanctioned Hosting LLC' }],
    });
    expect(body.dnsbl).toEqual({ listed: true, blocklists: [{ ip: '203.0.113.9', dnsbl: 'zen.spamhaus.org', listed: true, return_code: '127.0.0.2' }] });
    expect(body).toMatchObject({ risk_level: 'HIGH', risk_factors: ['Spamhaus', 'DNSBL'] });
    expect(body.sanctions_match.hits[0].matched_value).toBe('Sanctioned Hosting LLC');
  });

  it('resolves a domain and rates a clean one LOW', async () => {
    world();
    const body = await (await (await load())(get('http://x/api/osint/dns-threat?domain=good.example'))).json();
    expect(body).toMatchObject({ type: 'domain', resolved_ips: ['8.8.8.8'], risk_level: 'LOW', risk_factors: ['None'], sanctions_match: null });
    expect(body.reputation).toEqual({ asn_count: 1, unique_ips: 1, on_spamhaus: false, on_dnsbl: false });
  });

  it('treats a domain that does not resolve as a MEDIUM risk factor', async () => {
    world();
    const body = await (await (await load())(get('http://x/api/osint/dns-threat?domain=nx.example'))).json();
    expect(body).toMatchObject({ resolved_ips: [], risk_level: 'MEDIUM', risk_factors: ['NoResolve'] });
  });

  it('is limited to 10 requests per minute per client', async () => {
    world();
    const GET = await load();
    const ip = '198.18.200.1';
    for (let i = 0; i < 10; i++) await GET(get('http://x/api/osint/dns-threat', ip));
    expect((await GET(get('http://x/api/osint/dns-threat', ip))).status).toBe(429);
  });
});

describe('osint/whois', () => {
  const load = async () => (await import('./whois/route')).GET;
  const rdap = {
    handle: 'D1', ldhName: 'example.com', status: ['active'],
    events: [{ eventAction: 'registration', eventDate: '1995-08-14' }, { eventAction: 'expiration', eventDate: '2027-08-13' }, { eventAction: 'last changed', eventDate: '2026-08-14' }],
    nameservers: [{ ldhName: 'a.iana-servers.net' }],
    entities: [
      { handle: 'R1', roles: ['registrant'], vcardArray: ['vcard', [['fn', {}, 'text', 'Jane Doe'], ['org', {}, 'text', 'Sanctioned Hosting LLC']]] },
      { handle: 'X', roles: ['abuse'] },
    ],
  };

  it('rejects malformed domains', async () => {
    const { calls } = stubFetch(() => json({}));
    expect((await (await load())(get('http://x/api/osint/whois?domain=localhost'))).status).toBe(400);
    expect((await (await load())(get('http://x/api/osint/whois'))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('parses RDAP, grades security headers and cross-checks registrant names', async () => {
    const { calls } = stubFetch((url, init) => {
      if (url.startsWith('https://rdap.org/')) return json(rdap);
      expect(init?.method).toBe('HEAD');
      return new Response(null, { status: 200, headers: {
        'strict-transport-security': 'max-age=1', 'content-security-policy': "default-src 'self'", 'x-frame-options': 'DENY', server: 'ECS',
      } });
    });
    const body = await (await (await load())(get('http://x/api/osint/whois?domain=example.com'))).json();
    expect(body).toMatchObject({
      registration: '1995-08-14', expiration: '2027-08-13', last_changed: '2026-08-14',
      rdap: { name: 'example.com', nameservers: ['a.iana-servers.net'], entities: [{ handle: 'R1', name: 'Jane Doe', org: 'Sanctioned Hosting LLC' }] },
      http: { status: 200, headers: { server: 'ECS', 'x-frame-options': 'DENY' } },
      security_score: { score: 5, max: 7, grade: 'A' },
      sanctions_match: { source: 'OFAC SDN', hits: [{ matched_value: 'Sanctioned Hosting LLC' }] },
    });
    expect(calls.map(c => c.url)).toEqual(['https://rdap.org/domain/example.com', 'https://example.com']);
  });

  it('still answers when RDAP and the HTTP probe both fail', async () => {
    stubFetch(() => { throw new Error('network down'); });
    const body = await (await (await load())(get('http://x/api/osint/whois?domain=example.org'))).json();
    expect(body.rdap).toBeUndefined();
    expect(body.security_score).toBeUndefined();
    expect(body.sanctions_match).toBeNull();
  });
});

describe('osint/urlhaus', () => {
  async function load(key = 'test-key') {
    vi.resetModules();
    vi.stubEnv('URLHAUS_KEY', key);
    return (await import('./urlhaus/route')).GET;
  }

  it('without a key, checks hosts and URLs against the public list and never calls a miss clean', async () => {
    stubFetch(() => new Response('# Title\nbad.example\n1.2.3.4\n'));
    const GET = await load('');
    expect(await (await GET(get('http://x/api/osint/urlhaus?host=www.bad.example'))).json()).toMatchObject({ malicious: true, host: 'bad.example' });
    expect(await (await GET(get('http://x/api/osint/urlhaus?url=http://1.2.3.4:81/x.sh'))).json()).toMatchObject({ type: 'url', found: true });
    const miss = await (await GET(get('http://x/api/osint/urlhaus?host=ok.example'))).json();
    expect(miss.found).toBe(false);
    expect(miss).not.toHaveProperty('malicious');
    expect((await GET(get('http://x/api/osint/urlhaus?url=nonsense'))).status).toBe(400);
  });

  it('answers with usage when no target is given, and 503 needs_key for a hash without a key', async () => {
    const GET = await load('');
    expect(await (await GET(get('http://x/api/osint/urlhaus'))).json()).toMatchObject({ status: 'available' });
    const res = await GET(get('http://x/api/osint/urlhaus?hash=' + 'a'.repeat(64)));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ needs_key: true });
  });

  it('looks up a host with the Auth-Key header and maps listed URLs', async () => {
    const { calls } = stubFetch(() => json({ query_status: 'ok', urls: [{ id: 9, url: 'http://bad/x.exe', threat: 'malware_download', url_status: 'online', host: 'bad', payload: { sha256: 'ab', file_type: 'exe' } }] }));
    const body = await (await (await load())(get('http://x/api/osint/urlhaus?host=bad.example'))).json();
    expect(body).toMatchObject({ type: 'host', malicious: true, total_urls: 1, urls: [{ id: 9, threat: 'malware_download', status: 'online', payload: { sha256: 'ab', file_type: 'exe', md5: '' } }] });
    expect(new Headers(calls[0].init?.headers).get('auth-key')).toBe('test-key');
    expect(String(calls[0].init?.body)).toBe('host=bad.example');
  });

  it('reports a clean host, URL and hash', async () => {
    stubFetch(() => json({ query_status: 'no_results' }));
    const GET = await load();
    expect(await (await GET(get('http://x/api/osint/urlhaus?host=ok.example'))).json()).toMatchObject({ malicious: false, total_urls: 0 });
    expect(await (await GET(get('http://x/api/osint/urlhaus?url=https://ok.example/'))).json()).toMatchObject({ type: 'url', found: false });
    expect(await (await GET(get('http://x/api/osint/urlhaus?hash=' + 'a'.repeat(64)))).json()).toMatchObject({ type: 'hash', found: false });
  });

  it('maps URL and hash hits, choosing md5 vs sha256 by length', async () => {
    const { calls } = stubFetch((url) => url.endsWith('/url/')
      ? json({ query_status: 'ok', id: 5, threat: 'phishing', url_status: 'offline', tags: ['x'] })
      : json({ query_status: 'ok', md5_hash: 'm', sha256_hash: 's', file_type: 'dll', urls: [{ url: 'http://u', threat: 't' }] }));
    const GET = await load();
    expect(await (await GET(get('http://x/api/osint/urlhaus?url=https://bad.example/login'))).json()).toMatchObject({ found: true, threat: 'phishing', status: 'offline', tags: ['x'] });
    expect(await (await GET(get('http://x/api/osint/urlhaus?hash=' + 'b'.repeat(32)))).json()).toMatchObject({ found: true, md5: 'm', file_type: 'dll', urls: [{ url: 'http://u' }] });
    expect(String(calls[1].init?.body)).toBe(`md5_hash=${'b'.repeat(32)}`);
  });

  it('adds stored matches to a clean answer, and answers from them without a key or when abuse.ch is down', async () => {
    const hit = { feed: 'ThreatFox', indicator: '192.0.2.1:443', malware: 'X' };
    stored.indicators = [hit];
    stubFetch(() => json({ query_status: 'no_results' }));
    const url = 'http://x/api/osint/urlhaus?host=192.0.2.1';
    expect(await (await (await load())(get(url))).json()).toMatchObject({ source: 'URLhaus (abuse.ch)', malicious: true, total_urls: 0, known_indicators: [hit] });
    stubFetch(() => fail(500));
    const down = await (await load())(get(url));
    expect(down.status).toBe(200);
    expect(await down.json()).toMatchObject({ source: 'Stored abuse.ch feeds', query: '192.0.2.1', type: 'host', malicious: true });
    const noKey = await (await (await load(''))(get('http://x/api/osint/urlhaus?hash=' + 'a'.repeat(64)))).json();
    expect(noKey).toMatchObject({ type: 'hash', malicious: true });
    expect(noKey).not.toHaveProperty('error');
    stored.indicators = [];
  });

  it('returns a generic 502 on upstream failure', async () => {
    stubFetch(() => fail(500));
    const res = await (await load())(get('http://x/api/osint/urlhaus?host=bad.example'));
    expect(res.status).toBe(502);
    expect(await res.json()).not.toHaveProperty('details');
  });
});

describe('entity/expand', () => {
  const load = async () => (await import('../entity/expand/route')).GET;

  it.each(['type=constructor&id=xx', 'type=ip&id=x', 'type=aircraft&id=' + 'a'.repeat(201)])('400 for %s', async (qs) => {
    const { calls } = stubFetch(() => json({}));
    expect((await (await load())(get(`http://x/api/entity/expand?${qs}`))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('expands a known APT group locally and returns nothing for unknown ones', async () => {
    const { calls } = stubFetch(() => json({}));
    const body = await (await (await load())(get('http://x/api/entity/expand?type=apt&id=G0016'))).json();
    expect(body.nodes.map((n: { id: string }) => n.id)).toEqual(['technique:T1190', 'technique:T1566', 'technique:T1059']);
    expect(body.links[0]).toEqual({ source: 'apt:G0016', target: 'technique:T1190', label: 'uses' });
    expect(await (await (await load())(get('http://x/api/entity/expand?type=apt&id=constructor'))).json()).toEqual({ nodes: [], links: [] });
    expect(calls).toHaveLength(0);
  });

  it('builds an IP graph from geolocation (country, operator, hosting/proxy flags)', async () => {
    stubFetch(() => json({ status: 'success', country: 'Germany', countryCode: 'DE', org: 'Hetzner', as: 'AS24940', hosting: true, proxy: true }));
    const body = await (await (await load())(get('http://x/api/entity/expand?type=ip&id=203.0.113.5'))).json();
    expect(body.nodes.map((n: { id: string }) => n.id)).toEqual([
      'country:DE', 'company:Hetzner', 'event:203.0.113.5:Hosting / Datacenter', 'event:203.0.113.5:Proxy / VPN',
    ]);
    expect(body.links.every((l: { source: string }) => l.source === 'ip:203.0.113.5')).toBe(true);
  });

  it('only sends real IP literals to the geolocation path', async () => {
    const { calls } = stubFetch(() => json({}));
    expect((await (await load())(get('http://x/api/entity/expand?type=ip&id=' + encodeURIComponent('1.2.3.4/../batch')))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('forwards other types to the intel sidecar with the trusted client IP, degrading quietly', async () => {
    const { calls } = stubFetch(() => json({ nodes: [{ id: 'aircraft:ABC' }], links: [] }));
    const body = await (await (await load())(get('http://x/api/entity/expand?type=aircraft&id=ABC123&icao24=abc123&evil=1', '198.18.9.9'))).json();
    expect(body.nodes).toHaveLength(1);
    const u = new URL(calls[0].url);
    expect(u.pathname).toBe('/resolve');
    expect(Object.fromEntries(u.searchParams)).toEqual({ type: 'aircraft', id: 'ABC123', icao24: 'abc123' });
    expect(new Headers(calls[0].init?.headers).get('x-forwarded-for')).toBe('198.18.9.9');

    stubFetch(() => fail(404));
    expect(await (await (await load())(get('http://x/api/entity/expand?type=vessel&id=IMO1234567'))).json()).toEqual({ nodes: [], links: [], unavailable: true });
  });
});
