from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
import pytest

from valo_hub import __version__
from valo_hub.api.auth import require_loopback_only
from valo_hub.app import create_app
from valo_hub.config import DataPaths
from valo_hub.db.repository import HubRepository
from valo_hub.models.schemas import PlayerStatItem
from valo_hub.scraper.vlr import (
    ScrapedMap,
    ScrapedPlayerStat,
    ScrapedSeries,
    VlrSearchCandidate,
)


def _make_paths(tmp_path: Path) -> DataPaths:
    root = tmp_path / "data"
    return DataPaths(
        root=root,
        db_path=root / "db" / "library.sqlite",
        videos_dir=root / "videos",
        thumbnails_dir=root / "thumbnails",
        apk_dir=root / "apk-releases",
        logs_dir=root / "logs",
    )


def _ten_stats(
    agents_a: list[str] | None = None,
    agents_b: list[str] | None = None,
) -> list[PlayerStatItem]:
    side_a = agents_a or ["Jett", "Omen", "Killjoy", "Sova", "KAY/O"]
    side_b = agents_b or ["Raze", "Viper", "Cypher", "Fade", "Breach"]
    stats: list[PlayerStatItem] = []
    for side, agents in (("A", side_a), ("B", side_b)):
        for slot, agent in enumerate(agents, start=1):
            stats.append(
                PlayerStatItem(
                    team_side=side,
                    slot_order=slot,
                    player_name=f"{side}Player{slot}",
                    agent_name=agent,
                    rating=1.15,
                    acs=210 + slot * 5,
                    kills=14 + slot,
                    deaths=11,
                    assists=4,
                    kd_diff=3 + slot,
                    kast_pct=76,
                    adr=140,
                    hs_pct=27,
                    first_kills=2,
                    first_deaths=1,
                )
            )
    return stats


def _scraped_bo3_fixture() -> ScrapedSeries:
    players = [
        ScrapedPlayerStat(
            team_side="A" if i < 5 else "B",
            slot_order=(i % 5) + 1,
            player_name=f"P{i + 1}",
            agent_name=["Jett", "Omen", "Killjoy", "Sova", "KAY/O"][i % 5],
            rating=1.1,
            acs=220,
            kills=16,
            deaths=12,
            assists=5,
            kd_diff=4,
            kast_pct=75,
            adr=145,
            hs_pct=26,
            first_kills=2,
            first_deaths=1,
        )
        for i in range(10)
    ]
    return ScrapedSeries(
        vlr_match_id="500123",
        vlr_url="https://www.vlr.gg/500123/alpha-vs-bravo",
        title="Alpha vs. Bravo",
        tournament="VCT Champions 2026",
        stage="Upper Final",
        match_date="2026-12-18",
        format="BO3",
        team_a_name="Alpha",
        team_a_tag="ALP",
        team_b_name="Bravo",
        team_b_tag="BRV",
        team_a_series_score=2,
        team_b_series_score=1,
        veto_text="ALP ban Pearl; BRV ban Sunset; ALP pick Ascent; BRV pick Haven; Bind remains",
        maps=[
            ScrapedMap(
                map_number=1,
                map_name="Ascent",
                team_a_score=13,
                team_b_score=8,
                team_a_atk_score=7,
                team_a_def_score=6,
                team_b_atk_score=5,
                team_b_def_score=3,
                youtube_vod_urls=["https://www.youtube.com/watch?v=AAAAAAAAAAA"],
                player_stats=players,
            ),
            ScrapedMap(
                map_number=2,
                map_name="Haven",
                team_a_score=10,
                team_b_score=13,
                team_a_atk_score=5,
                team_a_def_score=5,
                team_b_atk_score=6,
                team_b_def_score=7,
                youtube_vod_urls=[],
                player_stats=players,
            ),
            ScrapedMap(
                map_number=3,
                map_name="Bind",
                team_a_score=13,
                team_b_score=11,
                team_a_atk_score=8,
                team_a_def_score=5,
                team_b_atk_score=7,
                team_b_def_score=4,
                youtube_vod_urls=[],
                player_stats=players,
            ),
        ],
    )


def _seed_series(
    repo: HubRepository,
    *,
    vlr_match_id: str,
    title: str,
    tournament: str,
    match_date: str,
    fmt: str,
    team_a: tuple[str, str],
    team_b: tuple[str, str],
    series_score: tuple[int, int],
    maps_spec: list[tuple[int, str, str, int, int, list[str], list[str]]],
) -> dict[str, Any]:
    series = repo.upsert_series(
        {
            "vlr_match_id": vlr_match_id,
            "vlr_url": f"https://www.vlr.gg/{vlr_match_id}/match",
            "title": title,
            "tournament": tournament,
            "stage": "Playoffs",
            "match_date": match_date,
            "format": fmt,
            "team_a_name": team_a[0],
            "team_a_tag": team_a[1],
            "team_b_name": team_b[0],
            "team_b_tag": team_b[1],
            "team_a_series_score": series_score[0],
            "team_b_series_score": series_score[1],
            "veto_text": f"{team_a[1]} ban Pearl; {team_b[1]} ban Sunset",
        }
    )
    map_ids: list[str] = []
    for map_num, map_name, map_id, score_a, score_b, agents_a, agents_b in maps_spec:
        row = repo.create_map_video(
            {
                "id": map_id,
                "series_id": series["id"],
                "map_number": map_num,
                "map_name": map_name,
                "title": f"{title} - {map_name}",
                "team_a_score": score_a,
                "team_b_score": score_b,
                "team_a_atk_score": 7,
                "team_a_def_score": max(0, score_a - 7),
                "team_b_atk_score": 5,
                "team_b_def_score": max(0, score_b - 5),
                "youtube_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                "youtube_video_id": "dQw4w9WgXcQ",
                "duration_sec": 2400 + map_num * 300,
                "pc_file_name": f"{map_id}_pc.mp4",
                "pc_file_size": 100000,
                "pc_sha256": "a" * 64,
                "mobile_file_name": f"{map_id}_mobile.mp4",
                "mobile_file_size": 50000,
                "mobile_sha256": "b" * 64,
                "thumbnail_file_name": f"{map_id}.jpg",
                "status": "ready",
            }
        )
        repo.replace_player_stats(row["id"], _ten_stats(agents_a, agents_b))
        map_ids.append(row["id"])
    return {"series": series, "map_ids": map_ids}


@pytest.fixture()
def app_and_client(tmp_path: Path):
    paths = _make_paths(tmp_path)
    app = create_app(data_paths=paths, enable_mdns=False)
    with TestClient(app) as client:
        yield app, client


@pytest.fixture()
def client(app_and_client):
    _, test_client = app_and_client
    return test_client


