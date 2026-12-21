# Valo Univr — Plan 1: Workspace, Toolchains & PC Hub Backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Provision local toolchains, convert the repository into the `presenter` 3-folder layout (`main/`, `raw/`, `github/`), and build the complete, tested Python PC Hub (`main/hub/`) supporting SQLite storage, 12-digit IDs, VLR.gg scraping, strict YouTube-only downloading, Blind Auto-Ingest, Spoiler-Safe Catalog APIs, and the same-Wi-Fi Sync/Range/APK Update server.

**Architecture:** `main/hub/` is a modular FastAPI + SQLite application using `pathlib` and OS-specific user data directories so it runs identically on Linux and Windows. External scraping (`scraper/`) is isolated from downloading (`downloader/`) and LAN sync (`api/sync.py`, `api/media.py`, `discovery/`), with every interface verified by offline `pytest` fixtures before wiring UI or mobile clients.

**Tech Stack:** Python 3.12+, FastAPI, Uvicorn, SQLite3, Pydantic v2, httpx, selectolax, yt-dlp, ffmpeg/ffprobe, zeroconf, qrcode, pytest, presenter CLI.

**Spec:** [2026-12-20-valo-univr-design.md](../specs/2026-12-20-valo-univr-design.md)

## Global Constraints

- **Workspace layout:** All active development happens inside `main/`; `raw/` is strictly immutable (verified by `presenter.py status`); `github/` is only updated via `presenter.py sync` and audited via `presenter.py scan --check-git-history`.
- **Cross-platform PC compatibility:** Every path, subprocess invocation (`yt-dlp`, `ffmpeg`), and file I/O call must work cleanly on both Linux and Windows (`pathlib.Path`, UTF-8, no bash-only shell strings, no hardcoded `/home/` paths).
- **OS user data dir (never inside git):** Linux `$XDG_DATA_HOME/valo-univr` (fallback `~/.local/share/valo-univr`), Windows `%LOCALAPPDATA%\valo-univr`, overrideable via `VALO_UNIVR_DATA_DIR`.
- **12-digit video ID:** `YYMMDDHH` (UTC) + 4 cryptographically random decimal digits (`secrets.randbelow(10000)`), zero-padded, stored as 12-char `TEXT` primary key, collision-checked against SQLite `UNIQUE`.
- **Strict YouTube-only video downloads:** External sites (VLR.gg) are scraped for metadata/stats/VOD links only; downloader strictly allows only `youtube.com`, `www.youtube.com`, `m.youtube.com`, and `youtu.be`.
- **End-to-end Spoiler Shield:** Default ON; when `spoiler_shield=true`, APIs must never leak map counts (BO3 always exposes 3 slots, BO5 exposes 5), scores, half splits, player stats, or raw YouTube titles/durations.

## Review Focus

1. **Non-YouTube or spoofed URLs passed to ingest/downloader** (e.g., `https://twitch.tv/videos/123`, `https://youtube.com.evil.example/watch?v=abc`, `file:///etc/passwd`) -> rejected with HTTP 400 before `yt-dlp` is invoked (pinned in Tasks 4 & 5).
2. **BO3 2-0 sweep vs 2-1 series with `spoiler_shield=true`** across Feed, Series Detail, Blind Preview, and Ingest Jobs -> identical slot count (3 for BO3, 5 for BO5) and zero score/map-count/title leakage (pinned in Task 5).
3. **Malformed, resumable, and fallback HTTP `Range` video requests** (`bytes=1024-`, out-of-bounds `416`, `variant=mobile` falling back to original when mobile copy is absent) -> exact byte slice with `206` or `416` and safe fallback (pinned in Task 6).
4. **Incomplete VLR.gg HTML pages** (overtime `15-13`, missing half splits, missing optional stats like `rating`/`hs_pct`, Twitch-only VOD links) -> parser succeeds with `None` for missing fields and drops non-YouTube VODs cleanly (pinned in Task 3).
5. **Same-hour 12-digit ID collisions and path traversal filenames** (`../secret` on media/APK endpoints) -> ID generator retries up to 20 times on collision; media/APK endpoints reject traversal with HTTP 400/404 (pinned in Tasks 2 & 6).

---

## File Structure

