'use client';

import { useEffect, useState } from 'react';
import type { ThothNews } from './thoth';

/** News from /api/thoth, reloaded every 10 minutes. `query` picks the view; `failed` means THOTH did not answer. */
export function useThoth(query: string): { news: ThothNews | null; failed: boolean } {
  const [state, setState] = useState<{ query: string; news: ThothNews | null; failed: boolean }>({ query, news: null, failed: false });

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/thoth?${query}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const news = (await res.json()) as ThothNews;
        if (!cancelled) setState({ query, news, failed: false });
      } catch {
        // Keep what this view already shows.
        if (!cancelled) setState((s) => ({ query, news: s.query === query ? s.news : null, failed: true }));
      }
    };
    void load();
    const iv = setInterval(load, 600_000);
    return () => { cancelled = true; clearInterval(iv); };
  }, [query]);

  return state.query === query ? state : { news: null, failed: false };
}
