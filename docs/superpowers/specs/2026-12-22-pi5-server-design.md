# Valo Univr — Raspberry Pi 5 Always-On Server Design

**Date:** 2026-12-22  
**Status:** Approved  
**Author:** Antigravity  

---

## 1. Intent & Why

Move the Valo Univr Hub off the user's personal PC onto a dedicated, always-on **Raspberry Pi 5** running 24/7 in the background so the user can access their Valorant esports VOD library from **anywhere, anytime** — both at home on Wi-Fi and away from home over cellular or external Wi-Fi.

Moving the Hub to a Pi 5 solves three real problems discovered during PC testing:
1. Downloading multi-hour 1080p60 Valorant VODs no longer ties up the user's PC or stops when the PC sleeps/reboots.
2. Remote access works over a single permanent private HTTPS address via **Tailscale**, eliminating LAN IP churn, mDNS quirks, router port-forwarding, and UFW/firewall headaches.
3. Sharing a **single 1080p Full HD MP4** file for both PC streaming and Android offline sync eliminates software H.264 CPU transcoding (which previously hit 60-minute timeouts on PC and would overheat a Raspberry Pi 5, which has no hardware H.264 encoder).

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **24/7 Headless Pi 5 Hub:** FastAPI Hub runs as a `systemd` service on 64-bit ARM Linux (Raspberry Pi OS / Ubuntu ARM64), auto-starts on boot, survives crashes, and directly serves the built React Web UI so any browser on the user's PC can open it without extra setup.
- **Anywhere-Anytime Private HTTPS via Tailscale:** Reachable via `https://<pi-host>.<tailnet>.ts.net` using `tailscale serve` (private WireGuard mesh, automatic TLS, zero public internet exposure, works behind CGNAT, automatic direct LAN peer-to-peer speed at home).
- **PC Manages & Streams Remotely:** PC connects to the Pi 5 via browser (primary) or Electron desktop app in Remote Server mode to browse the catalog, stream 1080p VODs with HTTP `206` seeking, search VLR.gg, and queue YouTube downloads onto the Pi 5.
- **Offline-First Android Companion (Anywhere Sync):** Android APK stays download-first (no remote phone ingest or live streaming required), syncing catalog metadata, 1080p VODs, watch progress, and APK updates from the Pi 5 over Tailscale HTTPS (Wi-Fi or mobile data) or local LAN HTTP.
- **Single 1080p Full HD Media Pipeline:** Default `mobile_quality` is `"original"` with `pc_max_height="1080"`, downloading one native H.264/AAC 1080p MP4 per map (shared for PC streaming and phone sync) with zero CPU transcoding.
- **Spoiler Shield Preserved End-to-End:** Default ON everywhere (Feed, Series, Watch, Ingest, Sync, and Android Transfer Queue/notifications).
- **Smooth Migration from PC:** Provide an idempotent Pi 5 installer script (`deploy/pi5/install-pi5.sh`), `systemd` template, and PC-to-Pi data migration script (`deploy/pi5/migrate-from-pc.sh`) to carry over the existing SQLite database, videos, and thumbnails.

### Non-Goals
- Multi-user accounts, OAuth, or public internet sharing (remains single-user personal vault).
- Remote VLR.gg ingest or live video streaming from the Android phone (user explicitly chose offline-sync phone, PC manages the library).
- Hardware-accelerated re-encoding on Pi 5 (Pi 5 lacks a hardware H.264 encoder; native stream downloads make re-encoding unnecessary).
- Dropping existing local-PC / LAN mode (local Electron + LAN HTTP remains supported as a fallback).

### Anti-Goals (What Would Make This a Failure)
- **Silent auth bypass behind reverse proxy:** `tailscale serve` forwards requests over `127.0.0.1`. Treating proxied loopback requests as unauthenticated local requests would bypass token auth — strictly forbidden.
- **Broken `<video>` / `<img>` playback on remote PC:** HTML media tags cannot send custom `X-ValoUnivr-Token` headers; playback must work seamlessly over authenticated remote HTTPS without leaking tokens in browser address bars.
- **Android assuming Wi-Fi-only or `http://host:port`:** Hardcoding `http://` or rejecting non-Wi-Fi connections breaks away-from-home Tailscale sync over cellular data.
- **Pi 5 overheating or timing out on CPU transcode:** Software `libx264` transcoding must not run in the default 1080p pipeline.
- **Brand violations:** Every new UI element (remote login prompt, server URL settings, Pi 5 pairing card) must preserve pure obsidian `#000000`, charcoal `#1F1F1F`, orange `#FF9B22`, red `#D9383A`, sharp `0px` corners, zero green, and zero exclamation marks (`!`).

