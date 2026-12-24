/**
 * THOTH (https://github.com/carbon-evolution/THOTH): the local cyber news stack.
 * Its read-only API gives headlines with a topic and a severity; OSIRIS shows them in
 * the Local Intel and Live Alerts panels. Set THOTH_URL when it is not on this machine.
 */
export const THOTH_TOPICS = [
  { id: 'ot', label: 'OT / ICS security' },
  { id: 'all', label: 'All topics' },
  { id: 'ransomware', label: 'Ransomware' },
  { id: 'breach', label: 'Data breaches' },
  { id: 'cyberattack', label: 'Cyberattacks' },
  { id: 'vulnerability', label: 'Vulnerabilities' },
  { id: 'malware', label: 'Malware' },
  { id: 'cloud', label: 'Cloud security' },
  { id: 'identity', label: 'Identity security' },
  { id: 'ai', label: 'AI security' },
  { id: 'network', label: 'Network security' },
  { id: 'regulation', label: 'Regulation & standards' },
  { id: 'fraud', label: 'Fraud & phishing' },
] as const;

export interface ThothItem {
  id: number;
  title: string;
  url: string;
  source: string;
  /** Country of the outlet, not of the incident. */
  country: string;
  language: string;
  published: string;
  severity: string;
  cves: string[];
}

export interface ThothNews { items: ThothItem[]; total: number; days: number }

export function thothBase(): string {
  return (process.env.THOTH_URL || 'http://localhost:8787').replace(/\/+$/, '');
}

/** The THOTH query for a view, or null for an unknown topic. */
export function thothQuery(topic: string, alertsOnly: boolean, englishOnly: boolean): URLSearchParams | null {
  if (!THOTH_TOPICS.some((t) => t.id === topic)) return null;
  const q = new URLSearchParams({ days: topic === 'all' || alertsOnly ? '7' : '30', limit: '100' });
  if (topic !== 'all') q.set('category', topic);
  if (alertsOnly) q.set('severity', 'critical,high');
  if (englishOnly) q.set('language', 'en');
  return q;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** THOTH articles as panel rows. A row without a web link or a headline is dropped. */
export function thothItems(raw: unknown): ThothItem[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Record<string, unknown>[]).flatMap((a) => {
    const title = text(a.title_en) || text(a.title);
    const url = text(a.url);
    if (!title || !/^https?:\/\//i.test(url)) return [];
    return [{
      id: Number(a.id), title, url,
      source: text(a.publisher) || text(a.source_name),
      country: text(a.country), language: text(a.language),
      published: text(a.published_at), severity: text(a.severity).toLowerCase(),
      cves: Array.isArray(a.cves) ? a.cves.filter((c): c is string => typeof c === 'string').slice(0, 3) : [],
    }];
  });
}
