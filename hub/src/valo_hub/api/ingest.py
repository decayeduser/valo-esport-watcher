from __future__ import annotations

import asyncio
from dataclasses import asdict
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
import httpx
from pydantic import BaseModel, Field

from valo_hub.api.auth import (
    is_effective_local_request,
    is_server_mode,
    require_lan_or_local_auth,
)
from valo_hub.db.repository import HubRepository
from valo_hub.downloader.worker import DownloadWorker
from valo_hub.downloader.youtube import (
    YouTubeCandidate,
    rank_youtube_candidates,
    search_youtube_candidates,
    validate_youtube_section,
)
from valo_hub.models.schemas import PlayerStatItem, SeriesFormat
from valo_hub.models.urls import (
    is_allowed_youtube_url,
    validate_vlr_url,
    validate_youtube_url,
)
from valo_hub.scraper.vlr import ScrapedMap, ScrapedSeries, fetch_vlr_match, search_vlr

router = APIRouter(
    prefix="/api/ingest",
    tags=["ingest"],
    dependencies=[Depends(require_lan_or_local_auth)],
)

_BLIND_MIN_CONFIDENCE = 0.70
_BLIND_MIN_DURATION_SEC = 1200  # 20 minutes
_BLIND_MAX_DURATION_SEC = 7200  # 120 minutes
_FORMAT_SLOTS = {"BO1": 1, "BO3": 3, "BO5": 5}


class VlrUrlRequest(BaseModel):
    vlr_url: str = Field(min_length=1)
    spoiler_shield: bool | None = None


class BlindStartRequest(BaseModel):
    vlr_url: str = Field(min_length=1)


class CommitMapPayload(BaseModel):
    map_number: int = Field(ge=1, le=5)
    map_name: str = Field(min_length=1)
    team_a_score: int = Field(default=0, ge=0)
    team_b_score: int = Field(default=0, ge=0)
    team_a_atk_score: int | None = None
    team_a_def_score: int | None = None
    team_b_atk_score: int | None = None
    team_b_def_score: int | None = None
    youtube_url: str = Field(min_length=1)
    youtube_section: str | None = None
    player_stats: list[PlayerStatItem] = Field(default_factory=list)


class CommitSeriesPayload(BaseModel):
    vlr_match_id: str | None = None
    vlr_url: str | None = None
    title: str = Field(min_length=1)
    tournament: str = Field(min_length=1)
    stage: str | None = None
    match_date: str = Field(min_length=1)
    format: SeriesFormat
    team_a_name: str = Field(min_length=1)
    team_a_tag: str = Field(min_length=1)
    team_b_name: str = Field(min_length=1)
    team_b_tag: str = Field(min_length=1)
    team_a_series_score: int = Field(default=0, ge=0)
    team_b_series_score: int = Field(default=0, ge=0)
    veto_text: str | None = None
    maps: list[CommitMapPayload] = Field(min_length=1)


class LocalImportPayload(BaseModel):
    source_path: str = Field(min_length=1)
    series_id: str | None = None
    vlr_match_id: str | None = None
    vlr_url: str | None = None
    title: str = Field(min_length=1)
    tournament: str = Field(min_length=1)
    stage: str | None = None
    match_date: str = Field(min_length=1)
    format: SeriesFormat = "BO1"
    team_a_name: str = Field(min_length=1)
    team_a_tag: str = Field(min_length=1)
    team_b_name: str = Field(min_length=1)
    team_b_tag: str = Field(min_length=1)
    team_a_series_score: int = Field(default=0, ge=0)
    team_b_series_score: int = Field(default=0, ge=0)
    veto_text: str | None = None
    map_number: int = Field(default=1, ge=1, le=5)
    map_name: str = Field(min_length=1)
    map_title: str | None = None
    team_a_score: int = Field(default=0, ge=0)
    team_b_score: int = Field(default=0, ge=0)
    team_a_atk_score: int | None = None
    team_a_def_score: int | None = None
    team_b_atk_score: int | None = None
    team_b_def_score: int | None = None
    player_stats: list[PlayerStatItem] = Field(default_factory=list)


def _get_repo(request: Request) -> HubRepository:
    return request.app.state.repo


