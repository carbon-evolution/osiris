import { describe, it, expect, vi, afterEach } from 'vitest';
import { stubFetch, json, fail } from '@/test/http';

const { GET } = await import('./route');
const call = async (qs: string) => (await GET(new Request(`http://x/api/cctv?${qs}`))).json();

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('cctv: viewport -> regions', () => {
  it.each([
    ['London', '51.5', '-0.12', ['uk', 'intl-highways', 'europe', 'open-webcams'], []],
    ['Taipei', '25.03', '121.56', ['taiwan-highways', 'asia', 'open-webcams'], ['uk', 'japan']],
    ['Sofia', '42.7', '23.3', ['bulgaria', 'intl-highways'], ['europe', 'serbia']],
    ['Berlin', '52.5', '13.4', ['germany'], ['europe', 'poland']],
    ['Warsaw', '52.2', '21.0', ['poland'], ['germany', 'europe']],
    ['Sydney', '-33.9', '151.2', ['asia', 'open-webcams'], ['australia']],
    ['Washington DC', '38.9', '-77.0', ['us-east', 'us-highways', 'us-dot-additional'], ['us-west']],
    ['mid-Pacific', '-30', '-140', ['open-webcams'], ['uk']],
  ])('%s', async (_name, lat, lng, include: string[], exclude: string[]) => {
    stubFetch(() => fail());
    const { regions } = await call(`lat=${lat}&lng=${lng}`);
    expect(regions).toEqual(expect.arrayContaining(include));
    for (const r of exclude) expect(regions).not.toContain(r);
  });

  it('?region= selects only known regions, in table order', async () => {
    stubFetch(() => fail());
    const { regions } = await call('region=canada,uk,nope,__proto__');
    expect(regions).toEqual(['uk', 'canada']);
  });
});

describe('cctv: region fetchers', () => {
  it('maps TfL, WSDOT and Canadian feeds, dropping cameras without coordinates or a feed', async () => {
    stubFetch((url) => {
      if (new URL(url).hostname === 'api.tfl.gov.uk') {
        return json([
          { id: 'JamCams_00001.01', commonName: 'A1 Holloway', lat: 51.55, lon: -0.12, additionalProperties: [{ key: 'imageUrl', value: 'https://tfl/img.jpg' }] },
          { id: 'JamCams_00002.02', lat: 51.5, lon: -0.1 },
          { id: 'JamCams_bad', lat: 0, lon: 0 },
        ]);
      }
      if (url.includes('wsdot')) {
        return json([
          { CameraID: 1, Title: 'I-5', ImageURL: 'https://wsdot/1.jpg', CameraLocation: { Latitude: 47.6, Longitude: -122.3 } },
          { CameraID: 2, Title: 'no image', CameraLocation: { Latitude: 47.6, Longitude: -122.3 } },
        ]);
      }
      if (new URL(url).hostname === 'traffic.ottawa.ca') return json([{ id: 9, number: 'C9', latitude: 45.4, longitude: -75.7, description: 'Queensway' }, { id: 10 }]);
      if (new URL(url).hostname === 'ws.mapserver.transports.gouv.qc.ca') {
        return json({ features: [{ geometry: { coordinates: [-73.5, 45.5] }, properties: { IDEcamera: 77, DescriptionLocalisationFr: 'Pont', URL_FLUX_DONNEE: 'https://q511/FenetreVideo.html?id=77' } }] });
      }
      return fail();
    });
    const body = await call('region=uk,us-west,canada');
    const byId = Object.fromEntries(body.cameras.map((c: { id: string }) => [c.id, c]));

    expect(byId['tfl-JamCams_00001.01']).toMatchObject({ name: 'A1 Holloway', feed_url: 'https://tfl/img.jpg', source: 'TfL' });
    expect(byId['tfl-JamCams_00002.02'].feed_url).toBe('https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/00002.02.jpg');
    expect(byId['tfl-JamCams_bad']).toBeUndefined();
    expect(byId['wsdot-1']).toMatchObject({ lat: 47.6, lng: -122.3, feed_url: 'https://wsdot/1.jpg' });
    expect(byId['wsdot-2']).toBeUndefined();
    expect(byId['ottawa-muni-9']).toMatchObject({ feed_url: 'https://traffic.ottawa.ca/map/camera?id=C9', city: 'Ottawa' });
    expect(byId['quebec511-77']).toMatchObject({ stream_url: 'https://q511/camera.ashx?id=77&format=mp4', stream_type: 'mp4', lat: 45.5, lng: -73.5 });
    expect(body.sources.TfL).toBe(2);
    expect(body.total).toBe(body.cameras.length);
  });

  it('isolates failing sources: every region down still returns 200 with whatever is static', async () => {
    stubFetch(() => { throw new Error('network down'); });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await GET(new Request('http://x/api/cctv?region=all'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.cameras)).toBe(true);
    expect(body.regions.length).toBeGreaterThan(30);
    for (const c of body.cameras) {
      expect(typeof c.lat).toBe('number');
      expect(typeof c.lng).toBe('number');
    }
  });
});
