/**
 * Which past days each temperature source can draw. Shared by the tile route (which
 * refuses anything else) and the legend's date picker.
 */
export interface DatedSource {
  label: string;
  /** First day available. */
  start: string;
  /** Days the source runs behind today. */
  lagDays: number;
}

const DATED: Record<string, DatedSource> = {
  'noaa-coraltemp': { label: 'Sea, NOAA CoralTemp', start: '1985-01-01', lagDays: 3 },
  'noaa-oisst': { label: 'Sea, NOAA OISST', start: '1981-09-01', lagDays: 21 },
  'open-meteo': { label: 'Land air', start: '1940-01-02', lagDays: 2 },
  'nasa-modis-lst': { label: 'Land surface, NASA (8 days around the date)', start: '2002-07-12', lagDays: 14 },
};

export const datedSource = (source: string): DatedSource | undefined => (Object.hasOwn(DATED, source) ? DATED[source] : undefined);

/** Last day `source` can be expected to have. */
export function lastDay(source: string, now = Date.now()): string {
  return new Date(now - (DATED[source]?.lagDays ?? 0) * 86_400_000).toISOString().slice(0, 10);
}

/** A real calendar day that `source` covers. */
export function hasDay(source: string, date: string, now = Date.now()): boolean {
  if (!datedSource(source) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const t = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== date) return false;
  return date >= DATED[source].start && date <= lastDay(source, now);
}
