import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { clampStep } from '../route';
import { renderFieldGeo } from '../field/route';
import { equirectToMercatorWorld } from '../field/mercator';
import { resolveSource } from '../field/sources';
import type { Domain } from '../field/render';
import { hasDay } from '@/lib/temperatureDates';
import { createLruCache, createSingleFlight } from '../fetching';
import { logRouteError } from '@/lib/errors';

export const dynamic = 'force-dynamic';

/**
 * OSIRIS — temperature field as EPSG:3857 XYZ raster tiles.
 *
 * MapLibre's globe mis-registers `image` sources (the equirectangular field landed
 * ~17° too far north). Serving the field as Web-Mercator raster tiles — the same path
 * NASA GIBS uses — goes through MapLibre's correct projection and lines up with the
 * basemap. The field is rendered once to a full Web-Mercator world square (cached to
 * disk + memory), then each tile is an exact power-of-two crop of that square.
 *
 * URL: /api/temperature/fieldtile?domain=ocean&source=open-meteo&z={z}&x={x}&y={y}
 * `&date=YYYY-MM-DD` draws a past day instead of the latest (#153, see lib/temperatureDates.ts).
 * `&check=1` starts drawing if needed and answers at once: 200 ready, 202 still drawing, 502 failed.
 */

const MERC = 4096; // Web-Mercator world square (2^12 → exact crops through z=12)
const TILE = 256;
const TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_DIR = path.join(process.cwd(), '.cache');
const PNG = { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=600, stale-while-revalidate=3600' };

// One raster is MERC × MERC × 4 bytes = 67 MB. Four is one per temperature layer on the map;
// anything else is read back from disk (#130).
const MEM_RASTERS = 4;
const memCache = createLruCache<{ buf: Buffer; t: number }>(MEM_RASTERS);
// One world render per key at a time; a failed render (upstream down, partial grid) is
// remembered for 2 min so every tile on screen doesn't re-fetch it (#109).
const renderFlight = createSingleFlight<Buffer>(2 * 60 * 1000);

/** Past days kept on disk (about 2 MB each); the ones drawn longest ago go first. */
const MAX_PAST_FILES = 60;
const PAST_PREFIX = 'temperature-past-';
// Each source draws one past day at a time: a drawing needs well over 100 MB while it is made.
const pastQueue = new Map<string, Promise<unknown>>();
let pastWaiting = 0;
const MAX_PAST_WAITING = 8;

function drawPast<T>(source: string, fn: () => Promise<T>): Promise<T> {
  if (pastWaiting >= MAX_PAST_WAITING) return Promise.reject(new Error('too many past days waiting to be drawn'));
  pastWaiting++;
  const turn = (pastQueue.get(source) ?? Promise.resolve()).then(fn).finally(() => { pastWaiting--; });
  pastQueue.set(source, turn.catch(() => {}));
  return turn;
}

async function prunePast(): Promise<void> {
  const names = (await fs.readdir(CACHE_DIR)).filter((n) => n.startsWith(PAST_PREFIX));
  if (names.length <= MAX_PAST_FILES) return;
  const files = await Promise.all(names.map(async (n) => ({ n, t: (await fs.stat(path.join(CACHE_DIR, n))).mtimeMs })));
  files.sort((a, b) => b.t - a.t);
  await Promise.all(files.slice(MAX_PAST_FILES).map(({ n }) => fs.rm(path.join(CACHE_DIR, n), { force: true })));
}

function mercFile(domain: Domain, source: string, step: number, date?: string): string {
  if (date) return path.join(CACHE_DIR, `${PAST_PREFIX}v1-${domain}-${source}-${step}-${date}.png`);
  return path.join(CACHE_DIR, `temperature-merc-v6-${domain}-${source}-${step}.png` /* v4: gridded sources + palettes (#115); older may hold partial grids (#109) */);
}

/** Get the Web-Mercator world raster (RGBA, MERC×MERC) — memory cache → disk → render. */
async function mercatorWorld(domain: Domain, source: string, step: number, date?: string): Promise<Buffer> {
  const key = `${domain}-${source}-${step}${date ? `-${date}` : ''}`;
  const ttlMs = date ? Infinity : TTL_MS; // a past day does not change
  const hit = memCache.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.buf;

  const file = mercFile(domain, source, step, date);
  try {
    const stat = await fs.stat(file);
    if (Date.now() - stat.mtimeMs < ttlMs) {
      const raw = await sharp(await fs.readFile(file)).ensureAlpha().raw().toBuffer();
      memCache.set(key, { buf: raw, t: stat.mtimeMs });
      return raw;
    }
  } catch {
    /* not cached */
  }

  const draw = () => renderWorld(key, domain, source, step, file, date);
  return renderFlight(key, date ? () => drawPast(source, draw) : draw);
}

async function renderWorld(key: string, domain: Domain, source: string, step: number, file: string, date?: string): Promise<Buffer> {
  // Render the equirectangular field, then reproject to a Web-Mercator world square.
  const geoPng = await renderFieldGeo(domain, source, step, date);
  const { data, info } = await sharp(geoPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const merc = equirectToMercatorWorld(data, info.width, info.height, MERC);
  memCache.set(key, { buf: merc, t: Date.now() });
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(file, await sharp(merc, { raw: { width: MERC, height: MERC, channels: 4 } }).png().toBuffer());
    if (date) await prunePast();
  } catch {
    /* best-effort */
  }
  return merc;
}

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const step = clampStep(p.get('step'));
  const domain: Domain = p.get('domain') === 'land' ? 'land' : 'ocean';
  const source = resolveSource(domain, p.get('source'));
  const date = p.get('date') || undefined;
  if (date && !hasDay(source, date)) return new Response('no data for this date', { status: 404 });
  if (p.get('check') === '1') {
    const state = await Promise.race([
      mercatorWorld(domain, source, step, date).then(() => 200, () => 502),
      new Promise<number>((r) => setTimeout(r, 1000, 202)),
    ]);
    return new Response(null, { status: state, headers: { 'Cache-Control': 'no-store' } });
  }
  const z = Number(p.get('z'));
  const x = Number(p.get('x'));
  const y = Number(p.get('y'));

  if (!Number.isInteger(z) || z < 0 || z > 12 || !Number.isInteger(x) || !Number.isInteger(y)) {
    return new Response('bad tile request', { status: 400 });
  }
  const n = 1 << z;
  if (x < 0 || x >= n || y < 0 || y >= n) return new Response('tile out of range', { status: 400 });

  try {
    const world = await mercatorWorld(domain, source, step, date);
    const size = MERC >> z; // exact: MERC is a power of two
    const tile = await sharp(world, { raw: { width: MERC, height: MERC, channels: 4 } })
      .extract({ left: x * size, top: y * size, width: size, height: size })
      .resize(TILE, TILE, { kernel: sharp.kernel.cubic })
      .png()
      .toBuffer();
    return new Response(new Uint8Array(tile), { headers: PNG });
  } catch (error) {
    logRouteError('Temperature field tile', error);
    return new Response('tile unavailable', { status: 500 });
  }
}
