/** How long a source that stops answering keeps its last good events on the map. */
const KEEP_MS = 6 * 60 * 60 * 1000;

/**
 * Remembers each source's last good events. When a source fails, its earlier events
 * (minus expired alerts) are used, so one slow download doesn't clear them from the map.
 */
export function createLastGood<P extends string, E extends { provider: P; expires?: string }>(
  providers: readonly P[], now: () => number = Date.now,
) {
  const kept = new Map<P, { at: number; events: E[] }>();
  return function fill(events: E[], ok: ReadonlySet<P>): { events: E[]; failed: P[] } {
    const t = now();
    const out = [...events];
    const failed: P[] = [];
    for (const p of providers) {
      if (ok.has(p)) {
        kept.set(p, { at: t, events: events.filter((e) => e.provider === p) });
        continue;
      }
      failed.push(p);
      const last = kept.get(p);
      if (last && t - last.at < KEEP_MS) out.push(...last.events.filter((e) => !e.expires || !(Date.parse(e.expires) <= t)));
    }
    return { events: out, failed };
  };
}