def _get_worker(request: Request) -> DownloadWorker:
    return request.app.state.worker


def _resolve_spoiler_shield(repo: HubRepository, explicit: bool | None) -> bool:
    if explicit is not None:
        return explicit
    return repo.get_settings().get("spoiler_shield_default", "true").lower() == "true"


def _build_search_query(scraped: ScrapedSeries, scraped_map: ScrapedMap) -> str:
    parts = [
        scraped.team_a_name,
        "vs",
        scraped.team_b_name,
        scraped_map.map_name,
        f"Map {scraped_map.map_number}",
        scraped.tournament,
        "Valorant",
    ]
    return " ".join(p for p in parts if p)


def _is_high_confidence_candidate(candidate: YouTubeCandidate | None) -> bool:
    if candidate is None:
        return False
    if candidate.score < _BLIND_MIN_CONFIDENCE:
        return False
    if candidate.is_full_broadcast_warning:
        return False
    if candidate.duration_sec is None:
        return False
    if not (_BLIND_MIN_DURATION_SEC <= candidate.duration_sec <= _BLIND_MAX_DURATION_SEC):
        return False
    return is_allowed_youtube_url(candidate.url)


async def _find_ranked_candidates(
    scraped: ScrapedSeries,
    scraped_map: ScrapedMap,
) -> list[YouTubeCandidate]:
    query = _build_search_query(scraped, scraped_map)
    try:
        raw_candidates = await search_youtube_candidates(query)
    except (RuntimeError, ValueError, TimeoutError, OSError):
        raw_candidates = []
    return rank_youtube_candidates(
        raw_candidates,
        team_a=scraped.team_a_name,
        team_b=scraped.team_b_name,
        map_name=scraped_map.map_name,
        map_number=scraped_map.map_number,
        tournament=scraped.tournament,
    )


def _aggregate_series_status(
    map_entries: list[dict[str, Any]],
    *,
    fmt: str,
    spoiler_shield: bool,
) -> tuple[str, float, bool]:
    statuses = [m["status"] for m in map_entries]
    needs_review = "needs_review" in statuses
    if "downloading" in statuses:
        overall = "downloading"
    elif "processing" in statuses:
        overall = "processing"
    elif "queued" in statuses:
        overall = "queued"
    elif needs_review:
        overall = "needs_review"
    elif "failed" in statuses:
        overall = "failed"
    else:
        overall = "ready"
    if spoiler_shield and overall == "ready":
        avg_pct = 100.0
    else:
        denominator = (
            _FORMAT_SLOTS.get(fmt, len(map_entries)) if spoiler_shield else len(map_entries)
        )
        avg_pct = (
            round(
                min(100.0, sum(float(m.get("percent", 0.0)) for m in map_entries) / float(denominator)),
                1,
            )
            if map_entries and denominator > 0
            else 0.0
        )
    return overall, avg_pct, needs_review


@router.get("/search")
async def search_matches(
    request: Request,
    q: str = Query(min_length=1),
    spoiler_shield: bool | None = None,
) -> dict[str, Any]:
    repo = _get_repo(request)
    shield = _resolve_spoiler_shield(repo, spoiler_shield)
    query = q.strip()
    if not query:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Search query must not be empty",
        )

    try:
        if "vlr.gg/" in query.lower():
            validated_url = validate_vlr_url(query)
            scraped = await fetch_vlr_match(validated_url)
            item: dict[str, Any] = {
                "vlr_match_id": scraped.vlr_match_id,
                "vlr_url": scraped.vlr_url,
                "title": scraped.title,
                "team_a_name": scraped.team_a_name,
                "team_b_name": scraped.team_b_name,
                "tournament": scraped.tournament,
                "stage": scraped.stage,
                "match_date": scraped.match_date,
                "format": scraped.format,
            }
            if not shield:
                item["team_a_series_score"] = scraped.team_a_series_score
                item["team_b_series_score"] = scraped.team_b_series_score
            return {"spoiler_shield": shield, "items": [item]}

        candidates = await search_vlr(query)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"VLR.gg search failed: {exc}",
        ) from exc

    return {
        "spoiler_shield": shield,
        "items": [asdict(c) for c in candidates],
    }


