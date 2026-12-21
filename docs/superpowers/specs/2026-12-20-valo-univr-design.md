# Valo Univr — Design Document

**Date:** 2026-12-20
**Status:** Ready for User Approval (Builder Check Complete)
**Scope Size:** Full Project (PC Hub + Desktop App + Android APK + Cross-Platform Build Pipeline)

---

## 1. Intent & Why

**Valo Univr** is a personal, single-user, YouTube-style Valorant esports VOD hub consisting of a **cross-platform PC program** (Linux and Windows) and an **offline-first Android APK**.

- **Why it exists:** Public YouTube mixes spoilers, messy titles, missing match stats, and requires an internet connection on mobile. Valo Univr gives the user a private, curated, spoiler-safe library of Valorant pro matches where every video is an individual map linked to its BO3/BO5 series, complete with 5v5 team comps, map/series scores, and full 10-player scoreboards.
- **Zero-cloud, same-Wi-Fi workflow:** The PC acts as the master library, match-data scraper, YouTube-only downloader, and local Wi-Fi Sync Server. When the phone is on the same Wi-Fi, the user taps **Sync** to download new videos, updated metadata/stats, watch progress, and even newer APK builds straight from the PC — then watches everything completely offline anywhere.
- **GitHub-ready & cross-platform:** Built to run cleanly on both **Linux and Windows** (and packaged for Android) so it can be shared publicly on GitHub using the **`presenter` 3-folder workspace** (`main/`, `raw/`, `github/`) with zero personal data or secret leaks.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals (v1)
1. **YouTube-Style VOD Experience (PC + Android):** Dark, sharp-cornered browse feed, search, pro filters (Map, Agent, Team, Tournament, Series Format), and watch page.
2. **One Video Per Map + BO3/BO5 Series Switching:** Every video is a single map grouped under its parent series (`BO1`, `BO3`, `BO5`). Watching Map 1 provides instant switching to Map 2, Map 3, etc. in the same series.
3. **12-Digit Date+Time+Random ID:** Every map video is assigned a unique 12-digit numeric ID generated from the ingest date, hour, and random digits (`YYMMDDHH` + 4 random digits, e.g., `261220194821`).
4. **Match Info & Player Scoreboards:** Clicking any video displays its 5v5 team comps (agents), map final score (+ half breakdown and series score), and 10-player scoreboard (Agent, Rating, ACS, K/D/A, `+/-`, KAST%, ADR, HS%, FK/FD).
5. **Spoiler Shield:** Global toggle (default ON) that enforces end-to-end spoiler safety: hides match/series scores, player stats, and BO3/BO5 map count across Feed (series-grouped cards), Watch Series Switcher, Android selective sync (`Pick Series`), and PC Ingest (**Blind Auto-Ingest**), while still showing team comps on the Watch screen.
6. **Deep Search + YouTube-Only Downloader (PC):** Search matches by team, tournament, or VLR.gg URL; automatically fetch series/map metadata, team comps, scores, and player stats from VLR.gg; discover per-map VODs on YouTube; and **download strictly from YouTube only** via `yt-dlp` (with Blind Auto-Ingest when Spoiler Shield is ON, full editable preview when OFF, and manual local MP4 import fallback).
7. **Same-Wi-Fi Sync, Offline Playback & Wi-Fi APK Self-Update:** Phone pairs with PC over LAN (QR code or mDNS discovery), downloads videos with resumable byte-range transfers and SHA-256 verification to local storage, syncs watch progress two-way, and can pull/install newer `.apk` builds directly from the PC over Wi-Fi.
8. **Optional Phone-Friendly Compression:** PC can optionally transcode a lighter `720p` H.264/AAC MP4 copy via `ffmpeg` for phone sync (configurable: `720p_mobile` vs `original`), plus choice of `Sync All New` vs selective sync (`Pick Series` when Spoiler Shield is ON; `Pick Series` or `Pick Maps` when OFF).
9. **Linux + Windows PC Support & `presenter` Hygiene:** Works identically on Linux and Windows; workspace uses `presenter` (`main/`, `raw/`, `github/`).

### Non-Goals (v1 — Deferred to v2+)
- No user accounts, login systems, cloud storage/CDN, or WAN/public-internet streaming.
- No downloading video streams from Twitch, Kick, Bilibili, or non-YouTube video hosts (external sites are queried for match stats/metadata/VOD hints only; video downloads are YouTube-only).
- Deferred to v2: automated round/pistol/clutch chapter markers, timestamped study notes/bookmarks, custom user playlists, and secondary stats scrapers beyond VLR.gg (e.g., Liquipedia, Rib.gg).

