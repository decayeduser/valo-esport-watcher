# Valo Univr — Plan 2: Shared React UI & Electron Desktop App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the shared obsidian-and-orange sharp-cornered React/TypeScript/Tailwind UI (`main/ui/`) covering Feed, Series Archive, Watch Page (player + BO3/BO5 switcher + Team Comps + 10-player Scoreboard + Spoiler Shield), PC Ingest Studio, and Wi-Fi Settings, then wrap it into a cross-platform Linux & Windows Electron desktop app (`main/desktop/`).

**Architecture:** `main/ui/` consumes all data through a single `PlatformAdapter` interface (`PcHttpAdapter` for Electron/dev talking to Plan 1's FastAPI Hub; `AndroidBridgeAdapter` wired in Plan 3). `main/desktop/` spawns the local Python hub process, polls `/api/health`, hosts the built `ui/dist`, and shuts down the hub cleanly on Linux and Windows.

**Tech Stack:** React 19, TypeScript, Vite, Tailwind CSS, shadcn/ui (`--radius: 0rem`), Lucide React, Zustand, Vitest, Testing Library, Electron, electron-builder, PyInstaller.

**Spec:** [2026-12-20-valo-univr-design.md](../specs/2026-12-20-valo-univr-design.md)
**Depends On:** Plan 1 (`main/hub/` REST API contract).

## Global Constraints

- **Obsidian Dark Palette (`applying-brand-identity`):** Canvas `#000000`, charcoal surfaces `#1F1F1F` (hover `#2A2A2A`, active `#333333`), borders `#2B2B2B`, white primary `#FFFFFF`, muted `#8C8C8C`, orange primary `#FF9B22` (black foreground `#000000`), alert red `#D9383A`.
- **Zero green anywhere:** Forbidden Tailwind utilities (`green-*`, `lime-*`, `emerald-*`, `teal-*`) and green hex codes anywhere in JSX/CSS. Represent positive/win/synced states with `#FFFFFF` or `#FF9B22` + icons + explicit labels (`Synced`, `Win`, `Ready`).
- **Sharp 90-degree corners everywhere:** `0px` radius (`rounded-none`, `--radius: 0rem`). Forbidden classes: `rounded`, `rounded-sm`, `rounded-md`, `rounded-lg`, `rounded-xl`, `rounded-2xl`, `rounded-3xl`, `rounded-full`.
- **Typography & Copy:** Bold uppercase condensed headings (`Barlow Condensed` / `Oswald` / `Inter`), `Inter` body, `tabular-nums` on all scores, 12-digit IDs, K/D/A, ACS, timestamps, and percentages. No exclamation marks in standard UI copy.
- **Spoiler Shield default ON:** Feed shows 1 card per series when ON (1 card per map when OFF); Watch keeps Team Comps visible while masking scores/stats/decider maps; PC Ingest defaults to Blind Auto-Ingest.
- **Cross-platform Electron:** Must launch and cleanly terminate the Python hub on both Linux (`SIGTERM`) and Windows (`taskkill` / child process cleanup).

## Review Focus

1. **Brand invariant regressions** (shadcn defaults re-introducing `rounded-md` or Tailwind `green-*`/`emerald-*` classes) -> pinned by automated static source scan test in `main/ui/src/__tests__/brand-invariants.test.ts` (Task 1).
2. **Clicking an unplayed decider slot (Map 3 in a 2-0 BO3) while Spoiler Shield is ON** -> must show clean `Series concluded` notice without crashing the player or revealing Map 1/2 scores (pinned in Task 3).
3. **Toggling Spoiler Shield OFF -> ON mid-session** -> must immediately reset per-map `revealed` state and switch Feed back to series-grouped cards without showing cached per-map cards (pinned in Tasks 2 & 3).
4. **Narrow mobile viewport (`360px`) & long player names in 10-player Scoreboard** -> defaults to compact columns (`Player`, `Agent`, `ACS`, `K/D/A`) with `EXPAND FULL STATS` toggle and no horizontal overflow outside card bounds (pinned in Task 3).
5. **Electron startup when configured port is busy or hub crashes on launch** -> shows actionable recovery UI instead of white screen and guarantees zero orphaned Python hub processes on app exit (pinned in Task 5).

---

## File Structure

- `main/ui/package.json`, `vite.config.ts`, `tsconfig.json`, `tailwind.config.ts`, `src/index.css` — Vite/React/TS/Tailwind obsidian token config (`--radius: 0rem`).
- `main/ui/src/types/models.ts` — Shared TypeScript interfaces mirroring Plan 1's Pydantic API schemas.
- `main/ui/src/api/adapter.ts`, `main/ui/src/api/pcAdapter.ts` — `PlatformAdapter` contract & PC HTTP client.
- `main/ui/src/data/valorant.ts` — Bundled offline Valorant Agents (role, short code, accent marker) and Maps list.
- `main/ui/src/store/useAppStore.ts` — Zustand store (`spoilerShield`, `revealedMapIds`, active filters, `platform`).
- `main/ui/src/components/AppShell.tsx` — Top bar (Search, Spoiler Shield toggle, PC/Android quick action) + `56px` desktop rail / mobile bottom nav.
- `main/ui/src/components/FilterBar.tsx` — Map, Agent multi-select, Team, Tournament, Format, and Android `Downloaded Only` filters.
- `main/ui/src/components/FeedCard.tsx` — Sharp `#1F1F1F` series card (Shield ON) and map card (Shield OFF) with `#FF9B22` progress bar.
- `main/ui/src/components/VideoPlayer.tsx` — Custom sharp controls (`±10s`, speed `0.5x–2x`, fullscreen, 5s debounced resume save).
- `main/ui/src/components/SeriesQueue.tsx` — BO1/BO3/BO5 map switcher with `SPOILER PROTECTED` decider masking and `Series concluded` handler.
- `main/ui/src/components/MatchDetails.tsx` — Copyable 12-digit ID, 5v5 Team Comps, Spoiler-guarded Match Score & 10-player Scoreboard (`tabular-nums`, compact mobile toggle).
- `main/ui/src/pages/FeedPage.tsx`, `SeriesPage.tsx`, `WatchPage.tsx`, `IngestPage.tsx`, `SettingsPage.tsx` — Top-level views.
- `main/desktop/package.json`, `tsconfig.json`, `src/hubManager.ts`, `src/main.ts`, `src/preload.ts`, `electron-builder.yml` — Electron wrapper & Linux/Windows packaging.
- `main/scripts/build_hub_binary.py` — Cross-platform PyInstaller script bundling `valo-hub` for Electron.

---

### Task 1: Shared UI Scaffold, Strict Brand Tokens & `PlatformAdapter`

**Files:**
- Create: `main/ui/package.json`, `main/ui/vite.config.ts`, `main/ui/tsconfig.json`, `main/ui/src/index.css`, `main/ui/src/types/models.ts`, `main/ui/src/api/adapter.ts`, `main/ui/src/api/pcAdapter.ts`, `main/ui/src/data/valorant.ts`, `main/ui/src/store/useAppStore.ts`
- Test: `main/ui/src/__tests__/brand-invariants.test.ts`, `main/ui/src/__tests__/pcAdapter.test.ts`

**Interfaces:**
- Consumes: Plan 1 REST endpoints (`/api/catalog/*`, `/api/ingest/*`, `/api/settings`, `/api/pair/info`, `/api/health`)
- Produces:
  - `PlatformAdapter` interface (`runtime: "pc" | "android"`, `getFeed(params)`, `getSeriesArchive(params)`, `getSeriesDetail(id, spoilerShield)`, `getMapDetail(id, spoilerShield, revealed)`, `saveProgress(mapId, pos, completed)`, `deleteMap(mapId)`, `getVideoUrl(mapId): Promise<string>`, `getThumbnailUrl(mapId): Promise<string>`, `searchVlr(...)`, `previewVlr(...)`, `startBlindIngest(...)`, `commitManualIngest(...)`, `importLocalVideo(...)`, `getIngestJobs(...)`, `getSettings()`, `updateSettings(...)`, `getPairInfo()`, `getHealth()`)
  - `useAppStore` (`spoilerShield`, `setSpoilerShield`, `revealedMapIds`, `revealMap`, `filters`, `setFilters`)

- [ ] **Step 1: Initialize `main/ui/` with Vite React-TS, Tailwind, shadcn/ui primitives, Lucide, Zustand, and Vitest**

Configure `src/index.css` with exact CSS custom properties from `applying-brand-identity/resources/design-tokens.json` (`--background: #000000`, `--card: #1F1F1F`, `--primary: #FF9B22`, `--destructive: #D9383A`, `--radius: 0rem`, condensed headings + `tabular-nums` utilities).

- [ ] **Step 2: Write failing tests in `brand-invariants.test.ts` and `pcAdapter.test.ts`**

```ts
// brand-invariants.test.ts — Review Focus #1
it("forbids green Tailwind utilities, green hex literals, and non-zero rounded classes", () => {
  // Scan all files under src/**/*.{ts,tsx,css} (excluding __tests__)
  // Assert zero matches for /\b(green|lime|emerald|teal)-\d{2,3}\b/
  // Assert zero matches for /\brounded(?:-(?:sm|md|lg|xl|2xl|3xl|full))?\b(?!-none)/
  // Assert zero matches for /#(B8FC64|B7DA97|10B981|22C55E|16A34A)/i
});

// pcAdapter.test.ts
it("passes spoiler_shield flag and formats video/thumbnail URLs cleanly", async () => {
  // Mock global fetch; verify getFeed({ spoilerShield: true }) hits /api/catalog/feed?spoiler_shield=true
  // Verify await adapter.getVideoUrl("261220194821") returns "<base>/api/media/261220194821/video"
});
```

- [ ] **Step 3: Run tests to verify `pcAdapter.test.ts` fails before implementation**

Run: `npm --prefix main/ui test -- --run`
Expected: FAIL (`pcAdapter` not implemented).

- [ ] **Step 4: Implement `types/models.ts`, `api/adapter.ts`, `api/pcAdapter.ts`, `data/valorant.ts`, and `store/useAppStore.ts`**

Ensure `useAppStore.setSpoilerShield(true)` always clears `revealedMapIds` immediately (Review Focus #3).

- [ ] **Step 5: Run tests and TypeScript check**

Run: `npm --prefix main/ui test -- --run && npm --prefix main/ui exec tsc -- --noEmit`
Expected: PASS (0 TS errors, brand guard + adapter tests green).

- [ ] **Step 6: Commit**

```bash
git -C main add ui/
git -C main commit -m "feat(ui): scaffold obsidian-orange 0px UI foundation, brand guard, and PlatformAdapter"
```

---

### Task 2: App Shell, Pro Filters, `FeedPage` & `SeriesPage`

**Files:**
- Create: `main/ui/src/components/AppShell.tsx`, `main/ui/src/components/FilterBar.tsx`, `main/ui/src/components/FeedCard.tsx`, `main/ui/src/pages/FeedPage.tsx`, `main/ui/src/pages/SeriesPage.tsx`
- Modify: `main/ui/src/App.tsx`
- Test: `main/ui/src/__tests__/feed-and-series.test.tsx`

**Interfaces:**
- Consumes: `PlatformAdapter`, `useAppStore`, `VALORANT_AGENTS`, `VALORANT_MAPS`
- Produces: `AppShell`, `FeedPage`, `SeriesPage` routed cleanly via hash/memory router (compatible with Electron `file://` and Capacitor).

- [ ] **Step 1: Write failing tests in `feed-and-series.test.tsx`**

```tsx
it("renders series-grouped cards when Spoiler Shield is ON and switches to per-map cards when OFF", async () => {
  // Review Focus #3:
  // Render FeedPage with mock adapter -> initially Spoiler Shield ON -> displays series card with "SCORE HIDDEN", no individual map count
  // Toggle Spoiler Shield OFF -> re-fetches with spoiler_shield=false -> displays per-map cards with 12-digit ID & map scores
  // Toggle Spoiler Shield back ON -> immediately clears map cards and restores series-grouped cards
});

it("filters by Map, Agent, Team, Tournament, and Format and renders SeriesPage grouped by Tournament", async () => {
  // Verify selecting Agent="Jett" and Map="Ascent" passes agent=Jett&map_name=Ascent to adapter.getFeed
  // Render SeriesPage -> verifies Tournament grouping and Shield ON vs OFF click behavior
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix main/ui test -- --run src/__tests__/feed-and-series.test.tsx`
Expected: FAIL (`Module not found`).

- [ ] **Step 3: Implement `AppShell.tsx`, `FilterBar.tsx`, `FeedCard.tsx`, `FeedPage.tsx`, `SeriesPage.tsx`, and `App.tsx`**

Apply `rounded-none`, `#000000` canvas, `#1F1F1F` cards, `#FF9B22` progress bars & active filter chips, `tabular-nums`, and zero exclamation marks in copy. Show `Ingest` nav tab on `runtime === "pc"` and `Sync` nav tab on `runtime === "android"`.

- [ ] **Step 4: Run tests (including brand guard)**

Run: `npm --prefix main/ui test -- --run`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git -C main add ui/src/
git -C main commit -m "feat(ui): add AppShell, Pro Filters, spoiler-safe FeedPage, and SeriesPage"
```

---

### Task 3: `WatchPage` — Video Player, BO3/BO5 Series Switcher, Team Comps & 10-Player Scoreboard

**Files:**
- Create: `main/ui/src/components/VideoPlayer.tsx`, `main/ui/src/components/SeriesQueue.tsx`, `main/ui/src/components/MatchDetails.tsx`, `main/ui/src/pages/WatchPage.tsx`
- Modify: `main/ui/src/App.tsx` (wire `/watch/:mapId` and `/series/:seriesId` routes)
- Test: `main/ui/src/__tests__/watch-page.test.tsx`

**Interfaces:**
- Consumes: `PlatformAdapter.getMapDetail`, `PlatformAdapter.saveProgress`, `PlatformAdapter.getVideoUrl`, `useAppStore`
- Produces: `WatchPage`, `VideoPlayer`, `SeriesQueue`, `MatchDetails`

- [ ] **Step 1: Write failing tests in `watch-page.test.tsx`**

```tsx
it("keeps Team Comps visible while masking scores/stats under Spoiler Shield until REVEAL MATCH STATS is clicked", async () => {
  // Render WatchPage with Spoiler Shield ON -> asserts 5+5 Agent names visible, "REVEAL MATCH STATS" button shown, scores hidden
  // Click "REVEAL MATCH STATS" -> calls adapter.getMapDetail(id, true, true) -> renders map score, half splits, and 10 player rows
  // Toggle global Spoiler Shield back ON -> resets revealed state and re-hides stats (Review Focus #3)
});

it("handles clicking an unplayed Map 3 slot in a 2-0 BO3 under Spoiler Shield cleanly", async () => {
  // Review Focus #2:
  // SeriesQueue shows MAP 1, MAP 2, MAP 3 (SPOILER PROTECTED)
  // Clicking unplayed MAP 3 slot renders "Series concluded" panel without calling getVideoUrl on null or revealing Map 1/2 scores
});

it("defaults Scoreboard to compact columns with EXPAND FULL STATS toggle and saves progress", async () => {
  // Review Focus #4: asserts compact columns (Player, Agent, ACS, K/D/A) rendered by default and ADR/KAST/HS%/FK/FD appear after clicking "EXPAND FULL STATS"
  // Asserts VideoPlayer ±10s skip, speed selector, and debounced saveProgress call
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix main/ui test -- --run src/__tests__/watch-page.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `VideoPlayer.tsx`, `SeriesQueue.tsx`, `MatchDetails.tsx`, and `WatchPage.tsx`**

- `VideoPlayer`: `<video>` element + custom sharp `#1F1F1F` control bar (`Play/Pause`, `-10s`, `+10s`, speed selector `0.5x/0.75x/1x/1.25x/1.5x/2x`, seek bar with `#FF9B22` fill, fullscreen button calling optional Android orientation lock hook, auto-resume to `progress.position_sec`, debounced save every 5s and on pause/unmount).
- `SeriesQueue`: Displays BO1/BO3/BO5 slots; switches map cleanly when played; shows `Series concluded` notice when clicking an unplayed spoiler-protected decider slot.
- `MatchDetails`: Displays copyable 12-digit ID (`tabular-nums`), Tournament/Stage/Date, 5v5 Team Comps (always visible), masked vs revealed Map/Series Score + Half Splits, and Team A / Team B scoreboards (`tabular-nums`, compact mobile default + `EXPAND FULL STATS` toggle, horizontal overflow contained cleanly inside `overflow-x-auto`).

- [ ] **Step 4: Run tests (including brand guard)**

Run: `npm --prefix main/ui test -- --run`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git -C main add ui/src/
git -C main commit -m "feat(ui): add WatchPage with custom video player, BO3/BO5 switcher, comps, and scoreboard"
```

---

### Task 4: PC Ingest Studio (`IngestPage`) & Settings / Wi-Fi Pairing (`SettingsPage`)

**Files:**
- Create: `main/ui/src/pages/IngestPage.tsx`, `main/ui/src/pages/SettingsPage.tsx`, `main/ui/src/components/QrPairingCard.tsx`
- Modify: `main/ui/src/App.tsx` (wire `/ingest` and `/settings`)
- Test: `main/ui/src/__tests__/ingest-and-settings.test.tsx`

**Interfaces:**
- Consumes: `PlatformAdapter` ingest, settings, health, and pairing methods
- Produces: `IngestPage` (Blind Auto-Ingest + Full Curator Preview + Local Import), `SettingsPage` (preferences, binary health, Wi-Fi QR Pairing card)

- [ ] **Step 1: Write failing tests in `ingest-and-settings.test.tsx`**

```tsx
it("uses Blind Auto-Ingest when Spoiler Shield is ON and reveals Reveal & Edit escape hatch on needs_review", async () => {
  // Search VLR -> select series -> shows "BLIND AUTO-INGEST" button, ZERO map scores/counts/YT titles rendered
  // Click Blind Auto-Ingest -> mock returns status="needs_review" -> renders "Needs Review" status and "REVEAL & EDIT MATCH" button
  // Click "REVEAL & EDIT MATCH" -> loads full editable preview with YT candidate selector and clip range input
});

it("supports full curator preview when Spoiler Shield is OFF and local MP4 import tab", async () => {
  // Spoiler Shield OFF -> selecting search result renders editable player_stats + YouTube URL + clip range -> submit calls commitManualIngest
  // Switch to "LOCAL IMPORT" tab -> submit calls importLocalVideo
});

it("displays PC Wi-Fi QR pairing card, 6-digit PIN, and yt-dlp/ffmpeg health on SettingsPage", async () => {
  // Render SettingsPage -> asserts QR SVG, LAN URL, 6-digit PIN, mobile_quality toggle, and tool versions visible
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix main/ui test -- --run src/__tests__/ingest-and-settings.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `IngestPage.tsx`, `SettingsPage.tsx`, and `QrPairingCard.tsx`**

Use `qrcode.react` (or lightweight SVG QR renderer with `#FFFFFF` modules on `#000000` background, sharp corners) for `QrPairingCard`.

- [ ] **Step 4: Run full UI test suite and production Vite build**

Run: `npm --prefix main/ui test -- --run && npm --prefix main/ui run build`
Expected: PASS (all tests including `brand-invariants.test.ts` pass; `main/ui/dist/` builds cleanly).

- [ ] **Step 5: Commit**

```bash
git -C main add ui/
git -C main commit -m "feat(ui): add spoiler-aware IngestPage, Local Import, and SettingsPage with Wi-Fi QR pairing"
```

---

### Task 5: Electron Desktop Wrapper for Linux & Windows (`main/desktop/`)

**Files:**
- Create: `main/desktop/package.json`, `main/desktop/tsconfig.json`, `main/desktop/src/hubManager.ts`, `main/desktop/src/main.ts`, `main/desktop/src/preload.ts`, `main/desktop/electron-builder.yml`, `main/desktop/tests/hubManager.test.ts`
- Create: `main/scripts/build_hub_binary.py`

**Interfaces:**
- Consumes: `main/ui/dist/`, `main/hub/` (`uvicorn` in dev; `valo-hub` PyInstaller binary in prod)
- Produces:
  - `HubManager` class (`start() -> Promise<{ port: number; baseUrl: string }>`, `stop() -> Promise<void>`)
  - Preload bridge `window.valoDesktop = { getHubBaseUrl(), pickLocalVideoFile(), openDataFolder() }`
  - `electron-builder.yml` targets: Linux `AppImage` + Windows `nsis` & `portable`.

- [ ] **Step 1: Write failing tests in `main/desktop/tests/hubManager.test.ts`**

```ts
it("selects fallback port when default port 8742 is occupied and cleans up child process on stop", async () => {
  // Review Focus #5:
  // Bind a mock TCP server on port P, start HubManager preferring P -> verifies it picks free port, polls /api/health, and terminates spawned process on stop()
});

it("surfaces actionable startup error when hub process exits early", async () => {
  // Spawn failing command -> HubManager.start() rejects with clear HubStartupError containing stderr tail
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix main/desktop test -- --run`
Expected: FAIL (`HubManager` not implemented).

- [ ] **Step 3: Implement `hubManager.ts`, `main.ts`, `preload.ts`, `electron-builder.yml`, and `scripts/build_hub_binary.py`**

- `hubManager.ts`: Check configured port availability (falling back to ephemeral port if busy); spawn Python hub (`valo-hub` binary when packaged, `hub/.venv/bin/python` or `hub/.venv/Scripts/python.exe` `-m uvicorn valo_hub.app:app` in dev); poll `GET /api/health` with 15s timeout; cleanly kill process tree on `stop()` (`SIGTERM` + fallback `SIGKILL` on POSIX; `taskkill /PID <pid> /T /F` on `win32`).
- `main.ts`: Create dark `#000000` `BrowserWindow` (`backgroundColor: "#000000"`), expose `preload.ts` IPC (`pickLocalVideoFile` via `dialog.showOpenDialog`, `getHubBaseUrl`), show an obsidian-styled error page with `Retry` / `View Logs` if `HubManager.start()` fails (never a blank white screen), and ensure `before-quit` awaits `hubManager.stop()`.
- `electron-builder.yml`: Configure `appId: "com.valounivr.desktop"`, `extraResources` copying PyInstaller `valo-hub` binary, Linux `AppImage`, Windows `nsis` + `portable`.
- `scripts/build_hub_binary.py`: Cross-platform Python script invoking PyInstaller (`--onedir --name valo-hub`) into `desktop/resources/hub/`.

- [ ] **Step 4: Run tests and verify Electron build + local Linux smoke check**

Run: `npm --prefix main/desktop test -- --run && npm --prefix main/desktop run build`
Expected: PASS (Vitest passes, TypeScript compiles cleanly, `dist/` built).

- [ ] **Step 5: Commit**

```bash
git -C main add desktop/ scripts/build_hub_binary.py
git -C main commit -m "feat(desktop): add cross-platform Electron shell, HubManager lifecycle, and Linux/Windows builder config"
```
