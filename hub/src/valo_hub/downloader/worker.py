from __future__ import annotations

import asyncio
from collections import deque
import hashlib
import logging
import os
from pathlib import Path
import re
import shutil
import subprocess
import threading
from typing import Any

from valo_hub.config import DataPaths
from valo_hub.db.repository import HubRepository
from valo_hub.downloader.youtube import (
    resolve_tool_path,
    terminate_async_process,
    validate_youtube_section,
    validate_youtube_url,
)

logger = logging.getLogger(__name__)

_PROGRESS_RE = re.compile(
    r"\[download\]\s+(\d+(?:\.\d+)?)%(?:.*?\bat\s+(\S+))?(?:.*?\bETA\s+(\S+))?"
)
_SHA256_CHUNK_SIZE = 65536


def compute_sha256(path: Path, chunk_size: int = _SHA256_CHUNK_SIZE) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(chunk_size)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _parse_pc_max_height(raw_value: str | None) -> int:
    if raw_value is None:
        return 1080
    try:
        height = int(raw_value)
    except (TypeError, ValueError):
        return 1080
    return max(360, min(2160, height))


def _run_sync_subprocess(
    cmd: list[str], *, timeout_sec: float
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout_sec,
        check=False,
    )


async def _run_async_subprocess(
    cmd: list[str], *, timeout_sec: float
) -> tuple[int, str, str]:
    proc: asyncio.subprocess.Process | None = None
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout_bytes, stderr_bytes = await asyncio.wait_for(
            proc.communicate(), timeout=timeout_sec
        )
        return (
            proc.returncode or 0,
            stdout_bytes.decode("utf-8", errors="replace"),
            stderr_bytes.decode("utf-8", errors="replace"),
        )
    except asyncio.TimeoutError as exc:
        await terminate_async_process(proc)
        raise RuntimeError(f"{Path(cmd[0]).name} timed out after {timeout_sec}s") from exc
    except BaseException:
        await terminate_async_process(proc)
        raise


def _first_version_line(tool_path: str, arg: str) -> str | None:
    try:
        result = _run_sync_subprocess([tool_path, arg], timeout_sec=5)
    except (OSError, subprocess.SubprocessError):
        return None
    if result.returncode != 0:
        return None
    for line in (result.stdout or result.stderr).splitlines():
        cleaned = line.strip()
        if cleaned:
            return cleaned
    return None


def _ffprobe_duration_cmd(ffprobe: str, video_path: Path) -> list[str]:
    return [
        ffprobe,
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(video_path),
    ]


def _parse_duration_output(raw_stdout: str) -> int | None:
    raw = raw_stdout.strip()
    if not raw or raw.upper() == "N/A":
        return None
    try:
        duration = float(raw)
    except ValueError:
        return None
    if duration <= 0:
        return None
    return max(1, int(round(duration)))