- `main/hub/pyproject.toml` — Python package config, dependencies, `pytest` settings, `valo-hub` entry point.
- `main/hub/src/valo_hub/config.py` — Cross-platform data directory resolver (`Linux`/`Windows`/`VALO_UNIVR_DATA_DIR`) & subfolder bootstrap.
- `main/hub/src/valo_hub/models/ids.py` — 12-digit UTC date+hour+random ID generator & validator.
- `main/hub/src/valo_hub/models/urls.py` — Strict YouTube-only (`validate_youtube_url`, `is_allowed_youtube_url`) & VLR.gg (`validate_vlr_url`) URL validators shared by scraper and downloader.
- `main/hub/src/valo_hub/models/schemas.py` — Pydantic v2 request/response schemas shared across catalog, ingest, sync, and APK routes.
- `main/hub/src/valo_hub/db/schema.py` — SQLite DDL migrations (`series`, `map_videos`, `player_stats`, `watch_progress`, `app_settings`).
- `main/hub/src/valo_hub/db/repository.py` — Typed SQLite repository (CRUD, collision-safe ID allocation, soft-delete tombstones, last-write-wins progress merge, spoiler-aware queries).
- `main/hub/src/valo_hub/scraper/vlr.py` — Isolated VLR.gg search & match detail HTML parser (`httpx` + `selectolax`).
- `main/hub/src/valo_hub/downloader/youtube.py` — Strict YouTube hostname/video-ID validator & `yt-dlp` candidate ranker.
- `main/hub/src/valo_hub/downloader/worker.py` — Async download/transcode/local-import job manager (`yt-dlp`, `ffmpeg`, `ffprobe`, SHA-256).
- `main/hub/src/valo_hub/discovery/lan.py` — LAN IP detection, mDNS (`_valounivr._tcp.local.`) broadcaster, QR JSON payload, PIN rate limiter.
- `main/hub/src/valo_hub/api/auth.py` — Loopback vs `X-ValoUnivr-Token` LAN dependency.
- `main/hub/src/valo_hub/api/catalog.py` — Feed, Series Archive, Series Detail, Map Detail, Progress, Soft-Delete routes.
- `main/hub/src/valo_hub/api/ingest.py` — VLR Search, Preview (Blind/Full), Blind Auto-Ingest, Manual Commit, Local Import, Job Status routes.
- `main/hub/src/valo_hub/api/sync.py` — Progress merge & delta/full catalog manifest routes.
- `main/hub/src/valo_hub/api/media.py` — Thumbnail & RFC 7233 HTTP `Range` video streaming routes.
- `main/hub/src/valo_hub/api/apk.py` — Wi-Fi APK `latest.json` metadata & `.apk` download routes.
- `main/hub/src/valo_hub/app.py` — FastAPI app factory, lifespan (DB init, mDNS start/stop, worker startup), `/api/health`, `/api/settings`, `/api/pair/*`.
- `main/hub/tests/` — Offline pytest suite + VLR HTML fixtures.

---

### Task 1: Provision Local Toolchains & Convert Workspace with `presenter`

**Files:**
- Create: `main/hub/pyproject.toml`, `main/hub/src/valo_hub/__init__.py`, `main/.gitignore`
- Convert: `<project_root>` via `presenter.py convert` (creates `raw/`, `main/`, `github/`, `.presenter.json`)

**Interfaces:**
- Consumes: `~/.gemini/config/skills/presenter/scripts/presenter.py`
- Produces: Verified `presenter` 3-folder layout; local Python venv (`main/hub/.venv`); verified local `node`, `npm`, `java`, Android SDK (`ANDROID_HOME`/`sdkmanager`), `yt-dlp`, and `ffmpeg`.

- [ ] **Step 1: Preview `presenter` conversion with `--dry-run`**

Run: `python3 ~/.gemini/config/skills/presenter/scripts/presenter.py convert "<project_root>" --dry-run`
Expected: Exit `0`, prints preview moving `docs/` into `raw/`, `main/`, and `github/`.

- [ ] **Step 2: Apply `presenter` conversion and verify layout**

Run: `python3 ~/.gemini/config/skills/presenter/scripts/presenter.py convert "<project_root>" && python3 ~/.gemini/config/skills/presenter/scripts/presenter.py status "<project_root>"`
Expected: Exit `0`, `raw/` SHA-256 manifest verified, `main/.git` has no remotes, `github/` scan clean.

- [ ] **Step 3: Provision local toolchains (Python venv + Node.js LTS + JDK 17/21 + Android SDK cmdline-tools)**

Verify existing binaries first (including user-space paths like `~/.nvm`, `~/.local`, `~/Android/Sdk`); install any missing user-space toolchain cleanly without polluting `main/` or `github/`:
- Create `main/hub/.venv` (`python3 -m venv main/hub/.venv`) and install `fastapi`, `uvicorn[standard]`, `pydantic>=2`, `httpx`, `selectolax`, `yt-dlp`, `zeroconf`, `qrcode`, `python-multipart`, `pytest`, `pytest-asyncio`.
- Install Node.js LTS, JDK 17/21, and Android SDK (`platform-tools`, `platforms;android-34`, `build-tools;34.0.0`) if absent.

