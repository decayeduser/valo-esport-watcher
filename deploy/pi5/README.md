# Running Valo Univr on a Raspberry Pi 5 (24/7 Remote Server)

This guide sets up Valo Univr as an always-on background server on a **Raspberry Pi 5** accessed securely from anywhere over **Tailscale HTTPS** (automatic TLS, zero router port-forwarding, works behind CGNAT and on cellular 4G/5G).

## How It Works

- **Pi 5 Server (`systemd`):** Runs `valo-hub --server-mode` in the background, serves the React Web UI directly, scrapes VLR.gg, downloads single **1080p Full HD** MP4s (`mobile_quality = "original"`, zero CPU transcoding on the Pi 5), and hosts Android APK updates.
- **PC Access:** Open `https://<pi-name>.<tailnet>.ts.net` directly in any browser (or connect the Electron Desktop app in Remote Server mode) and sign in once with your 6-digit Pairing PIN.
- **Phone Access (Android APK `v0.2.0+`):** Connects to `https://<pi-name>.<tailnet>.ts.net` over Tailscale (Wi-Fi or 4G/5G cellular) to download 1080p matches for offline viewing and sync watch progress.

---

## Prerequisites

- Raspberry Pi 5 running 64-bit **Raspberry Pi OS (Bookworm or Trixie)** or **Ubuntu 24.04 ARM64**
- Storage mounted for your VOD library (SSD or large SD card, default `/srv/valo-univr`)
- A free personal [Tailscale](https://tailscale.com) account

---

## Step 1: Enable Tailscale & HTTPS Certificates

1. In the [Tailscale Admin Console](https://login.tailscale.com/admin/dns):
   - Enable **MagicDNS**
   - Enable **HTTPS Certificates**
2. Install Tailscale on your **Raspberry Pi 5**, your **PC**, and your **Android phone**, and sign into the same Tailscale account on all three devices:

```bash
# On the Raspberry Pi 5
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```

---

## Step 2: Run the One-Command Pi 5 Installer

SSH into your Raspberry Pi 5 and run:

```bash
git clone https://github.com/decayeduser/valo-esport-watcher.git /opt/valo-univr
cd /opt/valo-univr
chmod +x deploy/pi5/install-pi5.sh
./deploy/pi5/install-pi5.sh --data-dir /srv/valo-univr
```

What `install-pi5.sh` does automatically (and idempotently on upgrades):
1. Installs `ffmpeg`, `python3-venv`, `sqlite3`, `rsync`, and `git` via `apt`.
2. Bootstraps Node.js 22 LTS (`linux-arm64`) into `/opt/valo-univr/.tools/node` if the OS Node version is `< 20` (required by Vite 6 and `yt-dlp --js-runtimes node`).
3. Creates `hub/.venv`, installs `valo-hub`, and upgrades `yt-dlp`.
4. Builds the Web UI into `ui/dist`.
5. Configures `tailscale serve --bg http://127.0.0.1:8742` so your Pi 5 gets automatic HTTPS at `https://<pi-name>.<tailnet>.ts.net`.
6. Installs and starts `valo-univr.service` (`systemd`, auto-starts on boot, auto-restarts on failure).
7. Prints your HTTPS URL and **6-Digit Pairing PIN**.

---

## Step 3: Migrate Existing PC Matches (Optional)

If you already downloaded matches on your PC (`~/.local/share/valo-univr`), run the migration script **from your PC**:

```bash
./deploy/pi5/migrate-from-pc.sh \
  --target pi@<pi-name>.<tailnet>.ts.net \
  --remote-data-dir /srv/valo-univr
```

Add `--prune-mobile` to delete redundant legacy `*_mobile.mp4` transcodes on the Pi 5 after the SQLite integrity check passes.

---

## Step 4: Connect Your PC and Android Phone

### PC (Browser — Zero Install)
1. Make sure Tailscale is connected on your PC.
2. Open `https://<pi-name>.<tailnet>.ts.net` in your browser.
3. Enter the **6-digit Pairing PIN** printed by the installer (you can view it any time on the Pi 5 with `valo-hub pair-info`).
4. Your browser receives an `HttpOnly; Secure` session cookie and unlocks the full library, 1080p streaming, VLR.gg deep search, and background download queue.

### PC (Optional Electron Desktop Remote Mode)
You can also point the Electron Desktop app at your Pi 5 without running a local Hub:
- Launch with `VALO_UNIVR_REMOTE_URL=https://<pi-name>.<tailnet>.ts.net`, **or**
- Open **Settings -> Hub Connection** in the Desktop app, enter `https://<pi-name>.<tailnet>.ts.net`, and click **Save & Reconnect**.

### Android Phone (Offline Sync Over Wi-Fi or 4G/5G)
1. Install Android APK `v0.2.0` or newer.
2. Turn on the Tailscale VPN app on your phone.
3. Open the **Sync** tab in Valo Univr.
4. Enter `https://<pi-name>.<tailnet>.ts.net` in **Server URL** and your **6-Digit PIN** (or paste the QR payload from PC **Settings**).
5. Tap **Sync All New** or **Pick Series** to download 1080p HD maps for offline playback anywhere.

---

## Pushing Future Android APK Updates to Your Pi 5

Build the APK on your PC and push it atomically to your Pi 5 in one command:

```bash
python3 scripts/publish_apk.py \
  --apk mobile/android/app/build/outputs/apk/debug/app-debug.apk \
  --version-code 3 \
  --version-name 0.3.0 \
  --release-notes "Release notes here" \
  --ssh-target pi@<pi-name>.<tailnet>.ts.net \
  --remote-data-dir /srv/valo-univr
```

`publish_apk.py` uploads the `.apk` file first and flips `latest.json` second so your phone never sees a half-uploaded update.

---

## Operations & Troubleshooting

```bash
# View live server logs
sudo journalctl -u valo-univr -f

# Check service and Tailscale Serve status
sudo systemctl status valo-univr
tailscale serve status

# Print current HTTPS URL, QR payload, and 6-digit PIN
VALO_UNIVR_DATA_DIR=/srv/valo-univr /opt/valo-univr/hub/.venv/bin/valo-hub pair-info

# Rotate the 6-digit PIN (existing paired sessions stay logged in)
VALO_UNIVR_DATA_DIR=/srv/valo-univr /opt/valo-univr/hub/.venv/bin/valo-hub pair-info --rotate-pin

# Revoke ALL active browser & phone sessions immediately
VALO_UNIVR_DATA_DIR=/srv/valo-univr /opt/valo-univr/hub/.venv/bin/valo-hub pair-info --rotate-token

# Update Valo Univr on the Pi 5 after pulling new code
cd /opt/valo-univr && git pull && ./deploy/pi5/install-pi5.sh --data-dir /srv/valo-univr --skip-apt
```
