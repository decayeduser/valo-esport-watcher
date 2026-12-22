from __future__ import annotations

import hashlib
import hmac
import ipaddress
import secrets

from fastapi import HTTPException, Request, status

TOKEN_HEADER = "X-ValoUnivr-Token"
SESSION_COOKIE_NAME = "valo_univr_session"
_SESSION_HMAC_MESSAGE = b"valo-univr-session-v1"
_PROXY_HEADERS = (
    "x-forwarded-for",
    "forwarded",
    "tailscale-user-login",
    "x-real-ip",
)


def derive_session_cookie(pair_token: str) -> str:
    return hmac.new(
        pair_token.encode("utf-8"),
        _SESSION_HMAC_MESSAGE,
        hashlib.sha256,
    ).hexdigest()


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


def is_proxied_request(request: Request) -> bool:
    for header in _PROXY_HEADERS:
        if request.headers.get(header):
            return True
    return False


def is_server_mode(request: Request) -> bool:
    return bool(getattr(request.app.state, "server_mode", False))


def is_effective_local_request(request: Request) -> bool:
    if is_server_mode(request) or is_proxied_request(request):
        return False
    host = request.client.host if request.client else None
    return is_loopback_client(host)


def is_https_request(request: Request) -> bool:
    forwarded_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    if forwarded_proto == "https":
        return True
    return request.url.scheme.lower() == "https"


def _has_valid_credentials(
    request: Request,
    *,
    allow_media_query_token: bool = False,
) -> bool:
    expected = request.app.state.repo.get_settings().get("pair_token", "")
    if not expected:
        return False
    expected_bytes = expected.encode("utf-8")

    # 1. Explicit header token
    header_token = (request.headers.get(TOKEN_HEADER) or "").strip()
    if header_token and secrets.compare_digest(header_token.encode("utf-8"), expected_bytes):
        return True

    # 2. HMAC-derived HttpOnly session cookie (invalidated automatically when pair_token rotates)
    cookie_val = (request.cookies.get(SESSION_COOKIE_NAME) or "").strip()
    if cookie_val:
        expected_cookie = derive_session_cookie(expected)
        if secrets.compare_digest(cookie_val.encode("utf-8"), expected_cookie.encode("utf-8")):
            return True

    # 3. Query param token strictly scoped to GET /api/media/*
    if allow_media_query_token and request.method.upper() == "GET":
        query_token = (request.query_params.get("token") or "").strip()
        if query_token and secrets.compare_digest(query_token.encode("utf-8"), expected_bytes):
            return True

    return False


def is_request_authenticated(
    request: Request,
    *,
    allow_media_query_token: bool = False,
) -> bool:
    if is_effective_local_request(request):
        return True
    return _has_valid_credentials(
        request,
        allow_media_query_token=allow_media_query_token,
    )


def require_lan_or_local_auth(request: Request) -> None:
    if is_request_authenticated(request, allow_media_query_token=False):
        return
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=f"Valid {TOKEN_HEADER} header or session cookie required",
    )


def require_media_auth(request: Request) -> None:
    if is_request_authenticated(request, allow_media_query_token=True):
        return
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=f"Valid {TOKEN_HEADER} header, session cookie, or media token required",
    )


def require_loopback_only(request: Request) -> None:
    if is_effective_local_request(request):
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Endpoint is restricted to local loopback clients",
    )
