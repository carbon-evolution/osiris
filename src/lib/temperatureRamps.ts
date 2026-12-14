/**
 * OSIRIS — temperature colour scales, shared by the server field renderer
 * (api/temperature/field/render.ts) and the map legend (components/TempLegend.tsx),
 * so the legend always matches what is painted.
 */

export type RampStop = [number, [number, number, number]];
export type Ramp = readonly RampStop[];

/**
 * Sea: the same colour family as land (#119), so both layers read as one map: blues
 * for cold water, a pale band, then yellow → gold → orange → red → crimson → maroon.
 * Ocean SST spans much less than land, and the tropics only ~24–31 °C, so the warm
 * stops sit 1.5–2 °C apart: the warm pool, the tropics and the subtropics each get
 * their own colour instead of one crimson band. −2…33 °C.
 */
export const SEA_RAMP: Ramp = [
  [-2, [8, 48, 107]],
  [3, [33, 113, 181]],
  [8, [107, 174, 214]],
  [12, [198, 219, 239]],
  [15, [255, 250, 205]],
  [18, [255, 237, 140]],
  [21, [254, 217, 80]],
  [23, [254, 178, 50]],
  [25, [252, 134, 40]],
  [27, [240, 80, 35]],
  [28.5, [214, 30, 40]],
  [30, [165, 0, 50]],
  [31.5, [105, 0, 45]],
  [33, [45, 0, 25]],
];

/**
 * Land: blues below freezing (UDEL / NCAR climate-map style), a pale break at 0 °C, then
 * a warm side that keeps changing hue every few degrees, as NASA's LST maps do: pale
 * yellow → yellow → gold → orange → red → crimson → maroon → near-black (#117). The
 * earlier brown-only warm end made everything above ~25 °C look alike. −40…50 °C covers
 * air temperature (Open-Meteo) and daytime ground temperature (MODIS), which runs hot.
 */
export const LAND_RAMP: Ramp = [
  [-40, [5, 20, 60]],
  [-30, [8, 48, 107]],
  [-20, [33, 113, 181]],
  [-10, [107, 174, 214]],
  [-2, [222, 235, 247]],
  [2, [255, 250, 205]],
  [8, [255, 237, 140]],
  [14, [254, 217, 80]],
  [20, [254, 178, 50]],
  [25, [252, 134, 40]],
  [30, [240, 80, 35]],
  [35, [214, 30, 40]],
  [40, [165, 0, 50]],
  [45, [105, 0, 45]],
  [50, [45, 0, 25]],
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