@router.post("/vlr/preview")
async def preview_vlr_match(
    payload: VlrUrlRequest,
    request: Request,
) -> dict[str, Any]:
    repo = _get_repo(request)
    shield = _resolve_spoiler_shield(repo, payload.spoiler_shield)
    try:
        cleaned_url = validate_vlr_url(payload.vlr_url)
        scraped = await fetch_vlr_match(cleaned_url)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Failed to fetch VLR.gg match: {exc}",
        ) from exc

    if shield:
        return {
            "blind": True,
            "vlr_match_id": scraped.vlr_match_id,
            "vlr_url": scraped.vlr_url,
            "title": scraped.title,
            "tournament": scraped.tournament,
            "stage": scraped.stage,
            "match_date": scraped.match_date,
            "format": scraped.format,
            "team_a_name": scraped.team_a_name,
            "team_b_name": scraped.team_b_name,
        }

    maps_out: list[dict[str, Any]] = []
    for scraped_map in scraped.maps:
        ranked = await _find_ranked_candidates(scraped, scraped_map)
        candidates_out = [asdict(c) for c in ranked]
        if scraped_map.suggested_youtube_url and is_allowed_youtube_url(
            scraped_map.suggested_youtube_url
        ):
            try:
                vlr_vid = validate_youtube_url(scraped_map.suggested_youtube_url)
                vlr_canonical = f"https://www.youtube.com/watch?v={vlr_vid}"
                if not any(c.get("video_id") == vlr_vid for c in candidates_out):
                    candidates_out.insert(
                        0,
                        asdict(
                            YouTubeCandidate(
                                video_id=vlr_vid,
                                url=vlr_canonical,
                                title=(
                                    f"{scraped.title} - Map {scraped_map.map_number} "
                                    f"{scraped_map.map_name} (VLR.gg YouTube VOD)"
                                ),
                                channel="VLR.gg Verified VOD",
                                duration_sec=scraped_map.duration_sec,
                                score=0.98,
                                is_full_broadcast_warning=False,
                                thumbnail_url=None,
                            )
                        ),
                    )
            except ValueError:
                pass
        maps_out.append(
            {
                "map_number": scraped_map.map_number,
                "map_name": scraped_map.map_name,
                "team_a_score": scraped_map.team_a_score,
                "team_b_score": scraped_map.team_b_score,
                "team_a_atk_score": scraped_map.team_a_atk_score,
                "team_a_def_score": scraped_map.team_a_def_score,
                "team_b_atk_score": scraped_map.team_b_atk_score,
                "team_b_def_score": scraped_map.team_b_def_score,
                "youtube_vod_urls": [
                    u for u in scraped_map.youtube_vod_urls if is_allowed_youtube_url(u)
                ],
                "suggested_youtube_url": scraped_map.suggested_youtube_url,
                "suggested_youtube_section": scraped_map.suggested_youtube_section,
                "youtube_candidates": candidates_out,
                "player_stats": [asdict(ps) for ps in scraped_map.player_stats],
            }
        )

    return {
        "blind": False,
        "vlr_match_id": scraped.vlr_match_id,
        "vlr_url": scraped.vlr_url,
        "title": scraped.title,
        "tournament": scraped.tournament,
        "stage": scraped.stage,
        "match_date": scraped.match_date,
        "format": scraped.format,
        "team_a_name": scraped.team_a_name,
        "team_a_tag": scraped.team_a_tag,
        "team_b_name": scraped.team_b_name,
        "team_b_tag": scraped.team_b_tag,
        "team_a_series_score": scraped.team_a_series_score,
        "team_b_series_score": scraped.team_b_series_score,
        "veto_text": scraped.veto_text,
        "maps": maps_out,
    }


