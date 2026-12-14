import { describe, expect, it } from 'vitest';
import { buildRGBA, colorRamp, interpolateField, lngDelta, rampFor, type FieldPoint } from './render';
import { LAND_RAMP, rampGradient, SEA_RAMP } from '@/lib/temperatureRamps';

describe('colorRamp', () => {
  it('clamps below and above the ramp', () => {
    expect(colorRamp(-100)).toEqual([0, 0, 110]); // navy (cold)
    expect(colorRamp(100)).toEqual([140, 0, 0]); // deep red (hot)
  });
  it('interpolates between stops', () => {
    const c = colorRamp(10); // between 8.6 and 10.8 → cyan (low R, high B/G)
    expect(c[2]).toBeGreaterThan(200);
    expect(c[0]).toBeLessThan(60);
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

describe('per-domain colour scales (#113)', () => {
  it('land uses its own −40…45 °C scale; sea keeps BlueWhiteRed', () => {
    expect(rampFor('ocean')).toBe(SEA_RAMP);
    expect(rampFor('land')).toBe(LAND_RAMP);
    expect(LAND_RAMP[0][0]).toBe(-40);
    expect(LAND_RAMP[LAND_RAMP.length - 1][0]).toBe(45);
  });

  it('separates cold land temperatures the sea scale collapses to navy', () => {
    const sea = [-30, -10, -3].map((t) => colorRamp(t, SEA_RAMP));
    expect(new Set(sea.map(String)).size).toBe(1); // all clamped to the same navy
    const land = [-30, -10, -3].map((t) => colorRamp(t, LAND_RAMP));
    expect(new Set(land.map(String)).size).toBe(3);
  });

  it('buildRGBA paints with the ramp it is given', () => {
    const pts = [{ lng: 0, lat: 0, temp: -30 }];
    const sea = buildRGBA(pts, 2, 1, 255, 2, undefined, SEA_RAMP);
    const land = buildRGBA(pts, 2, 1, 255, 2, undefined, LAND_RAMP);
    expect([...sea.slice(0, 3)]).toEqual([0, 0, 110]);
    expect([...land.slice(0, 3)]).toEqual(colorRamp(-30, LAND_RAMP));
  });

  it('rampGradient spans 0–100% from coldest to hottest', () => {
    const g = rampGradient(LAND_RAMP);
    expect(g.startsWith('linear-gradient(to right, rgb(110,0,130) 0.0%')).toBe(true);
    expect(g.endsWith('rgb(110,0,20) 100.0%)')).toBe(true);
  });
});
