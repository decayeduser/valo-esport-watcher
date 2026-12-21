from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import threading
from unittest.mock import patch

import pytest

from valo_hub.config import DataPaths
from valo_hub.db import HubRepository
from valo_hub.downloader import (
    DownloadWorker,
    YouTubeCandidate,
    is_allowed_youtube_url,
    rank_youtube_candidates,
    search_youtube_candidates,
    validate_youtube_section,
    validate_youtube_url,
)


def _make_paths(tmp_path: Path) -> DataPaths:
    root = tmp_path / "data"
    paths = DataPaths(
        root=root,
        db_path=root / "db" / "library.sqlite",
        videos_dir=root / "videos",
        thumbnails_dir=root / "thumbnails",
        apk_dir=root / "apk-releases",
        logs_dir=root / "logs",
    )
    paths.ensure_dirs()
    return paths


def _make_repo_and_map(
    tmp_path: Path,
    *,
    youtube_url: str | None = "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    youtube_section: str | None = None,
    mobile_quality: str = "720p_mobile",
    map_id: str = "261220200001",
) -> tuple[HubRepository, DataPaths, dict, dict]:
    paths = _make_paths(tmp_path)
    repo = HubRepository(paths.db_path)
    repo.init_db()
    repo.update_settings({"mobile_quality": mobile_quality})
    series = repo.upsert_series(
        {
            "vlr_match_id": "429100",
            "vlr_url": "https://www.vlr.gg/429100/fnatic-vs-loud",
            "title": "FNATIC vs LOUD",
            "tournament": "VCT Masters",
            "stage": "Grand Final",
            "match_date": "2026-12-20",
            "format": "BO3",
            "team_a_name": "FNATIC",
            "team_a_tag": "FNC",
            "team_b_name": "LOUD",
            "team_b_tag": "LLL",
            "team_a_series_score": 2,
            "team_b_series_score": 1,
        }
    )
    map_row = repo.create_map_video(
        {
            "id": map_id,
            "series_id": series["id"],
            "map_number": 1,
            "map_name": "Ascent",
            "title": "FNATIC vs LOUD - Ascent",
            "team_a_score": 13,
            "team_b_score": 9,
            "youtube_url": youtube_url,
            "youtube_video_id": "dQw4w9WgXcQ" if youtube_url and "youtube" in youtube_url else None,
            "youtube_section": youtube_section,
            "status": "queued",
        }
    )
    return repo, paths, series, map_row


