from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3

import pytest

from valo_hub.config import resolve_data_dir
from valo_hub.db import HubRepository
from valo_hub.models import (
    AppSettingsModel,
    PlayerStatItem,
    SyncManifestResponse,
    WatchProgressItem,
    generate_video_id,
    is_allowed_youtube_url,
    is_valid_video_id,
    validate_vlr_url,
    validate_youtube_url,
)


def _seed_series_and_map(
    repo: HubRepository,
    *,
    vlr_match_id: str = "429001",
    fmt: str = "BO3",
    map_id: str = "261220190001",
    map_number: int = 1,
    map_name: str = "Ascent",
    status: str = "ready",
) -> tuple[dict, dict]:
    series = repo.upsert_series(
        {
            "vlr_match_id": vlr_match_id,
            "vlr_url": f"https://www.vlr.gg/{vlr_match_id}/fnatic-vs-loud",
            "title": "FNATIC vs LOUD",
            "tournament": "VCT Masters Tokyo",
            "stage": "Grand Final",
            "match_date": "2026-12-20",
            "format": fmt,
            "team_a_name": "FNATIC",
            "team_a_tag": "FNC",
            "team_b_name": "LOUD",
            "team_b_tag": "LLL",
            "team_a_series_score": 2,
            "team_b_series_score": 1,
            "veto_text": "FNC ban Pearl; LLL ban Lotus",
        }
    )
    map_row = repo.create_map_video(
        {
            "id": map_id,
            "series_id": series["id"],
            "map_number": map_number,
            "map_name": map_name,
            "title": f"FNATIC vs LOUD - {map_name}",
            "team_a_score": 13,
            "team_b_score": 9,
            "team_a_atk_score": 7,
            "team_a_def_score": 6,
            "team_b_atk_score": 5,
            "team_b_def_score": 4,
            "youtube_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "youtube_video_id": "dQw4w9WgXcQ",
            "duration_sec": 2840,
            "pc_file_name": f"{map_id}.mp4",
            "pc_file_size": 1024000,
            "pc_sha256": "a" * 64,
            "status": status,
        }
    )
    return series, map_row


def _ten_player_stats() -> list[PlayerStatItem]:
    agents_a = ["Jett", "Omen", "Killjoy", "Sova", "KAY/O"]
    agents_b = ["Raze", "Omen", "Cypher", "Sova", "Breach"]
    stats: list[PlayerStatItem] = []
    for side, agents in (("A", agents_a), ("B", agents_b)):
        for slot, agent in enumerate(agents, start=1):
            stats.append(
                PlayerStatItem(
                    team_side=side,
                    slot_order=slot,
                    player_name=f"{side}Player{slot}",
                    agent_name=agent,
                    rating=1.12,
                    acs=220 + slot,
                    kills=15 + slot,
                    deaths=12,
                    assists=5,
                    kd_diff=3 + slot,
                    kast_pct=78,
                    adr=145,
                    hs_pct=28,
                    first_kills=2,
                    first_deaths=1,
                )
            )
    return stats


def test_resolve_data_dir_linux_windows_and_override(tmp_path: Path) -> None:
    override = resolve_data_dir({"VALO_UNIVR_DATA_DIR": str(tmp_path)})
    assert override.root == tmp_path
    assert override.db_path == tmp_path / "db" / "library.sqlite"
    assert override.videos_dir == tmp_path / "videos"
    assert override.thumbnails_dir == tmp_path / "thumbnails"
    assert override.apk_dir == tmp_path / "apk-releases"
    assert override.logs_dir == tmp_path / "logs"
    override.ensure_dirs()
    assert override.db_path.parent.is_dir()
    assert override.videos_dir.is_dir()
    assert override.thumbnails_dir.is_dir()
    assert override.apk_dir.is_dir()
    assert override.logs_dir.is_dir()

    win = resolve_data_dir({"LOCALAPPDATA": r"C:\Users\user\AppData\Local"}, platform_name="win32")
    assert str(win.root).endswith("valo-univr")
    assert str(win.db_path).endswith("library.sqlite")

    win_fallback = resolve_data_dir({}, platform_name="win32")
    assert str(win_fallback.root).endswith("valo-univr")

    lin = resolve_data_dir({"XDG_DATA_HOME": "/tmp/xdg"}, platform_name="linux")
    assert lin.root == Path("/tmp/xdg/valo-univr")

    lin_default = resolve_data_dir({}, platform_name="linux")
    assert lin_default.root == Path.home() / ".local" / "share" / "valo-univr"


