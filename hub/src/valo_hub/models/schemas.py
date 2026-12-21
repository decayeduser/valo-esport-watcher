from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

SeriesFormat = Literal["BO1", "BO3", "BO5"]
MapStatus = Literal["queued", "downloading", "processing", "ready", "failed", "needs_review"]
TeamSide = Literal["A", "B"]
MobileQuality = Literal["720p_mobile", "original"]


class PlayerStatItem(BaseModel):
    team_side: TeamSide
    slot_order: int = Field(ge=1, le=5)
    player_name: str
    agent_name: str
    rating: float | None = None
    acs: int | None = None
    kills: int = 0
    deaths: int = 0
    assists: int = 0
    kd_diff: int = 0
    kast_pct: int | None = None
    adr: int | None = None
    hs_pct: int | None = None
    first_kills: int | None = None
    first_deaths: int | None = None


class TeamComps(BaseModel):
    team_a: list[str] = Field(default_factory=list)
    team_b: list[str] = Field(default_factory=list)


class SeriesSlot(BaseModel):
    map_number: int = Field(ge=1, le=5)
    map_video_id: str | None = None
    map_name: str | None = None
    status: MapStatus | None = None
    available: bool | None = False
    spoiler_protected: bool = False


class MapVideoSummary(BaseModel):
    id: str
    series_id: str
    map_number: int = Field(ge=1, le=5)
    map_name: str
    title: str
    team_a_score: int = 0
    team_b_score: int = 0
    team_a_atk_score: int | None = None
    team_a_def_score: int | None = None
    team_b_atk_score: int | None = None
    team_b_def_score: int | None = None
    youtube_url: str | None = None
    youtube_video_id: str | None = None
    youtube_section: str | None = None
    duration_sec: int | None = None
    pc_file_name: str | None = None
    pc_file_size: int | None = None
    pc_sha256: str | None = None
    mobile_file_name: str | None = None
    mobile_file_size: int | None = None
    mobile_sha256: str | None = None
    thumbnail_file_name: str | None = None
    status: MapStatus = "queued"
    error_message: str | None = None
    created_at: str
    updated_at: str
    deleted_at: str | None = None
    team_comps: TeamComps | None = None


class SeriesSummary(BaseModel):
    id: str
    vlr_match_id: str | None = None
    vlr_url: str | None = None
    title: str
    tournament: str
    stage: str | None = None
    match_date: str
    format: SeriesFormat
    team_a_name: str
    team_a_tag: str
    team_b_name: str
    team_b_tag: str
    team_a_series_score: int = 0
    team_b_series_score: int = 0
    veto_text: str | None = None
    created_at: str
    updated_at: str
    map_count: int | None = None
    ready_map_count: int | None = None


class SeriesWithMaps(BaseModel):
    series: SeriesSummary
    maps: list[MapVideoSummary]
    slots: list[SeriesSlot] = Field(default_factory=list)


class WatchProgressItem(BaseModel):
    map_video_id: str
    position_sec: float = Field(default=0.0, ge=0.0)
    completed: bool = False
    updated_at: str | None = None


class WatchProgressRecord(BaseModel):
    map_video_id: str
    position_sec: float = Field(default=0.0, ge=0.0)
    completed: bool = False
    updated_at: str


class MapDetail(BaseModel):
    map_video: MapVideoSummary
    series: SeriesSummary
    team_comps: TeamComps
    player_stats: list[PlayerStatItem]
    slots: list[SeriesSlot] = Field(default_factory=list)
    watch_progress: WatchProgressRecord | None = None


class ApkMeta(BaseModel):
    version_code: int
    version_name: str
    file_name: str
    sha256: str
    release_notes: str = ""
    file_size: int | None = None


class SyncManifestResponse(BaseModel):
    generated_at: str
    series: list[SeriesSummary]
    map_videos: list[MapVideoSummary]
    player_stats: dict[str, list[PlayerStatItem]]
    deleted_ids: list[str]
    latest_apk: ApkMeta | None = None


class AppSettingsModel(BaseModel):
    pair_token: str
    pair_pin: str
    mobile_quality: MobileQuality = "720p_mobile"
    pc_max_height: str = "1080"
    spoiler_shield_default: bool = True
    hide_duration_in_spoiler: bool = True
    hub_port: int = Field(default=8742, ge=1, le=65535)
