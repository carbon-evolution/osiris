/**
 * OSIRIS — gridded temperature sources (#115).
 *
 * Dense, already-gridded products are drawn directly instead of being IDW-interpolated
 * from a sparse point grid:
 *  - NOAA Coral Reef Watch CoralTemp: daily global SST, 5 km, CoastWatch ERDDAP (CSV).
 *  - NOAA OISST v2.1: daily global SST, 0.25°, CoastWatch ERDDAP (CSV).
 *  - NASA MODIS Aqua L3 land surface temperature, 8-day, day: GIBS WMS image decoded
 *    to °C exactly through GIBS's published colormap (each colour is one 0.6 K bin).
 * The parsing/decoding/sampling below is pure and unit-tested; the fetchers are thin.
 */
import sharp from 'sharp';

/** North-up equirectangular grid: row 0 is `top`, column 0 is `left`; NaN = no data. */
export interface Raster {
  w: number;
  h: number;
  top: number; // latitude of row 0's centre
  left: number; // longitude of column 0's centre
  res: number; // degrees per cell
  temps: Float32Array;
}

export function emptyRaster(w: number, h: number, top: number, left: number, res: number): Raster {
  return { w, h, top, left, res, temps: new Float32Array(w * h).fill(NaN) };
}

/**
 * Parse ERDDAP `.csv0` griddap output (no header) into `r`. The last three columns are
 * latitude, longitude, value; values outside [min, max] °C (and NaN) are left as no-data.
 */
export function fillFromErddapCsv(r: Raster, text: string, min = -5, max = 45): number {
  let n = 0;
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end);
    start = end + 1;
    const c3 = line.lastIndexOf(',');
    const c2 = line.lastIndexOf(',', c3 - 1);
    const c1 = line.lastIndexOf(',', c2 - 1);
    if (c1 < 0) continue;
    const v = Number(line.slice(c3 + 1));
    if (!Number.isFinite(v) || v < min || v > max) continue;
    const lat = Number(line.slice(c1 + 1, c2));
    const lng = Number(line.slice(c2 + 1, c3));
    const row = Math.round((r.top - lat) / r.res);
    const col = Math.round((lng - r.left) / r.res);
    if (row < 0 || row >= r.h || col < 0 || col >= r.w) continue;
    r.temps[row * r.w + col] = v;
    n++;
  }
  return n;
}

/** GIBS colormap XML → map of packed RGB (r<<16|g<<8|b) → bin-centre temperature in °C. */
export function parseGibsColormap(xml: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const m of xml.matchAll(/<ColorMapEntry\b([^>]*)\/?>/g)) {
    const attrs = m[1];
    if (/nodata="true"/.test(attrs)) continue;
    const rgb = /rgb="(\d+),(\d+),(\d+)"/.exec(attrs);
    const val = /value="\[([-\d.]+),([-\d.]+)\)"/.exec(attrs);
    if (!rgb || !val) continue;
    const lo = Number(val[1]);
    const hi = Number(val[2]);
    if (hi - lo > 5) continue; // open-ended catch-all bins (e.g. 0–200 K, 350–652 K)
    out.set((+rgb[1] << 16) | (+rgb[2] << 8) | +rgb[3], (lo + hi) / 2 - 273.15);
  }
  return out;
}

/** Decode an RGBA image (from a GIBS colormapped layer) into `r` via `cmap`. */
export function decodeColormapped(r: Raster, rgba: Uint8Array | Buffer, cmap: Map<number, number>): number {
  let n = 0;
  for (let i = 0; i < r.w * r.h; i++) {
    const o = i * 4;
    if (rgba[o + 3] === 0) continue;
    const t = cmap.get((rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2]);
    if (t !== undefined) {
      r.temps[i] = t;
      n++;
    }
  }
  return n;
}

/**
 * Grow valid cells into no-data neighbours for `passes` rounds (mean of valid
 * 4-neighbours). Closes the thin seams between a product's own coastline and OSIRIS's
 * 50 m coastline, without inventing values far from real data.
 */
export function dilate(r: Raster, passes: number): void {
  const { w, h } = r;
  for (let p = 0; p < passes; p++) {
    const src = r.temps.slice();
    let changed = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!Number.isNaN(src[i])) continue;
        let sum = 0;
        let k = 0;
        const add = (j: number) => {
          const v = src[j];
          if (!Number.isNaN(v)) {
            sum += v;
            k++;
          }
        };
        add(y * w + ((x + w - 1) % w)); // wraps at the antimeridian
        add(y * w + ((x + 1) % w));
        if (y > 0) add(i - w);
        if (y < h - 1) add(i + w);
        if (k) {
          r.temps[i] = sum / k;
          changed++;
        }
      }
    }
    if (!changed) return;
  }
}

