/**
 * OSIRIS — Earthquake feed fetcher (pure; no Next types).
 * Real-time seismic events from three keyless feeds, merged + deduplicated:
 *   - USGS (M2.5+, last 24h)
 *   - EMSC / seismicportal.eu (FDSN, M2.5+, last 24h)
 *   - CWA, Taiwan's Central Weather Administration (felt-earthquake reports, last 24h)
 * Used by both the /api/earthquakes route (via cacheFirst) and the worker scheduler.
 */
import { inflateRawSync } from 'node:zlib';

export type Quake = {

  id: string;
  lat: number;
  lng: number;
  depth: number;
  magnitude: number;
  place: string;
  time: number;
  url: string;
  tsunami?: number;
  type?: string;
  felt?: number | null;
  alert?: string | null;
  source: 'USGS' | 'EMSC' | 'CWA';
  /** Highest intensity on Taiwan's 0-7 scale (CWA reports only), e.g. "4" or "5-". */
  intensity?: string;
};

/** Fields read from a USGS GeoJSON summary feature. */
interface UsgsFeature {
  id: string;
  geometry?: { coordinates?: number[] };
  properties: {
    mag: number;
    place: string;
    time: number;
    url: string;
    tsunami?: number;
    type?: string;
    felt?: number | null;
    alert?: string | null;
  };
}

/** Fields read from an EMSC FDSN event feature. */
interface EmscFeature {
  id?: string;
  geometry?: { coordinates?: number[] };
  properties: {
    unid?: string;
    lat: number;
    lon: number;
    depth: number;
    mag: number;
    flynn_region?: string;
    time?: string;
    evtype?: string;
  };
}

export interface EarthquakesPayload {
  earthquakes: Quake[];
  total: number;
  sources: string;
  timestamp: string;
}

async function fetchUSGS(): Promise<Quake[]> {
  const url = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson';
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error('USGS unavailable');
  const data = await res.json();
  return (data.features || []).map((f: UsgsFeature): Quake => {
    const c = f.geometry?.coordinates || [0, 0, 0];
    const p = f.properties || {};
    return {
      id: f.id, lat: c[1], lng: c[0], depth: c[2],
      magnitude: p.mag, place: p.place, time: p.time, url: p.url,
      tsunami: p.tsunami, type: p.type, felt: p.felt, alert: p.alert,
      source: 'USGS',
    };
  });
}

async function fetchEMSC(): Promise<Quake[]> {
  const start = new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 19);
  const url = `https://www.seismicportal.eu/fdsnws/event/1/query?format=json&start=${start}&minmag=2.5&limit=500`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'OSIRIS-Intelligence-Platform/3.5' } });
  if (!res.ok) throw new Error('EMSC unavailable');
  const data = await res.json();
  return (data.features || []).map((f: EmscFeature): Quake => {
    const p = f.properties || {};
    const c = f.geometry?.coordinates || [p.lon, p.lat, p.depth];
    return {
      id: `emsc-${p.unid || f.id}`,
      lat: p.lat ?? c[1], lng: p.lon ?? c[0], depth: p.depth ?? c[2],
      magnitude: p.mag,
      place: p.flynn_region || 'Unknown region',
      time: p.time ? new Date(p.time).getTime() : Date.now(),
      url: p.unid ? `https://www.seismicportal.eu/eventdetails.html?unid=${p.unid}` : '',
      type: p.evtype === 'ke' ? 'earthquake' : (p.evtype || 'earthquake'),
      source: 'EMSC',
    };
  });
}

/**
 * CWA open data, published as zips of the last ~16 English report XMLs each:
 * E-A0015-002 = numbered (significant) reports, E-A0016-002 = small-area reports.
 */