Run: `node --version && npm --version && java -version && main/hub/.venv/bin/yt-dlp --version && ffmpeg -version | head -n 1`
Expected: All 5 print valid versions (Node >= 20, Java 17 or 21, current `yt-dlp`, `ffmpeg` 6+).

- [ ] **Step 4: Create `main/hub/pyproject.toml`, `main/hub/src/valo_hub/__init__.py`, and `main/.gitignore`**

Configure `pyproject.toml` with package `valo-hub`, `src` layout, console script `valo-hub = "valo_hub.app:cli"`, and `pytest` config (`testpaths = ["tests"]`, `asyncio_mode = "auto"`). Ensure `main/.gitignore` excludes `.venv/`, `node_modules/`, `dist/`, `*.apk`, `*.jks`, `*.keystore`, `*.sqlite`, `*.mp4`.

- [ ] **Step 5: Verify editable install & initialize git commit in `main/`**

Run: `main/hub/.venv/bin/pip install -e main/hub && main/hub/.venv/bin/python -c "import valo_hub; print(valo_hub.__version__)"`
Expected: Prints `0.1.0`.

Run: `git -C main init && git -C main add .gitignore hub/pyproject.toml hub/src/valo_hub/__init__.py docs/ && git -C main commit -m "chore: bootstrap hub package in presenter main workspace"`

---

### Task 2: Cross-Platform Config, SQLite Schema & 12-Digit ID Generator

**Files:**
- Create: `main/hub/src/valo_hub/config.py`
- Create: `main/hub/src/valo_hub/models/__init__.py`, `main/hub/src/valo_hub/models/ids.py`, `main/hub/src/valo_hub/models/urls.py`, `main/hub/src/valo_hub/models/schemas.py`
- Create: `main/hub/src/valo_hub/db/__init__.py`, `main/hub/src/valo_hub/db/schema.py`, `main/hub/src/valo_hub/db/repository.py`
- Test: `main/hub/tests/test_ids_and_db.py`

**Interfaces:**
- Consumes: Standard library `sqlite3`, `pathlib`, `secrets`, `datetime`
- Produces:
  - `resolve_data_dir(env: Mapping[str, str] | None = None, platform_name: str | None = None) -> DataPaths` (`root`, `db_path`, `videos_dir`, `thumbnails_dir`, `apk_dir`, `logs_dir`)
  - `generate_video_id(now_utc: datetime | None = None, rng: Callable[[int], int] = secrets.randbelow) -> str`
  - `is_valid_video_id(value: str) -> bool`
  - `validate_youtube_url(url: str) -> str` (returns 11-char video ID or raises `ValueError`), `is_allowed_youtube_url(url: str) -> bool`, `validate_vlr_url(url: str) -> str`
  - `HubRepository(db_path: Path)` with methods: `init_db()`, `allocate_unique_video_id(now_utc=None) -> str`, `upsert_series(...)`, `create_map_video(...)`, `replace_player_stats(map_video_id, stats)`, `get_series_with_maps(series_id)`, `get_map_detail(map_id)`, `soft_delete_map(map_id) -> bool`, `upsert_watch_progress(map_id, position_sec, completed, updated_at=None)`, `merge_watch_progress(items) -> list[WatchProgressRecord]`, `get_settings() -> dict`, `update_settings(patch) -> dict`, `list_manifest(since: str | None)`

- [ ] **Step 1: Write failing tests in `main/hub/tests/test_ids_and_db.py`**

