import { describe, it, expect, vi, afterEach } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { fetchEarthquakes, parseCwaReport, unzipText } from './earthquakes';
import { fetchMarkets } from './markets';
import { fetchFlights } from './flights';
import { FEEDS, FEED_BY_KIND } from './registry';

type Route = (url: string) => Response | Promise<Response>;
function stubFetch(route: Route) {
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return route(url);
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}
afterEach(() => vi.unstubAllGlobals());

/** Minimal zip writer: enough structure for unzipText (deflated entries, no CRC). */
function zip(files: string[]): Uint8Array<ArrayBuffer> {
  const locals: Buffer[] = [], dir: Buffer[] = [];
  let at = 0;
  for (const text of files) {
    const body = deflateRawSync(Buffer.from(text));
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0);
    const d = Buffer.alloc(46); d.writeUInt32LE(0x02014b50, 0); d.writeUInt16LE(8, 10);
    d.writeUInt32LE(body.length, 20); d.writeUInt32LE(at, 42);
    locals.push(l, body); dir.push(d); at += 30 + body.length;
  }
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 10); end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...locals, ...dir, end]));
}

const down = () => new Response('nope', { status: 503 });

describe('fetchEarthquakes', () => {
  const now = Date.now();
  const usgs = {
    features: [
      { id: 'us1', geometry: { coordinates: [139.7, 35.6, 10] }, properties: { mag: 5.1, place: 'Tokyo', time: now, url: 'https://usgs/us1', tsunami: 0, type: 'earthquake' } },
    ],
  };
  const emsc = {
    features: [
      // Same event as us1 (within 0.5 deg and 60 s): dropped as a duplicate.
      { id: 'e1', properties: { unid: 'E1', lat: 35.8, lon: 139.9, depth: 12, mag: 5.0, flynn_region: 'NEAR TOKYO', time: new Date(now + 30_000).toISOString(), evtype: 'ke' } },
      // A different event: kept and mapped.
      { id: 'e2', properties: { unid: 'E2', lat: -33.4, lon: -70.6, depth: 80, mag: 4.2, flynn_region: 'CHILE', time: new Date(now).toISOString(), evtype: 'qb' } },
    ],
  };

  const report = (o: { time: number; lat: number; lng: number; id: string }) => `<?xml version="1.0"?><cwaopendata><Earthquake>
    <ReportContent>Magnitude 4.1 earthquake occurred. Highest intensity was 5- around Yilan County.</ReportContent>
    <Web>https://scweb.cwa.gov.tw/en-US/earthquake/details/${o.id}</Web>
    <EarthquakeInfo><OriginTime>${new Date(o.time).toISOString()}</OriginTime>
    <Epicenter><EpicenterLongitude>${o.lng}</EpicenterLongitude><EpicenterLatitude>${o.lat}</EpicenterLatitude><Location>33.1 km NNE of Hualien County Hall</Location></Epicenter>
    <FocalDepth>14.9</FocalDepth><EarthquakeMagnitude><MagnitudeType>ML</MagnitudeType><MagnitudeValue> 4.1</MagnitudeValue></EarthquakeMagnitude>
    </EarthquakeInfo></Earthquake></cwaopendata>`;

  /** Route by host; any upstream left out answers 503. */
  const upstreams = (o: { usgs?: object; emsc?: object; cwa?: string[] }): Route => (url) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'earthquake.usgs.gov') return o.usgs ? Response.json(o.usgs) : down();
    if (hostname === 'www.seismicportal.eu') return o.emsc ? Response.json(o.emsc) : down();
    if (!o.cwa) return down();
    return new Response(zip(pathname.includes('E-A0015') ? o.cwa : []));
  };

  it('merges USGS and EMSC and drops near-duplicates', async () => {
    stubFetch(upstreams({ usgs, emsc }));
    const r = await fetchEarthquakes();
    expect(r.total).toBe(2);
    expect(r.sources).toBe('USGS + EMSC');
    expect(r.earthquakes[0]).toMatchObject({ id: 'us1', lat: 35.6, lng: 139.7, depth: 10, magnitude: 5.1, source: 'USGS' });
    expect(r.earthquakes[1]).toMatchObject({
      id: 'emsc-E2', lat: -33.4, lng: -70.6, place: 'CHILE', type: 'qb', source: 'EMSC',
      url: 'https://www.seismicportal.eu/eventdetails.html?unid=E2',
    });
  });

  it('serves one source when the other is down', async () => {
    stubFetch(upstreams({ emsc }));
    const r = await fetchEarthquakes();
    expect(r.sources).toBe('EMSC');
    expect(r.earthquakes.every(q => q.source === 'EMSC')).toBe(true);
    expect(r.earthquakes[0].type).toBe('earthquake'); // 'ke' is mapped
  });

  it('throws when both sources fail, so the cache keeps the last snapshot', async () => {
    stubFetch(down);
    await expect(fetchEarthquakes()).rejects.toThrow('all earthquake sources unavailable');
    // CWA covers Taiwan only: it must not replace the last good world-wide snapshot.
    stubFetch(upstreams({ cwa: [report({ id: 'tw1', time: now, lat: 24.25, lng: 121.78 })] }));
    await expect(fetchEarthquakes()).rejects.toThrow('all earthquake sources unavailable');
  });

  it('adds CWA reports from the last 24 h and drops older ones', async () => {
    stubFetch(upstreams({ usgs, emsc, cwa: [
      report({ id: 'tw1', time: now - 3600_000, lat: 24.25, lng: 121.78 }),
      report({ id: 'old', time: now - 25 * 3600_000, lat: 23, lng: 121 }),
    ] }));
    const r = await fetchEarthquakes();
    expect(r.sources).toBe('USGS + EMSC + CWA');
    expect(r.earthquakes.map(q => q.id)).toEqual(['us1', 'cwa-tw1', 'emsc-E2']);
    expect(r.earthquakes[1]).toMatchObject({
      lat: 24.25, lng: 121.78, depth: 14.9, magnitude: 4.1, time: now - 3600_000, intensity: '5-', source: 'CWA',
      place: '33.1 km NNE of Hualien County Hall, Taiwan', url: 'https://scweb.cwa.gov.tw/en-US/earthquake/details/tw1',
    });
  });

  it('keeps the USGS row for a shared event but adds the CWA intensity', async () => {
    stubFetch(upstreams({ usgs, emsc, cwa: [report({ id: 'same', time: now + 5000, lat: 35.7, lng: 139.8 })] }));
    const r = await fetchEarthquakes();
    expect(r.earthquakes.map(q => q.id)).toEqual(['us1', 'emsc-E2']);
    expect(r.earthquakes[0]).toMatchObject({ source: 'USGS', magnitude: 5.1, intensity: '5-' });
  });

  it('rejects damaged CWA data', () => {
    expect(() => unzipText(Buffer.from('<html>blocked</html>'))).toThrow('not a zip file');
    expect(parseCwaReport('<cwaopendata></cwaopendata>')).toBeNull();
  });
});

