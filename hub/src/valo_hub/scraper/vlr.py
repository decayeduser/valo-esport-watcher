from __future__ import annotations

from dataclasses import dataclass, field
import re
from typing import Literal
from urllib.parse import urlsplit

import httpx
from selectolax.lexbor import LexborHTMLParser as HTMLParser, LexborNode as Node

from valo_hub.models.urls import is_allowed_youtube_url, validate_vlr_url

VLR_BASE_URL = "https://www.vlr.gg"
_DEFAULT_TIMEOUT_SEC = 15.0
_DEFAULT_HEADERS = {
    "User-Agent": "valo-hub/0.1 (+local-vod-manager)",
}

SeriesFormat = Literal["BO1", "BO3", "BO5"]
TeamSide = Literal["A", "B"]

_MATCH_PATH_RE = re.compile(r"^/([0-9]+)(?:/.*)?$")
_VS_SPLIT_RE = re.compile(r"\s+vs\.?\s+", re.IGNORECASE)
_FORMAT_RE = re.compile(r"\b(?:bo|best\s*of)\s*([135])\b", re.IGNORECASE)
_ISO_DATE_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})")
_DATE_LIKE_RE = re.compile(
    r"\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|20\d{2})\b",
    re.IGNORECASE,
)
_MAP_NUM_RE = re.compile(r"\bmap\s*([1-5])\b", re.IGNORECASE)
_NAV_MAP_NUM_RE = re.compile(r"^([1-5])\b")
_SCORE_PAIR_RE = re.compile(r"(\d+)\s*:\s*(\d+)")
_MISSING_MARKERS = frozenset({"", "-", "\u2013", "\u2014", "n/a", "na"})
_PICK_SUFFIX_RE = re.compile(r"\s+(?:PICK|BAN|DECIDER)$", re.IGNORECASE)

_HEADER_FIELD_MAP: dict[str, str] = {
    "r2.0": "rating",
    "r": "rating",
    "rating": "rating",
    "rating 2.0": "rating",
    "acs": "acs",
    "k": "kills",
    "kills": "kills",
    "d": "deaths",
    "deaths": "deaths",
    "a": "assists",
    "assists": "assists",
    "+/\u2013": "kd_diff",
    "+/-": "kd_diff",
    "k\u2013d": "kd_diff",
    "k-d": "kd_diff",
    "kills - deaths": "kd_diff",
    "kast": "kast_pct",
    "adr": "adr",
    "hs%": "hs_pct",
    "hs": "hs_pct",
    "fk": "first_kills",
    "first kills": "first_kills",
    "fd": "first_deaths",
    "first deaths": "first_deaths",
}

_DEFAULT_STAT_ORDER = (
    "rating",
    "acs",
    "kills",
    "deaths",
    "assists",
    "kd_diff",
    "kast_pct",
    "adr",
    "hs_pct",
    "first_kills",
    "first_deaths",
)

_CLASS_FIELD_MAP: tuple[tuple[str, str], ...] = (
    ("mod-vlr-kills", "kills"),
    ("mod-vlr-deaths", "deaths"),
    ("mod-vlr-assists", "assists"),
    ("mod-kd-diff", "kd_diff"),
    ("mod-fb", "first_kills"),
    ("mod-fd", "first_deaths"),
)


@dataclass(slots=True)
class VlrSearchCandidate:
    vlr_match_id: str
    vlr_url: str
    title: str
    team_a_name: str
    team_b_name: str
    tournament: str | None = None
    stage: str | None = None
    match_date: str | None = None


@dataclass(slots=True)
class ScrapedPlayerStat:
    team_side: TeamSide
    slot_order: int
    player_name: str
    agent_name: str
    rating: float | None = None
    acs: int | None = None
    kills: int = 0
    deaths: int = 0
    assists: int = 0
    kd_diff: int = 0
    kast_pct: int | None = None
    adr: int | None = None
    hs_pct: int | None = None
    first_kills: int | None = None
    first_deaths: int | None = None