```python
def test_resolve_data_dir_linux_windows_and_override(tmp_path):
    assert resolve_data_dir({"VALO_UNIVR_DATA_DIR": str(tmp_path)}).root == tmp_path
    win = resolve_data_dir({"LOCALAPPDATA": r"C:\Users\user\AppData\Local"}, platform_name="win32")
    assert str(win.root).endswith("valo-univr")
    lin = resolve_data_dir({"XDG_DATA_HOME": "/tmp/xdg"}, platform_name="linux")
    assert lin.root == Path("/tmp/xdg/valo-univr")

def test_generate_video_id_format_and_collision_retry(tmp_path):
    fixed = datetime(2026, 12, 20, 19, 45, tzinfo=timezone.utc)
    vid = generate_video_id(now_utc=fixed, rng=lambda n: 42)
    assert vid == "261220190042" and is_valid_video_id(vid)
    # Review Focus #5: collision retry yields next unique 12-digit ID
    repo = HubRepository(tmp_path / "library.sqlite")
    repo.init_db()
    # Seed colliding ID 261220190042, pass deterministic rng yielding [42, 42, 99]
    # Assert allocate_unique_video_id returns "261220190099"

def test_soft_delete_tombstone_and_lww_progress_merge(tmp_path):
    # Create series + map + 10 player_stats -> soft_delete_map sets deleted_at and appears in list_manifest().deleted_ids
    # Merge watch_progress: newer updated_at wins; older client timestamp does not overwrite newer PC timestamp
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `main/hub/.venv/bin/pytest main/hub/tests/test_ids_and_db.py -v`
Expected: FAIL (`ModuleNotFoundError`).

- [ ] **Step 3: Implement `config.py`, `models/ids.py`, `models/schemas.py`, `db/schema.py`, and `db/repository.py`**

- `config.py`: Implement `DataPaths` dataclass and `resolve_data_dir()` supporting `VALO_UNIVR_DATA_DIR`, Windows `%LOCALAPPDATA%\valo-univr`, and Linux `$XDG_DATA_HOME/valo-univr` (`~/.local/share/valo-univr`), plus `ensure_dirs()`.
- `models/ids.py`: Implement `generate_video_id()` (`f"{ts:%y%m%d%H}{rng(10000):04d}"`) and `is_valid_video_id()` (`^\d{12}$`).
- `models/urls.py`: Implement `validate_youtube_url()` (strictly allows scheme `http`/`https`, hostname in `{"youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"}`, and extracts/validates 11-char video ID `^[A-Za-z0-9_-]{11}$`), `is_allowed_youtube_url()`, and `validate_vlr_url()` (strictly allows `vlr.gg` / `www.vlr.gg`).
- `db/schema.py`: Define exact tables from spec Section 6 (`series`, `map_videos`, `player_stats`, `watch_progress`, `app_settings`) with `PRAGMA foreign_keys = ON`, WAL mode, and initial default `app_settings` (32-char hex `pair_token`, 6-digit `pair_pin`, `mobile_quality="720p_mobile"`, `pc_max_height="1080"`, `spoiler_shield_default="true"`, `hide_duration_in_spoiler="true"`, `hub_port="8742"`).
- `db/repository.py`: Implement `HubRepository` with retry-up-to-20 collision check in `allocate_unique_video_id()`, full CRUD, soft-delete tombstones, and last-write-wins `merge_watch_progress()`.
- `models/schemas.py`: Define Pydantic v2 models matching the spec (`SeriesSummary`, `MapVideoSummary`, `PlayerStatItem`, `TeamComps`, `SeriesSlot`, `WatchProgressItem`, `SyncManifestResponse`, `ApkMeta`, `AppSettingsModel`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `main/hub/.venv/bin/pytest main/hub/tests/test_ids_and_db.py -v`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git -C main add hub/src/valo_hub/config.py hub/src/valo_hub/models/ hub/src/valo_hub/db/ hub/tests/test_ids_and_db.py
git -C main commit -m "feat(hub): add cross-platform config, 12-digit ID generator, and SQLite repository"
```

---

### Task 3: VLR.gg Scraper & Offline HTML Fixture Suite

**Files:**
- Create: `main/hub/src/valo_hub/scraper/__init__.py`, `main/hub/src/valo_hub/scraper/vlr.py`
- Create: `main/hub/tests/fixtures/vlr_search.html`, `main/hub/tests/fixtures/vlr_match_bo3.html`, `main/hub/tests/fixtures/vlr_match_incomplete.html`
- Test: `main/hub/tests/test_vlr_scraper.py`

**Interfaces:**
- Consumes: `httpx`, `selectolax`, `valo_hub.models.urls.is_allowed_youtube_url`, `valo_hub.models.urls.validate_vlr_url`
- Produces:
  - `VlrSearchCandidate`, `ScrapedPlayerStat`, `ScrapedMap`, `ScrapedSeries` dataclasses
  - `parse_search_html(html: str) -> list[VlrSearchCandidate]`
  - `parse_match_html(html: str, vlr_url: str) -> ScrapedSeries`
  - `async search_vlr(query: str, client: httpx.AsyncClient | None = None) -> list[VlrSearchCandidate]`
  - `async fetch_vlr_match(vlr_url: str, client: httpx.AsyncClient | None = None) -> ScrapedSeries`