describe('fetchMarkets', () => {
  const chart = (price: number, prev: number) => Response.json({
    chart: { result: [{ meta: { regularMarketPrice: price, chartPreviousClose: prev }, indicators: { quote: [{ close: [prev, price] }] } }] },
  });

  it('computes rounded change, falls back to the v6 quote API, and derives SCM alerts', async () => {
    stubFetch((url) => {
      if (url.includes('/v8/finance/chart/LMT')) return chart(110.123, 100);
      if (url.includes('/v8/finance/chart/RTX')) return down();
      if (url.includes('/v6/finance/quote?symbols=RTX')) {
        return Response.json({ quoteResponse: { result: [{ regularMarketPrice: 90.456, regularMarketChangePercent: -1.234 }] } });
      }
      if (url.includes('/v8/finance/chart/CL%3DF')) return chart(80, 100);
      if (url.includes('coingecko')) return Response.json({ bitcoin: { usd: 50000.555, usd_24h_change: 2.5 } });
      if (url.endsWith('/api/maritime')) {
        return Response.json({ chokepoints: [{ name: 'Strait of Hormuz', risk: 'HIGH' }, { name: 'Suez Canal', risk: 'LOW' }, { name: 'Panama Canal', risk: 'CRITICAL' }] });
      }
      return down();
    });
    const r = await fetchMarkets();
    expect(r.stocks.LMT).toEqual({ price: 110.12, change_percent: 10.12, up: true });
    expect(r.stocks.RTX).toEqual({ price: 90.46, change_percent: -1.23, up: false });
    expect(r.stocks).not.toHaveProperty('NOC');
    expect(r.oil['WTI Crude']).toEqual({ price: 80, change_percent: -20, up: false });
    expect(r.crypto.Bitcoin).toEqual({ price: 50000.56, change_percent: 2.5, up: true });
    expect(r.scm_alerts).toHaveLength(2);
    expect(r.scm_alerts[0]).toContain('HORMUZ HIGH');
    expect(r.scm_alerts[1]).toContain('PANAMA CRITICAL');
  });

  it('throws when no quote at all is available', async () => {
    stubFetch(down);
    await expect(fetchMarkets()).rejects.toThrow('all market sources unavailable');
  });
});