@router.post("/vlr/blind-start")
async def blind_start_vlr_ingest(
    payload: BlindStartRequest,
    request: Request,
) -> dict[str, Any]:
    repo = _get_repo(request)
    worker = _get_worker(request)
    try:
        cleaned_url = validate_vlr_url(payload.vlr_url)
        scraped = await fetch_vlr_match(cleaned_url)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Failed to fetch VLR.gg match: {exc}",
        ) from exc

    if not scraped.maps:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No completed maps found for this VLR.gg match",
        )

    series = repo.upsert_series(
        {
            "vlr_match_id": scraped.vlr_match_id,
            "vlr_url": scraped.vlr_url,
            "title": scraped.title,
            "tournament": scraped.tournament,
            "stage": scraped.stage,
            "match_date": scraped.match_date,
            "format": scraped.format,
            "team_a_name": scraped.team_a_name,
            "team_a_tag": scraped.team_a_tag,
            "team_b_name": scraped.team_b_name,
            "team_b_tag": scraped.team_b_tag,
            "team_a_series_score": scraped.team_a_series_score,
            "team_b_series_score": scraped.team_b_series_score,
            "veto_text": scraped.veto_text,
        }
    )

    existing_by_num = {
        int(m["map_number"]): m for m in repo.list_map_videos(series_id=series["id"])
    }
    any_needs_review = False

    for scraped_map in scraped.maps:
        existing = existing_by_num.get(scraped_map.map_number)
        if existing is not None and existing["status"] in (
            "queued",
            "downloading",
            "processing",
            "ready",
        ):
            continue

        chosen_url: str | None = None
        chosen_video_id: str | None = None
        chosen_section: str | None = None

        if scraped_map.suggested_youtube_url and is_allowed_youtube_url(
            scraped_map.suggested_youtube_url
        ):
            try:
                chosen_video_id = validate_youtube_url(scraped_map.suggested_youtube_url)
                chosen_section = validate_youtube_section(
                    scraped_map.suggested_youtube_section
                )
                chosen_url = f"https://www.youtube.com/watch?v={chosen_video_id}"
            except ValueError:
                chosen_url = None
                chosen_video_id = None
                chosen_section = None

        if chosen_url is None:
            ranked = await _find_ranked_candidates(scraped, scraped_map)
            best = ranked[0] if ranked else None
            if _is_high_confidence_candidate(best):
                assert best is not None
                chosen_video_id = validate_youtube_url(best.url)
                chosen_url = best.url
                chosen_section = None

        if chosen_url is not None and chosen_video_id is not None:
            if existing is not None:
                map_row = repo.update_map_media(
                    existing["id"],
                    youtube_url=chosen_url,
                    youtube_video_id=chosen_video_id,
                    youtube_section=chosen_section,
                    status="queued",
                    error_message=None,
                )
                assert map_row is not None
            else:
                map_row = repo.create_map_video(
                    {
                        "series_id": series["id"],
                        "map_number": scraped_map.map_number,
                        "map_name": scraped_map.map_name,
                        "title": f"{scraped.title} - {scraped_map.map_name}",
                        "team_a_score": scraped_map.team_a_score,
                        "team_b_score": scraped_map.team_b_score,
                        "team_a_atk_score": scraped_map.team_a_atk_score,
                        "team_a_def_score": scraped_map.team_a_def_score,
                        "team_b_atk_score": scraped_map.team_b_atk_score,
                        "team_b_def_score": scraped_map.team_b_def_score,
                        "youtube_url": chosen_url,
                        "youtube_video_id": chosen_video_id,
                        "youtube_section": chosen_section,
                        "status": "queued",
                    }
                )
            repo.replace_player_stats(
                map_row["id"], [asdict(ps) for ps in scraped_map.player_stats]
            )
            worker.enqueue_map_download(map_row["id"])
        else:
            any_needs_review = True
            fallback_yt = next(
                (u for u in scraped_map.youtube_vod_urls if is_allowed_youtube_url(u)),
                None,
            )
            fallback_vid = validate_youtube_url(fallback_yt) if fallback_yt else None
            if existing is not None:
                map_row = repo.update_map_media(
                    existing["id"],
                    youtube_url=fallback_yt,
                    youtube_video_id=fallback_vid,
                    status="needs_review",
                    error_message="No high-confidence single-map YouTube VOD found",
                )
                assert map_row is not None
            else:
                map_row = repo.create_map_video(
                    {
                        "series_id": series["id"],
                        "map_number": scraped_map.map_number,
                        "map_name": scraped_map.map_name,
                        "title": f"{scraped.title} - {scraped_map.map_name}",
                        "team_a_score": scraped_map.team_a_score,
                        "team_b_score": scraped_map.team_b_score,
                        "team_a_atk_score": scraped_map.team_a_atk_score,
                        "team_a_def_score": scraped_map.team_a_def_score,
                        "team_b_atk_score": scraped_map.team_b_atk_score,
                        "team_b_def_score": scraped_map.team_b_def_score,
                        "youtube_url": fallback_yt,
                        "youtube_video_id": fallback_vid,
                        "status": "needs_review",
                        "error_message": "No high-confidence single-map YouTube VOD found",
                    }
                )
            repo.replace_player_stats(
                map_row["id"], [asdict(ps) for ps in scraped_map.player_stats]
            )

    return {
        "series_id": series["id"],
        "status": "needs_review" if any_needs_review else "queued",
        "job_id": series["id"],
    }


