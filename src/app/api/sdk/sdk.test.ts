import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { LatticeAdapter } from '@/lib/sdk/LatticeAdapter';
import { PolybolosClient } from '@/lib/sdk/PolybolosClient';
import { Domain, ThreatLevel } from '@/lib/sdk/types';

type Store = { sdkEntityStore: Map<string, Record<string, unknown>>; sdkIngestLog: unknown[] };
const g = globalThis as unknown as Store;

const { POST, GET } = await import('./ingest/route');

const post = (body: unknown) => new NextRequest('http://x/api/sdk/ingest', {
  method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json' },
});
const entity = (id: string | number, lat: number, lng: number, extra: Record<string, unknown> = {}) => ({ id, position: { lat, lng }, ...extra });

beforeEach(() => {
  g.sdkEntityStore.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('POST /api/sdk/ingest (#103)', () => {
  it('is disabled until SDK_INGEST_KEY is set, whatever key is sent', async () => {
    vi.stubEnv('SDK_INGEST_KEY', '');
    for (const apiKey of ['polybolos-dev-key', 'lattice-integration-key', 'anything']) {
      const res = await POST(post({ source: 's', apiKey, entities: [entity('a', 1, 1)] }));
      expect(res.status).toBe(503);
    }
    expect(g.sdkEntityStore.size).toBe(0);
  });

  it('no longer accepts the old built-in keys once a key is configured', async () => {
    vi.stubEnv('SDK_INGEST_KEY', 'operator-secret');
    for (const apiKey of ['polybolos-dev-key', 'lattice-integration-key', 'operator-secreT', 42]) {
      expect((await POST(post({ source: 's', apiKey, entities: [entity('a', 1, 1)] }))).status).toBe(401);
    }
    expect(g.sdkEntityStore.size).toBe(0);
  });

  it('stores valid entities (including coordinate 0) and rejects invalid ones', async () => {
    vi.stubEnv('SDK_INGEST_KEY', 'operator-secret');
    const res = await POST(post({
      source: 'lattice', apiKey: 'operator-secret',
      entities: [
        entity('a', 0, 0, { name: 'Null Island', threat: 'HIGH' }),
        entity(7, 51.5, -0.1),
        entity('bad-lat', 91, 0),
        entity('nan', Number.NaN, 0),
        { id: 'str', position: { lat: '1', lng: '2' } },
        { position: { lat: 1, lng: 1 } },
        null,
      ],
    }));
    const body = await res.json();
    expect(body).toMatchObject({ accepted: 2, rejected: 5 });
    expect(g.sdkEntityStore.get('ext-lattice-a')).toMatchObject({
      name: 'Null Island', threat: 'HIGH', position: { lat: 0, lng: 0 }, source: { provider: 'lattice', originalId: 'a' },
    });
    expect(g.sdkEntityStore.get('ext-lattice-7')).toMatchObject({ name: 'ENTITY-7', domain: 'LAND', classification: 'UNCLASSIFIED' });
    const info = await (await GET()).json();
    expect(info.entityCount).toBe(2);
    expect(info.recentIngestions.at(-1)).toMatchObject({ source: 'lattice', count: 2 });
  });

  it.each([
    ['bad JSON', 'nope', 400],
    ['a missing source', { apiKey: 'operator-secret', entities: [] }, 400],
    ['a source with path characters', { source: '../x', apiKey: 'operator-secret', entities: [] }, 400],
    ['non-array entities', { source: 's', apiKey: 'operator-secret', entities: {} }, 400],
    ['more than 500 entities', { source: 's', apiKey: 'operator-secret', entities: Array.from({ length: 501 }, (_, i) => entity(i, 1, 1)) }, 413],
  ])('refuses %s', async (_label, body, status) => {
    vi.stubEnv('SDK_INGEST_KEY', 'operator-secret');
    expect((await POST(post(body))).status).toBe(status);
    expect(g.sdkEntityStore.size).toBe(0);
  });

  it('caps the shared store at 10,000 entities but still updates existing ones', async () => {
    vi.stubEnv('SDK_INGEST_KEY', 'operator-secret');
    for (let i = 0; i < 10_000; i++) g.sdkEntityStore.set(`fill-${i}`, {});
    g.sdkEntityStore.set('ext-s-known', {});
    g.sdkEntityStore.delete('fill-0');
    const body = await (await POST(post({ source: 's', apiKey: 'operator-secret', entities: [entity('new', 1, 1), entity('known', 2, 2)] }))).json();
    expect(body).toMatchObject({ accepted: 1, rejected: 1 });
    expect(g.sdkEntityStore.has('ext-s-new')).toBe(false);
    expect(g.sdkEntityStore.get('ext-s-known')).toMatchObject({ position: { lat: 2, lng: 2 } });
  });
});

describe('LatticeAdapter', () => {
  const track = (allegiance: string | undefined, trackType = 'AIR') => ({
    entityId: 'abcdef123456', displayName: '', trackType, allegiance, timestamp: '2026-12-10T00:00:00Z',
    position: { latitude_deg: 10, longitude_deg: 20, altitude_hae_m: 3000 },
    kinematics: { speed_mps: 100, heading_deg: 90 }, metadata: { sensor: 'radar' },
  });

  it('translates tracks: domain, threat by allegiance, knots, name fallback', () => {
    const a = new LatticeAdapter({ endpoint: '', token: '' });
    const e = a.ingestTrack(track('HOSTILE', 'SURFACE'));
    expect(e).toMatchObject({
      id: 'lattice-abcdef123456', name: 'TRACK-abcdef12', domain: Domain.SEA, threat: ThreatLevel.CRITICAL,
      position: { lat: 10, lng: 20, alt: 3000, heading: 90 },
      properties: { allegiance: 'HOSTILE', trackType: 'SURFACE', sensor: 'radar' },
      display: { color: '#FF1744', icon: 'dot-orange', layerType: 'circle' },
    });
    expect(e.position.speed).toBeCloseTo(194.384);
    expect(a.getEntityCount()).toBe(1);
  });

  it('highlights hostile tracks and not friendly ones (threat compared by rank)', () => {
    const a = new LatticeAdapter({ endpoint: '', token: '' });
    expect(a.ingestTrack(track('HOSTILE')).display).toMatchObject({ glow: true, scale: 1.5 });
    expect(a.ingestTrack(track('SUSPECT')).display).toMatchObject({ glow: true, scale: 1.0 });
    expect(a.ingestTrack(track('FRIENDLY')).display).toMatchObject({ glow: false, scale: 1.0 });
    expect(a.ingestTrack(track('NEUTRAL')).display).toMatchObject({ glow: false, scale: 1.0 });
    expect(a.ingestTrack(track(undefined, 'UNDERGROUND'))).toMatchObject({ domain: Domain.LAND, threat: ThreatLevel.ELEVATED });
  });

  it('stays disconnected without endpoint/token and reports status changes', async () => {
    const seen: string[] = [];
    const a = new LatticeAdapter({ endpoint: '', token: '', onStatusChange: (s) => seen.push(s) });
    await a.connect();
    expect(seen).toEqual(['connecting', 'disconnected']);
    a.ingestTrack(track('HOSTILE'));
    a.disconnect();
    expect(a.getEntities()).toEqual([]);
  });
});

describe('PolybolosClient', () => {
  it('translates OSIRIS feeds into entities, filters by domain and threat, and exports GeoJSON', () => {
    const updates: number[] = [];
    const c = new PolybolosClient({ osirisBaseUrl: 'http://x', onEntityUpdate: (e) => updates.push(e.length) } as ConstructorParameters<typeof PolybolosClient>[0]);
    c.ingestOsirisData({
      commercial_flights: [{ icao24: 'abc', callsign: ' BAW1 ', lat: 51, lng: 0 }],
      military_flights: [{ icao24: 'mil', callsign: 'RCH1', lat: 50, lng: 8 }],
      maritime_ships: [{ mmsi: 123, name: 'SHIP', lat: 1, lng: 2 }],
      satellites: [{ noradId: 25544, name: 'ISS', lat: 3, lng: 4 }],
      fires: [{ lat: 5, lng: 6, brightness: 400 }],
      radiation: [{ name: 'R1', lat: 7, lng: 8, status: 'DANGER' }],
    } as Parameters<PolybolosClient['ingestOsirisData']>[0]);
    expect(updates.at(-1)).toBe(6);
    expect(c.getEntities(Domain.AIR).map(e => e.name).sort()).toEqual(['BAW1', 'RCH1']);
    expect(c.getThreats(ThreatLevel.ELEVATED).map(e => e.id)).toContain('osiris-air-mil');
    expect(c.getThreats(ThreatLevel.ELEVATED).map(e => e.id)).not.toContain('osiris-air-abc');
    expect(c.getEntityCountByDomain()[Domain.AIR]).toBe(2);
    const geo = c.toGeoJSON(Domain.SEA);
    expect(geo.features).toHaveLength(1);
    expect(geo.features[0].geometry).toEqual({ type: 'Point', coordinates: [2, 1] });
    expect(c.getStatus()).toMatchObject({ entityCount: 6, latticeStatus: 'disconnected' });
    c.destroy();
    expect(c.getEntities()).toEqual([]);
  });
});
