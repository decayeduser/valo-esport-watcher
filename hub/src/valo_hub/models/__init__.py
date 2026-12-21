from __future__ import annotations

from valo_hub.models.ids import generate_video_id, is_valid_video_id
from valo_hub.models.schemas import (
    ApkMeta,
    AppSettingsModel,
    MapDetail,
    MapStatus,
    MapVideoSummary,
    MobileQuality,
    PlayerStatItem,
    SeriesFormat,
    SeriesSlot,
    SeriesSummary,
    SeriesWithMaps,
    SyncManifestResponse,
    TeamComps,
    TeamSide,
    WatchProgressItem,
    WatchProgressRecord,
)
from valo_hub.models.urls import (
    ALLOWED_VLR_HOSTS,
    ALLOWED_YOUTUBE_HOSTS,
    is_allowed_youtube_url,
    validate_vlr_url,
    validate_youtube_url,
)

__all__ = [
    "ALLOWED_VLR_HOSTS",
    "ALLOWED_YOUTUBE_HOSTS",
    "ApkMeta",
    "AppSettingsModel",
    "MapDetail",
    "MapStatus",
    "MapVideoSummary",
    "MobileQuality",
    "PlayerStatItem",
    "SeriesFormat",
    "SeriesSlot",
    "SeriesSummary",
    "SeriesWithMaps",
    "SyncManifestResponse",
    "TeamComps",
    "TeamSide",
    "WatchProgressItem",
    "WatchProgressRecord",
    "generate_video_id",
    "is_allowed_youtube_url",
    "is_valid_video_id",
    "validate_vlr_url",
    "validate_youtube_url",
]
