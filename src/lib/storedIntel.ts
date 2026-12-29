import { getPool } from './db/postgres';

/**
 * What the background workers stored (table feed_items), for one lookup at a time.
 * Every function answers "nothing" when the store is off, empty or down: the data
 * stack is optional, so a lookup must work without it.
 */

export interface StoredIndicator {
  feed: 'ThreatFox' | 'URLhaus' | 'MalwareBazaar';
  indicator: string;
  malware?: string;
  threat?: string;
  tags?: string[];
  stored: string;
}

export interface StoredCve {
  epss?: number;
  epss_percentile?: number;
  /** Date CISA added it to the Known Exploited Vulnerabilities list. */
  kev_added?: string;
  nvd?: { description?: string; published?: string; cvss: number | null };
}

interface Row { kind: string; uid: string; data: Record<string, unknown>; risk: number | null; seen_at: Date | string }

async function rows(sql: string, params: unknown[]): Promise<Row[]> {
  if (process.env.LOCAL_FIRST === 'false') return [];
  try {
    return (await getPool().query(sql, params)).rows as Row[];
  } catch (e) {
    console.warn('[OSIRIS] stored feeds not read:', e instanceof Error ? e.message : e);
    return [];
  }
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const FEEDS: Record<string, StoredIndicator['feed']> = { threatfox: 'ThreatFox', urlhaus: 'URLhaus', malwarebazaar: 'MalwareBazaar' };

/**
 * Exact matches for a host, IP address, URL or file hash, stored in the last 30 days.
 * A host or address also matches "ip:port" indicators and the URLs on it.
 */
export async function storedIndicators(query: string): Promise<StoredIndicator[]> {
  const q = query.trim();
  if (!q) return [];
  const found = await rows(
    `SELECT kind, uid, data, risk, seen_at FROM feed_items
     WHERE seen_at > now() - interval '30 days' AND (
       (kind = 'threatfox' AND (lower(data->>'ioc') = lower($1)
         OR (data->>'ioc_type' = 'ip:port' AND split_part(data->>'ioc', ':', 1) = $1)))
       OR (kind = 'urlhaus' AND (data->>'url' = $1 OR lower(data->>'host') = lower($1)))
       OR (kind = 'malwarebazaar' AND uid = lower($1)))
     ORDER BY seen_at DESC LIMIT 20`,
    [q],
  );
  return found.map((r) => ({
    feed: FEEDS[r.kind],
    indicator: text(r.data.ioc) ?? text(r.data.url) ?? r.uid,
    malware: text(r.data.malware) ?? text(r.data.signature),
    threat: text(r.data.threat_type) ?? text(r.data.threat),
    tags: Array.isArray(r.data.tags) ? r.data.tags.map(String) : undefined,
    stored: new Date(r.seen_at).toISOString(),
  }));
}

/** EPSS score, CISA KEV entry and NVD record of one CVE, each only if stored recently enough. */
export async function storedCve(id: string): Promise<StoredCve> {
  const out: StoredCve = {};
  const found = await rows(
    `SELECT kind, uid, data, risk, seen_at FROM feed_items
     WHERE uid = $1 AND ((kind IN ('epss', 'kev') AND seen_at > now() - interval '3 days') OR kind = 'cve')`,
    [id.toUpperCase()],
  );
  for (const r of found) {
    if (r.kind === 'epss' && typeof r.data.epss === 'number') {
      out.epss = r.data.epss;
      if (typeof r.data.percentile === 'number') out.epss_percentile = r.data.percentile;
    } else if (r.kind === 'kev') {
      out.kev_added = text(r.data.dateAdded);
    } else if (r.kind === 'cve') {
      out.nvd = { description: text(r.data.description), published: text(r.data.published), cvss: r.risk == null ? null : r.risk / 10 };
    }
  }
  return out;
}
