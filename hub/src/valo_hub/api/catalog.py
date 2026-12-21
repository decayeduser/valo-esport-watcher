from __future__ import annotations

from collections import OrderedDict
from collections.abc import Mapping, Sequence
import logging
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field

from valo_hub.api.auth import require_lan_or_local_auth
from valo_hub.config import DataPaths
from valo_hub.db.repository import HubRepository
from valo_hub.models.ids import is_valid_video_id

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/api/catalog",
    tags=["catalog"],
    dependencies=[Depends(require_lan_or_local_auth)],
)

_FORMAT_SLOTS = {"BO1": 1, "BO3": 3, "BO5": 5}
_GUARANTEED_SLOTS = {"BO1": 1, "BO3": 2, "BO5": 3}


class WatchProgressUpdate(BaseModel):
    position_sec: float = Field(default=0.0, ge=0.0)
    completed: bool = False
    updated_at: str | None = None


def _get_repo(request: Request) -> HubRepository:
    return request.app.state.repo


def _get_paths(request: Request) -> DataPaths:
    return request.app.state.paths


def _resolve_spoiler_shield(repo: HubRepository, explicit: bool | None) -> bool:
    if explicit is not None:
        return explicit
    return repo.get_settings().get("spoiler_shield_default", "true").lower() == "true"


def _hide_duration_in_spoiler(repo: HubRepository) -> bool:
    return repo.get_settings().get("hide_duration_in_spoiler", "true").lower() == "true"


def _load_progress_map(repo: HubRepository) -> dict[str, dict[str, Any]]:
    return {rec.map_video_id: rec.model_dump() for rec in repo.get_all_watch_progress()}


def _load_team_comps_for_maps(
    repo: HubRepository,
    map_ids: Sequence[str],
) -> dict[str, dict[str, list[str]]]:
    result: dict[str, dict[str, list[str]]] = {
        mid: {"team_a": [], "team_b": []} for mid in map_ids
    }
    if not map_ids:
        return result
    with repo._connect() as conn:
        placeholders = ",".join("?" for _ in map_ids)
        rows = conn.execute(
            f"""
            SELECT map_video_id, team_side, agent_name
            FROM player_stats
            WHERE map_video_id IN ({placeholders})
            ORDER BY map_video_id ASC, team_side ASC, slot_order ASC
            """,
            tuple(map_ids),
        ).fetchall()
    for row in rows:
        bucket = result.setdefault(row["map_video_id"], {"team_a": [], "team_b": []})
        side_key = "team_a" if row["team_side"] == "A" else "team_b"
        bucket[side_key].append(row["agent_name"])
    return result


def _series_base_fields(series: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "id": series["id"],
        "vlr_match_id": series.get("vlr_match_id"),
        "vlr_url": series.get("vlr_url"),
        "title": series["title"],
        "tournament": series["tournament"],
        "stage": series.get("stage"),
        "match_date": series["match_date"],
        "format": series["format"],
        "team_a_name": series["team_a_name"],
        "team_a_tag": series["team_a_tag"],
        "team_b_name": series["team_b_name"],
        "team_b_tag": series["team_b_tag"],
        "created_at": series["created_at"],
        "updated_at": series["updated_at"],
    }


def _pick_resume_map_id(
    maps: Sequence[Mapping[str, Any]],
    fmt: str,
    progress_by_id: Mapping[str, Mapping[str, Any]],
    *,
    spoiler_shield: bool,
) -> str | None:
    del fmt, spoiler_shield
    if not maps:
        return None
    ordered = sorted(maps, key=lambda m: int(m["map_number"]))
    for row in ordered:
        prog = progress_by_id.get(row["id"])
        if not (prog and prog.get("completed")):
            return row["id"]
    return ordered[0]["id"]


def _compute_series_progress_pct(
    maps: Sequence[Mapping[str, Any]],
    fmt: str,
    progress_by_id: Mapping[str, Mapping[str, Any]],
    *,
    spoiler_shield: bool,
) -> float:
    if not maps:
        return 0.0
    denominator = _FORMAT_SLOTS.get(fmt, len(maps)) if spoiler_shield else len(maps)
    if denominator <= 0:
        return 0.0
    total = 0.0
    for row in maps:
        prog = progress_by_id.get(row["id"])
        if not prog:
            continue
        if prog.get("completed"):
            total += 1.0
        else:
            pos = float(prog.get("position_sec", 0.0))
            duration = row.get("duration_sec")
            if pos > 0.0:
                if duration and duration > 0:
                    total += min(0.95, pos / float(duration))
                else:
                    total += 0.1
    return round(min(100.0, (total / float(denominator)) * 100.0), 1)


