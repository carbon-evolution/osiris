import { withCache } from '@/lib/feeds/serve';
import { openMeteoFetch } from '@/lib/openMeteoFetch';
import { NextResponse } from 'next/server';
import { EUROPE_DATASETS, GLOBAL_DATASETS, type Dataset } from '@/lib/airQuality';
import { fetchWithRetry } from '../temperature/fetching';
import { logRouteError } from '@/lib/errors';
import {
  airQualityUrl, ALL_CITIES, EUROPE_CITIES, mergeForecasts, toForecasts, toStations,
  type CityForecast, type OpenMeteoAir,
} from './stations';

/**
 * OSIRIS — Air Quality API
 * Air quality, gases, UV and (in Europe) pollen for major cities from Open-Meteo
 * (Copernicus CAMS). Keyless, CC BY 4.0, free for non-commercial use. These are
 * model values, not station readings.
 *
 * Quota: Open-Meteo counts one call per city for every 10 datasets, so a refresh costs
 * about 250 calls. Each one brings 24 hourly values, so refreshing every 6 h (about 1,000
 * calls a day of the 10,000 shared with the temperature layers) still gives hourly data.
 */
async function load(cities: typeof ALL_CITIES, datasets: readonly Dataset[]): Promise<CityForecast[]> {
  const res = await fetchWithRetry(
    () => openMeteoFetch(airQualityUrl(cities, datasets), 25000),
    { attempts: 3, maxDelayMs: 20000 },
  );
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  const body = (await res.json()) as OpenMeteoAir | OpenMeteoAir[];
  return toForecasts(cities, datasets, Array.isArray(body) ? body : [body]);
}

async function fetchForecasts() {
  try {
    const [world, europe] = await Promise.all([
      load(ALL_CITIES, GLOBAL_DATASETS),
      load(EUROPE_CITIES, EUROPE_DATASETS).catch((e) => {
        console.warn('[OSIRIS] air quality: no Europe-only data:', e instanceof Error ? e.message : e);
        return [];
      }),
    ]);
    if (world.length === 0) throw new Error('Open-Meteo returned no values');
    return NextResponse.json({ forecasts: mergeForecasts(world, europe) });
  } catch (error) {
    logRouteError('Air quality', error);
    return NextResponse.json({ stations: [], error: 'Failed to fetch air quality data' }, { status: 502 });
  }
}

const cached = withCache('air-quality-hourly', 6 * 60 * 60 * 1000, fetchForecasts);

export async function GET(req: Request) {
  const res = await cached(req);
  if (!res.ok) return res;
  const { forecasts } = (await res.json()) as { forecasts: CityForecast[] };
  const stations = toStations(forecasts, Date.now());
  const headers = Object.fromEntries([...res.headers].filter(([k]) => k.startsWith('x-osiris-') || k === 'cache-control'));
  return NextResponse.json({
    stations,
    total: stations.length,
    source: 'Open-Meteo (Copernicus CAMS)',
    modelled: true,
    timestamp: new Date().toISOString(),
  }, { headers });
}
