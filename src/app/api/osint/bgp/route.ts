import { withQueryCache } from '@/lib/feeds/serve';
import { NextResponse } from 'next/server';
import { isRateLimited, getClientIp } from '@/lib/ssrf-guard';
import { logRouteError } from '@/lib/errors';

// BGP/ASN lookup via RIPEstat (free, no key). Replaces bgpview.io, which is dead.
const RIPE = 'https://stat.ripe.net/data';

// Only the RIPEstat `data` fields this route reads, across the endpoints it calls.
interface RipeData {
  holder?: string;
  prefixes?: { prefix?: string }[];
  neighbours?: unknown[];
  asns?: string[];
  prefix?: string;
}

interface BgpAsnRef {
  asn: number;
  name: string;
  country_code: string;
  description: string;
}

interface BgpResult {
  query: string;
  timestamp: string;
  type?: 'asn' | 'ip';
  asn?: BgpAsnRef;
  prefixes?: {
    ipv4: { prefix: string }[];
    ipv6: { prefix: string }[];
    total_v4: number;
    total_v6: number;
  };
  peers?: { upstream: unknown[]; total: number };
  ip?: { prefixes: { prefix: string; asn: BgpAsnRef }[] };
}

async function ripe(path: string): Promise<RipeData> {
  const res = await fetch(`${RIPE}/${path}`, {
    signal: AbortSignal.timeout(8000),
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`RIPEstat HTTP ${res.status}`);
  return (await res.json()).data;
}

async function asnHolder(asn: string | number): Promise<string> {
  try {
    const d = await ripe(`as-overview/data.json?resource=AS${asn}`);
    return d.holder || '';
  } catch {
    return '';
  }
}

async function _GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const query = searchParams.get('query');
  if (!query) return NextResponse.json({ error: 'Missing query parameter (IP, ASN number, or prefix)' }, { status: 400 });

  const clientIp = getClientIp(req);
  if (isRateLimited(clientIp, 20, 60_000)) {
    return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
  }

  try {
    const results: BgpResult = { query, timestamp: new Date().toISOString() };
    const isIP = /^(\d{1,3}\.){3}\d{1,3}$/.test(query) || query.includes(':');
    const isASN = /^(AS)?\d+$/i.test(query);
    const asnNum = isASN ? query.replace(/^AS/i, '') : null;

    if (asnNum) {
      // ASN → overview + announced prefixes + neighbours
      const [ov, pfx, nb] = await Promise.allSettled([
        ripe(`as-overview/data.json?resource=AS${asnNum}`),
        ripe(`announced-prefixes/data.json?resource=AS${asnNum}`),
        ripe(`asn-neighbours/data.json?resource=AS${asnNum}`),
      ]);
      const holder = ov.status === 'fulfilled' ? ov.value.holder || '' : '';
      results.asn = { asn: Number(asnNum), name: holder, description: holder, country_code: '' };
      if (pfx.status === 'fulfilled') {
        const prefixes: string[] = (pfx.value.prefixes || []).map((p) => p.prefix).filter((p): p is string => Boolean(p));
        const v4 = prefixes.filter((p) => p.includes('.'));
        const v6 = prefixes.filter((p) => p.includes(':'));
        results.prefixes = {
          ipv4: v4.slice(0, 20).map((prefix) => ({ prefix })),
          ipv6: v6.slice(0, 10).map((prefix) => ({ prefix })),
          total_v4: v4.length,
          total_v6: v6.length,
        };
      }
      if (nb.status === 'fulfilled') {
        const neigh = nb.value.neighbours || [];
        results.peers = { upstream: neigh.slice(0, 10), total: neigh.length };
      }
      results.type = 'asn';
    } else if (isIP) {
      // IP / prefix → originating ASN(s)
      const info = await ripe(`network-info/data.json?resource=${encodeURIComponent(query)}`);
      const asns: string[] = info.asns || [];
      const prefix = info.prefix || '';
      const prefixes = [];
      for (const a of asns) {
        const name = await asnHolder(a);
        prefixes.push({ prefix, asn: { asn: Number(a), name, country_code: '', description: name } });
      }
      results.ip = { prefixes };
      results.type = 'ip';
    } else {
      return NextResponse.json({ error: 'Unrecognized query format. Use IP address or AS number.' }, { status: 400 });
    }

    return NextResponse.json(results);
  } catch (e) {
    logRouteError('BGP lookup', e);
    return NextResponse.json({ error: 'BGP lookup failed' }, { status: 500 });
  }
}

export const GET = withQueryCache('osint/bgp', 21600000, ['query'], _GET);
