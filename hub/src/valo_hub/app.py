from __future__ import annotations

import argparse
import asyncio
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
import os
from pathlib import Path
import secrets
import signal
import socket
import sys
import threading
import time
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field
import uvicorn

from valo_hub import __version__
from valo_hub.api import (
    apk_router,
    catalog_router,
    ingest_router,
    media_router,
    require_lan_or_local_auth,
    sync_router,
)
from valo_hub.config import DataPaths, resolve_data_dir
from valo_hub.db.repository import HubRepository
from valo_hub.discovery import (
    LanDiscoveryResponder,
    MdnsBroadcaster,
    PinRateLimiter,
    build_pair_info,
    detect_firewall_info,
    detect_lan_ip,
    pair_router,
)
from valo_hub.downloader.worker import DownloadWorker
from valo_hub.models.schemas import MobileQuality


class SettingsPatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mobile_quality: MobileQuality | None = None
    pc_max_height: str | None = None
    spoiler_shield_default: bool | None = None
    hide_duration_in_spoiler: bool | None = None
    hub_port: int | None = Field(default=None, ge=1, le=65535)


def _public_settings(raw: dict[str, str]) -> dict[str, Any]:
    return {
        "mobile_quality": raw.get("mobile_quality", "original"),
        "pc_max_height": raw.get("pc_max_height", "1080"),
        "spoiler_shield_default": raw.get("spoiler_shield_default", "true").lower() == "true",
        "hide_duration_in_spoiler": raw.get("hide_duration_in_spoiler", "true").lower() == "true",
        "hub_port": int(raw.get("hub_port", "8742")),
    }


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _parse_cors_origins(extra: Sequence[str] | None) -> list[str]:
    origins = [
        "http://localhost",
        "https://localhost",
        "capacitor://localhost",
        "http://127.0.0.1",
    ]
    env_raw = os.environ.get("VALO_UNIVR_CORS_ORIGINS", "")
    for item in env_raw.split(","):
        cleaned = item.strip().rstrip("/")
        if cleaned and cleaned not in origins:
            origins.append(cleaned)
    if extra:
        for item in extra:
            cleaned = item.strip().rstrip("/")
            if cleaned and cleaned not in origins:
                origins.append(cleaned)
    return origins


def _mount_static_ui(app: FastAPI, ui_dist_dir: Path) -> None:
    ui_root = ui_dist_dir.expanduser().resolve()
    index_file = ui_root / "index.html"
    if not index_file.is_file():
        return

    @app.get("/", include_in_schema=False)
    async def serve_spa_root() -> FileResponse:
        return FileResponse(index_file)

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_spa_path(full_path: str) -> FileResponse:
        cleaned = full_path.lstrip("/")
        if cleaned == "api" or cleaned.startswith("api/"):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="API route not found",
            )
        if "\x00" in cleaned or ".." in Path(cleaned).parts:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Not found",
            )
        candidate = (ui_root / cleaned).resolve()
        if not candidate.is_relative_to(ui_root):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Not found",
            )
        if candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(index_file)


