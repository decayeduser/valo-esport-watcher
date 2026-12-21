from __future__ import annotations

import json
from pathlib import Path
import re

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import ValidationError

from valo_hub.api.auth import require_lan_or_local_auth
from valo_hub.api.media import stream_file_with_range
from valo_hub.models.schemas import ApkMeta

APK_MEDIA_TYPE = "application/vnd.android.package-archive"
_SAFE_FILENAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")

router = APIRouter(
    prefix="/api/app/apk",
    tags=["apk"],
    dependencies=[Depends(require_lan_or_local_auth)],
)


def load_latest_apk_meta(apk_dir: Path) -> tuple[ApkMeta, Path] | None:
    root = apk_dir.resolve()
    meta_path = (apk_dir / "latest.json").resolve()
    if not meta_path.is_relative_to(root):
        raise ValueError("APK metadata path escapes apk_dir")
    if not meta_path.is_file():
        return None

    try:
        raw = json.loads(meta_path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            raise ValueError("latest.json must contain a JSON object")
        meta = ApkMeta.model_validate(raw)
    except (json.JSONDecodeError, UnicodeDecodeError, ValidationError, TypeError, OSError) as exc:
        raise ValueError(f"Invalid APK latest.json metadata: {exc}") from exc

    file_name = meta.file_name
    if (
        not file_name
        or "/" in file_name
        or "\\" in file_name
        or "\x00" in file_name
        or ".." in file_name
        or file_name in (".", "..")
        or Path(file_name).name != file_name
    ):
        raise ValueError(f"Invalid APK file_name: {file_name!r}")

    apk_path = (apk_dir / file_name).resolve()
    if not apk_path.is_relative_to(root):
        raise ValueError("APK file_name escapes apk_dir")
    if not apk_path.is_file():
        return None

    if meta.file_size is None:
        meta = meta.model_copy(update={"file_size": apk_path.stat().st_size})
    return meta, apk_path


@router.get("/latest", response_model=ApkMeta | None)
async def get_latest_apk(request: Request) -> ApkMeta | None:
    try:
        result = load_latest_apk_meta(request.app.state.paths.apk_dir)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    if result is None:
        return None
    return result[0]


@router.get("/download")
async def download_latest_apk(request: Request) -> Response:
    try:
        result = load_latest_apk_meta(request.app.state.paths.apk_dir)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    if result is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No APK release available",
        )
    meta, apk_path = result
    response = stream_file_with_range(
        apk_path,
        request.headers.get("range"),
        APK_MEDIA_TYPE,
    )
    if _SAFE_FILENAME_RE.fullmatch(meta.file_name):
        response.headers["Content-Disposition"] = f'attachment; filename="{meta.file_name}"'
    return response
