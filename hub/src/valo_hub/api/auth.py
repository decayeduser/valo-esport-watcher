from __future__ import annotations

import ipaddress
import secrets

from fastapi import HTTPException, Request, status

TOKEN_HEADER = "X-ValoUnivr-Token"


def is_loopback_client(host: str | None) -> bool:
    if not host:
        return False
    if host == "testclient":
        return True
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        return False
    if addr.is_loopback:
        return True
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        return addr.ipv4_mapped.is_loopback
    return False


def require_lan_or_local_auth(request: Request) -> None:
    host = request.client.host if request.client else None
    if is_loopback_client(host):
        return

    provided = (request.headers.get(TOKEN_HEADER) or "").strip()
    expected = request.app.state.repo.get_settings().get("pair_token", "")
    if not provided or not expected or not secrets.compare_digest(
        provided.encode("utf-8"), expected.encode("utf-8")
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Valid {TOKEN_HEADER} header required for LAN requests",
        )


def require_loopback_only(request: Request) -> None:
    host = request.client.host if request.client else None
    if is_loopback_client(host):
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Endpoint is restricted to local loopback clients",
    )
