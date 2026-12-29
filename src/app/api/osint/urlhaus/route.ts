import { withQueryCache } from '@/lib/feeds/serve';
import { NextResponse } from 'next/server';
import { isRateLimited, getClientIp } from '@/lib/ssrf-guard';
import { logRouteError } from '@/lib/errors';
import { listedHost, urlhausHosts } from '@/lib/feeds/keylessMalware';
import { storedIndicators } from '@/lib/storedIntel';

export const dynamic = 'force-dynamic';

/**
 * URLhaus (abuse.ch) — Individual Malware URL / Host / Payload Lookup
 * Free API, but it needs a key (URLHAUS_KEY). Without one, host and URL lookups use the
 * public urlhaus-filter list of malware hosts, and hash lookups answer needs_key.
 * 
 * Endpoints:
 *   /v1/host/<host>        — all URLs known for a host (IP or domain)
 *   /v1/url/<url>           — single URL status
 *   /v1/payload/<hash>      — payload/hash details (MD5/SHA1/SHA256)
 * 
 * Docs: https://urlhaus-api.abuse.ch/
 */
const URLHAUS_API = 'https://urlhaus-api.abuse.ch/v1';

/** Fields read from a URLhaus URL entry (host and payload lookups). */
interface UrlhausUrl {
  id?: string | number;
  url?: string;
  threat?: string;
  url_status?: string;
  host?: string;
  date_added?: string;
  last_online?: string | null;
  filename?: string | null;
  payload?: {
    md5?: string;
    sha1?: string;
    sha256?: string;
    file_type?: string;
    signature?: string | null;
  } | null;
}
// abuse.ch made authentication mandatory in 2024 — without an Auth-Key every
// request returns 401. Get a free key at https://auth.abuse.ch and set URLHAUS_KEY.
const URLHAUS_KEY = (typeof process !== 'undefined' && process.env && process.env.URLHAUS_KEY) || '';
const uhHeaders: Record<string, string> = {
  Accept: 'application/json',
  ...(URLHAUS_KEY ? { 'Auth-Key': URLHAUS_KEY } : {}),
};

/**
 * Lookup without a key. The list holds whole malware sites only, not single links on
 * shared sites such as GitHub, so a miss leaves `malicious` out: it does not mean clean.
 */
async function lookupWithoutKey(type: 'host' | 'url', query: string) {
  let host = query;
  if (type === 'url') {
    try { host = new URL(query).hostname; } catch { return NextResponse.json({ error: 'Not a valid URL' }, { status: 400 }); }
  }
  const listed = listedHost(await urlhausHosts(), host);
  return NextResponse.json({
    source: 'urlhaus-filter (URLhaus data, no key)',
    query,
    type,
    found: Boolean(listed),
    ...(listed ? { malicious: true, threat: 'malware_download', status: 'online', host: listed } : {}),
    note: listed
      ? `${listed} is on the URLhaus list of online malware sites. Add a free abuse.ch key for the links and files found there.`
      : 'Not on the list of online malware sites. This does not prove it is safe: single links on shared sites are not covered without a free abuse.ch key.',
    timestamp: new Date().toISOString(),
  });
}

