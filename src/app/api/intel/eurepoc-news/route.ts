import { NextResponse } from 'next/server';
import { withCache } from '@/lib/feeds/serve';
import { eurepocPosts } from '@/lib/eurepoc';

export const dynamic = 'force-dynamic';

const URL_NEWS = 'https://eurepoc.eu/wp-json/wp/v2/new?per_page=30&_fields=date,title,link';

/** EuRepoC's newest publications: titles and links to eurepoc.eu, checked twice a day. */
async function _GET() {
  try {
    const res = await fetch(URL_NEWS, { signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const items = eurepocPosts(await res.json());
    if (!items.length) throw new Error('no posts');
    return NextResponse.json({ items: items.slice(0, 10), source: 'eurepoc.eu' });
  } catch (e) {
    console.error('[OSIRIS] eurepoc-news error:', e instanceof Error ? e.message : e);
    return NextResponse.json({ items: [], error: 'EuRepoC is not reachable' }, { status: 503 });
  }
}

export const GET = withCache('eurepoc-news', 12 * 60 * 60_000, _GET);
