import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { logRouteError } from '@/lib/errors';
import { readJsonBody } from '@/lib/ai-request';

/**
 * ╔══════════════════════════════════════════════════════════════════╗
 * ║  POLYBOLOS SDK — Ingestion Endpoint                             ║
 * ║  Secure webhook for external platform data push                 ║
 * ║                                                                 ║
 * ║  POST /api/sdk/ingest → Accepts Polybolos-format entities       ║
 * ║  from external systems (e.g., Anduril Lattice) and merges       ║
 * ║  them into the Common Operating Picture.                        ║
 * ║                                                                 ║
 * ║  GET  /api/sdk/ingest → Returns current SDK entity count        ║
 * ╚══════════════════════════════════════════════════════════════════╝
 */

// Share the entity store with the stream endpoint
const globalForSDK = globalThis as unknown as {
  sdkEntityStore: Map<string, unknown>;
  sdkLastUpdate: number;
  sdkIngestLog: Array<{ source: string; count: number; timestamp: string }>;
};

if (!globalForSDK.sdkEntityStore) {
  globalForSDK.sdkEntityStore = new Map();
  globalForSDK.sdkLastUpdate = Date.now();
}
if (!globalForSDK.sdkIngestLog) {
  globalForSDK.sdkIngestLog = [];
}

// Ingest is OFF unless the operator sets SDK_INGEST_KEY (issue #103: the old
// built-in keys were public, so anyone could inject tracks into the map).
const MAX_ENTITIES_PER_REQUEST = 500;
const MAX_STORED_ENTITIES = 10_000;

function keyMatches(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const finiteIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

const reply = (status: number, errors: string[]) =>
  NextResponse.json({ accepted: 0, rejected: 0, errors, timestamp: new Date().toISOString() }, { status });

export async function POST(request: NextRequest) {
  const expectedKey = process.env.SDK_INGEST_KEY?.trim();
  if (!expectedKey) return reply(503, ['SDK ingest is disabled (SDK_INGEST_KEY not set)']);

  try {
    const parsed = await readJsonBody<{ source?: unknown; apiKey?: unknown; entities?: unknown }>(request);
    if (!parsed.ok) return reply(parsed.status, [parsed.error]);
    const body = parsed.body;

    // Validate structure
    if (typeof body.source !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(body.source) || !body.apiKey || !Array.isArray(body.entities)) {
      return reply(400, ['Invalid payload structure. Required: { source (1-64 chars [A-Za-z0-9_.-]), apiKey, entities[] }']);
    }

    // Validate API key (constant time; only the operator's key)
    if (!keyMatches(body.apiKey, expectedKey)) {
      return reply(401, ['Invalid API key']);
    }

    if (body.entities.length > MAX_ENTITIES_PER_REQUEST) {
      return reply(413, [`At most ${MAX_ENTITIES_PER_REQUEST} entities per request`]);
    }

    let accepted = 0;
    let rejected = 0;
    const errors: string[] = [];

    for (const entity of body.entities) {
      // Validate minimum required fields (0 is a valid coordinate)
      const idOk = (typeof entity?.id === 'string' || typeof entity?.id === 'number') && String(entity.id).length <= 128;
      if (!idOk || !finiteIn(entity.position?.lat, -90, 90) || !finiteIn(entity.position?.lng, -180, 180)) {
        rejected++;
        errors.push(`Entity missing or invalid required fields (id, position.lat, position.lng): ${idOk ? entity.id : 'unknown'}`);
        continue;
      }
      const storeId = `ext-${body.source}-${entity.id}`;
      if (!globalForSDK.sdkEntityStore.has(storeId) && globalForSDK.sdkEntityStore.size >= MAX_STORED_ENTITIES) {
        rejected++;
        errors.push(`Entity store full (${MAX_STORED_ENTITIES})`);
        continue;
      }

      // Normalize and store
      const normalized = {
        id: storeId,
        name: entity.name || `ENTITY-${entity.id}`,
        domain: entity.domain || 'LAND',
        entityType: entity.entityType || 'TRACK',
        position: {
          lat: entity.position.lat,
          lng: entity.position.lng,
          alt: entity.position.alt,
          heading: entity.position.heading,
          speed: entity.position.speed,
        },
        threat: entity.threat || 'NONE',
        classification: entity.classification || 'UNCLASSIFIED',
        source: {
          provider: body.source,
          feed: 'ingest-api',
          originalId: entity.id,
          confidence: entity.confidence || 0.8,
        },
        timestamp: entity.timestamp || new Date().toISOString(),
        properties: entity.properties || {},
        display: entity.display || {
          color: '#D4AF37',
          icon: 'dot-gold',
          layerType: 'circle',
          glow: false,
          scale: 1.0,
        },
      };

      globalForSDK.sdkEntityStore.set(normalized.id, normalized);
      accepted++;
    }

    // Update timestamp to trigger SSE push
    globalForSDK.sdkLastUpdate = Date.now();

    // Log ingestion
    globalForSDK.sdkIngestLog.push({
      source: body.source,
      count: accepted,
      timestamp: new Date().toISOString(),
    });
    // Keep log to last 100 entries
    if (globalForSDK.sdkIngestLog.length > 100) {
      globalForSDK.sdkIngestLog = globalForSDK.sdkIngestLog.slice(-100);
    }

    return NextResponse.json({
      accepted,
      rejected,
      errors: errors.slice(0, 10), // Limit error list
      timestamp: new Date().toISOString(),
    });
  } catch (e) {
    logRouteError('SDK ingest', e);
    return NextResponse.json({
      accepted: 0,
      rejected: 0,
      errors: ['Server error'],
      timestamp: new Date().toISOString(),
    }, { status: 500 });
  }
}

export async function GET() {
  return NextResponse.json({
    sdk: 'polybolos',
    version: '1.0.0',
    entityCount: globalForSDK.sdkEntityStore.size,
    recentIngestions: globalForSDK.sdkIngestLog.slice(-10),
    timestamp: new Date().toISOString(),
  });
}