def _create_synthetic_mp4(dest: Path) -> Path:
    ffmpeg = shutil.which("ffmpeg")
    assert ffmpeg is not None, "ffmpeg must be installed to run synthetic media tests"
    result = subprocess.run(
        [
            ffmpeg,
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc=duration=1:size=1280x720:rate=30",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-shortest",
            str(dest),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    assert result.returncode == 0, f"ffmpeg synthetic generation failed: {result.stderr}"
    return dest


class _FakeAsyncProcess:
    def __init__(
        self,
        *,
        returncode: int = 0,
        stdout_lines: list[bytes] | None = None,
        stderr_data: bytes = b"",
        hang: bool = False,
        started_event: asyncio.Event | None = None,
        stdout_error: Exception | None = None,
    ) -> None:
        self._final_returncode = returncode
        self.returncode: int | None = None
        self._stdout_lines = list(stdout_lines or [])
        self._stderr_data = stderr_data
        self._hang = hang
        self._started_event = started_event
        self._stdout_error = stdout_error
        self._killed_event = asyncio.Event()
        self.stdout = self._LineReader(self)
        self.stderr = self._BytesReader(self)
        self.killed = False
        self.waited = False

    class _LineReader:
        def __init__(self, proc: _FakeAsyncProcess) -> None:
            self._proc = proc

        async def readline(self) -> bytes:
            if self._proc._started_event is not None:
                self._proc._started_event.set()
            if self._proc._stdout_error is not None:
                raise self._proc._stdout_error
            if self._proc._hang:
                await self._proc._killed_event.wait()
                return b""
            if not self._proc._stdout_lines:
                return b""
            return self._proc._stdout_lines.pop(0)

    class _BytesReader:
        def __init__(self, proc: _FakeAsyncProcess) -> None:
            self._proc = proc
            self._read = False

        async def read(self) -> bytes:
            if self._proc._started_event is not None:
                self._proc._started_event.set()
            if self._proc._hang:
                await self._proc._killed_event.wait()
            if self._read:
                return b""
            self._read = True
            return self._proc._stderr_data

    async def communicate(self) -> tuple[bytes, bytes]:
        if self._started_event is not None:
            self._started_event.set()
        if self._hang:
            await self._killed_event.wait()
        self.returncode = -9 if self.killed else self._final_returncode
        return b"".join(self._stdout_lines), self._stderr_data

    async def wait(self) -> int:
        self.waited = True
        self.returncode = -9 if self.killed else self._final_returncode
        return self.returncode

    def kill(self) -> None:
        self.killed = True
        self._killed_event.set()


@pytest.mark.parametrize(
    "bad_url",
    [
        "https://www.twitch.tv/videos/123456789",
        "https://kick.com/video/abc",
        "https://youtube.com.attacker.example/watch?v=dQw4w9WgXcQ",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "https://www.youtube.com/@ValorantEsports",
        "https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://youtu.be/dQw4w9WgXcQ/extra",
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ&v=other123456",
    ],
)
def test_validate_youtube_url_rejects_non_youtube_and_spoofs(bad_url: str) -> None:
    # Review Focus #1
    with pytest.raises(ValueError):
        validate_youtube_url(bad_url)
    assert is_allowed_youtube_url(bad_url) is False


def test_validate_youtube_url_accepts_canonical_and_short_forms() -> None:
    assert (
        validate_youtube_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s")
        == "dQw4w9WgXcQ"
    )
    assert validate_youtube_url("https://youtu.be/dQw4w9WgXcQ") == "dQw4w9WgXcQ"
    assert (
        validate_youtube_url("https://m.youtube.com/watch?v=dQw4w9WgXcQ")
        == "dQw4w9WgXcQ"
    )
    assert is_allowed_youtube_url("https://youtu.be/dQw4w9WgXcQ") is True


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (None, None),
        ("", None),
        ("   ", None),
        ("00:10-01:20", "00:10-01:20"),
        ("5:00-52:30", "5:00-52:30"),
        ("00:05:00-00:52:30", "00:05:00-00:52:30"),
        ("1:02:03-1:45:00", "1:02:03-1:45:00"),
    ],
)
def test_validate_youtube_section_accepts_valid_ranges(
    raw: str | None, expected: str | None
) -> None:
    assert validate_youtube_section(raw) == expected


@pytest.mark.parametrize(
    "bad_section",
    [
        "--exec id",
        "-00:10-01:00",
        "*00:10-01:00",
        "00:50:00-00:10:00",
        "00:10-00:10",
        "00:75-02:00",
        "1:75:00-2:00:00",
        "00:10-01:00; rm -rf /",
        "00:10-inf",
    ],
)
def test_validate_youtube_section_rejects_invalid_or_injections(
    bad_section: str,
) -> None:
    with pytest.raises(ValueError):
        validate_youtube_section(bad_section)


def test_rank_youtube_candidates_prefers_official_single_map_and_flags_full_broadcast() -> None:
    ranked = rank_youtube_candidates(
        [
            {
                "id": "aaaaaaaaaaa",
                "title": "FNATIC vs LOUD Full Match",
                "channel": "VCT",
                "duration": 9600,
            },
            {
                "id": "bbbbbbbbbbb",
                "title": "FNATIC vs LOUD - Map 1 Ascent | VCT Masters",
                "channel": "VALORANT Champions Tour",
                "duration": 3100,
                "thumbnail": "https://i.ytimg.com/vi/bbbbbbbbbbb/hqdefault.jpg",
            },
            {
                "id": "ccccccccccc",
                "url": "https://www.twitch.tv/videos/999999",
                "title": "FNATIC vs LOUD - Map 1 Ascent | VCT Masters",
                "channel": "VALORANT Champions Tour",
                "duration": 3100,
            },
        ],
        team_a="FNATIC",
        team_b="LOUD",
        map_name="Ascent",
        map_number=1,
        tournament="VCT Masters",
    )
    assert len(ranked) == 2
    assert isinstance(ranked[0], YouTubeCandidate)
    assert ranked[0].video_id == "bbbbbbbbbbb"
    assert ranked[0].score >= 0.70
    assert ranked[0].is_full_broadcast_warning is False
    assert ranked[0].url == "https://www.youtube.com/watch?v=bbbbbbbbbbb"
    assert ranked[0].thumbnail_url == "https://i.ytimg.com/vi/bbbbbbbbbbb/hqdefault.jpg"
    assert ranked[1].video_id == "aaaaaaaaaaa"
    assert ranked[1].is_full_broadcast_warning is True