### Anti-Goals (Failure Conditions)
- **OOM crashes on Android:** Multi-GB VODs must never be buffered in WebView/JavaScript memory; all downloads must stream natively to phone disk with resume support.
- **Match spoilers:** Opening a match with Spoiler Shield enabled must never flash scores, K/D/A, or reveal that a BO3 went to Map 3 before the user opts in.
- **Broken Windows compatibility:** No hardcoded `/home/` paths, POSIX-only shell calls, or Linux-only tooling in application code.
- **Secret or PII leaks to GitHub:** `github/` must pass `presenter.py scan --check-git-history` with zero findings; personal media libraries and LAN pairing tokens live in OS user data directories, never inside the repo.

---

## 3. Approaches Considered & Chosen Architecture

Three build approaches were evaluated:

| Approach | Summary | Trade-offs | Decision |
| :--- | :--- | :--- | :--- |
| **Option 1: Shared React/Tailwind UI + Python PC Hub → Electron (Linux & Windows) + Capacitor Android APK** | Python (`FastAPI` + `SQLite` + `yt-dlp` + `ffmpeg`) runs the PC hub & Wi-Fi sync server. One React + TypeScript + Tailwind/shadcn UI runs inside Electron on Linux/Windows and inside Capacitor on Android, paired with a small native Kotlin plugin for resumable GB downloads, local playback, and Wi-Fi APK updates. | Larger PC bundle (~120 MB for Electron); Android syncing works best while foregrounded (mitigated via Android Foreground Service during active sync). | **Selected (User Choice)** |
| **Option 2: React PC App + Python PC Hub + Pure Native Kotlin/Compose Android APK** | Same PC hub/app, but a separate native Kotlin + Jetpack Compose + Media3/ExoPlayer Android app with WorkManager background sync. | Best native Android video/background sync and tiny APK (~20 MB), but requires building and maintaining two completely separate UIs. | Rejected |
| **Option 3: Single-Codebase Flutter (Linux + Windows + Android) + Python Helper** | One Dart/Flutter UI compiled natively for all 3 platforms, calling a Python helper on PC. | Native speed & smaller binaries, but drops the React/Tailwind/shadcn brand stack and requires heavier Flutter desktop + Android toolchain setup. | Rejected |

**Why Option 1 fits:** One UI codebase powers Linux, Windows, and Android with exact adherence to the brand's React + Tailwind + shadcn/ui design system, Python handles scraping/`yt-dlp`/`ffmpeg` natively across Linux and Windows, and a focused native Kotlin Capacitor plugin eliminates WebView weaknesses for multi-GB offline downloads and APK self-updates.

---

## 4. Constraints, Environment & Visual Identity

### Development & Target Constraints
- **Current host & local toolchain (User Choice 3A):** Ubuntu 24.04 Linux currently has `python3` 3.12, `ffmpeg` 6.1, and system `yt-dlp` installed. Phase 1 provisions local toolchains on this host: a Python venv (with latest `yt-dlp`), **Node.js (LTS)**, **Java JDK (17 or 21)**, and **Android SDK command-line tools** (`sdkmanager`, `platform-tools`, `build-tools`, Android platform) so `ui/`, Linux Electron builds, Kotlin plugin tests, and sideloadable Android `.apk` builds compile and verify locally for immediate Wi-Fi update testing. **Windows `.exe` builds and cross-platform CI checks** run via GitHub Actions on `windows-latest` and `ubuntu-latest`.
- **Cross-platform OS data paths (never stored inside the git repo):**
  - Linux: `~/.local/share/valo-univr/` (or `$XDG_DATA_HOME/valo-univr/`)
  - Windows: `%LOCALAPPDATA%\valo-univr\`
  - Overrideable via `VALO_UNIVR_DATA_DIR` environment variable.
  - Subfolders inside data dir: `db/library.sqlite`, `videos/`, `thumbnails/`, `apk-releases/`, `logs/`.
- **`presenter` 3-Folder Layout:** After approval of this design doc, `<project_root>` will be converted via `presenter.py convert` so `raw/` holds the immutable day-1 baseline, `main/` holds the active codebase (with detached git remotes), and `github/` holds the sanitized public repository.

### Visual Identity (Brand Rules — Strictly Enforced)
Per `applying-brand-identity`:
- **Obsidian Dark Palette:** Canvas `#000000`, charcoal cards/surfaces `#1F1F1F` (hover `#2A2A2A`, active `#333333`), borders `#2B2B2B`, primary text `#FFFFFF`, muted text `#8C8C8C`, primary accent `#FF9B22` (with `#000000` foreground), alert/destructive red `#D9383A`.
- **Zero Green Anywhere:** No green, lime, emerald, or teal hues anywhere in the UI, icons, badges, win indicators, or progress bars. Represent positive/synced/win states with `#FFFFFF` or `#FF9B22` paired with explicit icons (`Check`, `ArrowUp`) and status labels (`Synced`, `Win`, `Ready`).
- **Sharp 90-Degree Corners Everywhere:** `0px` border radius (`rounded-none`, shadcn `--radius: 0rem`) on all cards, thumbnails, buttons, inputs, modals, badges, avatars, and progress bars.
- **Typography & Copy:** Bold uppercase condensed headings (`Barlow Condensed` / `Oswald` / `Inter`), `Inter` body text, `tabular-nums` on all scores, IDs, stats, durations, and percentages. Active voice, concise labels, zero exclamation marks in standard UI copy.
- **Stack:** React (TypeScript), Tailwind CSS, shadcn/ui (`--radius: 0rem`), Lucide React icons.

