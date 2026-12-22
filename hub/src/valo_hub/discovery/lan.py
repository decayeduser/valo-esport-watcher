from __future__ import annotations

from collections import deque
from collections.abc import Callable
import json
import logging
from pathlib import Path
import platform
import re
import secrets
import shutil
import socket
import threading
import time
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from zeroconf import Error as ZeroconfError, NonUniqueNameException, ServiceInfo, Zeroconf

from valo_hub import __version__
from valo_hub.api.auth import (
    SESSION_COOKIE_NAME,
    derive_session_cookie,
    is_effective_local_request,
    is_https_request,
    is_loopback_client,
    is_request_authenticated,
    is_server_mode,
    require_lan_or_local_auth,
)

logger = logging.getLogger(__name__)

SERVICE_TYPE = "_valounivr._tcp.local."
DISCOVERY_UDP_PORT = 8743
DISCOVERY_MAGIC = b"VALO_UNIVR_DISCOVER"

router = APIRouter(prefix="/api/pair", tags=["pairing"])


class PinPairRequest(BaseModel):
    pin: str = Field(default="", max_length=32)


def detect_lan_ip() -> str:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        # Query default internet route first so Wi-Fi/Ethernet LAN takes priority
        # over virtual bridges or 10.x.x.x tunnels; fall back for offline LANs.
        for target in (
            ("8.8.8.8", 80),
            ("1.1.1.1", 80),
            ("192.168.1.1", 80),
            ("10.255.255.255", 1),
        ):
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


def detect_firewall_info(port: int) -> tuple[bool | None, str]:
    safe_port = int(port)
    system = platform.system().lower()
    if system == "windows":
        cmd = (
            'netsh advfirewall firewall add rule name="Valo Univr Hub" '
            f"dir=in action=allow protocol=TCP localport={safe_port} && "
            'netsh advfirewall firewall add rule name="Valo Univr Discovery" '
            f"dir=in action=allow protocol=UDP localport={DISCOVERY_UDP_PORT}"
        )
        return None, cmd

    if system == "linux":
        ufw_conf = Path("/etc/ufw/ufw.conf")
        ufw_active: bool | None = None
        if ufw_conf.is_file():
            try:
                content = ufw_conf.read_text(encoding="utf-8", errors="ignore")
                for line in content.splitlines():
                    stripped = line.strip()
                    if stripped.startswith("ENABLED="):
                        ufw_active = stripped.split("=", 1)[1].strip().lower() == "yes"
                        break
            except OSError:
                ufw_active = None

        if ufw_active is True:
            return (
                True,
                f"sudo ufw allow {safe_port}/tcp && sudo ufw allow {DISCOVERY_UDP_PORT}/udp",
            )

        if Path("/run/firewalld").exists():
            return (
                True,
                f"sudo firewall-cmd --add-port={safe_port}/tcp --add-port={DISCOVERY_UDP_PORT}/udp --permanent && sudo firewall-cmd --reload",
            )

        if ufw_active is False:
            return (
                False,
                f"sudo ufw allow {safe_port}/tcp && sudo ufw allow {DISCOVERY_UDP_PORT}/udp",
            )

        if shutil.which("ufw"):
            return (
                None,
                f"sudo ufw allow {safe_port}/tcp && sudo ufw allow {DISCOVERY_UDP_PORT}/udp",
            )
        if shutil.which("firewall-cmd"):
            return (
                None,
                f"sudo firewall-cmd --add-port={safe_port}/tcp --add-port={DISCOVERY_UDP_PORT}/udp --permanent && sudo firewall-cmd --reload",
            )
        return (
            None,
            f"sudo ufw allow {safe_port}/tcp && sudo ufw allow {DISCOVERY_UDP_PORT}/udp",
        )

    return None, f"Allow inbound TCP port {safe_port} and UDP port {DISCOVERY_UDP_PORT}"


def _sanitize_dns_label(raw: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9-]+", "-", raw.strip()).strip("-")
    return (cleaned[:48] or "valo-univr-hub").strip("-") or "valo-univr-hub"


