from __future__ import annotations

import re
from urllib.parse import SplitResult, parse_qs, urlsplit

ALLOWED_YOUTUBE_HOSTS = frozenset(
    {"youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"}
)
ALLOWED_VLR_HOSTS = frozenset({"vlr.gg", "www.vlr.gg"})
_ALLOWED_SCHEMES = frozenset({"http", "https"})
_ALLOWED_PORTS = frozenset({None, 80, 443})
_YOUTUBE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
_YOUTUBE_PATH_PREFIXES = frozenset({"live", "embed", "shorts"})


def _parse_strict_http_url(url: str, allowed_hosts: frozenset[str], label: str) -> tuple[str, SplitResult, str]:
    if not isinstance(url, str):
        raise ValueError(f"{label} URL must be a string")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in url):
        raise ValueError(f"{label} URL contains control characters")

    cleaned = url.strip(" ")
    if not cleaned or " " in cleaned:
        raise ValueError(f"{label} URL is empty or contains whitespace")

    parsed = urlsplit(cleaned)
    if parsed.scheme.lower() not in _ALLOWED_SCHEMES:
        raise ValueError(f"{label} URL scheme must be http or https")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError(f"{label} URL must not include userinfo credentials")

    host = (parsed.hostname or "").lower()
    if host not in allowed_hosts:
        raise ValueError(f"Disallowed {label} host: {host!r}")

    port = parsed.port
    if port not in _ALLOWED_PORTS:
        raise ValueError(f"Disallowed {label} port: {port!r}")

    return cleaned, parsed, host


def validate_youtube_url(url: str) -> str:
    _, parsed, host = _parse_strict_http_url(url, ALLOWED_YOUTUBE_HOSTS, "YouTube")
    segments = [segment for segment in parsed.path.split("/") if segment]

    if host == "youtu.be":
        if len(segments) != 1:
            raise ValueError("Invalid youtu.be video path")
        video_id = segments[0]
    elif parsed.path == "/watch":
        values = parse_qs(parsed.query, keep_blank_values=False).get("v", [])
        if len(values) != 1:
            raise ValueError("YouTube /watch URL must contain exactly one v parameter")
        video_id = values[0]
    elif len(segments) == 2 and segments[0] in _YOUTUBE_PATH_PREFIXES:
        video_id = segments[1]
    else:
        raise ValueError("Unsupported YouTube URL path")

    if not _YOUTUBE_ID_RE.fullmatch(video_id):
        raise ValueError(f"Invalid YouTube video ID: {video_id!r}")

    return video_id


def is_allowed_youtube_url(url: str) -> bool:
    try:
        validate_youtube_url(url)
    except ValueError:
        return False
    return True


def validate_vlr_url(url: str) -> str:
    cleaned, _, _ = _parse_strict_http_url(url, ALLOWED_VLR_HOSTS, "VLR.gg")
    return cleaned
