import { levelOf, type Dataset } from '@/lib/airQuality';
import { CITIES } from './cities';

/** Hours fetched at once. One call covers them all, so each hour gets its own value without a new request. */
const HOURS = 24;

/** One location in an Open-Meteo air quality response. */
export interface OpenMeteoAir {
  hourly?: { time?: string[] } & Record<string, (number | null)[] | string[] | undefined>;
}

/** What is cached: every dataset's hourly values per city. */
export interface CityForecast {
  city: number; // index in CITIES
  time: string[]; // UTC, e.g. "2026-12-24T04:00"
  values: Record<string, (number | null)[]>;
}

export interface AirQualityStation {
  id: string;
  name: string;
  city: string;
  country: string;
  lat: number;
  lng: number;
  /** Every dataset with a value for this hour, by Open-Meteo name. Units are in src/lib/airQuality.ts. */
  values: Record<string, number>;
  pm25?: number;
  unit: string;
  level?: string;
  color?: string;
  lastUpdated: string;
}

type Indexed = { city: number };
export const ALL_CITIES: Indexed[] = CITIES.map((_, city) => ({ city }));
/** Cities inside the European model. */
export const EUROPE_CITIES: Indexed[] = ALL_CITIES.filter(({ city }) => {
  const [, , lat, lng] = CITIES[city];
  return lat > 30 && lat < 72 && lng > -25 && lng < 45;
});

export function airQualityUrl(cities: Indexed[], datasets: readonly Dataset[]): string {
  const q = new URLSearchParams({
    latitude: cities.map((c) => CITIES[c.city][2]).join(','),
    longitude: cities.map((c) => CITIES[c.city][3]).join(','),
    hourly: datasets.map((d) => d.key).join(','),
    forecast_hours: String(HOURS),
  });
  return `https://air-quality-api.open-meteo.com/v1/air-quality?${q}`;
}

/** Results come back in request order, one per city. */
export function toForecasts(cities: Indexed[], datasets: readonly Dataset[], results: OpenMeteoAir[]): CityForecast[] {
  return cities.flatMap(({ city }, i) => {
    const hourly = results[i]?.hourly;
    if (!hourly?.time?.length) return [];
    const values: CityForecast['values'] = {};
    for (const { key } of datasets) {
      const v = hourly[key] as (number | null)[] | undefined;
      if (v?.some((x) => typeof x === 'number')) values[key] = v;
    }
    return Object.keys(values).length ? [{ city, time: hourly.time, values }] : [];
  });
}

/** Add the Europe-only datasets to the cities that have them. */
export function mergeForecasts(base: CityForecast[], extra: CityForecast[]): CityForecast[] {
  const byCity = new Map(extra.map((f) => [f.city, f]));
  return base.map((f) => {
    const e = byCity.get(f.city);
    // Both requests start at the current hour; skip the extras if they straddled an hour change.
    return e && e.time[0] === f.time[0] ? { ...f, values: { ...f.values, ...e.values } } : f;
  });
}

/** The values for the hour that contains `now` (the last known hour if the forecast has run out). */
export function toStations(forecasts: CityForecast[], now: number): AirQualityStation[] {
  return forecasts.flatMap((f) => {
    const h = Math.max(0, f.time.findLastIndex((t) => Date.parse(`${t}Z`) <= now));
    const values: Record<string, number> = {};
    for (const [key, series] of Object.entries(f.values)) {
      const v = series[h];
      if (typeof v === 'number' && Number.isFinite(v)) values[key] = v;
    }
    if (Object.keys(values).length === 0) return [];
    const [name, country, lat, lng] = CITIES[f.city];
    return [{
      id: `aq-${country}-${name}`, name, city: name, country, lat, lng, values,
      pm25: values.pm2_5, unit: 'µg/m³', ...(values.pm2_5 === undefined ? null : levelOf('pm2_5', values.pm2_5)),
      lastUpdated: `${f.time[h]}Z`,
    }];
  });
}