def _thumbnail_seek_sec(duration_sec: int | None) -> int:
    return min(60, max(1, duration_sec // 10)) if duration_sec and duration_sec >= 10 else 0


def _thumbnail_cmd(ffmpeg: str, video_path: Path, thumb_tmp: Path, seek_sec: int) -> list[str]:
    return [
        ffmpeg,
        "-y",
        "-ss",
        str(seek_sec),
        "-i",
        str(video_path),
        "-frames:v",
        "1",
        "-vf",
        "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2",
        "-q:v",
        "3",
        str(thumb_tmp),
    ]


def _remux_to_mp4_cmd(ffmpeg: str, source_path: Path, output_tmp: Path) -> list[str]:
    return [
        ffmpeg,
        "-y",
        "-i",
        str(source_path),
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        str(output_tmp),
    ]


def _transcode_to_mp4_cmd(ffmpeg: str, source_path: Path, output_tmp: Path) -> list[str]:
    return [
        ffmpeg,
        "-y",
        "-i",
        str(source_path),
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        str(output_tmp),
    ]


def _mobile_transcode_cmd(ffmpeg: str, source_path: Path, mobile_tmp: Path) -> list[str]:
    return [
        ffmpeg,
        "-y",
        "-i",
        str(source_path),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "24",
        "-pix_fmt",
        "yuv420p",
        "-vf",
        "scale=-2:720",
        "-r",
        "30",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        str(mobile_tmp),
    ]


class DownloadWorker:
    def __init__(self, repo: HubRepository, paths: DataPaths) -> None:
        self.repo = repo
        self.paths = paths
        self._queue: asyncio.Queue[str] | None = None
        self._queue_lock = threading.Lock()
        self._pending: list[str] = []
        self._queued_ids: set[str] = set()
        self._task: asyncio.Task[None] | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._progress: dict[str, dict[str, Any]] = {}

    async def start(self) -> None:
        self.paths.ensure_dirs()
        loop = asyncio.get_running_loop()
        with self._queue_lock:
            self._loop = loop
            if self._queue is None:
                self._queue = asyncio.Queue()
            while self._pending:
                self._queue.put_nowait(self._pending.pop(0))
            if self._task is None or self._task.done():
                self._task = asyncio.create_task(
                    self._run_loop(), name="valo-hub-download-worker"
                )

    async def stop(self) -> None:
        with self._queue_lock:
            task = self._task
            self._task = None
            self._loop = None
        if task is not None:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    async def _run_loop(self) -> None:
        assert self._queue is not None
        while True:
            map_id = await self._queue.get()
            try:
                await self.process_map_download(map_id)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.exception("Unhandled download worker error for map %s", map_id)
                detail = self.repo.get_map_detail(map_id)
                series_id = detail["map_video"]["series_id"] if detail else ""
                self._fail_map(map_id, series_id, str(exc))
            finally:
                with self._queue_lock:
                    self._queued_ids.discard(map_id)
                self._queue.task_done()

    def _set_progress(
        self,
        map_id: str,
        *,
        status: str,
        stage: str,
        percent: float,
        speed: str | None = None,
        eta: str | None = None,
        error_message: str | None = None,
    ) -> None:
        self._progress[map_id] = {
            "status": status,
            "stage": stage,
            "percent": round(max(0.0, min(100.0, percent)), 1),
            "speed": speed,
            "eta": eta,
            "error_message": error_message,
        }

    def _fail_map(self, map_id: str, series_id: str, message: str) -> dict[str, Any]:
        del series_id  # retained for explicit caller readability
        error_text = (message or "Download failed").strip()
        updated = self.repo.update_map_status(map_id, "failed", error_message=error_text)
        self._set_progress(
            map_id,
            status="failed",
            stage="failed",
            percent=0.0,
            error_message=error_text,
        )
        if updated is None:
            raise KeyError(f"Map video not found: {map_id}")
        return updated

    def enqueue_map_download(self, map_id: str) -> bool:
        detail = self.repo.get_map_detail(map_id)
        if detail is None:
            raise KeyError(f"Map video not found: {map_id}")
        map_row = detail["map_video"]
        # Validate strictly before accepting into the queue.
        validate_youtube_url(map_row.get("youtube_url") or "")
        validate_youtube_section(map_row.get("youtube_section"))

        with self._queue_lock:
            if map_id in self._queued_ids:
                return False
            self._queued_ids.add(map_id)

        try:
            self.repo.update_map_status(map_id, "queued", error_message=None)
            self._set_progress(map_id, status="queued", stage="queued", percent=0.0)
            with self._queue_lock:
                queue = self._queue
                loop = self._loop
                if queue is not None and loop is not None:
                    try:
                        running_loop = asyncio.get_running_loop()
                    except RuntimeError:
                        running_loop = None
                    if running_loop is loop:
                        queue.put_nowait(map_id)
                    else:
                        loop.call_soon_threadsafe(queue.put_nowait, map_id)
                else:
                    self._pending.append(map_id)
        except BaseException:
            with self._queue_lock:
                self._queued_ids.discard(map_id)
            raise
        return True

    def detect_tool_versions(self) -> tuple[str | None, str | None]:
        yt_dlp = resolve_tool_path("yt-dlp")
        ffmpeg = resolve_tool_path("ffmpeg")
        yt_dlp_ver = _first_version_line(yt_dlp, "--version") if yt_dlp else None
        ffmpeg_ver = _first_version_line(ffmpeg, "-version") if ffmpeg else None
        return yt_dlp_ver, ffmpeg_ver

    def get_job_progress(self, series_id: str) -> dict[str, Any]:
        maps = self.repo.list_map_videos(series_id=series_id)
        entries: list[dict[str, Any]] = []
        for row in maps:
            map_id = row["id"]
            live = self._progress.get(map_id)
            default_percent = 100.0 if row["status"] == "ready" else 0.0
            entries.append(
                {
                    "map_video_id": map_id,
                    "map_number": row["map_number"],
                    "map_name": row["map_name"],
                    "status": row["status"],
                    "stage": live["stage"] if live else row["status"],
                    "percent": live["percent"] if live else default_percent,
                    "speed": live["speed"] if live else None,
                    "eta": live["eta"] if live else None,
                    "error_message": row["error_message"],
                }
            )
        return {"series_id": series_id, "maps": entries}

    async def process_map_download(self, map_id: str) -> dict[str, Any]:
        detail = self.repo.get_map_detail(map_id)
        if detail is None:
            raise KeyError(f"Map video not found: {map_id}")

        map_row = detail["map_video"]
        series_id = map_row["series_id"]
        youtube_url = map_row.get("youtube_url") or ""

        # Hard YouTube-only gate right before invoking yt-dlp.
        try:
            video_id = validate_youtube_url(youtube_url)
            section = validate_youtube_section(map_row.get("youtube_section"))
        except ValueError as exc:
            return self._fail_map(map_id, series_id, str(exc))

        yt_dlp = resolve_tool_path("yt-dlp")
        if yt_dlp is None:
            return self._fail_map(map_id, series_id, "yt-dlp executable not found")
        ffmpeg = resolve_tool_path("ffmpeg")

        settings = self.repo.get_settings()
        max_height = _parse_pc_max_height(settings.get("pc_max_height"))
        mobile_quality = settings.get("mobile_quality", "original")
        format_selector = (
            f"bestvideo[vcodec^=avc1][height<={max_height}]+bestaudio[acodec^=mp4a]"
            f"/best[height<={max_height}]/best"
        )
        canonical_url = f"https://www.youtube.com/watch?v={video_id}"

        self.paths.ensure_dirs()
        tmp_dir = self.paths.videos_dir / f".tmp-{map_id}"
        shutil.rmtree(tmp_dir, ignore_errors=True)
        tmp_dir.mkdir(parents=True, exist_ok=True)
        output_template = str(tmp_dir / f"{map_id}.%(ext)s")

        cmd = [
            yt_dlp,
            "--no-playlist",
            "--newline",
            "--format",
            format_selector,
            "--merge-output-format",
            "mp4",
        ]
        if ffmpeg is not None:
            cmd.extend(["--ffmpeg-location", str(Path(ffmpeg).parent)])
        node_bin = resolve_tool_path("node")
        if node_bin is not None:
            cmd.extend(
                ["--js-runtimes", f"node:{node_bin}", "--remote-components", "ejs:github"]
            )
        if section is not None:
            cmd.extend(["--download-sections", f"*{section}"])
        cmd.extend(["-o", output_template, "--", canonical_url])

        self.repo.update_map_status(map_id, "downloading", error_message=None)
        self._set_progress(map_id, status="downloading", stage="downloading", percent=0.0)

        proc: asyncio.subprocess.Process | None = None
        try:
            proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            tail_lines: deque[str] = deque(maxlen=20)

            async def _drain_stdout() -> None:
                if proc.stdout is None:
                    return
                while True:
                    raw = await proc.stdout.readline()
                    if not raw:
                        break
                    line = raw.decode("utf-8", errors="replace").strip()
                    if line:
                        tail_lines.append(line)
                    match = _PROGRESS_RE.search(line)
                    if match:
                        pct = float(match.group(1))
                        self._set_progress(
                            map_id,
                            status="downloading",
                            stage="downloading",
                            percent=pct,
                            speed=match.group(2),
                            eta=match.group(3),
                        )

            async def _drain_stderr() -> str:
                if proc.stderr is None:
                    return ""
                data = await proc.stderr.read()
                return data.decode("utf-8", errors="replace").strip()

            stdout_task = asyncio.create_task(_drain_stdout())
            stderr_task = asyncio.create_task(_drain_stderr())
            try:
                _, stderr_text = await asyncio.gather(stdout_task, stderr_task)
            except BaseException:
                for task in (stdout_task, stderr_task):
                    if not task.done():
                        task.cancel()
                await asyncio.gather(stdout_task, stderr_task, return_exceptions=True)
                raise
            returncode = await proc.wait()

            if returncode != 0:
                detail_msg = stderr_text or (tail_lines[-1] if tail_lines else "Unknown error")
                return self._fail_map(
                    map_id,
                    series_id,
                    f"yt-dlp exited with code {returncode}: {detail_msg}",
                )

            mp4_files = sorted(tmp_dir.glob("*.mp4"))
            if not mp4_files:
                return self._fail_map(
                    map_id,
                    series_id,
                    "yt-dlp completed without producing an MP4 output file",
                )

            pc_path = self.paths.videos_dir / f"{map_id}_pc.mp4"
            os.replace(mp4_files[0], pc_path)
        except asyncio.CancelledError:
            await terminate_async_process(proc)
            raise
        except Exception as exc:
            await terminate_async_process(proc)
            return self._fail_map(map_id, series_id, str(exc))
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)

        prebuilt_mobile_path: Path | None = None
        if mobile_quality == "720p_mobile":
            prebuilt_mobile_path = await self._download_native_720p_mobile_async(
                map_id=map_id,
                yt_dlp=yt_dlp,
                ffmpeg=ffmpeg,
                canonical_url=canonical_url,
                section=section,
            )

        try:
            return await self._finalize_media_file_async(
                map_id,
                series_id,
                pc_path,
                mobile_quality,
                prebuilt_mobile_path=prebuilt_mobile_path,
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            return self._fail_map(map_id, series_id, str(exc))

    def import_local_file(self, map_id: str, source_path: Path) -> dict[str, Any]:
        detail = self.repo.get_map_detail(map_id)
        if detail is None:
            raise KeyError(f"Map video not found: {map_id}")
        series_id = detail["map_video"]["series_id"]

        src = Path(source_path)
        if not src.is_file():
            raise FileNotFoundError(f"Source video file not found: {src}")

        self.paths.ensure_dirs()
        pc_path = self.paths.videos_dir / f"{map_id}_pc.mp4"
        pc_tmp = self.paths.videos_dir / f".{map_id}_pc.tmp.mp4"
        try:
            if src.resolve() != pc_path.resolve():
                if src.suffix.lower() != ".mp4":
                    ffmpeg = resolve_tool_path("ffmpeg")
                    if ffmpeg is None:
                        raise RuntimeError("ffmpeg executable not found")
                    remux_result = _run_sync_subprocess(
                        _remux_to_mp4_cmd(ffmpeg, src, pc_tmp), timeout_sec=3600
                    )
                    if remux_result.returncode != 0 or not pc_tmp.is_file():
                        pc_tmp.unlink(missing_ok=True)
                        transcode_result = _run_sync_subprocess(
                            _transcode_to_mp4_cmd(ffmpeg, src, pc_tmp), timeout_sec=3600
                        )
                        if transcode_result.returncode != 0 or not pc_tmp.is_file():
                            raise RuntimeError(
                                f"ffmpeg MP4 remux/transcode failed: {transcode_result.stderr.strip()}"
                            )
                else:
                    shutil.copyfile(src, pc_tmp)
                os.replace(pc_tmp, pc_path)
            mobile_quality = self.repo.get_settings().get("mobile_quality", "original")
            return self._finalize_media_file(map_id, series_id, pc_path, mobile_quality)
        except Exception as exc:
            pc_tmp.unlink(missing_ok=True)
            self._fail_map(map_id, series_id, str(exc))
            raise

    def _probe_duration_sec(self, video_path: Path) -> int | None:
        ffprobe = resolve_tool_path("ffprobe")
        if ffprobe is None:
            return None
        result = _run_sync_subprocess(
            _ffprobe_duration_cmd(ffprobe, video_path), timeout_sec=30
        )
        if result.returncode != 0:
            raise RuntimeError(f"ffprobe failed: {result.stderr.strip()}")
        return _parse_duration_output(result.stdout)

    async def _probe_duration_sec_async(self, video_path: Path) -> int | None:
        ffprobe = resolve_tool_path("ffprobe")
        if ffprobe is None:
            return None
        returncode, stdout_text, stderr_text = await _run_async_subprocess(
            _ffprobe_duration_cmd(ffprobe, video_path), timeout_sec=30.0
        )
        if returncode != 0:
            raise RuntimeError(f"ffprobe failed: {stderr_text.strip()}")
        return _parse_duration_output(stdout_text)

    def _extract_thumbnail(
        self, ffmpeg: str, video_path: Path, thumb_path: Path, duration_sec: int | None
    ) -> None:
        seek_sec = _thumbnail_seek_sec(duration_sec)
        thumb_tmp = thumb_path.with_name(f".{thumb_path.stem}.tmp.jpg")
        try:
            result = _run_sync_subprocess(
                _thumbnail_cmd(ffmpeg, video_path, thumb_tmp, seek_sec), timeout_sec=60
            )
            if result.returncode != 0 or not thumb_tmp.is_file():
                raise RuntimeError(f"ffmpeg thumbnail extraction failed: {result.stderr.strip()}")
            os.replace(thumb_tmp, thumb_path)
        finally:
            thumb_tmp.unlink(missing_ok=True)

    async def _extract_thumbnail_async(
        self, ffmpeg: str, video_path: Path, thumb_path: Path, duration_sec: int | None
    ) -> None:
        seek_sec = _thumbnail_seek_sec(duration_sec)
        thumb_tmp = thumb_path.with_name(f".{thumb_path.stem}.tmp.jpg")
        try:
            returncode, _, stderr_text = await _run_async_subprocess(
                _thumbnail_cmd(ffmpeg, video_path, thumb_tmp, seek_sec), timeout_sec=60.0
            )
            if returncode != 0 or not thumb_tmp.is_file():
                raise RuntimeError(f"ffmpeg thumbnail extraction failed: {stderr_text.strip()}")
            os.replace(thumb_tmp, thumb_path)
        finally:
            thumb_tmp.unlink(missing_ok=True)

    def _transcode_mobile_720p(
        self, ffmpeg: str, source_path: Path, mobile_path: Path
    ) -> None:
        mobile_tmp = mobile_path.with_name(f".{mobile_path.stem}.tmp.mp4")
        try:
            result = _run_sync_subprocess(
                _mobile_transcode_cmd(ffmpeg, source_path, mobile_tmp), timeout_sec=3600
            )
            if result.returncode != 0 or not mobile_tmp.is_file():
                raise RuntimeError(f"ffmpeg 720p transcode failed: {result.stderr.strip()}")
            os.replace(mobile_tmp, mobile_path)
        finally:
            mobile_tmp.unlink(missing_ok=True)

    async def _transcode_mobile_720p_async(
        self, ffmpeg: str, source_path: Path, mobile_path: Path
    ) -> None:
        mobile_tmp = mobile_path.with_name(f".{mobile_path.stem}.tmp.mp4")
        try:
            returncode, _, stderr_text = await _run_async_subprocess(
                _mobile_transcode_cmd(ffmpeg, source_path, mobile_tmp), timeout_sec=3600.0
            )
            if returncode != 0 or not mobile_tmp.is_file():
                raise RuntimeError(f"ffmpeg 720p transcode failed: {stderr_text.strip()}")
            os.replace(mobile_tmp, mobile_path)
        finally:
            mobile_tmp.unlink(missing_ok=True)

    def _commit_ready_media(
        self,
        map_id: str,
        *,
        duration_sec: int | None,
        pc_path: Path,
        pc_file_size: int,
        pc_sha256: str,
        mobile_file_name: str,
        mobile_file_size: int,
        mobile_sha256: str,
        thumb_path: Path,
    ) -> dict[str, Any]:
        updated = self.repo.update_map_media(
            map_id,
            duration_sec=duration_sec,
            pc_file_name=pc_path.name,
            pc_file_size=pc_file_size,
            pc_sha256=pc_sha256,
            mobile_file_name=mobile_file_name,
            mobile_file_size=mobile_file_size,
            mobile_sha256=mobile_sha256,
            thumbnail_file_name=thumb_path.name,
            status="ready",
            error_message=None,
        )
        if updated is None:
            raise KeyError(f"Map video not found: {map_id}")

        self._set_progress(map_id, status="ready", stage="ready", percent=100.0)
        return updated

    def _finalize_media_file(
        self,
        map_id: str,
        series_id: str,
        pc_path: Path,
        mobile_quality: str,
    ) -> dict[str, Any]:
        del series_id
        self.repo.update_map_status(map_id, "processing", error_message=None)
        self._set_progress(map_id, status="processing", stage="processing", percent=90.0)

        ffmpeg = resolve_tool_path("ffmpeg")
        if ffmpeg is None:
            raise RuntimeError("ffmpeg executable not found")

        duration_sec = self._probe_duration_sec(pc_path)
        thumb_path = self.paths.thumbnails_dir / f"{map_id}.jpg"
        self._extract_thumbnail(ffmpeg, pc_path, thumb_path, duration_sec)

        pc_file_size = pc_path.stat().st_size
        pc_sha256 = compute_sha256(pc_path)

        if mobile_quality == "720p_mobile":
            mobile_path = self.paths.videos_dir / f"{map_id}_mobile.mp4"
            self._transcode_mobile_720p(ffmpeg, pc_path, mobile_path)
            mobile_file_name = mobile_path.name
            mobile_file_size = mobile_path.stat().st_size
            mobile_sha256 = compute_sha256(mobile_path)
        else:
            mobile_file_name = pc_path.name
            mobile_file_size = pc_file_size
            mobile_sha256 = pc_sha256

        return self._commit_ready_media(
            map_id,
            duration_sec=duration_sec,
            pc_path=pc_path,
            pc_file_size=pc_file_size,
            pc_sha256=pc_sha256,
            mobile_file_name=mobile_file_name,
            mobile_file_size=mobile_file_size,
            mobile_sha256=mobile_sha256,
            thumb_path=thumb_path,
        )

    async def _download_native_720p_mobile_async(
        self,
        *,
        map_id: str,
        yt_dlp: str,
        ffmpeg: str | None,
        canonical_url: str,
        section: str | None,
    ) -> Path | None:
        tmp_dir = self.paths.videos_dir / f".tmp-{map_id}-mobile"
        shutil.rmtree(tmp_dir, ignore_errors=True)
        tmp_dir.mkdir(parents=True, exist_ok=True)
        output_template = str(tmp_dir / f"{map_id}_mobile.%(ext)s")
        cmd = [
            yt_dlp,
            "--no-playlist",
            "--newline",
            "--format",
            "bestvideo[vcodec^=avc1][height<=720]+bestaudio[acodec^=mp4a]/best[height<=720]/best",
            "--merge-output-format",
            "mp4",
        ]
        if ffmpeg is not None:
            cmd.extend(["--ffmpeg-location", str(Path(ffmpeg).parent)])
        node_bin = resolve_tool_path("node")
        if node_bin is not None:
            cmd.extend(
                ["--js-runtimes", f"node:{node_bin}", "--remote-components", "ejs:github"]
            )
        if section is not None:
            cmd.extend(["--download-sections", f"*{section}"])
        cmd.extend(["-o", output_template, "--", canonical_url])

        try:
            returncode, _, _ = await _run_async_subprocess(cmd, timeout_sec=7200.0)
            if returncode != 0:
                return None
            mp4_files = sorted(tmp_dir.glob("*.mp4"))
            if not mp4_files:
                return None
            mobile_path = self.paths.videos_dir / f"{map_id}_mobile.mp4"
            os.replace(mp4_files[0], mobile_path)
            return mobile_path
        except asyncio.CancelledError:
            raise
        except Exception:
            return None
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    async def _finalize_media_file_async(
        self,
        map_id: str,
        series_id: str,
        pc_path: Path,
        mobile_quality: str,
        *,
        prebuilt_mobile_path: Path | None = None,
    ) -> dict[str, Any]:
        del series_id
        self.repo.update_map_status(map_id, "processing", error_message=None)
        self._set_progress(map_id, status="processing", stage="processing", percent=90.0)

        ffmpeg = resolve_tool_path("ffmpeg")
        if ffmpeg is None:
            raise RuntimeError("ffmpeg executable not found")

        duration_sec = await self._probe_duration_sec_async(pc_path)
        thumb_path = self.paths.thumbnails_dir / f"{map_id}.jpg"
        await self._extract_thumbnail_async(ffmpeg, pc_path, thumb_path, duration_sec)

        pc_file_size = pc_path.stat().st_size
        pc_sha256 = await asyncio.to_thread(compute_sha256, pc_path)

        if mobile_quality == "720p_mobile":
            mobile_path = self.paths.videos_dir / f"{map_id}_mobile.mp4"
            if prebuilt_mobile_path is None or not prebuilt_mobile_path.is_file():
                await self._transcode_mobile_720p_async(ffmpeg, pc_path, mobile_path)
            else:
                mobile_path = prebuilt_mobile_path
            mobile_file_name = mobile_path.name
            mobile_file_size = mobile_path.stat().st_size
            mobile_sha256 = await asyncio.to_thread(compute_sha256, mobile_path)
        else:
            mobile_file_name = pc_path.name
            mobile_file_size = pc_file_size
            mobile_sha256 = pc_sha256

        return self._commit_ready_media(
            map_id,
            duration_sec=duration_sec,
            pc_path=pc_path,
            pc_file_size=pc_file_size,
            pc_sha256=pc_sha256,
            mobile_file_name=mobile_file_name,
            mobile_file_size=mobile_file_size,
            mobile_sha256=mobile_sha256,
            thumb_path=thumb_path,
        )
