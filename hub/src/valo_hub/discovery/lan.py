from __future__ import annotations

from collections import deque
from collections.abc import Callable
import json
import logging
import re
import secrets
import socket
import threading
import time
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from zeroconf import Error as ZeroconfError, ServiceInfo, Zeroconf

from valo_hub import __version__
from valo_hub.api.auth import require_loopback_only

logger = logging.getLogger(__name__)

SERVICE_TYPE = "_valounivr._tcp.local."

router = APIRouter(prefix="/api/pair", tags=["pairing"])


class PinPairRequest(BaseModel):
    pin: str = Field(default="", max_length=32)


def detect_lan_ip() -> str:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        for target in (("10.255.255.255", 1), ("8.8.8.8", 80)):
            try:
                sock.connect(target)
                ip = sock.getsockname()[0]
                if ip and not ip.startswith("127."):
                    return ip
            except OSError:
                continue
        return "127.0.0.1"
    finally:
        sock.close()


def _sanitize_dns_label(raw: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9-]+", "-", raw.strip()).strip("-")
    return (cleaned[:48] or "valo-univr-hub").strip("-") or "valo-univr-hub"


class MdnsBroadcaster:
    def __init__(self, port: int, hub_name: str) -> None:
        self.port = int(port)
        self.hub_name = hub_name
        self._zeroconf: Zeroconf | None = None
        self._info: ServiceInfo | None = None
        self._lock = threading.Lock()

    def start(self) -> None:
        with self._lock:
            if self._zeroconf is not None:
                return
            zc: Zeroconf | None = None
            try:
                ip = detect_lan_ip()
                label = _sanitize_dns_label(self.hub_name)
                info = ServiceInfo(
                    type_=SERVICE_TYPE,
                    name=f"{label}.{SERVICE_TYPE}",
                    addresses=[socket.inet_aton(ip)],
                    port=self.port,
                    properties={
                        "name": self.hub_name,
                        "version": __version__,
                        "api": "/api/health",
                    },
                    server=f"{label}.local.",
                )
                zc = Zeroconf()
                zc.register_service(info)
                self._zeroconf = zc
                self._info = info
                logger.info(
                    "Registered mDNS service %s at %s:%d",
                    info.name,
                    ip,
                    self.port,
                )
            except (OSError, RuntimeError, ZeroconfError) as exc:
                logger.warning("mDNS advertisement disabled (registration failed): %s", exc)
                if zc is not None:
                    try:
                        zc.close()
                    except (OSError, RuntimeError, ZeroconfError):
                        pass
                self._zeroconf = None
                self._info = None

    def stop(self) -> None:
        with self._lock:
            zc = self._zeroconf
            info = self._info
            self._zeroconf = None
            self._info = None
        if zc is None:
            return
        try:
            if info is not None:
                zc.unregister_service(info)
        except (OSError, RuntimeError, ZeroconfError) as exc:
            logger.warning("mDNS unregistration warning: %s", exc)
        finally:
            try:
                zc.close()
            except (OSError, RuntimeError, ZeroconfError) as exc:
                logger.warning("mDNS close warning: %s", exc)


def build_pair_info(
    host: str,
    port: int,
    token: str,
    pin: str,
    hub_name: str,
) -> dict[str, Any]:
    qr_payload = json.dumps(
        {"host": host, "port": int(port), "token": token, "name": hub_name},
        separators=(",", ":"),
        sort_keys=True,
    )
    return {
        "host": host,
        "port": int(port),
        "token": token,
        "pin": pin,
        "hub_name": hub_name,
        "qr_payload": qr_payload,
    }


class PinRateLimiter:
    def __init__(
        self,
        max_attempts: int = 5,
        window_sec: float = 60.0,
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.max_attempts = int(max_attempts)
        self.window_sec = float(window_sec)
        self._clock = clock
        self._attempts: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def allow(self, client_ip: str) -> bool:
        with self._lock:
            now = self._clock()
            cutoff = now - self.window_sec
            bucket = self._attempts.get(client_ip)
            if bucket is None:
                bucket = deque()
                self._attempts[client_ip] = bucket
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= self.max_attempts:
                return False
            bucket.append(now)
            if len(self._attempts) > 1024:
                stale_keys = [
                    key for key, q in self._attempts.items() if not q or q[-1] <= cutoff
                ]
                for key in stale_keys:
                    del self._attempts[key]
            return True


@router.get("/info", dependencies=[Depends(require_loopback_only)])
async def get_pair_info(request: Request) -> dict[str, Any]:
    settings = request.app.state.repo.get_settings()
    port = getattr(request.app.state, "hub_port", None) or int(
        settings.get("hub_port", "8742")
    )
    host = detect_lan_ip()
    hub_name = socket.gethostname()
    return build_pair_info(
        host=host,
        port=port,
        token=settings.get("pair_token", ""),
        pin=settings.get("pair_pin", ""),
        hub_name=hub_name,
    )


@router.post("/pin")
async def pair_with_pin(
    payload: PinPairRequest,
    request: Request,
) -> dict[str, Any]:
    client_ip = request.client.host if request.client and request.client.host else "unknown"
    limiter: PinRateLimiter = request.app.state.pin_rate_limiter
    if not limiter.allow(client_ip):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many pairing attempts. Try again later.",
        )

    settings = request.app.state.repo.get_settings()
    provided_pin = payload.pin.strip()
    expected_pin = settings.get("pair_pin", "")
    if (
        not provided_pin
        or not expected_pin
        or not secrets.compare_digest(
            provided_pin.encode("utf-8"), expected_pin.encode("utf-8")
        )
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid pairing PIN",
        )

    return {
        "token": settings.get("pair_token", ""),
        "hub_name": socket.gethostname(),
    }
