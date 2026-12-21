from __future__ import annotations

from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from valo_hub.scraper.vlr import (
    ScrapedMap,
    ScrapedPlayerStat,
    ScrapedSeries,
    VlrSearchCandidate,
    fetch_vlr_match,
    parse_match_html,
    parse_search_html,
    search_vlr,
)

FIXTURES_DIR = Path(__file__).parent / "fixtures"
FIXTURE_SEARCH = FIXTURES_DIR / "vlr_search.html"
FIXTURE_BO3 = FIXTURES_DIR / "vlr_match_bo3.html"
FIXTURE_INCOMPLETE = FIXTURES_DIR / "vlr_match_incomplete.html"


def _build_synthetic_match_html(
    *,
    format_label: str,
    score_a: int,
    score_b: int,
    a_wins: bool,
    maps: list[tuple[str, int, int, str]],
    vod_links: list[tuple[str, str]] | None = None,
    include_unplayed_placeholder: bool = False,
) -> str:
    a_cls = "match-header-vs-score-winner" if a_wins else "match-header-vs-score-loser"
    b_cls = "match-header-vs-score-loser" if a_wins else "match-header-vs-score-winner"

    nav_items = ['<div class="vm-stats-gamesnav-item" data-game-id="all">All Maps</div>']
    game_blocks = []
    for idx, (map_name, ms_a, ms_b, agent) in enumerate(maps, start=1):
        gid = str(700 + idx)
        nav_items.append(
            f'<div class="vm-stats-gamesnav-item" data-game-id="{gid}">'
            f"<div><span>{idx}</span> {map_name}</div></div>"
        )
        game_blocks.append(
            f"""
            <div class="vm-stats-game" data-game-id="{gid}">
              <div class="vm-stats-game-header">
                <div class="team"><div class="score">{ms_a}</div><div class="team-name">Alpha</div></div>
                <div class="map"><div><span>{map_name}</span></div></div>
                <div class="team mod-right"><div class="team-name">Beta</div><div class="score">{ms_b}</div></div>
              </div>
              <table class="wf-table-inset mod-overview">
                <tbody>
                  <tr>
                    <td class="mod-player"><div class="text-of">A1</div><div class="ge-text-light">ALP</div></td>
                    <td class="mod-agents"><img src="/a.png" title="{agent}" alt="{agent}"></td>
                    <td class="mod-stat">1.10</td>
                    <td class="mod-stat">200</td>
                    <td class="mod-stat mod-vlr-kills">15</td>
                    <td class="mod-stat mod-vlr-deaths">/12/</td>
                    <td class="mod-stat mod-vlr-assists">5</td>
                    <td class="mod-stat mod-kd-diff">+3</td>
                    <td class="mod-stat">75%</td>
                    <td class="mod-stat">140</td>
                    <td class="mod-stat">25%</td>
                    <td class="mod-stat mod-fb">2</td>
                    <td class="mod-stat mod-fd">1</td>
                  </tr>
                </tbody>
              </table>
              <table class="wf-table-inset mod-overview">
                <tbody>
                  <tr>
                    <td class="mod-player"><div class="text-of">B1</div><div class="ge-text-light">BET</div></td>
                    <td class="mod-agents"><img src="/b.png" title="Omen" alt="Omen"></td>
                    <td class="mod-stat">0.90</td>
                    <td class="mod-stat">180</td>
                    <td class="mod-stat mod-vlr-kills">12</td>
                    <td class="mod-stat mod-vlr-deaths">/15/</td>
                    <td class="mod-stat mod-vlr-assists">4</td>
                    <td class="mod-stat mod-kd-diff">-3</td>
                    <td class="mod-stat">65%</td>
                    <td class="mod-stat">120</td>
                    <td class="mod-stat">22%</td>
                    <td class="mod-stat mod-fb">1</td>
                    <td class="mod-stat mod-fd">2</td>
                  </tr>
                </tbody>
              </table>
            </div>
            """
        )

    if include_unplayed_placeholder:
        nav_items.append(
            f'<div class="vm-stats-gamesnav-item" data-game-id="999">'
            f"<div><span>{len(maps) + 1}</span> Bind</div></div>"
        )
        game_blocks.append(
            """
            <div class="vm-stats-game" data-game-id="999">
              <div class="vm-stats-game-header">
                <div class="team"><div class="score"></div><div class="team-name">Alpha</div></div>
                <div class="map"><div><span>Bind</span></div></div>
                <div class="team mod-right"><div class="team-name">Beta</div><div class="score"></div></div>
              </div>
            </div>
            """
        )

    vod_html = ""
    if vod_links:
        anchors = "".join(f'<a href="{href}">{label}</a>' for href, label in vod_links)
        vod_html = f'<div class="match-vods"><div class="wf-card">{anchors}</div></div>'

    return f"""
    <html><body>
      <div class="wf-card match-header">
        <a class="match-header-event">
          <div><div style="font-weight: 700;">Test Tourney</div><div class="match-header-event-series">Finals</div></div>
        </a>
        <div class="match-header-date"><div class="moment-tz-convert" data-utc-ts="2026-09-01 12:00:00">September 1, 2026</div></div>
        <div class="match-header-vs">
          <a class="match-header-link mod-1"><div class="wf-title-med">Alpha</div></a>
          <div class="match-header-vs-score">
            <div class="match-header-vs-note">final</div>
            <div class="js-spoiler">
              <span class="{a_cls}">{score_a}</span>
              <span class="match-header-vs-score-colon">:</span>
              <span class="{b_cls}">{score_b}</span>
            </div>
            <div class="match-header-vs-note">{format_label}</div>
          </div>
          <a class="match-header-link mod-2"><div class="wf-title-med">Beta</div></a>
        </div>
      </div>
      {vod_html}
      <div class="vm-stats">
        <div class="vm-stats-gamesnav">{"".join(nav_items)}</div>
        <div class="vm-stats-container">{"".join(game_blocks)}</div>
      </div>
    </body></html>
    """