async def test_search_youtube_candidates_parses_jsonl_and_validates_query() -> None:
    captured_cmd: list[str] = []
    jsonl = (
        json.dumps(
            {
                "id": "bbbbbbbbbbb",
                "url": "https://www.youtube.com/watch?v=bbbbbbbbbbb",
                "title": "FNATIC vs LOUD Map 1",
                "channel": "VALORANT Champions Tour",
                "duration": 3100,
            }
        )
        + "\n"
        + json.dumps(
            {
                "id": "badbadbad01",
                "url": "https://www.twitch.tv/videos/12345",
                "title": "Spoofed Twitch Entry",
                "duration": 3100,
            }
        )
        + "\n"
    ).encode("utf-8")

    async def fake_exec(*cmd: str, **kwargs: object) -> _FakeAsyncProcess:
        captured_cmd.extend(cmd)
        return _FakeAsyncProcess(returncode=0, stdout_lines=[jsonl])

    with patch("valo_hub.downloader.youtube.asyncio.create_subprocess_exec", side_effect=fake_exec):
        results = await search_youtube_candidates("FNATIC vs LOUD Ascent", limit=5)

    assert "--dump-json" in captured_cmd
    assert "--flat-playlist" in captured_cmd
    assert "--" in captured_cmd
    assert "ytsearch5:FNATIC vs LOUD Ascent" in captured_cmd
    assert len(results) == 1
    assert results[0]["id"] == "bbbbbbbbbbb"

    with pytest.raises(ValueError):
        await search_youtube_candidates("   ")
    with pytest.raises(ValueError):
        await search_youtube_candidates("FNATIC", limit=0)


async def test_search_youtube_candidates_raises_on_ytdlp_failure() -> None:
    async def fake_exec(*cmd: str, **kwargs: object) -> _FakeAsyncProcess:
        return _FakeAsyncProcess(returncode=1, stderr_data=b"network unreachable")

    with patch("valo_hub.downloader.youtube.asyncio.create_subprocess_exec", side_effect=fake_exec):
        with pytest.raises(RuntimeError, match="network unreachable"):
            await search_youtube_candidates("FNATIC vs LOUD")


def test_detect_tool_versions_reports_installed_and_missing_tools(tmp_path: Path) -> None:
    repo, paths, _, _ = _make_repo_and_map(tmp_path)
    worker = DownloadWorker(repo, paths)
    ytdlp_ver, ffmpeg_ver = worker.detect_tool_versions()
    assert ytdlp_ver is not None and len(ytdlp_ver) > 0
    assert ffmpeg_ver is not None and "ffmpeg" in ffmpeg_ver.lower()

    with patch("valo_hub.downloader.worker.resolve_tool_path", return_value=None):
        assert worker.detect_tool_versions() == (None, None)


def test_enqueue_map_download_rejects_non_youtube_url(tmp_path: Path) -> None:
    repo, paths, _, map_row = _make_repo_and_map(
        tmp_path, youtube_url="https://www.twitch.tv/videos/123456789"
    )
    worker = DownloadWorker(repo, paths)
    with pytest.raises(ValueError):
        worker.enqueue_map_download(map_row["id"])


async def test_process_map_download_rejects_non_youtube_without_invoking_ytdlp(
    tmp_path: Path,
) -> None:
    repo, paths, series, map_row = _make_repo_and_map(
        tmp_path, youtube_url="https://youtube.com.attacker.example/watch?v=dQw4w9WgXcQ"
    )
    worker = DownloadWorker(repo, paths)
    called = False

    async def fail_if_called(*cmd: str, **kwargs: object) -> _FakeAsyncProcess:
        nonlocal called
        called = True
        raise AssertionError("yt-dlp must never be called for non-YouTube URLs")

    with patch("valo_hub.downloader.worker.asyncio.create_subprocess_exec", side_effect=fail_if_called):
        updated = await worker.process_map_download(map_row["id"])

    assert called is False
    assert updated["status"] == "failed"
    assert updated["error_message"] is not None
    assert "host" in updated["error_message"].lower() or "youtube" in updated["error_message"].lower()
    progress = worker.get_job_progress(series["id"])
    assert progress["maps"][0]["status"] == "failed"


