import { NextResponse } from 'next/server';
import { loadEurepoc, searchIncidents } from '@/lib/eurepoc';
import { centroidFor } from '@/lib/countryCentroids';

export const dynamic = 'force-dynamic';

const count = (value: string | null, fallback: number) => {
  const n = parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 10_000) : fallback;
};

/**
 * OSIRIS ← EuRepoC cyber incidents (local CSV), newest first.
 *   default       GeoJSON points at the victim country's centroid: ?since=YYYY (2018) ?limit=N (5000)
 *   ?view=list    plain list, including incidents in several countries: ?q=words ?limit=N (100)
 */
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const list = searchParams.get('view') === 'list';
  const limit = count(searchParams.get('limit'), list ? 100 : 5000);

  try {
    const data = await loadEurepoc();
    if (!data) {
      return NextResponse.json({ features: [], items: [], error: 'EuRepoC dataset not found: check OPENCODE_ROOT' }, { status: 503 });
    }
    const { incidents, source } = data;

    if (list) {
      const found = searchIncidents(incidents, (searchParams.get('q') ?? '').slice(0, 100));
      return NextResponse.json({ items: found.slice(0, limit), total: found.length, all: incidents.length, source });
    }

    const since = count(searchParams.get('since'), 2018);
    const features: Array<Record<string, unknown>> = [];
    for (const i of incidents) {
      if (features.length >= limit) break;
      const year = Number(i.start.slice(0, 4));
      if (year && year < since) continue;
      const c = centroidFor(i.alpha2);
      if (!c) continue; // unmapped / multi-country incidents skipped on the map

      // Stable per-incident jitter so co-located incidents don't fully overlap.
      const h = [...i.id].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
      const jLng = ((h % 1000) / 1000 - 0.5) * 3;
      const jLat = (((h >> 10) % 1000) / 1000 - 0.5) * 3;
      const color =
        /disrupt|destruct|sabotage|wiper/i.test(i.type) ? '#D32F2F' :
        /espionage|exfiltration|hijack/i.test(i.type) ? '#FF6D00' : '#FBC02D';

      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [c[0] + jLng, c[1] + jLat] },
        properties: {
          id: i.id, name: i.name, incident_type: i.type, start_date: i.start, year,
          receiver_country: i.country, receiver_category: i.sector,
          initiator_country: i.initiator, initiator_category: i.initiatorCategory,
          color, source: 'EuRepoC',
        },
      });
    }
    return NextResponse.json(
      { features, stats: { incidents: features.length, since }, source },
      { headers: { 'Cache-Control': 'public, s-maxage=3600' } },
    );
  } catch (e) {
    console.error('[OSIRIS] eurepoc error:', e instanceof Error ? e.message : e);
    return NextResponse.json({ features: [], items: [], error: 'EuRepoC parse failed' }, { status: 500 });
  }
}