@dataclass(slots=True)
class ScrapedMap:
    map_number: int
    map_name: str
    team_a_score: int
    team_b_score: int
    team_a_atk_score: int | None = None
    team_a_def_score: int | None = None
    team_b_atk_score: int | None = None
    team_b_def_score: int | None = None
    youtube_vod_urls: list[str] = field(default_factory=list)
    player_stats: list[ScrapedPlayerStat] = field(default_factory=list)


@dataclass(slots=True)
class ScrapedSeries:
    vlr_match_id: str
    vlr_url: str
    title: str
    tournament: str
    stage: str | None
    match_date: str
    format: SeriesFormat
    team_a_name: str
    team_a_tag: str
    team_b_name: str
    team_b_tag: str
    team_a_series_score: int
    team_b_series_score: int
    veto_text: str | None
    maps: list[ScrapedMap] = field(default_factory=list)


def _clean_text(value: str | None) -> str:
    if not value:
        return ""
    return " ".join(value.replace("\xa0", " ").split())


def _node_text(node: Node | None) -> str:
    return _clean_text(node.text()) if node is not None else ""


def _extract_vlr_match_id(vlr_url: str) -> tuple[str, str]:
    cleaned = validate_vlr_url(vlr_url)
    path = urlsplit(cleaned).path
    match = _MATCH_PATH_RE.fullmatch(path)
    if match is None:
        raise ValueError(f"VLR.gg URL does not contain a numeric match ID: {vlr_url!r}")
    return cleaned, match.group(1)


def _derive_team_tag(name: str) -> str:
    alnum = re.sub(r"[^A-Za-z0-9]", "", name).upper()
    return alnum[:4] or "TEAM"


def _normalize_stat_token(raw: str) -> str:
    cleaned = _clean_text(raw).replace("/", "").replace("\u2212", "-").strip()
    if cleaned.endswith("%"):
        cleaned = cleaned[:-1].strip()
    return cleaned


def _parse_int(raw: str | None) -> int | None:
    if raw is None:
        return None
    token = _normalize_stat_token(raw)
    if token.lower() in _MISSING_MARKERS:
        return None
    if token.startswith("+"):
        token = token[1:]
    try:
        return int(token)
    except ValueError:
        return None


def _parse_float(raw: str | None) -> float | None:
    if raw is None:
        return None
    token = _normalize_stat_token(raw)
    if token.lower() in _MISSING_MARKERS:
        return None
    if token.startswith("+"):
        token = token[1:]
    try:
        return float(token)
    except ValueError:
        return None


def _stat_cell_text(td: Node) -> str:
    both = td.css_first("span.side.mod-both")
    if both is not None:
        return _clean_text(both.text())
    return _clean_text(td.text())


def _parse_search_desc(item: Node) -> tuple[str | None, str | None, str | None]:
    desc_items = [
        text
        for node in item.css(".search-item-desc-item")
        if (text := _node_text(node))
    ]
    if len(desc_items) >= 3:
        return desc_items[0], desc_items[1], desc_items[2]
    if len(desc_items) == 2:
        if _DATE_LIKE_RE.search(desc_items[1]):
            return desc_items[0], None, desc_items[1]
        return desc_items[0], desc_items[1], None
    if len(desc_items) == 1:
        return desc_items[0], None, None

    raw_desc = _node_text(item.css_first(".search-item-desc"))
    if not raw_desc:
        return None, None, None
    if " - " in raw_desc:
        tournament, match_date = raw_desc.split(" - ", maxsplit=1)
        return tournament.strip() or None, None, match_date.strip() or None
    return raw_desc, None, None


def _normalize_search_match_url(href: str) -> tuple[str, str] | None:
    trimmed = href.strip()
    if not trimmed:
        return None
    if trimmed.startswith("/") and not trimmed.startswith("//"):
        path = urlsplit(trimmed).path
        match = _MATCH_PATH_RE.fullmatch(path)
        if match is None:
            return None
        candidate_url = f"{VLR_BASE_URL}{path}"
        try:
            validated = validate_vlr_url(candidate_url)
        except ValueError:
            return None
        return validated, match.group(1)
    try:
        return _extract_vlr_match_id(trimmed)
    except ValueError:
        return None