@router.post("/vlr/commit")
async def commit_vlr_ingest(
    payload: CommitSeriesPayload,
    request: Request,
) -> dict[str, Any]:
    repo = _get_repo(request)
    worker = _get_worker(request)

    # Validate EVERY URL, duplicate map_number, and optional section BEFORE writing any database rows.
    validated_vlr_url: str | None = None
    validated_maps: list[tuple[CommitMapPayload, str, str | None]] = []
    seen_map_numbers: set[int] = set()
    try:
        if payload.vlr_url:
            validated_vlr_url = validate_vlr_url(payload.vlr_url)
        for map_item in payload.maps:
            if map_item.map_number in seen_map_numbers:
                raise ValueError(f"Duplicate map_number in request: {map_item.map_number}")
            seen_map_numbers.add(map_item.map_number)
            video_id = validate_youtube_url(map_item.youtube_url)
            section = validate_youtube_section(map_item.youtube_section)
            validated_maps.append((map_item, video_id, section))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    series = repo.upsert_series(
        {
            "vlr_match_id": payload.vlr_match_id,
            "vlr_url": validated_vlr_url,
            "title": payload.title,
            "tournament": payload.tournament,
            "stage": payload.stage,
            "match_date": payload.match_date,
            "format": payload.format,
            "team_a_name": payload.team_a_name,
            "team_a_tag": payload.team_a_tag,
            "team_b_name": payload.team_b_name,
            "team_b_tag": payload.team_b_tag,
            "team_a_series_score": payload.team_a_series_score,
            "team_b_series_score": payload.team_b_series_score,
            "veto_text": payload.veto_text,
        }
    )

    existing_by_num = {
        int(m["map_number"]): m for m in repo.list_map_videos(series_id=series["id"])
    }
    queued_maps: list[dict[str, Any]] = []
    for map_item, video_id, section in validated_maps:
        canonical_yt = f"https://www.youtube.com/watch?v={video_id}"
        existing = existing_by_num.get(map_item.map_number)
        metadata_fields: dict[str, Any] = {
            "map_name": map_item.map_name,
            "title": f"{payload.title} - {map_item.map_name}",
            "team_a_score": map_item.team_a_score,
            "team_b_score": map_item.team_b_score,
            "team_a_atk_score": map_item.team_a_atk_score,
            "team_a_def_score": map_item.team_a_def_score,
            "team_b_atk_score": map_item.team_b_atk_score,
            "team_b_def_score": map_item.team_b_def_score,
            "youtube_url": canonical_yt,
            "youtube_video_id": video_id,
            "youtube_section": section,
        }
        if existing is not None:
            same_source = (
                existing["status"] == "ready"
                and (existing.get("youtube_url") or "") == canonical_yt
                and (existing.get("youtube_section") or None) == section
            )
            if not same_source:
                metadata_fields["status"] = "queued"
                metadata_fields["error_message"] = None
            map_row = repo.update_map_metadata(existing["id"], **metadata_fields)
            assert map_row is not None
            repo.replace_player_stats(map_row["id"], map_item.player_stats)
            if not same_source:
                worker.enqueue_map_download(map_row["id"])
            result_status = map_row["status"]
        else:
            map_row = repo.create_map_video(
                {
                    "series_id": series["id"],
                    "map_number": map_item.map_number,
                    **metadata_fields,
                    "status": "queued",
                }
            )
            repo.replace_player_stats(map_row["id"], map_item.player_stats)
            worker.enqueue_map_download(map_row["id"])
            result_status = "queued"
        queued_maps.append(
            {
                "map_video_id": map_row["id"],
                "map_number": map_row["map_number"],
                "status": result_status,
            }
        )

    return {
        "series_id": series["id"],
        "status": "queued",
        "maps": queued_maps,
    }