def test_generate_video_id_format_and_collision_retry(tmp_path: Path) -> None:
    fixed = datetime(2026, 12, 20, 19, 45, tzinfo=timezone.utc)
    vid = generate_video_id(now_utc=fixed, rng=lambda n: 42)
    assert vid == "261220190042"
    assert is_valid_video_id(vid)

    # Non-UTC timezone is converted to UTC before formatting.
    plus_two = datetime(2026, 12, 20, 21, 45, tzinfo=timezone(timedelta(hours=2)))
    assert generate_video_id(now_utc=plus_two, rng=lambda n: 7) == "261220190007"

    assert not is_valid_video_id("26122019004")
    assert not is_valid_video_id("2612201900421")
    assert not is_valid_video_id("26122019abcd")
    assert not is_valid_video_id("")
    assert not is_valid_video_id("\u0660" * 12)

    with pytest.raises(ValueError):
        generate_video_id(now_utc=fixed, rng=lambda n: 10000)

    repo = HubRepository(tmp_path / "library.sqlite")
    repo.init_db()
    _seed_series_and_map(repo, map_id="261220190042")

    sequence = iter([42, 42, 99])
    allocated = repo.allocate_unique_video_id(now_utc=fixed, rng=lambda n: next(sequence))
    assert allocated == "261220190099"

    with pytest.raises(RuntimeError):
        repo.allocate_unique_video_id(now_utc=fixed, rng=lambda n: 42)


def test_create_map_video_retries_id_collision_and_serializes_watch_progress(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fixed = datetime(2026, 12, 20, 19, 45, tzinfo=timezone.utc)
    repo = HubRepository(tmp_path / "library.sqlite")
    repo.init_db()
    series, _ = _seed_series_and_map(repo, map_id="261220190042")

    def _forbid_separate_alloc(*args, **kwargs):
        raise AssertionError("create_map_video must not call allocate_unique_video_id")

    monkeypatch.setattr(repo, "allocate_unique_video_id", _forbid_separate_alloc)

    rng_calls: list[int] = []
    candidates = iter([42, 42, 77])

    def det_rng(bound: int) -> int:
        val = next(candidates)
        rng_calls.append(val)
        return val

    created = repo.create_map_video(
        {
            "series_id": series["id"],
            "map_number": 2,
            "map_name": "Bind",
            "title": "FNATIC vs LOUD - Bind",
            "status": "ready",
        },
        now_utc=fixed,
        rng=det_rng,
    )
    assert created["id"] == "261220190077"
    assert rng_calls == [42, 42, 77]

    with pytest.raises(RuntimeError):
        repo.create_map_video(
            {
                "series_id": series["id"],
                "map_number": 3,
                "map_name": "Haven",
                "title": "FNATIC vs LOUD - Haven",
            },
            now_utc=fixed,
            rng=lambda n: 42,
            max_attempts=2,
        )

    fk_calls = 0

    def counting_rng(bound: int) -> int:
        nonlocal fk_calls
        fk_calls += 1
        return 88

    with pytest.raises(sqlite3.IntegrityError):
        repo.create_map_video(
            {
                "series_id": "nonexistent-series-id",
                "map_number": 2,
                "map_name": "Bind",
                "title": "Orphan Map",
            },
            now_utc=fixed,
            rng=counting_rng,
        )
    assert fk_calls == 1

    repo.upsert_watch_progress(
        created["id"],
        position_sec=123.5,
        completed=False,
        updated_at="2026-12-20T12:00:00Z",
    )
    detail = repo.get_map_detail(created["id"])
    assert detail is not None
    assert isinstance(detail["watch_progress"], dict)
    assert detail["watch_progress"]["position_sec"] == 123.5
    assert detail["watch_progress"]["completed"] is False
    serialized = json.loads(json.dumps(detail))
    assert serialized["watch_progress"]["map_video_id"] == created["id"]


@pytest.mark.parametrize(
    ("url", "expected_id"),
    [
        ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "dQw4w9WgXcQ"),
        ("http://youtube.com/watch?v=abc_DEF-123&t=42s", "abc_DEF-123"),
        ("https://m.youtube.com/watch?feature=share&v=12345678901", "12345678901"),
        ("https://youtu.be/dQw4w9WgXcQ?t=12", "dQw4w9WgXcQ"),
        ("https://www.youtube.com/live/dQw4w9WgXcQ", "dQw4w9WgXcQ"),
        ("https://www.youtube.com/embed/dQw4w9WgXcQ", "dQw4w9WgXcQ"),
        ("https://www.youtube.com/shorts/dQw4w9WgXcQ", "dQw4w9WgXcQ"),
    ],
)
def test_validate_youtube_url_accepts_allowed_urls(url: str, expected_id: str) -> None:
    assert validate_youtube_url(url) == expected_id
    assert is_allowed_youtube_url(url) is True


