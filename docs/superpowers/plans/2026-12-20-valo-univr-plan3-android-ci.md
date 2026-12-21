# Valo Univr — Plan 3: Android APK, Wi-Fi Sync & Self-Update, CI & `presenter` Release Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wrap the shared React UI in Capacitor for Android (`main/mobile/`), implement native Kotlin resumable multi-GB Wi-Fi downloads, Foreground Service sync, localhost HTTP Range offline playback, mDNS/QR pairing, and Wi-Fi APK self-updating (`ValoSyncPlugin.kt`), then add cross-platform GitHub Actions CI (Linux, Windows, Android) and verify `presenter` sync + security scan.

**Architecture:** Capacitor hosts `main/ui/dist/` inside Android WebView while delegating all heavy I/O and OS integration to `ValoSyncPlugin.kt` (OkHttp streaming downloads to `externalFilesDir`, SHA-256 verification, Foreground Service notification, localhost-only `127.0.0.1` HTTP `206` playback server, NsdManager mDNS discovery, and `FileProvider` APK installer). Offline catalog state lives in atomic `catalog.json` inside app-scoped external storage.

**Tech Stack:** Capacitor 6+, Kotlin, Android Gradle Plugin, OkHttp, Android Foreground Service, NsdManager, FileProvider, JUnit 5/4, GitHub Actions, presenter CLI.

**Spec:** [2026-12-20-valo-univr-design.md](../specs/2026-12-20-valo-univr-design.md)
**Depends On:** Plan 1 (`main/hub/` Wi-Fi Sync/Range/APK APIs) and Plan 2 (`main/ui/dist/` + `PlatformAdapter`).

## Global Constraints

- **Zero OOM on Android:** Multi-GB MP4 downloads must stream natively via `OkHttp` in 64 KB chunks to `videos/<id>.mp4.part` and NEVER pass through WebView/JS memory.
- **Resumable & verified:** Every download sends `Range: bytes=<part_size>-`, verifies SHA-256 against the PC Hub manifest before atomic rename, and deletes corrupt `.part` files on mismatch.
- **Spoiler-safe selective sync:** When Spoiler Shield is ON, Android selective sync operates strictly at Series level (`Pick Series`) without displaying map count; when OFF, allows `Pick Series` or `Pick Maps`.
- **Offloaded video tracking:** Deleting a local video on phone frees space without deleting it from PC and marks it `synced_offloaded` locally so `Sync All New` does not immediately re-download it.
- **Wi-Fi APK self-update security:** Verify downloaded `.apk` SHA-256 against `latest.json` before invoking Android's `FileProvider` package installer intent; never commit keystores (`.jks`, `.keystore`) to git.
- **`presenter` pre-push gate:** `presenter.py status` must confirm `raw/` SHA-256 intact and `presenter.py scan --check-git-history` must exit `0` before pushing `github/`.

## Review Focus

1. **Interrupted multi-GB Wi-Fi download & SHA-256 mismatch** (connection drop mid-transfer, resume from exact `.part` byte offset, corrupt checksum) -> resumes cleanly via `Range`, verifies SHA-256, and deletes corrupt `.part` instead of renaming (pinned in Task 2).
2. **Localhost Range playback server security & seeking** (wrong/missing session token, `Range: bytes=0-1023`, mid-file seek, out-of-bounds `416`) -> bound strictly to `127.0.0.1`, rejects bad tokens with `403`, serves exact `206` slices (pinned in Task 2).
3. **Tampered or truncated APK update download** (SHA-256 mismatch vs `latest.json`) -> aborts, deletes `.apk`, and never fires the Android install intent (pinned in Task 3).
4. **Offloaded video behavior on next `Sync All New`** -> offloaded map stays offloaded until user explicitly re-downloads it (pinned in Task 1).
5. **`presenter` leak prevention & Windows portability** (no keystores, personal paths, LAN IPs, or personal git emails in `github/`, and all `hub` tests pass on `windows-latest`) -> pinned by `presenter.py scan --check-git-history` and GitHub Actions CI matrix (Task 4).

---

## File Structure

