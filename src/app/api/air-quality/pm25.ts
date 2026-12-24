import { CITIES } from './cities';

/** One location in an Open-Meteo air quality response. */
export interface OpenMeteoAir {
  current?: { time?: string; pm2_5?: number | null };
}

export interface AirQualityStation {
  id: string;
  name: string;
  city: string;
  country: string;
  lat: number;
  lng: number;
  pm25: number;
  unit: string;
  level: string;
  color: string;
  lastUpdated?: string;
}

/** US EPA PM2.5 breakpoints (2024), µg/m³. They are defined for 24-hour means; the feed is hourly. */
const LEVELS: [number, string, string][] = [
  [9, 'Good', '#00E676'],
  [35.4, 'Moderate', '#FFD700'],
  [55.4, 'Unhealthy (Sensitive)', '#FF9500'],
  [125.4, 'Unhealthy', '#FF1744'],
  [225.4, 'Very Unhealthy', '#8F3F97'],
  [Infinity, 'Hazardous', '#8B0000'],
];

export function pm25Level(value: number): { level: string; color: string } {
  const [, level, color] = LEVELS.find(([max]) => value <= max) ?? LEVELS[LEVELS.length - 1];
  return { level, color };
}

export function airQualityUrl(): string {
  const q = new URLSearchParams({
    latitude: CITIES.map((c) => c[2]).join(','),
    longitude: CITIES.map((c) => c[3]).join(','),
    current: 'pm2_5',
  });
  return `https://air-quality-api.open-meteo.com/v1/air-quality?${q}`;
}

/** Results come back in request order, one per city. Cities without a value are left out. */
export function toStations(results: OpenMeteoAir[]): AirQualityStation[] {
  return CITIES.flatMap(([name, country, lat, lng], i) => {
    const current = results[i]?.current;
    const pm25 = current?.pm2_5;
    if (typeof pm25 !== 'number' || !Number.isFinite(pm25)) return [];
    return [{
      id: `aq-${country}-${name}`, name, city: name, country, lat, lng, pm25, unit: 'µg/m³', ...pm25Level(pm25),
      lastUpdated: current?.time ? `${current.time}Z` : undefined,
    }];
  });
}
