#!/usr/bin/env bash
# Idempotent Raspberry Pi 5 installer for Valo Univr (24/7 always-on server + Tailscale HTTPS).
# Supports Raspberry Pi OS Bookworm/Trixie (64-bit) and Ubuntu 24.04 ARM64.
set -euo pipefail

NODE_LTS_VERSION="v22.14.0"
DEFAULT_REPO_URL="https://github.com/decayeduser/valo-esport-watcher.git"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT_CANDIDATE="$(cd "$SCRIPT_DIR/../.." && pwd)"

INSTALL_DIR=""
DATA_DIR="/srv/valo-univr"
IMPORT_DIR=""
PORT="8742"
BIND_HOST="127.0.0.1"
SERVICE_USER="${SUDO_USER:-$(id -un)}"
PUBLIC_URL=""
REPO_URL="$DEFAULT_REPO_URL"
SKIP_TAILSCALE=0
SKIP_APT=0

usage() {
  cat <<'EOF'
Usage: install-pi5.sh [options]

Options:
  --install-dir <dir>    Directory containing the Valo Univr checkout (default: current repo or /opt/valo-univr)
  --data-dir <dir>       Persistent library/video directory (default: /srv/valo-univr)
  --import-dir <dir>     Allowed local video import directory (default: <data-dir>/imports)
  --port <port>          Local Hub HTTP port behind Tailscale Serve (default: 8742)
  --bind-host <ip>       Hub bind address (default: 127.0.0.1; use 0.0.0.0 to also expose on LAN)
  --user <username>      Linux user running the systemd service (default: invoking user)
  --public-url <url>     Override public HTTPS URL (default: auto-detected from tailscale status)
  --repo-url <url>       Git clone URL when --install-dir does not exist yet
  --skip-tailscale       Do not configure `tailscale serve`
  --skip-apt             Skip apt-get dependency installation
  -h, --help             Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --install-dir) INSTALL_DIR="$2"; shift 2 ;;
    --data-dir) DATA_DIR="$2"; shift 2 ;;
    --import-dir) IMPORT_DIR="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --bind-host) BIND_HOST="$2"; shift 2 ;;
    --user) SERVICE_USER="$2"; shift 2 ;;
    --public-url) PUBLIC_URL="$2"; shift 2 ;;
    --repo-url) REPO_URL="$2"; shift 2 ;;
    --skip-tailscale) SKIP_TAILSCALE=1; shift ;;
    --skip-apt) SKIP_APT=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ -z "$INSTALL_DIR" ]]; then
  if [[ -f "$REPO_ROOT_CANDIDATE/hub/pyproject.toml" && -f "$REPO_ROOT_CANDIDATE/ui/package.json" ]]; then
    INSTALL_DIR="$REPO_ROOT_CANDIDATE"
  else
    INSTALL_DIR="/opt/valo-univr"
  fi
fi
if [[ -z "$IMPORT_DIR" ]]; then
  IMPORT_DIR="${DATA_DIR%/}/imports"
fi

if ! id "$SERVICE_USER" >/dev/null 2>&1; then
  echo "error: service user '$SERVICE_USER' does not exist" >&2
  exit 1
fi
SERVICE_GROUP="$(id -gn "$SERVICE_USER")"

SUDO=""
if [[ "$(id -u)" -ne 0 ]]; then
  if command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
  else
    echo "error: run as root or install sudo" >&2
    exit 1
  fi
fi

run_as_service_user() {
  if [[ "$(id -un)" == "$SERVICE_USER" ]]; then
    "$@"
  else
    $SUDO -u "$SERVICE_USER" "$@"
  fi
}

echo "[1/7] Installing system packages..."
if [[ "$SKIP_APT" -eq 0 ]]; then
  $SUDO apt-get update
  $SUDO apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    ffmpeg \
    git \
    python3 \
    python3-pip \
    python3-venv \
    rsync \
    sqlite3 \
    xz-utils
fi

echo "[2/7] Preparing source checkout at $INSTALL_DIR..."
if [[ ! -f "$INSTALL_DIR/hub/pyproject.toml" ]]; then
  $SUDO mkdir -p "$INSTALL_DIR"
  $SUDO chown "$SERVICE_USER:$SERVICE_GROUP" "$INSTALL_DIR"
  run_as_service_user git clone "$REPO_URL" "$INSTALL_DIR"
