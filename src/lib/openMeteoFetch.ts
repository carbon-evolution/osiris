/**
 * fetch() for every Open-Meteo service. The free tier answers 429 "Too many concurrent
 * requests" when OSIRIS's temperature grid, air quality and place reports overlap (#153),
 * so all of them share two slots. A slot is held until the body has arrived.
 */
const SLOTS = 2;

interface Gate { active: number; waiting: (() => void)[] }
// Next.js can load this module once per route; the limit has to hold across all of them.
const store = globalThis as typeof globalThis & { __openMeteoGate?: Gate };
const gate: Gate = (store.__openMeteoGate ??= { active: 0, waiting: [] });

export async function openMeteoFetch(url: string, timeoutMs: number): Promise<Response> {
  if (gate.active >= SLOTS) await new Promise<void>((r) => gate.waiting.push(r)); // the slot is handed over
  else gate.active++;
  try {
    // The timeout starts with the request, not while waiting for a slot.
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    const body = await res.arrayBuffer();
    const headers = new Headers(res.headers);
    // Another program on this address can still take the slots. That passes in a moment,
    // but the reply's reset time is that of the minute budget; say so for fetchWithRetry.
    const reason = res.status === 429 ? new TextDecoder().decode(body) : '';
    if (reason.includes('concurrent')) headers.set('retry-after', '2');
    // The hour's or day's allowance is gone: waiting a minute does not help, so answer
    // with a status that fetchWithRetry does not retry.
    const usedUp = /hourly|daily/i.test(reason);
    return new Response(body, { status: usedUp ? 403 : res.status, headers });
  } finally {
    const next = gate.waiting.shift();
    if (next) next();
    else gate.active--;
  }
}