---

## 5. System Architecture & Component Boundaries

### Repository Layout (inside `main/`)
```text
main/
  hub/                        # Python 3.12+ FastAPI local backend & Wi-Fi sync server
    src/valo_hub/
      api/                    # REST routes: catalog, ingest, media (Range), sync, apk, health
      db/                     # SQLite schema, migrations, repository layer
      scraper/                # VLR.gg search & match parser (isolated module + HTML fixtures)
      downloader/             # Strict YouTube-only validator, yt-dlp runner, ffmpeg thumbnails/720p transcode
      discovery/              # LAN IP detection, mDNS (_valounivr._tcp.local.), QR payload generator
      models/                 # Pydantic schemas & 12-digit ID generator
    tests/                    # pytest unit & integration tests (with offline HTML fixtures)
    pyproject.toml
  ui/                         # Shared React + TypeScript + Tailwind + shadcn/ui app
    src/
      api/                    # Unified client adapter (PC Hub HTTP vs Android offline + sync bridge)
      components/             # FeedCard, VideoPlayer, SeriesQueue, MatchScoreboard, TeamComps, SpoilerGuard, Filters
      pages/                  # FeedPage, WatchPage, SeriesPage, IngestPage (PC), SyncPage (Android), SettingsPage
      store/                  # Client state (Spoiler Shield, filters, sync queue, playback progress)
      assets/                 # Bundled Valorant agent & map icons/manifests (offline-ready)
  desktop/                    # Electron shell for Linux & Windows
    src/main.ts               # Spawns Python hub child process, manages port/lifecycle, opens BrowserWindow
    electron-builder.yml      # Linux AppImage + Windows NSIS/portable exe packaging
  mobile/                     # Capacitor Android project wrapping ui/dist
    capacitor.config.ts
    android/
      app/src/main/java/.../
        ValoSyncPlugin.kt     # Native OkHttp resumable downloader, Foreground Service, SHA-256 verify, local file server, APK FileProvider updater
  .github/workflows/          # CI: tests + build Linux AppImage, Windows exe, Android APK
```

### Runtime Mode Split (PC vs Android)
The shared `ui/` detects its runtime (`electron` vs `capacitor` vs `browser-dev`) via a thin `PlatformAdapter` interface:
- **PC (`electron` / dev browser):** Connects directly to `http://127.0.0.1:<port>` (the local Python Hub started automatically by Electron). Enables the **Ingest / Deep Search** tab and **Wi-Fi Sync Server / QR Pairing** panel.
- **Android (`capacitor`):** Reads catalog metadata, thumbnails, and video files directly from local phone storage (100% offline-first). Enables the **Wi-Fi Sync & Updates** tab to connect to the paired PC Hub (`http://<pc-lan-ip>:<port>`) when on the same Wi-Fi.

---

## 6. Data Model & 12-Digit Video ID

### 12-Digit Video ID (`map_videos.id`)
- **Format:** `YYMMDDHH` (UTC creation timestamp, 8 digits) + `RRRR` (4 cryptographically random decimal digits via `secrets.randbelow(10000)`, zero-padded) = **12 digits**, e.g. `261220194821`. *(Design call: UTC keeps IDs consistent across timezone travel and DST changes; stored as `TEXT` primary key so leading zeros are preserved and JavaScript never truncates precision.)*
- **Collision handling:** Verified against SQLite `UNIQUE` constraint on `map_videos.id`; retries up to 20 times on collision.
- **File naming:** Video and thumbnail files use the 12-digit ID (`videos/261220194821.mp4`, `videos/261220194821_720p.mp4`, `thumbnails/261220194821.jpg`), keeping filenames OS-safe on both Windows and Linux.

### SQLite Schema (PC Hub)
- **`series`**:
  - `id` (`TEXT` PK, UUIDv4), `vlr_match_id` (`TEXT` nullable UNIQUE), `vlr_url` (`TEXT` nullable)
  - `title` (`TEXT`, e.g. `FNATIC vs LOUD`), `tournament` (`TEXT`), `stage` (`TEXT` nullable), `match_date` (`TEXT` ISO-8601 date)
  - `format` (`TEXT`: `BO1` | `BO3` | `BO5`), `team_a_name` (`TEXT`), `team_a_tag` (`TEXT`), `team_b_name` (`TEXT`), `team_b_tag` (`TEXT`)
  - `team_a_series_score` (`INTEGER`), `team_b_series_score` (`INTEGER`), `veto_text` (`TEXT` nullable)
  - `created_at`, `updated_at` (`TEXT` ISO-8601 UTC)