def test_parse_search_html_extracts_matches():
    results = parse_search_html(FIXTURE_SEARCH.read_text(encoding="utf-8"))
    assert len(results) == 3
    assert all(isinstance(item, VlrSearchCandidate) for item in results)

    first = results[0]
    assert first.vlr_match_id == "12345"
    assert first.vlr_url == "https://www.vlr.gg/12345/fnatic-vs-loud-champions-tour-2026-masters-tokyo-gf"
    assert first.team_a_name == "Fnatic"
    assert first.team_b_name == "LOUD"
    assert first.tournament == "Champions Tour 2026: Masters Tokyo"
    assert first.stage == "Grand Final"
    assert first.match_date == "June 25, 2026"

    second = results[1]
    assert second.vlr_match_id == "67890"
    assert second.team_a_name == "Paper Rex"
    assert second.team_b_name == "Evil Geniuses"

    third = results[2]
    assert third.vlr_match_id == "99999"
    assert third.team_a_name == "Team Heretics"
    assert third.team_b_name == "Gen.G"
    assert third.tournament is not None


def test_parse_match_html_extracts_series_comps_stats_and_filters_youtube_vods():
    series = parse_match_html(
        FIXTURE_BO3.read_text(encoding="utf-8"),
        "https://www.vlr.gg/12345/fnatic-vs-loud",
    )
    assert isinstance(series, ScrapedSeries)
    assert series.vlr_match_id == "12345"
    assert series.vlr_url == "https://www.vlr.gg/12345/fnatic-vs-loud"
    assert series.title == "Fnatic vs. LOUD"
    assert series.tournament == "Champions Tour 2026: Masters Tokyo"
    assert series.stage == "Playoffs: Grand Final"
    assert series.match_date == "2026-06-25"
    assert series.format == "BO3"
    assert series.team_a_name == "Fnatic"
    assert series.team_a_tag == "FNC"
    assert series.team_b_name == "LOUD"
    assert series.team_b_tag == "LOUD"
    assert series.team_a_series_score == 2
    assert series.team_b_series_score == 0
    assert series.veto_text == (
        "FNC ban Pearl; LOUD ban Sunset; FNC pick Lotus; "
        "LOUD pick Ascent; FNC ban Split; LOUD ban Icebox; Haven remains"
    )
    assert len(series.maps) == 2

    map1, map2 = series.maps
    assert isinstance(map1, ScrapedMap)
    assert map1.map_number == 1
    assert map1.map_name == "Lotus"
    assert map1.team_a_score == 13
    assert map1.team_b_score == 8
    assert map1.team_a_atk_score == 7
    assert map1.team_a_def_score == 6
    assert map1.team_b_atk_score == 3
    assert map1.team_b_def_score == 5
    assert map1.youtube_vod_urls == [
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
    ]
    assert all("youtube.com" in u or "youtu.be" in u for u in map1.youtube_vod_urls)
    assert all("twitch.tv" not in u for u in map1.youtube_vod_urls)

    assert len(map1.player_stats) == 10
    derke = map1.player_stats[0]
    assert isinstance(derke, ScrapedPlayerStat)
    assert derke.team_side == "A"
    assert derke.slot_order == 1
    assert derke.player_name == "Derke"
    assert derke.agent_name == "Raze"
    # Ensures mod-both is read rather than concatenating mod-t/mod-ct spans.
    assert derke.rating == 1.45
    assert derke.acs == 298
    assert derke.kills == 22
    assert derke.deaths == 12
    assert derke.assists == 5
    assert derke.kd_diff == 10
    assert derke.kast_pct == 81
    assert derke.adr == 189
    assert derke.hs_pct == 32
    assert derke.first_kills == 6
    assert derke.first_deaths == 2

    aspas = map1.player_stats[5]
    assert aspas.team_side == "B"
    assert aspas.slot_order == 1
    assert aspas.player_name == "aspas"
    assert aspas.agent_name == "Raze"  # extracted from alt when title absent
    assert aspas.kd_diff == -1

    less = map1.player_stats[6]
    assert less.player_name == "Less"
    assert less.kd_diff == -5  # unicode minus U+2212

    assert map2.map_number == 2
    assert map2.map_name == "Ascent"
    assert map2.team_a_score == 13
    assert map2.team_b_score == 10
    assert map2.team_a_atk_score == 5
    assert map2.team_a_def_score == 8
    assert map2.team_b_atk_score == 4
    assert map2.team_b_def_score == 6
    assert map2.youtube_vod_urls == [
        "https://youtu.be/M7lc1UVf-VE",
        "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
    ]
    assert len(map2.player_stats) == 10
    assert map2.player_stats[3].agent_name == "KAY/O"


