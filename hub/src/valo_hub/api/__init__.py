from __future__ import annotations

from valo_hub.api.apk import router as apk_router
from valo_hub.api.auth import require_lan_or_local_auth, require_loopback_only
from valo_hub.api.catalog import router as catalog_router
from valo_hub.api.ingest import router as ingest_router
from valo_hub.api.media import router as media_router
from valo_hub.api.sync import router as sync_router

__all__ = [
    "apk_router",
    "catalog_router",
    "ingest_router",
    "media_router",
    "require_lan_or_local_auth",
    "require_loopback_only",
    "sync_router",
]