- **`map_videos`**:
  - `id` (`TEXT` PK — 12-digit ID), `series_id` (`TEXT` FK → `series.id`), `map_number` (`INTEGER` 1..5), `map_name` (`TEXT`)
  - `title` (`TEXT`), `team_a_score` (`INTEGER`), `team_b_score` (`INTEGER`)
  - `team_a_atk_score`, `team_a_def_score`, `team_b_atk_score`, `team_b_def_score` (`INTEGER` nullable)
  - `youtube_url` (`TEXT` nullable for local imports), `youtube_video_id` (`TEXT` nullable), `youtube_section` (`TEXT` nullable, e.g. `01:12:30-02:04:15`)
  - `duration_sec` (`INTEGER` nullable)
  - `pc_file_name` (`TEXT`), `pc_file_size` (`INTEGER`), `pc_sha256` (`TEXT`)
  - `mobile_file_name` (`TEXT` nullable), `mobile_file_size` (`INTEGER` nullable), `mobile_sha256` (`TEXT` nullable)
  - `thumbnail_file_name` (`TEXT` nullable)
  - `status` (`TEXT`: `queued` | `downloading` | `processing` | `ready` | `failed`), `error_message` (`TEXT` nullable)
  - `created_at`, `updated_at` (`TEXT` ISO-8601 UTC), `deleted_at` (`TEXT` nullable — soft-delete tombstone for phone sync)
- **`player_stats`**:
  - `id` (`INTEGER` PK AUTOINCREMENT), `map_video_id` (`TEXT` FK → `map_videos.id` ON DELETE CASCADE)
  - `team_side` (`TEXT`: `A` | `B`), `slot_order` (`INTEGER` 1..5)
  - `player_name` (`TEXT`), `agent_name` (`TEXT`)
  - `rating` (`REAL` nullable), `acs` (`INTEGER` nullable), `kills` (`INTEGER`), `deaths` (`INTEGER`), `assists` (`INTEGER`), `kd_diff` (`INTEGER`)
  - `kast_pct` (`INTEGER` nullable), `adr` (`INTEGER` nullable), `hs_pct` (`INTEGER` nullable), `first_kills` (`INTEGER` nullable), `first_deaths` (`INTEGER` nullable)
  - *(Team comps for Team A and Team B are derived directly from the 5 `agent_name` entries per `team_side` so comps and scoreboards never drift out of sync.)*
- **`watch_progress`**:
  - `map_video_id` (`TEXT` PK FK → `map_videos.id`), `position_sec` (`REAL` default `0`), `completed` (`INTEGER` 0/1), `updated_at` (`TEXT` ISO-8601 UTC)
- **`app_settings`**:
  - Key-value table storing: `pair_token` (random 32-char LAN auth token generated on first run), `pair_pin` (6-digit fallback code), `mobile_quality` (`720p_mobile` | `original`, default `720p_mobile`), `pc_max_height` (default `1080`), `spoiler_shield_default` (`true`), `hub_port` (default `8742`).

### Android Offline Store
- Stored under `Context.getExternalFilesDir(null)` (app-scoped external storage; no broad storage permissions required on Android 11+):
  - `catalog.json` (atomic write-and-rename snapshot of `series`, `map_videos`, `player_stats`, and `watch_progress` plus `local_downloaded` flags — fast and reliable for personal libraries up to thousands of maps)
  - `thumbnails/<12-digit-id>.jpg`
  - `videos/<12-digit-id>.mp4` (and `.mp4.part` during resumable download)
  - `updates/valo-univr-latest.apk` (temporary downloaded update APK)

---

## 7. Deep Search & YouTube-Only Ingest Pipeline (PC)

### Step 1: External Match Search & Metadata Extraction (VLR.gg)
- User enters a search query (e.g., `"Fnatic vs LOUD Masters Tokyo"`) or pastes a direct VLR.gg match URL.
- **Search:** Hub queries VLR.gg search/results and returns candidate series (Teams, Tournament, Date, Format — series score masked if Spoiler Shield is ON).
- **Match Detail Parse:** When the user selects a series, Hub fetches the VLR.gg match page and extracts:
  - Tournament, Stage, Match Date, BO1/BO3/BO5 format, Veto string, Overall Series Score.
  - Per-map list (`map_number`, `map_name`, Team A/B scores, Attack/Defense half splits).
  - 5v5 Team Comps + 10-player scoreboards per map (`player_name`, `agent_name`, `rating`, `acs`, `kills`, `deaths`, `assists`, `kd_diff`, `kast_pct`, `adr`, `hs_pct`, `first_kills`, `first_deaths`).
  - Any VOD links listed on VLR.gg for each map.