const CWA_ZIPS = ['E-A0015-002', 'E-A0016-002'].map(
  (id) => `https://cwaopendata.s3.ap-northeast-1.amazonaws.com/Earthquake/${id}.zip`,
);
/** A report is ~50 KB of XML; the cap stops a corrupt or hostile zip from filling memory. */
const MAX_REPORT_BYTES = 2_000_000;

/** Read every file in a zip via its central directory (stored or deflated entries). */
export function unzipText(buf: Buffer): string[] {
  const end = buf.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const files: string[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const local = buf.readUInt32LE(p + 42);
    // The local header has its own name/extra lengths, which can differ from the directory's.
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const body = buf.subarray(start, start + size);
    if (method === 0) files.push(body.toString('utf8'));
    else if (method === 8) files.push(inflateRawSync(body, { maxOutputLength: MAX_REPORT_BYTES }).toString('utf8'));
    p += 46 + buf.readUInt16LE(p + 28) + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return files;
}

/** One CWA report XML → Quake, or null when a needed field is missing. */
export function parseCwaReport(xml: string): Quake | null {
  const tag = (name: string) => xml.match(new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`))?.[1] || '';
  const num = (name: string) => (tag(name) ? Number(tag(name)) : NaN);
  const time = Date.parse(tag('OriginTime')); // carries its +08:00 offset
  const [lat, lng, depth, magnitude] = ['EpicenterLatitude', 'EpicenterLongitude', 'FocalDepth', 'MagnitudeValue'].map(num);
  if (![time, lat, lng, depth, magnitude].every(Number.isFinite)) return null;
  const web = tag('Web');
  return {
    id: `cwa-${web.split('/').pop() || time}`,
    lat, lng, depth, magnitude, time,
    place: `${tag('Location')}, Taiwan`,
    url: web.startsWith('https://scweb.cwa.gov.tw/') ? web : '',
    type: 'earthquake',
    intensity: tag('ReportContent').match(/Highest intensity was (\d[+-]?)/)?.[1],
    source: 'CWA',
  };
}

async function fetchCWA(): Promise<Quake[]> {
  const zips = await Promise.all(CWA_ZIPS.map(async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error('CWA unavailable');
    return unzipText(Buffer.from(await res.arrayBuffer()));
  }));
  const since = Date.now() - 24 * 3600 * 1000;
  return zips.flat().map(parseCwaReport).filter((q): q is Quake => !!q && q.time >= since);
}

const sameEvent = (a: Quake, b: Quake) =>
  Math.abs(a.lat - b.lat) < 0.5 && Math.abs(a.lng - b.lng) < 0.5 && Math.abs(a.time - b.time) < 60_000;

export async function fetchEarthquakes(): Promise<EarthquakesPayload> {
  const [usgsR, emscR, cwaR] = await Promise.allSettled([fetchUSGS(), fetchEMSC(), fetchCWA()]);
  const usgs = usgsR.status === 'fulfilled' ? usgsR.value : [];
  const emsc = emscR.status === 'fulfilled' ? emscR.value : [];
  const cwa = cwaR.status === 'fulfilled' ? cwaR.value : [];

  // Both global upstreams failed → throw so cacheFirst keeps serving the last good
  // snapshot. CWA covers Taiwan only, so it can't stand in for them.
  if (usgsR.status === 'rejected' && emscR.status === 'rejected') {
    throw new Error('all earthquake sources unavailable');
  }

  // USGS first (moment magnitude), then CWA, which locates Taiwan events best, then EMSC.
  const merged: Quake[] = [...usgs];
  for (const q of [...cwa, ...emsc]) {
    const known = merged.find((m) => sameEvent(m, q));
    if (!known) merged.push(q);
    else if (q.intensity) known.intensity = q.intensity;
  }

  const sources = [usgs.length ? 'USGS' : null, emsc.length ? 'EMSC' : null, cwa.length ? 'CWA' : null]
    .filter(Boolean).join(' + ') || 'none';

  return { earthquakes: merged, total: merged.length, sources, timestamp: new Date().toISOString() };
}