class MdnsBroadcaster:
    def __init__(
        self,
        port: int,
        hub_name: str,
        *,
        refresh_interval_sec: float = 5.0,
    ) -> None:
        self.port = int(port)
        self.hub_name = hub_name
        self.refresh_interval_sec = max(0.05, float(refresh_interval_sec))
        self._zeroconf: Zeroconf | None = None
        self._info: ServiceInfo | None = None
        self._registered_ip: str | None = None
        self._stop_event = threading.Event()
        self._monitor_thread: threading.Thread | None = None
        self._lock = threading.Lock()

    def _register_for_ip_locked(self, ip: str) -> None:
        zc: Zeroconf | None = None
        try:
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
            try:
                try:
                    zc.register_service(info, allow_name_change=True)
                except TypeError:
                    zc.register_service(info)
            except NonUniqueNameException:
                unique_label = _sanitize_dns_label(f"{label}-{self.port}")
                info = ServiceInfo(
                    type_=SERVICE_TYPE,
                    name=f"{unique_label}.{SERVICE_TYPE}",
                    addresses=[socket.inet_aton(ip)],
                    port=self.port,
                    properties={
                        "name": self.hub_name,
                        "version": __version__,
                        "api": "/api/health",
                    },
                    server=f"{unique_label}.local.",
                )
                try:
                    zc.register_service(info, allow_name_change=True)
                except TypeError:
                    zc.register_service(info)
            self._zeroconf = zc
            self._info = info
            self._registered_ip = ip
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
            self._registered_ip = None

    def _teardown_locked(self) -> tuple[Zeroconf | None, ServiceInfo | None]:
        zc = self._zeroconf
        info = self._info
        self._zeroconf = None
        self._info = None
        self._registered_ip = None
        return zc, info

    @staticmethod
    def _close_zeroconf(zc: Zeroconf | None, info: ServiceInfo | None) -> None:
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

    def refresh_if_ip_changed(self) -> bool:
        current_ip = detect_lan_ip()
        old_zc: Zeroconf | None = None
        old_info: ServiceInfo | None = None
        with self._lock:
            if self._stop_event.is_set():
                return False
            if self._zeroconf is not None and self._registered_ip == current_ip:
                return False
            old_zc, old_info = self._teardown_locked()
        self._close_zeroconf(old_zc, old_info)
        with self._lock:
            if self._stop_event.is_set():
                return False
            self._register_for_ip_locked(current_ip)
            return self._zeroconf is not None

    def _monitor_loop(self) -> None:
        while not self._stop_event.wait(self.refresh_interval_sec):
            try:
                self.refresh_if_ip_changed()
            except Exception as exc:
                logger.warning("mDNS refresh check failed: %s", exc)

    def start(self) -> None:
        with self._lock:
            if self._zeroconf is not None:
                return
            self._stop_event.clear()
            ip = detect_lan_ip()
            self._register_for_ip_locked(ip)
            if self._monitor_thread is None or not self._monitor_thread.is_alive():
                thread = threading.Thread(
                    target=self._monitor_loop,
                    name="valo-mdns-monitor",
                    daemon=True,
                )
                self._monitor_thread = thread
                thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        with self._lock:
            zc, info = self._teardown_locked()
            thread = self._monitor_thread
            self._monitor_thread = None
        self._close_zeroconf(zc, info)
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=1.0)


class LanDiscoveryResponder:
    """Lightweight UDP broadcast responder so Android finds the Hub even when mDNS multicast fails."""

    def __init__(
        self,
        hub_port: int,
        hub_name: str,
        *,
        listen_port: int = DISCOVERY_UDP_PORT,
        ip_provider: Callable[[], str] = detect_lan_ip,
    ) -> None:
        self.hub_port = int(hub_port)
        self.hub_name = hub_name
        self.listen_port = int(listen_port)
        self._ip_provider = ip_provider
        self._sock: socket.socket | None = None
        self._thread: threading.Thread | None = None
        self._stop_event = threading.Event()
        self._lock = threading.Lock()
        self.bound_port: int | None = None

    def start(self) -> None:
        with self._lock:
            if self._sock is not None:
                return
            self._stop_event.clear()
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            try:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                if hasattr(socket, "SO_REUSEPORT"):
                    try:
                        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
                    except OSError:
                        pass
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
                sock.bind(("0.0.0.0", self.listen_port))
                sock.settimeout(0.5)
                self._sock = sock
                self.bound_port = int(sock.getsockname()[1])
                thread = threading.Thread(
                    target=self._serve_loop,
                    args=(sock,),
                    name="valo-udp-discovery",
                    daemon=True,
                )
                self._thread = thread
                thread.start()
                logger.info(
                    "UDP LAN discovery listening on 0.0.0.0:%d for hub port %d",
                    self.bound_port,
                    self.hub_port,
                )
            except OSError as exc:
                logger.warning("UDP LAN discovery disabled: %s", exc)
                try:
                    sock.close()
                except OSError:
                    pass
                self._sock = None
                self.bound_port = None

    def _serve_loop(self, sock: socket.socket) -> None:
        while not self._stop_event.is_set():
            try:
                data, addr = sock.recvfrom(1024)
            except socket.timeout:
                continue
            except OSError:
                break
            if not data or not data.strip().startswith(DISCOVERY_MAGIC):
                continue
            payload = json.dumps(
                {
                    "app": "valo-univr",
                    "name": self.hub_name,
                    "host": self._ip_provider(),
                    "port": self.hub_port,
                    "version": __version__,
                },
                separators=(",", ":"),
            ).encode("utf-8")
            try:
                sock.sendto(payload, addr)
            except OSError:
                continue

    def stop(self) -> None:
        self._stop_event.set()
        with self._lock:
            sock = self._sock
            thread = self._thread
            self._sock = None
            self._thread = None
            self.bound_port = None
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=1.0)