- `main/ui/src/api/androidAdapter.ts` — Offline-first `PlatformAdapter` backed by `catalog.json` + `ValoSyncPlugin` bridge.
- `main/ui/src/pages/SyncPage.tsx` — Android Wi-Fi Pairing (QR/mDNS/PIN), Sync queue (`Sync All New` vs `Pick Series`/`Pick Maps`), storage breakdown + offload controls, and Wi-Fi APK Update card.
- `main/mobile/package.json`, `capacitor.config.ts` — Capacitor configuration targeting `../ui/dist`.
- `main/mobile/android/app/src/main/res/xml/network_security_config.xml` — Allows cleartext HTTP strictly for private RFC1918 LAN sync + `127.0.0.1` loopback playback.
- `main/mobile/android/app/src/main/res/xml/file_paths.xml` — `FileProvider` paths for `updates/` APK installs.
- `main/mobile/android/app/src/main/java/com/valounivr/app/sync/ResumableDownloader.kt` — Pure Kotlin OkHttp resumable downloader + streaming SHA-256 verifier (JVM unit-testable).
- `main/mobile/android/app/src/main/java/com/valounivr/app/sync/LocalRangeServer.kt` — Pure Kotlin `127.0.0.1` HTTP `206` Range file server with per-session random path token (JVM unit-testable).
- `main/mobile/android/app/src/main/java/com/valounivr/app/sync/ApkUpdateVerifier.kt` — Pure Kotlin APK download + SHA-256 verifier gating install intent (JVM unit-testable).
- `main/mobile/android/app/src/main/java/com/valounivr/app/sync/SyncForegroundService.kt` — Android Foreground Service keeping multi-GB transfers alive with live notification.
- `main/mobile/android/app/src/main/java/com/valounivr/app/ValoSyncPlugin.kt` — Capacitor plugin wiring JS calls (`readCatalog`, `writeCatalog`, `startSyncDownloads`, `cancelSync`, `deleteLocalVideo`, `getPlaybackUrl`, `discoverHubs`, `scanQr`, `downloadAndInstallApk`, `setLandscapeLock`, `getAppVersion`).
- `main/mobile/android/app/src/test/java/com/valounivr/app/sync/` — JUnit tests for `ResumableDownloader`, `LocalRangeServer`, and `ApkUpdateVerifier`.
- `main/scripts/publish_apk.py` — Copies built `.apk` into `<data_dir>/apk-releases/` and writes `latest.json` with SHA-256.
- `main/.github/workflows/build.yml` — Matrix CI: `hub` pytest (Ubuntu + Windows), `ui` tests + build, Electron Linux `.AppImage` + Windows `.exe`, Kotlin JUnit + Android `.apk`.
- `main/README.md` — Clean cross-platform setup & usage docs for Linux, Windows, and Android.

---

### Task 1: Capacitor Setup, Offline `AndroidBridgeAdapter` & `SyncPage`

**Files:**
- Create: `main/ui/src/api/androidAdapter.ts`, `main/ui/src/pages/SyncPage.tsx`, `main/ui/src/__tests__/android-sync.test.tsx`
- Modify: `main/ui/src/App.tsx` (wire `/sync` tab when `runtime === "android"`)
- Create: `main/mobile/package.json`, `main/mobile/capacitor.config.ts`

**Interfaces:**
- Consumes: `PlatformAdapter` (Plan 2), Capacitor plugin `ValoSync` JS interface
- Produces:
  - `AndroidBridgeAdapter` implementing `PlatformAdapter` + `syncNow(options)`, `offloadLocalVideo(mapId)`, `pairWithQr(payload)`, `pairWithPin(host, port, pin)`, `checkApkUpdate()`, `installApkUpdate()`
  - `SyncPage` component honoring `Pick Series` (Spoiler Shield ON) vs `Pick Series`/`Pick Maps` (Shield OFF)

- [ ] **Step 1: Write failing tests in `main/ui/src/__tests__/android-sync.test.tsx`**

```tsx
it("keeps offloaded videos offloaded during subsequent Sync All New runs", async () => {
  // Review Focus #4:
  // Offload map "261220194821" -> local catalog marks synced_offloaded=true and deletes local file
  // Run syncNow({ mode: "all" }) with manifest still containing "261220194821" -> startSyncDownloads queue excludes "261220194821"
  // Explicit redownload(mapId) clears synced_offloaded and queues it again
});

it("limits selective sync UI to Pick Series without map counts when Spoiler Shield is ON", async () => {
  // Render SyncPage with Spoiler Shield ON -> selective mode shows series rows with zero map count text
  // Toggle Spoiler Shield OFF -> shows individual map checkboxes and file sizes
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix main/ui test -- --run src/__tests__/android-sync.test.tsx`
Expected: FAIL (`Module not found`).

- [ ] **Step 3: Implement `androidAdapter.ts`, `SyncPage.tsx`, and initialize `main/mobile/` Capacitor Android project**

