import { NextResponse } from 'next/server';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { openMeteoFetch } from '@/lib/openMeteoFetch';
import { buildGrid, chunk, classifyPoints, gibsTileUrl, utcDateString, type ClassifiedPoint, type LandFC } from './grid';
import { createCostLimiter, fetchWithRetry } from './fetching';
import { createGridServer } from './serve';
import { logRouteError } from '@/lib/errors';

export const dynamic = 'force-dynamic';

/**
 * OSIRIS — Global Temperature field.
 *
 * Combines ocean sea-surface temperature + land 2 m air temperature from
 * Open-Meteo (free, no API key) into a single cached GeoJSON grid, plus NASA
 * GIBS colorized raster tile templates for the broad backdrop. The grid is
 * cached to a local file first, then served — see CACHE_FILE.
 */

const GRID_STEP_DEFAULT = 5; // degrees — see design spec (free-tier budget)
const TTL_MS = 6 * 60 * 60 * 1000; // 6h
const BATCH = 100; // coords per Open-Meteo request
const CONCURRENCY = 2; // parallel Open-Meteo requests (6 drew HTTP 429s)
const INCOMPLETE_TTL_MS = 5 * 60 * 1000; // re-try a partial grid at most this often
// Open-Meteo free tier: each location costs 1, 600 per 60 s window (X-RateLimit-* headers).
// Both the forecast (land) and marine (ocean) calls draw from one budget, kept a bit
// under the limit. A full 5° grid (~2,400 points) therefore takes ~4-5 minutes to build.
const OM_BUDGET_PER_MIN = 540;
const omLimiter = createCostLimiter(OM_BUDGET_PER_MIN, 60_000);
const FETCH_TIMEOUT = 15000;

const GIBS_SST = 'GHRSST_L4_MUR_Sea_Surface_Temperature'; // used only to probe latest available date

const CACHE_DIR = path.join(process.cwd(), '.cache');
const LAND_FILE = path.join(process.cwd(), 'public', 'data', 'land-110m.json');

export type TempFeature = {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: { temp: number; kind: 'ocean' | 'land' };
};

type TempPayload = {
  type: 'FeatureCollection';
  features: TempFeature[];
  meta: {
    step: number;
    count: number;
    tempMin: number | null;
    tempMax: number | null;
    generatedAt: string;
    cached: boolean;
    /** True only when every Open-Meteo batch succeeded. Partial grids are never cached. */
    complete?: boolean;
    failedBatches?: number;
    /** Per domain (#111): a land grid is usable when only ocean batches failed, and vice versa. */
    landComplete?: boolean;
    oceanComplete?: boolean;
    /** What the values are: land = today's daily mean (local day), sea = current SST. */
    variables?: { land: string; ocean: string };
    gibs: { date: string; sstUrl: string; lstUrl: string };
  };
};

let landFcPromise: Promise<LandFC> | null = null;
function loadLand(): Promise<LandFC> {
  if (!landFcPromise) {
    landFcPromise = fs.readFile(LAND_FILE, 'utf8').then((t) => JSON.parse(t) as LandFC);
  }
  return landFcPromise;
}

function cacheFile(step: number): string {
  // v2: land is today's daily mean, not the instantaneous reading (#113).
  return path.join(CACHE_DIR, `temperature-grid-v2-${step}.json`);
}

async function readCache(step: number): Promise<TempPayload | null> {
  try {
    const raw = await fs.readFile(cacheFile(step), 'utf8');
    const payload = JSON.parse(raw) as TempPayload;
    if (payload.meta.complete !== true) return null; // partial or pre-#109 cache file
    const age = Date.now() - new Date(payload.meta.generatedAt).getTime();
    if (age < TTL_MS) return { ...payload, meta: { ...payload.meta, cached: true } };
    return null;
  } catch {
    return null;
  }
}

async function writeCache(step: number, payload: TempPayload): Promise<void> {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(cacheFile(step), JSON.stringify(payload), 'utf8');
  } catch {
    /* best-effort: still serve the freshly-fetched payload */
  }
}

