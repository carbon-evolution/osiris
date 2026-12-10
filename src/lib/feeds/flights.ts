/**
 * OSIRIS — Flight feed fetcher (pure; no Next types).
 * Real-time aircraft from OpenSky (anonymous) + airplanes.live mil/ladd,
 * classified into commercial / private / jet / military, with GPS-jamming zones.
 */

function fetchWithTimeout(url: string, ms: number): Promise<Response | null> {
  return Promise.race([
    fetch(url),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
  ]).catch(() => null);
}

const HELI_TYPES = new Set([
  'R22','R44','R66','B06','B06T','B204','B205','B206','B212','B222','B230',
  'B407','B412','B427','B429','B430','B505','B525',
  'AS32','AS35','AS50','AS55','AS65',
  'EC20','EC25','EC30','EC35','EC45','EC55','EC75',
  'H125','H130','H135','H145','H155','H160','H175','H215','H225',
  'S55','S58','S61','S64','S70','S76','S92',
  'A109','A119','A139','A169','A189','AW09',
  'MD52','MD60','MDHI','MD90','NOTR',
  'B47G','HUEY','GAMA','CABR','EXE',
]);

const PRIVATE_JET_TYPES = new Set([
  'G150','G200','G280','GLEX','G500','G550','G600','G650','G700',
  'GLF2','GLF3','GLF4','GLF5','GLF6','GL5T','GL7T','GV','GIV',
  'CL30','CL35','CL60','BD70','BD10',
  'C25A','C25B','C25C','C500','C510','C525','C550','C560','C56X','C680','C700','C750',
  'E35L','E50P','E55P','E545','E550',
  'FA50','FA7X','FA8X','F900','F2TH',
  'LJ35','LJ40','LJ45','LJ60','LJ70','LJ75',
  'PC12','PC24','TBM7','TBM8','TBM9',
  'PRM1','SF50','EA50','VLJ',
]);

const MILITARY_INDICATORS = new Set([
  'C17','C5M','C130','C30J','KC10','KC46','KC35','E3CF','E3TF','E8A',
  'B1B','B2','B52','F16','F15','F18','F22','F35','A10','F117',
  'RC135','E6B','P8A','P3','MQ9','RQ4','U2','EP3','RC12',
  'V22','CH47','UH60','AH64','AH1Z','MV22',
  'EUFI','RFAL','TORD','TYP','GR4',
]);

const AIRLINE_CODE_RE = /^([A-Z]{3})\d/;
const JAMMING_NACAP_THRESHOLD = 4;

/**
 * Raw aircraft record in airplanes.live (readsb) field names. OpenSky state
 * vectors are mapped onto the same shape below. Only the fields read here.
 */
interface RawAircraft {
  hex?: string;
  flight?: string;
  t?: string;
  r?: string;
  dbFlags?: number;
  lat?: number | null;
  lon?: number | null;
  /** Feet; airplanes.live reports "ground" for aircraft on the ground. */
  alt_baro?: number | 'ground' | null;
  gs?: number | null;
  track?: number;
  squawk?: string;
  category_os?: number;
  nac_p?: number;
}

interface JammingPoint {
  lat: number;
  lng: number;
  nac_p: number;
  callsign: string;
}

function classifyFlight(f: RawAircraft) {
  const modelUpper = (f.t || '').toUpperCase();
  const flightStr = (f.flight || '').trim().toUpperCase();
  const dbFlags = (f.dbFlags || 0);
  if (modelUpper === 'TWR') return null;
  const lat = f.lat;
  const lon = f.lon;
  if (lat == null || lon == null) return null;
  const callsign = flightStr || f.hex || 'UNKNOWN';
  const altRaw = f.alt_baro;
  const altMeters = typeof altRaw === 'number' ? altRaw * 0.3048 : 0;
  const speedKnots = typeof f.gs === 'number' ? Math.round(f.gs * 10) / 10 : null;
  const heading = f.track || 0;
  const isHeli = HELI_TYPES.has(modelUpper) || f.category_os === 8;
  // airplanes.live reports the string "ground" for aircraft on the ground.
  const isGrounded = altRaw === 'ground' || (typeof altRaw === 'number' && altRaw < 100);
  const isOsMilitary = f.category_os === 14;
  const isOsJet = f.category_os === 7 || f.category_os === 3;
  const isOsPrivate = f.category_os === 2;
  const airlineMatch = AIRLINE_CODE_RE.exec(callsign);
  const airlineCode = airlineMatch ? airlineMatch[1] : '';

  let category: 'commercial' | 'private' | 'jet' | 'military' = 'commercial';
  if (isOsMilitary || dbFlags & 1 || MILITARY_INDICATORS.has(modelUpper) || (f.flight || '').match(/^(RCH|KING|DUKE|EVAC|JAKE|REACH|CONVOY)\d/i)) {
    category = 'military';
  } else if (isOsJet || PRIVATE_JET_TYPES.has(modelUpper)) {
    category = 'jet';
  } else if (isOsPrivate || (!airlineCode && modelUpper && !['A319','A320','A321','A332','A333','A339','A343','A359','A388','B737','B738','B739','B38M','B39M','B752','B753','B763','B764','B772','B77L','B77W','B788','B789','B78X','E170','E175','E190','E195','CRJ7','CRJ9','AT43','AT72','DH8D'].includes(modelUpper))) {
    category = 'private';
  }

  return {
    callsign,
    lat: Math.round(lat * 100000) / 100000,
    lng: Math.round(lon * 100000) / 100000,
    alt: Math.round(altMeters),
    heading: Math.round(heading),
    speed_knots: speedKnots,
    model: f.t || 'Unknown',
    icao24: f.hex || '',
    registration: f.r || 'N/A',
    squawk: f.squawk || '',
    airline_code: airlineCode,
    aircraft_category: isHeli ? 'heli' : 'plane',
    category,
    grounded: isGrounded,
    nac_p: f.nac_p,
    type: 'flight',
  };
}