- [ ] **Step 1: Create offline VLR.gg HTML fixtures and write failing tests in `main/hub/tests/test_vlr_scraper.py`**

Create realistic offline fixtures mirroring VLR.gg DOM structure (`vlr_search.html`, `vlr_match_bo3.html` with 2 played maps + 10 players per map + mixed YouTube & Twitch VOD links, and `vlr_match_incomplete.html` with `15-13` overtime, missing half splits, missing `rating`/`hs_pct`, and Twitch-only VOD links).

```python
def test_parse_search_html_extracts_matches():
    results = parse_search_html(FIXTURE_SEARCH.read_text())
    assert len(results) >= 2
    assert results[0].vlr_url.startswith("https://www.vlr.gg/")
    assert results[0].team_a_name and results[0].team_b_name

def test_parse_match_html_extracts_series_comps_stats_and_filters_youtube_vods():
    series = parse_match_html(FIXTURE_BO3.read_text(), "https://www.vlr.gg/12345/fnatic-vs-loud")
    assert series.format == "BO3" and len(series.maps) == 2
    assert len(series.maps[0].player_stats) == 10
    assert all("youtube.com" in u or "youtu.be" in u for u in series.maps[0].youtube_vod_urls)
    assert all("twitch.tv" not in u for u in series.maps[0].youtube_vod_urls)

def test_parse_match_html_handles_overtime_and_missing_optional_fields():
    # Review Focus #4: overtime 15-13, missing rating/hs_pct/half-splits, Twitch-only VOD links
    series = parse_match_html(FIXTURE_INCOMPLETE.read_text(), "https://www.vlr.gg/99999/test-match")
    assert series.maps[0].team_a_score == 15 and series.maps[0].team_b_score == 13
    assert series.maps[0].team_a_atk_score is None
    assert series.maps[0].youtube_vod_urls == []
    assert series.maps[0].player_stats[0].rating is None
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `main/hub/.venv/bin/pytest main/hub/tests/test_vlr_scraper.py -v`
Expected: FAIL (`ModuleNotFoundError`).

- [ ] **Step 3: Implement `main/hub/src/valo_hub/scraper/vlr.py`**

Implement `parse_search_html`, `parse_match_html`, `search_vlr`, and `fetch_vlr_match` using `selectolax.parser.HTMLParser`. Parse series header (tournament, stage, date, format `BO1`/`BO3`/`BO5`, teams, series score, veto), per-map blocks (map number, name, score, optional atk/def splits, 5v5 players + agent names extracted from agent img `title`/`alt`, optional numeric columns safely parsed to `None`), and keep ONLY YouTube VOD URLs from VOD links (discarding Twitch/other hosts). Enforce strict `vlr.gg` URL validation on `fetch_vlr_match`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `main/hub/.venv/bin/pytest main/hub/tests/test_vlr_scraper.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git -C main add hub/src/valo_hub/scraper/ hub/tests/fixtures/ hub/tests/test_vlr_scraper.py
git -C main commit -m "feat(hub): add VLR.gg search and match scraper with offline fixtures"
```

---

### Task 4: Strict YouTube-Only Validator, Candidate Ranker & `yt-dlp`/`ffmpeg` Worker

**Files:**
- Create: `main/hub/src/valo_hub/downloader/__init__.py`, `main/hub/src/valo_hub/downloader/youtube.py`, `main/hub/src/valo_hub/downloader/worker.py`
- Test: `main/hub/tests/test_downloader.py`

**Interfaces:**
- Consumes: `valo_hub.db.repository.HubRepository`, `valo_hub.config.DataPaths`, `valo_hub.models.urls.validate_youtube_url`, `yt-dlp`, `ffmpeg`, `ffprobe`
- Produces:
  - `YouTubeCandidate` dataclass (`video_id`, `url`, `title`, `channel`, `duration_sec`, `score`, `is_full_broadcast_warning`, `thumbnail_url`)
  - `rank_youtube_candidates(candidates: list[dict], *, team_a: str, team_b: str, map_name: str, map_number: int, tournament: str) -> list[YouTubeCandidate]`
  - `async search_youtube_candidates(query: str, *, limit: int = 8) -> list[dict]`
  - `DownloadWorker(repo: HubRepository, paths: DataPaths)` with `enqueue_map_download(map_id: str)`, `import_local_file(map_id: str, source_path: Path)`, `detect_tool_versions() -> tuple[str | None, str | None]`, `get_job_progress(series_id: str)`

- [ ] **Step 1: Write failing tests in `main/hub/tests/test_downloader.py`**

```python
@pytest.mark.parametrize("bad_url", [
    "https://www.twitch.tv/videos/123456789",
    "https://kick.com/video/abc",
    "https://youtube.com.attacker.example/watch?v=dQw4w9WgXcQ",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://www.youtube.com/@ValorantEsports",
])
def test_validate_youtube_url_rejects_non_youtube_and_spoofs(bad_url):
    # Review Focus #1
    with pytest.raises(ValueError):
        validate_youtube_url(bad_url)