/** Probe GIBS for the most recent date with a published SST tile (yesterday → back a few days). */
async function resolveGibsDate(): Promise<string> {
  for (let daysAgo = 1; daysAgo <= 4; daysAgo++) {
    const date = utcDateString(daysAgo);
    const probe = gibsTileUrl(GIBS_SST, date).replace('{z}/{y}/{x}', '2/1/1');
    try {
      const res = await fetch(probe, { method: 'HEAD', signal: AbortSignal.timeout(6000) });
      if (res.ok) return date;
    } catch {
      /* try an earlier date */
    }
  }
  return utcDateString(2); // sensible fallback
}

type OmResult = {
  current?: Record<string, number | null>;
  daily?: Record<string, (number | null)[] | undefined>;
};

/**
 * Which Open-Meteo variable to read: `current` (instantaneous) or `daily` (today's
 * value in each location's own time zone, so the map isn't split by day and night).
 */
export type OmVar = { kind: 'current' | 'daily'; name: string; /** A past day (daily only). */ date?: string };

/** Land: today's mean 2 m air temperature (#113). Sea: current SST (changes slowly). */
export const LAND_VAR: OmVar = { kind: 'daily', name: 'temperature_2m_mean' };
export const SEA_VAR: OmVar = { kind: 'current', name: 'sea_surface_temperature' };

/** Query string for one variable (without coordinates). */
export function omQuery(v: OmVar): string {
  if (v.kind === 'current') return `current=${v.name}`;
  return `daily=${v.name}&timezone=auto&${v.date ? `start_date=${v.date}&end_date=${v.date}` : 'forecast_days=1'}`;
}

/** The value of `v` in one location's response, or null. */
export function omPick(r: OmResult | undefined, v: OmVar): number | null {
  const raw = v.kind === 'daily' ? r?.daily?.[v.name]?.[0] : r?.current?.[v.name];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

/** Fetch one batch of coordinates from an Open-Meteo endpoint; returns temp per input index (null if missing). */
async function fetchBatch(baseUrl: string, field: OmVar, pts: ClassifiedPoint[]): Promise<(number | null)[]> {
  const lat = pts.map((p) => p.lat).join(',');
  const lng = pts.map((p) => p.lng).join(',');
  const url = `${baseUrl}?latitude=${lat}&longitude=${lng}&${omQuery(field)}`;
  await omLimiter(pts.length);
  const res = await fetchWithRetry(() => openMeteoFetch(url, FETCH_TIMEOUT), {
    attempts: 4,
    maxDelayMs: 65_000, // a 429 can mean "wait for the next 60 s window"
  });
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  const json = (await res.json()) as OmResult | OmResult[];
  const arr = Array.isArray(json) ? json : [json];
  return pts.map((_, i) => omPick(arr[i], field));
}

/** Run async tasks with bounded concurrency. */
async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function fetchTemps(
  points: ClassifiedPoint[],
  baseUrl: string,
  field: OmVar,
  fetchBatchFn: typeof fetchBatch = fetchBatch,
): Promise<{ features: TempFeature[]; failedBatches: number }> {
  const batches = chunk(points, BATCH);
  let failedBatches = 0;
  const batchResults = await pool(batches, CONCURRENCY, async (batch) => {
    try {
      const temps = await fetchBatchFn(baseUrl, field, batch);
      return batch.map((p, i) => ({ p, temp: temps[i] }));
    } catch (error) {
      failedBatches++;
      console.warn(`[OSIRIS] temperature: ${field.name} batch failed after retries:`, String(error));
      return batch.map((p) => ({ p, temp: null as number | null }));
    }
  });

  const features: TempFeature[] = [];
  for (const batch of batchResults) {
    for (const { p, temp } of batch) {
      if (temp === null) continue;
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
        properties: { temp, kind: p.kind },
      });
    }
  }
  return { features, failedBatches };
}

/**
 * Daily mean land air temperature on a past day (Open-Meteo archive: ERA5 reanalysis).
 * Throws when any batch failed, so a grid with holes is never drawn (#109).
 */