- `androidAdapter.ts`: Store/read atomic `catalog.json` via `ValoSync.readCatalog()`/`writeCatalog()`, execute full 6-step sync protocol from spec Section 8 (health -> LWW progress merge -> manifest -> delete tombstones -> thumbnails -> native `ValoSync.startSyncDownloads`), preserve `synced_offloaded` set, and resolve offline playback URLs via `ValoSync.getPlaybackUrl(mapId)`.
- `SyncPage.tsx`: Obsidian/orange sharp UI (`rounded-none`, zero green) with Pairing section (Scan QR / Discovered PCs / Manual IP+PIN), Connection status (`Connected` / `Offline Mode`), `Sync All New` vs `Pick Series` (`Pick Maps` when Shield OFF), quality toggle (`720p Mobile` / `Original`), live download queue bars, storage breakdown + offload button, and APK Update card.
- `main/mobile/`: Configure Capacitor (`appId: "com.valounivr.app"`, `appName: "Valo Univr"`, `webDir: "../ui/dist"`), run `npx cap add android`, add `network_security_config.xml` and `file_paths.xml`, and declare required AndroidManifest permissions & `FileProvider`.

- [ ] **Step 4: Run UI tests (including brand guard) and build `ui/dist`**

Run: `npm --prefix main/ui test -- --run && npm --prefix main/ui run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git -C main add ui/ mobile/
git -C main commit -m "feat(mobile): add Capacitor Android shell, offline AndroidBridgeAdapter, and SyncPage"
```

---

### Task 2: Native Kotlin `ValoSyncPlugin.kt` — Resumable Downloader, Foreground Service & Localhost Range Server

**Files:**
- Create: `main/mobile/android/app/src/main/java/com/valounivr/app/sync/ResumableDownloader.kt`
- Create: `main/mobile/android/app/src/main/java/com/valounivr/app/sync/LocalRangeServer.kt`
- Create: `main/mobile/android/app/src/main/java/com/valounivr/app/sync/SyncForegroundService.kt`
- Create: `main/mobile/android/app/src/main/java/com/valounivr/app/ValoSyncPlugin.kt`
- Modify: `main/mobile/android/app/src/main/java/com/valounivr/app/MainActivity.java` (register `ValoSyncPlugin`)
- Test: `main/mobile/android/app/src/test/java/com/valounivr/app/sync/ResumableDownloaderTest.kt`, `main/mobile/android/app/src/test/java/com/valounivr/app/sync/LocalRangeServerTest.kt`

**Interfaces:**
- Consumes: Plan 1 `GET /api/media/{id}/video?variant=mobile|original` (HTTP `Range` + `X-ValoUnivr-Token`)
- Produces:
  - `ResumableDownloader.downloadWithResume(url, headers, destFile, expectedSha256, onProgress)`
  - `LocalRangeServer(videosDir: File)` (`start() -> Int`, `urlFor(videoId: String) -> String`, `stop()`)
  - `SyncForegroundService` + `ValoSyncPlugin` Capacitor methods (`readCatalog`, `writeCatalog`, `startSyncDownloads`, `cancelSync`, `deleteLocalVideo`, `getPlaybackUrl`, `setLandscapeLock`, `getStorageStats`)

- [ ] **Step 1: Write failing JUnit tests for `ResumableDownloader` and `LocalRangeServer`**

```kotlin
// ResumableDownloaderTest.kt — Review Focus #1
@Test fun resumesFromExistingPartFileAndVerifiesSha256() {
    // Serve a 256 KB payload via MockWebServer supporting Range; pre-write first 64 KB into video.mp4.part
    // Verify request includes "Range: bytes=65536-", final file exists atomically with exact bytes, .part deleted
}

@Test fun deletesCorruptPartFileOnSha256Mismatch() {
    // Provide wrong expectedSha256 -> throws ChecksumMismatchException, destFile does NOT exist, .part deleted
}

// LocalRangeServerTest.kt — Review Focus #2
@Test fun serves206RangeSlicesAndRejectsInvalidSessionTokenWith403() {
    // Start LocalRangeServer on 127.0.0.1:0 -> verify wrong token returns HTTP 403
    // Valid token + "Range: bytes=100-199" -> HTTP 206, Content-Range bytes 100-199/<len>, exact 100 bytes
    // Out-of-bounds Range -> HTTP 416
}
```

- [ ] **Step 2: Run Gradle unit tests to verify they fail**

Run: `main/mobile/android/gradlew -p main/mobile/android testDebugUnitTest`
Expected: FAIL (classes not defined).

- [ ] **Step 3: Implement `ResumableDownloader.kt`, `LocalRangeServer.kt`, `SyncForegroundService.kt`, and `ValoSyncPlugin.kt`**

