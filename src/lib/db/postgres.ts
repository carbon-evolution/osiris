import { Pool, type PoolClient } from 'pg';
import { logOutage } from './logOutage';

let pool: Pool | null = null;

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({
      host: process.env.PG_HOST ?? 'localhost',
      port: Number(process.env.PG_PORT ?? 5432),
      user: process.env.PG_USER ?? 'osiris',
      password: process.env.PG_PASSWORD ?? 'osiris',
      database: process.env.PG_DB ?? 'osiris',
      max: 10,
      idleTimeoutMillis: 30000,
    });
    // An idle connection that drops (Postgres restarting) emits `error`, which ends the process if unhandled.
    const outage = logOutage('Postgres');
    pool.on('error', outage.down);
    pool.on('connect', outage.up);
  }
  return pool;
}

// Generic local-first store for feed-style data (CVE/KEV/IOC/news).
// `kind` namespaces a feed; `uid` is the upstream unique id for upsert.
export async function ensureSchema(): Promise<void> {
  const p = await getPool().connect();
  try {
    await p.query('BEGIN');
    // Serialise schema setup across callers and processes: concurrent
    // CREATE ... IF NOT EXISTS still collides on a fresh database
    // (duplicate key in pg_extension_name_index).
    await p.query("SELECT pg_advisory_xact_lock(hashtext('osiris:ensureSchema'))");
    await createSchema(p);
    await p.query('COMMIT');
  } catch (err) {
    await p.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    p.release();
  }
}

async function createSchema(p: PoolClient): Promise<void> {
  await p.query('CREATE EXTENSION IF NOT EXISTS postgis');
  await p.query(`
    CREATE TABLE IF NOT EXISTS feed_items (
      id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      kind      TEXT NOT NULL,
      uid       TEXT NOT NULL,
      data      JSONB NOT NULL,
      risk      INTEGER,
      seen_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (kind, uid)
    )
  `);
  await p.query('CREATE INDEX IF NOT EXISTS feed_items_kind_seen ON feed_items (kind, seen_at DESC)');
  // Whole-feed snapshot store: one row per feed holding its last full response.
  // Backs the cache-first layer (serve last-known-good even when upstream is down).
  await p.query(`
    CREATE TABLE IF NOT EXISTS feed_snapshots (
      kind        TEXT PRIMARY KEY,
      data        JSONB NOT NULL,
      fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      source_ok   BOOLEAN NOT NULL DEFAULT true
    )
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS audit_log (
      id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      at           TIMESTAMPTZ NOT NULL DEFAULT now(),
      app_user     TEXT,
      ip           TEXT,
      source       TEXT,
      query        TEXT,
      result_count INTEGER
    )
  `);
  await p.query('CREATE INDEX IF NOT EXISTS audit_log_at ON audit_log (at DESC)');
}

export async function closePool(): Promise<void> {
  if (pool) { await pool.end(); pool = null; }
}