---

## 3. Approaches Considered

| Approach | Summary | Trade-Offs | Decision |
|---|---|---|---|
| **A: Tailscale Private Mesh + `tailscale serve` HTTPS** | Headless Pi 5 `systemd` Hub serving API + React UI behind `tailscale serve` HTTPS (`https://<pi>.<tailnet>.ts.net`). PC connects via browser or Remote Electron; Android syncs via Tailscale HTTPS from anywhere. | **Pros:** Free personal plan, automatic TLS, zero open router ports, works behind CGNAT, private to user's own devices, direct LAN speed at home, zero video throttling. **Cons:** Requires Tailscale app on PC & phone. | **Selected** |
| **B: Cloudflare Tunnel + Own Domain** | `cloudflared` exposes `https://valo.yourdomain.com` publicly with Hub token / Cloudflare Access. | **Pros:** No VPN client on devices. **Cons:** Requires paid domain, internet-facing surface, and Cloudflare free tunnel TOS discourages multi-GB video transfers (throttling risk). | Rejected |
| **C: Router Port Forwarding + Caddy + DDNS** | Forward TCP 443 on home router with Caddy Let's Encrypt + DuckDNS. | **Pros:** Direct full-speed upload, no VPN app. **Cons:** Breaks behind ISP CGNAT, requires manual router port-forwarding, exposes home IP publicly. | Rejected |

**Media Quality Decision (User-Selected):** Single `1080p` Full HD H.264/AAC MP4 file shared for both PC and Android (`mobile_quality="original"`, `pc_max_height="1080"`), eliminating separate 720p transcodes on the Pi 5.

---

## 4. Architecture & System Design

### 4.1 High-Level Topology

```
                     ┌──────────────────────────────────────┐
                     │          Raspberry Pi 5              │
                     │  (24/7 systemd: valo-univr.service)  │
                     │                                      │
                     │  tailscale serve (HTTPS :443)        │
                     │        │                             │
                     │        ▼                             │
                     │  FastAPI Hub (0.0.0.0:8742)          │
                     │   ├─ Built React UI (ui/dist)        │
                     │   ├─ REST API (/api/*)               │
                     │   ├─ yt-dlp + ffmpeg (1080p MP4)     │
                     │   └─ SQLite + Videos (SSD / SD)      │
                     └──────────┬───────────────┬───────────┘
                                │               │
                Tailscale HTTPS │               │ Tailscale HTTPS (Wi-Fi or 4G/5G)
           (direct LAN at home) │               │ or local LAN HTTP
                                ▼               ▼
               ┌─────────────────────┐    ┌───────────────────────┐
               │   PC (Anywhere)     │    │  Android APK (Phone)  │
               │ • Browser (primary) │    │ • Download-first sync │
               │ • or Remote Electron│    │ • Offline 206 player  │
               │ • Browse, Stream,   │    │ • Watch progress sync │
               │   VLR Search/Ingest │    │ • OTA APK self-update │
               └─────────────────────┘    └───────────────────────┘
```

### 4.2 Hub Server Upgrades (`main/hub/`)