fi

echo "[3/7] Ensuring Node.js >= 20 for UI build and yt-dlp EJS runtime..."
NODE_BIN_DIR=""
need_node_bootstrap=1
if command -v node >/dev/null 2>&1; then
  node_major="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
  if [[ "$node_major" -ge 20 ]]; then
    NODE_BIN_DIR="$(dirname "$(command -v node)")"
    need_node_bootstrap=0
  fi
fi

LOCAL_NODE_DIR="$INSTALL_DIR/.tools/node"
if [[ "$need_node_bootstrap" -eq 1 && -x "$LOCAL_NODE_DIR/bin/node" ]]; then
  local_major="$("$LOCAL_NODE_DIR/bin/node" -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
  if [[ "$local_major" -ge 20 ]]; then
    NODE_BIN_DIR="$LOCAL_NODE_DIR/bin"
    need_node_bootstrap=0
  fi
fi

if [[ "$need_node_bootstrap" -eq 1 ]]; then
  arch="$(uname -m)"
  case "$arch" in
    aarch64|arm64) node_arch="linux-arm64" ;;
    x86_64|amd64) node_arch="linux-x64" ;;
    *) echo "error: unsupported CPU architecture for Node 22 bootstrap: $arch" >&2; exit 1 ;;
  esac
  tarball="node-${NODE_LTS_VERSION}-${node_arch}.tar.xz"
  url="https://nodejs.org/dist/${NODE_LTS_VERSION}/${tarball}"
  echo "Downloading Node.js ${NODE_LTS_VERSION} (${node_arch}) into ${LOCAL_NODE_DIR}..."
  run_as_service_user mkdir -p "$INSTALL_DIR/.tools"
  tmp_tar="$(mktemp /tmp/valo-node-XXXXXX.tar.xz)"
  trap 'rm -f "$tmp_tar"' EXIT
  curl -fsSL "$url" -o "$tmp_tar"
  chmod 0644 "$tmp_tar"
  run_as_service_user rm -rf "$LOCAL_NODE_DIR"
  run_as_service_user mkdir -p "$LOCAL_NODE_DIR"
  run_as_service_user tar -xJf "$tmp_tar" --strip-components=1 -C "$LOCAL_NODE_DIR"
  rm -f "$tmp_tar"
  trap - EXIT
  NODE_BIN_DIR="$LOCAL_NODE_DIR/bin"
fi

export PATH="${NODE_BIN_DIR}:${PATH}"
echo "Using Node $(node -v) at $(command -v node)"

echo "[4/7] Setting up Python hub virtualenv and upgrading yt-dlp..."
VENV_DIR="$INSTALL_DIR/hub/.venv"
if [[ ! -x "$VENV_DIR/bin/python" ]]; then
  run_as_service_user python3 -m venv "$VENV_DIR"
fi
run_as_service_user "$VENV_DIR/bin/pip" install --upgrade pip
run_as_service_user "$VENV_DIR/bin/pip" install -e "$INSTALL_DIR/hub"
run_as_service_user "$VENV_DIR/bin/pip" install --upgrade yt-dlp

echo "[5/7] Building shared Web UI into $INSTALL_DIR/ui/dist..."
run_as_service_user env PATH="$PATH" npm --prefix "$INSTALL_DIR/ui" ci
run_as_service_user env PATH="$PATH" npm --prefix "$INSTALL_DIR/ui" run build

echo "[6/7] Preparing persistent storage at $DATA_DIR and configuring Tailscale..."
$SUDO mkdir -p "$DATA_DIR" "$DATA_DIR/cache" "$IMPORT_DIR"
$SUDO chown -R "$SERVICE_USER:$SERVICE_GROUP" "$DATA_DIR" "$IMPORT_DIR"

if [[ "$SKIP_TAILSCALE" -eq 0 ]]; then
  if command -v tailscale >/dev/null 2>&1; then
    if [[ -z "$PUBLIC_URL" ]]; then
      detected_dns="$(tailscale status --json 2>/dev/null | "$VENV_DIR/bin/python" -c '
import json, sys
try:
    data = json.load(sys.stdin)
    dns = (data.get("Self") or {}).get("DNSName") or ""
    dns = dns.strip().rstrip(".")
    if dns:
        print(f"https://{dns}")
