import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { stubFetch } from '@/test/http';

// DNS is mocked so safeFetch's host validation resolves every name publicly.
vi.mock('node:dns/promises', () => ({ lookup: vi.fn(async () => [{ address: '93.184.215.14', family: 4 }]) }));

const { GET: proxy } = await import('./proxy/route');
const { GET: hls } = await import('./hls/route');

const req = (route: string, url: string) => new Request(`http://x/api/cctv/${route}?url=${encodeURIComponent(url)}`);
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

/** A multipart/x-mixed-replace body delivered in the given chunks. */
function mjpeg(chunks: string[], boundary = 'myboundary', declared = boundary) {
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (const ch of chunks) c.enqueue(Buffer.from(ch, 'latin1'));
      c.close();
    },
  });
  return new Response(stream, { headers: { 'content-type': `multipart/x-mixed-replace; boundary=${declared}` } });
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('cctv/proxy', () => {
  it.each([
    ['', 400],
    ['not a url', 400],
    ['https://evil.example/cam.jpg', 403],
    ['https://cctvn.freeway.gov.tw.evil.example/x', 403],
    ['http://169.254.169.254/latest/meta-data/', 403],
  ])('refuses %j with %d before any fetch', async (url, status) => {
    const { calls } = stubFetch(() => new Response('x'));
    const r = url ? req('proxy', url) : new Request('http://x/api/cctv/proxy');
    expect((await proxy(r)).status).toBe(status);
    expect(calls).toHaveLength(0);
  });

  it('passes a single image through and upgrades Taiwan freeway http:// to https', async () => {
    const { calls } = stubFetch(() => new Response('JPEGDATA', { headers: { 'content-type': 'image/jpeg' } }));
    const res = await proxy(req('proxy', 'http://cctvn.freeway.gov.tw/abc/snapshot'));
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('JPEGDATA');
    expect(calls[0].url).toBe('https://cctvn.freeway.gov.tw/abc/snapshot');
  });

  it('sends the Referer eismoinfo.lt requires', async () => {
    const { calls } = stubFetch(() => new Response('img', { headers: { 'content-type': 'image/png' } }));
    await proxy(req('proxy', 'https://eismoinfo.lt/cam/1.jpg'));
    expect(new Headers(calls[0].init?.headers).get('referer')).toBe('https://eismoinfo.lt/');
  });

  it('extracts the first JPEG frame from an MJPEG stream split across chunks', async () => {
    stubFetch(() => mjpeg([
      '--myboundary\r\nContent-Type: image/jpeg\r\n\r\nFRA',
      'ME1\r\n--myboundary\r\nContent-Type: image/jpeg\r\n\r\nFRAME2\r\n',
    ]));
    const res = await proxy(req('proxy', 'https://cctvc.freeway.gov.tw/live'));
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await res.arrayBuffer()).toString('latin1')).toBe('FRAME1');
  });

  it('accepts a boundary declared with leading dashes', async () => {
    stubFetch(() => mjpeg(['--myboundary\r\n\r\nF1\r\n--myboundary\r\n\r\nF2'], 'myboundary', '--myboundary'));
    const res = await proxy(req('proxy', 'https://cctvs.freeway.gov.tw/live'));
    expect(Buffer.from(await res.arrayBuffer()).toString('latin1')).toBe('F1');
  });

  it('502s when the stream ends without a complete frame or has no boundary', async () => {
    stubFetch(() => mjpeg(['--myboundary\r\n\r\nPARTIAL']));
    expect(await (await proxy(req('proxy', 'https://cctvs.freeway.gov.tw/live'))).json()).toEqual({ error: 'no frame' });
    stubFetch(() => new Response('x', { headers: { 'content-type': 'multipart/x-mixed-replace' } }));
    expect(await (await proxy(req('proxy', 'https://cctvs.freeway.gov.tw/live'))).json()).toEqual({ error: 'no boundary' });
  });

  it('reports upstream HTTP errors without the body', async () => {
    stubFetch(() => new Response('internal stack trace', { status: 500 }));
    const res = await proxy(req('proxy', 'https://glider.dk/cam.jpg'));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'upstream_error', status: 500 });
  });

  it('follows a redirect that stays on the allowlist', async () => {
    stubFetch((url) => url.startsWith('https://glider.dk/')
      ? redirect('https://lemvig.com/cam.jpg')
      : new Response('ok', { headers: { 'content-type': 'image/jpeg' } }));
    expect((await proxy(req('proxy', 'https://glider.dk/cam.jpg'))).status).toBe(200);
  });

  it('refuses a redirect off the allowlist, without echoing the reason (#101)', async () => {
    const { calls } = stubFetch((url) => url.startsWith('https://glider.dk/')
      ? redirect('https://attacker.example/payload')
      : new Response('pwned', { headers: { 'content-type': 'image/jpeg' } }));
    const res = await proxy(req('proxy', 'https://glider.dk/cam.jpg'));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'upstream_failed' });
    expect(calls.map(c => c.url)).toEqual(['https://glider.dk/cam.jpg']);
    expect(String(warn.mock.calls[0][0])).toContain('host not allowed');
  });

  it('maps an aborted fetch to 504', async () => {
    stubFetch(() => { throw new DOMException('The operation was aborted', 'AbortError'); });
    expect((await proxy(req('proxy', 'https://glider.dk/cam.jpg'))).status).toBe(504);
  });
});

