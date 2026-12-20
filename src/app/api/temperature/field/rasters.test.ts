import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeColormapped, dilate, emptyRaster, fetchCoralTemp, fillFromErddapCsv, parseGibsColormap, sampleRaster, smooth } from './rasters';
import { colorRamp } from './render';
import { LAND_RAMP } from '@/lib/temperatureRamps';
import { equirectToMercatorWorld } from './mercator';

describe('fillFromErddapCsv (#115)', () => {
  it('places lat/lon/value rows (last three columns) and skips NaN / out-of-range', () => {
    const r = emptyRaster(4, 2, 1, -1.5, 1); // rows lat 1, 0; cols lng -1.5 … 1.5
    const csv = [
      '2026-12-12T12:00:00Z,1.0,-1.5,20.5',
      '2026-12-12T12:00:00Z,0.0,1.5,28.25',
      '2026-12-12T12:00:00Z,0.0,0.5,NaN',
      '2026-12-12T12:00:00Z,1.0,0.5,999',
      '2026-12-12T12:00:00Z,0.0,0.0,0.0,-0.5,10', // extra leading columns (OISST zlev)
      '',
    ].join('\n');
    expect(fillFromErddapCsv(r, csv)).toBe(3);
    expect(r.temps[0]).toBe(20.5);
    expect(r.temps[1 * 4 + 3]).toBe(28.25);
    expect(r.temps[1 * 4 + 1]).toBe(10);
    expect(Number.isNaN(r.temps[1 * 4 + 2])).toBe(true);
    expect(Number.isNaN(r.temps[0 * 4 + 2])).toBe(true);
  });
});

describe('GIBS colormap decoding (#115)', () => {
  const xml = `
    <ColorMapEntry rgb="64,64,64" transparent="true" sourceValue="[0,1)" nodata="true" ref="0"/>
    <ColorMapEntry rgb="201,0,255" transparent="false" sourceValue="[1,10000)" value="[0.02,200.00)" ref="1"/>
    <ColorMapEntry rgb="77,255,77" transparent="false" sourceValue="[13540,13570)" value="[270.80,271.40)" ref="120"/>
    <ColorMapEntry rgb="255,1,0" transparent="false" sourceValue="[17500,32600)" value="[350.02,652.00)" ref="252"/>`;

  it('maps each colour to its bin centre in °C, skipping no-data and open-ended bins', () => {
    const m = parseGibsColormap(xml);
    expect(m.size).toBe(1);
    expect(m.get((77 << 16) | (255 << 8) | 77)).toBeCloseTo(271.1 - 273.15, 5);
  });

  it('decodes opaque pixels with a known colour; others stay no-data', () => {
    const m = parseGibsColormap(xml);
    const r = emptyRaster(3, 1, 0, 0, 1);
    const rgba = new Uint8Array([77, 255, 77, 255, 77, 255, 77, 0, 1, 2, 3, 255]);
    expect(decodeColormapped(r, rgba, m)).toBe(1);
    expect(r.temps[0]).toBeCloseTo(-2.05, 5);
    expect(Number.isNaN(r.temps[1])).toBe(true);
    expect(Number.isNaN(r.temps[2])).toBe(true);
  });
});

describe('dilate', () => {
  it('fills no-data cells from valid neighbours, one ring per pass, wrapping in longitude', () => {
    const r = emptyRaster(5, 1, 0, 0, 1);
    r.temps[0] = 10;
    dilate(r, 1);
    expect(r.temps[1]).toBe(10);
    expect(r.temps[4]).toBe(10); // across the antimeridian
    expect(Number.isNaN(r.temps[2])).toBe(true);
    dilate(r, 5);
    expect([...r.temps].every((v) => v === 10)).toBe(true);
  });

  it('averages several valid neighbours', () => {
    const r = emptyRaster(3, 1, 0, 0, 1);
    r.temps[0] = 10;
    r.temps[2] = 20;
    dilate(r, 1);
    expect(r.temps[1]).toBe(15);
  });
});

describe('sampleRaster', () => {
  const r = emptyRaster(4, 2, 1, 0, 1); // lat 1, 0; lng 0..3
  r.temps.set([0, 10, 20, 30, 0, 10, 20, NaN]);

  it('interpolates bilinearly between cell centres', () => {
    expect(sampleRaster(r, 1, 0.5)).toBeCloseTo(5, 6);
    expect(sampleRaster(r, 0.5, 1)).toBeCloseTo(10, 6);
  });

  it('ignores no-data corners instead of mixing them in', () => {
    expect(sampleRaster(r, 0, 2.5)).toBeCloseTo(20, 6);
  });

  it('wraps longitude', () => {
    expect(sampleRaster(r, 1, 3.5)).toBeCloseTo(15, 6); // between 30 (lng 3) and 0 (lng 4 ≡ 0)
    expect(sampleRaster(r, 1, -1)).toBeCloseTo(30, 6);
  });

  it('returns NaN outside the grid', () => {
    expect(Number.isNaN(sampleRaster(r, 5, 0))).toBe(true);
  });
});

