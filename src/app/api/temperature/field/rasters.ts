/**
 * OSIRIS — gridded temperature sources (#115).
 *
 * Dense, already-gridded products are drawn directly instead of being IDW-interpolated
 * from a sparse point grid:
 *  - NOAA Coral Reef Watch CoralTemp: daily global SST, 5 km, NOAA PIFSC or PacIOOS ERDDAP (CSV).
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

/**
 * Decode an RGBA image (from a GIBS colormapped layer) into `r` via `cmap`. Cells that
 * already hold a value are kept, so composites can be stacked best-first (#117).
 */
export function decodeColormapped(r: Raster, rgba: Uint8Array | Buffer, cmap: Map<number, number>): number {
  let n = 0;
  for (let i = 0; i < r.w * r.h; i++) {
    const o = i * 4;
    if (rgba[o + 3] === 0 || !Number.isNaN(r.temps[i])) continue;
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

/**
 * NaN-aware separable Gaussian smoothing (normalised convolution): each valid cell
 * becomes the weighted mean of the valid cells around it; no-data cells stay no-data,
 * so gaps neither spread nor bleed in. Removes pixel speckle so the gradient reads
 * smoothly (#117). Wraps in longitude.
 */
export function smooth(r: Raster, sigma: number): void {
  if (sigma <= 0) return;
  const rad = Math.ceil(sigma * 2.5);
  const k = Array.from({ length: 2 * rad + 1 }, (_, i) => Math.exp(-((i - rad) ** 2) / (2 * sigma * sigma)));
  const { w, h } = r;
  const src = r.temps;
  const valid = (v: number) => !Number.isNaN(v);
  // horizontal pass: values and weights
  const hv = new Float32Array(w * h);
  const hw = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sv = 0;
      let sw = 0;
      for (let d = -rad; d <= rad; d++) {
        const v = src[y * w + ((x + d + w) % w)];
        if (valid(v)) {
          sv += v * k[d + rad];
          sw += k[d + rad];
        }
      }
      hv[y * w + x] = sv;
      hw[y * w + x] = sw;
    }
  }
  // vertical pass on the partial sums, then normalise
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!valid(src[i])) {
        out[i] = NaN;
        continue;
      }
      let sv = 0;
      let sw = 0;
      for (let d = -rad; d <= rad; d++) {
        const yy = y + d;
        if (yy < 0 || yy >= h) continue;
        sv += hv[yy * w + x] * k[d + rad];
        sw += hw[yy * w + x] * k[d + rad];
      }
      out[i] = sw > 0 ? sv / sw : src[i];
    }
  }
  r.temps = out;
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
const RES = 0.5; // 720×360 cells: 11 MB of CSV, 5 to 60 s; detail well beyond the old 5° grid

async function erddapGrid(url: string, top: number, left: number, timeoutMs: number): Promise<Raster> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: UA });
  if (!res.ok) throw new Error(`ERDDAP ${res.status}`);
  const r = emptyRaster(720, 360, top, left, RES);
  const n = fillFromErddapCsv(r, await res.text());
  if (n < 50_000) throw new Error(`ERDDAP grid too sparse (${n} cells)`);
  dilate(r, 3);
  smooth(r, 0.8);
  return r;
}

/**
 * Public ERDDAP servers that publish the same CoralTemp grid, in the order to try them.
 * `left` is the first longitude: one server counts 0 to 360, the other -180 to 180.
 */
const CORALTEMP_SERVERS = [
  { url: 'https://oceanwatch.pifsc.noaa.gov/erddap/griddap/CRW_sst_v3_1', variable: 'analysed_sst', left: 0.025, right: 359.975 },
  { url: 'https://pae-paha.pacioos.hawaii.edu/erddap/griddap/dhw_5km', variable: 'CRW_SST', left: -179.975, right: 179.975 },
];

/** ERDDAP time selector: a past day (both SST products are stamped 12:00 UTC), or the latest. */
const erddapTime = (date?: string) => (date ? `(${date}T12:00:00Z)` : '(last)');

