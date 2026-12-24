import { openMeteoFetch } from '@/lib/openMeteoFetch';
import { createCostLimiter, fetchWithRetry } from '../temperature/fetching';

export interface OmResponse {
  latitude: number;
  longitude: number;
  elevation?: number;
  current?: Record<string, number | null>;
  daily?: { time: string[] } & Record<string, (number | null)[]>;
  hourly?: { time: string[] } & Record<string, (number | null)[]>;
  monthly?: { time: string[] } & Record<string, (number | null)[]>;
}

/** Open-Meteo allows 600 calls a minute per service and charges long periods as several. */
const limiters = new Map<string, ReturnType<typeof createCostLimiter>>();

/** GET one point from an Open-Meteo service. `cost` is what the request is charged (X-RateLimit-Cost). */
export async function openMeteo(service: string, path: string, query: Record<string, string>, cost: number): Promise<OmResponse> {
  let take = limiters.get(service);
  if (!take) limiters.set(service, (take = createCostLimiter(500, 60_000)));
  await take(cost);
  const url = `https://${service}.open-meteo.com/v1/${path}?${new URLSearchParams(query)}`;
  const res = await fetchWithRetry(() => openMeteoFetch(url, 30_000), {
    attempts: 4,
    maxDelayMs: 65_000, // a 429 can mean "wait for the next minute"
  });
  if (!res.ok) throw new Error(`Open-Meteo ${service} ${res.status}`);
  return (await res.json()) as OmResponse;
}

/** Coordinates to one decimal (about 11 km), so nearby clicks share a cached answer; null if invalid. */
export function parsePlace(lat: string | null, lng: string | null): { latitude: string; longitude: string } | null {
  const one = /^-?\d{1,3}(\.\d)?$/;
  if (!lat || !lng || !one.test(lat) || !one.test(lng)) return null;
  if (Math.abs(Number(lat)) > 90 || Math.abs(Number(lng)) > 180) return null;
  return { latitude: lat, longitude: lng };
}