function aggregateJamming(points: JammingPoint[], threshold: number) {
  if (points.length === 0) return [];
  const grid = new Map<string, { lat: number; lng: number; count: number; total_nac_p: number }>();
  const GRID_SIZE = 2;
  for (const p of points) {
    const gLat = Math.floor(p.lat / GRID_SIZE) * GRID_SIZE;
    const gLng = Math.floor(p.lng / GRID_SIZE) * GRID_SIZE;
    const key = `${gLat},${gLng}`;
    if (!grid.has(key)) grid.set(key, { lat: gLat + GRID_SIZE / 2, lng: gLng + GRID_SIZE / 2, count: 0, total_nac_p: 0 });
    const cell = grid.get(key)!;
    cell.count++;
    cell.total_nac_p += p.nac_p;
  }
  return Array.from(grid.values())
    .filter(z => z.count >= 3)
    .map(z => ({
      lat: z.lat, lng: z.lng,
      severity: Math.round((1 - (z.total_nac_p / z.count) / threshold) * 100),
      count: z.count,
    }));
}

export type Flight = NonNullable<ReturnType<typeof classifyFlight>>;
export type JammingZone = ReturnType<typeof aggregateJamming>[number];

export interface FlightsPayload {
  commercial_flights: Flight[];
  private_flights: Flight[];
  private_jets: Flight[];
  military_flights: Flight[];
  gps_jamming: JammingZone[];
  total: number;
  timestamp: string;
}

export async function fetchFlights(): Promise<FlightsPayload> {
  const [osFetch, milFetch, laddFetch] = await Promise.all([
    fetchWithTimeout('https://opensky-network.org/api/states/all', 45000),
    fetchWithTimeout('https://api.airplanes.live/v2/mil', 20000),
    fetchWithTimeout('https://api.airplanes.live/v2/ladd', 20000),
  ]);

  const allRaw: RawAircraft[] = [];
  const seenHex = new Set<string>();

  if (osFetch?.ok) {
    try {
      const data = await osFetch.json();
      for (const s of (data.states || [])) {
        const hex = (s[0] || '').toLowerCase().trim();
        if (hex && !seenHex.has(hex)) {
          seenHex.add(hex);
          allRaw.push({
            hex: s[0], flight: s[1]?.trim(), lon: s[5], lat: s[6],
            alt_baro: typeof s[7] === 'number' ? s[7] * 3.28084 : null,
            gs: typeof s[9] === 'number' ? s[9] * 1.94384 : null,
            track: s[10], squawk: s[14], category_os: s[17],
          });
        }
      }
    } catch { /* skip bad payload */ }
  }

  for (const f of [milFetch, laddFetch]) {
    if (f?.ok) {
      try {
        const data = await f.json();
        for (const ac of (data.ac || [])) {
          const hex = (ac.hex || '').toLowerCase().trim();
          if (hex && !seenHex.has(hex)) { seenHex.add(hex); allRaw.push(ac); }
        }
      } catch { /* skip bad payload */ }
    }
  }

  const commercial: Flight[] = [];
  const privateFl: Flight[] = [];
  const jets: Flight[] = [];
  const military: Flight[] = [];
  const gpsJamming: JammingPoint[] = [];

  for (const raw of allRaw) {
    const flight = classifyFlight(raw);
    if (!flight) continue;
    if (typeof flight.nac_p === 'number' && flight.nac_p <= JAMMING_NACAP_THRESHOLD && !flight.grounded) {
      gpsJamming.push({ lat: flight.lat, lng: flight.lng, nac_p: flight.nac_p, callsign: flight.callsign });
    }
    switch (flight.category) {
      case 'military': military.push(flight); break;
      case 'jet': jets.push(flight); break;
      case 'private': privateFl.push(flight); break;
      default: commercial.push(flight);
    }
  }

  if (allRaw.length === 0) throw new Error('all flight sources unavailable');

  return {
    commercial_flights: commercial,
    private_flights: privateFl,
    private_jets: jets,
    military_flights: military,
    gps_jamming: aggregateJamming(gpsJamming, JAMMING_NACAP_THRESHOLD),
    total: allRaw.length,
    timestamp: new Date().toISOString(),
  };
}