### Step 2: YouTube-Only Video Discovery (Deep Search)
For each map in the series:
1. **Strict YouTube Filter on VLR Links:** Inspect any VOD links scraped from VLR.gg. Accept **only** URLs whose parsed hostname is strictly one of `youtube.com`, `www.youtube.com`, `m.youtube.com`, `youtu.be`. Discard Twitch, Kick, and all other hosts automatically.
2. **YouTube Deep Search Fallback:** If a map has no direct YouTube link (or only a Twitch link), run a `yt-dlp` metadata search (`ytsearch8:<TeamA> vs <TeamB> <MapName> Map <N> <Tournament> Valorant`) — metadata only, no download yet.
3. **Candidate Ranking:** Score YouTube candidates by:
   - Exact/fuzzy match on Team A + Team B names/tags, Map name or `Map N`, and Tournament keywords
   - Preferred official/known VOD channels (e.g. VALORANT Champions Tour / VCT regional channels)
   - Duration sanity check (single-map VODs typically 25–110 min; flag >120 min candidates as possible full-series VODs so the user can supply a start–end timestamp clip).
4. **Ingest Flow (Spoiler-Aware — User Choice 2A):**
   - **When Spoiler Shield is ON (Blind Auto-Ingest):** Selecting a series from search presents a one-click **Blind Auto-Ingest** action. The backend scrapes VLR.gg, auto-selects the highest-confidence per-map YouTube candidate for each map (minimum confidence threshold + single-map duration window `20–120 min`), and queues downloads/transcoding immediately. Progress UI displays only masked series status (`Ingesting Series — Downloading...`, percentage of current step) without revealing map count, map scores, player stats, or raw YouTube video titles/durations. If any map cannot be auto-matched with high confidence (e.g., no single-map match found or only a `>120 min` full-broadcast VOD exists), the series is marked `Needs Review` without showing spoilers until the user explicitly clicks **Reveal & Edit Match** (escape hatch) to inspect candidates, paste a YouTube URL, set a `HH:MM:SS-HH:MM:SS` clip range, or edit stats.
   - **When Spoiler Shield is OFF (Full Curator Preview):** Before downloading, display the full series and all maps, editable team comps & player stats, and the ranked YouTube candidates per map (with dropdown to swap candidates, paste a custom YouTube URL, specify a `HH:MM:SS-HH:MM:SS` clip range, or skip a map).

### Step 3: Download, Transcode & Catalog Registration
- **Hard YouTube-Only Gate:** The downloader validates every URL against the YouTube hostname allowlist before calling `yt-dlp` and rejects any non-YouTube URL with HTTP 400.
- **Download Job Queue:** Background async worker runs `yt-dlp` (with `--no-playlist`, preferring H.264/AAC MP4 up to configured max height, default `1080p`, remuxing via `ffmpeg` if needed; using `--download-sections "*start-end"` when a map clip range is supplied).
- **Post-Processing:**
  1. Assign the **12-digit ID** (`YYMMDDHH` + 4 random digits) when the job is created.
  2. Save PC master file as `videos/<id>.mp4`, extract duration via `ffprobe`, compute `pc_sha256`.
  3. Generate `thumbnails/<id>.jpg` (1280×720) from YouTube thumbnail or an `ffmpeg` frame grab.
  4. If `mobile_quality == 720p_mobile`, transcode `videos/<id>_720p.mp4` (`ffmpeg` H.264 `libx264` `-preset fast -crf 24 -vf scale=-2:720 -r 30` + AAC 128k + `-movflags +faststart`) and compute `mobile_sha256`.
  5. Mark map `status = ready` so it immediately appears in the PC feed and becomes eligible for Wi-Fi phone sync.
- **Local File Import Fallback:** A second tab in Ingest lets the user pick an already-downloaded local `.mp4`/`.mkv` file from disk, optionally attach VLR.gg stats (or enter comps/scores manually), assign a 12-digit ID, and import it without hitting YouTube.

---

## 8. Same-Wi-Fi Sync, Offline Playback & Wi-Fi APK Update

### LAN Discovery & Pairing
- PC Hub binds to `0.0.0.0:<hub_port>` (default `8742`) and broadcasts `_valounivr._tcp.local.` via mDNS (`zeroconf`), publishing hub name and port.
- PC Settings/Sync panel displays a **Pairing QR Code** containing JSON `{ "host": "<pc-lan-ip>", "port": 8742, "token": "<pair_token>", "name": "<hostname>" }`, plus the raw IP, port, and 6-digit pairing PIN as a manual fallback if the user prefers typing over camera scanning.
- All `/api/sync/*`, `/api/media/*`, and `/api/app/apk/*` endpoints require `X-ValoUnivr-Token: <pair_token>` (except `/api/health` and `/api/pair/pin` for initial pairing).
- **Windows/Linux Firewall Guidance:** On first run, the PC Sync panel shows the exact LAN URL and port, and the Windows installer adds a local-network firewall rule (with clear status indicator if LAN reachability needs firewall approval).