@pytest.mark.parametrize(
    "bad_url",
    [
        "",
        "not-a-url",
        "ftp://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "javascript:alert(1)",
        "file:///etc/passwd",
        "https://www.twitch.tv/videos/123456789",
        "https://kick.com/video/12345",
        "https://vimeo.com/123456789",
        "https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ",
        "https://notyoutube.com/watch?v=dQw4w9WgXcQ",
        "https://youtube.com@evil.com/watch?v=dQw4w9WgXcQ",
        "https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ",
        "https://www.youtube.com/watch?v=short",
        "https://www.youtube.com/watch?v=toolongvideoid",
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ&v=other123456",
        "https://youtu.be/dQw4w9WgXcQ/extra",
        "https://www.youtube.com/channel/UC12345",
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ\n",
    ],
)
def test_validate_youtube_url_rejects_disallowed_urls(bad_url: str) -> None:
    assert is_allowed_youtube_url(bad_url) is False
    with pytest.raises(ValueError):
        validate_youtube_url(bad_url)


@pytest.mark.parametrize(
    "url",
    [
        "https://www.vlr.gg/429001/fnatic-vs-loud-masters-tokyo-grand-final",
        "https://vlr.gg/429001",
        "http://www.vlr.gg/matches/results?page=2",
    ],
)
def test_validate_vlr_url_accepts_vlr_hosts(url: str) -> None:
    assert validate_vlr_url(url) == url


