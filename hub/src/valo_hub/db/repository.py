from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
import secrets
import sqlite3
from typing import Any
import uuid

from valo_hub.db.schema import apply_schema
from valo_hub.models.ids import generate_video_id, is_valid_video_id
from valo_hub.models.schemas import (
    MapVideoSummary,
    PlayerStatItem,
    SeriesSummary,
    SyncManifestResponse,
    WatchProgressItem,
    WatchProgressRecord,
)

_FORMAT_SLOTS = {"BO1": 1, "BO3": 3, "BO5": 5}
_ALLOWED_SETTINGS = frozenset(
    {
        "pair_token",
        "pair_pin",
        "mobile_quality",
        "pc_max_height",
        "spoiler_shield_default",
        "hide_duration_in_spoiler",
        "hub_port",
    }
)
_ALLOWED_MEDIA_FIELDS = frozenset(
    {
        "duration_sec",
        "pc_file_name",
        "pc_file_size",
        "pc_sha256",
        "mobile_file_name",
        "mobile_file_size",
        "mobile_sha256",
        "thumbnail_file_name",
        "status",
        "error_message",
        "youtube_url",
        "youtube_video_id",
        "youtube_section",
        "title",
    }
)
_ALLOWED_METADATA_FIELDS = frozenset(
    {
        "map_name",
        "team_a_score",
        "team_b_score",
        "team_a_atk_score",
        "team_a_def_score",
        "team_b_atk_score",
        "team_b_def_score",
        "title",
        "youtube_url",
        "youtube_video_id",
        "youtube_section",
        "status",
        "error_message",
    }
)
_VALID_STATUSES = frozenset({"queued", "downloading", "processing", "ready", "failed", "needs_review"})
_VALID_MOBILE_QUALITIES = frozenset({"720p_mobile", "original"})


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _parse_iso_utc(value: str) -> datetime:
    normalized = value[:-1] + "+00:00" if value.endswith("Z") else value
    parsed = datetime.fromisoformat(normalized)
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _normalize_iso_utc(value: str | None) -> str:
    if value is None:
        return _utc_now_iso()
    return _parse_iso_utc(value).isoformat().replace("+00:00", "Z")


