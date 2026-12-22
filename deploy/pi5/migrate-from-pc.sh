#!/usr/bin/env bash
# Migrate an existing Valo Univr PC library (SQLite DB, videos, thumbnails, APKs)
# to a Raspberry Pi 5 server over SSH + rsync.
set -euo pipefail

SSH_TARGET=""
SOURCE_DIR="${VALO_UNIVR_DATA_DIR:-$HOME/.local/share/valo-univr}"
REMOTE_DATA_DIR="/srv/valo-univr"
SERVICE_NAME="valo-univr"
PRUNE_MOBILE=0

usage() {
  cat <<'EOF'
Usage: migrate-from-pc.sh --target <user@pi-host> [options]

Options:
  --target <user@host>      SSH destination for your Raspberry Pi 5 (required)
  --source-dir <dir>        Local PC Valo Univr data dir (default: ~/.local/share/valo-univr)
  --remote-data-dir <dir>   Remote Pi 5 VALO_UNIVR_DATA_DIR (default: /srv/valo-univr)
  --service-name <name>     systemd service name on Pi 5 (default: valo-univr)
  --prune-mobile            After verifying DB, delete redundant *_mobile.mp4 files on Pi 5
  -h, --help                Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target) SSH_TARGET="$2"; shift 2 ;;
    --source-dir) SOURCE_DIR="$2"; shift 2 ;;
    --remote-data-dir) REMOTE_DATA_DIR="$2"; shift 2 ;;
    --service-name) SERVICE_NAME="$2"; shift 2 ;;
    --prune-mobile) PRUNE_MOBILE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ -z "$SSH_TARGET" ]]; then
  echo "error: --target <user@pi-host> is required" >&2
  usage
  exit 1
fi

if [[ ! -d "$SOURCE_DIR" ]]; then
  echo "error: local source directory not found: $SOURCE_DIR" >&2
  exit 1
fi

for cmd in ssh rsync; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "error: required tool '$cmd' not found on PATH" >&2
    exit 1
  fi
done

SOURCE_DIR="${SOURCE_DIR%/}"
REMOTE_DATA_DIR="${REMOTE_DATA_DIR%/}"

echo "[1/5] Stopping ${SERVICE_NAME}.service on ${SSH_TARGET} for consistent SQLite transfer..."
ssh -- "$SSH_TARGET" "sudo systemctl stop ${SERVICE_NAME}.service || true"
ssh -- "$SSH_TARGET" "mkdir -p '${REMOTE_DATA_DIR}/db' '${REMOTE_DATA_DIR}/videos' '${REMOTE_DATA_DIR}/thumbnails' '${REMOTE_DATA_DIR}/apk-releases'"

echo "[2/5] Syncing library data from ${SOURCE_DIR} to ${SSH_TARGET}:${REMOTE_DATA_DIR}..."
for sub in db videos thumbnails apk-releases; do
  if [[ -d "${SOURCE_DIR}/${sub}" ]]; then
    echo "  -> syncing ${sub}/"
    rsync -avh --progress "${SOURCE_DIR}/${sub}/" "${SSH_TARGET}:${REMOTE_DATA_DIR}/${sub}/"
  fi
done

echo "[3/5] Running SQLite integrity check and switching mobile_quality to 'original' (1080p HD)..."
ssh -- "$SSH_TARGET" "python3 - '${REMOTE_DATA_DIR}' '${PRUNE_MOBILE}'" <<'PY'
from datetime import datetime, timezone
from pathlib import Path
import sqlite3
import sys

remote_data_dir = Path(sys.argv[1])
prune_mobile = sys.argv[2] == "1"
db_path = remote_data_dir / "db" / "library.sqlite"

if not db_path.is_file():
    print(f"No SQLite database found at {db_path}; skipping DB migration.")
    sys.exit(0)

conn = sqlite3.connect(str(db_path))
try:
    row = conn.execute("PRAGMA integrity_check;").fetchone()
    if not row or row[0] != "ok":
        print(f"error: SQLite integrity_check failed: {row}", file=sys.stderr)
        sys.exit(1)

    now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    conn.execute(
        """
        INSERT INTO app_settings (key, value, updated_at)
        VALUES ('mobile_quality', 'original', ?)
        ON CONFLICT(key) DO UPDATE SET value = 'original', updated_at = excluded.updated_at
        """,
        (now,),
    )

    if prune_mobile:
        rows = conn.execute(
            """
            SELECT id, mobile_file_name
            FROM map_videos
            WHERE pc_file_name IS NOT NULL
              AND mobile_file_name IS NOT NULL
              AND mobile_file_name != pc_file_name
            """
        ).fetchall()
        videos_dir = (remote_data_dir / "videos").resolve()
        pruned = 0
        for map_id, mobile_file in rows:
            if "/" in mobile_file or "\\" in mobile_file or ".." in mobile_file:
                continue
            candidate = (videos_dir / mobile_file).resolve()
            if not candidate.is_relative_to(videos_dir):
                continue
            if candidate.is_file():
                candidate.unlink()
                pruned += 1
            conn.execute(
                """
                UPDATE map_videos
                SET mobile_file_name = NULL,
                    mobile_file_size = NULL,
                    mobile_sha256 = NULL
                WHERE id = ?
                """,
                (map_id,),
            )
        print(f"Pruned {pruned} redundant mobile transcode file(s).")

    conn.commit()
    print("SQLite integrity check OK; mobile_quality set to 'original'.")
finally:
    conn.close()
PY

echo "[4/5] Starting ${SERVICE_NAME}.service on ${SSH_TARGET}..."
ssh -- "$SSH_TARGET" "sudo systemctl start ${SERVICE_NAME}.service && sudo systemctl is-active --quiet ${SERVICE_NAME}.service"

echo "[5/5] Migration complete."
echo "Next steps:"
echo "  1. Print your Pi 5 URL and 6-digit PIN: ssh ${SSH_TARGET} 'VALO_UNIVR_DATA_DIR=${REMOTE_DATA_DIR} /opt/valo-univr/hub/.venv/bin/valo-hub pair-info'"
echo "  2. Open the Tailscale HTTPS URL on your PC browser (or set Server URL in Android Sync)."
