/**
 * OSIRIS — temperature colour scales, shared by the server field renderer
 * (api/temperature/field/render.ts) and the map legend (components/TempLegend.tsx),
 * so the legend always matches what is painted.
 */

export type RampStop = [number, [number, number, number]];
export type Ramp = readonly RampStop[];

/**
 * Sea: NOAA ERDDAP `BlueWhiteRed`, the palette the OISST layer is server-rendered with,
 * keyed −2…40 °C (white ~19 °C) so the Open-Meteo sea field matches the OISST layer.
 */
export const SEA_RAMP: Ramp = [
  [-2, [0, 0, 110]],
  [1, [0, 0, 137]],
  [4, [0, 0, 191]],
  [7, [0, 32, 236]],
  [10, [0, 111, 255]],
  [13, [19, 213, 255]],
  [16, [92, 249, 255]],
  [19, [209, 255, 255]],
  [22, [255, 255, 183]],
  [25, [255, 243, 78]],
  [28, [255, 203, 0]],
  [31, [255, 91, 0]],
  [34, [227, 23, 0]],
  [37, [181, 0, 0]],
  [40, [140, 0, 0]],
];

/**
 * Land: air temperature spans far more than the sea (Siberian winter to desert summer),
 * so it gets −40…45 °C with a purple → blue → cyan → green → yellow → red sequence.
 * Each 10 °C band reads as a different hue, so a −30 °C Siberia, a 4 °C Europe and a
 * 25 °C Sahel are told apart instead of all sharing the sea scale's "below 0" navy (#113).
 */
export const LAND_RAMP: Ramp = [
  [-40, [110, 0, 130]],
  [-30, [80, 20, 170]],
  [-20, [40, 60, 205]],
  [-10, [40, 130, 230]],
  [0, [120, 200, 240]],
  [5, [100, 210, 180]],
  [10, [110, 200, 90]],
  [15, [190, 220, 70]],
  [20, [250, 225, 60]],
  [25, [250, 175, 40]],
  [30, [240, 110, 30]],
  [35, [215, 45, 30]],
  [40, [160, 10, 30]],
  [45, [110, 0, 20]],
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
