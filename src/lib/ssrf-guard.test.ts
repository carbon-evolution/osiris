import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// DNS is mocked: each test decides what a hostname "resolves" to.
const lookup = vi.fn();
vi.mock('node:dns/promises', () => ({ lookup: (...args: unknown[]) => lookup(...args) }));

const { validateHost, safeFetch, parseIPv4, isRateLimited, canonicalIPv6 } = await import('./ssrf-guard');

const answers = (...ips: string[]) =>
  ips.map(address => ({ address, family: address.includes(':') ? 6 : 4 }));

beforeEach(() => {
  lookup.mockReset();
  lookup.mockResolvedValue(answers('93.184.215.14'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('parseIPv4', () => {
  it.each([
    ['8.8.8.8', '8.8.8.8'],
    ['255.255.255.255', '255.255.255.255'],
    ['0.0.0.0', '0.0.0.0'],
  ])('accepts canonical %s', (input, out) => expect(parseIPv4(input)).toBe(out));

  it.each(['2130706433', '0x7f000001', '127.1', '10.1.1', '256.0.0.1', '1.2.3.4.5', 'a.b.c.d', ''])(
    'rejects non-canonical or invalid %j',
    (input) => expect(parseIPv4(input)).toBeNull(),
  );
});

describe('validateHost: IPv4 literals', () => {
  it.each([
    '0.0.0.0', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.254', '127.0.0.1', '127.255.255.255',
    '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.8', '192.0.2.1', '192.168.1.1', '198.18.0.1',
    '198.19.255.255', '198.51.100.7', '203.0.113.9', '224.0.0.1', '239.255.255.250', '240.0.0.1',
    '255.255.255.255',
  ])('blocks reserved %s', async (ip) => {
    const r = await validateHost(ip);
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('IPv4 in reserved range');
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each(['1.1.1.1', '8.8.8.8', '100.63.255.255', '100.128.0.0', '172.15.255.255', '172.32.0.0', '198.17.255.255', '223.255.255.255'])(
    'allows public %s (block edges are exact)',
    async (ip) => {
      expect(await validateHost(ip)).toEqual({ ok: true, resolved: [ip] });
      expect(lookup).not.toHaveBeenCalled();
    },
  );
});

describe('validateHost: IPv6 literals', () => {
  it.each([
    '::', '::1', '[::1]', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1',
    '64:ff9b:1::1', '100::1', '2001:db8::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'FE80::1', 'febf::1',
    'fec0::1', 'ff02::1',
  ])('blocks reserved %s', async (ip) => {
    const r = await validateHost(ip);
    expect(r.ok).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  });

  // Issue #99: the range check matches prefixes, so these used to pass.
  it.each([
    ['0:0:0:0:0:0:0:1', 'loopback, uncompressed'],
    ['0000::1', 'loopback, zero-padded'],
    ['0::', 'unspecified'],
    ['0:0:0:0:0:ffff:7f00:1', 'IPv4-mapped 127.0.0.1, uncompressed'],
    ['0:0:0:0:0:ffff:127.0.0.1', 'IPv4-mapped, dotted suffix'],
    ['0:0:0:0:0:FFFF:a9fe:a9fe', 'IPv4-mapped metadata address'],
    ['2001:0db8::1', 'documentation, zero-padded'],
    ['0064:ff9b::0a00:0001', 'NAT64, zero-padded'],
  ])('blocks non-canonical %s (%s)', async (ip) => {
    expect(await validateHost(ip)).toEqual({ ok: false, reason: 'IPv6 in reserved range' });
  });

  it.each([
    ['2606:4700:4700::1111', '2606:4700:4700::1111'],
    ['[2001:4860:4860::8888]', '2001:4860:4860::8888'],
    ['2606:4700:4700:0:0:0:0:1111', '2606:4700:4700::1111'],
  ])('allows public %s and returns the canonical form', async (ip, canonical) => {
    expect(await validateHost(ip)).toEqual({ ok: true, resolved: [canonical] });
  });

  it.each([
    ['0:0:0:0:0:0:0:1', '::1'],
    ['[FE80::0001]', 'fe80::1'],
    ['::ffff:127.0.0.1', '::ffff:7f00:1'],
    ['example.com', null],
    ['1.2.3.4', null],
    ['1::2::3', null],
    ['fe80::1%eth0', null],
  ])('canonicalIPv6(%j) = %j', (input, out) => expect(canonicalIPv6(input)).toBe(out));
});

describe('validateHost: hostnames', () => {
  it.each(['localhost', 'LOCALHOST', 'foo.localhost', 'host.docker.internal', 'printer.local', 'db.internal', 'metadata.google.internal'])(
    'blocks reserved name %s before DNS',
    async (name) => {
      const r = await validateHost(name);
      expect(r).toEqual({ ok: false, reason: 'hostname matches reserved name pattern' });
      expect(lookup).not.toHaveBeenCalled();
    },
  );

  it.each(['', '   ', 'exa mple.com', 'example.com/path', 'user@example.com', '-bad.example', 'bad-.example', 'a..b'])(
    'rejects malformed %j without DNS',
    async (name) => {
      expect((await validateHost(name)).ok).toBe(false);
      expect(lookup).not.toHaveBeenCalled();
    },
  );

  it('resolves A and AAAA and returns every answer', async () => {
    lookup.mockResolvedValue(answers('93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c'));
    const r = await validateHost(' example.com ');
    expect(lookup).toHaveBeenCalledWith('example.com', { all: true });
    expect(r).toEqual({ ok: true, resolved: ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c'] });
  });

  it('blocks a name if ANY answer is reserved (IPv4), without echoing the address', async () => {
    lookup.mockResolvedValue(answers('93.184.215.14', '10.0.0.5'));
    const r = await validateHost('mixed.example');
    expect(r).toEqual({ ok: false, reason: 'hostname resolves to a reserved IPv4 address' });
    expect(r.reason).not.toContain('10.0.0.5');
  });

  it('blocks a name with a reserved AAAA answer', async () => {
    lookup.mockResolvedValue(answers('::1'));
    expect(await validateHost('v6.example')).toEqual({ ok: false, reason: 'hostname resolves to a reserved IPv6 address' });
  });

  it('blocks a name with no answers', async () => {
    lookup.mockResolvedValue([]);
    expect((await validateHost('empty.example')).reason).toBe('hostname has no A/AAAA records');
  });

  it('does not leak the resolver error text', async () => {
    lookup.mockRejectedValue(new Error('queryA ESERVFAIL corp-dc01.intra.example'));
    const r = await validateHost('nx.example');
    expect(r).toEqual({ ok: false, reason: 'DNS lookup failed' });
  });
});

describe('safeFetch', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const redirect = (location: string | null, status = 302) =>
    new Response(null, { status, headers: location ? { location } : {} });

  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
  });

  it('fetches a public URL with manual redirects and strips maxRedirects', async () => {
    const res = await safeFetch('https://example.com/a', { headers: { x: '1' }, maxRedirects: 1 });
    expect(await res.text()).toBe('ok');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.com/a');
    expect(init.redirect).toBe('manual');
    expect(init.headers).toEqual({ x: '1' });
    expect(init).not.toHaveProperty('maxRedirects');
  });

  it.each(['file:///etc/passwd', 'ftp://example.com/', 'gopher://example.com/', 'data:text/plain,hi'])(
    'refuses protocol %s',
    async (url) => {
      await expect(safeFetch(url)).rejects.toThrow(/blocked protocol/);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('refuses an unparsable URL', async () => {
    await expect(safeFetch('not a url')).rejects.toThrow('safeFetch: invalid URL');
  });

  it.each(['http://127.0.0.1/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]:8080/', 'http://localhost:3000/'])(
    'refuses private target %s before any request',
    async (url) => {
      await expect(safeFetch(url)).rejects.toThrow(/blocked target/);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('re-validates each redirect hop and refuses a redirect to a private host', async () => {
    fetchMock.mockResolvedValueOnce(redirect('http://169.254.169.254/latest/meta-data/'));
    await expect(safeFetch('https://example.com/r')).rejects.toThrow(/blocked target/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refuses a redirect to a hostname that resolves privately', async () => {
    lookup.mockImplementation(async (name: string) =>
      name === 'rebind.example' ? answers('192.168.0.10') : answers('93.184.215.14'),
    );
    fetchMock.mockResolvedValueOnce(redirect('https://rebind.example/'));
    await expect(safeFetch('https://example.com/r')).rejects.toThrow(/reserved IPv4/);
  });

  it('follows relative public redirects', async () => {
    fetchMock.mockResolvedValueOnce(redirect('/next', 301)).mockResolvedValueOnce(new Response('done'));
    const res = await safeFetch('https://example.com/start');
    expect(await res.text()).toBe('done');
    expect(fetchMock.mock.calls[1][0]).toBe('https://example.com/next');
  });

  it('returns a 3xx without Location as-is', async () => {
    fetchMock.mockResolvedValueOnce(redirect(null, 304));
    expect((await safeFetch('https://example.com/')).status).toBe(304);
  });

  it('applies allowHost to the first URL and every redirect hop, and strips it from fetch init', async () => {
    const allowHost = vi.fn((h: string) => h.endsWith('.allowed.example'));
    await expect(safeFetch('https://other.example/', { allowHost })).rejects.toThrow('host not allowed');
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(redirect('https://b.allowed.example/x')).mockResolvedValueOnce(new Response('ok'));
    expect(await (await safeFetch('https://a.allowed.example/', { allowHost })).text()).toBe('ok');
    expect(fetchMock.mock.calls[0][1]).not.toHaveProperty('allowHost');

    fetchMock.mockResolvedValueOnce(redirect('https://elsewhere.example/'));
    await expect(safeFetch('https://a.allowed.example/', { allowHost })).rejects.toThrow('host not allowed');
  });

  it('stops after maxRedirects hops', async () => {
    fetchMock.mockImplementation(async () => redirect('https://example.com/loop'));
    await expect(safeFetch('https://example.com/loop', { maxRedirects: 2 })).rejects.toThrow('too many redirects');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('isRateLimited (in-memory, per instance)', () => {
  it('allows `limit` hits per window, then blocks, then resets', () => {
    vi.useFakeTimers();
    const ip = `test-${Math.random()}`;
    for (let i = 0; i < 3; i++) expect(isRateLimited(ip, 3, 1_000)).toBe(false);
    expect(isRateLimited(ip, 3, 1_000)).toBe(true);
    vi.advanceTimersByTime(1_001);
    expect(isRateLimited(ip, 3, 1_000)).toBe(false);
  });

  it('counts each IP separately', () => {
    const a = `a-${Math.random()}`;
    const b = `b-${Math.random()}`;
    expect(isRateLimited(a, 1, 60_000)).toBe(false);
    expect(isRateLimited(a, 1, 60_000)).toBe(true);
    expect(isRateLimited(b, 1, 60_000)).toBe(false);
  });
});