def parse_search_html(html: str) -> list[VlrSearchCandidate]:
    tree = HTMLParser(html)
    candidates: list[VlrSearchCandidate] = []
    seen_ids: set[str] = set()

    for anchor in tree.css("a.search-item"):
        href = anchor.attributes.get("href") or ""
        parsed_link = _normalize_search_match_url(href)
        if parsed_link is None:
            continue
        vlr_url, match_id = parsed_link
        if match_id in seen_ids:
            continue

        title = _node_text(anchor.css_first(".search-item-title"))
        parts = _VS_SPLIT_RE.split(title, maxsplit=1)
        if len(parts) != 2:
            continue
        team_a_name = parts[0].strip()
        team_b_name = parts[1].strip()
        if not team_a_name or not team_b_name:
            continue

        tournament, stage, match_date = _parse_search_desc(anchor)
        seen_ids.add(match_id)
        candidates.append(
            VlrSearchCandidate(
                vlr_match_id=match_id,
                vlr_url=vlr_url,
                title=title,
                team_a_name=team_a_name,
                team_b_name=team_b_name,
                tournament=tournament,
                stage=stage,
                match_date=match_date,
            )
        )

    return candidates


def _parse_series_header(tree: HTMLParser) -> tuple[str, str | None, str, str, str, int, int, str | None, SeriesFormat | None]:
    event_link = tree.css_first(".match-header-event")
    tournament = ""
    stage: str | None = None
    if event_link is not None:
        stage = _node_text(event_link.css_first(".match-header-event-series")) or None
        bold_div = event_link.css_first('div[style*="font-weight"]')
        tournament = _node_text(bold_div)
        if not tournament:
            for div in event_link.css("div"):
                cls = div.attributes.get("class") or ""
                if "match-header-event-series" in cls:
                    continue
                direct = _clean_text(div.text(deep=False))
                if direct:
                    tournament = direct
                    break

    match_date = ""
    ts_node = tree.css_first(".match-header-date .moment-tz-convert[data-utc-ts]")
    if ts_node is not None:
        utc_ts = (ts_node.attributes.get("data-utc-ts") or "").strip()
        date_match = _ISO_DATE_RE.match(utc_ts)
        if date_match is not None:
            match_date = date_match.group(1)
    if not match_date:
        date_node = tree.css_first(".match-header-date .moment-tz-convert") or tree.css_first(".match-header-date")
        match_date = _node_text(date_node)

    team_a_name = _node_text(tree.css_first(".match-header-link.mod-1 .wf-title-med"))
    team_b_name = _node_text(tree.css_first(".match-header-link.mod-2 .wf-title-med"))
    if not team_a_name or not team_b_name:
        raise ValueError("Could not parse team names from VLR.gg match header")

    team_a_series_score = 0
    team_b_series_score = 0
    spoiler = tree.css_first(".match-header-vs-score .js-spoiler") or tree.css_first(".match-header-vs-score")
    if spoiler is not None:
        score_spans = [
            _parse_int(_node_text(span))
            for span in spoiler.css("span")
            if "match-header-vs-score-winner" in (span.attributes.get("class") or "")
            or "match-header-vs-score-loser" in (span.attributes.get("class") or "")
        ]
        if len(score_spans) >= 2 and score_spans[0] is not None and score_spans[1] is not None:
            team_a_series_score, team_b_series_score = score_spans[0], score_spans[1]
        else:
            pair = _SCORE_PAIR_RE.search(_node_text(spoiler))
            if pair is not None:
                team_a_series_score, team_b_series_score = int(pair.group(1)), int(pair.group(2))

    series_format: SeriesFormat | None = None
    note_texts = [_node_text(node) for node in tree.css(".match-header-vs-note")]
    note_texts.append(_node_text(tree.css_first(".match-header-vs-score")))
    for text in note_texts:
        fmt_match = _FORMAT_RE.search(text)
        if fmt_match is not None:
            digit = fmt_match.group(1)
            series_format = f"BO{digit}"  # type: ignore[assignment]
            break

    veto_text = _node_text(tree.css_first(".match-header-note")) or None
    return (
        tournament,
        stage,
        match_date,
        team_a_name,
        team_b_name,
        team_a_series_score,
        team_b_series_score,
        veto_text,
        series_format,
    )