/** Bilinear sample at (lat, lng), using only valid corners; NaN when none is valid. */
export function sampleRaster(r: Raster, lat: number, lng: number): number {
  const fy = (r.top - lat) / r.res;
  let fx = (lng - r.left) / r.res;
  fx = ((fx % r.w) + r.w) % r.w;
  const y0 = Math.floor(fy);
  const x0 = Math.floor(fx);
  const ty = fy - y0;
  const tx = fx - x0;
  let sum = 0;
  let wsum = 0;
  for (const [dy, wy] of [
    [0, 1 - ty],
    [1, ty],
  ] as const) {
    const y = y0 + dy;
    if (y < 0 || y >= r.h) continue;
    for (const [dx, wx] of [
      [0, 1 - tx],
      [1, tx],
    ] as const) {
      const v = r.temps[y * r.w + ((x0 + dx) % r.w)];
      const wgt = wy * wx;
      if (!Number.isNaN(v) && wgt > 0) {
        sum += v * wgt;
        wsum += wgt;
      }
    }
  }
  if (wsum > 0) return sum / wsum;
  // exactly on a valid cell with zero-weight neighbours
  const yi = Math.round(fy);
  const xi = Math.round(fx) % r.w;
  return yi >= 0 && yi < r.h ? r.temps[yi * r.w + xi] : NaN;
}

// ── Fetchers ────────────────────────────────────────────────────────

const UA = { 'User-Agent': 'OSIRIS/4.2 (github.com/carbon-evolution/osiris)' };
const RES = 0.5; // 720×360 cells: ~4 s / 11 MB of CSV; detail well beyond the old 5° grid

async function erddapGrid(url: string, top: number, left: number, timeoutMs: number): Promise<Raster> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: UA });
  if (!res.ok) throw new Error(`ERDDAP ${res.status}`);
  const r = emptyRaster(720, 360, top, left, RES);
  const n = fillFromErddapCsv(r, await res.text());
  if (n < 50_000) throw new Error(`ERDDAP grid too sparse (${n} cells)`);
  dilate(r, 3);
  return r;
}

/** NOAA Coral Reef Watch CoralTemp (5 km, daily), strided to 0.5°. */
export function fetchCoralTemp(): Promise<Raster> {
  const q = 'analysed_sst[(last)][(89.975):10:(-89.975)][(-179.975):10:(179.975)]';
  return erddapGrid(
    `https://coastwatch.noaa.gov/erddap/griddap/noaacrwsstDaily.csv0?${encodeURIComponent(q)}`,
    89.975,
    -179.975,
    60_000,
  );
}

/** NOAA OISST v2.1 (0.25°, daily), strided to 0.5°. */
export function fetchOisst(): Promise<Raster> {
  const q = 'sst[(last)][(0.0)][(89.875):2:(-89.875)][(-179.875):2:(179.875)]';
  return erddapGrid(
    `https://coastwatch.pfeg.noaa.gov/erddap/griddap/ncdcOisst21Agg_LonPM180.csv0?${encodeURIComponent(q)}`,
    89.875,
    -179.875,
    30_000,
  );
}

const LST_LAYER = 'MODIS_Aqua_L3_Land_Surface_Temp_8Day_Day';
const LST_COLORMAP = 'https://gibs.earthdata.nasa.gov/colormaps/v1.3/MODIS_Land_Surface_Temp.xml';
let lstCmap: Promise<Map<number, number>> | null = null;

/** NASA MODIS Aqua land surface temperature (8-day composite, day), 0.25°, latest. */
export async function fetchModisLst(): Promise<Raster> {
  if (!lstCmap) {
    lstCmap = fetch(LST_COLORMAP, { signal: AbortSignal.timeout(20_000), headers: UA })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`GIBS colormap ${r.status}`))))
      .then(parseGibsColormap);
    lstCmap.catch(() => (lstCmap = null));
  }
  const cmap = await lstCmap;
  const w = 1440;
  const h = 720;
  const url =
    'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0' +
    `&LAYERS=${LST_LAYER}&STYLES=&FORMAT=image/png&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=${w}&HEIGHT=${h}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(45_000), headers: UA });
  if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) {
    throw new Error(`GIBS WMS ${res.status}`);
  }
  const rgba = await sharp(Buffer.from(await res.arrayBuffer())).ensureAlpha().raw().toBuffer();
  const r = emptyRaster(w, h, 90 - 0.125, -180 + 0.125, 0.25);
  const n = decodeColormapped(r, rgba, cmap);
  if (n < 50_000) throw new Error(`MODIS LST too sparse (${n} cells)`);
  dilate(r, 2);
  return r;
}
