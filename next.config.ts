import type { NextConfig } from "next";
import { API_CSP } from "./src/lib/csp";

// Content-Security-Policy: pages get a per-request nonce policy from
// src/middleware.ts (built in src/lib/csp.ts); API responses get a deny-all
// policy below.

// Deny browser features OSIRIS does not use. fullscreen (F-key shortcut and
// camera players), autoplay and encrypted-media are delegated to embedded
// players via their iframe `allow` attribute, so their allowlist must permit
// cross-origin frames; clipboard-write is used by the share panel.
const permissionsPolicy = [
  'accelerometer=()',
  'autoplay=*',
  'camera=()',
  'clipboard-read=()',
  'clipboard-write=(self)',
  'display-capture=()',
  'encrypted-media=*',
  'fullscreen=*',
  'geolocation=()',
  'gyroscope=()',
  'hid=()',
  'magnetometer=()',
  'microphone=()',
  'midi=()',
  'payment=()',
  'publickey-credentials-get=()',
  'screen-wake-lock=()',
  'serial=()',
  'usb=()',
  'xr-spatial-tracking=()',
  'browsing-topics=()',
].join(', ');

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  serverExternalPackages: ['ws'],
  // No component uses next/image, so the /_next/image optimizer is turned off.
  // It previously allowed any https host, which made it an open fetch proxy
  // and exposed Next's image-optimizer SSRF/RCE advisories.
  images: {
    unoptimized: true,
  },
  async headers() {
    return [
      {
        source: '/api/:path*',
        headers: [{ key: 'Content-Security-Policy', value: API_CSP }],
      },
      {
        source: '/(.*)',
        headers: [
          { key: 'Permissions-Policy', value: permissionsPolicy },
          // Isolate the browsing context from cross-origin popups/openers.
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          // Only OSIRIS itself loads its assets/API (CasaOS/social metadata
          // point at GitHub raw or are fetched server-side, where CORP is not
          // enforced). COEP is deliberately not set: require-corp/credentialless
          // would block the third-party camera images, HLS video and embedded
          // players that send no CORP/CORS headers.
          { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'X-XSS-Protection', value: '1; mode=block' },
        ],
      },
    ];
  },
};

export default nextConfig;