def _is_map_visible_under_shield(
    map_num: int,
    by_number: Mapping[int, Mapping[str, Any]],
    progress_by_id: Mapping[str, Mapping[str, Any]],
    guaranteed: int,
) -> bool:
    if map_num <= guaranteed:
        return True
    prev_row = by_number.get(map_num - 1)
    prev_prog = progress_by_id.get(prev_row["id"]) if prev_row else None
    curr_row = by_number.get(map_num)
    curr_prog = progress_by_id.get(curr_row["id"]) if curr_row else None
    return bool(
        (prev_prog and prev_prog.get("completed"))
        or (
            curr_prog
            and (
                curr_prog.get("completed")
                or float(curr_prog.get("position_sec", 0.0)) > 0.0
            )
        )
    )


def _visible_maps_for_shield(
    maps: Sequence[Mapping[str, Any]],
    fmt: str,
    progress_by_id: Mapping[str, Mapping[str, Any]],
    *,
    all_maps: Sequence[Mapping[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    context_maps = all_maps if all_maps is not None else maps
    by_number = {int(m["map_number"]): m for m in context_maps}
    guaranteed = _GUARANTEED_SLOTS.get(fmt, 1)
    return [
        dict(m)
        for m in sorted(maps, key=lambda item: int(item["map_number"]))
        if _is_map_visible_under_shield(
            int(m["map_number"]), by_number, progress_by_id, guaranteed
        )
    ]


def _series_matches_visible_filters(
    repo: HubRepository,
    visible_maps: Sequence[Mapping[str, Any]],
    *,
    map_name: str | None,
    agent_name: str | None,
) -> bool:
    if not map_name and not agent_name:
        return True
    if not visible_maps:
        return False
    if map_name:
        target_map = map_name.strip().lower()
        if not any(m["map_name"].strip().lower() == target_map for m in visible_maps):
            return False
    if agent_name:
        target_agent = agent_name.strip().lower()
        comps_by_map = _load_team_comps_for_maps(repo, [m["id"] for m in visible_maps])
        if not any(
            agent.strip().lower() == target_agent
            for m in visible_maps
            for agent in (
                comps_by_map.get(m["id"], {"team_a": [], "team_b": []})["team_a"]
                + comps_by_map.get(m["id"], {"team_a": [], "team_b": []})["team_b"]
            )
        ):
            return False
    return True


def _build_spoiler_safe_slots(
    fmt: str,
    maps: Sequence[Mapping[str, Any]],
    comps_by_map: Mapping[str, dict[str, list[str]]],
    progress_by_id: Mapping[str, Mapping[str, Any]],
    *,
    mask_deciders: bool,
) -> list[dict[str, Any]]:
    by_number = {int(m["map_number"]): m for m in maps}
    slot_count = _FORMAT_SLOTS.get(fmt, max(by_number.keys(), default=1))
    guaranteed = _GUARANTEED_SLOTS.get(fmt, 1)
    slots: list[dict[str, Any]] = []

    for map_num in range(1, slot_count + 1):
        row = by_number.get(map_num)
        is_decider = map_num > guaranteed

        if mask_deciders and is_decider:
            unlocked = _is_map_visible_under_shield(
                map_num, by_number, progress_by_id, guaranteed
            )
            if not unlocked:
                slots.append(
                    {
                        "map_number": map_num,
                        "map_id": None,
                        "map_video_id": None,
                        "map_name": None,
                        "status": None,
                        "available": None,
                        "spoiler_protected": True,
                        "team_comps": None,
                    }
                )
                continue
            if row is None:
                slots.append(
                    {
                        "map_number": map_num,
                        "map_id": None,
                        "map_video_id": None,
                        "map_name": None,
                        "status": None,
                        "available": False,
                        "spoiler_protected": False,
                        "series_concluded": True,
                        "team_comps": None,
                    }
                )
                continue

        if row is None:
            slots.append(
                {
                    "map_number": map_num,
                    "map_id": None,
                    "map_video_id": None,
                    "map_name": None,
                    "status": None,
                    "available": False,
                    "spoiler_protected": False,
                    "team_comps": None,
                }
            )
        else:
            map_id = row["id"]
            slots.append(
                {
                    "map_number": map_num,
                    "map_id": map_id,
                    "map_video_id": map_id,
                    "map_name": row["map_name"],
                    "status": row["status"],
                    "available": row["status"] == "ready",
                    "spoiler_protected": False,
                    "team_comps": comps_by_map.get(map_id, {"team_a": [], "team_b": []}),
                }
            )
    return slots


def _serialize_map_summary(
    row: Mapping[str, Any],
    comps: dict[str, list[str]],
    progress: Mapping[str, Any] | None,
    *,
    mask_stats: bool,
    hide_duration: bool,
) -> dict[str, Any]:
    if mask_stats:
        return {
            "id": row["id"],
            "series_id": row["series_id"],
            "map_number": row["map_number"],
            "map_name": row["map_name"],
            "title": row["title"],
            "team_a_score": None,
            "team_b_score": None,
            "team_a_atk_score": None,
            "team_a_def_score": None,
            "team_b_atk_score": None,
            "team_b_def_score": None,
            "duration_sec": None if hide_duration else row.get("duration_sec"),
            "pc_file_name": row.get("pc_file_name"),
            "pc_file_size": row.get("pc_file_size"),
            "pc_sha256": row.get("pc_sha256"),
            "mobile_file_name": row.get("mobile_file_name"),
            "mobile_file_size": row.get("mobile_file_size"),
            "mobile_sha256": row.get("mobile_sha256"),
            "thumbnail_file_name": row.get("thumbnail_file_name"),
            "status": row["status"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "team_comps": comps,
            "watch_progress": dict(progress) if progress else None,
        }
    return {
        "id": row["id"],
        "series_id": row["series_id"],
        "map_number": row["map_number"],
        "map_name": row["map_name"],
        "title": row["title"],
        "team_a_score": row["team_a_score"],
        "team_b_score": row["team_b_score"],
        "team_a_atk_score": row.get("team_a_atk_score"),
        "team_a_def_score": row.get("team_a_def_score"),
        "team_b_atk_score": row.get("team_b_atk_score"),
        "team_b_def_score": row.get("team_b_def_score"),
        "youtube_url": row.get("youtube_url"),
        "youtube_video_id": row.get("youtube_video_id"),
        "youtube_section": row.get("youtube_section"),
        "duration_sec": row.get("duration_sec"),
        "pc_file_name": row.get("pc_file_name"),
        "pc_file_size": row.get("pc_file_size"),
        "pc_sha256": row.get("pc_sha256"),
        "mobile_file_name": row.get("mobile_file_name"),
        "mobile_file_size": row.get("mobile_file_size"),
        "mobile_sha256": row.get("mobile_sha256"),
        "thumbnail_file_name": row.get("thumbnail_file_name"),
        "status": row["status"],
        "error_message": row.get("error_message"),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "deleted_at": row.get("deleted_at"),
        "team_comps": comps,
        "watch_progress": dict(progress) if progress else None,
    }


def _build_series_card(
    series: Mapping[str, Any],
    maps: Sequence[Mapping[str, Any]],
    progress_by_id: Mapping[str, Mapping[str, Any]],
    *,
    spoiler_shield: bool,
    hide_duration: bool,
    all_maps_for_unlock: Sequence[Mapping[str, Any]] | None = None,
) -> dict[str, Any]:
    if spoiler_shield:
        ordered_maps = _visible_maps_for_shield(
            maps,
            series["format"],
            progress_by_id,
            all_maps=all_maps_for_unlock,
        )
    else:
        ordered_maps = sorted(maps, key=lambda m: int(m["map_number"]))
    thumb_map = ordered_maps[0] if ordered_maps else None
    card = _series_base_fields(series)
    card["series_id"] = series["id"]
    card["thumbnail_map_id"] = thumb_map["id"] if thumb_map else None
    card["thumbnail_file_name"] = thumb_map.get("thumbnail_file_name") if thumb_map else None
    card["resume_map_id"] = _pick_resume_map_id(
        ordered_maps,
        series["format"],
        progress_by_id,
        spoiler_shield=spoiler_shield,
    )
    card["progress_pct"] = _compute_series_progress_pct(
        ordered_maps,
        series["format"],
        progress_by_id,
        spoiler_shield=spoiler_shield,
    )
    if spoiler_shield:
        card["score_hidden"] = True
        if not hide_duration and thumb_map and thumb_map.get("duration_sec") is not None:
            card["duration_sec"] = thumb_map["duration_sec"]
    else:
        card["score_hidden"] = False
        card["team_a_series_score"] = series["team_a_series_score"]
        card["team_b_series_score"] = series["team_b_series_score"]
        card["veto_text"] = series.get("veto_text")
        card["map_count"] = int(series.get("map_count", len(ordered_maps)))
        card["ready_map_count"] = int(
            series.get("ready_map_count", sum(1 for m in ordered_maps if m["status"] == "ready"))
        )
    return card


def _safe_unlink(directory: Path, file_name: str | None) -> bool:
    if not file_name:
        return True
    base_name = Path(file_name).name
    if base_name != file_name or base_name in ("", ".", ".."):
        return True
    try:
        root_resolved = directory.resolve()
        target = (directory / base_name).resolve()
        try:
            target.relative_to(root_resolved)
        except ValueError:
            return True
        if target.is_file():
            target.unlink(missing_ok=True)
    except OSError as exc:
        logger.warning("Failed to remove local media file %s: %s", file_name, exc)
        return False
    return True


@router.get("/feed")
async def get_feed(
    request: Request,
    spoiler_shield: bool | None = None,
    search: str | None = None,
    map_name: str | None = None,
    agent_name: str | None = None,
    team: str | None = None,
    tournament: str | None = None,
    fmt: str | None = Query(default=None, alias="format"),
) -> dict[str, Any]:
    repo = _get_repo(request)
    shield = _resolve_spoiler_shield(repo, spoiler_shield)
    hide_duration = _hide_duration_in_spoiler(repo)
    progress_by_id = _load_progress_map(repo)

    if shield:
        search_clean = search.strip() if search else ""
        is_video_id_search = bool(search_clean and is_valid_video_id(search_clean))
        series_rows = repo.list_series(
            search=None if is_video_id_search else search,
            tournament=tournament,
            fmt=fmt,
            team=team,
        )
        items: list[dict[str, Any]] = []
        for s_row in series_rows:
            all_maps = repo.list_map_videos(series_id=s_row["id"])
            ready_maps = [m for m in all_maps if m["status"] == "ready"]
            if not ready_maps:
                continue
            visible_all_maps = _visible_maps_for_shield(
                all_maps, s_row["format"], progress_by_id, all_maps=all_maps
            )
            if is_video_id_search and not (
                s_row["id"] == search_clean
                or s_row.get("vlr_match_id") == search_clean
                or any(m["id"] == search_clean for m in visible_all_maps)
            ):
                continue
            if not _series_matches_visible_filters(
                repo, visible_all_maps, map_name=map_name, agent_name=agent_name
            ):
                continue
            items.append(
                _build_series_card(
                    s_row,
                    ready_maps,
                    progress_by_id,
                    spoiler_shield=True,
                    hide_duration=hide_duration,
                    all_maps_for_unlock=all_maps,
                )
            )
        return {"mode": "series", "spoiler_shield": True, "items": items}

    map_rows = repo.list_map_videos(
        status="ready",
        search=search,
        map_name=map_name,
        agent_name=agent_name,
        team=team,
        tournament=tournament,
        fmt=fmt,
    )
    comps_by_map = _load_team_comps_for_maps(repo, [r["id"] for r in map_rows])
    series_lookup = {s["id"]: s for s in repo.list_series()}
    map_items: list[dict[str, Any]] = []
    for row in map_rows:
        s_row = series_lookup.get(row["series_id"])
        entry = _serialize_map_summary(
            row,
            comps_by_map.get(row["id"], {"team_a": [], "team_b": []}),
            progress_by_id.get(row["id"]),
            mask_stats=False,
            hide_duration=False,
        )
        if s_row is not None:
            entry["tournament"] = s_row["tournament"]
            entry["stage"] = s_row.get("stage")
            entry["match_date"] = s_row["match_date"]
            entry["format"] = s_row["format"]
            entry["team_a_name"] = s_row["team_a_name"]
            entry["team_a_tag"] = s_row["team_a_tag"]
            entry["team_b_name"] = s_row["team_b_name"]
            entry["team_b_tag"] = s_row["team_b_tag"]
            entry["team_a_series_score"] = s_row["team_a_series_score"]
            entry["team_b_series_score"] = s_row["team_b_series_score"]
        map_items.append(entry)
    return {"mode": "maps", "spoiler_shield": False, "items": map_items}


@router.get("/series")
async def list_series_archive(
    request: Request,
    spoiler_shield: bool | None = None,
    search: str | None = None,
    map_name: str | None = None,
    agent_name: str | None = None,
    team: str | None = None,
    tournament: str | None = None,
    fmt: str | None = Query(default=None, alias="format"),
) -> dict[str, Any]:
    repo = _get_repo(request)
    shield = _resolve_spoiler_shield(repo, spoiler_shield)
    hide_duration = _hide_duration_in_spoiler(repo)
    progress_by_id = _load_progress_map(repo)

    search_clean = search.strip() if search else ""
    is_shielded_video_id_search = bool(
        shield and search_clean and is_valid_video_id(search_clean)
    )
    series_rows = repo.list_series(
        search=None if is_shielded_video_id_search else search,
        tournament=tournament,
        fmt=fmt,
        map_name=None if shield else map_name,
        agent_name=None if shield else agent_name,
        team=team,
    )
    items: list[dict[str, Any]] = []
    grouped: OrderedDict[tuple[str, str], list[dict[str, Any]]] = OrderedDict()

    for s_row in series_rows:
        maps = repo.list_map_videos(series_id=s_row["id"])
        if shield:
            visible_maps = _visible_maps_for_shield(
                maps, s_row["format"], progress_by_id, all_maps=maps
            )
            if is_shielded_video_id_search and not (
                s_row["id"] == search_clean
                or s_row.get("vlr_match_id") == search_clean
                or any(m["id"] == search_clean for m in visible_maps)
            ):
                continue
            if not _series_matches_visible_filters(
                repo, visible_maps, map_name=map_name, agent_name=agent_name
            ):
                continue
        card = _build_series_card(
            s_row,
            maps,
            progress_by_id,
            spoiler_shield=shield,
            hide_duration=hide_duration,
            all_maps_for_unlock=maps,
        )
        if not shield:
            comps_by_map = _load_team_comps_for_maps(repo, [m["id"] for m in maps])
            card["maps"] = [
                _serialize_map_summary(
                    m,
                    comps_by_map.get(m["id"], {"team_a": [], "team_b": []}),
                    progress_by_id.get(m["id"]),
                    mask_stats=False,
                    hide_duration=False,
                )
                for m in maps
            ]
        items.append(card)
        group_key = (s_row["tournament"], s_row["match_date"])
        grouped.setdefault(group_key, []).append(card)

    groups = [
        {"tournament": tourney, "match_date": mdate, "series": series_list}
        for (tourney, mdate), series_list in grouped.items()
    ]
    return {"spoiler_shield": shield, "items": items, "groups": groups}


@router.get("/series/{series_id}")
async def get_series_detail(
    series_id: str,
    request: Request,
    spoiler_shield: bool | None = None,
    revealed: bool = False,
) -> dict[str, Any]:
    repo = _get_repo(request)
    bundle = repo.get_series_with_maps(series_id)
    if bundle is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Series not found: {series_id}",
        )

    shield = _resolve_spoiler_shield(repo, spoiler_shield)
    mask_stats = shield and not revealed
    hide_duration = _hide_duration_in_spoiler(repo) if mask_stats else False

    series = bundle["series"]
    maps = bundle["maps"]
    comps_by_map = _load_team_comps_for_maps(repo, [m["id"] for m in maps])
    progress_by_id = _load_progress_map(repo)
    slots = _build_spoiler_safe_slots(
        series["format"],
        maps,
        comps_by_map,
        progress_by_id,
        mask_deciders=mask_stats,
    )

    if mask_stats:
        series_payload = _series_base_fields(series)
        series_payload["score_hidden"] = True
        visible_map_ids = {
            slot["map_id"] for slot in slots if not slot["spoiler_protected"] and slot["map_id"]
        }
        visible_maps = [
            _serialize_map_summary(
                m,
                comps_by_map.get(m["id"], {"team_a": [], "team_b": []}),
                progress_by_id.get(m["id"]),
                mask_stats=True,
                hide_duration=hide_duration,
            )
            for m in maps
            if m["id"] in visible_map_ids
        ]
    else:
        series_payload = dict(series)
        series_payload["score_hidden"] = False
        visible_maps = [
            _serialize_map_summary(
                m,
                comps_by_map.get(m["id"], {"team_a": [], "team_b": []}),
                progress_by_id.get(m["id"]),
                mask_stats=False,
                hide_duration=False,
            )
            for m in maps
        ]

    return {
        "spoiler_shield": shield,
        "stats_masked": mask_stats,
        "series": series_payload,
        "maps": visible_maps,
        "slots": slots,
    }


@router.get("/maps/{map_id}")
async def get_map_detail(
    map_id: str,
    request: Request,
    spoiler_shield: bool | None = None,
    revealed: bool = False,
) -> dict[str, Any]:
    repo = _get_repo(request)
    detail = repo.get_map_detail(map_id)
    if detail is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Map video not found: {map_id}",
        )

    shield = _resolve_spoiler_shield(repo, spoiler_shield)
    mask_stats = shield and not revealed
    hide_duration = _hide_duration_in_spoiler(repo) if mask_stats else False

    series = detail["series"]
    map_row = detail["map_video"]
    siblings = repo.list_map_videos(series_id=series["id"])
    comps_by_map = _load_team_comps_for_maps(repo, [m["id"] for m in siblings])
    progress_by_id = _load_progress_map(repo)
    slots = _build_spoiler_safe_slots(
        series["format"],
        siblings,
        comps_by_map,
        progress_by_id,
        mask_deciders=mask_stats,
    )

    if mask_stats:
        map_payload = _serialize_map_summary(
            map_row,
            detail["team_comps"],
            detail["watch_progress"],
            mask_stats=True,
            hide_duration=hide_duration,
        )
        series_payload = _series_base_fields(series)
        series_payload["team_a_series_score"] = None
        series_payload["team_b_series_score"] = None
        series_payload["veto_text"] = None
        series_payload["score_hidden"] = True
        player_stats: list[dict[str, Any]] | None = None
    else:
        map_payload = _serialize_map_summary(
            map_row,
            detail["team_comps"],
            detail["watch_progress"],
            mask_stats=False,
            hide_duration=False,
        )
        series_payload = dict(series)
        series_payload["score_hidden"] = False
        player_stats = detail["player_stats"]

    return {
        "spoiler_shield": shield,
        "stats_masked": mask_stats,
        "map_video": map_payload,
        "series": series_payload,
        "team_comps": detail["team_comps"],
        "player_stats": player_stats,
        "slots": slots,
        "watch_progress": detail["watch_progress"],
    }


@router.put("/maps/{map_id}/progress")
async def update_map_progress(
    map_id: str,
    payload: WatchProgressUpdate,
    request: Request,
) -> dict[str, Any]:
    repo = _get_repo(request)
    if repo.get_map_detail(map_id) is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Map video not found: {map_id}",
        )
    try:
        record = repo.upsert_watch_progress(
            map_id,
            position_sec=payload.position_sec,
            completed=payload.completed,
            updated_at=payload.updated_at,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    return record.model_dump()


@router.delete("/maps/{map_id}")
async def delete_map_video(map_id: str, request: Request) -> dict[str, Any]:
    repo = _get_repo(request)
    paths = _get_paths(request)
    detail = repo.get_map_detail(map_id)
    if detail is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Map video not found: {map_id}",
        )
    map_row = detail["map_video"]
    deleted = repo.soft_delete_map(map_id)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Map video not found: {map_id}",
        )

    removed_pc = _safe_unlink(paths.videos_dir, map_row.get("pc_file_name"))
    removed_mobile = _safe_unlink(paths.videos_dir, map_row.get("mobile_file_name"))
    removed_thumb = _safe_unlink(paths.thumbnails_dir, map_row.get("thumbnail_file_name"))

    return {
        "deleted": True,
        "map_id": map_id,
        "files_removed": removed_pc and removed_mobile and removed_thumb,
    }