def _normalize_public_url(raw: str | None) -> str | None:
    if not raw or not isinstance(raw, str):
        return None
    cleaned = raw.strip().rstrip("/")
    if not cleaned:
        return None
    if cleaned.startswith(("http://", "https://")):
        return cleaned
    return None


def _resolve_pair_base_url(request: Request, host: str, port: int) -> str:
    explicit = _normalize_public_url(getattr(request.app.state, "public_url", None))
    if explicit is not None:
        return explicit

    forwarded_host = (request.headers.get("x-forwarded-host") or "").split(",")[0].strip()
    forwarded_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    if forwarded_host and forwarded_proto in ("http", "https"):
        return f"{forwarded_proto}://{forwarded_host}".rstrip("/")

    req_host = (request.headers.get("host") or "").strip()
    if req_host and is_https_request(request):
        return f"https://{req_host}".rstrip("/")

    return f"http://{host}:{int(port)}"


def build_pair_info(
    host: str,
    port: int,
    token: str,
    pin: str,
    hub_name: str,
    *,
    base_url: str | None = None,
    firewall_active: bool | None = None,
    firewall_command: str | None = None,
) -> dict[str, Any]:
    resolved_base_url = _normalize_public_url(base_url) or f"http://{host}:{int(port)}"
    qr_payload = json.dumps(
        {
            "base_url": resolved_base_url,
            "host": host,
            "port": int(port),
            "token": token,
            "name": hub_name,
        },
        separators=(",", ":"),
        sort_keys=True,
    )
    info: dict[str, Any] = {
        "base_url": resolved_base_url,
        "host": host,
        "port": int(port),
        "token": token,
        "pin": pin,
        "hub_name": hub_name,
        "qr_payload": qr_payload,
    }
    if firewall_command is not None:
        info["firewall_active"] = firewall_active
        info["firewall_command"] = firewall_command
    return info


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


@router.get("/status")
async def get_pair_status(request: Request) -> dict[str, Any]:
    effective_local = is_effective_local_request(request)
    return {
        "auth_required": not effective_local,
        "authenticated": is_request_authenticated(request, allow_media_query_token=False),
        "hub_name": socket.gethostname(),
        "server_mode": is_server_mode(request),
        "version": __version__,
    }


@router.get("/info", dependencies=[Depends(require_lan_or_local_auth)])
async def get_pair_info(request: Request) -> dict[str, Any]:
    settings = request.app.state.repo.get_settings()
    port = getattr(request.app.state, "hub_port", None) or int(
        settings.get("hub_port", "8742")
    )
    host = detect_lan_ip()
    hub_name = socket.gethostname()
    base_url = _resolve_pair_base_url(request, host, port)
    firewall_active, firewall_command = detect_firewall_info(port)
    return build_pair_info(
        host=host,
        port=port,
        token=settings.get("pair_token", ""),
        pin=settings.get("pair_pin", ""),
        hub_name=hub_name,
        base_url=base_url,
        firewall_active=firewall_active,
        firewall_command=firewall_command,
    )


@router.post("/pin")
async def pair_with_pin(
    payload: PinPairRequest,
    request: Request,
    response: Response,
) -> dict[str, Any]:
    client_ip = request.client.host if request.client and request.client.host else "unknown"
    rate_limit_key = client_ip
    if is_loopback_client(client_ip):
        forwarded_parts = [
            part.strip()
            for part in (request.headers.get("x-forwarded-for") or "").split(",")
            if part.strip()
        ]
        if forwarded_parts:
            rate_limit_key = forwarded_parts[-1]
    limiter: PinRateLimiter = request.app.state.pin_rate_limiter
    if not limiter.allow(rate_limit_key):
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

    token = settings.get("pair_token", "")
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=derive_session_cookie(token),
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
        path="/",
        max_age=365 * 24 * 60 * 60,
    )

    return {
        "token": token,
        "hub_name": socket.gethostname(),
    }


@router.post("/logout")
async def logout_pair_session(response: Response) -> dict[str, Any]:
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return {"ok": True}