async def test_process_map_download_handles_ytdlp_error(tmp_path: Path) -> None:
    repo, paths, series, map_row = _make_repo_and_map(
        tmp_path, youtube_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    )
    worker = DownloadWorker(repo, paths)

    async def fake_exec(*cmd: str, **kwargs: object) -> _FakeAsyncProcess:
        return _FakeAsyncProcess(
            returncode=1,
            stdout_lines=[b"[download]  12.5% of 100.00MiB at 5.00MiB/s ETA 00:18\n"],
            stderr_data=b"ERROR: Video unavailable\n",
        )

    with patch("valo_hub.downloader.worker.asyncio.create_subprocess_exec", side_effect=fake_exec):
        updated = await worker.process_map_download(map_row["id"])

    assert updated["status"] == "failed"
    assert "Video unavailable" in (updated["error_message"] or "")
    tmp_dir = paths.videos_dir / f".tmp-{map_row['id']}"
    assert not tmp_dir.exists()
    progress = worker.get_job_progress(series["id"])
    assert progress["maps"][0]["status"] == "failed"


async def test_process_map_download_success_pipeline(tmp_path: Path) -> None:
    repo, paths, series, map_row = _make_repo_and_map(
        tmp_path,
        youtube_url="https://youtu.be/dQw4w9WgXcQ",
        youtube_section="00:00-00:01",
    )
    worker = DownloadWorker(repo, paths)
    captured_cmd: list[str] = []
    real_create_subprocess_exec = asyncio.create_subprocess_exec

    async def fake_exec(*cmd: str, **kwargs: object) -> object:
        if "yt-dlp" not in Path(cmd[0]).name.lower():
            return await real_create_subprocess_exec(*cmd, **kwargs)
        captured_cmd.extend(cmd)
        out_idx = cmd.index("-o") + 1
        template = cmd[out_idx]
        target = Path(template.replace("%(ext)s", "mp4"))
        target.parent.mkdir(parents=True, exist_ok=True)
        _create_synthetic_mp4(target)
        return _FakeAsyncProcess(
            returncode=0,
            stdout_lines=[
                b"[download]  50.0% of 1.00MiB at 10.00MiB/s ETA 00:01\n",
                b"[download] 100.0% of 1.00MiB at 10.00MiB/s ETA 00:00\n",
            ],
        )

    with patch("valo_hub.downloader.worker.asyncio.create_subprocess_exec", side_effect=fake_exec):
        updated = await worker.process_map_download(map_row["id"])

    assert "--no-playlist" in captured_cmd
    assert "--merge-output-format" in captured_cmd
    assert "mp4" in captured_cmd
    assert "--format" in captured_cmd
    assert "bestvideo[vcodec^=avc1][height<=1080]+bestaudio[acodec^=mp4a]/best[height<=1080]/best" in captured_cmd
    assert "--download-sections" in captured_cmd
    assert "*00:00-00:01" in captured_cmd
    assert captured_cmd[-2:] == ["--", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"]

    assert updated["status"] == "ready"
    assert updated["pc_sha256"] is not None and len(updated["pc_sha256"]) == 64
    assert updated["mobile_sha256"] is not None and len(updated["mobile_sha256"]) == 64
    assert updated["duration_sec"] == 1
    assert (paths.videos_dir / updated["pc_file_name"]).is_file()
    assert (paths.videos_dir / updated["mobile_file_name"]).is_file()
    assert (paths.thumbnails_dir / updated["thumbnail_file_name"]).is_file()
    progress = worker.get_job_progress(series["id"])
    assert progress["maps"][0]["status"] == "ready"
    assert progress["maps"][0]["percent"] == 100.0


def test_import_local_file_generates_sha256_thumbnail_and_720p_copy(tmp_path: Path) -> None:
    repo, paths, _, map_row = _make_repo_and_map(
        tmp_path, youtube_url=None, mobile_quality="720p_mobile"
    )
    sample_mp4 = _create_synthetic_mp4(tmp_path / "sample.mp4")
    expected_sha256 = hashlib.sha256(sample_mp4.read_bytes()).hexdigest()

    worker = DownloadWorker(repo, paths)
    updated = worker.import_local_file(map_row["id"], sample_mp4)

    assert updated["status"] == "ready"
    assert updated["error_message"] is None
    assert updated["duration_sec"] == 1
    assert updated["pc_sha256"] == expected_sha256
    assert updated["pc_file_size"] == sample_mp4.stat().st_size

    pc_path = paths.videos_dir / updated["pc_file_name"]
    mobile_path = paths.videos_dir / updated["mobile_file_name"]
    thumb_path = paths.thumbnails_dir / updated["thumbnail_file_name"]

    assert pc_path.is_file()
    assert mobile_path.is_file()
    assert mobile_path != pc_path
    assert updated["mobile_sha256"] == hashlib.sha256(mobile_path.read_bytes()).hexdigest()
    assert updated["mobile_file_size"] == mobile_path.stat().st_size
    assert thumb_path.is_file() and thumb_path.stat().st_size > 0
    assert thumb_path.read_bytes()[:2] == b"\xff\xd8"


def test_import_local_file_original_mobile_quality_skips_transcode(tmp_path: Path) -> None:
    repo, paths, _, map_row = _make_repo_and_map(
        tmp_path, youtube_url=None, mobile_quality="original"
    )
    sample_mp4 = _create_synthetic_mp4(tmp_path / "sample_orig.mp4")
    worker = DownloadWorker(repo, paths)
    updated = worker.import_local_file(map_row["id"], sample_mp4)

    assert updated["status"] == "ready"
    assert updated["mobile_file_name"] == updated["pc_file_name"]
    assert updated["mobile_sha256"] == updated["pc_sha256"]
    assert updated["mobile_file_size"] == updated["pc_file_size"]
    assert not (paths.videos_dir / f"{map_row['id']}_mobile.mp4").exists()


async def test_worker_start_enqueue_stop_lifecycle(tmp_path: Path) -> None:
    repo, paths, _, map_row = _make_repo_and_map(
        tmp_path, youtube_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    )
    worker = DownloadWorker(repo, paths)
    real_create_subprocess_exec = asyncio.create_subprocess_exec

    async def fake_exec(*cmd: str, **kwargs: object) -> object:
        if "yt-dlp" not in Path(cmd[0]).name.lower():
            return await real_create_subprocess_exec(*cmd, **kwargs)
        out_idx = cmd.index("-o") + 1
        target = Path(cmd[out_idx].replace("%(ext)s", "mp4"))
        target.parent.mkdir(parents=True, exist_ok=True)
        _create_synthetic_mp4(target)
        return _FakeAsyncProcess(returncode=0, stdout_lines=[b"[download] 100.0% of 1.0MiB\n"])

    with patch("valo_hub.downloader.worker.asyncio.create_subprocess_exec", side_effect=fake_exec):
        await worker.start()
        try:
            assert worker.enqueue_map_download(map_row["id"]) is True
            assert worker.enqueue_map_download(map_row["id"]) is False
            for _ in range(100):
                detail = repo.get_map_detail(map_row["id"])
                if detail and detail["map_video"]["status"] == "ready":
                    break
                await asyncio.sleep(0.05)
            detail = repo.get_map_detail(map_row["id"])
            assert detail is not None
            assert detail["map_video"]["status"] == "ready"
        finally:
            await worker.stop()


async def test_search_youtube_candidates_reaps_proc_on_cancel_and_timeout() -> None:
    cancel_started = asyncio.Event()
    cancel_proc = _FakeAsyncProcess(hang=True, started_event=cancel_started)

    async def fake_cancel_exec(*cmd: str, **kwargs: object) -> _FakeAsyncProcess:
        return cancel_proc

    with patch("valo_hub.downloader.youtube.asyncio.create_subprocess_exec", side_effect=fake_cancel_exec):
        task = asyncio.create_task(search_youtube_candidates("FNATIC vs LOUD"))
        await asyncio.wait_for(cancel_started.wait(), timeout=2.0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    assert cancel_proc.killed is True
    assert cancel_proc.waited is True

    timeout_proc = _FakeAsyncProcess(hang=True)

    async def fake_timeout_exec(*cmd: str, **kwargs: object) -> _FakeAsyncProcess:
        return timeout_proc

    with patch("valo_hub.downloader.youtube.asyncio.create_subprocess_exec", side_effect=fake_timeout_exec):
        with pytest.raises(RuntimeError, match="timed out"):
            await search_youtube_candidates("FNATIC vs LOUD", timeout_sec=0.05)

    assert timeout_proc.killed is True
    assert timeout_proc.waited is True


async def test_process_map_download_reaps_proc_on_cancel(tmp_path: Path) -> None:
    repo, paths, _, map_row = _make_repo_and_map(
        tmp_path, youtube_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    )
    worker = DownloadWorker(repo, paths)
    started = asyncio.Event()
    proc = _FakeAsyncProcess(hang=True, started_event=started)

    async def fake_exec(*cmd: str, **kwargs: object) -> _FakeAsyncProcess:
        return proc

    with patch("valo_hub.downloader.worker.asyncio.create_subprocess_exec", side_effect=fake_exec):
        task = asyncio.create_task(worker.process_map_download(map_row["id"]))
        await asyncio.wait_for(started.wait(), timeout=2.0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    assert proc.killed is True
    assert proc.waited is True
    assert not (paths.videos_dir / f".tmp-{map_row['id']}").exists()
    detail = repo.get_map_detail(map_row["id"])
    assert detail is not None
    assert detail["map_video"]["status"] == "downloading"


async def test_process_map_download_reaps_proc_on_stream_read_error(tmp_path: Path) -> None:
    repo, paths, _, map_row = _make_repo_and_map(
        tmp_path, youtube_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    )
    worker = DownloadWorker(repo, paths)
    proc = _FakeAsyncProcess(
        stdout_error=ValueError("Separator is not found, and chunk exceed the limit")
    )

    async def fake_exec(*cmd: str, **kwargs: object) -> _FakeAsyncProcess:
        return proc

    with patch("valo_hub.downloader.worker.asyncio.create_subprocess_exec", side_effect=fake_exec):
        updated = await worker.process_map_download(map_row["id"])

    assert proc.killed is True
    assert proc.waited is True
    assert not (paths.videos_dir / f".tmp-{map_row['id']}").exists()
    assert updated["status"] == "failed"
    assert "chunk exceed the limit" in (updated["error_message"] or "")


def test_enqueue_map_download_rollback_on_error_and_thread_safe_dedup(tmp_path: Path) -> None:
    repo, paths, _, map_row = _make_repo_and_map(
        tmp_path, youtube_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    )
    worker = DownloadWorker(repo, paths)

    with patch.object(repo, "update_map_status", side_effect=RuntimeError("db busy")):
        with pytest.raises(RuntimeError, match="db busy"):
            worker.enqueue_map_download(map_row["id"])

    barrier = threading.Barrier(8)

    def _try_enqueue(_: int) -> bool:
        barrier.wait(timeout=5.0)
        return worker.enqueue_map_download(map_row["id"])

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(_try_enqueue, range(8)))

    assert results.count(True) == 1
    assert results.count(False) == 7


async def test_worker_stop_cancels_active_ffmpeg_finalization_cleanly(tmp_path: Path) -> None:
    repo, paths, _, map_row = _make_repo_and_map(
        tmp_path, youtube_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    )
    worker = DownloadWorker(repo, paths)
    ffmpeg_started = asyncio.Event()
    hanging_ffmpeg = _FakeAsyncProcess(hang=True, started_event=ffmpeg_started)

    async def fake_exec(*cmd: str, **kwargs: object) -> _FakeAsyncProcess:
        exe = Path(cmd[0]).name.lower()
        if "yt-dlp" in exe:
            out_idx = cmd.index("-o") + 1
            target = Path(cmd[out_idx].replace("%(ext)s", "mp4"))
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"fake-mp4")
            return _FakeAsyncProcess(returncode=0, stdout_lines=[b"[download] 100.0% of 1.0MiB\n"])
        if "ffprobe" in exe:
            return _FakeAsyncProcess(returncode=0, stdout_lines=[b"12.0\n"])
        if "ffmpeg" in exe:
            return hanging_ffmpeg
        raise AssertionError(f"Unexpected subprocess command: {cmd}")

    with patch("valo_hub.downloader.worker.asyncio.create_subprocess_exec", side_effect=fake_exec):
        await worker.start()
        assert worker.enqueue_map_download(map_row["id"]) is True
        await asyncio.wait_for(ffmpeg_started.wait(), timeout=3.0)
        await worker.stop()

    assert hanging_ffmpeg.killed is True
    assert hanging_ffmpeg.waited is True
    detail = repo.get_map_detail(map_row["id"])
    assert detail is not None
    assert detail["map_video"]["status"] == "processing"
    assert list(paths.thumbnails_dir.glob("*.tmp.jpg")) == []


def test_subprocess_run_calls_specify_utf8_encoding(tmp_path: Path) -> None:
    repo, paths, _, map_row = _make_repo_and_map(tmp_path)
    worker = DownloadWorker(repo, paths)
    captured_kwargs: list[dict[str, object]] = []

    def fake_run(cmd: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
        captured_kwargs.append(dict(kwargs))
        # Ensure output files exist for thumbnail/transcode calls
        out = Path(cmd[-1])
        if out.suffix in {".jpg", ".mp4"}:
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(b"ok")
        return subprocess.CompletedProcess(cmd, 0, stdout="1.0\n", stderr="")

    sample = tmp_path / "video.mp4"
    sample.write_bytes(b"data")
    with patch("valo_hub.downloader.worker.subprocess.run", side_effect=fake_run):
        assert worker.detect_tool_versions() == ("1.0", "1.0")
        worker.import_local_file(map_row["id"], sample)

    assert len(captured_kwargs) >= 5
    for kwargs in captured_kwargs:
        assert kwargs.get("text") is True
        assert kwargs.get("encoding") == "utf-8"
        assert kwargs.get("errors") == "replace"


def test_import_local_non_mp4_remux_and_mobile_yuv420p(tmp_path: Path) -> None:
    from valo_hub.downloader.worker import _mobile_transcode_cmd

    mobile_cmd = _mobile_transcode_cmd("ffmpeg", Path("in.mp4"), Path("out.mp4"))
    assert "-pix_fmt" in mobile_cmd
    pix_idx = mobile_cmd.index("-pix_fmt")
    assert mobile_cmd[pix_idx + 1] == "yuv420p"

    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    assert ffmpeg is not None and ffprobe is not None

    sample_mkv = tmp_path / "sample.mkv"
    gen = subprocess.run(
        [
            ffmpeg,
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc=duration=1:size=640x360:rate=30",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-shortest",
            str(sample_mkv),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    assert gen.returncode == 0, gen.stderr

    repo, paths, _, map_row = _make_repo_and_map(
        tmp_path, youtube_url=None, mobile_quality="720p_mobile"
    )
    worker = DownloadWorker(repo, paths)
    updated = worker.import_local_file(map_row["id"], sample_mkv)
    assert updated["status"] == "ready"
    pc_path = paths.videos_dir / updated["pc_file_name"]
    mobile_path = paths.videos_dir / updated["mobile_file_name"]
    assert pc_path.is_file() and mobile_path.is_file()

    probe = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "format=format_name",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(pc_path),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    assert probe.returncode == 0
    assert "mp4" in probe.stdout.lower()

    # Fallback transcode path when stream copy fails for non-MP4 input.
    repo2, paths2, _, map_row2 = _make_repo_and_map(
        tmp_path / "fallback", youtube_url=None, mobile_quality="original", map_id="261220200002"
    )
    worker2 = DownloadWorker(repo2, paths2)
    sample_webm = tmp_path / "sample.webm"
    sample_webm.write_bytes(b"fake-webm")
    recorded_cmds: list[list[str]] = []

    def fake_run_fallback(cmd: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
        recorded_cmds.append(list(cmd))
        if "-c" in cmd and "copy" in cmd:
            return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="codec not supported in mp4")
        out = Path(cmd[-1])
        if out.suffix in {".jpg", ".mp4"}:
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(b"transcoded")
        return subprocess.CompletedProcess(cmd, 0, stdout="1.0\n", stderr="")

    with patch("valo_hub.downloader.worker.subprocess.run", side_effect=fake_run_fallback):
        updated2 = worker2.import_local_file(map_row2["id"], sample_webm)
    assert updated2["status"] == "ready"
    assert any("-pix_fmt" in c and "yuv420p" in c and "libx264" in c for c in recorded_cmds)