def test_validate_youtube_url_accepts_canonical_and_short_forms():
    assert validate_youtube_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s") == "dQw4w9WgXcQ"
    assert validate_youtube_url("https://youtu.be/dQw4w9WgXcQ") == "dQw4w9WgXcQ"
    assert validate_youtube_url("https://m.youtube.com/watch?v=dQw4w9WgXcQ") == "dQw4w9WgXcQ"

def test_rank_youtube_candidates_prefers_official_single_map_and_flags_full_broadcast():
    ranked = rank_youtube_candidates(
        [
            {"id": "aaaaaaaaaaa", "title": "FNATIC vs LOUD Full Match", "channel": "VCT", "duration": 9600},
            {"id": "bbbbbbbbbbb", "title": "FNATIC vs LOUD - Map 1 Ascent | VCT Masters", "channel": "VALORANT Champions Tour", "duration": 3100},
        ],
        team_a="FNATIC", team_b="LOUD", map_name="Ascent", map_number=1, tournament="VCT Masters",
    )
    assert ranked[0].video_id == "bbbbbbbbbbb" and ranked[0].score >= 0.70 and not ranked[0].is_full_broadcast_warning
    assert ranked[1].is_full_broadcast_warning is True

def test_import_local_file_generates_sha256_thumbnail_and_720p_copy(tmp_path):
    # Generate tiny 1-second synthetic MP4 via ffmpeg lavfi, import via worker.import_local_file()
    # Assert status == "ready", pc_sha256 set, thumbnail exists, and mobile 720p copy exists when mobile_quality == "720p_mobile"
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `main/hub/.venv/bin/pytest main/hub/tests/test_downloader.py -v`
Expected: FAIL (`ModuleNotFoundError`).

- [ ] **Step 3: Implement `youtube.py` and `worker.py`**

- `youtube.py`: Re-export `validate_youtube_url` from `valo_hub.models.urls` and implement weighted `rank_youtube_candidates()` (team matches, map name/number, tournament words, official VCT channel boost, single-map duration `1200–7200s` boost vs `>7200s` `is_full_broadcast_warning=True`) plus `search_youtube_candidates()` via `yt-dlp --dump-json --flat-playlist ytsearchN:...`.
- `worker.py`: Implement `DownloadWorker` using `asyncio.Queue` + subprocess `yt-dlp` (with `--no-playlist`, `--format "bestvideo[vcodec^=avc1][height<=1080]+bestaudio[acodec^=mp4a]/best[height<=1080]/best"`, `--merge-output-format mp4`, optional `--download-sections "*start-end"`), `ffprobe` duration check, `ffmpeg` 1280×720 thumbnail frame extraction, optional `720p30` transcode (`libx264 -preset fast -crf 24 -vf scale=-2:720 -r 30 -c:a aac -b:a 128k -movflags +faststart`), streaming SHA-256 computation, and `import_local_file()`. Resolve `yt-dlp`/`ffmpeg` portably via `shutil.which` + venv `Scripts`/`bin` fallback for Windows & Linux.

- [ ] **Step 4: Run tests to verify they pass**

Run: `main/hub/.venv/bin/pytest main/hub/tests/test_downloader.py -v`
Expected: PASS (including real synthetic `ffmpeg` local import test).

- [ ] **Step 5: Commit**

```bash
git -C main add hub/src/valo_hub/downloader/ hub/tests/test_downloader.py
git -C main commit -m "feat(hub): add strict YouTube-only validator, candidate ranker, and yt-dlp/ffmpeg worker"
```

---

### Task 5: Catalog, Spoiler-Safe Feed/Series & Blind/Manual Ingest API Routes

**Files:**
- Create: `main/hub/src/valo_hub/api/__init__.py`, `main/hub/src/valo_hub/api/auth.py`, `main/hub/src/valo_hub/api/catalog.py`, `main/hub/src/valo_hub/api/ingest.py`, `main/hub/src/valo_hub/app.py`
- Test: `main/hub/tests/test_catalog_and_ingest_api.py`