### Sync Protocol
1. **Handshake & Health Check:** Phone calls `GET /api/health` (timeout 3s) to verify the PC Hub is reachable on the same Wi-Fi.
2. **Watch Progress Merge (`POST /api/sync/progress`):** Phone uploads its local `watch_progress` entries; PC merges via last-write-wins (`updated_at`) and returns the merged progress map.
3. **Catalog Manifest (`GET /api/sync/manifest?since=<last_sync_iso>`):** Returns updated/new `series`, `ready` `map_videos` (with `pc_file_size`/`pc_sha256` and `mobile_file_size`/`mobile_sha256`), `player_stats`, soft-deleted `map_video` IDs (`deleted_ids`), and `latest_apk` metadata.
4. **Cleanup Deletions:** Phone removes local video & thumbnail files for any ID in `deleted_ids`.
5. **Thumbnail Sync:** Phone downloads missing thumbnails (`GET /api/media/{id}/thumbnail`).
6. **Video Download Queue (Native Kotlin `ValoSyncPlugin`):**
   - Based on user preference (`Sync All New` vs selective sync) and quality (`720p_mobile` with fallback to `original` if no mobile transcode exists), phone queues missing map videos. When Spoiler Shield is ON, selective sync is **Pick Series** (selecting a series queues all maps in that series without displaying map count or total map slots); when Spoiler Shield is OFF, users may pick either full series or individual maps.
   - `ValoSyncPlugin` runs an **Android Foreground Service** with a live progress notification while syncing so Android does not kill multi-GB downloads when the screen dims.
   - Each download sends `Range: bytes=<existing_part_size>-` to `GET /api/media/{id}/video?variant=mobile|original` (PC Hub supports full HTTP `206 Partial Content` streaming).
   - Appends directly to `videos/<id>.mp4.part` using buffered native I/O (64 KB chunks), computes SHA-256 on completion, and atomically renames to `videos/<id>.mp4`. If SHA-256 mismatches, deletes `.part` and reports retryable error.
   - Phone can also delete individual local video files anytime to free space without deleting them from PC (marked `synced_offloaded` locally so `Sync All New` won't immediately re-download them unless explicitly requested).

### Offline Video Playback on Android
- `ValoSyncPlugin` exposes a local loopback HTTP byte-range file server (`127.0.0.1:<ephemeral-port>`, bound to localhost only, per-session random path token) serving `videos/<id>.mp4` with full `206 Partial Content` support — guaranteeing smooth seeking on 1–4 GB MP4 files inside Android WebView `<video>` with zero RAM spikes. *(Design call: loopback range server avoids WebView `file://` / `Capacitor.convertFileSrc` seeking quirks across Android OEM builds.)*
- Fullscreen button locks orientation to landscape on Android and restores portrait on exit.

### Self-Updating the Android APK Over Wi-Fi
- PC Hub monitors `<data_dir>/apk-releases/` (and a configurable repo build output folder) for `latest.json` (`version_code`, `version_name`, `file_name`, `sha256`, `release_notes`) + the `.apk` file.
- During Sync (or via `Check for Update` in Android Sync screen), the phone compares `latest_apk.version_code` against its installed `BuildConfig.VERSION_CODE`.
- If newer, the user taps `Update App`: `ValoSyncPlugin` downloads the `.apk` from `GET /api/app/apk/download`, verifies `sha256`, and invokes Android's package installer via `FileProvider` (`ACTION_VIEW` with `application/vnd.android.package-archive`, prompting Android's `Install unknown apps` permission once if needed).

---

## 9. UI Flows & Spoiler Shield Behavior

### Navigation & Key Screens
- **Feed (`FeedPage` — PC & Android):** Top search bar + Spoiler Shield toggle + filter bar (Map, Agent, Team, Tournament, Format, and `Downloaded Only` toggle on Android).
  - *When Spoiler Shield is ON (User Choice 1A):* Renders **one sharp `#1F1F1F` card per series** (thumbnail from Map 1, Team A vs Team B, Tournament/Date, BO1/BO3/BO5 badge, `#FF9B22` overall progress bar, `SCORE HIDDEN`). Clicking a series card opens its Watch screen at Map 1 or the user's latest unfinished map. Map and Agent filters match any series containing that map/agent without exposing which map number matched.
  - *When Spoiler Shield is OFF:* Renders **one card per individual map video** showing 16:9 thumbnail, map badge (`ASCENT · MAP 1`), 12-digit ID, duration, `#FF9B22` watch-progress bar, Team A vs Team B, tournament/date, 5v5 agent icon strip, and map score badge.
