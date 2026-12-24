'use client';

import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { THOTH_TOPICS } from '@/lib/thoth';
import { useThoth } from '@/lib/useThoth';

const SEV: Record<string, string> = { critical: '#D50032', high: '#C25E00', medium: '#8A6D00', low: '#5F6368' };

/** `2026-12-23T16:54:00+00:00` as `2026-12-23 16:54 UTC`. */
export function newsTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** The News tab of the Local Intel panel: THOTH headlines by topic. */
export default function ThothNews() {
  const [topic, setTopic] = useState('ot');
  const [english, setEnglish] = useState(true);
  const { news, failed } = useThoth(`topic=${topic}${english ? '&lang=en' : ''}`);

  return (
    <div>
      <div className="flex items-center gap-2 mb-1.5">
        <select aria-label="News topic" value={topic} onChange={(e) => setTopic(e.target.value)}
          className="flex-1 min-w-0 px-1.5 py-1 rounded border border-black/15 bg-transparent text-[10px] text-[var(--text-primary)]">
          {THOTH_TOPICS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
        <label className="flex items-center gap-1 text-[9px] text-[var(--text-muted)] cursor-pointer">
          <input type="checkbox" checked={english} onChange={(e) => setEnglish(e.target.checked)} /> English only
        </label>
      </div>

      {news && (
        <div className="text-[8px] text-[var(--text-muted)] mb-1.5">
          {news.total > news.items.length ? `Newest ${news.items.length} of ${news.total}` : `${news.total} stories`} · last {news.days} days · THOTH
          {failed && ' · not updating: THOTH is not reachable'}
        </div>
      )}
      {!news && (
        <div className="text-center text-[var(--text-muted)] py-6 text-[9px]">
          {failed ? 'THOTH is not reachable. Start it (docker compose up -d in its folder) or set THOTH_URL.' : 'Loading…'}
        </div>
      )}
      {news?.items.length === 0 && <div className="text-center text-[var(--text-muted)] py-6 text-[9px]">No stories for this choice.</div>}

      {news?.items.map((it) => (
        <a key={it.id} href={it.url} target="_blank" rel="noreferrer"
          className="block mb-1.5 p-2 rounded bg-black/[0.03] border border-black/5 hover:bg-black/[0.06]">
          <div className="flex justify-between items-start gap-2">
            <span className="font-bold text-[var(--text-primary)] leading-snug" lang={it.language || undefined}>{it.title}</span>
            <ExternalLink className="w-2.5 h-2.5 mt-0.5 shrink-0 text-[#C2185B]" />
          </div>
          <div className="text-[8px] text-[var(--text-muted)] mt-1 flex gap-x-2 flex-wrap">
            {it.severity && <span className="font-bold uppercase" style={{ color: SEV[it.severity] ?? '#5F6368' }}>{it.severity}</span>}
            <span>{it.source}</span>
            <span>{newsTime(it.published)}</span>
            {it.cves.map((c) => <span key={c} className="text-[#1A73E8]">{c}</span>)}
          </div>
        </a>
      ))}
    </div>
  );
}
