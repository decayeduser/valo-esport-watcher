from __future__ import annotations

import asyncio
from dataclasses import dataclass
import json
import math
from pathlib import Path
import re
import shutil
import sys
from typing import Any

from valo_hub.models.urls import is_allowed_youtube_url, validate_youtube_url

_OFFICIAL_CHANNEL_EXACT = frozenset(
    {
        "vct",
        "valorant",
        "valorant champions tour",
        "valorant esports",
        "vct americas",
        "vct emea",
        "vct pacific",
        "vct china",
    }
)
_OFFICIAL_CHANNEL_PREFIXES = (
    "valorant champions tour",
    "valorant esports",
    "vct ",
)
_HIGHLIGHT_PENALTY_RE = re.compile(r"(?<!\w)(?:highlights?|teaser|trailer|shorts?)(?!\w)")
_HMS_RE = re.compile(r"^(\d{1,2}):(\d{2}):(\d{2})$")
_MS_RE = re.compile(r"^(\d{1,3}):(\d{2})$")
_STOP_WORDS = frozenset({"the", "of", "and", "vs", "in", "at", "to", "for", "a", "an"})


@dataclass(frozen=True, slots=True)
class YouTubeCandidate:
    video_id: str
    url: str
    title: str
    channel: str
    duration_sec: int | None
    score: float
    is_full_broadcast_warning: bool
    thumbnail_url: str | None = None


def resolve_tool_path(tool_name: str) -> str | None:
    if not tool_name or "/" in tool_name or "\\" in tool_name:
        return None
    exe_name = f"{tool_name}.exe" if sys.platform == "win32" else tool_name
    scripts_dir = "Scripts" if sys.platform == "win32" else "bin"

    candidates = [
        Path(sys.executable).parent / exe_name,
        Path(sys.prefix) / scripts_dir / exe_name,
    ]
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)

    return shutil.which(tool_name)


def _parse_timestamp_sec(raw: str) -> int:
    hms = _HMS_RE.fullmatch(raw)
    if hms:
        hours, minutes, seconds = int(hms.group(1)), int(hms.group(2)), int(hms.group(3))
        if minutes >= 60 or seconds >= 60:
            raise ValueError(f"Invalid timestamp in youtube_section: {raw!r}")
        return hours * 3600 + minutes * 60 + seconds

    ms = _MS_RE.fullmatch(raw)
    if ms:
        minutes, seconds = int(ms.group(1)), int(ms.group(2))
        if seconds >= 60:
            raise ValueError(f"Invalid timestamp in youtube_section: {raw!r}")
        return minutes * 60 + seconds

    raise ValueError(f"Invalid timestamp format in youtube_section: {raw!r}")


def validate_youtube_section(section: str | None) -> str | None:
    if section is None:
        return None
    if not isinstance(section, str):
        raise ValueError("youtube_section must be a string")
    cleaned = section.strip()
    if not cleaned:
        return None
    parts = cleaned.split("-")
    if len(parts) != 2:
        raise ValueError(f"youtube_section must be 'START-END' timestamps: {section!r}")
    start_raw, end_raw = parts[0].strip(), parts[1].strip()
    start_sec = _parse_timestamp_sec(start_raw)
    end_sec = _parse_timestamp_sec(end_raw)
    if end_sec <= start_sec:
        raise ValueError(f"youtube_section end must exceed start: {section!r}")
    return f"{start_raw}-{end_raw}"


def _extract_verified_video_id(entry: dict[str, Any]) -> str | None:
    raw_id = entry.get("id")
    raw_url = entry.get("url") or entry.get("webpage_url")

    url_video_id: str | None = None
    if raw_url is not None:
        if not isinstance(raw_url, str):
            return None
        try:
            url_video_id = validate_youtube_url(raw_url)
        except ValueError:
            return None

    id_video_id: str | None = None
    if raw_id is not None:
        if not isinstance(raw_id, str):
            return None
        try:
            id_video_id = validate_youtube_url(f"https://www.youtube.com/watch?v={raw_id.strip()}")
        except ValueError:
            return None

    if url_video_id is not None and id_video_id is not None and url_video_id != id_video_id:
        return None
    return url_video_id or id_video_id


def _parse_duration_sec(value: Any) -> int | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        if not math.isfinite(value) or value < 0:
            return None
        return int(round(value))
    return None


def _extract_thumbnail_url(entry: dict[str, Any]) -> str | None:
    thumb = entry.get("thumbnail")
    if isinstance(thumb, str) and thumb.startswith(("https://", "http://")):
        return thumb
    thumbnails = entry.get("thumbnails")
    if isinstance(thumbnails, list):
        for item in reversed(thumbnails):
            if isinstance(item, dict):
                url = item.get("url")
                if isinstance(url, str) and url.startswith(("https://", "http://")):
                    return url
    return None


def _contains_term(haystack: str, term: str) -> bool:
    needle = term.strip().lower()
    if not needle:
        return False
    return re.search(rf"(?<!\w){re.escape(needle)}(?!\w)", haystack) is not None


