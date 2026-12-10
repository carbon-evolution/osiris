import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { nextIp } from '@/test/http';

// Gemini SDK stand-in: records the API key and prompt, answers or throws on demand.
const gemini = vi.hoisted(() => ({
  keys: [] as string[],
  prompts: [] as string[],
  configs: [] as Record<string, unknown>[],
  next: null as null | Error,
}));
vi.mock('@google/generative-ai', () => ({
  GoogleGenerativeAI: class {
    constructor(key: string) { gemini.keys.push(key); }
    getGenerativeModel(cfg: Record<string, unknown>) {
      gemini.configs.push(cfg);
      return {
        generateContent: async (prompt: string) => {
          gemini.prompts.push(prompt);
          if (gemini.next) throw gemini.next;
          return { response: { text: () => 'ANALYST ANSWER' } };
        },
      };
    }
  },
}));
vi.mock('@/lib/db/redis', () => ({ getRedis: () => ({ status: 'end' }) }));
vi.mock('@/lib/audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('@/app/api/temperature/route', () => ({
  getTemperaturePayload: vi.fn(async () => ({
    features: [
      { geometry: { coordinates: [10, 20] }, properties: { temp: 30.5, kind: 'ocean' } },
      { geometry: { coordinates: [11, 21] }, properties: { temp: -2, kind: 'ocean' } },
      { geometry: { coordinates: [12, 22] }, properties: { temp: 45, kind: 'land' } },
    ],
    meta: { tempMin: -2, tempMax: 45, generatedAt: '2026-12-10T00:00:00Z' },
  })),
}));

const { POST: analyze } = await import('./analyze/route');
const { POST: briefing } = await import('./briefing/route');

const context = {
  timestamp: '2026-12-10T00:00:00Z',
  earthquakes: [{ id: 'q', magnitude: 6.1, location: 'Off Hualien', latitude: 23.9, longitude: 121.6, depth: 10, timestamp: 't', tsunami: true, felt: null, alert: 'orange' }],
  news: [{ id: 'n', title: 'Port closed', description: '', link: '', published: 'p', source: 'CNA', risk_score: 7, coords: [25.03, 121.56], machine_assessment: null }],
  threats: [],
  cyberAlerts: [{ id: 'CVE-2024-3094', name: 'xz', vendor: 'tukaani', product: 'xz', severity: 'CRITICAL', date: 'd', due: 'due', source: 'KEV' }],
  feeds: [{ label: 'AVIATION', total: 500, lines: ['CIV BAW283 @51.4,-0.4'] }],
};

function post(body: unknown, opts: { ip?: string; key?: string; headers?: Record<string, string> } = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  return new NextRequest('http://x/api/ai/analyze', {
    method: 'POST',
    body: raw,
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': opts.ip ?? nextIp(),
      ...(opts.key ? { 'x-gemini-key': opts.key } : {}),
      ...opts.headers,
    },
  });
}