def create_app(
    data_paths: DataPaths | None = None,
    *,
    enable_mdns: bool = True,
    server_mode: bool = False,
    public_url: str | None = None,
    ui_dist: Path | str | None = None,
    import_dir: Path | str | None = None,
    cors_origins: Sequence[str] | None = None,
) -> FastAPI:
    paths = data_paths or resolve_data_dir()
    paths.ensure_dirs()
    repo = HubRepository(paths.db_path)
    repo.init_db()
    worker = DownloadWorker(repo, paths)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        await worker.start()
        broadcaster: MdnsBroadcaster | None = None
        udp_responder: LanDiscoveryResponder | None = None
        try:
            if enable_mdns:
                port = _app.state.hub_port or int(repo.get_settings().get("hub_port", "8742"))
                hub_name = socket.gethostname()
                broadcaster = MdnsBroadcaster(port=port, hub_name=hub_name)
                _app.state.broadcaster = broadcaster
                await asyncio.to_thread(broadcaster.start)
                udp_responder = LanDiscoveryResponder(hub_port=port, hub_name=hub_name)
                _app.state.udp_responder = udp_responder
                await asyncio.to_thread(udp_responder.start)
            yield
        finally:
            try:
                if udp_responder is not None:
                    await asyncio.to_thread(udp_responder.stop)
                    _app.state.udp_responder = None
            finally:
                try:
                    if broadcaster is not None:
                        await asyncio.to_thread(broadcaster.stop)
                        _app.state.broadcaster = None
                finally:
                    await worker.stop()

    app = FastAPI(
        title="Valo Univr Hub",
        version=__version__,
        lifespan=lifespan,
    )
    app.state.paths = paths
    app.state.repo = repo
    app.state.worker = worker
    app.state.enable_mdns = enable_mdns
    app.state.server_mode = bool(server_mode)
    app.state.public_url = public_url.strip().rstrip("/") if isinstance(public_url, str) and public_url.strip() else None
    app.state.import_dir = Path(import_dir).expanduser().resolve() if import_dir else None
    app.state.pin_rate_limiter = PinRateLimiter()
    app.state.broadcaster = None
    app.state.udp_responder = None
    app.state.hub_port = None

    app.add_middleware(
        CORSMiddleware,
        allow_origins=_parse_cors_origins(cors_origins),
        allow_origin_regex=r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$|^https://[a-zA-Z0-9-]+\.[a-zA-Z0-9-]+\.ts\.net(:\d+)?$",
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        allow_private_network=True,
    )

    @app.middleware("http")
    async def allow_private_network_access(request: Request, call_next: Any) -> Any:
        response = await call_next(request)
        if (
            request.headers.get("access-control-request-private-network", "").lower() == "true"
            and "access-control-allow-private-network" not in response.headers
        ):
            response.headers["Access-Control-Allow-Private-Network"] = "true"
        return response

    app.include_router(catalog_router)
    app.include_router(ingest_router)
    app.include_router(pair_router)
    app.include_router(sync_router)
    app.include_router(media_router)
    app.include_router(apk_router)

    @app.get("/api/health")
    async def get_health(request: Request) -> dict[str, Any]:
        yt_dlp_version, ffmpeg_version = await asyncio.to_thread(
            request.app.state.worker.detect_tool_versions
        )
        return {
            "status": "ok",
            "version": __version__,
            "hub_name": socket.gethostname(),
            "server_mode": bool(getattr(request.app.state, "server_mode", False)),
            "yt_dlp_version": yt_dlp_version,
            "ffmpeg_version": ffmpeg_version,
        }

    @app.get("/api/settings", dependencies=[Depends(require_lan_or_local_auth)])
    async def get_settings(request: Request) -> dict[str, Any]:
        return _public_settings(request.app.state.repo.get_settings())

    @app.patch("/api/settings", dependencies=[Depends(require_lan_or_local_auth)])
    async def patch_settings(
        payload: SettingsPatchRequest,
        request: Request,
    ) -> dict[str, Any]:
        updates = payload.model_dump(exclude_none=True)
        if "pc_max_height" in updates:
            try:
                height = int(updates["pc_max_height"])
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="pc_max_height must be an integer between 360 and 2160",
                ) from exc
            if not (360 <= height <= 2160):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="pc_max_height must be between 360 and 2160",
                )
            updates["pc_max_height"] = str(height)
        try:
            updated = request.app.state.repo.update_settings(updates)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(exc),
            ) from exc
        return _public_settings(updated)

    if ui_dist is not None:
        _mount_static_ui(app, Path(ui_dist))

    return app


def run_pair_info_command(
    data_paths: DataPaths | None = None,
    *,
    public_url: str | None = None,
    port: int | None = None,
    rotate_pin: bool = False,
    rotate_token: bool = False,
) -> dict[str, Any]:
    paths = data_paths or resolve_data_dir()
    paths.ensure_dirs()
    repo = HubRepository(paths.db_path)
    repo.init_db()

    updates: dict[str, str] = {}
    if rotate_pin:
        updates["pair_pin"] = f"{secrets.randbelow(1_000_000):06d}"
    if rotate_token:
        updates["pair_token"] = secrets.token_hex(16)
    if updates:
        settings = repo.update_settings(updates)
    else:
        settings = repo.get_settings()

    resolved_port = port or int(os.environ.get("VALO_UNIVR_PORT") or settings.get("hub_port", "8742"))
    resolved_public_url = public_url or os.environ.get("VALO_UNIVR_PUBLIC_URL") or None
    host = detect_lan_ip()
    hub_name = socket.gethostname()
    firewall_active, firewall_command = detect_firewall_info(resolved_port)
    info = build_pair_info(
        host=host,
        port=resolved_port,
        token=settings.get("pair_token", ""),
        pin=settings.get("pair_pin", ""),
        hub_name=hub_name,
        base_url=resolved_public_url,
        firewall_active=firewall_active,
        firewall_command=firewall_command,
    )
    print(f"Hub Name:   {info['hub_name']}")
    print(f"Server URL: {info['base_url']}")
    print(f"LAN URL:    http://{info['host']}:{info['port']}")
    print(f"6-Digit PIN:{' '}{info['pin']}")
    print(f"Auth Token: {info['token']}")
    print(f"QR Payload: {info['qr_payload']}")
    return info