@pytest.fixture()
def seeded_bo3_2_0(app_and_client) -> dict[str, Any]:
    app, _ = app_and_client
    return _seed_series(
        app.state.repo,
        vlr_match_id="400001",
        title="FNATIC vs LOUD",
        tournament="VCT Masters Tokyo",
        match_date="2026-12-10",
        fmt="BO3",
        team_a=("FNATIC", "FNC"),
        team_b=("LOUD", "LLL"),
        series_score=(2, 0),
        maps_spec=[
            (
                1,
                "Ascent",
                "261210120001",
                13,
                5,
                ["Jett", "Omen", "Killjoy", "Sova", "KAY/O"],
                ["Raze", "Omen", "Cypher", "Sova", "Breach"],
            ),
            (
                2,
                "Lotus",
                "261210120002",
                13,
                9,
                ["Raze", "Omen", "Viper", "Fade", "Killjoy"],
                ["Raze", "Omen", "Viper", "Skye", "Cypher"],
            ),
        ],
    )


@pytest.fixture()
def seeded_bo3_2_1(app_and_client) -> dict[str, Any]:
    app, _ = app_and_client
    return _seed_series(
        app.state.repo,
        vlr_match_id="400002",
        title="Paper Rex vs EDG",
        tournament="VCT Masters Tokyo",
        match_date="2026-12-11",
        fmt="BO3",
        team_a=("Paper Rex", "PRX"),
        team_b=("EDG", "EDG"),
        series_score=(2, 1),
        maps_spec=[
            (
                1,
                "Ascent",
                "261211120001",
                13,
                11,
                ["Jett", "Omen", "Killjoy", "Sova", "KAY/O"],
                ["Raze", "Omen", "Cypher", "Sova", "Breach"],
            ),
            (
                2,
                "Lotus",
                "261211120002",
                8,
                13,
                ["Raze", "Omen", "Viper", "Fade", "Killjoy"],
                ["Raze", "Omen", "Viper", "Skye", "Cypher"],
            ),
            (
                3,
                "Haven",
                "261211120003",
                13,
                10,
                ["Yoru", "Omen", "Viper", "Skye", "Cypher"],
                ["Jett", "Omen", "Breach", "Sova", "Killjoy"],
            ),
        ],
    )