beforeEach(() => {
  vi.stubEnv('TRUST_PROXY_HEADERS', 'true');
  vi.stubEnv('GEMINI_API_KEY_1', 'env-key-1');
  vi.stubEnv('GEMINI_API_KEY_2', 'env-key-2');
  gemini.keys = [];
  gemini.prompts = [];
  gemini.configs = [];
  gemini.next = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('POST /api/ai/analyze', () => {
  it('answers with the model output and serialises the dashboard context into the prompt', async () => {
    const res = await analyze(post({ query: '  What is happening near Taiwan? ', context }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ analysis: 'ANALYST ANSWER', model: 'gemini-2.5-flash' });
    const prompt = gemini.prompts[0];
    expect(prompt).toContain('M6.1 | Off Hualien | 23.90,121.60 | Depth:10km | t ⚠️TSUNAMI [ALERT:ORANGE]');
    expect(prompt).toContain('RISK:7/10 | CNA | Port closed | GEO:25.03,121.56');
    expect(prompt).toContain('CVE-2024-3094 | CRITICAL | tukaani/xz | xz | Due:due');
    expect(prompt).toContain('[AVIATION — 500 tracked, showing 1]');
    expect(prompt).toContain('## ANALYST QUERY\nWhat is happening near Taiwan?');
    // Temperature enrichment from the (mocked) global grid.
    expect(prompt).toContain('Range: -2.0°C to 45.0°C');
    expect(prompt).toContain('Warmest sea: 30.5°C @ 20.0,10.0');
    expect(gemini.configs[0]).toMatchObject({ model: 'gemini-2.5-flash', generationConfig: { temperature: 0.2 } });
  });

  it("prefers the caller's own key and rotates through the operator's keys otherwise", async () => {
    await analyze(post({ query: 'q', context }, { key: 'user-key' }));
    await analyze(post({ query: 'q', context }));
    await analyze(post({ query: 'q', context }));
    expect(gemini.keys[0]).toBe('user-key');
    expect(new Set(gemini.keys.slice(1))).toEqual(new Set(['env-key-1', 'env-key-2']));
  });

  it('503s when no key is available', async () => {
    vi.stubEnv('GEMINI_API_KEY_1', '');
    vi.stubEnv('GEMINI_API_KEY_2', '');
    const res = await analyze(post({ query: 'q', context }));
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe('NO_API_KEY');
  });

  it.each([
    ['non-JSON body', 'not json', 400, 'INVALID_BODY'],
    ['a JSON string', '"a string"', 400, 'INVALID_BODY'],
    ['no query', { context }, 400, 'MISSING_QUERY'],
    ['a blank query', { query: '   ', context }, 400, 'MISSING_QUERY'],
    ['no context', { query: 'q' }, 400, 'MISSING_CONTEXT'],
    ['a 4,001-char query', { query: 'x'.repeat(4_001), context }, 413, 'QUERY_TOO_LONG'],
    ['a >1 MB body', { query: 'q', context: { ...context, pad: 'x'.repeat(1_000_001) } }, 413, 'BODY_TOO_LARGE'],
  ])('refuses %s without calling Gemini', async (_label, body, status, code) => {
    const res = await analyze(post(body));
    expect(res.status).toBe(status);
    expect((await res.json()).code).toBe(code);
    expect(gemini.prompts).toHaveLength(0);
  });

  it('refuses a declared oversize Content-Length before reading the body', async () => {
    const res = await analyze(post({ query: 'q', context }, { headers: { 'content-length': '5000000' } }));
    expect(res.status).toBe(413);
  });

  it('holds the 5/min per-client limit even when X-Forwarded-For is rotated (#102)', async () => {
    vi.stubEnv('TRUST_PROXY_HEADERS', '');
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await analyze(post({ query: 'q', context }))).status);
    expect(statuses.slice(0, 5).every(s => s === 200)).toBe(true);
    expect(statuses[5]).toBe(429);
  });

  it.each([
    ['API key not valid. Please pass a valid API key.', 401, 'INVALID_KEY'],
    ['[429] RESOURCE_EXHAUSTED: quota', 429, 'QUOTA_EXHAUSTED'],
    ['Candidate was blocked due to SAFETY', 422, 'SAFETY_BLOCKED'],
    ['fetch failed: getaddrinfo ENOTFOUND internal.example', 500, 'ANALYSIS_FAILED'],
  ])('maps Gemini error %j to %d without echoing it', async (message, status, code) => {
    gemini.next = new Error(message);
    const res = await analyze(post({ query: 'q', context }));
    expect(res.status).toBe(status);
    const body = await res.json();
    expect(body.code).toBe(code);
    expect(JSON.stringify(body)).not.toContain(message);
  });

  it('caps caller-supplied feed groups and line length in the prompt', async () => {
    // ~850 KB: under the body cap, far over what the dashboard sends.
    const feeds = Array.from({ length: 60 }, (_, i) => ({ label: `G${i}`, total: 100, lines: Array.from({ length: 45 }, () => 'y'.repeat(310)) }));
    await analyze(post({ query: 'q', context: { ...context, feeds } }));
    const prompt = gemini.prompts[0];
    expect(prompt).toContain('[G39 — 100 tracked, showing 40]');
    expect(prompt).not.toContain('[G40 ');
    expect(prompt).not.toContain('y'.repeat(301));
  });

  it('tolerates a context with missing arrays', async () => {
    const res = await analyze(post({ query: 'q', context: { timestamp: 'now' } }));
    expect(res.status).toBe(200);
  });
});

describe('POST /api/ai/briefing', () => {
  const brief = (body: unknown, opts?: Parameters<typeof post>[1]) => briefing(post(body, opts));

  it('generates a briefing from the context', async () => {
    const res = await brief({ context });
    expect(await res.json()).toMatchObject({ briefing: 'ANALYST ANSWER' });
    expect(gemini.prompts[0]).toContain('## OSIRIS INTELLIGENCE BRIEFING');
    expect(gemini.prompts[0]).toContain('Off Hualien');
  });

  it('validates the body and size', async () => {
    expect((await brief('nope')).status).toBe(400);
    expect((await brief({})).status).toBe(400);
    expect((await brief({ context: { pad: 'x'.repeat(1_000_001) } })).status).toBe(413);
    expect(gemini.prompts).toHaveLength(0);
  });

  it('holds the 5/min limit against forged X-Forwarded-For', async () => {
    vi.stubEnv('TRUST_PROXY_HEADERS', '');
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await brief({ context })).status);
    expect(statuses[5]).toBe(429);
  });

  it('maps quota errors and hides others', async () => {
    gemini.next = new Error('RESOURCE_EXHAUSTED');
    expect((await brief({ context })).status).toBe(429);
    gemini.next = new Error('socket hang up at 10.0.0.7');
    const res = await brief({ context });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('10.0.0.7');
  });

  it('503s without any key', async () => {
    vi.stubEnv('GEMINI_API_KEY_1', '');
    vi.stubEnv('GEMINI_API_KEY_2', '');
    expect((await brief({ context })).status).toBe(503);
  });
});