def _is_parent_alive(parent_pid: int) -> bool:
    if parent_pid <= 0:
        return False
    if sys.platform == "win32":
        try:
            import ctypes

            SYNCHRONIZE = 0x00100000
            WAIT_TIMEOUT = 0x00000102
            handle = ctypes.windll.kernel32.OpenProcess(SYNCHRONIZE, False, parent_pid)
            if not handle:
                return False
            try:
                return ctypes.windll.kernel32.WaitForSingleObject(handle, 0) == WAIT_TIMEOUT
            finally:
                ctypes.windll.kernel32.CloseHandle(handle)
        except Exception:
            return True
    try:
        if os.getppid() == 1:
            return False
        os.kill(parent_pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def _start_parent_watchdog(parent_pid: int) -> None:
    def _watch() -> None:
        while True:
            time.sleep(1.5)
            if not _is_parent_alive(parent_pid):
                try:
                    os.kill(os.getpid(), signal.SIGTERM)
                except OSError:
                    os._exit(0)
                time.sleep(4.0)
                os._exit(0)

    threading.Thread(
        target=_watch,
        name="valo-parent-watchdog",
        daemon=True,
    ).start()


def _detect_default_ui_dist() -> Path | None:
    env_ui = os.environ.get("VALO_UNIVR_UI_DIST")
    if env_ui:
        candidate = Path(env_ui).expanduser()
        if (candidate / "index.html").is_file():
            return candidate
    repo_candidate = Path(__file__).resolve().parents[3] / "ui" / "dist"
    if (repo_candidate / "index.html").is_file():
        return repo_candidate
    return None


def cli(argv: Sequence[str] | None = None) -> None:
    raw_args = list(argv) if argv is not None else sys.argv[1:]
    if raw_args and raw_args[0] == "pair-info":
        pair_parser = argparse.ArgumentParser(
            prog="valo-hub pair-info",
            description="Display (or rotate) the Valo Univr server URL, 6-digit PIN, token, and QR payload",
        )
        pair_parser.add_argument("--public-url", default=None, help="Explicit public/Tailscale base URL")
        pair_parser.add_argument("--port", type=int, default=None, help="Hub port override")
        pair_parser.add_argument("--rotate-pin", action="store_true", help="Generate a new 6-digit PIN")
        pair_parser.add_argument("--rotate-token", action="store_true", help="Generate a new auth token (logs out existing clients)")
        pair_args = pair_parser.parse_args(raw_args[1:])
        run_pair_info_command(
            public_url=pair_args.public_url,
            port=pair_args.port,
            rotate_pin=pair_args.rotate_pin,
            rotate_token=pair_args.rotate_token,
        )
        return

    serve_args = raw_args[1:] if raw_args and raw_args[0] == "serve" else raw_args
    parser = argparse.ArgumentParser(description="Run the Valo Univr Hub server")
    parser.add_argument("--host", default=os.environ.get("VALO_UNIVR_HOST", "0.0.0.0"), help="Bind host (default: 0.0.0.0)")
    parser.add_argument("--port", type=int, default=None, help="Bind port (default: hub_port setting)")
    parser.add_argument("--no-mdns", action="store_true", help="Disable mDNS advertisement")
    parser.add_argument(
        "--server-mode",
        action="store_true",
        default=_env_bool("VALO_UNIVR_SERVER_MODE", False),
        help="Require token/cookie auth on all requests (including loopback/reverse proxy) and serve UI",
    )
    parser.add_argument(
        "--public-url",
        default=os.environ.get("VALO_UNIVR_PUBLIC_URL"),
        help="Canonical server URL (e.g. https://valo-pi.tailnet.ts.net) for QR pairing",
    )
    parser.add_argument(
        "--ui-dist",
        default=os.environ.get("VALO_UNIVR_UI_DIST"),
        help="Directory containing built React UI assets (index.html)",
    )
    parser.add_argument(
        "--import-dir",
        default=os.environ.get("VALO_UNIVR_IMPORT_DIR"),
        help="Optional directory allowed for /api/ingest/local in server mode",
    )
    parser.add_argument(
        "--parent-pid",
        type=int,
        default=None,
        help="Auto-exit if the parent launcher process dies",
    )
    args = parser.parse_args(serve_args)

    if args.parent_pid is not None and args.parent_pid > 0:
        _start_parent_watchdog(args.parent_pid)

    ui_dist_path: Path | None = Path(args.ui_dist).expanduser() if args.ui_dist else None
    if ui_dist_path is None and args.server_mode:
        ui_dist_path = _detect_default_ui_dist()

    app = create_app(
        enable_mdns=not args.no_mdns,
        server_mode=args.server_mode,
        public_url=args.public_url,
        ui_dist=ui_dist_path,
        import_dir=args.import_dir,
    )
    env_port = os.environ.get("VALO_UNIVR_PORT")
    if args.port is not None:
        port = args.port
    elif env_port:
        port = int(env_port)
    else:
        port = int(app.state.repo.get_settings().get("hub_port", "8742"))

    app.state.hub_port = port
    uvicorn.run(app, host=args.host, port=port)