- `ResumableDownloader`: Stream via `OkHttpClient` in 64 KB chunks appending to `<dest>.part` when `HTTP 206` is returned (or truncating if server returned `200`), compute streaming `MessageDigest("SHA-256")` over complete `.part`, verify against `expectedSha256`, delete `.part` on mismatch, atomically `renameTo` on match.
- `LocalRangeServer`: Bind `ServerSocket` strictly to `InetAddress.getByName("127.0.0.1")` port `0`, generate 32-char `SecureRandom` session token, validate `/<token>/<12-digit-id>.mp4` path strictly inside `videosDir`, serve `200`/`206`/`416` with `Accept-Ranges: bytes`.
- `SyncForegroundService`: Foreground service (`FOREGROUND_SERVICE_TYPE_DATA_SYNC`) holding partial WakeLock while queue runs, updating persistent Android notification with current progress and cancellation support.
- `ValoSyncPlugin`: Wire atomic `catalog.json` read/write (`.tmp` + rename), download queue dispatch to `SyncForegroundService`, `syncProgress` JS event emission, `getPlaybackUrl` starting `LocalRangeServer`, and `setLandscapeLock` controlling `ActivityInfo.SCREEN_ORIENTATION_*`.

- [ ] **Step 4: Run Gradle unit tests to verify they pass**

Run: `main/mobile/android/gradlew -p main/mobile/android testDebugUnitTest`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git -C main add mobile/android/
git -C main commit -m "feat(mobile): implement Kotlin ResumableDownloader, LocalRangeServer, Foreground Service, and ValoSyncPlugin"
```

---

### Task 3: Wi-Fi Discovery/Pairing, Wi-Fi APK Self-Updater & Local APK Build Verification

**Files:**
- Create: `main/mobile/android/app/src/main/java/com/valounivr/app/sync/ApkUpdateVerifier.kt`
- Create: `main/mobile/android/app/src/test/java/com/valounivr/app/sync/ApkUpdateVerifierTest.kt`
- Modify: `main/mobile/android/app/src/main/java/com/valounivr/app/ValoSyncPlugin.kt` (add `discoverHubs` via `NsdManager`, `downloadAndInstallApk`, `getAppVersion`)
- Create: `main/scripts/publish_apk.py`

**Interfaces:**
- Consumes: Plan 1 `GET /api/app/apk/latest`, `GET /api/app/apk/download`, mDNS `_valounivr._tcp.`
- Produces:
  - `ApkUpdateVerifier.downloadVerifiedApk(url, headers, destApk, expectedSha256)`
  - `ValoSyncPlugin` methods: `discoverHubs()`, `getAppVersion() -> { versionCode, versionName }`, `downloadAndInstallApk({ url, token, expectedSha256 })`
  - `scripts/publish_apk.py --apk <path> --version-code <int> --version-name <str>` (writes `<data_dir>/apk-releases/latest.json` + copies `.apk`)

- [ ] **Step 1: Write failing test in `ApkUpdateVerifierTest.kt`**

```kotlin
// Review Focus #3
@Test fun abortsAndDeletesApkOnChecksumMismatchWithoutTriggeringInstaller() {
    // Serve fake APK bytes via MockWebServer with mismatched expectedSha256
    // Verify ApkUpdateVerifier throws ChecksumMismatchException, deletes apk file, and onVerified callback is never called
}

