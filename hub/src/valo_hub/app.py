from __future__ import annotations

import argparse
import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
import os
import signal
import socket
import sys
import threading
import time
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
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
        "mobile_quality": raw.get("mobile_quality", "720p_mobile"),
        "pc_max_height": raw.get("pc_max_height", "1080"),
        "spoiler_shield_default": raw.get("spoiler_shield_default", "true").lower() == "true",
        "hide_duration_in_spoiler": raw.get("hide_duration_in_spoiler", "true").lower() == "true",
        "hub_port": int(raw.get("hub_port", "8742")),
    }


def create_app(
    data_paths: DataPaths | None = None,
    *,
    enable_mdns: bool = True,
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
    app.state.pin_rate_limiter = PinRateLimiter()
    app.state.broadcaster = None
    app.state.udp_responder = None
    app.state.hub_port = None

    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost",
            "https://localhost",
            "capacitor://localhost",
            "http://127.0.0.1",
        ],
        allow_origin_regex=r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$",
        allow_credentials=False,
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

    return app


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


def cli() -> None:
    parser = argparse.ArgumentParser(description="Run the Valo Univr PC Hub server")
    parser.add_argument("--host", default="0.0.0.0", help="Bind host (default: 0.0.0.0)")
    parser.add_argument("--port", type=int, default=None, help="Bind port (default: hub_port setting)")
    parser.add_argument("--no-mdns", action="store_true", help="Disable mDNS advertisement")
    parser.add_argument(
        "--parent-pid",
        type=int,
        default=None,
        help="Auto-exit if the parent launcher process dies",
    )
    args = parser.parse_args()

    if args.parent_pid is not None and args.parent_pid > 0:
        _start_parent_watchdog(args.parent_pid)

    app = create_app(enable_mdns=not args.no_mdns)
    env_port = os.environ.get("VALO_UNIVR_PORT")
    if args.port is not None:
        port = args.port
    elif env_port:
        port = int(env_port)
    else:
        port = int(app.state.repo.get_settings().get("hub_port", "8742"))

    app.state.hub_port = port
    uvicorn.run(app, host=args.host, port=port)