@router.post("/local")
async def import_local_video(
    payload: LocalImportPayload,
    request: Request,
) -> dict[str, Any]:
    repo = _get_repo(request)
    worker = _get_worker(request)

    try:
        src = Path(payload.source_path).expanduser()
        resolved_src = src.resolve()
        is_file = resolved_src.is_file()
    except (ValueError, OSError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid local video path: {exc}",
        ) from exc

    if is_server_mode(request):
        raw_import_dir = getattr(request.app.state, "import_dir", None)
        if not raw_import_dir:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Local file import is disabled in server mode unless VALO_UNIVR_IMPORT_DIR is configured",
            )
        import_root = Path(raw_import_dir).expanduser().resolve()
        if not resolved_src.is_relative_to(import_root):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Local file path must be inside the configured import directory",
            )
    elif not is_effective_local_request(request):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Endpoint is restricted to local loopback clients",
        )

    if not is_file:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Local video file does not exist: {src}",
        )

    validated_vlr_url: str | None = None
    if payload.vlr_url:
        try:
            validated_vlr_url = validate_vlr_url(payload.vlr_url)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    series = repo.upsert_series(
        {
            "id": payload.series_id,
            "vlr_match_id": payload.vlr_match_id,
            "vlr_url": validated_vlr_url,
            "title": payload.title,
            "tournament": payload.tournament,
            "stage": payload.stage,
            "match_date": payload.match_date,
            "format": payload.format,
            "team_a_name": payload.team_a_name,
            "team_a_tag": payload.team_a_tag,
            "team_b_name": payload.team_b_name,
            "team_b_tag": payload.team_b_tag,
            "team_a_series_score": payload.team_a_series_score,
            "team_b_series_score": payload.team_b_series_score,
            "veto_text": payload.veto_text,
        }
    )
    map_row = repo.create_map_video(
        {
            "series_id": series["id"],
            "map_number": payload.map_number,
            "map_name": payload.map_name,
            "title": payload.map_title or f"{payload.title} - {payload.map_name}",
            "team_a_score": payload.team_a_score,
            "team_b_score": payload.team_b_score,
            "team_a_atk_score": payload.team_a_atk_score,
            "team_a_def_score": payload.team_a_def_score,
            "team_b_atk_score": payload.team_b_atk_score,
            "team_b_def_score": payload.team_b_def_score,
            "status": "processing",
        }
    )
    repo.replace_player_stats(map_row["id"], payload.player_stats)

    try:
        updated = await asyncio.to_thread(worker.import_local_file, map_row["id"], src)
    except (FileNotFoundError, OSError, RuntimeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Local import failed: {exc}",
        ) from exc

    return {
        "series_id": series["id"],
        "map_video_id": map_row["id"],
        "status": updated["status"],
    }


@router.get("/jobs")
async def get_ingest_jobs(
    request: Request,
    spoiler_shield: bool | None = None,
) -> dict[str, Any]:
    repo = _get_repo(request)
    worker = _get_worker(request)
    shield = _resolve_spoiler_shield(repo, spoiler_shield)

    jobs: list[dict[str, Any]] = []
    for series in repo.list_series():
        progress = worker.get_job_progress(series["id"])
        map_entries = progress["maps"]
        if not map_entries:
            continue
        overall_status, progress_pct, needs_review = _aggregate_series_status(
            map_entries,
            fmt=series["format"],
            spoiler_shield=shield,
        )
        job_entry: dict[str, Any] = {
            "series_id": series["id"],
            "title": series["title"],
            "status": overall_status,
            "progress_pct": progress_pct,
            "needs_review": needs_review,
        }
        if not shield:
            job_entry["maps"] = map_entries
        jobs.append(job_entry)

    return {"spoiler_shield": shield, "jobs": jobs}
