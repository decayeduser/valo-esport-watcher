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


def test_parse_match_html_2026_ovw_grid_and_sm_vod_timestamps():
    html = """
    <html><body>
      <div class="wf-card match-header">
        <a class="match-header-event">
          <div>
            <div style="font-weight: 700;">Valorant Champions 2026</div>
            <div class="match-header-event-series">Playoffs: Grand Final</div>
          </div>
        </a>
        <div class="match-header-date">
          <div class="moment-tz-convert" data-utc-ts="2026-10-18 09:00:00">October 18, 2026</div>
        </div>
        <div class="match-header-vs">
          <a class="match-header-link mod-1"><div class="wf-title-med">LOUD</div></a>
          <div class="match-header-vs-score">
            <div class="match-header-vs-note">final</div>
            <div class="js-spoiler">
              <span class="match-header-vs-score-winner">2</span>
              <span class="match-header-vs-score-colon">:</span>
              <span class="match-header-vs-score-loser">0</span>
            </div>
            <div class="match-header-vs-note">Bo3</div>
          </div>
          <a class="match-header-link mod-2"><div class="wf-title-med">Team Vitality</div></a>
        </div>
      </div>

      <div class="sm-vods match-streams-container mod-fill">
        <div class="sm-vod mod-embed" data-site="twitch">
          <div class="sm-body" data-site-id="99999" data-embed-site="twitch" data-embed-start="100">Full match</div>
          <a class="sm-ext" href="https://www.twitch.tv/videos/99999?t=1m40s"></a>
        </div>
        <div class="sm-vod mod-embed" data-site="youtube">
          <div class="sm-body" data-site-id="QnBTE-UVpX4" data-embed-site="youtube" data-embed-start="115">
            <span class="sm-vod-num">1</span><span class="sm-vod-name">Summit</span>
          </div>
          <a class="sm-ext" href="https://youtu.be/QnBTE-UVpX4?t=115"></a>
        </div>
        <div class="sm-vod mod-embed" data-site="youtube">
          <div class="sm-body" data-site-id="QnBTE-UVpX4" data-embed-site="youtube" data-embed-start="3400">
            <span class="sm-vod-num">2</span><span class="sm-vod-name">Lotus</span>
          </div>
          <a class="sm-ext" href="https://youtu.be/QnBTE-UVpX4?t=3400"></a>
        </div>
      </div>

      <div class="vm-stats">
        <div class="vm-stats-gamesnav">
          <div class="vm-stats-gamesnav-item" data-game-id="all">All Maps</div>
          <div class="vm-stats-gamesnav-item" data-game-id="301">1 Summit</div>
          <div class="vm-stats-gamesnav-item" data-game-id="302">2 Lotus</div>
        </div>
        <div class="vm-stats-container">
          <div class="vm-stats-game" data-game-id="301">
            <div class="vm-stats-game-header">
              <div class="team"><div class="score mod-win">13</div><div><div class="team-name">LOUD</div><span class="mod-t">7</span> / <span class="mod-ct">6</span></div></div>
              <div class="map">
                <div class="map-name"><span>Summit <span class="picked mod-1">PICK</span></span></div>
                <div class="map-duration">53:35</div>
              </div>
              <div class="team mod-right"><div><div class="team-name">Team Vitality</div><span class="mod-ct">5</span> / <span class="mod-t">4</span></div><div class="score">9</div></div>
            </div>
            <div class="ovw-table">
              <div class="ovw-row"><div class="ovw-cell">Header</div></div>
              <div class="ovw-row">
                <div class="ovw-cell mod-player"><div class="ovw-player"><a href="/player/1/p1"><div class="ovw-player-name text-of">cauanzin</div><div class="ovw-player-tag ge-text-light">LOUD</div></a></div></div>
                <div class="ovw-cell mod-agents"><div class="ovw-agents"><span class="stats-sq"><img src="/img/sova.png" alt="sova" title="Sova"></span></div></div>
                <div class="ovw-cell" data-col="rating2"><span class="stats-sq"><span class="side mod-both">1.35</span><span class="side mod-t">1.40</span><span class="side mod-ct">1.30</span></span></div>
                <div class="ovw-cell" data-col="acs"><span class="stats-sq"><span class="side mod-both">265</span></span></div>
                <div class="ovw-cell mod-kda"><span class="stats-sq mod-kda"><span class="ovw-kda-stat" data-col="kills"><span class="side mod-both">21</span></span><span class="ovw-kda-stat" data-col="deaths"><span class="side mod-both">13</span></span><span class="ovw-kda-stat" data-col="assists"><span class="side mod-both">7</span></span></span></div>
                <div class="ovw-cell" data-col="kd-diff"><span class="stats-sq"><span class="side mod-both">+8</span></span></div>
                <div class="ovw-cell" data-col="kast"><span class="stats-sq"><span class="side mod-both">82%</span></span></div>
                <div class="ovw-cell" data-col="adr"><span class="stats-sq"><span class="side mod-both">174</span></span></div>
                <div class="ovw-cell" data-col="hsp"><span class="stats-sq"><span class="side mod-both">29%</span></span></div>
                <div class="ovw-cell" data-col="fb"><span class="stats-sq"><span class="side mod-both">4</span></span></div>
                <div class="ovw-cell" data-col="fd"><span class="stats-sq"><span class="side mod-both">2</span></span></div>
              </div>
            </div>
            <div class="ovw-table">
              <div class="ovw-row"><div class="ovw-cell">Header</div></div>
              <div class="ovw-row">
                <div class="ovw-cell mod-player"><div class="ovw-player"><a href="/player/2/p2"><div class="ovw-player-name text-of">Derke</div><div class="ovw-player-tag ge-text-light">VIT</div></a></div></div>
                <div class="ovw-cell mod-agents"><div class="ovw-agents"><span class="stats-sq"><img src="/img/neon.png" alt="neon" title="Neon"></span></div></div>
                <div class="ovw-cell" data-col="rating2"><span class="stats-sq"><span class="side mod-both">0.95</span></span></div>
                <div class="ovw-cell" data-col="acs"><span class="stats-sq"><span class="side mod-both">210</span></span></div>
                <div class="ovw-cell mod-kda"><span class="stats-sq mod-kda"><span class="ovw-kda-stat" data-col="kills"><span class="side mod-both">16</span></span><span class="ovw-kda-stat" data-col="deaths"><span class="side mod-both">18</span></span><span class="ovw-kda-stat" data-col="assists"><span class="side mod-both">3</span></span></span></div>
                <div class="ovw-cell" data-col="kd-diff"><span class="stats-sq"><span class="side mod-both">-2</span></span></div>
                <div class="ovw-cell" data-col="kast"><span class="stats-sq"><span class="side mod-both">64%</span></span></div>
                <div class="ovw-cell" data-col="adr"><span class="stats-sq"><span class="side mod-both">141</span></span></div>
                <div class="ovw-cell" data-col="hsp"><span class="stats-sq"><span class="side mod-both">25%</span></span></div>
                <div class="ovw-cell" data-col="fb"><span class="stats-sq"><span class="side mod-both">3</span></span></div>
                <div class="ovw-cell" data-col="fd"><span class="stats-sq"><span class="side mod-both">5</span></span></div>
              </div>
            </div>
          </div>
          <div class="vm-stats-game" data-game-id="302">
            <div class="vm-stats-game-header">
              <div class="team"><div class="score mod-win">13</div><div><div class="team-name">LOUD</div></div></div>
              <div class="map">
                <div class="map-name"><span>Lotus</span></div>
                <div class="map-duration">49:13</div>
              </div>
              <div class="team mod-right"><div><div class="team-name">Team Vitality</div></div><div class="score">10</div></div>
            </div>
          </div>
        </div>
      </div>
    </body></html>
    """
    series = parse_match_html(html, "https://www.vlr.gg/754737/loud-vs-team-vitality-gf")
    assert series.team_a_tag == "LOUD"
    assert series.team_b_tag == "VIT"
    assert len(series.maps) == 2

    m1, m2 = series.maps
    assert m1.map_name == "Summit"
    assert m1.duration_sec == 53 * 60 + 35
    assert m1.suggested_youtube_url == "https://www.youtube.com/watch?v=QnBTE-UVpX4"
    assert m1.suggested_youtube_section == "00:01:55-00:56:40"
    assert all("twitch.tv" not in u for u in m1.youtube_vod_urls)
    assert len(m1.player_stats) == 2
    assert m1.player_stats[0].player_name == "cauanzin"
    assert m1.player_stats[0].agent_name == "Sova"
    assert m1.player_stats[0].rating == 1.35
    assert m1.player_stats[0].acs == 265
    assert m1.player_stats[0].kills == 21
    assert m1.player_stats[0].deaths == 13
    assert m1.player_stats[0].assists == 7
    assert m1.player_stats[0].kd_diff == 8
    assert m1.player_stats[0].kast_pct == 82
    assert m1.player_stats[0].adr == 174
    assert m1.player_stats[0].hs_pct == 29
    assert m1.player_stats[0].first_kills == 4
    assert m1.player_stats[0].first_deaths == 2
    assert m1.player_stats[1].team_side == "B"
    assert m1.player_stats[1].player_name == "Derke"
    assert m1.player_stats[1].agent_name == "Neon"

    assert m2.map_name == "Lotus"
    assert m2.duration_sec == 49 * 60 + 13
    assert m2.suggested_youtube_url == "https://www.youtube.com/watch?v=QnBTE-UVpX4"
    assert m2.suggested_youtube_section == "00:56:40-01:48:53"