- **Series Archive (`SeriesPage` — PC & Android):** *(Assistant call)* Dedicated browse-by-series catalog grouped by Tournament and Date, always rendering one card per BO1/BO3/BO5 series with format and offline sync status. Clicking opens the series Watch screen (when Spoiler Shield is ON) or expands its ordered map list with per-map jump links (when Spoiler Shield is OFF).
- **Watch Screen (`WatchPage` — PC: 2-column; Android: stacked player → series switcher → match info):**
  - **Player:** Play/pause, `±10s` skip, playback speed (`0.5x`, `0.75x`, `1x`, `1.25x`, `1.5x`, `2x`), fullscreen, auto-saves resume position every 5 seconds.
  - **Series Switcher ("Series Queue"):** Lists maps of the current BO3/BO5 so the user can jump directly to the next map.
  - **Match Details & Scoreboard:**
    - Header: Tournament, Stage, Date, 12-digit ID (with copy button), Map Name, Map Score & Half Splits, Overall Series Score.
    - **Team Comps:** 5v5 agent cards for Team A and Team B (visible even with Spoiler Shield ON, since agent picks occur pre-match).
    - **Player Scoreboards:** Sharp `tabular-nums` tables for Team A and Team B (`Player`, `Agent`, `ACS`, `K/D/A`, `+/-`, `KAST`, `ADR`, `HS%`, `FK/FD`, `Rating`). Compact column toggle on mobile screens.
- **Ingest / Deep Search (`IngestPage` — PC only):** Search VLR.gg → pick series → **Blind Auto-Ingest** (when Spoiler Shield is ON, with `Reveal & Edit Match` escape hatch on low-confidence/manual review) OR full editable comps/stats + YouTube candidate picker (when Spoiler Shield is OFF) → live download job queue; second tab for local MP4 import.
- **Sync & Updates (`SyncPage` — Android only) / Wi-Fi Server (`SettingsPage` — PC):** QR pairing, connection status, `Sync All New` vs selective sync (`Pick Series` when Spoiler Shield is ON; `Pick Series`/`Pick Maps` when OFF) with live progress bars, storage breakdown, and Wi-Fi APK update card.

### Spoiler Shield Rules (Default: ON)
When Spoiler Shield is ON:
1. **Feed & Filters:** Feed renders **one card per series** (never revealing whether a BO3 has 2 or 3 maps, or a BO5 has 3, 4, or 5 maps), masks scores as `SCORE HIDDEN`, and runs Map/Agent filters at series scope without exposing map numbers.
2. **Watch Screen:** **Team Comps remain visible**, while **Map Score, Half Splits, Series Score, and Player Scoreboard stats** are blurred/hidden behind a sharp `REVEAL MATCH STATS` button (reveals only the current map without disabling the global shield).
3. **Series Switcher:** Always renders the full format slot count for BO3 (`MAP 1`, `MAP 2`, `MAP 3`) and BO5 (`MAP 1`–`MAP 5`), masking decider map names/availability as `SPOILER PROTECTED` until revealed or unlocked after finishing the preceding map (showing a clean `Series concluded` notice only if the user clicks into an unplayed decider slot).
4. **Video Durations:** Duration badges on cards stay hidden behind Spoiler Shield by default (toggleable in Settings) so a short duration doesn't spoil a stomp.
5. **PC Ingest & Android Sync:** PC Ingest defaults to **Blind Auto-Ingest** (masking map count, scores, stats, and YouTube titles/durations unless `Reveal & Edit Match` is clicked), and Android selective sync operates at **Series level (`Pick Series`)** without revealing map count.

---

## 10. Packaging, CI & `presenter` Distribution

- **PC Desktop App (Linux & Windows):**
  - `hub/` can run directly in dev via `uvicorn` (Python venv) and is bundled into a standalone executable via `PyInstaller` for release packaging.
  - `desktop/` (Electron) spawns the local hub on a free/configured port, waits for `/api/health`, loads the React UI, and shuts down the hub cleanly on app quit.
  - `electron-builder` builds Linux `.AppImage` and Windows `.exe` (NSIS installer + portable build).
  - External binaries (`yt-dlp`, `ffmpeg`): Electron checks bundled/app-data binaries first, then system PATH, and displays a clear status/setup panel in Settings if missing (plus Windows/Linux release scripts can bundle or download `yt-dlp` & `ffmpeg` cleanly).
