import { describe, expect, it } from 'vitest';
import { decodeColormapped, dilate, emptyRaster, fillFromErddapCsv, parseGibsColormap, sampleRaster } from './rasters';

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