async function lookup(req: Request): Promise<Response> {
  const { searchParams } = new URL(req.url);
  const host = searchParams.get('host');
  const url = searchParams.get('url');
  const hash = searchParams.get('hash');

  const clientIp = getClientIp(req);
  if (isRateLimited(clientIp, 20, 60_000)) {
    return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
  }

  try {
    // No params: show status
    if (!host && !url && !hash) {
      return NextResponse.json({
        source: 'URLhaus (abuse.ch)',
        status: 'available',
        usage: '/api/osint/urlhaus?host=example.com | ?url=https://... | ?hash=md5_or_sha256',
        timestamp: new Date().toISOString(),
      });
    }

    // abuse.ch requires a key for lookups — fail clearly instead of a vague 502.
    if (!URLHAUS_KEY) {
      if (host) return await lookupWithoutKey('host', host);
      if (url) return await lookupWithoutKey('url', url);
      return NextResponse.json({
        source: 'URLhaus (abuse.ch)',
        error: 'URLhaus API key required for hash lookups — abuse.ch now mandates authentication. Get a free key at https://auth.abuse.ch and set URLHAUS_KEY in .env.local.',
        needs_key: true,
        timestamp: new Date().toISOString(),
      }, { status: 503 });
    }

    // ── Host lookup (IP or domain) ──
    if (host) {
      const res = await fetch(`${URLHAUS_API}/host/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...uhHeaders },
        body: new URLSearchParams({ host }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        if (res.status === 429) throw new Error('URLhaus rate limited');
        throw new Error(`URLhaus returned ${res.status}`);
      }
      const data = await res.json();
      const queryStatus = data.query_status;
      if (queryStatus === 'no_results') {
        return NextResponse.json({
          source: 'URLhaus (abuse.ch)',
          query: host,
          type: 'host',
          malicious: false,
          total_urls: 0,
          urls: [],
          timestamp: new Date().toISOString(),
        });
      }

      const urls = (data.urls || []).slice(0, 50).map((u: UrlhausUrl) => ({
        id: u.id || '',
        url: u.url || '',
        threat: u.threat || '',
        status: u.url_status || '',
        host: u.host || '',
        date_added: u.date_added || '',
        last_online: u.last_online || '',
        filename: u.filename || '',
        payload: u.payload ? {
          md5: u.payload.md5 || '',
          sha1: u.payload.sha1 || '',
          sha256: u.payload.sha256 || '',
          file_type: u.payload.file_type || '',
          signature: u.payload.signature || '',
        } : null,
      }));

      return NextResponse.json({
        source: 'URLhaus (abuse.ch)',
        query: host,
        type: 'host',
        malicious: urls.length > 0,
        total_urls: urls.length,
        urlhaus_reference: `https://urlhaus.abuse.ch/host/${encodeURIComponent(host)}/`,
        urls,
        timestamp: new Date().toISOString(),
      });
    }

    // ── Single URL lookup ──
    if (url) {
      const res = await fetch(`${URLHAUS_API}/url/`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          ...uhHeaders,
        },
        body: new URLSearchParams({ url }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        if (res.status === 429) throw new Error('URLhaus rate limited');
        throw new Error(`URLhaus returned ${res.status}`);
      }
      const data = await res.json();
      const queryStatus = data.query_status;

      if (queryStatus === 'no_results') {
        return NextResponse.json({
          source: 'URLhaus (abuse.ch)',
          query: url,
          type: 'url',
          malicious: false,
          found: false,
          timestamp: new Date().toISOString(),
        });
      }

      return NextResponse.json({
        source: 'URLhaus (abuse.ch)',
        query: url,
        type: 'url',
        malicious: true,
        found: true,
        urlhaus_id: data.id || '',
        urlhaus_reference: data.urlhaus_reference || '',
        threat: data.threat || '',
        status: data.url_status || '',
        host: data.host || '',
        date_added: data.date_added || '',
        last_online: data.last_online || '',
        filename: data.filename || '',
        payload: data.payload ? {
          md5: data.payload.md5 || '',
          sha1: data.payload.sha1 || '',
          sha256: data.payload.sha256 || '',
          file_type: data.payload.file_type || '',
          signature: data.payload.signature || '',
        } : null,
        tags: data.tags || [],
        timestamp: new Date().toISOString(),
      });
    }

    // ── Payload (hash) lookup ──
    if (hash) {
      const hashField = hash.length === 32 ? 'md5_hash' : 'sha256_hash';
      const res = await fetch(`${URLHAUS_API}/payload/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...uhHeaders },
        body: new URLSearchParams({ [hashField]: hash }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        if (res.status === 429) throw new Error('URLhaus rate limited');
        throw new Error(`URLhaus returned ${res.status}`);
      }
      const data = await res.json();
      const queryStatus = data.query_status;

      if (queryStatus === 'no_results') {
        return NextResponse.json({
          source: 'URLhaus (abuse.ch)',
          query: hash,
          type: 'hash',
          malicious: false,
          found: false,
          timestamp: new Date().toISOString(),
        });
      }

      return NextResponse.json({
        source: 'URLhaus (abuse.ch)',
        query: hash,
        type: 'hash',
        malicious: true,
        found: true,
        md5: data.md5_hash || '',
        sha1: data.sha1_hash || '',
        sha256: data.sha256_hash || '',
        file_type: data.file_type || '',
        signature: data.signature || '',
        first_seen: data.firstseen || '',
        last_seen: data.lastseen || '',
        tags: data.tags || [],
        urls: (data.urls || []).slice(0, 20).map((u: UrlhausUrl) => ({
          url: u.url || '',
          threat: u.threat || '',
          status: u.url_status || '',
          date_added: u.date_added || '',
          last_online: u.last_online || '',
        })),
        timestamp: new Date().toISOString(),
      });
    }

    return NextResponse.json(
      { error: 'Provide one of: ?host=domain.com, ?url=https://..., ?hash=md5_or_sha256' },
      { status: 400 }
    );
  } catch (e) {
    logRouteError('URLhaus lookup', e);
    return NextResponse.json({
      source: 'URLhaus (abuse.ch)',
      error: 'URLhaus lookup failed',
      timestamp: new Date().toISOString(),
    }, { status: 502 });
  }
}

/**
 * The lookup, plus what the workers stored about the same host, URL or hash from
 * ThreatFox, URLhaus and MalwareBazaar. A stored match counts as malicious, and
 * answers alone when abuse.ch can't be reached or has no key.
 */
async function _GET(req: Request): Promise<Response> {
  const { searchParams } = new URL(req.url);
  const type = (['host', 'url', 'hash'] as const).find((t) => searchParams.get(t));
  const res = await lookup(req);
  if (!type || res.status === 400 || res.status === 429) return res;

  const query = searchParams.get(type)!;
  const known_indicators = await storedIndicators(query);
  if (known_indicators.length === 0) return res;
  const live = res.ok ? await res.json() : { source: 'Stored abuse.ch feeds', query, type, timestamp: new Date().toISOString() };
  return NextResponse.json({ ...live, malicious: true, known_indicators });
}

export const GET = withQueryCache('osint/urlhaus', 21600000, ['host', 'url', 'hash'], _GET);
