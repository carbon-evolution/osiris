/**
 * OSIRIS — temperature colour scales, shared by the server field renderer
 * (api/temperature/field/render.ts) and the map legend (components/TempLegend.tsx),
 * so the legend always matches what is painted.
 */

export type RampStop = [number, [number, number, number]];
export type Ramp = readonly RampStop[];

/**
 * Sea: a spectral scale in the style of ESA CCI SST maps (#115): violet-blue polar
 * water → teal → green → pale yellow at ~18 °C → orange → red → deep crimson in the
 * warm pool, −2…32 °C (ocean SST rarely leaves that range).
 */
export const SEA_RAMP: Ramp = [
  [-2, [94, 79, 162]],
  [2, [50, 136, 189]],
  [6, [102, 194, 165]],
  [10, [171, 221, 164]],
  [14, [230, 245, 152]],
  [18, [255, 255, 191]],
  [21, [254, 224, 139]],
  [24, [253, 174, 97]],
  [27, [244, 109, 67]],
  [29, [213, 62, 79]],
  [32, [158, 1, 66]],
];

/**
 * Land: in the style of the UDEL / NCAR climate maps (#115): blues below freezing, a
 * pale break at 0 °C, then yellow → orange → brown as it warms. −40…50 °C covers both
 * air temperature (Open-Meteo) and daytime ground temperature (MODIS), which runs hot.
 */
export const LAND_RAMP: Ramp = [
  [-40, [5, 20, 60]],
  [-30, [8, 48, 107]],
  [-20, [33, 113, 181]],
  [-10, [107, 174, 214]],
  [-2, [222, 235, 247]],
  [2, [255, 247, 188]],
  [8, [254, 220, 110]],
  [14, [250, 180, 60]],
  [20, [240, 130, 30]],
  [26, [210, 85, 20]],
  [32, [165, 50, 15]],
  [40, [120, 25, 10]],
  [50, [80, 10, 5]],
];

/** Map a temperature (°C) to RGB on `ramp`, linear between stops, clamped at the ends. */
export function rampColor(t: number, ramp: Ramp): [number, number, number] {
  if (t <= ramp[0][0]) return [...ramp[0][1]];
  const last = ramp[ramp.length - 1];
  if (t >= last[0]) return [...last[1]];
  for (let i = 0; i < ramp.length - 1; i++) {
    const [t0, c0] = ramp[i];
    const [t1, c1] = ramp[i + 1];
    if (t >= t0 && t <= t1) {
      const f = (t - t0) / (t1 - t0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return [...last[1]];
}

/** CSS linear-gradient for a ramp (left = coldest), positioned by temperature. */
export function rampGradient(ramp: Ramp): string {
  const min = ramp[0][0];
  const span = ramp[ramp.length - 1][0] - min;
  return `linear-gradient(to right, ${ramp
    .map(([t, [r, g, b]]) => `rgb(${r},${g},${b}) ${(((t - min) / span) * 100).toFixed(1)}%`)
    .join(', ')})`;
}
