#!/usr/bin/env node
/**
 * Feed canary for the Malware C2 & Attackers layer (/api/malware).
 *
 * The route swallows each source's failure so one dead feed can't take the
 * layer down, which also means a dead feed goes unnoticed (URLhaus csv_online
 * answered 410 for seven weeks). This probes each upstream directly and exits
 * non-zero when any is down; .github/workflows/feed-canary.yml runs it daily
 * and opens a `feed-down` issue.
 *
 * Usage: node .github/scripts/feed-canary.mjs > summary.md   (prints only the summary table)
 * The abuse.ch API checks run only when URLHAUS_KEY (or the service-specific
 * key) is set, matching the route, which skips them without a key.
 */

const UA = { 'User-Agent': 'OSIRIS feed-canary' };
const abuseKey = (specific) => process.env[specific] || process.env.URLHAUS_KEY;

/** Count the lines that look as expected, and fail when there are too few. */
function rows(text, pattern, min) {
  const n = text.split('\n').filter((l) => pattern.test(l.trim())).length;
  if (n < min) throw new Error(`only ${n} readable rows (expected at least ${min})`);
  return `${n} rows`;
}

const checks = [
  {
    name: 'abuse.ch Feodo Tracker',
    url: 'https://feodotracker.abuse.ch/downloads/ipblocklist.json',
    async check(res) {
      const data = await res.json();
      if (!Array.isArray(data)) throw new Error('response is not a JSON array');
      return `${data.length} entries`;
    },
  },
  {
    name: 'NetAPI Nightwatch',
    url: 'https://netapi.com/api2/?method=compromised&dataset_type=ip&min_sensors=3&format=csv',
    async check(res) {
      const lines = (await res.text()).split('\n').filter((l) => l.trim());
      if (!lines[0]?.startsWith('ip,first_seen,last_seen,')) throw new Error('unexpected CSV header');
      if (lines.length - 1 < 100) throw new Error(`only ${lines.length - 1} rows (expected at least 100)`);
      return `${lines.length - 1} rows`;
    },
  },
  {
    name: 'C2IntelFeeds',
    url: 'https://raw.githubusercontent.com/drb-ra/C2IntelFeeds/master/feeds/IPPortC2s-30day.csv',
    async check(res) { return rows(await res.text(), /^[\d.]+,\d+,/, 20); },
  },
  {
    name: 'ViriBack',
    url: 'https://tracker.viriback.com/dump.php',
    async check(res) { return rows(await res.text(), /,[\d.]+,\d{2}-\d{2}-\d{4}$/, 1000); },
  },
  {
    name: 'Botvrij.eu hashes',
    url: 'https://www.botvrij.eu/data/ioclist.sha256',
    async check(res) { return rows(await res.text(), /^[a-f0-9]{64}\s+# sha256 - /, 1); },
  },
  {
    name: 'urlhaus-filter',
    url: 'https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-domains-online.txt',
    async check(res) { return rows(await res.text(), /^[a-z0-9][a-z0-9.-]*\.[a-z0-9-]+$/, 100); },
  },
  {
    name: 'abuse.ch ThreatFox',
    url: 'https://threatfox-api.abuse.ch/api/v1/',
    key: 'THREATFOX_AUTH_KEY',
    init: (key) => ({ method: 'POST', headers: { 'Auth-Key': key, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'get_iocs', days: 1 }) }),
    async check(res) {
      const data = await res.json();
      if (data.query_status !== 'ok') throw new Error('query_status is not ok');
      return `${data.data?.length ?? 0} IOCs`;
    },
  },
  {
    name: 'abuse.ch MalwareBazaar',
    url: 'https://mb-api.abuse.ch/api/v1/',
    key: 'MALWAREBAZAAR_AUTH_KEY',
    init: (key) => ({ method: 'POST', headers: { 'Auth-Key': key, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ query: 'get_recent', selector: 'time' }) }),
    async check(res) {
      const data = await res.json();
      if (data.query_status !== 'ok') throw new Error('query_status is not ok');
      return `${data.data?.length ?? 0} samples`;
    },
  },
];

const results = [];
for (const c of checks) {
  const key = c.key ? abuseKey(c.key) : undefined;
  if (c.key && !key) { results.push({ name: c.name, status: 'skipped', detail: `no ${c.key} or URLHAUS_KEY` }); continue; }
  try {
    const init = c.init ? c.init(key) : {};
    const res = await fetch(c.url, { ...init, headers: { ...UA, ...init.headers }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    results.push({ name: c.name, status: 'ok', detail: await c.check(res) });
  } catch (e) {
    results.push({ name: c.name, status: 'down', detail: e instanceof Error ? e.message : String(e) });
  }
}

const icon = { ok: '✅', down: '❌', skipped: '⏭️' };
// Details end up in a GitHub issue: keep them to plain text with no markdown
// or table syntax, whatever an upstream (or its error) sends back.
const safe = (text) => String(text).replace(/[^\w .,:()/-]/g, ' ').slice(0, 120);
const summary = [
  '| Source | Status | Detail |',
  '|---|---|---|',
  ...results.map((r) => `| ${r.name} | ${icon[r.status]} ${r.status} | ${safe(r.detail)} |`),

].join('\n');
console.log(summary);
process.exit(results.some((r) => r.status === 'down') ? 1 : 0);