def _extract_nav_map_numbers(tree: HTMLParser) -> dict[str, int]:
    mapping: dict[str, int] = {}
    for item in tree.css(".vm-stats-gamesnav-item[data-game-id]"):
        game_id = (item.attributes.get("data-game-id") or "").strip()
        if not game_id or game_id == "all":
            continue
        match = _NAV_MAP_NUM_RE.match(_node_text(item))
        if match is not None:
            mapping[game_id] = int(match.group(1))
    return mapping


def _extract_map_name(header: Node) -> str:
    map_span = header.css_first(".map div span")
    if map_span is not None:
        direct = _clean_text(map_span.text(deep=False))
        if direct:
            return _PICK_SUFFIX_RE.sub("", direct).strip()
        full = _node_text(map_span)
        if full:
            return _PICK_SUFFIX_RE.sub("", full).strip()
    return _PICK_SUFFIX_RE.sub("", _node_text(header.css_first(".map"))).strip()


def _parse_overview_columns(table: Node) -> dict[int, str]:
    col_map: dict[int, str] = {}
    header_cells = table.css("thead th")
    if not header_cells:
        return col_map
    for idx, th in enumerate(header_cells):
        label = _node_text(th).lower()
        title = _clean_text(th.attributes.get("title")).lower()
        field_name = _HEADER_FIELD_MAP.get(label) or _HEADER_FIELD_MAP.get(title)
        if field_name is not None:
            col_map[idx] = field_name
    return col_map


def _parse_table_players(table: Node, team_side: TeamSide) -> tuple[list[ScrapedPlayerStat], str | None]:
    col_map = _parse_overview_columns(table)
    players: list[ScrapedPlayerStat] = []
    team_tag: str | None = None

    for row in table.css("tbody tr"):
        if len(players) >= 5:
            break
        player_cell = row.css_first("td.mod-player")
        if player_cell is None:
            continue
        player_name = _node_text(player_cell.css_first("div.text-of")) or _clean_text(
            player_cell.text(deep=False)
        )
        if not player_name:
            continue

        if team_tag is None:
            tag_candidate = _node_text(player_cell.css_first("div.ge-text-light"))
            if tag_candidate:
                team_tag = tag_candidate

        agent_img = row.css_first("td.mod-agents img")
        agent_name = ""
        if agent_img is not None:
            agent_name = _clean_text(agent_img.attributes.get("title")) or _clean_text(
                agent_img.attributes.get("alt")
            )

        raw_values: dict[str, str] = {}
        all_cells = row.css("td")
        if col_map:
            for idx, td in enumerate(all_cells):
                field_name = col_map.get(idx)
                if field_name is not None:
                    raw_values[field_name] = _stat_cell_text(td)
        else:
            stat_cells = row.css("td.mod-stat")
            if len(stat_cells) == len(_DEFAULT_STAT_ORDER):
                for field_name, td in zip(_DEFAULT_STAT_ORDER, stat_cells, strict=True):
                    raw_values[field_name] = _stat_cell_text(td)

        # Apply CSS-class fallback for any key columns not resolved from thead.
        for td in all_cells:
            cls = td.attributes.get("class") or ""
            for css_cls, field_name in _CLASS_FIELD_MAP:
                if css_cls in cls and field_name not in raw_values:
                    raw_values[field_name] = _stat_cell_text(td)

        kills = _parse_int(raw_values.get("kills"))
        deaths = _parse_int(raw_values.get("deaths"))
        assists = _parse_int(raw_values.get("assists"))
        kd_diff = _parse_int(raw_values.get("kd_diff"))
        kills_val = kills if kills is not None else 0
        deaths_val = deaths if deaths is not None else 0
        assists_val = assists if assists is not None else 0
        kd_diff_val = kd_diff if kd_diff is not None else (kills_val - deaths_val)

        players.append(
            ScrapedPlayerStat(
                team_side=team_side,
                slot_order=len(players) + 1,
                player_name=player_name,
                agent_name=agent_name,
                rating=_parse_float(raw_values.get("rating")),
                acs=_parse_int(raw_values.get("acs")),
                kills=kills_val,
                deaths=deaths_val,
                assists=assists_val,
                kd_diff=kd_diff_val,
                kast_pct=_parse_int(raw_values.get("kast_pct")),
                adr=_parse_int(raw_values.get("adr")),
                hs_pct=_parse_int(raw_values.get("hs_pct")),
                first_kills=_parse_int(raw_values.get("first_kills")),
                first_deaths=_parse_int(raw_values.get("first_deaths")),
            )
        )

    return players, team_tag


