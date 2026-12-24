/**
 * Place report from Open-Meteo's point services (#153): the shapes shared by
 * /api/climate, /api/climate/history and the panel, and the pure number work.
 */

/** Label (a year, "2026-12" or a day) and value. */
export type Point = [label: string, value: number];

export interface ClimateHistory {
  /** Mean air temperature of each complete year since 1940. */
  yearly: Point[];
  /** Mean of each calendar month over 1991-2020, January first. */
  monthlyNormal: number[];
  /** Change of the 2041-2050 mean against 2011-2020 in each climate model, °C. */
  projection: { model: string; change: number }[];
}

export interface ClimateNow {
  elevation: number | null;
  /** 14 days: lowest, middle and highest daily mean among the ensemble members. */
  ensemble: { day: string; low: number; mid: number; high: number; members: number }[] | null;
  /** Monthly mean and its difference from normal, °C. */
  seasonal: { month: string; mean: number; anomaly: number }[] | null;
  /** The nearest sea cell, or null when it is too far inland. */
  sea: {
    distanceKm: number;
    now: Partial<Record<'temperature' | 'waveHeight' | 'wavePeriod' | 'swellHeight' | 'currentSpeed', number>>;
    monthlyTemperature: Point[];
  } | null;
  /** Monthly mean PM2.5, µg/m³. */
  pm25: Point[] | null;
  /** Monthly mean solar energy, kWh/m² a day. */
  solar: Point[] | null;
  /** River flow in the ~5 km cell, m³/s. */
  river: { now: number; mean: number; highest: Point; forecastHigh: Point; monthly: Point[] } | null;
  /** Sections whose source did not answer. */
  failed: string[];
}

type Series = (number | null)[] | undefined;

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
export const round = (v: number, digits = 1) => Math.round(v * 10 ** digits) / 10 ** digits;

/**
 * Mean per period, where the period is the first `chars` characters of the ISO time
 * (4 = year, 7 = month). Periods with fewer than `minCount` values are left out.
 */
export function meanBy(time: string[], values: Series, chars: 4 | 7, minCount: number, digits = 1): Point[] {
  const groups = new Map<string, number[]>();
  time.forEach((t, i) => {
    const v = values?.[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) return;
    const k = t.slice(0, chars);
    const g = groups.get(k);
    if (g) g.push(v);
    else groups.set(k, [v]);
  });
  return [...groups].filter(([, v]) => v.length >= minCount).map(([k, v]) => [k, round(mean(v), digits)]);
}

/** Mean of each calendar month over the years given (inclusive); empty unless all 12 have data. */
export function monthlyNormal(time: string[], values: Series, fromYear: number, toYear: number): number[] {
  const months: number[][] = Array.from({ length: 12 }, () => []);
  time.forEach((t, i) => {
    const v = values?.[i];
    const y = Number(t.slice(0, 4));
    if (typeof v === 'number' && y >= fromYear && y <= toYear) months[Number(t.slice(5, 7)) - 1].push(v);
  });
  return months.every((m) => m.length) ? months.map((m) => round(mean(m))) : [];
}

/** Low / middle / high of all members (`name`, `name_member01`, …) for each day. */
export function memberRange(daily: Record<string, unknown>, name: string): NonNullable<ClimateNow['ensemble']> {
  const series = Object.entries(daily).filter(([k]) => k === name || k.startsWith(`${name}_member`)).map(([, v]) => v as (number | null)[]);
  return (daily.time as string[]).flatMap((day, i) => {
    const v = series.map((s) => s[i]).filter((x): x is number => typeof x === 'number').sort((a, b) => a - b);
    return v.length ? [{ day, low: v[0], mid: v[Math.floor(v.length / 2)], high: v[v.length - 1], members: v.length }] : [];
  });
}

export function distanceKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const r = Math.PI / 180;
  const h = Math.sin(((bLat - aLat) * r) / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLng - aLng) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

export function highest(time: string[], values: Series): Point | null {
  let best: Point | null = null;
  time.forEach((t, i) => {
    const v = values?.[i];
    if (typeof v === 'number' && (!best || v > best[1])) best = [t, round(v)];
  });
  return best;
}