describe('gap filling by stacking composites (#117)', () => {
  it('keeps cells already decoded and fills only the empty ones', () => {
    const cmap = new Map([
      [0x010101, 10],
      [0x020202, 20],
    ]);
    const r = emptyRaster(2, 1, 0, 0, 1);
    decodeColormapped(r, new Uint8Array([1, 1, 1, 255, 0, 0, 0, 0]), cmap); // best: cell 0 only
    expect(decodeColormapped(r, new Uint8Array([2, 2, 2, 255, 2, 2, 2, 255]), cmap)).toBe(1);
    expect([...r.temps]).toEqual([10, 20]);
  });
});

describe('smooth (#117)', () => {
  it('evens out a single-cell spike', () => {
    const r = emptyRaster(9, 9, 4, 0, 1);
    r.temps.fill(20);
    r.temps[4 * 9 + 4] = 40;
    smooth(r, 1);
    const centre = r.temps[4 * 9 + 4];
    expect(centre).toBeLessThan(30);
    expect(centre).toBeGreaterThan(20);
    expect(r.temps[4 * 9 + 5]).toBeGreaterThan(20);
  });

  it('keeps a uniform field unchanged and leaves gaps as gaps', () => {
    const r = emptyRaster(5, 5, 2, 0, 1);
    r.temps.fill(15);
    r.temps[12] = NaN;
    smooth(r, 1.5);
    expect(Number.isNaN(r.temps[12])).toBe(true);
    for (let i = 0; i < 25; i++) if (i !== 12) expect(r.temps[i]).toBeCloseTo(15, 5);
  });
});

describe('warm land colours stay distinct (#117)', () => {
  it('gives each 5 °C step above 20 °C a clearly different colour', () => {
    const cs = [20, 25, 30, 35, 40, 45].map((t) => colorRamp(t, LAND_RAMP));
    for (let i = 1; i < cs.length; i++) {
      const d = Math.hypot(cs[i][0] - cs[i - 1][0], cs[i][1] - cs[i - 1][1], cs[i][2] - cs[i - 1][2]);
      expect(d).toBeGreaterThan(45);
    }
  });
});

describe('equirectToMercatorWorld blends instead of copying blocks (#117)', () => {
  it('produces intermediate colours between two source columns', () => {
    // 2×2 source, left column black, right column white, fully opaque
    const src = Buffer.from([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
    const out = equirectToMercatorWorld(src, 2, 2, 16);
    const row = 8 * 16 * 4;
    const reds = Array.from({ length: 16 }, (_, x) => out[row + x * 4]);
    expect(new Set(reds).size).toBeGreaterThan(4); // a ramp, not two flat blocks
  });

  it('does not darken colours next to transparent pixels', () => {
    const src = Buffer.from([200, 100, 50, 255, 0, 0, 0, 0, 200, 100, 50, 255, 0, 0, 0, 0]);
    const out = equirectToMercatorWorld(src, 2, 2, 16);
    const o = (8 * 16 + 4) * 4;
    expect([out[o], out[o + 1], out[o + 2]]).toEqual([200, 100, 50]);
  });
});

describe('fetchCoralTemp (#139)', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A full 0.5° grid whose value is latitude / 10, with longitudes starting at `left`. */
  const grid = (left: number) => {
    const rows: string[] = [];
    for (let y = 0; y < 360; y++)
      for (let x = 0; x < 720; x++) {
        const lat = 89.975 - y * 0.5;
        const lng = left + x * 0.5;
        rows.push(`2026-12-18T12:00:00Z,${lat},${lng},${lng > 180 || lng < 0 ? 5 : 25}`);
      }
    return rows.join('\n');
  };

  it('reads a server whose longitudes run 0 to 360', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(grid(0.025))));
    const r = await fetchCoralTemp();
    expect(sampleRaster(r, 0, 90)).toBeCloseTo(25, 1); // Indian Ocean
    expect(sampleRaster(r, 0, -90)).toBeCloseTo(5, 1); // East Pacific
  });

  it('moves on to the next server when the first has gone', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      asked.push(new URL(url).host);
      return asked.length === 1 ? new Response('gone', { status: 404 }) : new Response(grid(-179.975));
    }));
    const r = await fetchCoralTemp();
    expect(new Set(asked).size).toBe(2);
    expect(sampleRaster(r, 0, 90)).toBeCloseTo(25, 1);
    expect(sampleRaster(r, 0, -90)).toBeCloseTo(5, 1);
  });

  it('fails when every server does, so Open-Meteo takes over', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('gone', { status: 404 })));
    await expect(fetchCoralTemp()).rejects.toThrow('404');
  });
});
