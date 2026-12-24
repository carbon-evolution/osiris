/**
 * Air quality datasets and level bands, shared by /api/air-quality, the map and its legend.
 * Keys are Open-Meteo's variable names: https://open-meteo.com/en/docs/air-quality-api
 */

/** Upper limit (inclusive), level name, colour. */
export type Band = readonly [max: number, level: string, color: string];

const GREEN = '#00E676', LIME = '#B2E000', YELLOW = '#FFD700', ORANGE = '#FF9500', RED = '#FF1744', PURPLE = '#8F3F97', MAROON = '#8B0000';

const us = (m: number[]): Band[] => [
  [m[0], 'Good', GREEN], [m[1], 'Moderate', YELLOW], [m[2], 'Unhealthy (Sensitive)', ORANGE],
  [m[3], 'Unhealthy', RED], [m[4], 'Very Unhealthy', PURPLE], [Infinity, 'Hazardous', MAROON],
];
const eu = (m: number[]): Band[] => [
  [m[0], 'Good', GREEN], [m[1], 'Fair', LIME], [m[2], 'Moderate', YELLOW],
  [m[3], 'Poor', ORANGE], [m[4], 'Very poor', RED], [Infinity, 'Extremely poor', PURPLE],
];
const US = 'US EPA', EU = 'European AQI (2024, hourly)';

export interface Dataset {
  key: string;
  label: string;
  unit: string;
  /** Published level bands. Datasets without an official scale have none and get no level. */
  scale?: string;
  bands?: readonly Band[];
  /** Offered in the map's "colour by" menu. */
  onMap?: true;
}

const UG = 'µg/m³', GRAINS = 'grains/m³';

/** Available for every city. */
export const GLOBAL_DATASETS: readonly Dataset[] = [
  { key: 'us_aqi', label: 'US AQI', unit: '', scale: US, bands: us([50, 100, 150, 200, 300]), onMap: true },
  { key: 'european_aqi', label: 'European AQI', unit: '', scale: EU, bands: eu([20, 40, 60, 80, 100]), onMap: true },
  // The EPA limits are for 24-hour means; the values here are hourly.
  { key: 'pm2_5', label: 'PM2.5', unit: UG, scale: US, bands: us([9, 35.4, 55.4, 125.4, 225.4]), onMap: true },
  { key: 'pm10', label: 'PM10', unit: UG, scale: EU, bands: eu([15, 45, 120, 195, 270]), onMap: true },
  { key: 'ozone', label: 'Ozone', unit: UG, scale: EU, bands: eu([60, 100, 120, 160, 180]), onMap: true },
  { key: 'nitrogen_dioxide', label: 'Nitrogen dioxide', unit: UG, scale: EU, bands: eu([10, 25, 60, 100, 150]), onMap: true },
  { key: 'sulphur_dioxide', label: 'Sulphur dioxide', unit: UG, scale: EU, bands: eu([20, 40, 125, 190, 275]), onMap: true },
  // The UV index is reported as a whole number, so 2.5 already counts as 3.
  { key: 'uv_index', label: 'UV index', unit: '', scale: 'WHO', onMap: true, bands: [
    [2.49, 'Low', GREEN], [5.49, 'Moderate', YELLOW], [7.49, 'High', ORANGE], [10.49, 'Very high', RED], [Infinity, 'Extreme', PURPLE],
  ] },
  { key: 'uv_index_clear_sky', label: 'UV index, clear sky', unit: '' },
  { key: 'carbon_monoxide', label: 'Carbon monoxide', unit: UG },
  { key: 'dust', label: 'Dust', unit: UG },
  { key: 'sea_salt_aerosol', label: 'Sea salt', unit: UG },
  { key: 'aerosol_optical_depth', label: 'Haze (aerosol depth)', unit: '' },
  { key: 'carbon_dioxide', label: 'Carbon dioxide', unit: 'ppm' },
  { key: 'methane', label: 'Methane', unit: UG },
  { key: 'nitrogen_monoxide', label: 'Nitrogen monoxide', unit: UG },
  { key: 'formaldehyde', label: 'Formaldehyde', unit: UG },
  { key: 'glyoxal', label: 'Glyoxal', unit: UG },
  { key: 'peroxyacyl_nitrates', label: 'PAN (smog)', unit: UG },
];

/** Only in the European model (about 30–72° N, 25° W–45° E). */
export const EUROPE_DATASETS: readonly Dataset[] = [
  { key: 'alder_pollen', label: 'Alder pollen', unit: GRAINS },
  { key: 'birch_pollen', label: 'Birch pollen', unit: GRAINS },
  { key: 'grass_pollen', label: 'Grass pollen', unit: GRAINS },
  { key: 'mugwort_pollen', label: 'Mugwort pollen', unit: GRAINS },
  { key: 'olive_pollen', label: 'Olive pollen', unit: GRAINS },
  { key: 'ragweed_pollen', label: 'Ragweed pollen', unit: GRAINS },
  { key: 'ammonia', label: 'Ammonia', unit: UG },
  { key: 'pm10_wildfires', label: 'PM10 from wildfires', unit: UG },
  { key: 'secondary_inorganic_aerosol', label: 'Secondary aerosol', unit: UG },
  { key: 'non_methane_volatile_organic_compounds', label: 'Volatile organics', unit: UG },
];

export const DATASETS: readonly Dataset[] = [...GLOBAL_DATASETS, ...EUROPE_DATASETS];
export const MAP_DATASETS = DATASETS.filter((d) => d.onMap);
export const datasetByKey = (key: string): Dataset | undefined => DATASETS.find((d) => d.key === key);

/** Level and colour of a value, or null when the dataset has no published bands. */
export function levelOf(key: string, value: number): { level: string; color: string } | null {
  const band = datasetByKey(key)?.bands?.find(([max]) => value <= max);
  return band ? { level: band[1], color: band[2] } : null;
}