/** NOAA Coral Reef Watch CoralTemp (5 km, daily), strided to 0.5°. Throws when no server has it. */
export async function fetchCoralTemp(date?: string): Promise<Raster> {
  let lastError: unknown;
  for (const { url, variable, left, right } of CORALTEMP_SERVERS) {
    const q = `${variable}[${erddapTime(date)}][(89.975):10:(-89.975)][(${left}):10:(${right})]`;
    try {
      return await erddapGrid(`${url}.csv0?${encodeURIComponent(q)}`, 89.975, left, 90_000);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/** NOAA OISST v2.1 (0.25°, daily), strided to 0.5°. */
export function fetchOisst(date?: string): Promise<Raster> {
  const q = `sst[${erddapTime(date)}][(0.0)][(89.875):2:(-89.875)][(-179.875):2:(179.875)]`;
  return erddapGrid(
    `https://coastwatch.pfeg.noaa.gov/erddap/griddap/ncdcOisst21Agg_LonPM180.csv0?${encodeURIComponent(q)}`,
    89.875,
    -179.875,
    30_000,
  );
}

/**
 * GIBS daytime LST composites that share the MODIS_Land_Surface_Temp colormap, best
 * first. Cloud that persists all 8 days leaves holes in one composite (Amazon, Borneo,
 * Sri Lanka); the next one fills them (#117). Measured on a 0.125° grid: Aqua 8-day
 * alone covered 36 % of an Amazon box; with the rest stacked, 100 %.
 */
export const LST_LAYERS = [
  'MODIS_Aqua_L3_Land_Surface_Temp_8Day_Day',
  'MODIS_Terra_L3_Land_Surface_Temp_8Day_Day',
  'VIIRS_NOAA20_L3_Land_Surface_Temp_8Day_Day',
  'MODIS_Aqua_L3_Land_Surface_Temp_Monthly_Day',
  'MODIS_Terra_L3_Land_Surface_Temp_Monthly_Day',
] as const;
const LST_COLORMAP = 'https://gibs.earthdata.nasa.gov/colormaps/v1.3/MODIS_Land_Surface_Temp.xml';
const LST_W = 2880; // 0.125°
const LST_H = 1440;
let lstCmap: Promise<Map<number, number>> | null = null;

async function gibsWorld(layer: string, date?: string): Promise<Buffer | null> {
  const url =
    'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0' +
    `&LAYERS=${layer}&STYLES=&FORMAT=image/png&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=${LST_W}&HEIGHT=${LST_H}${date ? `&TIME=${date}` : ''}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000), headers: UA });
    if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) return null;
    return await sharp(Buffer.from(await res.arrayBuffer())).ensureAlpha().raw().toBuffer();
  } catch {
    return null;
  }
}

/**
 * NASA daytime land surface temperature, 0.125°: the latest MODIS Aqua 8-day composite,
 * its cloud gaps filled from the other composites in LST_LAYERS order, slivers closed
 * by a short dilation, then lightly smoothed. Areas with no daytime data in any of
 * them (polar night) stay empty.
 */
export async function fetchModisLst(date?: string): Promise<Raster> {
  if (!lstCmap) {
    lstCmap = fetch(LST_COLORMAP, { signal: AbortSignal.timeout(20_000), headers: UA })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`GIBS colormap ${r.status}`))))
      .then(parseGibsColormap);
    lstCmap.catch(() => (lstCmap = null));
  }
  const [cmap, ...images] = await Promise.all([lstCmap, ...LST_LAYERS.map((layer) => gibsWorld(layer, date))]);
  const r = emptyRaster(LST_W, LST_H, 90 - 180 / LST_H / 2, -180 + 360 / LST_W / 2, 360 / LST_W);
  if (!images[0]) throw new Error('GIBS WMS: latest MODIS Aqua 8-day LST unavailable');
  let n = 0;
  for (const img of images) if (img) n += decodeColormapped(r, img, cmap);
  if (n < 200_000) throw new Error(`MODIS LST too sparse (${n} cells)`);
  dilate(r, 4);
  smooth(r, 1.2);
  return r;
}
