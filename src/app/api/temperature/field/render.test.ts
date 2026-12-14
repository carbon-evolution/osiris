import { describe, expect, it } from 'vitest';
import { buildRGBA, colorRamp, interpolateField, lngDelta, rampFor, type FieldPoint } from './render';
import { LAND_RAMP, rampGradient, SEA_RAMP } from '@/lib/temperatureRamps';

describe('colorRamp', () => {
  it('clamps below and above the ramp', () => {
    expect(colorRamp(-100)).toEqual([94, 79, 162]); // violet-blue (cold)
    expect(colorRamp(100)).toEqual([158, 1, 66]); // deep crimson (hot)
  });
  it('interpolates between stops', () => {
    expect(colorRamp(10)).toEqual([171, 221, 164]); // on a stop: light green
    const c = colorRamp(4); // halfway between blue (2 °C) and teal (6 °C)
    expect(c).toEqual([76, 165, 177]);
    expect(c.every((v) => v >= 0 && v <= 255)).toBe(true);
  });
});

describe('lngDelta', () => {
  it('wraps across the antimeridian', () => {
    expect(lngDelta(179, -179)).toBeCloseTo(-2);
    expect(lngDelta(-179, 179)).toBeCloseTo(2);
    expect(lngDelta(10, 5)).toBeCloseTo(5);
  });
});

describe('interpolateField', () => {
  it('returns a value near a sole point everywhere', () => {
    const pts: FieldPoint[] = [{ lng: 0, lat: 0, temp: 25 }];
    const f = interpolateField(pts, 8, 4);
    for (const v of f) expect(v).toBeCloseTo(25);
  });
  it('blends between two points', () => {
    const pts: FieldPoint[] = [
      { lng: -90, lat: 0, temp: 0 },
      { lng: 90, lat: 0, temp: 30 },
    ];
    const f = interpolateField(pts, 8, 4);
    for (const v of f) {
      expect(v).toBeGreaterThanOrEqual(-0.01);
      expect(v).toBeLessThanOrEqual(30.01);
    }
  });
});

describe('buildRGBA', () => {
  it('produces a full RGBA buffer with the given alpha', () => {
    const buf = buildRGBA([{ lng: 0, lat: 0, temp: 20 }], 4, 2, 200);
    expect(buf.length).toBe(4 * 2 * 4);
    expect(buf[3]).toBe(200);
  });
});

describe('per-domain colour scales (#113, #115)', () => {
  it('land and sea use their own scales', () => {
    expect(rampFor('ocean')).toBe(SEA_RAMP);
    expect(rampFor('land')).toBe(LAND_RAMP);
    expect([SEA_RAMP[0][0], SEA_RAMP[SEA_RAMP.length - 1][0]]).toEqual([-2, 32]);
    expect([LAND_RAMP[0][0], LAND_RAMP[LAND_RAMP.length - 1][0]]).toEqual([-40, 50]);
  });

  it('separates cold land temperatures the sea scale collapses', () => {
    const sea = [-30, -10, -3].map((t) => colorRamp(t, SEA_RAMP));
    expect(new Set(sea.map(String)).size).toBe(1); // all clamped to the coldest sea colour
    const land = [-30, -10, -3].map((t) => colorRamp(t, LAND_RAMP));
    expect(new Set(land.map(String)).size).toBe(3);
  });

  it('land is blue below freezing and warm above it (UDEL style)', () => {
    const [r1, , b1] = colorRamp(-15, LAND_RAMP);
    expect(b1).toBeGreaterThan(r1);
    const [r2, , b2] = colorRamp(25, LAND_RAMP);
    expect(r2).toBeGreaterThan(b2);
  });

  it('buildRGBA paints with the ramp it is given', () => {
    const pts = [{ lng: 0, lat: 0, temp: -30 }];
    const sea = buildRGBA(pts, 2, 1, 255, 2, undefined, SEA_RAMP);
    const land = buildRGBA(pts, 2, 1, 255, 2, undefined, LAND_RAMP);
    expect([...sea.slice(0, 3)]).toEqual([94, 79, 162]);
    expect([...land.slice(0, 3)]).toEqual([8, 48, 107]);
  });

  it('rampGradient spans 0–100% from coldest to hottest', () => {
    const g = rampGradient(LAND_RAMP);
    expect(g.startsWith('linear-gradient(to right, rgb(5,20,60) 0.0%')).toBe(true);
    expect(g.endsWith('rgb(80,10,5) 100.0%)')).toBe(true);
  });
});