@pytest.mark.parametrize(
    "bad_url",
    [
        "",
        "ftp://www.vlr.gg/429001",
        "https://evil.com/vlr.gg/429001",
        "https://vlr.gg.evil.com/429001",
        "https://vlr.gg@evil.com/429001",
        "https://www.vlr.gg:9000/429001",
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
)
def test_validate_vlr_url_rejects_spoofed_urls(bad_url: str) -> None:
    with pytest.raises(ValueError):
        validate_vlr_url(bad_url)


def test_settings_defaults_idempotency_and_pragmas(tmp_path: Path) -> None:
    db_path = tmp_path / "db" / "library.sqlite"
    repo = HubRepository(db_path)
    repo.init_db()

    settings = repo.get_settings()
    assert len(settings["pair_token"]) == 32
    int(settings["pair_token"], 16)
    assert len(settings["pair_pin"]) == 6 and settings["pair_pin"].isdigit()
    assert settings["mobile_quality"] == "720p_mobile"
    assert settings["pc_max_height"] == "1080"
    assert settings["spoiler_shield_default"] == "true"
    assert settings["hide_duration_in_spoiler"] == "true"
    assert settings["hub_port"] == "8742"

    validated = AppSettingsModel(
        pair_token=settings["pair_token"],
        pair_pin=settings["pair_pin"],
        mobile_quality=settings["mobile_quality"],
        pc_max_height=settings["pc_max_height"],
        spoiler_shield_default=settings["spoiler_shield_default"] == "true",
        hide_duration_in_spoiler=settings["hide_duration_in_spoiler"] == "true",
        hub_port=int(settings["hub_port"]),
    )
    assert validated.hub_port == 8742

    # Re-running init_db must preserve existing pair_token and pair_pin.
    repo.init_db()
    settings_again = repo.get_settings()
    assert settings_again["pair_token"] == settings["pair_token"]
    assert settings_again["pair_pin"] == settings["pair_pin"]

    with sqlite3.connect(db_path) as conn:
        journal_mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
    assert journal_mode.lower() == "wal"

    updated = repo.update_settings(
        {"mobile_quality": "original", "spoiler_shield_default": False, "hub_port": 9001}
    )
    assert updated["mobile_quality"] == "original"
    assert updated["spoiler_shield_default"] == "false"
    assert updated["hub_port"] == "9001"

    with pytest.raises(ValueError):
        repo.update_settings({"mobile_quality": "4k_ultra"})
    with pytest.raises(ValueError):
        repo.update_settings({"hub_port": 70000})
    with pytest.raises(ValueError):
        repo.update_settings({"hub_port": True})
    with pytest.raises(ValueError):
        repo.update_settings({"unknown_setting": "x"})


def test_crud_stats_filters_and_media_updates(tmp_path: Path) -> None:
    repo = HubRepository(tmp_path / "library.sqlite")
    repo.init_db()
    series, map_row = _seed_series_and_map(repo, map_id="261220190010")
    stats = repo.replace_player_stats(map_row["id"], _ten_player_stats())
    assert len(stats) == 10

    # Upserting series with same vlr_match_id keeps original ID and updates fields.
    series_updated = repo.upsert_series(
        {
            "vlr_match_id": "429001",
            "title": "FNATIC vs LOUD",
            "tournament": "VCT Masters Tokyo",
            "match_date": "2026-12-20",
            "format": "BO3",
            "team_a_name": "FNATIC",
            "team_a_tag": "FNC",
            "team_b_name": "LOUD",
            "team_b_tag": "LLL",
            "team_a_series_score": 3,
            "team_b_series_score": 0,
        }
    )
    assert series_updated["id"] == series["id"]
    assert series_updated["stage"] == "Grand Final"
    assert series_updated["team_a_series_score"] == 3

    bundle = repo.get_series_with_maps(series["id"])
    assert bundle is not None
    assert len(bundle["maps"]) == 1
    assert [s["map_number"] for s in bundle["slots"]] == [1, 2, 3]
    assert bundle["slots"][0]["available"] is True
    assert bundle["slots"][1]["available"] is False

    detail = repo.get_map_detail(map_row["id"])
    assert detail is not None
    assert detail["team_comps"]["team_a"] == ["Jett", "Omen", "Killjoy", "Sova", "KAY/O"]
    assert detail["team_comps"]["team_b"] == ["Raze", "Omen", "Cypher", "Sova", "Breach"]
    assert len(detail["player_stats"]) == 10

    assert len(repo.list_series(map_name="Ascent", agent_name="Raze")) == 1
    assert len(repo.list_series(map_name="Haven")) == 0
    assert len(repo.list_map_videos(series_id=series["id"], status="ready")) == 1

    queued = repo.update_map_status(map_row["id"], "processing", error_message=None)
    assert queued is not None and queued["status"] == "processing"

    media = repo.update_map_media(
        map_row["id"],
        status="ready",
        mobile_file_name=f"{map_row['id']}_720p.mp4",
        mobile_file_size=512000,
        mobile_sha256="b" * 64,
    )
    assert media is not None
    assert media["mobile_file_name"] == f"{map_row['id']}_720p.mp4"

    with pytest.raises(ValueError):
        repo.update_map_media(map_row["id"], bogus_column="boom")


def test_soft_delete_tombstone_and_lww_progress_merge(tmp_path: Path) -> None:
    repo = HubRepository(tmp_path / "library.sqlite")
    repo.init_db()

    series, map_ready = _seed_series_and_map(
        repo,
        vlr_match_id="429001",
        map_id="261220190001",
        map_number=1,
        map_name="Ascent",
        status="ready",
    )
    repo.replace_player_stats(map_ready["id"], _ten_player_stats())

    _, map_queued = _seed_series_and_map(
        repo,
        vlr_match_id="429001",
        map_id="261220190002",
        map_number=2,
        map_name="Bind",
        status="queued",
    )

    _, map_deleted = _seed_series_and_map(
        repo,
        vlr_match_id="429001",
        map_id="261220190003",
        map_number=3,
        map_name="Haven",
        status="ready",
    )

    # Full manifest includes only ready non-deleted map videos and their stats.
    manifest_before = repo.list_manifest()
    assert isinstance(manifest_before, SyncManifestResponse)
    assert [m.id for m in manifest_before.map_videos] == [map_ready["id"], map_deleted["id"]]
    assert map_queued["id"] not in [m.id for m in manifest_before.map_videos]
    assert list(manifest_before.player_stats.keys()) == [map_ready["id"]]
    assert len(manifest_before.player_stats[map_ready["id"]]) == 10

    # Watch progress LWW merge.
    repo.upsert_watch_progress(
        map_ready["id"],
        position_sec=300.0,
        completed=False,
        updated_at="2026-12-20T12:00:00Z",
    )
    merged = repo.merge_watch_progress(
        [
            WatchProgressItem(
                map_video_id=map_ready["id"],
                position_sec=100.0,
                completed=False,
                updated_at="2026-12-20T11:59:59Z",
            ),
            WatchProgressItem(
                map_video_id=map_deleted["id"],
                position_sec=45.0,
                completed=False,
                updated_at="2026-12-20T12:05:00+00:00",
            ),
            WatchProgressItem(
                map_video_id="999999999999",
                position_sec=10.0,
                completed=True,
                updated_at="2026-12-20T12:10:00Z",
            ),
        ]
    )
    by_id = {rec.map_video_id: rec for rec in merged}
    assert by_id[map_ready["id"]].position_sec == 300.0
    assert by_id[map_deleted["id"]].position_sec == 45.0
    assert "999999999999" not in by_id

    # Newer client timestamp overwrites PC timestamp; timezone offsets compare as UTC instants.
    merged_newer = repo.merge_watch_progress(
        [
            WatchProgressItem(
                map_video_id=map_ready["id"],
                position_sec=600.0,
                completed=True,
                updated_at="2026-12-20T14:01:00+02:00",
            ),
            WatchProgressItem(
                map_video_id=map_deleted["id"],
                position_sec=999.0,
                completed=True,
                updated_at="2026-12-20T14:05:00+02:00",
            ),
        ]
    )
    by_id_newer = {rec.map_video_id: rec for rec in merged_newer}
    assert by_id_newer[map_ready["id"]].position_sec == 600.0
    assert by_id_newer[map_ready["id"]].completed is True
    assert by_id_newer[map_deleted["id"]].position_sec == 45.0

    # Soft delete sets tombstone and shows up in deleted_ids; second delete returns False.
    since_before_delete = "2099-01-01T00:00:00Z"
    assert repo.soft_delete_map(map_deleted["id"]) is True
    assert repo.soft_delete_map(map_deleted["id"]) is False
    assert repo.get_map_detail(map_deleted["id"]) is None
    assert repo.list_series(map_name="Haven") == []

    manifest_after = repo.list_manifest()
    assert map_deleted["id"] in manifest_after.deleted_ids
    assert map_deleted["id"] not in [m.id for m in manifest_after.map_videos]

    manifest_future = repo.list_manifest(since=since_before_delete)
    assert manifest_future.deleted_ids == []
    assert manifest_future.map_videos == []
    assert manifest_future.series == []

    manifest_all_since = repo.list_manifest(since="2020-01-01T00:00:00Z")
    assert map_deleted["id"] in manifest_all_since.deleted_ids
    assert [s.id for s in manifest_all_since.series] == [series["id"]]


def test_active_slot_unique_index_metadata_update_and_like_escaping(tmp_path: Path) -> None:
    repo = HubRepository(tmp_path / "library.sqlite")
    repo.init_db()
    series, map1 = _seed_series_and_map(repo, map_id="261220190051", map_number=1, map_name="Ascent")

    # Duplicate active (series_id, map_number) is rejected by unique partial index.
    with pytest.raises(sqlite3.IntegrityError):
        repo.create_map_video(
            {
                "id": "261220190052",
                "series_id": series["id"],
                "map_number": 1,
                "map_name": "Haven",
                "title": "Duplicate Slot",
            }
        )

    # After soft delete, a new active row for the same slot is allowed.
    assert repo.soft_delete_map(map1["id"]) is True
    replacement = repo.create_map_video(
        {
            "id": "261220190053",
            "series_id": series["id"],
            "map_number": 1,
            "map_name": "Haven",
            "title": "FNATIC 100% vs LOUD_EU",
            "status": "ready",
        }
    )
    updated = repo.update_map_metadata(
        replacement["id"],
        map_name="Lotus",
        team_a_score=13,
        team_b_score=10,
        team_a_atk_score=7,
        team_a_def_score=6,
        team_b_atk_score=5,
        team_b_def_score=5,
        title="FNATIC 100% vs LOUD_EU \\ Test",
    )
    assert updated is not None
    assert updated["map_name"] == "Lotus"
    assert updated["team_a_score"] == 13
    assert updated["team_b_score"] == 10
    with pytest.raises(ValueError):
        repo.update_map_metadata(replacement["id"], pc_sha256="not-allowed")

    # Search by 12-digit Video ID and verify %, _, \ are treated as literal characters.
    assert [m["id"] for m in repo.list_map_videos(search="261220190053")] == ["261220190053"]
    assert repo.list_series(search="%") == []
    assert repo.list_series(search="_") == []
    assert [m["id"] for m in repo.list_map_videos(search="100%")] == ["261220190053"]
    assert [m["id"] for m in repo.list_map_videos(search="LOUD_EU")] == ["261220190053"]
    assert [m["id"] for m in repo.list_map_videos(search="\\")] == ["261220190053"]
