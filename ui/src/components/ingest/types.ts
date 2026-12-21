import { formatDuration } from "@/lib/catalog";
import type {
  IngestJob,
  MapStatus,
  PlayerStatItem,
  SeriesFormat,
  VlrManualPreviewResponse,
  YouTubeCandidate,
} from "@/types/models";

export type IngestTab = "search" | "local";

export interface EditableMapState {
  map_number: number;
  map_name: string;
  team_a_score: number;
  team_b_score: number;
  team_a_atk_score: string;
  team_a_def_score: string;
  team_b_atk_score: string;
  team_b_def_score: string;
  youtube_url: string;
  youtube_section: string;
  skip: boolean;
  youtube_candidates: YouTubeCandidate[];
  player_stats: PlayerStatItem[];
}

export interface EditableSeriesState {
  vlr_match_id: string | null;
  vlr_url: string | null;
  title: string;
  tournament: string;
  stage: string;
  match_date: string;
  format: SeriesFormat;
  team_a_name: string;
  team_a_tag: string;
  team_b_name: string;
  team_b_tag: string;
  team_a_series_score: number;
  team_b_series_score: number;
  veto_text: string;
  maps: EditableMapState[];
}

export interface LocalImportFormState {
  source_path: string;
  title: string;
  tournament: string;
  stage: string;
  match_date: string;
  format: SeriesFormat;
  team_a_name: string;
  team_a_tag: string;
  team_a_series_score: string;
  team_b_name: string;
  team_b_tag: string;
  team_b_series_score: string;
  map_number: string;
  map_name: string;
  team_a_score: string;
  team_b_score: string;
  team_a_agents: string[];
  team_b_agents: string[];
}

export interface BlindFeedback {
  vlrUrl: string;
  seriesId: string;
  status: "queued" | "needs_review";
}

export interface JobsState {
  spoilerShield: boolean;
  jobs: IngestJob[];
}

export const SELECT_CLASS =
  "flex h-10 w-full rounded-none border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

export const COMPACT_INPUT_CLASS =
  "h-8 w-full rounded-none border border-border bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function isFullBroadcastCandidate(candidate: YouTubeCandidate): boolean {
  return (
    candidate.is_full_broadcast_warning ||
    (candidate.duration_sec !== null && candidate.duration_sec > 7200)
  );
}

export function parseOptionalInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseRequiredInt(raw: string, fallback = 0): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function formatStatusLabel(status: MapStatus): string {
  switch (status) {
    case "needs_review":
      return "Needs Review";
    case "downloading":
      return "Downloading";
    case "processing":
      return "Processing";
    case "queued":
      return "Queued";
    case "ready":
      return "Ready";
    case "failed":
      return "Failed";
  }
}

export function statusBadgeVariant(
  status: MapStatus,
): "default" | "outline" | "destructive" | "muted" {
  if (status === "needs_review" || status === "failed") {
    return "destructive";
  }
  if (status === "ready" || status === "downloading" || status === "processing") {
    return "default";
  }
  return "outline";
}

export function buildEditableSeries(
  preview: VlrManualPreviewResponse,
): EditableSeriesState {
  return {
    vlr_match_id: preview.vlr_match_id,
    vlr_url: preview.vlr_url,
    title: preview.title,
    tournament: preview.tournament,
    stage: preview.stage ?? "",
    match_date: preview.match_date,
    format: preview.format,
    team_a_name: preview.team_a_name,
    team_a_tag: preview.team_a_tag,
    team_b_name: preview.team_b_name,
    team_b_tag: preview.team_b_tag,
    team_a_series_score: preview.team_a_series_score,
    team_b_series_score: preview.team_b_series_score,
    veto_text: preview.veto_text ?? "",
    maps: preview.maps.map((mapItem) => {
      const initialUrl =
        mapItem.suggested_youtube_url ??
        mapItem.youtube_candidates[0]?.url ??
        mapItem.youtube_vod_urls[0] ??
        "";
      return {
        map_number: mapItem.map_number,
        map_name: mapItem.map_name,
        team_a_score: mapItem.team_a_score,
        team_b_score: mapItem.team_b_score,
        team_a_atk_score:
          mapItem.team_a_atk_score !== null
            ? String(mapItem.team_a_atk_score)
            : "",
        team_a_def_score:
          mapItem.team_a_def_score !== null
            ? String(mapItem.team_a_def_score)
            : "",
        team_b_atk_score:
          mapItem.team_b_atk_score !== null
            ? String(mapItem.team_b_atk_score)
            : "",
        team_b_def_score:
          mapItem.team_b_def_score !== null
            ? String(mapItem.team_b_def_score)
            : "",
        youtube_url: initialUrl,
        youtube_section: mapItem.suggested_youtube_section ?? "",
        skip: false,
        youtube_candidates: mapItem.youtube_candidates,
        player_stats: mapItem.player_stats.map((ps) => ({ ...ps })),
      };
    }),
  };
}

export function createInitialLocalForm(
  defaultMapName: string,
): LocalImportFormState {
  return {
    source_path: "",
    title: "",
    tournament: "",
    stage: "",
    match_date: todayIsoDate(),
    format: "BO1",
    team_a_name: "",
    team_a_tag: "",
    team_a_series_score: "0",
    team_b_name: "",
    team_b_tag: "",
    team_b_series_score: "0",
    map_number: "1",
    map_name: defaultMapName,
    team_a_score: "0",
    team_b_score: "0",
    team_a_agents: ["", "", "", "", ""],
    team_b_agents: ["", "", "", "", ""],
  };
}

export function buildOptionalPlayerStats(
  teamAAgents: string[],
  teamBAgents: string[],
): PlayerStatItem[] {
  const stats: PlayerStatItem[] = [];
  const pushTeam = (agents: string[], side: "A" | "B") => {
    agents.forEach((agent, idx) => {
      if (agent.trim()) {
        stats.push({
          team_side: side,
          slot_order: idx + 1,
          player_name: `Team ${side} Player ${idx + 1}`,
          agent_name: agent.trim(),
          rating: null,
          acs: null,
          kills: 0,
          deaths: 0,
          assists: 0,
          kd_diff: 0,
          kast_pct: null,
          adr: null,
          hs_pct: null,
          first_kills: null,
          first_deaths: null,
        });
      }
    });
  };
  pushTeam(teamAAgents, "A");
  pushTeam(teamBAgents, "B");
  return stats;
}

export function formatCandidateOptionLabel(candidate: YouTubeCandidate): string {
  const duration = formatDuration(candidate.duration_sec) ?? "unknown length";
  const pct = Math.round(candidate.score * 100);
  const warningPrefix = isFullBroadcastCandidate(candidate)
    ? "[>120 MIN FULL BROADCAST] "
    : "";
  return `${warningPrefix}${candidate.title} — ${candidate.channel} (${duration}, ${pct}%)`;
}
