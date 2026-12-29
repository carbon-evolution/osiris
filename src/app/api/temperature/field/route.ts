import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { clampStep } from '../route';
import { landMask } from './mask';
import { buildRGBA, colorRamp, domainAlpha, LAT_BOT, LAT_TOP, mercatorRowLats, rampFor, type Domain } from './render';
import { sampleRaster, type Raster } from './rasters';
import { getDomainPoints, getDomainRaster, isRasterSource, rasterFallback, resolveSource } from './sources';
import { logRouteError } from '@/lib/errors';

export const dynamic = 'force-dynamic';

/**
 * OSIRIS — Smooth temperature field (PNG), per domain + source.
 *
 * `?domain=ocean|land` selects the field; `?source=<id>` selects the data provider
 * (see ./sources.ts — e.g. open-meteo, noaa-oisst). The field is IDW-interpolated
 * from that source's points, blurred, and clipped to its side of the coastline via
 * the land mask, so sea/land are separate gradients with a clean coastline clip.
 * Cached to disk per domain+source+step.
 */

const INTERP_W = 360; // interpolation grid (1°)
const INTERP_H = 160;
const OUT_W = 1440; // output raster (0.25° — matches the coastline-clip mask)
const OUT_H = 640;
const BLUR = 6;
const TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_DIR = path.join(process.cwd(), '.cache');

type Proj = 'geo' | 'merc';

/**
 * Draw a gridded source (#115) straight onto the output raster: bilinear sample per
 * pixel, coloured by the domain's scale, hard-clipped to the 50 m coastline. No IDW and
 * no blur, so real structure (currents, eddies, deserts, mountain ranges) survives.
 * Pixels with no data within reach stay transparent.
 */
// Gridded sources render at 0.125° (twice the IDW output) so zoomed-in tiles stay smooth (#117).
const RASTER_W = 2880;
const RASTER_H = 1280;

async function renderRaster(r: Raster, domain: Domain, proj: Proj): Promise<Buffer> {
  const OUT_W = RASTER_W;
  const OUT_H = RASTER_H;
  const rowLat = proj === 'merc' ? mercatorRowLats(OUT_H, LAT_TOP) : undefined;
  const mask = await landMask(OUT_W, OUT_H, LAT_TOP, LAT_BOT, rowLat);
  const ramp = rampFor(domain);
  const wantLand = domain === 'land';
  const out = Buffer.alloc(OUT_W * OUT_H * 4);
  for (let y = 0; y < OUT_H; y++) {
    const lat = rowLat ? rowLat[y] : LAT_TOP - ((y + 0.5) / OUT_H) * (LAT_TOP - LAT_BOT);
    for (let x = 0; x < OUT_W; x++) {
      const i = y * OUT_W + x;
      if ((mask[i] === 1) !== wantLand) continue;
      const t = sampleRaster(r, lat, -180 + ((x + 0.5) / OUT_W) * 360);
      if (Number.isNaN(t)) continue;
      const [cr, cg, cb] = colorRamp(t, ramp);
      const o = i * 4;
      out[o] = cr;
      out[o + 1] = cg;
      out[o + 2] = cb;
      out[o + 3] = 235;
    }
  }
  return sharp(out, { raw: { width: OUT_W, height: OUT_H, channels: 4 } }).png().toBuffer();
}

function cacheFile(domain: Domain, source: string, step: number, proj: Proj): string {
  return path.join(CACHE_DIR, `temperature-field-v6-${domain}-${source}-${step}-${proj}.png` /* v6: sea uses the land colour family (#119) */);
}

function parseDomain(raw: string | null): Domain {
  return raw === 'land' ? 'land' : 'ocean';
}

async function readFresh(file: string): Promise<Buffer | null> {
  try {
    const stat = await fs.stat(file);
    if (Date.now() - stat.mtimeMs < TTL_MS) return await fs.readFile(file);
  } catch {
    /* not cached */
  }
  return null;
}

/**
 * Equirectangular (geographic) field PNG — the canonical render. The tile endpoint
 * (`../fieldtile`) reprojects this into a Web-Mercator world raster so the layer
 * registers correctly on the globe; this route serves it directly for debugging.
 */
export function renderFieldGeo(domain: Domain, source: string, step: number, date?: string): Promise<Buffer> {
  return render(domain, source, step, 'geo', date);
}

async function render(domain: Domain, source: string, step: number, proj: Proj, date?: string): Promise<Buffer> {
  // Gridded sources are drawn directly (#115). CoralTemp falls back to Open-Meteo.
  if (isRasterSource(source)) {
    try {
      return await renderRaster(await getDomainRaster(source, date), domain, proj);
    } catch (error) {
      // The fallback only knows today: never paint it as a past day (#153).
      const fallback = date ? undefined : rasterFallback(source);
      if (!fallback) throw error;
      console.warn(`[OSIRIS] temperature: ${source} unavailable, using ${fallback}:`, String(error));
      source = fallback;
    }
  }

  const points = await getDomainPoints(domain, source, step, date);

  // proj=merc spaces rows in Web-Mercator; proj=geo keeps linear latitude (geographic).
  const rowLatInterp = proj === 'merc' ? mercatorRowLats(INTERP_H, LAT_TOP) : undefined;
  const rowLatOut = proj === 'merc' ? mercatorRowLats(OUT_H, LAT_TOP) : undefined;

  // 1. Interpolate + color the WHOLE globe (no masking yet) so the blur mixes only
  //    valid colors — no black fringe bleeding in from off-domain pixels.
  const colorRgba = buildRGBA(points, INTERP_W, INTERP_H, 255, 2, rowLatInterp, rampFor(domain));

  // 2. Upscale + blur for a smooth gradient, then drop the (now-feathered) alpha.
  //    (Both INTERP and OUT are mercator-uniform over ±LAT_TOP, so a linear resize is exact.)
  const blurredRgb = await sharp(Buffer.from(colorRgba), { raw: { width: INTERP_W, height: INTERP_H, channels: 4 } })
    .resize(OUT_W, OUT_H, { kernel: sharp.kernel.cubic })
    .blur(BLUR)
    .removeAlpha()
    .raw()
    .toBuffer();

  // 3. Re-attach a HARD alpha clipped to the fine coastline at full output resolution,
  //    so the field ends exactly at the map's boundary (no coastal bleed).
  const hiMask = await landMask(OUT_W, OUT_H, LAT_TOP, LAT_BOT, rowLatOut);
  const alpha = domainAlpha(hiMask, domain, 235);
  return sharp(blurredRgb, { raw: { width: OUT_W, height: OUT_H, channels: 3 } })
    .joinChannel(Buffer.from(alpha), { raw: { width: OUT_W, height: OUT_H, channels: 1 } })
    .png()
    .toBuffer();
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const step = clampStep(url.searchParams.get('step'));
  const domain = parseDomain(url.searchParams.get('domain'));
  const source = resolveSource(domain, url.searchParams.get('source'));
  const proj: Proj = url.searchParams.get('proj') === 'merc' ? 'merc' : 'geo';
  const file = cacheFile(domain, source, step, proj);

  try {
    let png = await readFresh(file);
    if (!png) {
      png = await render(domain, source, step, proj);
      try {
        await fs.mkdir(CACHE_DIR, { recursive: true });
        await fs.writeFile(file, png);
      } catch {
        /* best-effort cache */
      }
    }
    return new Response(new Uint8Array(png), {
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=600, stale-while-revalidate=3600' },
    });
  } catch (error) {
    logRouteError('Temperature field render', error);
    return new Response('field unavailable', { status: 500 });
  }
}