describe('fetchFlights', () => {
  // OpenSky state vector: [icao24, callsign, country, t_pos, t_contact, lon, lat, baro_alt_m, on_ground,
  //   velocity_ms, track, vrate, sensors, geo_alt, squawk, spi, pos_source, category]
  const state = (hex: string, cs: string, lon: number, lat: number, altM: number, cat = 0) =>
    [hex, cs, 'X', 0, 0, lon, lat, altM, false, 200, 90, 0, null, altM, '1234', false, 0, cat];

  it('classifies aircraft, dedupes by hex and aggregates GPS-jamming cells', async () => {
    stubFetch((url) => {
      if (url.includes('opensky')) {
        return Response.json({ states: [
          state('aaa001', 'BAW283  ', -0.4, 51.4, 10_000),
          state('aaa002', 'N123AB', -0.5, 51.5, 3_000, 2),
          state('aaa003', 'GLEX1', 2, 48, 12_000, 7),
          state('AAA001', 'DUPE', 0, 0, 1),            // same hex, different case: ignored
          ['aaa004', 'NOPOS', 'X', 0, 0, null, null], // no position: dropped
        ] });
      }
      if (url.endsWith('/v2/mil')) {
        return Response.json({ ac: [
          { hex: 'mil001', flight: 'RCH123', t: 'C17', lat: 50, lon: 8, alt_baro: 30000, gs: 450.26, dbFlags: 1 },
          { hex: 'twr001', t: 'TWR', lat: 1, lon: 1 },
          ...[1, 2, 3].map(i => ({ hex: `jam00${i}`, flight: `JAM${i}`, t: 'B738', lat: 33.1 + i * 0.1, lon: 35.1, alt_baro: 20000, nac_p: 2 })),
          { hex: 'gnd001', flight: 'GND1', t: 'B738', lat: 33.2, lon: 35.2, alt_baro: 'ground', nac_p: 0 },
        ] });
      }
      return down();
    });
    const r = await fetchFlights();
    const byCs = (list: { callsign: string }[]) => list.map(f => f.callsign).sort();

    expect(r.total).toBe(10); // 4 unique OpenSky hexes (aaa004 is dropped later) + 6 mil incl. TWR
    expect(byCs(r.military_flights)).toEqual(['RCH123']);
    expect(byCs(r.private_jets)).toEqual(['GLEX1']);
    expect(byCs(r.private_flights)).toEqual(['N123AB']);
    expect(byCs(r.commercial_flights)).toEqual(['BAW283', 'GND1', 'JAM1', 'JAM2', 'JAM3']);

    const baw = r.commercial_flights.find(f => f.callsign === 'BAW283')!;
    expect(baw).toMatchObject({ airline_code: 'BAW', alt: 10_000, lat: 51.4, lng: -0.4, grounded: false });
    expect(r.military_flights[0].speed_knots).toBe(450.3);

    // Three airborne low-NACp aircraft in one 2-degree cell form a zone; the grounded one doesn't count.
    expect(r.gps_jamming).toEqual([{ lat: 33, lng: 35, severity: 50, count: 3 }]);
    expect(r.commercial_flights.find(f => f.callsign === 'GND1')).toMatchObject({ grounded: true, alt: 0 });
  });

  it('throws when every source is down', async () => {
    stubFetch(down);
    await expect(fetchFlights()).rejects.toThrow('all flight sources unavailable');
  });
});

describe('feed registry', () => {
  it('indexes every feed by kind with a positive TTL', () => {
    for (const f of FEEDS) {
      expect(FEED_BY_KIND[f.kind]).toBe(f);
      expect(f.ttlMs).toBeGreaterThan(0);
    }
  });

  it('treats a flights payload with <300 commercial flights as degraded', () => {
    const minValid = FEED_BY_KIND.flights.minValid!;
    expect(minValid({ commercial_flights: new Array(299) })).toBe(false);
    expect(minValid({ commercial_flights: new Array(300) })).toBe(true);
    expect(minValid(null)).toBe(false);
  });
});
