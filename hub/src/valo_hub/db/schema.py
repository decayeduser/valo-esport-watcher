from __future__ import annotations

from datetime import datetime, timezone
import secrets
import sqlite3

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS series (
    id TEXT PRIMARY KEY,
    vlr_match_id TEXT UNIQUE,
    vlr_url TEXT,
    title TEXT NOT NULL,
    tournament TEXT NOT NULL,
    stage TEXT,
    match_date TEXT NOT NULL,
    format TEXT NOT NULL CHECK (format IN ('BO1', 'BO3', 'BO5')),
    team_a_name TEXT NOT NULL,
    team_a_tag TEXT NOT NULL,
    team_b_name TEXT NOT NULL,
    team_b_tag TEXT NOT NULL,
    team_a_series_score INTEGER NOT NULL DEFAULT 0,
    team_b_series_score INTEGER NOT NULL DEFAULT 0,
    veto_text TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS map_videos (
    id TEXT PRIMARY KEY,
    series_id TEXT NOT NULL REFERENCES series(id) ON DELETE CASCADE,
    map_number INTEGER NOT NULL CHECK (map_number BETWEEN 1 AND 5),
    map_name TEXT NOT NULL,
    title TEXT NOT NULL,
    team_a_score INTEGER NOT NULL DEFAULT 0,
    team_b_score INTEGER NOT NULL DEFAULT 0,
    team_a_atk_score INTEGER,
    team_a_def_score INTEGER,
    team_b_atk_score INTEGER,
    team_b_def_score INTEGER,
    youtube_url TEXT,
    youtube_video_id TEXT,
    youtube_section TEXT,
    duration_sec INTEGER,
    pc_file_name TEXT,
    pc_file_size INTEGER,
    pc_sha256 TEXT,
    mobile_file_name TEXT,
    mobile_file_size INTEGER,
    mobile_sha256 TEXT,
    thumbnail_file_name TEXT,
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'downloading', 'processing', 'ready', 'failed', 'needs_review')),
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_map_videos_series_id ON map_videos(series_id);
CREATE INDEX IF NOT EXISTS idx_map_videos_updated_at ON map_videos(updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_map_videos_active_slot ON map_videos(series_id, map_number) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS player_stats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    map_video_id TEXT NOT NULL REFERENCES map_videos(id) ON DELETE CASCADE,
    team_side TEXT NOT NULL CHECK (team_side IN ('A', 'B')),
    slot_order INTEGER NOT NULL CHECK (slot_order BETWEEN 1 AND 5),
    player_name TEXT NOT NULL,
    agent_name TEXT NOT NULL,
    rating REAL,
    acs INTEGER,
    kills INTEGER NOT NULL DEFAULT 0,
    deaths INTEGER NOT NULL DEFAULT 0,
    assists INTEGER NOT NULL DEFAULT 0,
    kd_diff INTEGER NOT NULL DEFAULT 0,
    kast_pct INTEGER,
    adr INTEGER,
    hs_pct INTEGER,
    first_kills INTEGER,
    first_deaths INTEGER,
    UNIQUE(map_video_id, team_side, slot_order)
);

CREATE INDEX IF NOT EXISTS idx_player_stats_map_video_id ON player_stats(map_video_id);

CREATE TABLE IF NOT EXISTS watch_progress (
    map_video_id TEXT PRIMARY KEY REFERENCES map_videos(id) ON DELETE CASCADE,
    position_sec REAL NOT NULL DEFAULT 0,
    completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"""


def default_settings() -> dict[str, str]:
    return {
        "pair_token": secrets.token_hex(16),
        "pair_pin": f"{secrets.randbelow(1_000_000):06d}",
        "mobile_quality": "720p_mobile",
        "pc_max_height": "1080",
        "spoiler_shield_default": "true",
        "hide_duration_in_spoiler": "true",
        "hub_port": "8742",
    }


def apply_schema(conn: sqlite3.Connection) -> None:
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.executescript(SCHEMA_SQL)
    now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    defaults = default_settings()
    conn.executemany(
        "INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
        [(key, value, now) for key, value in defaults.items()],
    )
