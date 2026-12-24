'use client';

import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { EurepocIncident, EurepocPost } from '@/lib/eurepoc';

interface List { q: string; items: EurepocIncident[]; total: number; all: number; error?: string }

/** The EuRepoC tab of the Local Intel panel: new publications, then incidents, newest first. */
export default function EurepocPanel() {
  const [q, setQ] = useState('');
  const [list, setList] = useState<List | null>(null);
  const [posts, setPosts] = useState<EurepocPost[]>([]);

  useEffect(() => {
    fetch('/api/intel/eurepoc-news').then((r) => r.json()).then((d) => setPosts(d.items ?? [])).catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      fetch(`/api/intel/eurepoc?view=list&q=${encodeURIComponent(q)}`)
        .then((r) => r.json())
        .then((d) => { if (!cancelled) setList({ ...d, q }); })
        .catch(() => { if (!cancelled) setList({ q, items: [], total: 0, all: 0, error: 'OSIRIS is not reachable' }); });
    }, q ? 300 : 0);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q]);

  return (
    <div>
      {posts.length > 0 && !q && (
        <div className="mb-2 pb-1.5 border-b border-black/10">
          {posts.slice(0, 3).map((p) => (
            <a key={p.url} href={p.url} target="_blank" rel="noreferrer" className="flex justify-between gap-2 py-0.5 text-[9px] text-[#C2185B] hover:underline">
              <span>{p.title}</span><span className="shrink-0 text-[var(--text-muted)]">{p.date}</span>
            </a>
          ))}
        </div>
      )}
      <input aria-label="Search EuRepoC incidents" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search, e.g. Taiwan or ransomware"
        className="w-full mb-1.5 px-1.5 py-1 rounded border border-black/15 bg-transparent text-[10px] text-[var(--text-primary)]" />

      {!list && <div className="text-center text-[var(--text-muted)] py-6 text-[9px]">Loading…</div>}
      {list?.error && <div className="text-center text-[var(--text-muted)] py-6 text-[9px]">{list.error}</div>}
      {list && !list.error && (
        <div className="text-[8px] text-[var(--text-muted)] mb-1.5">
          {list.q !== q ? 'Searching…' : list.total > list.items.length ? `Newest ${list.items.length} of ${list.total.toLocaleString('en')}` : `${list.total} found`} · source: EuRepoC
        </div>
      )}

      {list?.items.map((i) => (
        <div key={i.id} title={i.description} className="mb-1.5 p-2 rounded bg-black/[0.03] border border-black/5">
          <div className="flex justify-between items-start gap-2">
            <span className="font-bold text-[var(--text-primary)] leading-snug">{i.name}</span>
            {i.url && (
              <a href={i.url} target="_blank" rel="noreferrer" aria-label="Open the source" className="shrink-0 mt-0.5 text-[#C2185B]">
                <ExternalLink className="w-2.5 h-2.5" />
              </a>
            )}
          </div>
          <div className="text-[9px] text-[var(--text-muted)] mt-0.5">{i.type}</div>
          <div className="text-[8px] text-[var(--text-muted)] mt-1 flex gap-x-2 flex-wrap">
            {i.start && <span>{i.start}</span>}
            {i.country && <span className="text-[#1A73E8]">{i.country}</span>}
            <span>{i.initiator && !/^not a/i.test(i.initiator) ? `from ${i.initiator}` : 'attacker not named'}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