**Interfaces:**
- Consumes: `HubRepository`, `valo_hub.scraper.vlr`, `valo_hub.downloader.youtube`, `DownloadWorker`
- Produces:
  - `create_app(data_paths: DataPaths | None = None, *, enable_mdns: bool = True) -> FastAPI`
  - Endpoints: `/api/health`, `/api/settings`, `/api/catalog/feed`, `/api/catalog/series`, `/api/catalog/series/{series_id}`, `/api/catalog/maps/{map_id}`, `PUT /api/catalog/maps/{map_id}/progress`, `DELETE /api/catalog/maps/{map_id}`, `/api/ingest/search`, `/api/ingest/vlr/preview`, `/api/ingest/vlr/blind-start`, `/api/ingest/vlr/commit`, `/api/ingest/local`, `/api/ingest/jobs`.

- [ ] **Step 1: Write failing API tests in `main/hub/tests/test_catalog_and_ingest_api.py`**

```python
def test_spoiler_shield_feed_and_series_never_leak_bo3_map_count_or_scores(client, seeded_bo3_2_0, seeded_bo3_2_1):
    # Review Focus #2:
    # GET /api/catalog/feed?spoiler_shield=true -> mode == "series", 1 card per series, scores None, map_count omitted
    # GET /api/catalog/series/{id}?spoiler_shield=true for BOTH 2-0 and 2-1 BO3 -> len(slots) == 3, slot 3 has spoiler_protected=True
    # GET /api/catalog/maps/{map1_id}?spoiler_shield=true -> team_comps populated (5+5), scores None, player_stats None, stats_masked=True
    # GET /api/catalog/maps/{map1_id}?spoiler_shield=true&revealed=true -> full scores + 10 player_stats returned
    # GET /api/catalog/feed?spoiler_shield=false -> mode == "maps", shows individual map cards with scores

def test_blind_auto_ingest_masks_preview_and_flags_low_confidence(client, monkeypatch):
    # POST /api/ingest/vlr/preview with spoiler_shield=true -> returns blind=True and NO maps/scores/yt_titles
    # POST /api/ingest/vlr/blind-start with low-confidence YT search -> returns status="needs_review" without leaking map count
    # GET /api/ingest/jobs?spoiler_shield=true -> aggregates by series with no map count

def test_manual_commit_rejects_twitch_url_with_400(client):
    # Review Focus #1: POST /api/ingest/vlr/commit with Twitch URL -> 400 Bad Request, zero DB rows created
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `main/hub/.venv/bin/pytest main/hub/tests/test_catalog_and_ingest_api.py -v`
Expected: FAIL (`ModuleNotFoundError`).

- [ ] **Step 3: Implement `api/auth.py`, `api/catalog.py`, `api/ingest.py`, and `app.py`**

- `api/auth.py`: Allow loopback (`127.0.0.1`, `::1`, `testclient`) locally; require matching `X-ValoUnivr-Token` for LAN clients (`401` otherwise).
- `api/catalog.py`: Implement series-grouped vs per-map feed filtering (Map, Agent, Team, Tournament, Format), `SeriesPage` archive grouped by Tournament/Date, fixed-slot `SeriesSlot` generation (`BO1`->1, `BO3`->3, `BO5`->5) masking decider slots when `spoiler_shield=true`, Map Detail with `team_comps` always populated and scores/stats gated by `spoiler_shield`/`revealed`, progress save, and soft delete.
- `api/ingest.py`: Implement VLR search (masking scores when `spoiler_shield=true`), blind vs full preview, `blind-start` (auto-matching YouTube candidates with confidence `>= 0.70` and single-map duration `20–120 min`, queuing ready ones and flagging `needs_review` if any map misses threshold — returning masked response), `commit` (strict `validate_youtube_url` gate), local file import, and spoiler-safe aggregated job status.
- `app.py`: Implement `create_app()`, `/api/health`, `/api/settings`, CORS for local Electron/Capacitor origins, and `cli()` launcher (`uvicorn`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `main/hub/.venv/bin/pytest main/hub/tests/test_catalog_and_ingest_api.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git -C main add hub/src/valo_hub/api/ hub/src/valo_hub/app.py hub/tests/test_catalog_and_ingest_api.py
git -C main commit -m "feat(hub): add spoiler-safe catalog, series switcher, and blind/manual ingest APIs"
```

---

### Task 6: LAN Discovery, Auth Pairing, HTTP Range Media Streaming, Sync & APK Update API

**Files:**
- Create: `main/hub/src/valo_hub/discovery/__init__.py`, `main/hub/src/valo_hub/discovery/lan.py`
- Create: `main/hub/src/valo_hub/api/sync.py`, `main/hub/src/valo_hub/api/media.py`, `main/hub/src/valo_hub/api/apk.py`
- Modify: `main/hub/src/valo_hub/app.py` (register sync/media/apk/pair routers & mDNS lifespan)
- Test: `main/hub/tests/test_sync_media_apk.py`

**Interfaces:**
- Consumes: `HubRepository`, `DataPaths`, `require_lan_or_local_auth`
- Produces:
  - `detect_lan_ip() -> str`, `MdnsBroadcaster(port: int, hub_name: str)` (`start()`, `stop()`), `build_pair_info(host, port, token, pin, hub_name) -> PairInfo`
  - Endpoints: `GET /api/pair/info` (loopback only), `POST /api/pair/pin` (rate-limited 5/min), `POST /api/sync/progress`, `GET /api/sync/manifest?since=`, `GET /api/media/{map_id}/thumbnail`, `GET /api/media/{map_id}/video?variant=mobile|original`, `GET /api/app/apk/latest`, `GET /api/app/apk/download`.

- [ ] **Step 1: Write failing tests in `main/hub/tests/test_sync_media_apk.py`**

```python
def test_lan_auth_blocks_unauthenticated_and_pin_pairing_rate_limits(client):
    # Request from non-loopback client without X-ValoUnivr-Token -> 401
    # 5 wrong PIN attempts -> 401; 6th attempt within 60s -> 429; valid PIN -> returns pair_token

