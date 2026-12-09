# Security assurance case

This document argues why OSIRIS's security requirements are met, and where they are not. Every claim points at
the file that implements it, so it can be checked against the code. It complements the OWASP Top 10 assessment
in [SECURITY.md](../SECURITY.md); this page adds the threat model and the design argument.

*Written 2026-12-10 against `main` at `ab845ff` (after #94, the nonce-based CSP). Re-check it when a new
entry point (route, feed, sidecar) is added.*

## 1. Security requirements

OSIRIS is a public, read-only OSINT dashboard: a Next.js app that fetches open data feeds server-side and draws
them on a MapLibre map. It has no user accounts. Its security requirements are:

- **R1** Anonymous visitors cannot make the server reach internal or arbitrary hosts (no SSRF, no open proxy).
- **R2** Third-party feed content cannot run script in a visitor's browser (no stored/reflected XSS).
- **R3** Operator credentials (provider API keys, webhook secret, scanner token) never reach the browser or logs.
- **R4** Active reconnaissance (the RECON scanner) is not usable by anonymous visitors unless the operator opts in.
- **R5** One failing or slow upstream cannot take the dashboard down, and abuse is rate-limited.
- **R6** What ships is what was reviewed: signed commits, required CI, pinned dependencies, signed releases.

## 2. Threat model

### Assets

- Operator secrets in the server environment: provider API keys (Gemini, Shodan, AbuseIPDB, AIS...),
  `GITHUB_WEBHOOK_SECRET`, `SCANNER_ACCESS_TOKEN`, `SCANNER_KEY`, database credentials.
- The server's network position: its outbound IP and access to the private network, cloud metadata and the
  sidecars (`osiris-intel`, the scanner, Postgres, Redis).
- Visitors' browsers (the map renders text from hundreds of third-party sources) and a visitor's own Gemini key,
  kept in their `localStorage` ([`AiAnalyst.tsx`](../src/components/AiAnalyst.tsx)).
- Availability of the dashboard, and the `audit_log` table, which stores client IPs
  ([`postgres.ts`](../src/lib/db/postgres.ts)).

### Actors

- **Anonymous visitor**: can call every `/api/*` route with any parameters and headers. Includes scripted clients.
- **Hostile or compromised feed**: any of the 40+ upstream sources can return malicious strings, oversized
  payloads, redirects or errors.
- **Cross-site attacker**: a page in the visitor's browser that fires requests at OSIRIS or at `localhost`.
- **Supply-chain attacker**: a malicious npm package, GitHub Action or container base image.
- **Out of scope**: the operator and anyone with shell access to the host; the upstream providers' own security.

### Trust boundaries and entry points

| Boundary | Entry points | Main controls |
|---|---|---|
| Browser -> server | 79 route handlers under [`src/app/api/`](../src/app/api/); query strings, headers (`Host`, `X-Forwarded-For`, `x-gemini-key`, `X-Scanner-Token`) | input validation per route, SSRF guard, rate limits, header trust rules |
| Server -> user-chosen host | `/api/scanner`, `/api/osint/whois`, `/api/cctv/proxy`, `/api/cctv/hls`, `/api/cctv/stream-status`, `/api/proxy-tiles` | host allowlists, [`ssrf-guard.ts`](../src/lib/ssrf-guard.ts) |
| Feed -> server -> browser | every feed parser; map popups in [`OsirisMap.tsx`](../src/components/OsirisMap.tsx) | HTML escaping, CSP |
| Server -> LLM | `/api/ai/analyze`, `/api/ai/briefing` send feed data to Gemini ([`ai-engine.ts`](../src/lib/ai-engine.ts)) | rate limit, escaped rendering of the answer |
| GitHub -> server | `/api/github-webhook` | disabled unless configured, HMAC verification |
| Server -> sidecars | scanner (`SCANNER_URL`), `osiris-intel` ([`intel/server.js`](../intel/server.js)), Postgres, Redis | fixed URLs from config, never from the request |
| Contributor -> `main` | pull requests, GitHub Actions | branch protection, required checks, pinned actions |

## 3. Secure design principles applied (Saltzer and Schroeder)

| Principle | How it is applied |
|---|---|
| **Economy of mechanism** | One SSRF guard ([`ssrf-guard.ts`](../src/lib/ssrf-guard.ts)), one HTML-escaping module ([`htmlSafety.ts`](../src/lib/htmlSafety.ts)), one CSP builder ([`csp.ts`](../src/lib/csp.ts)), one client-IP rule ([`client-ip.ts`](../src/lib/client-ip.ts)) shared by all routes instead of per-route variants. |
| **Fail-safe defaults** | Webhook relay returns 503 until both secret and target are set ([`github-webhook/route.ts`](../src/app/api/github-webhook/route.ts)); the scanner refuses remote clients unless a token or explicit opt-in is configured ([`scanner-access.ts`](../src/lib/scanner-access.ts)); analytics sends nothing unless configured ([`middleware.ts`](../src/middleware.ts)); forwarding headers are ignored unless `TRUST_PROXY_HEADERS` is set ([`client-ip.ts`](../src/lib/client-ip.ts)). |
| **Complete mediation** | `safeFetch` re-validates the host on every redirect hop ([`ssrf-guard.ts`](../src/lib/ssrf-guard.ts)); a fresh CSP nonce is generated for every page request ([`middleware.ts`](../src/middleware.ts)); the scanner checks access on every call. |
| **Open design** | The whole defence is in this public repository; the only secrets are operator-supplied keys and tokens. |
| **Separation of privilege** | Using the scanner needs both the dashboard token (`SCANNER_ACCESS_TOKEN`) and the sidecar key (`SCANNER_KEY`), and the target must still pass the SSRF guard and the scan-type allowlist ([`scanner/route.ts`](../src/app/api/scanner/route.ts)). |
| **Least privilege** | Workflow tokens default to `contents: read` ([`ci.yml`](../.github/workflows/ci.yml)); the container runs as the non-root `nextjs` user ([`Dockerfile`](../Dockerfile)); API responses carry a deny-all CSP ([`csp.ts`](../src/lib/csp.ts), [`next.config.ts`](../next.config.ts)); unused browser features are denied by `Permissions-Policy`. |
| **Least common mechanism** | Server-to-server calls use a fixed internal origin instead of the request's `Host` ([`internalOrigin.ts`](../src/lib/internalOrigin.ts)); each feed has its own timeout and error handling so sources do not share failure. |
| **Psychological acceptability** | Keyless by default; optional keys degrade gracefully; the recon panel asks for the scanner token once per session. |

## 4. How common weaknesses are countered

| Weakness | Counter-measure | Evidence |
|---|---|---|
| **CWE-918 SSRF** (OWASP A01/A10:2021) | User-supplied hosts are canonicalised, matched against private, loopback, link-local/metadata, CGNAT and reserved IPv4/IPv6 ranges, resolved, and every DNS answer is checked; redirects are followed manually and re-checked. Fixed-host proxies use allowlists and refuse redirects. | [`ssrf-guard.ts`](../src/lib/ssrf-guard.ts), [`cctv/proxy/route.ts`](../src/app/api/cctv/proxy/route.ts), [`proxy-tiles/route.ts`](../src/app/api/proxy-tiles/route.ts); tests in [`route-hardening.test.ts`](../src/app/api/route-hardening.test.ts) |
| **CWE-79 XSS** (A03 Injection) | Feed strings are escaped before `Popup.setHTML()`; hrefs are limited to http(s); popup actions use `data-*` attributes and a delegated listener (no inline handlers). The AI answer is escaped before its Markdown is formatted. Defence in depth: nonce-based `script-src` with `'strict-dynamic'` and `script-src-attr 'none'` (#94). | [`htmlSafety.ts`](../src/lib/htmlSafety.ts) + [`htmlSafety.test.ts`](../src/lib/htmlSafety.test.ts), `renderMarkdown` in [`AiAnalyst.tsx`](../src/components/AiAnalyst.tsx), [`csp.ts`](../src/lib/csp.ts) + [`csp.test.ts`](../src/lib/csp.test.ts), [`middleware.ts`](../src/middleware.ts) |
| **CWE-89 SQL injection** | All Postgres access uses parameterised queries (`$1..$n`). | [`audit.ts`](../src/lib/audit.ts), [`feedStore.ts`](../src/lib/feedStore.ts) |
| **SPARQL injection** (intel sidecar) | Identifiers are stripped to a safe character set before they reach Wikidata queries; outbound hosts are allowlisted. | `sanitizeId` and `ALLOWED_DOMAINS` in [`intel/server.js`](../intel/server.js) |
| **CWE-1321 prototype pollution / CWE-20 lookups** | Region, camera and scan-type lookups accept own keys only (`Object.hasOwn`), so `constructor` or `__proto__` cannot select a handler. | [`scanner/route.ts`](../src/app/api/scanner/route.ts); `cctv` cases in [`route-hardening.test.ts`](../src/app/api/route-hardening.test.ts) |
| **CWE-20 input validation** | Path-spliced parameters (IP, callsign, icao24, tile z/x/y) are validated against strict patterns before use. | `osint/ip`, `flight/enrich` and `temperature/tile` routes; [`route-hardening.test.ts`](../src/app/api/route-hardening.test.ts) |
| **CWE-306 / CWE-285 missing authorisation** | The scanner needs a token in a custom header (cannot be sent cross-site without a CORS preflight), compared in constant time; the local-dev exception applies to `next dev` on loopback only and refuses cross-site and forwarded requests. | [`scanner-access.ts`](../src/lib/scanner-access.ts) + [`scanner-access.test.ts`](../src/app/api/scanner-access.test.ts) |
| **CWE-345 / CWE-208 webhook forgery, timing** | HMAC-SHA256 over the raw body, compared with `timingSafeEqual`; non-JSON bodies are refused before forwarding. | [`github-webhook/route.ts`](../src/app/api/github-webhook/route.ts) |
| **CWE-290 / CWE-348 spoofed client IP** | `X-Forwarded-For`, `X-Real-IP` and `CF-Connecting-IP` are ignored unless the operator declares a trusted proxy; then the rightmost (proxy-appended) entry is used. | [`client-ip.ts`](../src/lib/client-ip.ts) + [`client-ip.test.ts`](../src/lib/client-ip.test.ts) |
| **CWE-644 Host header injection** | Internal calls never use the request's `Host`. | [`internalOrigin.ts`](../src/lib/internalOrigin.ts); `stats` case in [`route-hardening.test.ts`](../src/app/api/route-hardening.test.ts) |
| **CWE-770 resource exhaustion** | Per-IP rate limits (Redis-backed `guardRequest` on OSINT sweep, Shodan and AI routes; in-memory `isRateLimited` on the other OSINT tools, entity expansion and the scanner); per-source timeouts; cache-first serving. | [`guard.ts`](../src/lib/guard.ts), [`rateLimit.ts`](../src/lib/rateLimit.ts), [`ssrf-guard.ts`](../src/lib/ssrf-guard.ts), [`cacheFirst.ts`](../src/lib/cacheFirst.ts) |
| **CWE-1021 clickjacking** | `frame-ancestors 'self'`, `X-Frame-Options: SAMEORIGIN`, COOP `same-origin`. | [`csp.ts`](../src/lib/csp.ts), [`next.config.ts`](../next.config.ts) |
| **CWE-798 / CWE-200 secret exposure** | Keys are read from the environment server-side only; `.env*` files are gitignored and excluded from the Docker build; secret scanning with push protection is on. | [`.gitignore`](../.gitignore), [`.dockerignore`](../.dockerignore), [`.env.example`](../.env.example) |
| **Supply chain** (A06/A08) | `npm audit` gate, actions pinned by commit SHA, base images pinned by digest, Dependabot, ClamAV on source and dependencies, CodeQL `security-extended`, signed commits on `main`, cosign-signed release images with provenance and SBOM. | [`ci.yml`](../.github/workflows/ci.yml), [`codeql.yml`](../.github/workflows/codeql.yml), [`malware.yml`](../.github/workflows/malware.yml), [`release.yml`](../.github/workflows/release.yml), [`dependabot.yml`](../.github/dependabot.yml) |
| **Dynamic analysis** | OWASP ZAP baseline scan of a production build. | [`zap.yml`](../.github/workflows/zap.yml) |

## 5. Known gaps and residual risks

These are real and open. Each one is a candidate issue.

1. **DNS-rebinding race in the SSRF guard.** `validateHost` resolves the name, but `fetch` (and the scanner
   sidecar) resolve it again. A rebinding host with TTL 0 can win the race. Closing it needs IP pinning at the
   socket level (a custom `lookup` / dispatcher). Documented in [`ssrf-guard.ts`](../src/lib/ssrf-guard.ts).
2. **No direct unit tests for `validateHost` / `safeFetch`.** They are exercised only indirectly. The blocklists
   (IPv4-mapped IPv6, NAT64, non-canonical IPv4 forms, redirect to a private host) should have their own table
   of test cases.
3. **The Redis rate limiter fails open.** If Redis is down, `limit()` allows every request
   ([`rateLimit.ts`](../src/lib/rateLimit.ts)). Availability is preferred over enforcement; the in-memory limiter
   does not have this problem but is per-process.
4. **Most routes have no rate limit.** About 17 of 79 route handlers are rate-limited; the feed routes rely on
   cache-first serving to protect upstreams. Without `TRUST_PROXY_HEADERS`, every visitor shares one bucket.
5. **Untrusted feed text reaches the LLM.** Feed content goes into Gemini prompts, so indirect prompt injection
   can steer the analyst's answer. Impact is limited to misleading text: the answer is escaped before rendering
   and the model has no tools. Users should treat AI briefings as unverified.
6. **Error details leak.** Eight routes return `error.message` in a `detail` field (for example
   [`osint/bgp`](../src/app/api/osint/bgp/route.ts), [`osint/leaks`](../src/app/api/osint/leaks/route.ts),
   [`scanner`](../src/app/api/scanner/route.ts)), which can expose internal hostnames or upstream errors.
7. **Plain-HTTP IP enrichment.** Seven routes call `http://ip-api.com` (its free tier has no TLS), so looked-up IPs
   cross the network in clear text and responses could be tampered with in transit.
8. **Scanner sidecar key in the query string**, compared outside this repository; visible in sidecar access logs.
9. **Docker Compose exposure.** [`docker-compose.yml`](../docker-compose.yml) publishes the app port (3000) and the
   intel sidecar (4000) on all host interfaces alongside the nginx cache (8080). Behind a trusted proxy the app
   port must not be reachable directly, and the intel API needs no public port. The `nginx:alpine` image there is
   not pinned by digest.
10. **Broad CSP sources for media.** `img-src`, `media-src`, `frame-src` and `connect-src` allow any `https:` origin,
    and `style-src` keeps `'unsafe-inline'` ([`csp.ts`](../src/lib/csp.ts) explains why). None of these allows script
    execution, but `connect-src https:` would let injected script exfiltrate data if the script policy were bypassed.
11. **Analytics forwards an unverified client IP.** When Umami is configured, the middleware forwards the first
    `X-Forwarded-For` entry without the `TRUST_PROXY_HEADERS` rule, so analytics IPs can be forged (no security
    decision depends on them).
12. **Logging and retention.** `audit_log` stores client IPs with no documented retention, and nothing alerts on
    abuse (rate-limit hits, 401s on the scanner or webhook). See A09 in [SECURITY.md](../SECURITY.md).
13. **Single maintainer.** Every change is reviewed by CI and static analysis but not by a second person
    ([GOVERNANCE.md](../GOVERNANCE.md)).

## 6. Keeping this case true

- New routes that fetch a user-supplied host must go through `safeFetch` / `validateHost`; new HTML built from
  feed data must go through `htmlSafety.ts`. CodeQL and the ZAP baseline catch regressions in CI.
- When a gap above is fixed, move it into section 4 with a link to the fix and its test.
