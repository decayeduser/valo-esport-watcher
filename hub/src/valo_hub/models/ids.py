from __future__ import annotations

from collections.abc import Callable
from datetime import datetime, timezone
import re
import secrets

_VIDEO_ID_RE = re.compile(r"^[0-9]{12}$")


def generate_video_id(
    now_utc: datetime | None = None,
    rng: Callable[[int], int] = secrets.randbelow,
) -> str:
    if now_utc is None:
        ts = datetime.now(timezone.utc)
    elif now_utc.tzinfo is None:
        ts = now_utc.replace(tzinfo=timezone.utc)
    else:
        ts = now_utc.astimezone(timezone.utc)

    suffix = rng(10000)
    if not (0 <= suffix < 10000):
        raise ValueError(f"Random suffix must be in [0, 9999], got {suffix!r}")

    return f"{ts:%y%m%d%H}{suffix:04d}"


def is_valid_video_id(value: str) -> bool:
    return isinstance(value, str) and bool(_VIDEO_ID_RE.fullmatch(value))