@Test fun invokesInstallCallbackOnlyWhenSha256Matches() {
    // Matching SHA-256 -> destApk exists and onVerified(destApk) is called once
}
```

- [ ] **Step 2: Run Gradle test to verify it fails**

Run: `main/mobile/android/gradlew -p main/mobile/android testDebugUnitTest --tests "*ApkUpdateVerifierTest*"`
Expected: FAIL.

- [ ] **Step 3: Implement `ApkUpdateVerifier.kt`, wire `NsdManager` + `FileProvider` install intent in `ValoSyncPlugin.kt`, and create `main/scripts/publish_apk.py`**

- `ValoSyncPlugin.downloadAndInstallApk`: Calls `ApkUpdateVerifier` to download to `externalFilesDir/updates/valo-univr-latest.apk` and verify SHA-256; only on success obtains `FileProvider.getUriForFile(...)` and fires `Intent(Intent.ACTION_VIEW)` with `application/vnd.android.package-archive` and `FLAG_GRANT_READ_URI_PERMISSION`.
- `ValoSyncPlugin.discoverHubs`: Uses Android `NsdManager` scanning `_valounivr._tcp.` for 3 seconds and returns discovered `{ host, port, name }[]`.
- `scripts/publish_apk.py`: Computes SHA-256 and size of built `.apk`, copies into `resolve_data_dir().apk_dir`, writes atomic `latest.json`.

- [ ] **Step 4: Sync Capacitor web assets, run all Kotlin JUnit tests, and compile a real local `.apk`**

Run: `npm --prefix main/ui run build && npx --prefix main/mobile cap sync android && main/mobile/android/gradlew -p main/mobile/android testDebugUnitTest assembleDebug`
Expected: PASS and outputs `main/mobile/android/app/build/outputs/apk/debug/app-debug.apk`.

- [ ] **Step 5: Verify `publish_apk.py` against PC Hub `/api/app/apk/latest`**

Run: `main/hub/.venv/bin/python main/scripts/publish_apk.py --apk main/mobile/android/app/build/outputs/apk/debug/app-debug.apk --version-code 1 --version-name 0.1.0`
Expected: Exit `0`, writes `latest.json` with valid SHA-256 matching the built `.apk`.

- [ ] **Step 6: Commit**

```bash
git -C main add mobile/ scripts/publish_apk.py
git -C main commit -m "feat(mobile): add mDNS discovery, verified Wi-Fi APK self-updater, and publish_apk script"
```

---

### Task 4: Cross-Platform GitHub Actions CI, Documentation & `presenter` Sync/Audit

**Files:**
- Create: `main/.github/workflows/build.yml`
- Create: `main/README.md`
- Sync & Audit: `<project_root>/github/` via `presenter.py sync` and `presenter.py scan --check-git-history`

**Interfaces:**
- Consumes: `main/hub/`, `main/ui/`, `main/desktop/`, `main/mobile/`, `presenter.py`
- Produces: CI pipeline building Linux AppImage, Windows `.exe`, and Android `.apk`; clean verified `github/` repo ready for remote push.

- [ ] **Step 1: Create `main/.github/workflows/build.yml`**

Define four jobs triggered on `push` and `pull_request`:
1. `test-hub` (matrix: `ubuntu-latest` AND `windows-latest`, Python 3.12): installs `ffmpeg`, installs `hub` deps, runs `pytest hub/tests -v` (proving Windows compatibility — Review Focus #5).
2. `test-ui` (`ubuntu-latest`, Node 20): runs `npm ci`, `npm test -- --run` (including `brand-invariants.test.ts`), `tsc --noEmit`, `npm run build`.
3. `build-desktop` (matrix: `ubuntu-latest` -> Linux `AppImage`; `windows-latest` -> Windows `nsis`/`portable` `.exe`, `needs: [test-hub, test-ui]`): bundles `valo-hub` via `scripts/build_hub_binary.py`, builds `ui`, runs `electron-builder`, uploads artifacts.
4. `build-android` (`ubuntu-latest`, Java 17, Android SDK, `needs: [test-ui]`): builds `ui`, runs `cap sync android`, runs `./gradlew testDebugUnitTest assembleDebug` (and release signing only when GitHub Secrets keystore vars are present), uploads `.apk` artifact.

- [ ] **Step 2: Write clean cross-platform `main/README.md`**

Document Linux, Windows, and Android setup, same-Wi-Fi sync & QR pairing, `VALO_UNIVR_DATA_DIR`, and building locally — with zero personal usernames, paths, or private LAN IPs.

- [ ] **Step 3: Commit in `main/`**

```bash
git -C main add .github/workflows/build.yml README.md
git -C main commit -m "ci: add Linux, Windows, and Android APK GitHub Actions workflow and cross-platform README"
```

- [ ] **Step 4: Preview and run `presenter.py sync`, verify `raw/` integrity, and pass pre-push security gate**

Run:
```bash
python3 ~/.gemini/config/skills/presenter/scripts/presenter.py sync "<project_root>" --dry-run
python3 ~/.gemini/config/skills/presenter/scripts/presenter.py sync "<project_root>"
python3 ~/.gemini/config/skills/presenter/scripts/presenter.py status "<project_root>"
python3 ~/.gemini/config/skills/presenter/scripts/presenter.py scan "<project_root>" --check-git-history
```
Expected: All 4 commands exit `0`; `raw/` SHA-256 unchanged; `github/` has zero secrets, zero personal usernames/paths, zero keystores, and clean `.gitignore`.

- [ ] **Step 5: Verify `github/` git author privacy & clean diff**

Check `git -C github config user.email` uses a GitHub noreply email (`<id>+<user>@users.noreply.github.com`), confirm `git -C main remote -v` is empty, and inspect `git -C github status` before committing in `github/`.
