# Valo Univr

Valo Univr is a cross-platform, spoiler-free VALORANT VOD library and local sync app for Linux, Windows, and Android.

## What Valo Univr Does

- Stores one video per map with a BO3/BO5 series switcher.
- Assigns each map a stable 12-digit ID across the PC hub and Android app.
- Tracks team compositions and 10-player scoreboards per map.
- Protects match outcomes with Spoiler Shield and Blind Auto-Ingest.
- Enforces strict YouTube-only downloads via `yt-dlp` and `ffmpeg`.
- Syncs videos and metadata over the same Wi-Fi network for offline Android playback.
- Supports verified Wi-Fi APK self-updates served directly from the PC hub.

## Architecture

| Directory | Purpose |
| :--- | :--- |
| `hub/` | Python 3.12 FastAPI backend, SQLite repository, VLR scraper, YouTube downloader worker, mDNS broadcaster, pairing auth, media streaming, and APK update endpoints. |
| `ui/` | Shared React, TypeScript, Vite, and Tailwind frontend used by the desktop shell and Android app. |
| `desktop/` | Cross-platform Electron shell that manages the `valo-hub` lifecycle and packages Linux AppImage and Windows NSIS/portable installers. |
| `mobile/` | Capacitor Android wrapper with native Kotlin resumable downloads, foreground sync service, local HTTP range server, mDNS discovery, Tailscale HTTPS routing, and SHA-256 APK update verification. |
| `deploy/pi5/` | Raspberry Pi 5 always-on server installer (`install-pi5.sh`), `systemd` service template, PC-to-Pi migration script (`migrate-from-pc.sh`), and Tailscale HTTPS guide. |
| `scripts/` | Build and release helpers (`build_hub_binary.py` and `publish_apk.py`). |

## Quick Start

### Prerequisites

- Python 3.12
- Node.js 22 and npm
- `ffmpeg`, `ffprobe`, and `yt-dlp` on `PATH`
- Java 21 and Android SDK (`platforms;android-34`, `build-tools;34.0.0`, `platform-tools`) for Android builds

### Linux

Create the hub virtual environment at `hub/.venv` so the Electron dev shell discovers it automatically.

```bash
python3 -m venv hub/.venv
source hub/.venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -e "hub[dev]"

npm --prefix ui ci
npm --prefix ui run build
npm --prefix desktop ci
npm --prefix desktop start
```

To build a Linux AppImage locally:

```bash
python scripts/build_hub_binary.py
npm --prefix desktop run dist:linux
```

Pass `--bundle-tools` to `scripts/build_hub_binary.py` to copy discovered `yt-dlp`, `ffmpeg`, and `ffprobe` binaries next to `valo-hub` inside `desktop/resources/hub/`.

### Windows (PowerShell)

Install `ffmpeg` (for example with `choco install ffmpeg`), then set up `hub/.venv`, the UI, and the desktop shell.

```powershell
py -3.12 -m venv hub\.venv
.\hub\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -e "hub[dev]"

npm --prefix ui ci
npm --prefix ui run build
npm --prefix desktop ci
npm --prefix desktop start
```

To build Windows NSIS and portable `.exe` installers locally:

```powershell
python scripts\build_hub_binary.py
npm --prefix desktop run dist:win
```

### Standalone hub CLI

Run the backend without Electron:

```bash
valo-hub --host 0.0.0.0 --port 8742
```

Pass `--no-mdns` to disable `_valounivr._tcp.local.` advertisement.

## Raspberry Pi 5 Always-On Server (24/7 Remote Access)

Valo Univr can run 24/7 on a Raspberry Pi 5 behind **Tailscale HTTPS** so you can browse, stream, queue downloads from your PC browser/desktop anywhere, and offline-sync 1080p HD VODs to your Android phone over Wi-Fi or cellular.

See the complete setup and migration guide in [deploy/pi5/README.md](deploy/pi5/README.md).

## Same-Wi-Fi Sync and QR Pairing

1. Connect the PC running Valo Univr and the Android phone to the same Wi-Fi network.
2. Open Settings on desktop to display the LAN address (`http://<pc-lan-ip>:8742`), QR pairing code, copyable QR payload, and 6-digit PIN.
3. On Android, open Sync to discover the hub via mDNS (`_valounivr._tcp.`), paste the QR payload copied from desktop Settings, or enter `http://<pc-lan-ip>:8742` and the 6-digit PIN manually.
4. Select maps to queue resumable offline downloads. The Android foreground service saves videos locally and plays them offline through an embedded loopback HTTP range server.

Allow inbound TCP traffic on port `8742` (or your configured `VALO_UNIVR_PORT`) and UDP port `5353` for mDNS on your local firewall.

## Android APK Build and Wi-Fi Publishing

### Build the debug APK

```bash
npm --prefix ui ci
npm --prefix ui run build
npm --prefix mobile ci
cd mobile
CI=true npx cap sync android
cd android
chmod +x gradlew
./gradlew :app:testDebugUnitTest :app:assembleDebug
```

The debug APK is written to `mobile/android/app/build/outputs/apk/debug/app-debug.apk`. Target the `:app:` tasks so Gradle skips unrelated library annotation extraction.

### Publish an APK for Wi-Fi self-update

```bash
python3 scripts/publish_apk.py \
  --apk mobile/android/app/build/outputs/apk/debug/app-debug.apk \
  --version-code 2 \
  --version-name 0.2.0 \
  --release-notes "Updated offline sync."
```

`publish_apk.py` atomically copies the APK into `<data_dir>/apk-releases/`, computes its SHA-256 digest and byte size, and writes `latest.json`. Pass `--data-dir <path>` to override `VALO_UNIVR_DATA_DIR`, or pass `--ssh-target user@pi-host --remote-data-dir /srv/valo-univr` to publish atomically onto a remote Raspberry Pi 5 server.

### Optional CI release signing

Pull requests and standard pushes build `app-debug.apk` without signing secrets. To produce a signed release APK in GitHub Actions, configure all four repository secrets:

- `ANDROID_KEYSTORE_BASE64`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

Never commit `.jks` or `.keystore` files to the repository.

## Environment Variables and Data Layout

| Variable | Default | Description |
| :--- | :--- | :--- |
| `VALO_UNIVR_DATA_DIR` | Platform default below | Overrides the root directory for database, videos, thumbnails, APKs, and logs. |
| `VALO_UNIVR_PORT` | `8742` | Overrides the hub HTTP bind port (command-line `--port` takes precedence). |

Default data directories:

- Linux: `$XDG_DATA_HOME/valo-univr` (or `~/.local/share/valo-univr` when `XDG_DATA_HOME` is unset)
- Windows: `%LOCALAPPDATA%\valo-univr`

Subdirectories created under the data root:

- `db/library.sqlite`
- `videos/`
- `thumbnails/`
- `apk-releases/`
- `logs/`

## Running Tests

```bash
# Hub (Python 3.12, requires ffmpeg)
python -m pytest hub/tests -v

# Shared UI (includes brand-invariants.test.ts)
npm --prefix ui test -- --run
npm --prefix ui run typecheck
npm --prefix ui run build

# Desktop shell
npm --prefix desktop test -- --run
npm --prefix desktop run build

# Android unit tests and debug APK
cd mobile/android && ./gradlew :app:testDebugUnitTest :app:assembleDebug
```
