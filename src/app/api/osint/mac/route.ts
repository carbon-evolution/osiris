import { withQueryCache } from '@/lib/feeds/serve';
import { NextResponse } from 'next/server';
import { logRouteError } from '@/lib/errors';
import { isRateLimited, getClientIp } from '@/lib/ssrf-guard';

async function _GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const mac = searchParams.get('mac');

  if (!mac) {
    return NextResponse.json({ error: 'Missing MAC parameter' }, { status: 400 });
  }

  // Clean the MAC address format to allow varied inputs
  const cleanMac = mac.trim().toUpperCase().replace(/[^A-F0-9:-]/g, '');
  // An OUI lookup needs at least the 6-hex-digit vendor prefix; cap the length
  // at a full EUI-64 with separators.
  const hexDigits = cleanMac.replace(/[:-]/g, '');
  if (hexDigits.length < 6 || cleanMac.length > 23) {
    return NextResponse.json({ error: 'Invalid MAC address' }, { status: 400 });
  }
  if (isRateLimited(getClientIp(req), 20, 60_000)) {
    return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
  }

  try {
    // macvendors.co is dead (308-redirects to nothing). api.macvendors.com is the
    // live endpoint and returns the vendor as PLAIN TEXT (or 404 if unknown).
    const res = await fetch(`https://api.macvendors.com/${encodeURIComponent(cleanMac)}`, {
      signal: AbortSignal.timeout(8000),
    });

    if (res.status === 404) {
      return NextResponse.json({ mac: cleanMac, vendor: 'Not Found' });
    }
    if (!res.ok) {
      throw new Error(`MacVendors API HTTP ${res.status}`);
    }

    const vendor = (await res.text()).trim();
    return NextResponse.json({
      mac: cleanMac,
      vendor: vendor || 'Not Found',
      prefix: cleanMac.replace(/[:-]/g, '').slice(0, 6),
    });
  } catch (error) {
    logRouteError('MAC lookup', error);
    return NextResponse.json({ error: 'MAC lookup failed' }, { status: 502 });
  }
}

export const GET = withQueryCache('osint/mac', 86400000, ['mac'], _GET);