- **Android APK:**
  - Built via `npm run build` (`ui/`) → `npx cap sync android` → `./gradlew assembleRelease` (or `assembleDebug` for quick local sideloading).
  - Signing keystore stays strictly outside git (in user's local private folder or GitHub Actions encrypted secrets — never committed to `github/`).
  - Helper script copies newly built `.apk` + writes `latest.json` into `<data_dir>/apk-releases/` so the phone can self-update over Wi-Fi immediately.
- **GitHub Actions (`.github/workflows/build.yml`):**
  - Runs backend `pytest` + frontend lint/typecheck/build on push/PR.
  - Builds Linux AppImage, Windows `.exe`, and Android `.apk` artifacts cleanly across `ubuntu-latest` and `windows-latest` runners.
- **`presenter` Hygiene:**
  - Never commit `.env`, signing keystores (`.jks`, `.keystore`), media files, SQLite DBs, or personal LAN IPs to `github/`.
  - Before any push from `github/`, run `presenter.py scan <project_root> --check-git-history` and verify zero findings.

---

## 11. Implementation Roadmap

1. **Phase 1 — Toolchain, Workspace & Foundation:** Provision local Ubuntu toolchains (Python venv with latest `yt-dlp`, Node.js LTS, Java JDK 17/21, Android SDK command-line tools), convert workspace into `presenter` 3-folder layout (`main/`, `raw/`, `github/`), initialize `hub/` (FastAPI + SQLite + 12-digit ID generator) and `ui/` (React + TypeScript + Tailwind + shadcn/ui with strict obsidian/orange 0px-radius tokens).
2. **Phase 2 — Deep Search & YouTube-Only Ingest (PC Hub):** Implement VLR.gg search & match scraper (with offline HTML fixture tests), strict YouTube-only URL validator & YouTube candidate search/confidence ranker, Blind Auto-Ingest + Manual Preview APIs, `yt-dlp` download queue, and `ffmpeg` thumbnail + optional 720p mobile transcoder.
3. **Phase 3 — PC Desktop App (MVP):** Build shared `FeedPage` (series-grouped when Spoiler Shield ON, per-map when OFF), `SeriesPage`, Pro Filters, `WatchPage` (player + spoiler-safe BO3/BO5 Series Switcher + Team Comps + 10-player Scoreboard + Spoiler Shield), PC `IngestPage` (Blind Auto-Ingest + Reveal/Edit + Local Import), and Electron desktop wrapper (verified locally on Linux).
4. **Phase 4 — Android APK & Wi-Fi Sync (MVP):** Add PC LAN Sync Server (mDNS + QR pairing + HTTP Range streaming + progress merge + APK update endpoint), wrap `ui/` in Capacitor, implement and unit-test `ValoSyncPlugin.kt` (Foreground Service resumable downloader, SHA-256 verification, localhost Range player server, Wi-Fi APK self-updater), build a sideloadable `.apk` locally via Gradle, and verify Wi-Fi sync/update flow.
5. **Phase 5 — CI, Windows Builds & GitHub Release:** Add GitHub Actions CI (`.github/workflows/build.yml`) running tests and packaging Linux `.AppImage`, Windows `.exe` (verified via `windows-latest` CI builds & tests, plus optional user testing on Windows), and Android `.apk`, then run `presenter.py sync` + `presenter.py scan --check-git-history` before public GitHub push.

---

## 12. Decisions Left to the Builder

The builder is free to settle these implementation details during planning without re-confirming:
- Exact package versions for FastAPI, `httpx`, `selectolax`/`beautifulsoup4`, `zeroconf`, React, Vite, Tailwind, shadcn/ui, Electron, and Capacitor.
- Exact VLR.gg HTML/CSS selectors (must be isolated inside `hub/src/valo_hub/scraper/` and covered by fixture unit tests so upstream HTML tweaks are easy to fix).
- Bundled Valorant agent/map icon asset source (using clean open/community or locally bundled square agent badges/icons with text fallbacks so offline mode never shows broken images).
- Internal state management library in `ui/` (e.g., Zustand or React Context + TanStack Query).
- Exact Electron IPC channel names and Vite dev proxy configuration.
- Automated test runner setup (`pytest` for `hub/`, `vitest` for `ui/`, JUnit for `ValoSyncPlugin.kt`).

---

## 13. Summary of Assistant Design Calls

These defaults were chosen by the assistant so the spec is complete and unambiguous — adjust any before approving:
- **12-digit ID format:** UTC `YYMMDDHH` + 4 cryptographically random digits (`TEXT` primary key, collision-checked) so date, hour, and randomness are all encoded cleanly.
- **`SeriesPage` definition:** Dedicated browse-by-series archive grouped by Tournament/Date (always 1 card per BO1/BO3/BO5 series; opens Watch screen when Spoiler Shield is ON or expands map list when OFF).
- **Spoiler Shield default & Team Comps:** Default ON; Team Comps remain visible on the Watch screen (since agent picks occur pre-match) while scores, half splits, player stats, map counts, and card durations stay hidden.
- **Android offline catalog & playback:** Atomic `catalog.json` + local image/video files under app-scoped `externalFilesDir`, played through a tiny localhost-only HTTP byte-range server inside `ValoSyncPlugin.kt` for stutter-free seeking on multi-GB MP4s without broad Android storage permissions.
- **Wi-Fi security & pairing:** Random 32-char LAN token embedded in the QR code (plus 6-digit PIN fallback) so other devices on the same Wi-Fi cannot access or alter your library.
- **OS data directory:** Media, SQLite DB, and APK releases live in OS user data dirs (`~/.local/share/valo-univr/` on Linux, `%LOCALAPPDATA%\valo-univr\` on Windows), keeping the `presenter` repo clean and portable.
- **Visual design:** Obsidian/charcoal/orange palette (`#000000`, `#1F1F1F`, `#FFFFFF`, `#FF9B22`, `#D9383A`), strictly `0px` sharp corners, zero green anywhere.