def _build_series_slots(fmt: str, maps: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    by_number = {int(m["map_number"]): m for m in maps}
    slot_count = _FORMAT_SLOTS.get(fmt, max(by_number.keys(), default=1))
    slots: list[dict[str, Any]] = []
    for map_num in range(1, slot_count + 1):
        row = by_number.get(map_num)
        if row is None:
            slots.append(
                {
                    "map_number": map_num,
                    "map_video_id": None,
                    "map_name": None,
                    "status": None,
                    "available": False,
                }
            )
        else:
            slots.append(
                {
                    "map_number": map_num,
                    "map_video_id": row["id"],
                    "map_name": row["map_name"],
                    "status": row["status"],
                    "available": row["status"] == "ready",
                }
            )
    return slots


def _derive_team_comps(stats: Sequence[Mapping[str, Any]]) -> dict[str, list[str]]:
    ordered = sorted(stats, key=lambda s: (s["team_side"], int(s["slot_order"])))
    return {
        "team_a": [s["agent_name"] for s in ordered if s["team_side"] == "A"],
        "team_b": [s["agent_name"] for s in ordered if s["team_side"] == "B"],
    }


def _row_to_progress(row: sqlite3.Row) -> WatchProgressRecord:
    return WatchProgressRecord(
        map_video_id=row["map_video_id"],
        position_sec=float(row["position_sec"]),
        completed=bool(row["completed"]),
        updated_at=row["updated_at"],
    )


class HubRepository:
    def __init__(self, db_path: Path) -> None:
        self.db_path = Path(db_path)

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.db_path, timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def init_db(self) -> None:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        with self._connect() as conn:
            apply_schema(conn)

    def allocate_unique_video_id(
        self,
        now_utc: datetime | None = None,
        rng: Callable[[int], int] = secrets.randbelow,
        max_attempts: int = 20,
    ) -> str:
        with self._connect() as conn:
            for _ in range(max_attempts):
                candidate = generate_video_id(now_utc=now_utc, rng=rng)
                exists = conn.execute(
                    "SELECT 1 FROM map_videos WHERE id = ?",
                    (candidate,),
                ).fetchone()
                if exists is None:
                    return candidate
        raise RuntimeError(f"Unable to allocate unique 12-digit video ID after {max_attempts} attempts")

    def upsert_series(self, data: Mapping[str, Any]) -> dict[str, Any]:
        now = _utc_now_iso()
        with self._connect() as conn:
            existing: sqlite3.Row | None = None
            if data.get("id"):
                existing = conn.execute(
                    "SELECT * FROM series WHERE id = ?", (data["id"],)
                ).fetchone()
            if existing is None and data.get("vlr_match_id"):
                existing = conn.execute(
                    "SELECT * FROM series WHERE vlr_match_id = ?", (data["vlr_match_id"],)
                ).fetchone()

            if existing is not None:
                series_id = existing["id"]
                created_at = existing["created_at"]
                conn.execute(
                    """
                    UPDATE series
                    SET vlr_match_id = ?,
                        vlr_url = ?,
                        title = ?,
                        tournament = ?,
                        stage = ?,
                        match_date = ?,
                        format = ?,
                        team_a_name = ?,
                        team_a_tag = ?,
                        team_b_name = ?,
                        team_b_tag = ?,
                        team_a_series_score = ?,
                        team_b_series_score = ?,
                        veto_text = ?,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        data.get("vlr_match_id", existing["vlr_match_id"]),
                        data.get("vlr_url", existing["vlr_url"]),
                        data["title"],
                        data["tournament"],
                        data.get("stage", existing["stage"]),
                        data["match_date"],
                        data["format"],
                        data["team_a_name"],
                        data["team_a_tag"],
                        data["team_b_name"],
                        data["team_b_tag"],
                        int(data.get("team_a_series_score", existing["team_a_series_score"])),
                        int(data.get("team_b_series_score", existing["team_b_series_score"])),
                        data.get("veto_text", existing["veto_text"]),
                        now,
                        series_id,
                    ),
                )
            else:
                series_id = str(data["id"]) if data.get("id") else str(uuid.uuid4())
                created_at = str(data.get("created_at") or now)
                conn.execute(
                    """
                    INSERT INTO series (
                        id, vlr_match_id, vlr_url, title, tournament, stage, match_date,
                        format, team_a_name, team_a_tag, team_b_name, team_b_tag,
                        team_a_series_score, team_b_series_score, veto_text, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        series_id,
                        data.get("vlr_match_id"),
                        data.get("vlr_url"),
                        data["title"],
                        data["tournament"],
                        data.get("stage"),
                        data["match_date"],
                        data["format"],
                        data["team_a_name"],
                        data["team_a_tag"],
                        data["team_b_name"],
                        data["team_b_tag"],
                        int(data.get("team_a_series_score", 0)),
                        int(data.get("team_b_series_score", 0)),
                        data.get("veto_text"),
                        created_at,
                        now,
                    ),
                )

            row = conn.execute("SELECT * FROM series WHERE id = ?", (series_id,)).fetchone()
            return dict(row)

    def create_map_video(
        self,
        data: Mapping[str, Any],
        *,
        now_utc: datetime | None = None,
        rng: Callable[[int], int] = secrets.randbelow,
        max_attempts: int = 20,
    ) -> dict[str, Any]:
        provided_id = data.get("id")
        if provided_id is not None:
            fixed_id = str(provided_id)
            if not is_valid_video_id(fixed_id):
                raise ValueError(f"Invalid 12-digit video ID: {fixed_id!r}")
        else:
            fixed_id = None

        status = str(data.get("status", "queued"))
        if status not in _VALID_STATUSES:
            raise ValueError(f"Invalid map status: {status!r}")

        now = _utc_now_iso()
        insert_sql = """
            INSERT INTO map_videos (
                id, series_id, map_number, map_name, title,
                team_a_score, team_b_score,
                team_a_atk_score, team_a_def_score, team_b_atk_score, team_b_def_score,
                youtube_url, youtube_video_id, youtube_section, duration_sec,
                pc_file_name, pc_file_size, pc_sha256,
                mobile_file_name, mobile_file_size, mobile_sha256,
                thumbnail_file_name, status, error_message,
                created_at, updated_at, deleted_at
            ) VALUES (
                ?, ?, ?, ?, ?,
                ?, ?,
                ?, ?, ?, ?,
                ?, ?, ?, ?,
                ?, ?, ?,
                ?, ?, ?,
                ?, ?, ?,
                ?, ?, ?
            )
        """
        common_values = (
            data["series_id"],
            int(data["map_number"]),
            data["map_name"],
            data["title"],
            int(data.get("team_a_score", 0)),
            int(data.get("team_b_score", 0)),
            data.get("team_a_atk_score"),
            data.get("team_a_def_score"),
            data.get("team_b_atk_score"),
            data.get("team_b_def_score"),
            data.get("youtube_url"),
            data.get("youtube_video_id"),
            data.get("youtube_section"),
            data.get("duration_sec"),
            data.get("pc_file_name"),
            data.get("pc_file_size"),
            data.get("pc_sha256"),
            data.get("mobile_file_name"),
            data.get("mobile_file_size"),
            data.get("mobile_sha256"),
            data.get("thumbnail_file_name"),
            status,
            data.get("error_message"),
            str(data.get("created_at") or now),
            str(data.get("updated_at") or now),
            data.get("deleted_at"),
        )

        with self._connect() as conn:
            if fixed_id is not None:
                conn.execute(insert_sql, (fixed_id, *common_values))
                row = conn.execute("SELECT * FROM map_videos WHERE id = ?", (fixed_id,)).fetchone()
                return dict(row)

            for _ in range(max_attempts):
                map_id = generate_video_id(now_utc=now_utc, rng=rng)
                try:
                    conn.execute(insert_sql, (map_id, *common_values))
                except sqlite3.IntegrityError as exc:
                    msg = str(exc)
                    if "map_videos.id" in msg or "PRIMARY KEY" in msg:
                        continue
                    raise
                row = conn.execute("SELECT * FROM map_videos WHERE id = ?", (map_id,)).fetchone()
                return dict(row)

        raise RuntimeError(
            f"Unable to allocate unique 12-digit video ID after {max_attempts} attempts"
        )

    def replace_player_stats(
        self,
        map_video_id: str,
        stats: Sequence[Mapping[str, Any] | PlayerStatItem],
    ) -> list[dict[str, Any]]:
        rows_to_insert: list[tuple[Any, ...]] = []
        for entry in stats:
            item = entry.model_dump() if isinstance(entry, PlayerStatItem) else dict(entry)
            rows_to_insert.append(
                (
                    map_video_id,
                    item["team_side"],
                    int(item["slot_order"]),
                    item["player_name"],
                    item["agent_name"],
                    item.get("rating"),
                    item.get("acs"),
                    int(item.get("kills", 0)),
                    int(item.get("deaths", 0)),
                    int(item.get("assists", 0)),
                    int(item.get("kd_diff", 0)),
                    item.get("kast_pct"),
                    item.get("adr"),
                    item.get("hs_pct"),
                    item.get("first_kills"),
                    item.get("first_deaths"),
                )
            )

        with self._connect() as conn:
            exists = conn.execute(
                "SELECT 1 FROM map_videos WHERE id = ?", (map_video_id,)
            ).fetchone()
            if exists is None:
                raise KeyError(f"Map video not found: {map_video_id}")

            conn.execute("DELETE FROM player_stats WHERE map_video_id = ?", (map_video_id,))
            conn.executemany(
                """
                INSERT INTO player_stats (
                    map_video_id, team_side, slot_order, player_name, agent_name,
                    rating, acs, kills, deaths, assists, kd_diff,
                    kast_pct, adr, hs_pct, first_kills, first_deaths
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows_to_insert,
            )
            conn.execute(
                "UPDATE map_videos SET updated_at = ? WHERE id = ?",
                (_utc_now_iso(), map_video_id),
            )
            fetched = conn.execute(
                """
                SELECT * FROM player_stats
                WHERE map_video_id = ?
                ORDER BY team_side ASC, slot_order ASC
                """,
                (map_video_id,),
            ).fetchall()
            return [dict(r) for r in fetched]

    def list_series(
        self,
        *,
        search: str | None = None,
        tournament: str | None = None,
        fmt: str | None = None,
        map_name: str | None = None,
        agent_name: str | None = None,
        team: str | None = None,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []

        if search:
            pattern = f"%{_escape_like(search.strip())}%"
            clauses.append(
                "(s.id LIKE ? ESCAPE '\\' OR s.vlr_match_id LIKE ? ESCAPE '\\' "
                "OR s.title LIKE ? ESCAPE '\\' OR s.tournament LIKE ? ESCAPE '\\' "
                "OR s.team_a_name LIKE ? ESCAPE '\\' OR s.team_b_name LIKE ? ESCAPE '\\' "
                "OR s.team_a_tag LIKE ? ESCAPE '\\' OR s.team_b_tag LIKE ? ESCAPE '\\')"
            )
            params.extend([pattern] * 8)
        if tournament:
            clauses.append("LOWER(s.tournament) = LOWER(?)")
            params.append(tournament.strip())
        if fmt:
            clauses.append("UPPER(s.format) = UPPER(?)")
            params.append(fmt.strip())
        if team:
            t_clean = team.strip()
            clauses.append(
                "(LOWER(s.team_a_name) = LOWER(?) OR LOWER(s.team_b_name) = LOWER(?) "
                "OR LOWER(s.team_a_tag) = LOWER(?) OR LOWER(s.team_b_tag) = LOWER(?))"
            )
            params.extend([t_clean] * 4)
        if map_name:
            clauses.append(
                "EXISTS (SELECT 1 FROM map_videos mv "
                "WHERE mv.series_id = s.id AND mv.deleted_at IS NULL "
                "AND LOWER(mv.map_name) = LOWER(?))"
            )
            params.append(map_name.strip())
        if agent_name:
            clauses.append(
                "EXISTS (SELECT 1 FROM map_videos mv "
                "JOIN player_stats ps ON ps.map_video_id = mv.id "
                "WHERE mv.series_id = s.id AND mv.deleted_at IS NULL "
                "AND LOWER(ps.agent_name) = LOWER(?))"
            )
            params.append(agent_name.strip())

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"""
            SELECT s.*,
                   (SELECT COUNT(*) FROM map_videos mv
                    WHERE mv.series_id = s.id AND mv.deleted_at IS NULL) AS map_count,
                   (SELECT COUNT(*) FROM map_videos mv
                    WHERE mv.series_id = s.id AND mv.deleted_at IS NULL
                      AND mv.status = 'ready') AS ready_map_count
            FROM series s
            {where_sql}
            ORDER BY s.match_date DESC, s.created_at DESC
        """
        with self._connect() as conn:
            rows = conn.execute(sql, params).fetchall()
            return [dict(r) for r in rows]

    def list_map_videos(
        self,
        *,
        series_id: str | None = None,
        status: str | None = None,
        include_deleted: bool = False,
        search: str | None = None,
        map_name: str | None = None,
        agent_name: str | None = None,
        team: str | None = None,
        tournament: str | None = None,
        fmt: str | None = None,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []

        if not include_deleted:
            clauses.append("mv.deleted_at IS NULL")
        if series_id:
            clauses.append("mv.series_id = ?")
            params.append(series_id)
        if status:
            clauses.append("mv.status = ?")
            params.append(status)
        if search:
            pattern = f"%{_escape_like(search.strip())}%"
            clauses.append(
                "(mv.id LIKE ? ESCAPE '\\' OR mv.title LIKE ? ESCAPE '\\' "
                "OR mv.map_name LIKE ? ESCAPE '\\' OR s.tournament LIKE ? ESCAPE '\\' "
                "OR s.team_a_name LIKE ? ESCAPE '\\' OR s.team_b_name LIKE ? ESCAPE '\\' "
                "OR s.team_a_tag LIKE ? ESCAPE '\\' OR s.team_b_tag LIKE ? ESCAPE '\\')"
            )
            params.extend([pattern] * 8)
        if map_name:
            clauses.append("LOWER(mv.map_name) = LOWER(?)")
            params.append(map_name.strip())
        if agent_name:
            clauses.append(
                "EXISTS (SELECT 1 FROM player_stats ps "
                "WHERE ps.map_video_id = mv.id AND LOWER(ps.agent_name) = LOWER(?))"
            )
            params.append(agent_name.strip())
        if team:
            t_clean = team.strip()
            clauses.append(
                "(LOWER(s.team_a_name) = LOWER(?) OR LOWER(s.team_b_name) = LOWER(?) "
                "OR LOWER(s.team_a_tag) = LOWER(?) OR LOWER(s.team_b_tag) = LOWER(?))"
            )
            params.extend([t_clean] * 4)
        if tournament:
            clauses.append("LOWER(s.tournament) = LOWER(?)")
            params.append(tournament.strip())
        if fmt:
            clauses.append("UPPER(s.format) = UPPER(?)")
            params.append(fmt.strip())

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        order_sql = (
            "ORDER BY mv.map_number ASC"
            if series_id
            else "ORDER BY s.match_date DESC, mv.created_at DESC, mv.map_number ASC"
        )
        sql = f"""
            SELECT mv.*
            FROM map_videos mv
            JOIN series s ON s.id = mv.series_id
            {where_sql}
            {order_sql}
        """
        with self._connect() as conn:
            rows = conn.execute(sql, params).fetchall()
            return [dict(r) for r in rows]

    def get_series_with_maps(self, series_id: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            series_row = conn.execute(
                "SELECT * FROM series WHERE id = ?", (series_id,)
            ).fetchone()
            if series_row is None:
                return None

            map_rows = conn.execute(
                """
                SELECT * FROM map_videos
                WHERE series_id = ? AND deleted_at IS NULL
                ORDER BY map_number ASC
                """,
                (series_id,),
            ).fetchall()
            maps = [dict(r) for r in map_rows]
            series_dict = dict(series_row)
            series_dict["map_count"] = len(maps)
            series_dict["ready_map_count"] = sum(1 for m in maps if m["status"] == "ready")
            return {
                "series": series_dict,
                "maps": maps,
                "slots": _build_series_slots(series_dict["format"], maps),
            }

    def get_map_detail(
        self,
        map_id: str,
        *,
        include_deleted: bool = False,
    ) -> dict[str, Any] | None:
        with self._connect() as conn:
            where_deleted = "" if include_deleted else "AND deleted_at IS NULL"
            map_row = conn.execute(
                f"SELECT * FROM map_videos WHERE id = ? {where_deleted}",
                (map_id,),
            ).fetchone()
            if map_row is None:
                return None

            series_row = conn.execute(
                "SELECT * FROM series WHERE id = ?",
                (map_row["series_id"],),
            ).fetchone()
            sibling_rows = conn.execute(
                """
                SELECT * FROM map_videos
                WHERE series_id = ? AND deleted_at IS NULL
                ORDER BY map_number ASC
                """,
                (map_row["series_id"],),
            ).fetchall()
            stat_rows = conn.execute(
                """
                SELECT * FROM player_stats
                WHERE map_video_id = ?
                ORDER BY team_side ASC, slot_order ASC
                """,
                (map_id,),
            ).fetchall()
            progress_row = conn.execute(
                "SELECT * FROM watch_progress WHERE map_video_id = ?",
                (map_id,),
            ).fetchone()

            stats = [dict(r) for r in stat_rows]
            siblings = [dict(r) for r in sibling_rows]
            return {
                "map_video": dict(map_row),
                "series": dict(series_row),
                "team_comps": _derive_team_comps(stats),
                "player_stats": stats,
                "slots": _build_series_slots(series_row["format"], siblings),
                "watch_progress": _row_to_progress(progress_row).model_dump() if progress_row else None,
            }

    def update_map_status(
        self,
        map_id: str,
        status: str,
        error_message: str | None = None,
    ) -> dict[str, Any] | None:
        if status not in _VALID_STATUSES:
            raise ValueError(f"Invalid map status: {status!r}")
        now = _utc_now_iso()
        with self._connect() as conn:
            cur = conn.execute(
                """
                UPDATE map_videos
                SET status = ?, error_message = ?, updated_at = ?
                WHERE id = ?
                """,
                (status, error_message, now, map_id),
            )
            if cur.rowcount == 0:
                return None
            row = conn.execute("SELECT * FROM map_videos WHERE id = ?", (map_id,)).fetchone()
            return dict(row)

    def update_map_media(self, map_id: str, **fields: Any) -> dict[str, Any] | None:
        if not fields:
            with self._connect() as conn:
                row = conn.execute("SELECT * FROM map_videos WHERE id = ?", (map_id,)).fetchone()
                return dict(row) if row else None

        unknown = set(fields.keys()) - _ALLOWED_MEDIA_FIELDS
        if unknown:
            raise ValueError(f"Unsupported map_videos update fields: {sorted(unknown)}")
        if "status" in fields and fields["status"] not in _VALID_STATUSES:
            raise ValueError(f"Invalid map status: {fields['status']!r}")

        assignments = [f"{col} = ?" for col in fields]
        values = [fields[col] for col in fields]
        assignments.append("updated_at = ?")
        values.append(_utc_now_iso())
        values.append(map_id)

        with self._connect() as conn:
            cur = conn.execute(
                f"UPDATE map_videos SET {', '.join(assignments)} WHERE id = ?",
                values,
            )
            if cur.rowcount == 0:
                return None
            row = conn.execute("SELECT * FROM map_videos WHERE id = ?", (map_id,)).fetchone()
            return dict(row)

    def update_map_metadata(self, map_id: str, **fields: Any) -> dict[str, Any] | None:
        if not fields:
            with self._connect() as conn:
                row = conn.execute("SELECT * FROM map_videos WHERE id = ?", (map_id,)).fetchone()
                return dict(row) if row else None

        unknown = set(fields.keys()) - _ALLOWED_METADATA_FIELDS
        if unknown:
            raise ValueError(f"Unsupported map_videos metadata fields: {sorted(unknown)}")
        if "status" in fields and fields["status"] not in _VALID_STATUSES:
            raise ValueError(f"Invalid map status: {fields['status']!r}")

        assignments = [f"{col} = ?" for col in fields]
        values = [fields[col] for col in fields]
        assignments.append("updated_at = ?")
        values.append(_utc_now_iso())
        values.append(map_id)

        with self._connect() as conn:
            cur = conn.execute(
                f"UPDATE map_videos SET {', '.join(assignments)} WHERE id = ?",
                values,
            )
            if cur.rowcount == 0:
                return None
            row = conn.execute("SELECT * FROM map_videos WHERE id = ?", (map_id,)).fetchone()
            return dict(row)

    def soft_delete_map(self, map_id: str) -> bool:
        now = _utc_now_iso()
        with self._connect() as conn:
            cur = conn.execute(
                """
                UPDATE map_videos
                SET deleted_at = ?, updated_at = ?
                WHERE id = ? AND deleted_at IS NULL
                """,
                (now, now, map_id),
            )
            return cur.rowcount > 0

    def get_watch_progress(self, map_id: str) -> WatchProgressRecord | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM watch_progress WHERE map_video_id = ?", (map_id,)
            ).fetchone()
            return _row_to_progress(row) if row else None

    def get_all_watch_progress(self) -> list[WatchProgressRecord]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM watch_progress ORDER BY map_video_id ASC"
            ).fetchall()
            return [_row_to_progress(r) for r in rows]

    def upsert_watch_progress(
        self,
        map_id: str,
        position_sec: float,
        completed: bool,
        updated_at: str | None = None,
    ) -> WatchProgressRecord:
        normalized_ts = _normalize_iso_utc(updated_at)
        pos = max(0.0, float(position_sec))
        comp_int = 1 if completed else 0
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO watch_progress (map_video_id, position_sec, completed, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(map_video_id) DO UPDATE SET
                    position_sec = excluded.position_sec,
                    completed = excluded.completed,
                    updated_at = excluded.updated_at
                """,
                (map_id, pos, comp_int, normalized_ts),
            )
            row = conn.execute(
                "SELECT * FROM watch_progress WHERE map_video_id = ?", (map_id,)
            ).fetchone()
            return _row_to_progress(row)

    def merge_watch_progress(
        self,
        items: Sequence[WatchProgressItem | Mapping[str, Any]],
    ) -> list[WatchProgressRecord]:
        with self._connect() as conn:
            for entry in items:
                item = entry.model_dump() if isinstance(entry, WatchProgressItem) else dict(entry)
                map_id = str(item["map_video_id"])
                exists = conn.execute(
                    "SELECT 1 FROM map_videos WHERE id = ?", (map_id,)
                ).fetchone()
                if exists is None:
                    continue

                incoming_ts = _normalize_iso_utc(item.get("updated_at"))
                incoming_dt = _parse_iso_utc(incoming_ts)
                pos = max(0.0, float(item.get("position_sec", 0.0)))
                comp_int = 1 if item.get("completed", False) else 0

                current = conn.execute(
                    "SELECT updated_at FROM watch_progress WHERE map_video_id = ?",
                    (map_id,),
                ).fetchone()
                if current is None or incoming_dt > _parse_iso_utc(current["updated_at"]):
                    conn.execute(
                        """
                        INSERT INTO watch_progress (map_video_id, position_sec, completed, updated_at)
                        VALUES (?, ?, ?, ?)
                        ON CONFLICT(map_video_id) DO UPDATE SET
                            position_sec = excluded.position_sec,
                            completed = excluded.completed,
                            updated_at = excluded.updated_at
                        """,
                        (map_id, pos, comp_int, incoming_ts),
                    )

            rows = conn.execute(
                "SELECT * FROM watch_progress ORDER BY map_video_id ASC"
            ).fetchall()
            return [_row_to_progress(r) for r in rows]

    def get_settings(self) -> dict[str, str]:
        with self._connect() as conn:
            rows = conn.execute("SELECT key, value FROM app_settings").fetchall()
            return {r["key"]: r["value"] for r in rows}

    def update_settings(self, patch: Mapping[str, Any]) -> dict[str, str]:
        if not patch:
            return self.get_settings()

        unknown = set(patch.keys()) - _ALLOWED_SETTINGS
        if unknown:
            raise ValueError(f"Unknown app setting keys: {sorted(unknown)}")

        normalized: list[tuple[str, str, str]] = []
        now = _utc_now_iso()
        for key, raw_value in patch.items():
            if key == "mobile_quality":
                val = str(raw_value)
                if val not in _VALID_MOBILE_QUALITIES:
                    raise ValueError(f"Invalid mobile_quality: {val!r}")
            elif key == "hub_port":
                if isinstance(raw_value, bool):
                    raise ValueError(f"Invalid hub_port: {raw_value!r}")
                port = int(raw_value)
                if not (1 <= port <= 65535):
                    raise ValueError(f"Invalid hub_port: {port}")
                val = str(port)
            elif key in {"spoiler_shield_default", "hide_duration_in_spoiler"}:
                if isinstance(raw_value, bool):
                    val = "true" if raw_value else "false"
                else:
                    lowered = str(raw_value).strip().lower()
                    if lowered not in {"true", "false"}:
                        raise ValueError(f"Invalid boolean setting for {key}: {raw_value!r}")
                    val = lowered
            else:
                val = str(raw_value)
            normalized.append((key, val, now))

        with self._connect() as conn:
            conn.executemany(
                """
                INSERT INTO app_settings (key, value, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at = excluded.updated_at
                """,
                normalized,
            )
            rows = conn.execute("SELECT key, value FROM app_settings").fetchall()
            return {r["key"]: r["value"] for r in rows}

    def list_manifest(self, since: str | None = None) -> SyncManifestResponse:
        since_dt = _parse_iso_utc(since) if since else None
        with self._connect() as conn:
            ready_rows = conn.execute(
                """
                SELECT * FROM map_videos
                WHERE deleted_at IS NULL AND status = 'ready'
                ORDER BY created_at ASC, map_number ASC
                """
            ).fetchall()
            map_rows = [
                r
                for r in ready_rows
                if since_dt is None or _parse_iso_utc(r["updated_at"]) >= since_dt
            ]
            map_ids = [r["id"] for r in map_rows]
            included_series_ids = {r["series_id"] for r in map_rows}

            series_rows = conn.execute(
                "SELECT * FROM series ORDER BY match_date DESC, created_at DESC"
            ).fetchall()
            filtered_series = [
                SeriesSummary.model_validate(dict(r))
                for r in series_rows
                if since_dt is None
                or _parse_iso_utc(r["updated_at"]) >= since_dt
                or r["id"] in included_series_ids
            ]

            deleted_rows = conn.execute(
                "SELECT id, updated_at, deleted_at FROM map_videos WHERE deleted_at IS NOT NULL ORDER BY id ASC"
            ).fetchall()
            deleted_ids = [
                r["id"]
                for r in deleted_rows
                if since_dt is None
                or _parse_iso_utc(r["updated_at"]) >= since_dt
                or _parse_iso_utc(r["deleted_at"]) >= since_dt
            ]

            player_stats: dict[str, list[PlayerStatItem]] = {}
            if map_ids:
                placeholders = ",".join("?" for _ in map_ids)
                stat_rows = conn.execute(
                    f"""
                    SELECT * FROM player_stats
                    WHERE map_video_id IN ({placeholders})
                    ORDER BY map_video_id ASC, team_side ASC, slot_order ASC
                    """,
                    map_ids,
                ).fetchall()
                for row in stat_rows:
                    item = PlayerStatItem.model_validate(dict(row))
                    player_stats.setdefault(row["map_video_id"], []).append(item)

        return SyncManifestResponse(
            generated_at=_utc_now_iso(),
            series=filtered_series,
            map_videos=[MapVideoSummary.model_validate(dict(r)) for r in map_rows],
            player_stats=player_stats,
            deleted_ids=deleted_ids,
            latest_apk=None,
        )