def test_parse_match_html_handles_overtime_and_missing_optional_fields():
    series = parse_match_html(
        FIXTURE_INCOMPLETE.read_text(encoding="utf-8"),
        "https://www.vlr.gg/99999/test-match",
    )
    assert series.vlr_match_id == "99999"
    assert series.format == "BO1"
    assert series.veto_text is None
    assert series.match_date == "March 10, 2026"
    assert series.team_a_series_score == 1
    assert series.team_b_series_score == 0
    assert len(series.maps) == 1

    map1 = series.maps[0]
    assert map1.map_name == "Haven"
    assert map1.team_a_score == 15
    assert map1.team_b_score == 13
    assert map1.team_a_atk_score is None
    assert map1.team_a_def_score is None
    assert map1.team_b_atk_score is None
    assert map1.team_b_def_score is None
    assert map1.youtube_vod_urls == []

    p1 = map1.player_stats[0]
    assert p1.player_name == "p1"
    assert p1.agent_name == "Jett"
    assert p1.rating is None
    assert p1.acs == 255
    assert p1.kills == 23
    assert p1.deaths == 18
    assert p1.assists == 4
    assert p1.kd_diff == 5
    assert p1.kast_pct is None
    assert p1.adr is None
    assert p1.hs_pct is None
    assert p1.first_kills is None
    assert p1.first_deaths is None

    p2 = map1.player_stats[1]
    assert p2.rating is None
    assert p2.kd_diff == -2
    assert p2.kast_pct is None


def test_parse_match_html_supports_bo3_2_1_and_bo5_and_skips_unplayed():
    bo3_html = _build_synthetic_match_html(
        format_label="Bo3",
        score_a=1,
        score_b=2,
        a_wins=False,
        maps=[("Split", 13, 9, "Raze"), ("Bind", 10, 13, "Brimstone"), ("Icebox", 11, 13, "Viper")],
        vod_links=[("https://www.youtube.com/watch?v=11111111111", "Map 1")],
    )
    bo3 = parse_match_html(bo3_html, "https://www.vlr.gg/55555/alpha-vs-beta/")
    assert bo3.vlr_match_id == "55555"
    assert bo3.format == "BO3"
    assert bo3.team_a_series_score == 1
    assert bo3.team_b_series_score == 2
    assert [m.map_name for m in bo3.maps] == ["Split", "Bind", "Icebox"]
    assert bo3.maps[0].youtube_vod_urls == ["https://www.youtube.com/watch?v=11111111111"]
    assert bo3.maps[1].youtube_vod_urls == []

    bo5_html = _build_synthetic_match_html(
        format_label="Best of 5",
        score_a=3,
        score_b=1,
        a_wins=True,
        maps=[
            ("Lotus", 13, 7, "Raze"),
            ("Ascent", 9, 13, "Jett"),
            ("Haven", 13, 11, "Neon"),
            ("Sunset", 14, 12, "Raze"),
        ],
        include_unplayed_placeholder=True,
    )
    bo5 = parse_match_html(bo5_html, "https://vlr.gg/77777")
    assert bo5.vlr_match_id == "77777"
    assert bo5.format == "BO5"
    assert bo5.team_a_series_score == 3
    assert bo5.team_b_series_score == 1
    assert [m.map_number for m in bo5.maps] == [1, 2, 3, 4]
    assert [m.map_name for m in bo5.maps] == ["Lotus", "Ascent", "Haven", "Sunset"]