def test_spoiler_shield_feed_and_series_never_leak_bo3_map_count_or_scores(
    app_and_client,
    seeded_bo3_2_0: dict[str, Any],
    seeded_bo3_2_1: dict[str, Any],
) -> None:
    app, client = app_and_client
    # Also seed a BO5 to verify 5-slot protection.
    seeded_bo5 = _seed_series(
        app.state.repo,
        vlr_match_id="400003",
        title="G2 vs Heretics",
        tournament="VCT Champions 2026",
        match_date="2026-12-12",
        fmt="BO5",
        team_a=("G2", "G2"),
        team_b=("Heretics", "TH"),
        series_score=(3, 1),
        maps_spec=[
            (1, "Split", "261212120001", 13, 7, ["Raze", "Astra", "Viper", "Skye", "Cypher"], ["Jett", "Omen", "Viper", "Fade", "Killjoy"]),
            (2, "Bind", "261212120002", 13, 9, ["Raze", "Brimstone", "Viper", "Skye", "Gekko"], ["Raze", "Brimstone", "Viper", "Skye", "Chamber"]),
            (3, "Sunset", "261212120003", 10, 13, ["Neon", "Omen", "Cypher", "Sova", "Breach"], ["Raze", "Omen", "Cypher", "Gekko", "Breach"]),
            (4, "Icebox", "261212120004", 13, 11, ["Jett", "Viper", "Harbor", "Sova", "Killjoy"], ["Jett", "Viper", "Gekko", "Sova", "Killjoy"]),
        ],
    )

    # 1. Feed with spoiler_shield=true -> series mode, zero scores/map_count/duration.
    feed_safe = client.get("/api/catalog/feed", params={"spoiler_shield": "true"})
    assert feed_safe.status_code == 200
    body = feed_safe.json()
    assert body["mode"] == "series"
    assert len(body["items"]) == 3
    by_series_id = {item["series_id"]: item for item in body["items"]}
    for item in body["items"]:
        assert item.get("team_a_series_score") is None
        assert item.get("team_b_series_score") is None
        assert "map_count" not in item
        assert "ready_map_count" not in item
        assert "duration_sec" not in item
        assert "veto_text" not in item
    assert by_series_id[seeded_bo3_2_0["series"]["id"]]["resume_map_id"] == "261210120001"
    assert by_series_id[seeded_bo3_2_1["series"]["id"]]["resume_map_id"] == "261211120001"

    # Map/Agent filter in spoiler_shield=true MUST NOT act as an oracle for locked Map 3.
    locked_map_filter = client.get(
        "/api/catalog/feed",
        params={"spoiler_shield": "true", "map_name": "Haven"},
    )
    assert locked_map_filter.status_code == 200
    assert locked_map_filter.json()["items"] == []

    locked_agent_filter = client.get(
        "/api/catalog/feed",
        params={"spoiler_shield": "true", "agent_name": "Yoru"},
    )
    assert locked_agent_filter.status_code == 200
    assert locked_agent_filter.json()["items"] == []

    locked_archive_filter = client.get(
        "/api/catalog/series",
        params={"spoiler_shield": "true", "map_name": "Haven", "agent_name": "Yoru"},
    )
    assert locked_archive_filter.status_code == 200
    assert locked_archive_filter.json()["items"] == []

    # Guaranteed maps (Map 1-2 for BO3) DO match under spoiler_shield=true without revealing map number.
    guaranteed_safe = client.get(
        "/api/catalog/feed",
        params={"spoiler_shield": "true", "map_name": "Lotus", "agent_name": "Fade"},
    )
    assert guaranteed_safe.status_code == 200
    g_items = guaranteed_safe.json()["items"]
    assert {i["series_id"] for i in g_items} == {
        seeded_bo3_2_0["series"]["id"],
        seeded_bo3_2_1["series"]["id"],
    }
    for item in g_items:
        assert "matched_map_number" not in item
        assert "map_number" not in item
        assert "map_count" not in item

    # Team / Tournament / Format filters work cleanly.
    fmt_safe = client.get(
        "/api/catalog/feed",
        params={"spoiler_shield": "true", "team": "FNC", "tournament": "VCT Masters Tokyo", "format": "BO3"},
    )
    assert fmt_safe.status_code == 200
    assert [i["series_id"] for i in fmt_safe.json()["items"]] == [seeded_bo3_2_0["series"]["id"]]

    # 2. Series detail for BOTH 2-0 and 2-1 BO3 -> identical slot 3 protection!
    s_2_0 = client.get(
        f"/api/catalog/series/{seeded_bo3_2_0['series']['id']}",
        params={"spoiler_shield": "true"},
    )
    s_2_1 = client.get(
        f"/api/catalog/series/{seeded_bo3_2_1['series']['id']}",
        params={"spoiler_shield": "true"},
    )
    assert s_2_0.status_code == 200 and s_2_1.status_code == 200
    d_2_0, d_2_1 = s_2_0.json(), s_2_1.json()
    assert len(d_2_0["slots"]) == 3
    assert len(d_2_1["slots"]) == 3
    assert len(d_2_0["maps"]) == 2
    assert len(d_2_1["maps"]) == 2
    assert "map_count" not in d_2_0["series"]
    assert "map_count" not in d_2_1["series"]
    assert d_2_0["series"].get("team_a_series_score") is None
    assert d_2_1["series"].get("team_a_series_score") is None

    # Guaranteed slots 1..2 expose map_id and team_comps without scores.
    for data in (d_2_0, d_2_1):
        for idx in (0, 1):
            slot = data["slots"][idx]
            assert slot["spoiler_protected"] is False
            assert slot["map_id"] is not None
            assert len(slot["team_comps"]["team_a"]) == 5
            assert len(slot["team_comps"]["team_b"]) == 5
        for map_entry in data["maps"]:
            assert map_entry.get("team_a_score") is None
            assert map_entry.get("team_b_score") is None
            assert map_entry.get("duration_sec") is None

    # Decider slot 3 MUST be identical between 2-0 sweep and 2-1 series!
    slot3_2_0 = d_2_0["slots"][2]
    slot3_2_1 = d_2_1["slots"][2]
    assert slot3_2_0 == slot3_2_1
    assert slot3_2_0["spoiler_protected"] is True
    assert slot3_2_0["map_name"] is None
    assert slot3_2_0["available"] is None
    assert slot3_2_0["map_id"] is None
    assert slot3_2_0["map_video_id"] is None

    # BO5 has 5 slots; slots 1..3 exposed, slots 4..5 spoiler_protected.
    s_bo5 = client.get(
        f"/api/catalog/series/{seeded_bo5['series']['id']}",
        params={"spoiler_shield": "true"},
    )
    assert s_bo5.status_code == 200
    bo5_slots = s_bo5.json()["slots"]
    assert len(bo5_slots) == 5
    assert [sl["spoiler_protected"] for sl in bo5_slots] == [False, False, False, True, True]

    # 3. Map detail masked vs revealed.
    map1_id = seeded_bo3_2_1["map_ids"][0]
    m_masked = client.get(f"/api/catalog/maps/{map1_id}", params={"spoiler_shield": "true"})
    assert m_masked.status_code == 200
    mm = m_masked.json()
    assert mm["stats_masked"] is True
    assert len(mm["team_comps"]["team_a"]) == 5
    assert len(mm["team_comps"]["team_b"]) == 5
    assert mm["map_video"]["team_a_score"] is None
    assert mm["map_video"]["team_b_score"] is None
    assert mm["map_video"]["team_a_atk_score"] is None
    assert mm["map_video"]["team_a_def_score"] is None
    assert mm["map_video"]["team_b_atk_score"] is None
    assert mm["map_video"]["team_b_def_score"] is None
    assert mm["map_video"]["duration_sec"] is None
    assert mm["series"]["team_a_series_score"] is None
    assert mm["series"]["team_b_series_score"] is None
    assert mm["player_stats"] is None
    assert mm["slots"][2] == slot3_2_1

    m_revealed = client.get(
        f"/api/catalog/maps/{map1_id}",
        params={"spoiler_shield": "true", "revealed": "true"},
    )
    assert m_revealed.status_code == 200
    mr = m_revealed.json()
    assert mr["stats_masked"] is False
    assert mr["map_video"]["team_a_score"] == 13
    assert mr["map_video"]["team_b_score"] == 11
    assert mr["map_video"]["team_a_atk_score"] == 7
    assert mr["series"]["team_a_series_score"] == 2
    assert mr["series"]["team_b_series_score"] == 1
    assert len(mr["player_stats"]) == 10

    # 4. Completing Map 2 unlocks Slot 3 on both 2-0 and 2-1.
    p1 = client.put(
        f"/api/catalog/maps/{seeded_bo3_2_0['map_ids'][1]}/progress",
        json={"position_sec": 2700.0, "completed": True},
    )
    p2 = client.put(
        f"/api/catalog/maps/{seeded_bo3_2_1['map_ids'][1]}/progress",
        json={"position_sec": 2700.0, "completed": True},
    )
    assert p1.status_code == 200 and p2.status_code == 200
    u_2_0 = client.get(
        f"/api/catalog/series/{seeded_bo3_2_0['series']['id']}",
        params={"spoiler_shield": "true"},
    ).json()
    u_2_1 = client.get(
        f"/api/catalog/series/{seeded_bo3_2_1['series']['id']}",
        params={"spoiler_shield": "true"},
    ).json()
    assert u_2_0["slots"][2]["spoiler_protected"] is False
    assert u_2_0["slots"][2]["series_concluded"] is True
    assert u_2_0["slots"][2]["available"] is False
    assert u_2_1["slots"][2]["spoiler_protected"] is False
    assert u_2_1["slots"][2]["map_id"] == "261211120003"
    assert u_2_1["slots"][2]["map_name"] == "Haven"

    # Once Map 2 is complete (unlocking Map 3), Haven/Yoru DO match under spoiler_shield=true.
    unlocked_map_filter = client.get(
        "/api/catalog/feed",
        params={"spoiler_shield": "true", "map_name": "Haven", "agent_name": "Yoru"},
    )
    assert unlocked_map_filter.status_code == 200
    assert [i["series_id"] for i in unlocked_map_filter.json()["items"]] == [
        seeded_bo3_2_1["series"]["id"]
    ]
    unlocked_archive_filter = client.get(
        "/api/catalog/series",
        params={"spoiler_shield": "true", "map_name": "Haven", "agent_name": "Yoru"},
    )
    assert unlocked_archive_filter.status_code == 200
    assert [i["series_id"] for i in unlocked_archive_filter.json()["items"]] == [
        seeded_bo3_2_1["series"]["id"]
    ]

    # 5. Series Archive grouping by (tournament, match_date) (spoiler_shield true vs false).
    archive_safe = client.get("/api/catalog/series", params={"spoiler_shield": "true"})
    assert archive_safe.status_code == 200
    groups_safe = archive_safe.json()["groups"]
    assert [(g["tournament"], g["match_date"]) for g in groups_safe] == [
        ("VCT Champions 2026", "2026-12-12"),
        ("VCT Masters Tokyo", "2026-12-11"),
        ("VCT Masters Tokyo", "2026-12-10"),
    ]
    for item in archive_safe.json()["items"]:
        assert "map_count" not in item
        assert item.get("team_a_series_score") is None

    archive_open = client.get("/api/catalog/series", params={"spoiler_shield": "false"})
    assert archive_open.status_code == 200
    assert any(item["map_count"] == 3 for item in archive_open.json()["items"])

    # 6. Feed with spoiler_shield=false -> maps mode with scores and 5v5 comps.
    feed_open = client.get("/api/catalog/feed", params={"spoiler_shield": "false"})
    assert feed_open.status_code == 200
    open_body = feed_open.json()
    assert open_body["mode"] == "maps"
    assert len(open_body["items"]) == 9
    sample = open_body["items"][0]
    assert len(sample["id"]) == 12 and sample["id"].isdigit()
    assert sample["team_a_score"] is not None
    assert sample["duration_sec"] is not None
    assert len(sample["team_comps"]["team_a"]) == 5
    assert len(sample["team_comps"]["team_b"]) == 5

    # Map/Agent filter in spoiler_shield=false returns only matching map cards.
    open_filtered = client.get(
        "/api/catalog/feed",
        params={"spoiler_shield": "false", "map_name": "Haven"},
    )
    assert open_filtered.status_code == 200
    assert [m["id"] for m in open_filtered.json()["items"]] == ["261211120003"]