1. **Proxy-Safe Authentication (`api/auth.py`):**
   - Introduce server-mode awareness (`VALO_UNIVR_SERVER_MODE=true` or CLI `--server-mode`, default `false` for backward compatibility with local desktop mode).
   - **Critical reverse-proxy rule:** Even when `request.client.host` is loopback (`127.0.0.1` / `::1`), if the request carries any proxy forwarding header (`X-Forwarded-For`, `Forwarded`, `Tailscale-User-Login`, `X-Real-IP`) OR `server_mode` is enabled, loopback bypass is **disabled** — valid authentication is strictly required.
   - Accepted authentication credentials (constant-time `secrets.compare_digest` against `pair_token`):
     1. `X-ValoUnivr-Token: <token>` header (used by API fetch clients, Electron, and Android native OkHttp).
     2. `valo_univr_token=<token>` `HttpOnly` cookie (used seamlessly by same-origin browsers for API calls AND `<video>` / `<img>` media requests!).
     3. `?token=<token>` query parameter accepted **only** on `GET /api/media/*` as a fallback for cross-origin Electron `<video>` / `<img>` playback (never logged, never placed in browser location bar).
   - Add `POST /api/pair/pin` cookie behavior: upon valid 6-digit PIN, return `{ token, hub_name }` AND set `valo_univr_token` cookie (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=31536000`, `Secure` when request scheme or `X-Forwarded-Proto` is `https`).
   - Add `POST /api/pair/logout`: clears the `valo_univr_token` cookie cleanly.
   - Add `GET /api/pair/status` (unauthenticated, returns `{ auth_required: bool, authenticated: bool, hub_name: str, server_mode: bool, version: str }`) so the Web UI knows immediately whether to show the PIN Sign-In screen without guessing from 401 errors.

2. **Pairing Info & QR Payload for Remote Servers (`discovery/lan.py`):**
   - Change `GET /api/pair/info` dependency from `require_loopback_only` to `require_lan_or_local_auth` (so an authenticated PC browser connected to the Pi 5 can view the QR code and PIN on `/settings` to pair the Android phone!).
   - Support `--public-url <url>` / `VALO_UNIVR_PUBLIC_URL` (e.g., `https://valo-pi.tailnet.ts.net`).
   - Resolve the canonical pairing `base_url` in priority order:
     1. Explicit `VALO_UNIVR_PUBLIC_URL` / `--public-url`.
     2. Incoming request forwarded origin (`X-Forwarded-Proto` + `X-Forwarded-Host` or `Host` header) when accessed remotely over HTTPS/Tailscale.
     3. Fallback LAN URL `http://<detect_lan_ip()>:<port>`.
   - Extend `GET /api/pair/info` response and `qr_payload` JSON (backwards-compatible!):
     - Keep `host`, `port`, `token`, `pin`, `hub_name`, `firewall_active`, `firewall_command`.
     - Add `base_url` (e.g. `"https://valo-pi.tailnet.ts.net"`) to both the JSON response and `qr_payload` (`{"base_url": "...", "host": "...", "port": 443, "token": "...", "name": "..."}`).
   - Add `POST /api/ingest/local` policy: keep local file import restricted to loopback when `server_mode=false`; in `server_mode=true`, allow authenticated requests only for files inside an explicit optional `VALO_UNIVR_IMPORT_DIR` (otherwise disabled with clear `403` message — prevents arbitrary filesystem reads on the Pi).

3. **Built-in Web UI Static Hosting & CORS (`app.py`):**
   - Accept `--ui-dist <dir>` / `VALO_UNIVR_UI_DIST` (auto-detecting `<repo>/ui/dist` when present in server mode).
   - Mount `/assets` and serve `index.html` for non-`/api/*` paths cleanly (preventing directory traversal and returning `404` JSON for unknown `/api/*` routes rather than HTML).
   - Expand `CORSMiddleware`:
     - Keep existing `localhost`, `127.0.0.1`, `capacitor://localhost` origins.
     - Allow `allow_credentials=True` for same-origin/configured origins, plus optional `VALO_UNIVR_CORS_ORIGINS` env var for custom origins and `*.ts.net` (`https://*.ts.net`).
   - Add CLI subcommands (preserving existing `valo-hub --host ... --port ...` flags!):
     - `valo-hub pair-info`: prints Hub URL, LAN URL, 6-digit PIN, token, and QR payload JSON directly in SSH terminal (with `--rotate-pin` / `--rotate-token` options).
     - `valo-hub serve` (or default bare invocation): starts uvicorn server.

4. **Single 1080p Full HD Default Pipeline & ARM64 Runtime Compatibility (`pyproject.toml`, `db/schema.py`, `db/repository.py`, `downloader/worker.py`):**
   - Lower `hub/pyproject.toml` `requires-python` from `>=3.12` to `>=3.11` (builder-check call: `hub/src` uses zero 3.12-only syntax, so this supports stock Raspberry Pi OS Bookworm Python 3.11 alongside Trixie/Ubuntu 3.12–3.13 without extra Python bootstraps).
   - Set default `mobile_quality` for new databases to `"original"` (single `1080p` Full HD H.264/AAC MP4 shared by PC & Phone — zero CPU transcoding).
   - If the user ever manually switches `mobile_quality` back to `"720p_mobile"`, update `worker.py` so YouTube downloads fetch YouTube's native `720p` H.264/AAC MP4 stream directly (zero CPU re-encode on Pi 5!), falling back to `ffmpeg` software transcode only for non-YouTube local file imports (with `-preset veryfast` and generous timeout).
   - Keep `yt-dlp` `--js-runtimes node:<path> --remote-components ejs:github` active so YouTube `n`-challenges resolve reliably on ARM64 Pi 5 too.

### 4.3 Web UI & PC Client Upgrades (`main/ui/` & `main/desktop/`)

1. **Token-Aware `PcHttpAdapter` (`main/ui/src/api/pcAdapter.ts`):**
   - Support storing/reading an optional auth token (`localStorage` key `valo_univr_hub_token`) and sending `X-ValoUnivr-Token` on every request + `credentials: "include"` when same-origin.
   - Support `pairWithPin(pin: string)` on `PcHttpAdapter` (`POST /api/pair/pin`), storing the returned token and receiving the `HttpOnly` session cookie.
   - Expose `getAuthStatus()` (`GET /api/pair/status`), `setAuthToken(token | null)`, and `logout()`.
   - When `PcHttpAdapter` builds `getVideoUrl` / `getThumbnailUrl`:
     - Same-origin browser (served by Pi 5): plain `/api/media/<id>/video?variant=original` (authenticated automatically via `HttpOnly` cookie!).
     - Cross-origin (Electron desktop / Vite dev connecting to remote Pi 5): attach `?token=<encoded>` only when targeting a non-same-origin remote URL with a stored token (so `<video>` and `<img>` work seamlessly in Remote Electron too!).
   - When `window.valoDesktop` is NOT present and no custom Hub URL is stored:
     - If served from the Hub itself (`window.location.origin` is not Vite dev port `5173` and `window.location.protocol` is `http:` or `https:`), default base URL to `""` (same-origin relative URLs `/api/...`)! This means opening `https://valo-pi.<tailnet>.ts.net/` in ANY browser works automatically with ZERO manual Hub URL configuration!

2. **PC Remote Sign-In Gate (`RemoteAuthGate` / `ServerAuthCard` in `main/ui/`):**
   - On PC runtime, when the Hub reports `auth_required: true && authenticated: false` (or any API call returns `401`), render a sharp obsidian/orange **Connect to Valo Univr Server** screen asking for the **6-Digit Pairing PIN** (and an expandable **Change Server URL** field for Electron/dev).
   - Once verified, immediately unlock the full app (Feed, Series, Watch, Ingest, Settings) and persist the session across reloads.
   - Add a **Sign Out** button inside the Hub Connection card on `SettingsPage`.
   - Update `QrPairingCard` on `SettingsPage` to display `pairInfo.base_url` (e.g., `https://valo-pi.<tailnet>.ts.net`) as the primary **Server URL** (falling back to `http://<host>:<port>`) and only show the local LAN firewall box when the URL is a plain `http://` LAN address.

3. **Electron Desktop Remote Server Mode (`main/desktop/`):**
   - Add optional remote server config stored in Electron `userData/remote-server.json` (or `VALO_UNIVR_REMOTE_URL` env var).
   - When a remote server URL is configured, Electron skips spawning the local Python `HubManager` completely, loads the local `ui-dist` (or remote origin), and passes the configured remote URL via `valo:get-hub-base-url` IPC (with an IPC method `valo:set-remote-server-url` so the user can switch between **Remote Pi 5 Server** and **Local PC Hub** from Settings without editing files!).

### 4.4 Android Companion Upgrades (`main/ui/src/api/androidAdapter.ts`, `SyncPage.tsx`, `main/mobile/`)

1. **Full Server URL Support (`https://` and `http://`):**
   - Upgrade `LocalCatalogState.pairing` to store `base_url: string` (e.g., `"https://valo-pi.tailnet.ts.net"` or `"http://192.168.1.50:8742"`) alongside optional `host`/`port` for backward compatibility with existing `catalog.json` files.
   - Upgrade `pairWithQr` to read `obj.base_url` first (falling back to `http://${obj.host}:${obj.port}`).
   - Upgrade `pairWithUrlAndPin(serverUrl, pin)` (keeping `pairWithPin(host, port, pin)` as a thin wrapper so existing callers/tests stay compatible):
     - Normalizes user input (`https://valo-pi.tailnet.ts.net/`, `valo-pi.tailnet.ts.net` → `https://...` if `.ts.net` or explicit scheme, `192.168.1.50:8742` → `http://192.168.1.50:8742`).
     - Calls `${baseUrl}/api/pair/pin` via native `ValoSync.hubRequest`.
   - Default download quality on Android to `"original"` (matching the single 1080p Full HD server library; user can still toggle if desired).
   - **One-time `catalog.json` v1 → v2 migration (builder-check call):** When loading an existing `version: 1` `catalog.json` from a prior install, migrate `pairing.{host, port}` into `pairing.base_url`, flip `settings.mobile_quality` to `"original"`, and save `version: 2` (so upgraded phones immediately pull the shared 1080p file while still honoring any explicit toggle made after v2).
   - **APK version bump (builder-check call):** Bump `versionCode` `1 -> 2` and `versionName` `"1.0" -> "0.2.0"` in `mobile/android/app/build.gradle` so existing installs upgrade cleanly and OTA version comparisons work.

2. **Anywhere Sync over Tailscale HTTPS + Cellular (`LanHttpClient.kt` & `SyncPage.tsx`):**
   - In `LanHttpClient.kt`:
     - Keep Wi-Fi `socketFactory` binding **strictly** for RFC1918 local LAN IPs (`192.168.*`, `10.*`, `172.16–31.*`, `*.local`).
     - **Never** bypass VPN/Tailscale for Tailscale CGNAT (`100.64.0.0/10`), `*.ts.net`, or public `https://` hostnames — route those through the system default network so Tailscale VPN works seamlessly over BOTH home Wi-Fi AND 4G/5G mobile data!
     - Update `formatNetworkError` to detect Tailscale hosts (`*.ts.net` / `100.64–127.*`) and non-private HTTPS URLs, showing tailored actionable guidance (e.g., *"Cannot reach https://valo-pi.tailnet.ts.net. Check that Tailscale is connected on both your phone and server."* instead of Wi-Fi-only messaging!).
   - Update `SyncPage.tsx` & `ConnectionErrorPrompt.tsx`:
     - Rename **"Wi-Fi Sync"** to **"Server Sync"** (still keeping LAN **Discover Local Servers** button for home convenience).
     - Replace separate `Host` + `Port` inputs with a single **`Server URL`** input (placeholder `https://valo-pi.tailnet.ts.net or http://192.168.1.50:8742`) + **`6-Digit PIN`**.
     - Update `ConnectionErrorPrompt` on Android to recognize remote HTTPS / Tailscale servers (offering **Change Server Settings**, **Open Wi-Fi Settings**, and **Retry**).

### 4.5 Raspberry Pi 5 Deployment & Migration (`main/deploy/pi5/`)

1. **`deploy/pi5/install-pi5.sh`** (idempotent ARM64 setup script):
   - Verifies 64-bit Linux (supports Raspberry Pi OS Bookworm, Trixie, and Ubuntu 24.04 ARM64), installs/checks `python3` (>= 3.11), `python3-venv`, `ffmpeg`, and checks `node -v`: if Node.js is missing or `< 20` (e.g., stock Bookworm/Ubuntu Node 18), installs the official Node 22 LTS `linux-arm64` tarball into `<install-dir>/.tools/node` and wires it into the `systemd` unit `PATH` (builder-check call so Vite 6 builds and `yt-dlp` EJS work out-of-the-box on every Pi 5 OS).
   - Builds/installs `hub/.venv` + `ui/dist` (with `--skip-ui-build` option if `ui/dist` is pre-built).
   - Prompts (or accepts flags `--data-dir`, `--port`, `--public-url`) for storage directory (recommending an external USB SSD / NVMe mount if attached, defaulting to `$HOME/valo-univr-data`).
   - Configures `/etc/systemd/system/valo-univr.service` running `valo-hub --host 0.0.0.0 --port 8742 --server-mode --ui-dist ... --public-url ...` with `Restart=always`, `RestartSec=5`.
   - If Tailscale is installed & logged in, offers/runs `sudo tailscale serve --bg http://127.0.0.1:8742`, reads the Tailscale DNS name via `tailscale status --json`, wires `VALO_UNIVR_PUBLIC_URL=https://<dns-name>`, restarts the service, and prints the ready-to-open **HTTPS URL** and **6-digit PIN** (`valo-hub pair-info`)!
2. **`deploy/pi5/valo-univr.service.template`**: clean reference `systemd` unit file with `Environment="PATH=..."` including the Node 22 binary directory.
3. **`deploy/pi5/migrate-from-pc.sh`**: safe `rsync -avh --progress` helper that stops the Pi service briefly (or warns), copies `~/.local/share/valo-univr/` (`db/library.sqlite`, `videos/`, `thumbnails/`, `apk-releases/`) from the PC to the Pi 5's `VALO_UNIVR_DATA_DIR`, updates persisted `app_settings.mobile_quality = 'original'` in SQLite (builder-check call — leaves existing `*_mobile.mp4` files intact unless `--prune-mobile` is passed), runs `PRAGMA integrity_check`, and restarts `valo-univr.service`.
4. **PC-to-Pi APK publishing (`scripts/publish_apk.py`):** Extend `scripts/publish_apk.py` with an optional `--ssh-target user@pi-host --remote-data-dir <dir>` flag (builder-check call) so newly built APKs on your PC can be pushed straight into the Pi 5's `apk-releases/` folder for OTA phone updates in one command.
5. **`deploy/pi5/README.md`** (linked from root `README.md`): concise setup walkthrough covering Pi 5 OS prep, external SSD mount tip, Tailscale install, running `install-pi5.sh`, migrating existing PC VODs, and pairing PC + Android.

---

## 5. Testing & Verification Strategy

- **Hub (`pytest`):**
  - Proxy-header auth enforcement (`X-Forwarded-For` / `Tailscale-User-Login` on loopback MUST return `401` without valid token/cookie).
  - Cookie auth on `/api/media/*` & `/api/catalog/*`, `?token=` query auth restricted to `GET /api/media/*`, `POST /api/pair/pin` sets `HttpOnly` cookie, `POST /api/pair/logout` clears it, `GET /api/pair/status` reports state cleanly.
  - `GET /api/pair/info` uses `VALO_UNIVR_PUBLIC_URL` / forwarded `Host` to emit `base_url` in response and `qr_payload`, accessible to authenticated remote PCs.
  - Static UI serving (`--ui-dist`): serves `index.html` on `/`, serves static assets, returns JSON `404` on unknown `/api/*`.
  - Default `mobile_quality == "original"` (single 1080p file, zero `ffmpeg` transcode).
  - `valo-hub pair-info` CLI output test.
- **UI (`vitest` + `brand-invariants` + `tsc` + `vite build`):**
  - Same-origin browser auto-detection in `PcHttpAdapter` + `X-ValoUnivr-Token` header + remote PIN Sign-In gate (`401` → PIN prompt → unlocked).
  - `AndroidBridgeAdapter` full `https://` URL pairing (`pairWithQr` with `base_url`, `pairWithUrlAndPin` with `https://valo-pi.tailnet.ts.net`, backward-compat loading legacy `{host, port}` `catalog.json`).
  - `SyncPage` Server URL form + `QrPairingCard` displaying `base_url`.
  - Zero green, sharp `0px` corners, zero exclamation marks (`!`).
- **Desktop (`vitest` + `tsc`):**
  - Remote Server mode skips `HubManager.start()` and exposes remote URL over `valo:get-hub-base-url`.
- **Android (`./gradlew :app:testDebugUnitTest :app:assembleDebug --offline`):**
  - `LanHttpClient` routes `*.ts.net` and `100.64.0.0/10` via system/VPN default route (not bypassed onto `NOT_VPN` Wi-Fi) and formats Tailscale-specific network errors cleanly.
  - Fresh debug APK built with full HTTPS + Tailscale support.
- **Pi 5 Scripts:** `bash -n` syntax validation on `install-pi5.sh` and `migrate-from-pc.sh`.

---

## 6. Left to the Builder

- Exact cookie signing/format choice (raw `pair_token` vs HMAC-derived token tied to `pair_token` so rotating the token invalidates cookies automatically — HMAC is preferred).
- Exact Tailwind layout of the remote PIN Sign-In screen (must follow `applying-brand-identity` strictly).
- Whether `install-pi5.sh` creates a dedicated `valo-univr` system user or runs as the invoking user (defaulting to the invoking non-root user keeps external USB drive permissions simple on Raspberry Pi OS).