def _is_official_channel(channel: str) -> bool:
    normalized = " ".join(channel.lower().split())
    if not normalized:
        return False
    if normalized in _OFFICIAL_CHANNEL_EXACT:
        return True
    return normalized.startswith(_OFFICIAL_CHANNEL_PREFIXES)


def _tournament_match_ratio(haystack: str, tournament: str) -> float:
    tokens = [
        tok
        for tok in re.findall(r"[a-z0-9]+", tournament.lower())
        if len(tok) >= 2 and tok not in _STOP_WORDS
    ]
    if not tokens:
        return 0.0
    matched = sum(1 for tok in tokens if _contains_term(haystack, tok))
    return matched / len(tokens)


def rank_youtube_candidates(
    candidates: list[dict[str, Any]],
    *,
    team_a: str,
    team_b: str,
    map_name: str,
    map_number: int,
    tournament: str,
) -> list[YouTubeCandidate]:
    ranked: list[YouTubeCandidate] = []
    map_num_re = re.compile(rf"(?<!\w)(?:map|game|m)\s*{int(map_number)}(?!\d)")

    for entry in candidates:
        if not isinstance(entry, dict):
            continue
        video_id = _extract_verified_video_id(entry)
        if video_id is None:
            continue

        title = str(entry.get("title") or "").strip()
        channel = str(entry.get("channel") or entry.get("uploader") or "").strip()
        duration_sec = _parse_duration_sec(entry.get("duration"))
        is_full_broadcast = duration_sec is not None and duration_sec > 7200

        title_lower = title.lower()
        combined_lower = f"{title_lower} {channel.lower()}"

        score = 0.0
        if _contains_term(title_lower, team_a):
            score += 0.18
        if _contains_term(title_lower, team_b):
            score += 0.18
        if _contains_term(title_lower, map_name):
            score += 0.20
        if map_num_re.search(title_lower):
            score += 0.12
        score += 0.10 * _tournament_match_ratio(combined_lower, tournament)
        if _is_official_channel(channel):
            score += 0.12

        if duration_sec is not None:
            if 1200 <= duration_sec <= 7200:
                score += 0.15
            elif duration_sec > 7200:
                score -= 0.15
            elif 0 < duration_sec < 600:
                score -= 0.10

        if _HIGHLIGHT_PENALTY_RE.search(title_lower):
            score -= 0.08

        clamped = round(max(0.0, min(1.0, score)), 4)
        ranked.append(
            YouTubeCandidate(
                video_id=video_id,
                url=f"https://www.youtube.com/watch?v={video_id}",
                title=title,
                channel=channel,
                duration_sec=duration_sec,
                score=clamped,
                is_full_broadcast_warning=is_full_broadcast,
                thumbnail_url=_extract_thumbnail_url(entry),
            )
        )

    ranked.sort(
        key=lambda item: (
            -item.score,
            item.is_full_broadcast_warning,
            -(item.duration_sec or 0),
            item.video_id,
        )
    )
    return ranked


async def terminate_async_process(proc: asyncio.subprocess.Process | None) -> None:
    if proc is None:
        return
    if proc.returncode is None:
        try:
            proc.kill()
        except ProcessLookupError:
            pass
    try:
        await proc.wait()
    except ProcessLookupError:
        pass


async def search_youtube_candidates(
    query: str,
    *,
    limit: int = 8,
    timeout_sec: float = 30.0,
) -> list[dict[str, Any]]:
    cleaned = query.strip() if isinstance(query, str) else ""
    if not cleaned:
        raise ValueError("Search query must not be empty")
    if isinstance(limit, bool) or limit < 1 or limit > 25:
        raise ValueError(f"Search limit must be between 1 and 25, got {limit!r}")

    yt_dlp = resolve_tool_path("yt-dlp")
    if yt_dlp is None:
        raise RuntimeError("yt-dlp executable not found")

    proc: asyncio.subprocess.Process | None = None
    try:
        proc = await asyncio.create_subprocess_exec(
            yt_dlp,
            "--dump-json",
            "--flat-playlist",
            "--no-warnings",
            "--",
            f"ytsearch{limit}:{cleaned}",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout_bytes, stderr_bytes = await asyncio.wait_for(
            proc.communicate(), timeout=timeout_sec
        )
    except asyncio.TimeoutError as exc:
        await terminate_async_process(proc)
        raise RuntimeError(f"yt-dlp search timed out after {timeout_sec}s") from exc
    except BaseException:
        await terminate_async_process(proc)
        raise

    if proc.returncode != 0:
        err_text = stderr_bytes.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"yt-dlp search failed (exit {proc.returncode}): {err_text}")

    results: list[dict[str, Any]] = []
    for raw_line in stdout_bytes.decode("utf-8", errors="replace").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        try:
            payload = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(payload, dict):
            continue
        if _extract_verified_video_id(payload) is None:
            continue
        results.append(payload)

    return results


__all__ = [
    "YouTubeCandidate",
    "is_allowed_youtube_url",
    "rank_youtube_candidates",
    "resolve_tool_path",
    "search_youtube_candidates",
    "terminate_async_process",
    "validate_youtube_section",
    "validate_youtube_url",
]