def test_blind_auto_ingest_masks_preview_and_flags_low_confidence(
    app_and_client,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app, client = app_and_client
    scraped = _scraped_bo3_fixture()
    enqueued_ids: list[str] = []

    async def fake_search_vlr(query: str):
        return [
            VlrSearchCandidate(
                vlr_match_id="500123",
                vlr_url="https://www.vlr.gg/500123/alpha-vs-bravo",
                title="Alpha vs. Bravo",
                team_a_name="Alpha",
                team_b_name="Bravo",
                tournament="VCT Champions 2026",
                stage="Upper Final",
                match_date="2026-12-18",
            )
        ]

    async def fake_fetch_vlr_match(url: str):
        return scraped

    async def fake_yt_search_low_confidence(query: str, *, limit: int = 8, timeout_sec: float = 30.0):
        # Return only a full broadcast (>120 min) or weak match so blind-start flags needs_review.
        return [
            {
                "id": "BBBBBBBBBBB",
                "url": "https://www.youtube.com/watch?v=BBBBBBBBBBB",
                "title": "Alpha vs Bravo Full Broadcast",
                "channel": "Random Channel",
                "duration": 14400,
            }
        ]

    monkeypatch.setattr("valo_hub.api.ingest.search_vlr", fake_search_vlr)
    monkeypatch.setattr("valo_hub.api.ingest.fetch_vlr_match", fake_fetch_vlr_match)
    monkeypatch.setattr("valo_hub.api.ingest.search_youtube_candidates", fake_yt_search_low_confidence)
    monkeypatch.setattr(app.state.worker, "enqueue_map_download", lambda map_id: enqueued_ids.append(map_id) or True)

    # Search works.
    sr = client.get("/api/ingest/search", params={"q": "Alpha Bravo"})
    assert sr.status_code == 200
    assert len(sr.json()["items"]) == 1
    assert "team_a_series_score" not in sr.json()["items"][0]

    # Blind preview masks maps, scores, veto, and YouTube titles.
    blind_preview = client.post(
        "/api/ingest/vlr/preview",
        json={"vlr_url": scraped.vlr_url, "spoiler_shield": True},
    )
    assert blind_preview.status_code == 200
    bp = blind_preview.json()
    assert bp == {
        "blind": True,
        "vlr_match_id": "500123",
        "vlr_url": "https://www.vlr.gg/500123/alpha-vs-bravo",
        "title": "Alpha vs. Bravo",
        "tournament": "VCT Champions 2026",
        "stage": "Upper Final",
        "match_date": "2026-12-18",
        "format": "BO3",
        "team_a_name": "Alpha",
        "team_b_name": "Bravo",
    }

    # Full preview (spoiler_shield=false) includes maps, scores, and YT candidates.
    full_preview = client.post(
        "/api/ingest/vlr/preview",
        json={"vlr_url": scraped.vlr_url, "spoiler_shield": False},
    )
    assert full_preview.status_code == 200
    fp = full_preview.json()
    assert fp["blind"] is False
    assert fp["team_a_series_score"] == 2
    assert len(fp["maps"]) == 3
    assert fp["maps"][0]["youtube_candidates"][0]["is_full_broadcast_warning"] is True

    # Blind auto-ingest with low-confidence YT search -> needs_review, ZERO map count leaked!
    blind_res = client.post(
        "/api/ingest/vlr/blind-start",
        json={"vlr_url": scraped.vlr_url},
    )
    assert blind_res.status_code == 200
    br = blind_res.json()
    assert br["status"] == "needs_review"
    assert br["series_id"]
    assert br["job_id"] == br["series_id"]
    assert "map_count" not in br
    assert "maps" not in br
    assert "map_ids" not in br
    assert enqueued_ids == []

    # Persisted cleanly in SQLite with status='needs_review'.
    stored_maps = app.state.repo.list_map_videos(series_id=br["series_id"])
    assert len(stored_maps) == 3
    assert all(m["status"] == "needs_review" for m in stored_maps)

    # Jobs endpoint with spoiler_shield=true aggregates per series with NO map count!
    jobs_safe = client.get("/api/ingest/jobs", params={"spoiler_shield": "true"})
    assert jobs_safe.status_code == 200
    js = jobs_safe.json()
    assert len(js["jobs"]) == 1
    job = js["jobs"][0]
    assert job["series_id"] == br["series_id"]
    assert job["status"] == "needs_review"
    assert job["needs_review"] is True
    assert "map_count" not in job
    assert "maps" not in job

    jobs_open = client.get("/api/ingest/jobs", params={"spoiler_shield": "false"})
    assert jobs_open.status_code == 200
    assert len(jobs_open.json()["jobs"][0]["maps"]) == 3

    # Now test high-confidence blind-start queues downloads without leaking map count.
    scraped_hc = _scraped_bo3_fixture()
    scraped_hc.vlr_match_id = "500124"
    scraped_hc.vlr_url = "https://www.vlr.gg/500124/alpha-vs-bravo-hc"

    async def fake_fetch_hc(url: str):
        return scraped_hc

    async def fake_yt_search_high_confidence(query: str, *, limit: int = 8, timeout_sec: float = 30.0):
        for map_num, map_name, vid in ((1, "Ascent", "CCCCCCCCCCC"), (2, "Haven", "DDDDDDDDDDD"), (3, "Bind", "EEEEEEEEEEE")):
            if map_name in query:
                return [
                    {
                        "id": vid,
                        "url": f"https://www.youtube.com/watch?v={vid}",
                        "title": f"Alpha vs Bravo Map {map_num} {map_name} VCT Champions 2026",
                        "channel": "VALORANT Champions Tour",
                        "duration": 2900,
                    }
                ]
        return []

    monkeypatch.setattr("valo_hub.api.ingest.fetch_vlr_match", fake_fetch_hc)
    monkeypatch.setattr("valo_hub.api.ingest.search_youtube_candidates", fake_yt_search_high_confidence)

    hc_res = client.post("/api/ingest/vlr/blind-start", json={"vlr_url": scraped_hc.vlr_url})
    assert hc_res.status_code == 200
    hcr = hc_res.json()
    assert hcr["status"] == "queued"
    assert "map_count" not in hcr
    assert "maps" not in hcr
    assert len(enqueued_ids) == 3


def test_manual_commit_rejects_twitch_url_with_400(app_and_client) -> None:
    app, client = app_and_client
    enqueued: list[str] = []
    app.state.worker.enqueue_map_download = lambda map_id: enqueued.append(map_id) or True

    bad_payload = {
        "vlr_match_id": "600001",
        "vlr_url": "https://www.vlr.gg/600001/fnc-vs-sen",
        "title": "FNATIC vs Sentinels",
        "tournament": "VCT Masters",
        "match_date": "2026-12-19",
        "format": "BO3",
        "team_a_name": "FNATIC",
        "team_a_tag": "FNC",
        "team_b_name": "Sentinels",
        "team_b_tag": "SEN",
        "team_a_series_score": 2,
        "team_b_series_score": 0,
        "maps": [
            {
                "map_number": 1,
                "map_name": "Ascent",
                "team_a_score": 13,
                "team_b_score": 7,
                "youtube_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            },
            {
                "map_number": 2,
                "map_name": "Haven",
                "team_a_score": 13,
                "team_b_score": 9,
                "youtube_url": "https://www.twitch.tv/videos/123456789",
            },
        ],
    }
    resp = client.post("/api/ingest/vlr/commit", json=bad_payload)
    assert resp.status_code == 400
    assert app.state.repo.list_series() == []
    assert app.state.repo.list_map_videos() == []
    assert enqueued == []

    # Invalid youtube_section also rejected before any DB writes.
    bad_section = dict(bad_payload)
    bad_section["maps"] = [
        {
            "map_number": 1,
            "map_name": "Ascent",
            "team_a_score": 13,
            "team_b_score": 7,
            "youtube_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "youtube_section": "02:00:00-01:00:00",
        }
    ]
    assert client.post("/api/ingest/vlr/commit", json=bad_section).status_code == 400
    assert app.state.repo.list_series() == []

    # Valid commit writes rows and queues download.
    good_payload = dict(bad_payload)
    good_payload["maps"] = [
        {
            "map_number": 1,
            "map_name": "Ascent",
            "team_a_score": 13,
            "team_b_score": 7,
            "youtube_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "youtube_section": "00:10:00-00:55:00",
            "player_stats": [s.model_dump() for s in _ten_stats()],
        }
    ]
    ok = client.post("/api/ingest/vlr/commit", json=good_payload)
    assert ok.status_code == 200
    assert len(enqueued) == 1
    assert len(enqueued[0]) == 12 and enqueued[0].isdigit()


def test_local_import_and_soft_delete_cleanup(
    app_and_client,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app, client = app_and_client
    missing = client.post(
        "/api/ingest/local",
        json={
            "source_path": str(tmp_path / "does-not-exist.mp4"),
            "title": "Team A vs Team B",
            "tournament": "Custom Scrim",
            "match_date": "2026-12-20",
            "format": "BO1",
            "team_a_name": "Team A",
            "team_a_tag": "TA",
            "team_b_name": "Team B",
            "team_b_tag": "TB",
            "map_number": 1,
            "map_name": "Ascent",
        },
    )
    assert missing.status_code == 400

    src_video = tmp_path / "local_vod.mp4"
    src_video.write_bytes(b"fake-mp4-data")
    called_in_thread: list[str] = []

    def fake_import(map_id: str, source_path: Path):
        called_in_thread.append(f"{map_id}:{source_path.name}")
        pc_file = app.state.paths.videos_dir / f"{map_id}_pc.mp4"
        mobile_file = app.state.paths.videos_dir / f"{map_id}_mobile.mp4"
        thumb_file = app.state.paths.thumbnails_dir / f"{map_id}.jpg"
        pc_file.write_bytes(b"pc")
        mobile_file.write_bytes(b"mobile")
        thumb_file.write_bytes(b"jpg")
        return app.state.repo.update_map_media(
            map_id,
            status="ready",
            duration_sec=1800,
            pc_file_name=pc_file.name,
            pc_file_size=2,
            pc_sha256="a" * 64,
            mobile_file_name=mobile_file.name,
            mobile_file_size=6,
            mobile_sha256="b" * 64,
            thumbnail_file_name=thumb_file.name,
        )

    orig_to_thread = asyncio.to_thread
    to_thread_called = False

    async def spy_to_thread(func, /, *args, **kwargs):
        nonlocal to_thread_called
        if func == fake_import:
            to_thread_called = True
        return await orig_to_thread(func, *args, **kwargs)

    monkeypatch.setattr(app.state.worker, "import_local_file", fake_import)
    monkeypatch.setattr("valo_hub.api.ingest.asyncio.to_thread", spy_to_thread)

    res = client.post(
        "/api/ingest/local",
        json={
            "source_path": str(src_video),
            "title": "Team A vs Team B",
            "tournament": "Custom Scrim",
            "match_date": "2026-12-20",
            "format": "BO1",
            "team_a_name": "Team A",
            "team_a_tag": "TA",
            "team_b_name": "Team B",
            "team_b_tag": "TB",
            "map_number": 1,
            "map_name": "Ascent",
            "team_a_score": 13,
            "team_b_score": 6,
            "player_stats": [s.model_dump() for s in _ten_stats()],
        },
    )
    assert res.status_code == 200
    map_id = res.json()["map_video_id"]
    assert res.json()["status"] == "ready"
    assert to_thread_called is True
    assert len(called_in_thread) == 1

    pc_path = app.state.paths.videos_dir / f"{map_id}_pc.mp4"
    mobile_path = app.state.paths.videos_dir / f"{map_id}_mobile.mp4"
    thumb_path = app.state.paths.thumbnails_dir / f"{map_id}.jpg"
    assert pc_path.is_file() and mobile_path.is_file() and thumb_path.is_file()

    deleted = client.delete(f"/api/catalog/maps/{map_id}")
    assert deleted.status_code == 200
    assert not pc_path.exists()
    assert not mobile_path.exists()
    assert not thumb_path.exists()
    assert client.get(f"/api/catalog/maps/{map_id}").status_code == 404


def test_auth_health_and_settings_isolation(app_and_client, tmp_path: Path) -> None:
    app, loopback_client = app_and_client
    raw_settings = app.state.repo.get_settings()
    token = raw_settings["pair_token"]

    # Health is reachable from both loopback and LAN without token.
    # Avoid re-entering lifespan on the already-running app fixture.
    lan_client = TestClient(app, client=("192.168.1.50", 54321))
    health = lan_client.get("/api/health")
    assert health.status_code == 200
    hdata = health.json()
    assert hdata["status"] == "ok"
    assert hdata["version"] == __version__
    assert hdata["hub_name"]
    assert "yt_dlp_version" in hdata
    assert "ffmpeg_version" in hdata

    # LAN requests require X-ValoUnivr-Token.
    assert lan_client.get("/api/catalog/feed").status_code == 401
    assert (
        lan_client.get(
            "/api/catalog/feed",
            headers={"X-ValoUnivr-Token": "wrong-token"},
        ).status_code
        == 401
    )
    assert (
        lan_client.get(
            "/api/catalog/feed",
            headers={"X-ValoUnivr-Token": token},
        ).status_code
        == 200
    )

    # require_loopback_only allows loopback/testclient and denies LAN with 403.
    probe_app = FastAPI()

    @probe_app.get("/local-only", dependencies=[Depends(require_loopback_only)])
    async def local_only():
        return {"ok": True}

    assert TestClient(probe_app).get("/local-only").status_code == 200
    assert TestClient(probe_app, client=("127.0.0.1", 50000)).get("/local-only").status_code == 200
    assert TestClient(probe_app, client=("::1", 50000)).get("/local-only").status_code == 200
    assert TestClient(probe_app, client=("192.168.1.50", 50000)).get("/local-only").status_code == 403

    # /api/settings never exposes or mutates pair_token / pair_pin.
    gs = loopback_client.get("/api/settings")
    assert gs.status_code == 200
    sdata = gs.json()
    assert "pair_token" not in sdata
    assert "pair_pin" not in sdata
    assert sdata["mobile_quality"] == "720p_mobile"

    ps = loopback_client.patch(
        "/api/settings",
        json={"mobile_quality": "original", "spoiler_shield_default": False},
    )
    assert ps.status_code == 200
    pdata = ps.json()
    assert "pair_token" not in pdata
    assert "pair_pin" not in pdata
    assert pdata["mobile_quality"] == "original"
    assert pdata["spoiler_shield_default"] is False

    forbidden_patch = loopback_client.patch("/api/settings", json={"pair_token": "hijack"})
    assert forbidden_patch.status_code in (400, 422)
    assert app.state.repo.get_settings()["pair_token"] == token


def test_ingest_jobs_spoiler_shield_uses_format_slot_denominator(
    app_and_client,
    seeded_bo3_2_0: dict[str, Any],
    seeded_bo3_2_1: dict[str, Any],
) -> None:
    app, client = app_and_client
    # Leave Map 1 ready (100%) and Maps 2 (+3 on 2-1) queued (0%).
    app.state.repo.update_map_status(seeded_bo3_2_0["map_ids"][1], "queued")
    app.state.repo.update_map_status(seeded_bo3_2_1["map_ids"][1], "queued")
    app.state.repo.update_map_status(seeded_bo3_2_1["map_ids"][2], "queued")

    safe_jobs = client.get("/api/ingest/jobs", params={"spoiler_shield": "true"})
    assert safe_jobs.status_code == 200
    by_id_safe = {j["series_id"]: j for j in safe_jobs.json()["jobs"]}
    assert by_id_safe[seeded_bo3_2_0["series"]["id"]]["progress_pct"] == 33.3
    assert by_id_safe[seeded_bo3_2_1["series"]["id"]]["progress_pct"] == 33.3
    assert by_id_safe[seeded_bo3_2_0["series"]["id"]]["progress_pct"] == (
        by_id_safe[seeded_bo3_2_1["series"]["id"]]["progress_pct"]
    )

    open_jobs = client.get("/api/ingest/jobs", params={"spoiler_shield": "false"})
    assert open_jobs.status_code == 200
    by_id_open = {j["series_id"]: j for j in open_jobs.json()["jobs"]}
    assert by_id_open[seeded_bo3_2_0["series"]["id"]]["progress_pct"] == 50.0
    assert by_id_open[seeded_bo3_2_1["series"]["id"]]["progress_pct"] == 33.3


def test_decider_only_ready_map_does_not_leak_in_feed_or_archive(app_and_client) -> None:
    app, client = app_and_client
    app.state.repo.update_settings({"hide_duration_in_spoiler": False})
    seeded = _seed_series(
        app.state.repo,
        vlr_match_id="400099",
        title="Team X vs Team Y",
        tournament="VCT Lock-In",
        match_date="2026-12-15",
        fmt="BO3",
        team_a=("Team X", "TMX"),
        team_b=("Team Y", "TMY"),
        series_score=(2, 1),
        maps_spec=[
            (1, "Ascent", "261215120001", 13, 10, ["Jett", "Omen", "Killjoy", "Sova", "KAY/O"], ["Raze", "Omen", "Cypher", "Sova", "Breach"]),
            (2, "Lotus", "261215120002", 9, 13, ["Raze", "Omen", "Viper", "Fade", "Killjoy"], ["Raze", "Omen", "Viper", "Skye", "Cypher"]),
            (3, "Pearl", "261215120003", 13, 11, ["Neon", "Harbor", "Viper", "Skye", "Killjoy"], ["Jett", "Astra", "Viper", "Fade", "Killjoy"]),
        ],
    )
    # Only locked Map 3 is ready; Maps 1 and 2 are still queued.
    app.state.repo.update_map_status(seeded["map_ids"][0], "queued")
    app.state.repo.update_map_status(seeded["map_ids"][1], "queued")

    feed_safe = client.get("/api/catalog/feed", params={"spoiler_shield": "true"})
    assert feed_safe.status_code == 200
    items = feed_safe.json()["items"]
    assert len(items) == 1
    card = items[0]
    assert card["thumbnail_map_id"] is None
    assert card["thumbnail_file_name"] is None
    assert card["resume_map_id"] is None
    assert "duration_sec" not in card

    archive_safe = client.get("/api/catalog/series", params={"spoiler_shield": "true"})
    assert archive_safe.status_code == 200
    acard = archive_safe.json()["items"][0]
    # Maps 1-2 exist (queued), so archive uses guaranteed Map 1 — never locked Map 3.
    assert acard["thumbnail_map_id"] == "261215120001"
    assert acard["resume_map_id"] == "261215120001"

    # When ONLY a locked decider map row exists in DB, archive must also return None.
    only_decider = _seed_series(
        app.state.repo,
        vlr_match_id="400100",
        title="Team P vs Team Q",
        tournament="VCT Lock-In",
        match_date="2026-12-16",
        fmt="BO3",
        team_a=("Team P", "TMP"),
        team_b=("Team Q", "TMQ"),
        series_score=(2, 1),
        maps_spec=[
            (3, "Sunset", "261216120003", 13, 8, ["Neon", "Omen", "Cypher", "Sova", "Breach"], ["Raze", "Omen", "Cypher", "Gekko", "Breach"]),
        ],
    )
    archive_only_decider = client.get("/api/catalog/series", params={"spoiler_shield": "true"})
    by_sid = {item["series_id"]: item for item in archive_only_decider.json()["items"]}
    dcard = by_sid[only_decider["series"]["id"]]
    assert dcard["thumbnail_map_id"] is None
    assert dcard["thumbnail_file_name"] is None
    assert dcard["resume_map_id"] is None
    assert "duration_sec" not in dcard

    # Filtering by locked Map 3's name or agent returns empty.
    assert client.get("/api/catalog/feed", params={"spoiler_shield": "true", "map_name": "Pearl"}).json()["items"] == []
    assert client.get("/api/catalog/series", params={"spoiler_shield": "true", "agent_name": "Neon"}).json()["items"] == []


def test_local_import_loopback_only_and_malformed_path(app_and_client, tmp_path: Path) -> None:
    app, loopback_client = app_and_client
    token = app.state.repo.get_settings()["pair_token"]
    local_file = tmp_path / "vod.mp4"
    local_file.write_bytes(b"mp4")

    payload = {
        "source_path": str(local_file),
        "title": "Local A vs Local B",
        "tournament": "Scrim",
        "match_date": "2026-12-20",
        "format": "BO1",
        "team_a_name": "Local A",
        "team_a_tag": "LCA",
        "team_b_name": "Local B",
        "team_b_tag": "LCB",
        "map_number": 1,
        "map_name": "Ascent",
    }

    lan_client = TestClient(app, client=("192.168.1.50", 54321))
    lan_res = lan_client.post(
        "/api/ingest/local",
        json=payload,
        headers={"X-ValoUnivr-Token": token},
    )
    assert lan_res.status_code == 403

    bad_path_payload = dict(payload)
    bad_path_payload["source_path"] = f"{local_file}\x00evil.mp4"
    bad_res = loopback_client.post("/api/ingest/local", json=bad_path_payload)
    assert bad_res.status_code == 400


def test_non_ascii_token_and_safe_unlink_oserror(
    app_and_client,
    seeded_bo3_2_0: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app, loopback_client = app_and_client
    lan_client = TestClient(app, client=("192.168.1.50", 54321))

    # Non-ASCII token header (latin-1 bytes as Starlette decodes them) must return 401 cleanly (not HTTP 500).
    res = lan_client.get(
        "/api/catalog/feed",
        headers=[(b"X-ValoUnivr-Token", "tok\u00e9n-inval\u00efd".encode("latin-1"))],
    )
    assert res.status_code == 401

    # Simulated Windows file lock (PermissionError) during unlink still completes soft delete with 200.
    map_id = seeded_bo3_2_0["map_ids"][0]
    pc_path = app.state.paths.videos_dir / f"{map_id}_pc.mp4"
    pc_path.write_bytes(b"locked-video")

    orig_unlink = Path.unlink

    def locked_unlink(self: Path, *args, **kwargs):
        if self == pc_path.resolve():
            raise PermissionError("file in use")
        return orig_unlink(self, *args, **kwargs)

    monkeypatch.setattr(Path, "unlink", locked_unlink)
    deleted = loopback_client.delete(f"/api/catalog/maps/{map_id}")
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True
    assert deleted.json()["files_removed"] is False
    assert loopback_client.get(f"/api/catalog/maps/{map_id}").status_code == 404


def test_robustness_timeout_health_thread_and_progress_validation(
    app_and_client,
    seeded_bo3_2_0: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app, client = app_and_client

    # 1. GET /api/health delegates detect_tool_versions via asyncio.to_thread.
    orig_to_thread = asyncio.to_thread
    health_in_thread = False

    async def spy_health_thread(func, /, *args, **kwargs):
        nonlocal health_in_thread
        if func == app.state.worker.detect_tool_versions:
            health_in_thread = True
        return await orig_to_thread(func, *args, **kwargs)

    monkeypatch.setattr("valo_hub.app.asyncio.to_thread", spy_health_thread)
    assert client.get("/api/health").status_code == 200
    assert health_in_thread is True

    # 2. TimeoutError / OSError from search_youtube_candidates falls back cleanly to needs_review.
    scraped = _scraped_bo3_fixture()
    scraped.vlr_match_id = "500199"
    scraped.vlr_url = "https://www.vlr.gg/500199/alpha-vs-bravo-timeout"

    async def fake_fetch(url: str):
        return scraped

    async def fake_timeout(query: str, *, limit: int = 8, timeout_sec: float = 30.0):
        raise TimeoutError("yt-dlp hung")

    monkeypatch.setattr("valo_hub.api.ingest.fetch_vlr_match", fake_fetch)
    monkeypatch.setattr("valo_hub.api.ingest.search_youtube_candidates", fake_timeout)
    blind_res = client.post("/api/ingest/vlr/blind-start", json={"vlr_url": scraped.vlr_url})
    assert blind_res.status_code == 200
    assert blind_res.json()["status"] == "needs_review"

    # 3. Malformed updated_at in PUT /api/catalog/maps/{id}/progress returns 400.
    bad_prog = client.put(
        f"/api/catalog/maps/{seeded_bo3_2_0['map_ids'][0]}/progress",
        json={"position_sec": 10.0, "completed": False, "updated_at": "not-a-timestamp"},
    )
    assert bad_prog.status_code == 400


def test_ingest_jobs_spoiler_shield_clamps_ready_series_to_100(
    app_and_client,
    seeded_bo3_2_0: dict[str, Any],
    seeded_bo3_2_1: dict[str, Any],
) -> None:
    _, client = app_and_client
    safe_jobs = client.get("/api/ingest/jobs", params={"spoiler_shield": "true"})
    assert safe_jobs.status_code == 200
    by_id_safe = {j["series_id"]: j for j in safe_jobs.json()["jobs"]}
    job_2_0 = by_id_safe[seeded_bo3_2_0["series"]["id"]]
    job_2_1 = by_id_safe[seeded_bo3_2_1["series"]["id"]]
    assert job_2_0["status"] == "ready"
    assert job_2_1["status"] == "ready"
    assert job_2_0["progress_pct"] == 100.0
    assert job_2_1["progress_pct"] == 100.0


def test_manual_commit_updates_in_place_and_rejects_duplicate_map_number(
    app_and_client,
) -> None:
    app, client = app_and_client
    enqueued: list[str] = []
    app.state.worker.enqueue_map_download = lambda map_id: enqueued.append(map_id) or True

    base_payload: dict[str, Any] = {
        "vlr_match_id": "700001",
        "vlr_url": "https://www.vlr.gg/700001/fnc-vs-sen",
        "title": "FNATIC vs Sentinels",
        "tournament": "VCT Masters",
        "match_date": "2026-12-19",
        "format": "BO3",
        "team_a_name": "FNATIC",
        "team_a_tag": "FNC",
        "team_b_name": "Sentinels",
        "team_b_tag": "SEN",
        "team_a_series_score": 2,
        "team_b_series_score": 0,
        "maps": [
            {
                "map_number": 1,
                "map_name": "Ascent",
                "team_a_score": 13,
                "team_b_score": 7,
                "youtube_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                "youtube_section": "00:10:00-00:55:00",
                "player_stats": [s.model_dump() for s in _ten_stats()],
            },
            {
                "map_number": 1,
                "map_name": "Bind",
                "team_a_score": 13,
                "team_b_score": 5,
                "youtube_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            },
        ],
    }
    dup_resp = client.post("/api/ingest/vlr/commit", json=base_payload)
    assert dup_resp.status_code == 400
    assert "Duplicate map_number" in dup_resp.json()["detail"]
    assert app.state.repo.list_map_videos() == []

    # Initial valid commit
    first_payload = dict(base_payload)
    first_payload["maps"] = [base_payload["maps"][0]]
    first = client.post("/api/ingest/vlr/commit", json=first_payload)
    assert first.status_code == 200
    original_map_id = first.json()["maps"][0]["map_video_id"]
    assert enqueued == [original_map_id]

    # Mark map ready, then re-commit with edited scores/map_name/player_stats and SAME canonical URL+section.
    app.state.repo.update_map_status(original_map_id, "ready")
    enqueued.clear()
    updated_stats = [s.model_dump() for s in _ten_stats()]
    updated_stats[0]["player_name"] = "DerkeCurated"
    edit_payload = dict(first_payload)
    edit_payload["maps"] = [
        {
            "map_number": 1,
            "map_name": "Haven",
            "team_a_score": 13,
            "team_b_score": 11,
            "team_a_atk_score": 8,
            "team_a_def_score": 5,
            "team_b_atk_score": 7,
            "team_b_def_score": 4,
            "youtube_url": "https://youtu.be/dQw4w9WgXcQ",
            "youtube_section": "00:10:00-00:55:00",
            "player_stats": updated_stats,
        }
    ]
    recommit = client.post("/api/ingest/vlr/commit", json=edit_payload)
    assert recommit.status_code == 200
    assert recommit.json()["maps"][0]["map_video_id"] == original_map_id
    assert recommit.json()["maps"][0]["status"] == "ready"
    assert enqueued == []

    stored_maps = app.state.repo.list_map_videos(series_id=first.json()["series_id"])
    assert len(stored_maps) == 1
    assert stored_maps[0]["map_name"] == "Haven"
    assert stored_maps[0]["team_a_score"] == 13
    assert stored_maps[0]["team_b_score"] == 11
    assert stored_maps[0]["team_a_atk_score"] == 8
    assert stored_maps[0]["status"] == "ready"
    detail = app.state.repo.get_map_detail(original_map_id)
    assert detail is not None
    assert detail["player_stats"][0]["player_name"] == "DerkeCurated"

    # Changing section on ready map resets status to queued and re-enqueues in place.
    change_payload = dict(edit_payload)
    change_payload["maps"] = [dict(edit_payload["maps"][0], youtube_section="00:12:00-00:58:00")]
    requeue = client.post("/api/ingest/vlr/commit", json=change_payload)
    assert requeue.status_code == 200
    assert requeue.json()["maps"][0]["map_video_id"] == original_map_id
    assert requeue.json()["maps"][0]["status"] == "queued"
    assert enqueued == [original_map_id]
    assert len(app.state.repo.list_map_videos(series_id=first.json()["series_id"])) == 1


def test_resume_picks_unlocked_decider_and_search_by_12_digit_id_respects_shield(
    app_and_client,
    seeded_bo3_2_1: dict[str, Any],
) -> None:
    _, client = app_and_client
    map1_id, map2_id, map3_id = seeded_bo3_2_1["map_ids"]
    series_id = seeded_bo3_2_1["series"]["id"]

    # Before Map 2 is completed: searching locked Map 3 ID under Spoiler Shield returns empty.
    assert client.get(
        "/api/catalog/feed",
        params={"spoiler_shield": "true", "search": map3_id},
    ).json()["items"] == []
    assert client.get(
        "/api/catalog/series",
        params={"spoiler_shield": "true", "search": map3_id},
    ).json()["items"] == []

    # Guaranteed Map 1 ID matches under Spoiler Shield and unshielded.
    feed_m1 = client.get(
        "/api/catalog/feed",
        params={"spoiler_shield": "true", "search": map1_id},
    ).json()["items"]
    assert [i["series_id"] for i in feed_m1] == [series_id]
    archive_m1 = client.get(
        "/api/catalog/series",
        params={"spoiler_shield": "true", "search": map1_id},
    ).json()["items"]
    assert [i["series_id"] for i in archive_m1] == [series_id]
    open_m3 = client.get(
        "/api/catalog/feed",
        params={"spoiler_shield": "false", "search": map3_id},
    ).json()["items"]
    assert [i["id"] for i in open_m3] == [map3_id]

    # Mark Map 1 and Map 2 completed -> Map 3 unlocks and becomes resume_map_id + searchable.
    client.put(f"/api/catalog/maps/{map1_id}/progress", json={"position_sec": 2400.0, "completed": True})
    client.put(f"/api/catalog/maps/{map2_id}/progress", json={"position_sec": 2700.0, "completed": True})

    feed_after = client.get(
        "/api/catalog/feed",
        params={"spoiler_shield": "true", "search": map3_id},
    ).json()["items"]
    assert [i["series_id"] for i in feed_after] == [series_id]
    assert feed_after[0]["resume_map_id"] == map3_id

    archive_after = client.get(
        "/api/catalog/series",
        params={"spoiler_shield": "true", "search": map3_id},
    ).json()["items"]
    assert [i["series_id"] for i in archive_after] == [series_id]
    assert archive_after[0]["resume_map_id"] == map3_id
