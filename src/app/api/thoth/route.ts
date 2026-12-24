import { NextResponse } from 'next/server';
import { withQueryCache } from '@/lib/feeds/serve';
import { thothBase, thothItems, thothQuery } from '@/lib/thoth';

export const dynamic = 'force-dynamic';

/**
 * OSIRIS ← THOTH: cyber news by topic.
 * ?topic=ot (default) | all | ransomware | …   ?alerts=1: critical and high only   ?lang=en: English only
 */
async function _GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const q = thothQuery(searchParams.get('topic') ?? 'ot', searchParams.get('alerts') === '1', searchParams.get('lang') === 'en');
  if (!q) return NextResponse.json({ error: 'Unknown topic' }, { status: 400 });
  try {
    const res = await fetch(`${thothBase()}/api/articles?${q}`, { signal: AbortSignal.timeout(10_000), cache: 'no-store' });
    if (!res.ok) throw new Error(`THOTH returned ${res.status}`);
    const body = (await res.json()) as { items?: unknown; total?: number };
    if (!Array.isArray(body.items)) throw new Error('THOTH answer has no items');
    const items = thothItems(body.items);
    return NextResponse.json({ items, total: Number(body.total) || items.length, days: Number(q.get('days')) });
  } catch (e) {
    console.warn('[OSIRIS] THOTH fetch error:', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'THOTH is not reachable' }, { status: 503 });
  }
}

export const GET = withQueryCache('thoth', 600000, ['topic', 'alerts', 'lang'], _GET);