async def test_search_vlr_2026_follows_sr_row_team_and_event_pages():
    sr_html = """
    <html><body>
      <a class="sr-row" href="/team/2593/fnatic">FNATIC 255 matches played</a>
    </body></html>
    """
    team_matches_html = """
    <html><body>
      <a href="/803556/sentinels-vs-fnatic-sen-city-classic-2026-sf" class="wf-card fc-flex m-item">
        <div class="m-item-event"><div>SEN City Classic 26</div> SF</div>
        <div class="m-item-team"><span class="m-item-team-name">FNATIC</span></div>
        <div class="m-item-team mod-right"><span class="m-item-team-name">Sentinels</span></div>
        <div class="m-item-date"><div>2026/12/20</div> 11:00 pm</div>
      </a>
    </body></html>
    """

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/search/" and "type=matches" in str(request.url):
            return httpx.Response(200, text="<html><body>empty</body></html>")
        if path == "/search/":
            return httpx.Response(200, text=sr_html)
        if path.startswith("/team/matches/2593/fnatic"):
            return httpx.Response(200, text=team_matches_html)
        if path == "/matches/results":
            return httpx.Response(200, text="<html><body></body></html>")
        return httpx.Response(404, text="not found")

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        results = await search_vlr("Fnatic", client=client)

    assert len(results) == 1
    assert results[0].vlr_match_id == "803556"
    assert results[0].team_a_name == "FNATIC"
    assert results[0].team_b_name == "Sentinels"
    assert results[0].tournament == "SEN City Classic 26"
    assert results[0].match_date == "2026-12-20"

