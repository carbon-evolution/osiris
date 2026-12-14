/**
 * OSIRIS — equirectangular → Web-Mercator world reprojection.
 *
 * The temperature fields are rendered equirectangular (rows uniform in latitude,
 * ±LAT_TOP°). MapLibre's globe places `image` sources ambiguously, which pushed the
 * fields ~17° poleward. Serving the field instead as EPSG:3857 XYZ raster tiles goes
 * through MapLibre's native (correct) projection path — the same one NASA GIBS uses,
 * which registers perfectly on the globe. This turns the equirectangular raster into
 * a full Web-Mercator world square, from which the tile route crops power-of-two tiles.
 */

import { invMercatorLat, LAT_BOT, LAT_TOP } from './render';

const PI = Math.PI;

/**
 * Reproject an equirectangular RGBA raster — lng [-180,180), lat [LAT_TOP..LAT_BOT]
 * uniform in latitude — into a full Web-Mercator world square (`size`×`size`, lat
 * ±85.0511°, linear in mercator-Y). Rows outside the source's latitude band stay
 * transparent. Columns map 1:1 in longitude (both span the full ±180°).
 */
export function equirectToMercatorWorld(src: Buffer, srcW: number, srcH: number, size: number): Buffer {
  const out = Buffer.alloc(size * size * 4); // zero-filled → transparent
  const latSpan = LAT_TOP - LAT_BOT;
  for (let ty = 0; ty < size; ty++) {
    const v = (ty + 0.5) / size; // 0 (north/top) → 1 (south/bottom)
    const lat = invMercatorLat(PI - v * 2 * PI); // mercatorY π..-π → latitude
    if (lat > LAT_TOP || lat < LAT_BOT) continue; // beyond source band → transparent
    // Bilinear between source pixel centres (#117): nearest-neighbour turned every
    // source cell into a visible block once the world square is cropped into tiles.
    let fy = ((LAT_TOP - lat) / latSpan) * srcH - 0.5;
    if (fy < 0) fy = 0;
    else if (fy > srcH - 1) fy = srcH - 1;
    const y0 = Math.floor(fy);
    const y1 = Math.min(y0 + 1, srcH - 1);
    const wy = fy - y0;
    const outRow = ty * size * 4;
    for (let tx = 0; tx < size; tx++) {
      const fx = ((tx + 0.5) / size) * srcW - 0.5; // longitude 1:1, wraps at ±180°
      const xf = Math.floor(fx);
      const wx = fx - xf;
      const x0 = (xf + srcW) % srcW;
      const x1 = (xf + 1 + srcW) % srcW;
      bilerp(src, srcW, x0, x1, y0, y1, wx, wy, out, outRow + tx * 4);
    }
  }
  return out;
}

/**
 * Alpha-weighted bilinear blend of four RGBA pixels into out[o..o+3]: colour is averaged
 * over opaque neighbours only (no dark fringe from transparent ones); alpha is the plain
 * bilinear alpha, which anti-aliases the coastline.
 */
function bilerp(
  src: Buffer,
  w: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  wx: number,
  wy: number,
  out: Buffer,
  o: number,
): void {
  const i00 = (y0 * w + x0) * 4;
  const i10 = (y0 * w + x1) * 4;
  const i01 = (y1 * w + x0) * 4;
  const i11 = (y1 * w + x1) * 4;
  const w00 = (1 - wx) * (1 - wy) * src[i00 + 3];
  const w10 = wx * (1 - wy) * src[i10 + 3];
  const w01 = (1 - wx) * wy * src[i01 + 3];
  const w11 = wx * wy * src[i11 + 3];
  const wa = w00 + w10 + w01 + w11; // = bilinear alpha × 1
  if (wa <= 0) return;
  for (let c = 0; c < 3; c++) {
    out[o + c] = Math.round((src[i00 + c] * w00 + src[i10 + c] * w10 + src[i01 + c] * w01 + src[i11 + c] * w11) / wa);
  }
  out[o + 3] = Math.round(wa);
}
