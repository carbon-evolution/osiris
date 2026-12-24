import type { NewsItem } from '@/lib/ai-engine';
import type { Quake } from '@/lib/feeds/earthquakes';
import type { MarketsPayload } from '@/lib/feeds/markets';
import type { GdeltEvent } from '@/app/api/gdelt/route';
import type { AirQualityStation } from '@/app/api/air-quality/stations';

export type { NewsItem, Quake, GdeltEvent };
export type { SweepResult as SweepData, SweepDevice } from '@/lib/osint-utils';

type Feature = GeoJSON.Feature;


/**
 * Client-side shape of the dashboard's merged feed data (page.tsx → OsirisMap,
 * panels). Each feed is fetched from its own /api route and merged in as it
 * arrives, so every key is optional.
 *
 * Point feeds are rows with coordinates plus feed-specific fields. Those extra
 * fields are `unknown`, not `any`: copying them into GeoJSON properties needs no
 * cast, but anything that computes with one must narrow it first.
 */
export interface GeoRow {
  lat: number;
  lng: number;
  [field: string]: unknown;
}

export interface SatelliteRow extends GeoRow {
  name?: string;
  color?: string;
  noradId?: string | number;
  /** [lng, lat] points along the orbit, used to draw it on click. */
  groundTrack?: [number, number][];
}

export interface CveNode extends GeoRow {
  summary?: string;
  vendors?: string[];
}

export interface MitreNode extends GeoRow {
  techniques?: string[];
  technique_names?: string[];
  technique_descriptions?: string[];
}

export interface TacticalGroup {
  id: string;
  name?: string;
  country?: string;
  techniques?: string[];
}

export interface CyberIntel {
  mitre_enrichment?: { tactical_groups?: TacticalGroup[] };
  spamhaus_drop?: GeoRow[];

  tor_exit_nodes?: GeoRow[];
  cve_nodes?: CveNode[];
  mitre_nodes?: MitreNode[];

  [field: string]: unknown;
}

export interface DashboardData {
  commercial_flights?: GeoRow[];
  private_flights?: GeoRow[];
  private_jets?: GeoRow[];
  military_flights?: GeoRow[];
  satellites?: SatelliteRow[];
  earthquakes?: Quake[];
  fires?: GeoRow[];
  weather_events?: GeoRow[];
  air_quality?: AirQualityStation[];
  buoys?: GeoRow[];
  gdelt?: GdeltEvent[];
  news?: NewsItem[];
  live_feeds?: GeoRow[];
  cameras?: GeoRow[];
  infrastructure?: GeoRow[];
  maritime_ports?: GeoRow[];
  maritime_chokepoints?: GeoRow[];
  maritime_ships?: GeoRow[];
  balloons?: GeoRow[];
  radiation?: GeoRow[];
  malware_threats?: GeoRow[];
  threat_intel?: GeoRow[];
  cyber_intel?: CyberIntel;
  markets?: MarketsPayload;
  submarine_cables?: Feature[];
  submarine_cables_landing_points?: Feature[];
  ransomware?: Feature[];
  eurepoc?: Feature[];
  gps_jamming?: Feature[];
  power_plants?: Feature[];
  [feed: string]: unknown;
}

/**
 * What a map popup's "intel" button passes to window.openOsirisIntel: the
 * clicked entity's fields, serialised into the popup HTML by jsArg().
 */
export interface OsirisIntelEntity {
  type?: string;
  id?: string;
  name?: string;
  callsign?: string;
  icao24?: string;
  model?: string;
  registration?: string;
  mmsi?: string | number;
  imo?: string | number;
  flag?: string;
  speed?: string | number;
  destination?: string;
  group?: string;
  group_id?: string;
  country?: string;
  techniques?: unknown;
  cvss?: string | number;
  severity?: string;
  ip?: string;
  threat_type?: string;
  status?: string;
  [field: string]: unknown;
}

/** A geolocated recon finding drawn on the map (page.tsx keeps the last 10). */
export interface ScanTarget {
  id: string;
  lat: number;
  lng: number;
  timestamp?: number;
  type?: string;
  malicious?: boolean;
  verdict?: string;
  city?: string;
  country?: string;
  isp?: string;
}

/** Right-click "region dossier": /api/region-dossier plus a point temperature. */
export interface RegionDossier {
  coordinates?: { lat: number; lng: number };
  location?: { display_name?: string };
  country?: {
    name?: string;
    capital?: string;
    flag?: string;
    region?: string;
    subregion?: string;
    population?: number;
    area?: number;
    languages?: string[];
  };
  head_of_state?: { name?: string; position?: string };
  wikipedia?: { extract?: string; thumbnail?: string };
  temperature?: { tempC?: number; source?: string } | null;
}

/**
 * The parsed body of an /api response, exactly as Response.json() types it
 * (untyped). fetchEndpoint's transforms pick fields out of it into
 * DashboardData; this names that boundary instead of scattering `any`.
 */
export type FeedJson = Awaited<ReturnType<Response['json']>>;
