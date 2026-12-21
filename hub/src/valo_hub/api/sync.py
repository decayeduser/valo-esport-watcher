from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field

from valo_hub.api.apk import load_latest_apk_meta
from valo_hub.api.auth import require_lan_or_local_auth
from valo_hub.models.schemas import SyncManifestResponse, WatchProgressItem

router = APIRouter(
    prefix="/api/sync",
    tags=["sync"],
    dependencies=[Depends(require_lan_or_local_auth)],
)


class SyncProgressRequest(BaseModel):
    items: list[WatchProgressItem] = Field(default_factory=list)


@router.post("/progress")
async def sync_watch_progress(
    payload: SyncProgressRequest,
    request: Request,
) -> dict[str, Any]:
    try:
        merged = request.app.state.repo.merge_watch_progress(payload.items)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    return {"merged": [rec.model_dump() for rec in merged]}


@router.get("/manifest", response_model=SyncManifestResponse)
async def get_sync_manifest(
    request: Request,
    since: str | None = None,
) -> SyncManifestResponse:
    try:
        manifest = request.app.state.repo.list_manifest(since)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc

    try:
        apk_entry = load_latest_apk_meta(request.app.state.paths.apk_dir)
    except ValueError:
        apk_entry = None
    if apk_entry is not None:
        manifest = manifest.model_copy(update={"latest_apk": apk_entry[0]})
    return manifest