except Exception:
    pass
' || true)"
      if [[ -n "$detected_dns" ]]; then
        PUBLIC_URL="$detected_dns"
      fi
    fi

    echo "Configuring tailscale serve -> http://127.0.0.1:${PORT}..."
    if ! $SUDO tailscale serve --bg "http://127.0.0.1:${PORT}"; then
      echo "warning: 'tailscale serve --bg http://127.0.0.1:${PORT}' failed." >&2
      echo "Ensure Tailscale is logged in ('sudo tailscale up') and HTTPS Certificates are enabled in Tailscale Admin Console." >&2
    fi
  else
    echo "warning: tailscale CLI not found. Install Tailscale (https://tailscale.com/download/linux), run 'sudo tailscale up', then re-run this script." >&2
  fi
fi

echo "[7/7] Installing and starting systemd service valo-univr.service..."
TEMPLATE_PATH="$INSTALL_DIR/deploy/pi5/valo-univr.service.template"
if [[ ! -f "$TEMPLATE_PATH" ]]; then
  TEMPLATE_PATH="$SCRIPT_DIR/valo-univr.service.template"
fi

PUBLIC_URL_ARG=""
if [[ -n "$PUBLIC_URL" ]]; then
  PUBLIC_URL_ARG="--public-url ${PUBLIC_URL}"
fi

EXTRA_PATH="${VENV_DIR}/bin:${NODE_BIN_DIR}"
UNIT_TMP="$(mktemp /tmp/valo-univr-service-XXXXXX)"
trap 'rm -f "$UNIT_TMP"' EXIT

"$VENV_DIR/bin/python" - "$TEMPLATE_PATH" "$UNIT_TMP" \
  "$SERVICE_USER" "$SERVICE_GROUP" "$INSTALL_DIR" "$DATA_DIR" \
  "$IMPORT_DIR" "$BIND_HOST" "$PORT" "$PUBLIC_URL_ARG" "$EXTRA_PATH" <<'PY'
from pathlib import Path
import sys

template_path, out_path, user, group, install_dir, data_dir, import_dir, bind_host, port, public_url_arg, extra_path = sys.argv[1:]
text = Path(template_path).read_text(encoding="utf-8")
replacements = {
    "__USER__": user,
    "__GROUP__": group,
    "__INSTALL_DIR__": install_dir,
    "__DATA_DIR__": data_dir,
    "__IMPORT_DIR__": import_dir,
    "__BIND_HOST__": bind_host,
    "__PORT__": port,
    "__PUBLIC_URL_ARG__": public_url_arg,
    "__EXTRA_PATH__": extra_path,
}
for k, v in replacements.items():
    text = text.replace(k, v)
Path(out_path).write_text(text, encoding="utf-8")
PY

$SUDO install -m 0644 "$UNIT_TMP" /etc/systemd/system/valo-univr.service
rm -f "$UNIT_TMP"
trap - EXIT

$SUDO systemctl daemon-reload
$SUDO systemctl enable valo-univr.service
$SUDO systemctl restart valo-univr.service

echo "Waiting for Valo Univr Hub health check on http://127.0.0.1:${PORT}/api/health..."
healthy=0
for _ in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep 1
done

if [[ "$healthy" -ne 1 ]]; then
  echo "warning: Hub did not respond within 20s. Inspect logs with: sudo journalctl -u valo-univr -n 50 --no-pager" >&2
fi

echo ""
echo "================================================================"
echo "Valo Univr Raspberry Pi 5 server is installed."
if [[ -n "$PUBLIC_URL" ]]; then
  echo "Remote HTTPS URL: $PUBLIC_URL"
fi
echo "Local Health:     http://127.0.0.1:${PORT}/api/health"
echo "Data Directory:   $DATA_DIR"
echo "================================================================"
echo ""
if [[ -n "$PUBLIC_URL" ]]; then
  run_as_service_user env VALO_UNIVR_DATA_DIR="$DATA_DIR" "$VENV_DIR/bin/valo-hub" pair-info --public-url "$PUBLIC_URL" || true
else
  run_as_service_user env VALO_UNIVR_DATA_DIR="$DATA_DIR" "$VENV_DIR/bin/valo-hub" pair-info || true
fi