export async function fetchPastLand(step: number, date: string): Promise<TempFeature[]> {
  const land = classifyPoints(buildGrid(step), await loadLand()).filter((p) => p.kind === 'land');
  const { features, failedBatches } = await fetchTemps(land, 'https://archive-api.open-meteo.com/v1/archive', { ...LAND_VAR, date });
  if (failedBatches || features.length === 0) throw new Error(`land temperature for ${date} incomplete (${failedBatches} batches failed)`);
  return features;
}

async function build(step: number): Promise<TempPayload> {
  const land = await loadLand();
  const classified = classifyPoints(buildGrid(step), land);
  const landPts = classified.filter((p) => p.kind === 'land');
  const oceanPts = classified.filter((p) => p.kind === 'ocean');

  const [land_, ocean_, gibsDate] = await Promise.all([
    fetchTemps(landPts, 'https://api.open-meteo.com/v1/forecast', LAND_VAR),
    fetchTemps(oceanPts, 'https://marine-api.open-meteo.com/v1/marine', SEA_VAR),
    resolveGibsDate(),
  ]);

  const failedBatches = land_.failedBatches + ocean_.failedBatches;
  const features = [...land_.features, ...ocean_.features];
  const temps = features.map((f) => f.properties.temp);

  return {
    type: 'FeatureCollection',
    features,
    meta: {
      step,
      count: features.length,
      tempMin: temps.length ? Math.min(...temps) : null,
      tempMax: temps.length ? Math.max(...temps) : null,
      generatedAt: new Date().toISOString(),
      cached: false,
      complete: failedBatches === 0,
      failedBatches,
      landComplete: land_.failedBatches === 0,
      oceanComplete: ocean_.failedBatches === 0,
      variables: { land: `daily ${LAND_VAR.name} (local day)`, ocean: `current ${SEA_VAR.name}` },
      // Tiles served through the local proxy/cache (see ./tile/route.ts), not GIBS directly.
      gibs: {
        date: gibsDate,
        sstUrl: `/api/temperature/tile?layer=sst&date=${gibsDate}&z={z}&x={x}&y={y}`,
        lstUrl: `/api/temperature/tile?layer=lst&date=${gibsDate}&z={z}&x={x}&y={y}`,
      },
    },
  };
}

/**
 * Grid sizes `?step=` may ask for. A fixed list, because every distinct value gets its
 * own files on disk and its own raster in memory (#130). Nothing finer than 5°: that
 * would exceed Open-Meteo's free-tier budget.
 */
const GRID_STEPS = [GRID_STEP_DEFAULT, 10, 20];

export function clampStep(raw: string | null): number {
  const n = Number(raw);
  return GRID_STEPS.includes(n) ? n : GRID_STEP_DEFAULT;
}

/** The last complete grid on disk, however old (fallback while upstream is failing). */
async function readCompleteStale(step: number): Promise<TempPayload | null> {
  try {
    const stale = JSON.parse(await fs.readFile(cacheFile(step), 'utf8')) as TempPayload;
    return stale.meta.complete === true ? { ...stale, meta: { ...stale.meta, cached: true } } : null;
  } catch {
    return null;
  }
}

/**
 * Temperature grid for `step`, shared by this route and the field renderers. Only
 * complete grids are cached. While something is available to show (the last complete
 * grid, or the last partial build) it is returned at once and the rebuild runs in the
 * background, so a rate-limited Open-Meteo never holds a request open (see ./serve.ts).
 */
export const getTemperaturePayload = createGridServer<TempPayload>({
  readFresh: readCache,
  readStale: readCompleteStale,
  build,
  write: writeCache,
  incompleteTtlMs: INCOMPLETE_TTL_MS,
  failTtlMs: 60_000,
  onBackgroundError: (e) => console.warn('[OSIRIS] temperature: background rebuild failed:', String(e)),
});

export async function GET(req: Request) {
  const step = clampStep(new URL(req.url).searchParams.get('step'));
  try {
    const payload = await getTemperaturePayload(step);
    return NextResponse.json(payload, {
      headers: { 'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=3600' },
    });
  } catch (error) {
    logRouteError('Temperature', error);
    return NextResponse.json(
      { type: 'FeatureCollection', features: [], error: 'Temperature data unavailable' },
      { status: 500 },
    );
  }
}
