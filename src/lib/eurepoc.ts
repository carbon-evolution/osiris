import { promises as fs } from 'node:fs';
import { INTEL_PATHS, readText, parseCsv, indexMap } from './intelSources';

export interface EurepocIncident {
  id: string;
  name: string;
  description: string;
  /** ISO date, or '' when EuRepoC has none. Its first-of-month dates often mean "that month". */
  start: string;
  type: string;
  victim: string;
  country: string;
  alpha2: string;
  sector: string;
  initiator: string;
  initiatorCategory: string;
  url: string;
}

/** `11.12.2024` (dataset 1.3) and `2026-12-20` (table export), both as ISO. */
export function isoDate(s: string): string {
  const dmy = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  return /^\d{4}-\d{2}-\d{2}/.exec(s)?.[0] ?? '';
}

/** One entry per incident (the 1.3 CSV can hold one row per attribution), newest first. */
export function parseIncidents(csv: string): EurepocIncident[] {
  const { header, rows } = parseCsv(csv.replace(/^\uFEFF/, ''));
  const ix = indexMap(header);
  const byId = new Map<string, EurepocIncident>();
  for (const r of rows) {
    const get = (k: string) => (ix[k] != null ? (r[ix[k]] ?? '').trim() : '');
    const id = get('incident_id');
    if (!id || byId.has(id)) continue;
    byId.set(id, {
      id,
      name: get('name') || `Incident ${id}`,
      description: get('description'),
      start: isoDate(get('start_date')),
      type: get('incident_type') || 'Cyber incident',
      victim: get('receiver_name'),
      country: get('receiver_country'),
      alpha2: get('receiver_country_alpha_2_code'),
      sector: get('receiver_category'),
      initiator: get('initiator_country'),
      initiatorCategory: get('initiator_category'),
      url: get('sources_url').split(/;\s*/).find((u) => /^https?:\/\//i.test(u)) ?? '',
    });
  }
  return [...byId.values()].sort((a, b) => b.start.localeCompare(a.start));
}

/** Incidents that contain every word of `q` in their name, victim, country, sector, type or initiator. */
export function searchIncidents(all: EurepocIncident[], q: string): EurepocIncident[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return all;
  return all.filter((i) => {
    const text = `${i.name} ${i.victim} ${i.country} ${i.sector} ${i.type} ${i.initiator}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

interface Dataset { incidents: EurepocIncident[]; source: string }
let loaded: { key: string; data: Dataset } | null = null;

/** The newer export when there is one, else dataset 1.3; null when neither is readable. Parsed again only when the file changes. */
export async function loadEurepoc(): Promise<Dataset | null> {
  const files = [
    { file: INTEL_PATHS.eurepocLatest(), source: 'EuRepoC table export (local)' },
    { file: INTEL_PATHS.eurepocCsv(), source: 'EuRepoC global dataset 1.3 (local)' },
  ];
  for (const { file, source } of files) {
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.size) continue;
    const key = `${file}:${stat.mtimeMs}:${stat.size}`;
    if (loaded?.key === key) return loaded.data;
    const text = await readText(file);
    if (!text) continue;
    loaded = { key, data: { incidents: parseIncidents(text), source } };
    return loaded.data;
  }
  return null;
}

export interface EurepocPost { title: string; url: string; date: string }

/** English posts from EuRepoC's WordPress list: title, link and date only. */
export function eurepocPosts(raw: unknown): EurepocPost[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((p: { date?: unknown; link?: unknown; title?: { rendered?: unknown } }) => {
    const url = typeof p?.link === 'string' ? p.link : '';
    const title = typeof p?.title?.rendered === 'string' ? p.title.rendered : '';
    if (!title || !/^https:\/\/eurepoc\.eu\/(?!(?:pl|de)\/)/.test(url)) return [];
    const text = title.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
    return [{ title: text, url, date: String(p.date ?? '').slice(0, 10) }];
  });
}