def _dedupe_preserve_order(urls: list[str]) -> list[str]:
    seen: set[str] = set()
    ordered: list[str] = []
    for url in urls:
        if url not in seen:
            seen.add(url)
            ordered.append(url)
    return ordered


def _attach_youtube_vods(tree: HTMLParser, maps: list[ScrapedMap]) -> None:
    if not maps:
        return

    map_name_lookup: list[tuple[re.Pattern[str], int]] = [
        (re.compile(rf"\b{re.escape(m.map_name)}\b", re.IGNORECASE), m.map_number)
        for m in maps
        if m.map_name
    ]
    by_map_number: dict[int, list[str]] = {m.map_number: [] for m in maps}
    series_wide: list[str] = []

    for anchor in tree.css(".match-vods a[href]"):
        href = (anchor.attributes.get("href") or "").strip()
        if not is_allowed_youtube_url(href):
            continue

        label_parts = [
            _node_text(anchor),
            _clean_text(anchor.attributes.get("title")),
            _clean_text(anchor.attributes.get("aria-label")),
        ]
        label = " ".join(part for part in label_parts if part)

        matched_targets: set[int] = set()
        explicit_map_numbers = [
            int(match.group(1)) for match in _MAP_NUM_RE.finditer(label)
        ]
        for candidate_num in explicit_map_numbers:
            if candidate_num in by_map_number:
                matched_targets.add(candidate_num)
        for pattern, target_num in map_name_lookup:
            if pattern.search(label):
                matched_targets.add(target_num)

        if matched_targets:
            for target_num in sorted(matched_targets):
                by_map_number[target_num].append(href)
        elif not explicit_map_numbers:
            series_wide.append(href)

    for scraped_map in maps:
        combined = by_map_number[scraped_map.map_number] + series_wide
        scraped_map.youtube_vod_urls = _dedupe_preserve_order(combined)


def _infer_series_format(
    header_format: SeriesFormat | None,
    score_a: int,
    score_b: int,
    map_count: int,
) -> SeriesFormat:
    if header_format is not None:
        return header_format
    max_score = max(score_a, score_b)
    if max_score >= 3 or map_count >= 4:
        return "BO5"
    if max_score == 2 or map_count >= 2:
        return "BO3"
    return "BO1"


