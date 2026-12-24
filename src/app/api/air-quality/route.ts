import { withCache } from '@/lib/feeds/serve';
import { NextResponse } from 'next/server';
import { fetchWithRetry } from '../temperature/fetching';
import { airQualityUrl, toStations, type OpenMeteoAir } from './pm25';

/**
 * OSIRIS — Air Quality API
 * PM2.5 in major cities from Open-Meteo (Copernicus CAMS). Keyless, CC BY 4.0,
 * free for non-commercial use. These are model values, not station readings.
 * Replaces OpenAQ v2, which answers 410 Gone; v3 needs an API key.
 */
async function _GET() {
  try {
    const res = await fetchWithRetry(
      () => fetch(airQualityUrl(), { signal: AbortSignal.timeout(20000) }),
      { attempts: 3, maxDelayMs: 20000 },
    );
    if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
    const body = (await res.json()) as OpenMeteoAir | OpenMeteoAir[];
    const stations = toStations(Array.isArray(body) ? body : [body]);
    if (stations.length === 0) throw new Error('Open-Meteo returned no PM2.5 values');

    return NextResponse.json({
      stations,
      total: stations.length,
      source: 'Open-Meteo (Copernicus CAMS)',
      modelled: true,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Air Quality API error:', error);
    return NextResponse.json({ stations: [], error: 'Failed to fetch air quality data' }, { status: 502 });
  }
}

// Every city costs one Open-Meteo call, shared with the temperature layers' daily limit, so refresh every 3 h.
export const GET = withCache('air-quality', 3 * 60 * 60 * 1000, _GET);