def test_media_video_http_range_and_mobile_fallback(client, seeded_video_file):
    # Review Focus #3:
    # Range: bytes=0-9 -> 206 Partial Content, Content-Range: bytes 0-9/<size>, len(body) == 10
    # Range: bytes=10- -> 206 Partial Content, remaining bytes
    # Range: bytes=99999999- -> 416 Range Not Satisfiable
    # ?variant=mobile when mobile_file_name is None -> falls back cleanly to pc_file_name

def test_media_and_apk_reject_path_traversal(client, tmp_path):
    # Review Focus #5: GET /api/media/..%2F..%2Fetc/video and bad apk latest.json file_name="../evil.apk" -> 400/404

def test_sync_manifest_progress_merge_and_apk_download(client, seeded_apk_release):
    # POST /api/sync/progress merges LWW; GET /api/sync/manifest returns series, map_videos, player_stats, deleted_ids, latest_apk
    # GET /api/app/apk/latest & /download serve exact SHA-256 verified bytes with Range support
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `main/hub/.venv/bin/pytest main/hub/tests/test_sync_media_apk.py -v`
Expected: FAIL (`404` / `ModuleNotFoundError`).

- [ ] **Step 3: Implement `discovery/lan.py`, `api/sync.py`, `api/media.py`, `api/apk.py`, and wire into `app.py`**

- `discovery/lan.py`: UDP-socket LAN IP detection (fallback `127.0.0.1`), `zeroconf` `_valounivr._tcp.local.` service registration with graceful shutdown, QR SVG/data payload builder, in-memory sliding-window PIN rate limiter (5 attempts per 60s per IP).
- `api/media.py`: Validate `is_valid_video_id(map_id)` and ensure resolved file path is strictly inside `paths.videos_dir` / `paths.thumbnails_dir` (`Path.resolve().is_relative_to(...)`). Implement reusable RFC 7233 `stream_file_with_range(path, range_header, media_type)` helper returning `200`, `206`, or `416` using 64 KB async chunks. Fallback to `pc_file_name` when `variant=mobile` and `mobile_file_name` is `None`.
- `api/apk.py`: Read `paths.apk_dir / "latest.json"`, validate `file_name` has no path separators and resolves strictly inside `paths.apk_dir`, stream with `stream_file_with_range()`.
- `api/sync.py`: Implement `POST /api/sync/progress` and `GET /api/sync/manifest`.

- [ ] **Step 4: Run full hub test suite to verify all tasks pass together**

Run: `main/hub/.venv/bin/pytest main/hub/tests -v`
Expected: PASS (100% of hub unit & API tests pass).

- [ ] **Step 5: Commit**

```bash
git -C main add hub/src/valo_hub/discovery/ hub/src/valo_hub/api/sync.py hub/src/valo_hub/api/media.py hub/src/valo_hub/api/apk.py hub/src/valo_hub/app.py hub/tests/test_sync_media_apk.py
git -C main commit -m "feat(hub): add LAN discovery, pairing, HTTP Range streaming, sync manifest, and Wi-Fi APK endpoints"
```