def parse_match_html(html: str, vlr_url: str) -> ScrapedSeries:
    cleaned_url, match_id = _extract_vlr_match_id(vlr_url)
    tree = HTMLParser(html)

    (
        tournament,
        stage,
        match_date,
        team_a_name,
        team_b_name,
        team_a_series_score,
        team_b_series_score,
        veto_text,
        header_format,
    ) = _parse_series_header(tree)

    nav_map_numbers = _extract_nav_map_numbers(tree)
    maps: list[ScrapedMap] = []
    used_map_numbers: set[int] = set()
    team_a_tag: str | None = None
    team_b_tag: str | None = None

    for game in tree.css(".vm-stats-game"):
        game_id = (game.attributes.get("data-game-id") or "").strip()
        if game_id == "all":
            continue
        header = game.css_first(".vm-stats-game-header")
        if header is None:
            continue
        teams = header.css(".team")
        if len(teams) < 2:
            continue

        team_a_div = teams[0]
        team_b_div = teams[1]
        team_a_score = _parse_int(_node_text(team_a_div.css_first(".score")))
        team_b_score = _parse_int(_node_text(team_b_div.css_first(".score")))
        if team_a_score is None or team_b_score is None:
            continue

        map_name = _extract_map_name(header)
        nav_num = nav_map_numbers.get(game_id)
        if nav_num is not None and nav_num not in used_map_numbers:
            map_number = nav_num
        else:
            map_number = len(maps) + 1
            while map_number in used_map_numbers:
                map_number += 1
        used_map_numbers.add(map_number)

        player_stats: list[ScrapedPlayerStat] = []
        tables = game.css("table.wf-table-inset.mod-overview")
        if len(tables) >= 1:
            side_a_stats, tag_a = _parse_table_players(tables[0], "A")
            player_stats.extend(side_a_stats)
            if team_a_tag is None and tag_a:
                team_a_tag = tag_a
        if len(tables) >= 2:
            side_b_stats, tag_b = _parse_table_players(tables[1], "B")
            player_stats.extend(side_b_stats)
            if team_b_tag is None and tag_b:
                team_b_tag = tag_b

        maps.append(
            ScrapedMap(
                map_number=map_number,
                map_name=map_name or f"Map {map_number}",
                team_a_score=team_a_score,
                team_b_score=team_b_score,
                team_a_atk_score=_parse_int(_node_text(team_a_div.css_first("span.mod-t"))),
                team_a_def_score=_parse_int(_node_text(team_a_div.css_first("span.mod-ct"))),
                team_b_atk_score=_parse_int(_node_text(team_b_div.css_first("span.mod-t"))),
                team_b_def_score=_parse_int(_node_text(team_b_div.css_first("span.mod-ct"))),
                player_stats=player_stats,
            )
        )

    _attach_youtube_vods(tree, maps)
    series_format = _infer_series_format(
        header_format,
        team_a_series_score,
        team_b_series_score,
        len(maps),
    )

    return ScrapedSeries(
        vlr_match_id=match_id,
        vlr_url=cleaned_url,
        title=f"{team_a_name} vs. {team_b_name}",
        tournament=tournament,
        stage=stage,
        match_date=match_date,
        format=series_format,
        team_a_name=team_a_name,
        team_a_tag=team_a_tag or _derive_team_tag(team_a_name),
        team_b_name=team_b_name,
        team_b_tag=team_b_tag or _derive_team_tag(team_b_name),
        team_a_series_score=team_a_series_score,
        team_b_series_score=team_b_series_score,
        veto_text=veto_text,
        maps=maps,
    )


async def search_vlr(
    query: str,
    client: httpx.AsyncClient | None = None,
) -> list[VlrSearchCandidate]:
    cleaned_query = query.strip()
    if not cleaned_query:
        return []

    async def _do_search(http_client: httpx.AsyncClient) -> list[VlrSearchCandidate]:
        response = await http_client.get(
            f"{VLR_BASE_URL}/search/",
            params={"q": cleaned_query, "type": "matches"},
            headers=_DEFAULT_HEADERS,
        )
        response.raise_for_status()
        return parse_search_html(response.text)

    if client is not None:
        return await _do_search(client)

    async with httpx.AsyncClient(
        timeout=_DEFAULT_TIMEOUT_SEC,
        follow_redirects=True,
        headers=_DEFAULT_HEADERS,
    ) as owned_client:
        return await _do_search(owned_client)


async def fetch_vlr_match(
    vlr_url: str,
    client: httpx.AsyncClient | None = None,
) -> ScrapedSeries:
    cleaned_url, _ = _extract_vlr_match_id(vlr_url)

    async def _do_fetch(http_client: httpx.AsyncClient) -> ScrapedSeries:
        response = await http_client.get(cleaned_url, headers=_DEFAULT_HEADERS)
        response.raise_for_status()
        final_url, _ = _extract_vlr_match_id(str(response.url))
        return parse_match_html(response.text, final_url)

    if client is not None:
        return await _do_fetch(client)

    async with httpx.AsyncClient(
        timeout=_DEFAULT_TIMEOUT_SEC,
        follow_redirects=True,
        headers=_DEFAULT_HEADERS,
    ) as owned_client:
        return await _do_fetch(owned_client)
