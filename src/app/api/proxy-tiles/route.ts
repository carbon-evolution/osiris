import { NextRequest, NextResponse } from 'next/server';
import { logRouteError } from '@/lib/errors';

export async function GET(request: NextRequest) {
  const url = request.nextUrl.searchParams.get('url');

  if (!url) {
    return NextResponse.json({ error: 'Missing url parameter' }, { status: 400 });
  }

  try {
    // Only allow cartocdn.com domains to prevent open proxy abuse
    const targetUrl = new URL(url);
    const host = targetUrl.hostname.toLowerCase();
    if (host !== 'cartocdn.com' && !host.endsWith('.cartocdn.com')) {
      return NextResponse.json({ error: 'Forbidden domain' }, { status: 403 });
    }

    const response = await fetch(targetUrl.toString(), {
      // Tiles never redirect; refusing redirects keeps the request on the
      // allowlisted cartocdn.com host checked above.
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: {
        'Accept': '*/*',
        // CARTO's CDN answers 403 to any User-Agent containing "proxy",
        // which blanks the globe. Keep that word out of this string.
        'User-Agent': 'Osiris-Basemap/1.0',
      },
      // Using Next.js fetch cache options to heavily cache tiles locally
      next: {
        revalidate: 31536000, // Cache for 1 year
      }
    });

    if (!response.ok) {
      return NextResponse.json({ error: 'Failed to fetch tile' }, { status: response.status });
    }

    const data = await response.arrayBuffer();
    
    // Forward the content-type from the upstream response
    const contentType = response.headers.get('content-type') || 'application/octet-stream';

    return new NextResponse(data, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Access-Control-Allow-Origin': '*',
      },
    });

  } catch (error) {
    logRouteError('Tile proxy', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