describe('cctv/hls', () => {
  const base = 'https://jmlive.jasamarga.com/hls/5/abc/index.m3u8';

  it.each([['https://evil.example/x.m3u8', 403], ['::bad', 400]])('refuses %j', async (url, status) => {
    const { calls } = stubFetch(() => new Response(''));
    expect((await hls(req('hls', url))).status).toBe(status);
    expect(calls).toHaveLength(0);
  });

  it('rewrites every playlist URL (segments, sub-playlists, URI= attributes) back through the proxy', async () => {
    const playlist = [
      '#EXTM3U',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
      '#EXTINF:2.0,',
      'seg1.ts',
      '',
      '/hls/5/abc/seg2.ts?token=1',
      'https://jmlive.jasamarga.com/other/variant.m3u8',
    ].join('\n');
    const { calls } = stubFetch(() => new Response(playlist, { headers: { 'content-type': 'application/vnd.apple.mpegurl' } }));
    const res = await hls(req('hls', base));
    const lines = (await res.text()).split('\n');
    const p = (u: string) => `/api/cctv/hls?url=${encodeURIComponent(u)}`;
    expect(lines).toEqual([
      '#EXTM3U',
      `#EXT-X-KEY:METHOD=AES-128,URI="${p('https://jmlive.jasamarga.com/hls/5/abc/key.bin')}"`,
      '#EXTINF:2.0,',
      p('https://jmlive.jasamarga.com/hls/5/abc/seg1.ts'),
      '',
      p('https://jmlive.jasamarga.com/hls/5/abc/seg2.ts?token=1'),
      p('https://jmlive.jasamarga.com/other/variant.m3u8'),
    ]);
    expect(res.headers.get('content-type')).toBe('application/vnd.apple.mpegurl');
    expect(new Headers(calls[0].init?.headers).get('referer')).toBe('https://jmlive.jasamarga.com/');
  });

  it('passes segments through with a short cache', async () => {
    stubFetch(() => new Response('TSDATA', { headers: { 'content-type': 'video/mp2t' } }));
    const res = await hls(req('hls', 'https://jmlive.jasamarga.com/hls/5/abc/seg1.ts'));
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('TSDATA');
    expect(res.headers.get('cache-control')).toBe('public, max-age=5');
  });

  it('refuses a redirect off the allowlist (#101) and hides the reason', async () => {
    stubFetch(() => redirect('https://attacker.example/x.ts'));
    const res = await hls(req('hls', base));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'upstream_failed' });
  });

  it('reports upstream HTTP errors', async () => {
    stubFetch(() => new Response('', { status: 403 }));
    expect(await (await hls(req('hls', base))).json()).toEqual({ error: 'upstream_error', status: 403 });
  });
});
