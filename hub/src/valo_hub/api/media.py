from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import mimetypes
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import StreamingResponse

from valo_hub.api.auth import require_lan_or_local_auth
from valo_hub.models.ids import is_valid_video_id

_STREAM_CHUNK_SIZE = 64 * 1024

router = APIRouter(
    prefix="/api/media",
    tags=["media"],
    dependencies=[Depends(require_lan_or_local_auth)],
)


def _resolve_contained_file(base_dir: Path, file_name: str | None) -> Path:
    if not file_name or not isinstance(file_name, str):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Media file not found",
        )
    if (
        "/" in file_name
        or "\\" in file_name
        or "\x00" in file_name
        or ".." in file_name
        or file_name in (".", "..")
        or Path(file_name).name != file_name
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid media file name",
        )
    root = base_dir.resolve()
    target = (base_dir / file_name).resolve()
    if not target.is_relative_to(root):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid media file path",
        )
    if not target.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Media file not found",
        )
    return target


def _parse_byte_range(range_header: str, file_size: int) -> tuple[int, int] | None:
    unit, sep, spec = range_header.strip().partition("=")
    if not sep or unit.lower() != "bytes":
        return None
    spec = spec.strip()
    if "," in spec or spec.count("-") != 1:
        return None
    if file_size <= 0:
        return None

    start_str, end_str = spec.split("-", 1)
    start_str = start_str.strip()
    end_str = end_str.strip()

    if not start_str and not end_str:
        return None

    if not start_str:
        if not (end_str.isascii() and end_str.isdigit()):
            return None
        suffix_len = int(end_str)
        if suffix_len <= 0:
            return None
        return max(0, file_size - suffix_len), file_size - 1

    if not (start_str.isascii() and start_str.isdigit()):
        return None
    start = int(start_str)
    if start >= file_size:
        return None

    if not end_str:
        return start, file_size - 1

    if not (end_str.isascii() and end_str.isdigit()):
        return None
    end = int(end_str)
    if start > end:
        return None
    return start, min(end, file_size - 1)


async def _iter_file_range(
    path: Path,
    start: int,
    length: int,
    chunk_size: int = _STREAM_CHUNK_SIZE,
) -> AsyncIterator[bytes]:
    if length <= 0:
        return
    fh = await asyncio.to_thread(path.open, "rb")
    try:
        if start > 0:
            await asyncio.to_thread(fh.seek, start)
        remaining = length
        while remaining > 0:
            to_read = min(chunk_size, remaining)
            chunk = await asyncio.to_thread(fh.read, to_read)
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk
    finally:
        await asyncio.to_thread(fh.close)


def stream_file_with_range(
    path: Path,
    range_header: str | None,
    media_type: str,
) -> Response:
    stat = path.stat()
    file_size = stat.st_size
    etag = f'"{stat.st_mtime_ns:x}-{file_size:x}"'
    common_headers = {
        "Accept-Ranges": "bytes",
        "ETag": etag,
    }

    if not range_header or not range_header.strip():
        return StreamingResponse(
            _iter_file_range(path, 0, file_size),
            status_code=status.HTTP_200_OK,
            media_type=media_type,
            headers={**common_headers, "Content-Length": str(file_size)},
        )

    byte_range = _parse_byte_range(range_header, file_size)
    if byte_range is None:
        return Response(
            status_code=status.HTTP_416_RANGE_NOT_SATISFIABLE,
            headers={**common_headers, "Content-Range": f"bytes */{file_size}"},
        )

    start, end = byte_range
    content_length = end - start + 1
    return StreamingResponse(
        _iter_file_range(path, start, content_length),
        status_code=status.HTTP_206_PARTIAL_CONTENT,
        media_type=media_type,
        headers={
            **common_headers,
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Content-Length": str(content_length),
        },
    )


def _get_map_video_or_error(request: Request, map_id: str) -> dict:
    if not is_valid_video_id(map_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid video ID format",
        )
    detail = request.app.state.repo.get_map_detail(map_id)
    if detail is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Map video not found: {map_id}",
        )
    return detail["map_video"]


@router.get("/{map_id}/thumbnail")
async def get_map_thumbnail(map_id: str, request: Request) -> Response:
    map_video = _get_map_video_or_error(request, map_id)
    thumb_name = map_video.get("thumbnail_file_name")
    target = _resolve_contained_file(request.app.state.paths.thumbnails_dir, thumb_name)
    media_type = mimetypes.guess_type(target.name)[0] or "image/jpeg"
    return stream_file_with_range(target, request.headers.get("range"), media_type)


@router.get("/{map_id}/video")
async def get_map_video(
    map_id: str,
    request: Request,
    variant: Literal["mobile", "original"] = "mobile",
) -> Response:
    map_video = _get_map_video_or_error(request, map_id)
    if variant == "mobile":
        file_name = map_video.get("mobile_file_name")
        if file_name is None:
            file_name = map_video.get("pc_file_name")
    else:
        file_name = map_video.get("pc_file_name")

    target = _resolve_contained_file(request.app.state.paths.videos_dir, file_name)
    media_type = mimetypes.guess_type(target.name)[0] or "video/mp4"
    return stream_file_with_range(target, request.headers.get("range"), media_type)
