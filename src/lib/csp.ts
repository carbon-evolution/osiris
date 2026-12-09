// Content-Security-Policy for OSIRIS pages. Built per request by src/middleware.ts
// so every page gets a fresh script nonce. Kept as a list so each directive can be
// justified (see issue #93 and the OWASP ZAP baseline in .github/workflows/zap.yml).
//
// - script-src: no 'unsafe-inline'. Next.js puts the nonce on its own inline
//   bootstrap/RSC scripts (it reads it from this header), and 'strict-dynamic'
//   lets those trusted scripts load the app's chunks. Map popups use data-*
//   attributes plus a delegated listener instead of inline onclick handlers.
//   'unsafe-eval' is only needed by Next dev (HMR / React refresh).
// - style-src keeps 'unsafe-inline': React style props, MapLibre and the map popup
//   HTML set inline style attributes, which nonces cannot cover. CSS cannot run
//   script, so this is accepted; scripts are what the policy protects.
// - img/media/frame/connect allow any https: origin because CCTV snapshots, HLS
//   streams (fetched by hls.js, hence connect-src) and embedded camera players come
//   from hundreds of data-driven camera hosts that are not known at build time.
//   None of these directives can execute script in this origin.

export function buildCsp(nonce: string, isDev: boolean): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https:",
    `connect-src 'self' https:${isDev ? ' ws: wss:' : ''}`,
    "frame-src 'self' https:",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    'upgrade-insecure-requests',
  ].join('; ');
}

/** CSP for API responses (JSON, proxied images): nothing may run or be framed. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";

/** 128 random bits, base64. */
export function makeNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
