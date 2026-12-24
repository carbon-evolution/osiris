import { NextResponse } from 'next/server';
import { withQueryCache } from '@/lib/feeds/serve';
import { guardRequest } from '@/lib/guard';
import { distanceKm, highest, meanBy, memberRange, round, type ClimateNow } from '@/lib/climateReport';
import { openMeteo, parsePlace } from './openMeteo';

/**
 * OSIRIS — Outlook, sea, air, sun and river for one place (#153), from Open-Meteo's
 * ensemble, seasonal, marine, air quality, satellite radiation and flood services.
 * Keyless; about 75 calls for a new place, kept for 12 hours. All values are models,
 * except the satellite-derived sunshine.
 */
const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
/** Beyond this the nearest sea says nothing about the place. */
const MAX_SEA_KM = 60;

async function _GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const place = parsePlace(searchParams.get('lat'), searchParams.get('lng'));
  if (!place) return NextResponse.json({ error: 'lat and lng required, with at most one decimal' }, { status: 400 });
  const blocked = await guardRequest(req, 'climate', 10);
  if (blocked) return blocked;

  const now = Date.now();
  const yesterday = iso(now - DAY);
  const failed: string[] = [];
  let elevation: number | null = null;
  const section = <T>(name: string, load: () => Promise<T | null>): Promise<T | null> =>
    load().catch((e) => {
      console.warn(`[OSIRIS] climate ${name}:`, e instanceof Error ? e.message : e);
      failed.push(name);
      return null;
    });

  const [ensemble, seasonal, sea, pm25, solar, river] = await Promise.all([
    section('ensemble', async () => {
      const r = await openMeteo('ensemble-api', 'ensemble', { ...place, daily: 'temperature_2m_mean', models: 'ecmwf_ifs025', forecast_days: '14', timezone: 'auto' }, 6);
      elevation = r.elevation ?? null;
      return r.daily ? memberRange(r.daily, 'temperature_2m_mean') : null;
    }),
    section('seasonal', async () => {
      const m = (await openMeteo('seasonal-api', 'seasonal', { ...place, monthly: 'temperature_2m_mean,temperature_2m_anomaly' }, 1)).monthly;
      return m ? m.time.flatMap((t, i) => {
        const mean = m.temperature_2m_mean?.[i];
        const anomaly = m.temperature_2m_anomaly?.[i];
        return typeof mean === 'number' && typeof anomaly === 'number' ? [{ month: t.slice(0, 7), mean, anomaly }] : [];
      }) : null;
    }),
    section('sea', async () => {
      const r = await openMeteo('marine-api', 'marine', { ...place, cell_selection: 'sea', current: 'sea_surface_temperature,wave_height,wave_period,swell_wave_height,ocean_current_velocity' }, 1);
      const km = distanceKm(Number(place.latitude), Number(place.longitude), r.latitude, r.longitude);
      const c = r.current ?? {};
      if (km > MAX_SEA_KM || typeof c.sea_surface_temperature !== 'number') return null;
      const h = (await openMeteo('marine-api', 'marine', { ...place, cell_selection: 'sea', hourly: 'sea_surface_temperature', start_date: '2022-12-01', end_date: yesterday }, 12)).hourly;
      const pick = (k: string) => (typeof c[k] === 'number' ? (c[k] as number) : undefined);
      return {
        distanceKm: Math.round(km),
        now: {
          temperature: pick('sea_surface_temperature'), waveHeight: pick('wave_height'), wavePeriod: pick('wave_period'),
          swellHeight: pick('swell_wave_height'), currentSpeed: pick('ocean_current_velocity'),
        },
        monthlyTemperature: h ? meanBy(h.time, h.sea_surface_temperature, 7, 480) : [],
      };
    }),
    section('air', async () => {
      const h = (await openMeteo('air-quality-api', 'air-quality', { ...place, hourly: 'pm2_5', start_date: '2022-09-01', end_date: yesterday }, 12)).hourly;
      return h ? meanBy(h.time, h.pm2_5, 7, 480) : null;
    }),
    section('solar', async () => {
      const d = (await openMeteo('satellite-api', 'archive', { ...place, daily: 'shortwave_radiation_sum', start_date: iso(now - 3 * 365 * DAY), end_date: iso(now - 2 * DAY), timezone: 'auto' }, 8)).daily;
      // MJ/m² → kWh/m²
      return d ? meanBy(d.time, d.shortwave_radiation_sum?.map((v) => (v === null ? null : v / 3.6)), 7, 20) : null;
    }),
    section('river', async () => {
      const d = (await openMeteo('flood-api', 'flood', { ...place, daily: 'river_discharge', start_date: `${new Date(now).getUTCFullYear() - 10}-01-01`, end_date: iso(now + 30 * DAY) }, 30)).daily;
      if (!d) return null;
      const today = d.time.indexOf(iso(now));
      const q = d.river_discharge;
      const flow = q?.[today];
      if (typeof flow !== 'number') return null; // no river in this cell
      const past = q.slice(0, today);
      const known = past.filter((v): v is number => v !== null);
      const top = highest(d.time.slice(0, today), past);
      const next = highest(d.time.slice(today), q.slice(today));
      if (!top || !next) return null;
      return {
        now: round(flow), mean: round(known.reduce((a, b) => a + b, 0) / known.length), highest: top, forecastHigh: next,
        monthly: meanBy(d.time.slice(0, today), past, 7, 20),
      };
    }),
  ]);

  const body: ClimateNow = { elevation, ensemble, seasonal, sea, pm25, solar, river, failed };
  if (failed.length === 6) return NextResponse.json({ error: 'Climate report unavailable' }, { status: 502 });
  // A body with `error` is shown but not cached, so missing sections are tried again next time.
  return NextResponse.json(failed.length ? { ...body, error: `No answer for: ${failed.join(', ')}` } : body);
}

export const GET = withQueryCache('climate', 43200000, ['lat', 'lng'], _GET);