def test_parse_match_html_rejects_invalid_vlr_url():
    html = FIXTURE_BO3.read_text(encoding="utf-8")
    with pytest.raises(ValueError):
        parse_match_html(html, "https://evil.com/12345/fnatic-vs-loud")
    with pytest.raises(ValueError):
        parse_match_html(html, "https://www.vlr.gg/team/2593/fnatic")


async def test_search_vlr_uses_injected_client():
    captured: list[httpx.Request] = []
    search_html = FIXTURE_SEARCH.read_text(encoding="utf-8")

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, text=search_html)

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        candidates = await search_vlr("fnatic loud", client=client)

    assert len(captured) == 1
    req = captured[0]
    assert req.url.host == "www.vlr.gg"
    assert req.url.path == "/search/"
    params = parse_qs(urlsplit(str(req.url)).query)
    assert params["q"] == ["fnatic loud"]
    assert params["type"] == ["matches"]
    assert len(candidates) == 3
    assert candidates[0].vlr_match_id == "12345"


async def test_fetch_vlr_match_validates_url_before_request_and_uses_client():
    captured: list[httpx.Request] = []
    match_html = FIXTURE_BO3.read_text(encoding="utf-8")

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, text=match_html)

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        with pytest.raises(ValueError):
            await fetch_vlr_match("https://vlr.gg.evil.com/12345/fake", client=client)
        assert captured == []

        series = await fetch_vlr_match("https://www.vlr.gg/12345/fnatic-vs-loud", client=client)

    assert len(captured) == 1
    assert str(captured[0].url) == "https://www.vlr.gg/12345/fnatic-vs-loud"
    assert series.vlr_match_id == "12345"
    assert len(series.maps) == 2


async def test_fetch_vlr_match_raises_on_http_error():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, text="Service Unavailable")

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        with pytest.raises(httpx.HTTPStatusError):
            await fetch_vlr_match("https://www.vlr.gg/12345/fnatic-vs-loud", client=client)


def test_parse_search_html_rejects_protocol_relative_urls():
    html = """
    <html><body>
      <a href="//evil.com/12345/fake-match" class="wf-module-item search-item">
        <div class="search-item-title">EvilA vs. EvilB</div>
      </a>
      <a href="//www.vlr.gg/23456/proto-rel-match" class="wf-module-item search-item">
        <div class="search-item-title">ProtoA vs. ProtoB</div>
      </a>
      <a href="/34567/valid-match" class="wf-module-item search-item">
        <div class="search-item-title">ValidA vs. ValidB</div>
      </a>
    </body></html>
    """
    results = parse_search_html(html)
    assert [c.vlr_match_id for c in results] == ["34567"]
    assert results[0].vlr_url == "https://www.vlr.gg/34567/valid-match"


def test_parse_match_html_vod_unplayed_and_multi_map_labels():
    html = _build_synthetic_match_html(
        format_label="Bo3",
        score_a=2,
        score_b=0,
        a_wins=True,
        maps=[("Lotus", 13, 8, "Raze"), ("Ascent", 13, 10, "Jett")],
        vod_links=[
            ("https://www.youtube.com/watch?v=33333333333", "Map 3 - Haven"),
            ("https://www.youtube.com/watch?v=12121212121", "Map 1 & Map 2"),
            ("https://www.youtube.com/watch?v=99999999999", "Full Match"),
        ],
    )
    series = parse_match_html(html, "https://www.vlr.gg/88888/alpha-vs-beta")
    assert len(series.maps) == 2
    expected = [
        "https://www.youtube.com/watch?v=12121212121",
        "https://www.youtube.com/watch?v=99999999999",
    ]
    assert series.maps[0].youtube_vod_urls == expected
    assert series.maps[1].youtube_vod_urls == expected

