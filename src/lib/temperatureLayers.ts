import type { Domain } from '@/app/api/temperature/field/render';

export interface TempLayer { key: string; domain: Domain; source: string; layerId: string; sourceId: string }

/** The temperature layers: page switch, data source and map ids. */
export const TEMP_LAYERS = [
  { key: 'temperature_sea', domain: 'ocean', source: 'noaa-coraltemp', layerId: 'temp-ocean-field', sourceId: 'temp-ocean-src' },
  { key: 'temperature_sea_oisst', domain: 'ocean', source: 'noaa-oisst', layerId: 'temp-ocean-oisst-field', sourceId: 'temp-ocean-oisst-src' },
  { key: 'temperature_land', domain: 'land', source: 'open-meteo', layerId: 'temp-land-field', sourceId: 'temp-land-src' },
  { key: 'temperature_land_lst', domain: 'land', source: 'nasa-modis-lst', layerId: 'temp-land-lst-field', sourceId: 'temp-land-lst-src' },
] as const satisfies readonly TempLayer[];

/** Query that names one map: a layer on the latest day ('') or a past one. */
export const mapQuery = (l: Pick<TempLayer, 'domain' | 'source'>, date: string) =>
  `domain=${l.domain}&source=${l.source}${date ? `&date=${date}` : ''}`;

export const tileUrl = (query: string) => `/api/temperature/fieldtile?${query}&z={z}&x={x}&y={y}`;
