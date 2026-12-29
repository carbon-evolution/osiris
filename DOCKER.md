# Self-Hosting OSIRIS with Docker

OSIRIS ships as a self-contained Next.js standalone build. This guide covers
running it with Docker / Docker Compose, deploying it as a [CasaOS](https://casaos.io)
app, configuring the optional API keys, and
[verifying a signed release](#4-verifying-a-release).

> **TL;DR:** OSIRIS runs fully **without any API keys**. All core feeds
> (aviation, satellites, fires, earthquakes, weather, news, CVEs) use public
> keyless sources. Keys only matter for the optional RECON scanner backend and
> for raising rate limits on a few feeds.

---

## 1. Docker Compose (recommended)

```bash
git clone https://github.com/simplifaisoul/osiris.git
cd osiris

# optional: configure keys / scanner backend
cp .env.template .env        # then edit .env

docker compose up -d
```

Open <http://localhost:3000>.

What the compose file does:

- **`image:` + `build:`** — `image:` points at a prebuilt registry image; the
  `build:` block is a fallback. `docker compose up -d` uses the registry image
  if it's available locally or pullable, otherwise builds from the local
  `Dockerfile`. Run `docker compose pull` to fetch the latest published image.
- **`env_file: .env` (`required: false`)** — if a `.env` file exists its
  values are injected into the container; if it's missing, OSIRIS still starts
  with the keyless feeds.
- **`ports: ${OSIRIS_BIND:-127.0.0.1}:${OSIRIS_PORT:-3000}:3000`** — the web
  UI, published on the host's **loopback interface only** by default, so
  <http://localhost:3000> works on the Docker host but other machines can't
  reach it. The container always listens on 3000; the published host port is
  `OSIRIS_PORT` (default `3000`). Set `OSIRIS_PORT` in `.env` to remap it, e.g.
  `OSIRIS_PORT=3005` when 3000 is already in use — no need to edit the compose
  file. To serve other machines, see
  [Exposing OSIRIS beyond this host](#exposing-osiris-beyond-this-host).
- **`osiris-cache`** (nginx tile cache and proxy to the app) is published on
  `127.0.0.1:8080` (`OSIRIS_PROXY_BIND` / `OSIRIS_PROXY_PORT`), and the
  **`osiris-intel`** sidecar has no host port at all: the app reaches it on
  the compose network as `http://osiris-intel:4000`.
- **`restart: unless-stopped`** — survives reboots.

### Exposing OSIRIS beyond this host

The compose file deliberately publishes nothing on the network: the app and
nginx speak plain HTTP, and if the app port were reachable directly while
`TRUST_PROXY_HEADERS` is set, clients could forge their IP and dodge rate
limits. Pick one of these:

1. **Recommended: a TLS reverse proxy on the host** (Caddy, nginx, Traefik)
   that forwards to the loopback port. With Caddy, for example:

   ```
   osiris.example.com {
       reverse_proxy 127.0.0.1:3000
   }
   ```

   Caddy obtains the certificate and appends the client address to
   `X-Forwarded-For`, so set `TRUST_PROXY_HEADERS=true` in `.env`. If you
   proxy to the bundled nginx (`127.0.0.1:8080`) instead, that is two proxy
   hops: set `TRUST_PROXY_HEADERS=2`.
2. **Trusted LAN only, no TLS** (home lab, CasaOS): set `OSIRIS_BIND=0.0.0.0`
   (and/or `OSIRIS_PROXY_BIND=0.0.0.0`) in `.env` and run
   `docker compose up -d` again. Leave `TRUST_PROXY_HEADERS` unset in this
   mode. Don't do this on a host with a public IP.

*Upgrading from an earlier compose file:* ports used to be published on all
interfaces (`0.0.0.0:3000`, `:8080`, `:4000`). If you opened OSIRIS from
another machine, choose option 1 or 2 above. If you ran `npm run dev` on the
host against the containerised intel sidecar, publish it on loopback with an
override file:

```yaml
# docker-compose.override.yml (picked up automatically by `docker compose up`)
services:
  osiris-intel:
    ports:
      - "127.0.0.1:4000:4000"
```

Common commands:

```bash
docker compose pull             # fetch latest published image
docker compose logs -f          # follow logs
docker compose up -d --build    # rebuild locally after pulling new code
docker compose down             # stop & remove
```

### Connect to the local data stack (optional)

The [local backend](README.md) adds a cache, shared rate limits and an audit log.
Start it, then add its compose file so the container joins its network:

```bash
npm run data:up
docker compose -f docker-compose.yml -f docker-compose.local-data.yml up -d
curl http://127.0.0.1:3000/api/health/local    # which datastores OSIRIS reaches
```

If the stack stops, OSIRIS keeps running without it and reconnects when it returns.

### Pull the prebuilt image from GHCR

A prebuilt multi-arch-friendly image is published to the GitHub Container
Registry, so you can run OSIRIS without building anything:

```bash
docker pull ghcr.io/carbon-evolution/osiris:latest      # or a pinned tag, e.g. :0.3.0
docker run -d --name osiris \
  -p 127.0.0.1:3005:3000 --env-file .env --restart unless-stopped \
  ghcr.io/carbon-evolution/osiris:latest
```

#### Verify the image signature

Release images are signed keylessly with [Sigstore cosign](https://docs.sigstore.dev/)
by the `release.yml` workflow, and carry SLSA build provenance and an SBOM.
To check that an image was built by this repository's release workflow for a
given tag (install cosign first, e.g. `brew install cosign`):

```bash
cosign verify ghcr.io/carbon-evolution/osiris:0.3.0 \
  --certificate-identity https://github.com/carbon-evolution/osiris/.github/workflows/release.yml@refs/tags/v0.3.0 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Replace `0.3.0` / `v0.3.0` with the release you pulled. A non-zero exit means
the image was not signed by this workflow — don't run it. (Image signing was
added after `0.1.0`, so `0.1.0` has no signature.) The release's downloadable
files carry their own signatures and provenance — see
[Verifying a release](#4-verifying-a-release).

> If the package is **private**, authenticate first with a GitHub token that
> has `read:packages`:
> `echo $TOKEN | docker login ghcr.io -u <github-user> --password-stdin`.
> Make it public from the package's **Settings → Danger Zone → Change
> visibility** to allow anonymous pulls.

### Plain `docker run`

```bash
docker build -t osiris:latest .
docker run -d --name osiris -p 127.0.0.1:3000:3000 --env-file .env --restart unless-stopped osiris:latest
```

(`-p 3000:3000` without an address would publish on every interface; see
[Exposing OSIRIS beyond this host](#exposing-osiris-beyond-this-host).)

### Image details

Multi-stage build on `node:22-alpine`, runs as a non-root user (`nextjs`,
uid 1001), serves Next.js standalone via `node server.js` on port 3000.
Final image is ~220 MB. Build excludes `node_modules`, `.next`, `.git` and the
repo's large `*.diff` artifacts via `.dockerignore`.

---

## 2. CasaOS

The compose file includes an `x-casaos:` metadata block (title, description,
icon, port map, env descriptions) that plain Docker Compose ignores but CasaOS
reads.

**Install:**

1. On the CasaOS host, clone the repo somewhere persistent (e.g.
   `/DATA/AppData/osiris`).
2. CasaOS dashboard → **`+`** → **Install a customized app** → paste the
   contents of `docker-compose.yml`.
   *(or simply run `docker compose up -d` from the cloned directory).*
3. OSIRIS appears on the dashboard with its icon, reachable on host port
   `3000` (or whatever `OSIRIS_PORT` you set in `.env`). The compose file
   binds that port to `127.0.0.1` by default, so to open it from other
   devices on your LAN set `OSIRIS_BIND=0.0.0.0` (in `.env`, or as an
   environment variable in CasaOS's app settings) — see
   [Exposing OSIRIS beyond this host](#exposing-osiris-beyond-this-host).

The app icon is the gold Eye-of-Horus mark in
`public/casaos-icon.png` (512×512 PNG), referenced by the `icon:` URL in the
metadata.

> CasaOS stores imported compose files under `/var/lib/casaos/apps/`, so a
> relative `build:` context may not resolve there. If importing the YAML
> directly, either build/tag `osiris:latest` first
> (`docker build -t osiris:latest /path/to/osiris`) or set `image:` to a
> prebuilt registry image.

---

## 3. API keys & data sources

Copy `.env.template` to `.env` and fill in only what you need.

### What the code actually reads today

| Variable | Purpose | Required for |
|----------|---------|--------------|
| `SCANNER_URL` | RECON scanner backend base URL (e.g. `http://scanner:7700`) | RECON toolkit (quick/ssl/headers/rdns/subdomains/tech/whois/geoloc/vuln) |
| `SCANNER_KEY` | Shared secret; **must equal the backend's `OSIRIS_KEY`** | RECON toolkit |
| `SCANNER_ACCESS_TOKEN` | Token trusted users enter in the RECON panel (sent as `X-Scanner-Token`) | RECON toolkit on any production/Docker deployment |
| `SCANNER_ALLOW_ANONYMOUS` | `true` lets **any** visitor run scans (not recommended) | Public scanner, deliberately |
| `TRUST_PROXY_HEADERS` | `true` / `<N>` / `cloudflare` — honour forwarding headers for client IP | Per-client rate limits behind a reverse proxy |

Without `SCANNER_URL`/`SCANNER_KEY` the RECON endpoints return `503` and the
rest of OSIRIS works normally. Generate a key with `openssl rand -hex 32`.

**Scanner access (closed by default).** The scanner makes your server probe
arbitrary public hosts, so a production build — including this Docker image —
answers `403` to RECON scans unless you set `SCANNER_ACCESS_TOKEN` (the RECON
panel prompts for it once per browser tab) or, deliberately,
`SCANNER_ALLOW_ANONYMOUS=true`. Only `npm run dev` on localhost works without
either. *Upgrading:* if you used the RECON panel on a Docker/public host, set
`SCANNER_ACCESS_TOKEN` or it stops working.

**Client IP behind nginx.** Next.js forwards a client-supplied
`X-Forwarded-For` unchanged, so OSIRIS ignores forwarding headers by default
(all clients then share one rate-limit bucket). Behind the bundled nginx, set
`TRUST_PROXY_HEADERS=true` — OSIRIS then uses the rightmost `X-Forwarded-For`
entry, which nginx appends from the real socket address. Only do this if the
app port (`OSIRIS_PORT`, 3000) is not reachable except through the proxy;
otherwise clients can connect directly and forge the header.

### Optional keys (reserved / for higher rate limits)

These are documented for completeness and forward-compatibility. The current
data routes use **keyless** public feeds, so these are not consumed yet — set
them only if you extend the relevant route or hit rate limits.

| Variable | Service | How to get it (all free) |
|----------|---------|--------------------------|
| `FIRMS_API_KEY` | NASA FIRMS active fires | Enter an email at <https://firms.modaps.eosdis.nasa.gov/api/map_key/> — the `MAP_KEY` is emailed instantly. Limit 5000 req / 10 min. |
| `OPENSKY_CLIENT_ID` / `OPENSKY_CLIENT_SECRET` | OpenSky aviation | Create an account at <https://opensky-network.org/>, open **Account → API client**, create a client and copy id/secret. **OAuth2 only since March 2025** (username/password auth removed). |
| `N2YO_API_KEY` | N2YO satellites | Register at <https://www.n2yo.com/login/register/>, then **Profile → generate API key**. Limit 1000 req / hour; key can't be regenerated. |
| `AIS_API_KEY` | aisstream.io maritime | Sign up at <https://aisstream.io/>, create a key on the **API Keys** page. Used over `wss://stream.aisstream.io/v0/stream`. |

> Keep `.env` out of version control — it is already in `.gitignore`. Only
> `.env.template` (no secrets) is committed.

### Optional runtime overrides

| Variable | Purpose | Default |
|----------|---------|---------|
| `OSIRIS_TELEGRAM_CHANNELS` | Comma-separated list of public Telegram channel usernames (no `@`) to scrape for the **Telegram OSINT** map layer. Overrides the curated default set. | `osintdefender,insiderpaper,aljazeeraenglish,nexta_live,war_monitor` |
| `OSIRIS_PORT` | Host port the compose file publishes (container itself always listens on 3000). | `3000` |
| `OSIRIS_BIND` | Host address the app port is published on. `0.0.0.0` publishes on every interface (trusted LAN only). | `127.0.0.1` |
| `OSIRIS_PROXY_PORT` / `OSIRIS_PROXY_BIND` | Host port / address for the bundled nginx (`osiris-cache`). | `8080` / `127.0.0.1` |
| `OSIRIS_THREAT_INTEL_DIR` / `OSIRIS_RECON_DIR` | Folders with local datasets for `/api/intel/*`, mounted read-only. | unset |

### Keyless sources (no configuration needed)

Aviation → `adsb.lol` · Satellites → `celestrak.org` (TLE) · Fires →
NASA FIRMS open-data CSV · Earthquakes → USGS · Weather → NASA EONET · Space
weather → NOAA SWPC · CVEs → NVD · News → public RSS / HLS streams · CCTV →
public traffic-authority feeds · Crypto (BTC) → `blockstream.info` · Crypto
(ETH) → `eth.blockscout.com` ([Blockscout](https://github.com/blockscout/blockscout)
open-source explorer) · OFAC SDN sanctions → [OpenSanctions](https://www.opensanctions.org)
mirror (CC-BY 4.0) · Telegram OSINT → public `t.me/s/<channel>` web preview.

---

## 4. Verifying a release

Every `vX.Y.Z` tag runs [`release.yml`](.github/workflows/release.yml), which
publishes a [GitHub Release](https://github.com/carbon-evolution/osiris/releases)
with these assets (example for `v0.3.0`):

| Asset | What it is |
|-------|------------|
| `osiris-v0.3.0-source.tar.gz` | `git archive` of the tagged commit (reproducible) |
| `osiris-v0.3.0-standalone.tar.gz` | Next.js standalone build: `.next/standalone` + `.next/static` + `public`, run with `node server.js` |
| `osiris-v0.3.0-sbom.cdx.json` | CycloneDX SBOM of the production npm dependency tree (`npm sbom`) |
| `SHA256SUMS` | SHA-256 of the three files above |
| `<file>.sigstore.json` | Keyless [Sigstore](https://docs.sigstore.dev/) bundle (signature + certificate + Rekor entry) for each file above, including `SHA256SUMS` |
| `osiris-v0.3.0.intoto.jsonl` | [SLSA](https://slsa.dev/) v1 build provenance for the three files: the Sigstore bundle from [`actions/attest-build-provenance`](https://github.com/actions/attest-build-provenance) (also listed under the repo's [attestations](https://github.com/carbon-evolution/osiris/attestations)) |

The signing identity is the release workflow at the tag, issued by GitHub's
OIDC provider; there are no long-lived keys. Install the tools with e.g.
`brew install cosign gh` (see the
[cosign](https://docs.sigstore.dev/cosign/system_config/installation/) and
[GitHub CLI](https://cli.github.com/) install docs). Replace `v0.3.0` / `0.3.0`
below with the release you downloaded.

**1. Checksums** (on macOS use `shasum -a 256 -c SHA256SUMS`):

```bash
sha256sum -c SHA256SUMS
```

**2. Signatures** — the checksum file, or any single file:

```bash
cosign verify-blob --bundle SHA256SUMS.sigstore.json \
  --certificate-identity 'https://github.com/carbon-evolution/osiris/.github/workflows/release.yml@refs/tags/v0.3.0' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  SHA256SUMS

cosign verify-blob --bundle osiris-v0.3.0-standalone.tar.gz.sigstore.json \
  --certificate-identity 'https://github.com/carbon-evolution/osiris/.github/workflows/release.yml@refs/tags/v0.3.0' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  osiris-v0.3.0-standalone.tar.gz
```

**3. SLSA provenance** — proves the file was built by this repository's
release workflow from the tagged source, on a GitHub-hosted runner:

```bash
gh attestation verify osiris-v0.3.0-standalone.tar.gz \
  --repo carbon-evolution/osiris \
  --bundle osiris-v0.3.0.intoto.jsonl \
  --signer-workflow carbon-evolution/osiris/.github/workflows/release.yml \
  --source-ref refs/tags/v0.3.0 \
  --deny-self-hosted-runners
```

Drop `--bundle ...` to check against the attestation stored on GitHub instead
of the downloaded file. Repeat for `osiris-v0.3.0-source.tar.gz` and
`osiris-v0.3.0-sbom.cdx.json`.

**4. Container image** — signature, then the attached provenance and SBOM:

```bash
cosign verify ghcr.io/carbon-evolution/osiris:0.3.0 \
  --certificate-identity 'https://github.com/carbon-evolution/osiris/.github/workflows/release.yml@refs/tags/v0.3.0' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

docker buildx imagetools inspect ghcr.io/carbon-evolution/osiris:0.3.0 --format '{{ json .Provenance }}'
docker buildx imagetools inspect ghcr.io/carbon-evolution/osiris:0.3.0 --format '{{ json .SBOM }}'
```

Any non-zero exit means the artifact was not produced by this workflow at that
tag — don't use it.

**Reproduce the source archive.** The tarball is `git archive` piped through
GNU `gzip -n -9`, so the uncompressed tar is identical to what you get from a
clone (and the `.tar.gz` too, on Linux with GNU gzip):

```bash
git archive --format=tar --prefix=osiris-v0.3.0/ v0.3.0 | sha256sum
gunzip -c osiris-v0.3.0-source.tar.gz | sha256sum      # same hash
```

### Running the standalone build (no Docker)

The standalone bundle is built on GitHub's `ubuntu-latest` (linux-x64, glibc)
with Node 22, so native dependencies (e.g. `sharp`) are linux-x64 binaries;
on other platforms use the container image or build from source.

```bash
tar xzf osiris-v0.3.0-standalone.tar.gz
cd osiris-v0.3.0
PORT=3000 HOSTNAME=0.0.0.0 node server.js
```

Configuration is the same as for the image (environment variables, see
[section 3](#3-api-keys--data-sources)).
