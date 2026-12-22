export type AppRuntime = "pc" | "android";
export type SeriesFormat = "BO1" | "BO3" | "BO5";
export type MapStatus =
  | "queued"
  | "downloading"
  | "processing"
  | "ready"
  | "failed"
  | "needs_review";
export type TeamSide = "A" | "B";
export type MobileQuality = "720p_mobile" | "original";
export type VideoVariant = "mobile" | "original";

export interface ValoDesktopBridge {
  getHubBaseUrl(): Promise<string>;
  getRemoteServerUrl?(): Promise<string | null>;
  setRemoteServerUrl?(url: string | null): Promise<string | null>;
  pickLocalVideoFile(): Promise<string | null>;
  openDataFolder(): Promise<void>;
}

declare global {
  interface Window {
    valoDesktop?: ValoDesktopBridge;
  }
}

export interface PlayerStatItem {
  team_side: TeamSide;
  slot_order: number;
  player_name: string;
  agent_name: string;
  rating: number | null;
  acs: number | null;
  kills: number;
  deaths: number;
  assists: number;
  kd_diff: number;
  kast_pct: number | null;
  adr: number | null;
  hs_pct: number | null;
  first_kills: number | null;
  first_deaths: number | null;
}

export interface TeamComps {
  team_a: string[];
  team_b: string[];
}

export interface WatchProgressRecord {
  map_video_id: string;
  position_sec: number;
  completed: boolean;
  updated_at: string;
}

export interface SeriesSlot {
  map_number: number;
  map_id: string | null;
  map_video_id: string | null;
  map_name: string | null;
  status: MapStatus | null;
  available: boolean | null;
  spoiler_protected: boolean;
  series_concluded?: boolean;
  team_comps: TeamComps | null;
}

export interface SeriesSummary {
  id: string;
  vlr_match_id: string | null;
  vlr_url: string | null;
  title: string;
  tournament: string;
  stage: string | null;
  match_date: string;
  format: SeriesFormat;
  team_a_name: string;
  team_a_tag: string;
  team_b_name: string;
  team_b_tag: string;
  team_a_series_score?: number | null;
  team_b_series_score?: number | null;
  veto_text?: string | null;
  score_hidden?: boolean;
  map_count?: number | null;
  ready_map_count?: number | null;
  created_at: string;
  updated_at: string;
}

export interface MapVideoSummary {
  id: string;
  series_id: string;
  map_number: number;
  map_name: string;
  title: string;
  team_a_score: number | null;
  team_b_score: number | null;
  team_a_atk_score: number | null;
  team_a_def_score: number | null;
  team_b_atk_score: number | null;
  team_b_def_score: number | null;
  youtube_url?: string | null;
  youtube_video_id?: string | null;
  youtube_section?: string | null;
  duration_sec: number | null;
  pc_file_name: string | null;
  pc_file_size: number | null;
  pc_sha256: string | null;
  mobile_file_name: string | null;
  mobile_file_size: number | null;
  mobile_sha256: string | null;
  thumbnail_file_name: string | null;
  status: MapStatus;
  error_message?: string | null;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
  team_comps: TeamComps;
  watch_progress: WatchProgressRecord | null;
}

export interface SeriesCardItem extends SeriesSummary {
  series_id: string;
  thumbnail_map_id: string | null;
  thumbnail_file_name: string | null;
  resume_map_id: string | null;
  progress_pct: number;
  score_hidden: boolean;
  duration_sec?: number | null;
}

export interface SeriesArchiveItem extends SeriesCardItem {
  maps?: MapVideoSummary[];
}

export interface SeriesArchiveGroup {
  tournament: string;
  match_date: string;
  series: SeriesArchiveItem[];
}

export interface FeedMapItem extends MapVideoSummary {
  tournament?: string;
  stage?: string | null;
  match_date?: string;
  format?: SeriesFormat;
  team_a_name?: string;
  team_a_tag?: string;
  team_b_name?: string;
  team_b_tag?: string;
  team_a_series_score?: number | null;
  team_b_series_score?: number | null;
}

export interface SeriesFeedResponse {
  mode: "series";
  spoiler_shield: true;
  items: SeriesCardItem[];
}

export interface MapFeedResponse {
  mode: "maps";
  spoiler_shield: false;
  items: FeedMapItem[];
}

export type FeedResponse = SeriesFeedResponse | MapFeedResponse;

export interface SeriesArchiveResponse {
  spoiler_shield: boolean;
  items: SeriesArchiveItem[];
  groups: SeriesArchiveGroup[];
}

export interface SeriesDetailResponse {
  spoiler_shield: boolean;
  stats_masked: boolean;
  series: SeriesSummary;
  maps: MapVideoSummary[];
  slots: SeriesSlot[];
}

export interface MapDetailResponse {
  spoiler_shield: boolean;
  stats_masked: boolean;
  map_video: MapVideoSummary;
  series: SeriesSummary;
  team_comps: TeamComps;
  player_stats: PlayerStatItem[] | null;
  slots: SeriesSlot[];
  watch_progress: WatchProgressRecord | null;
}

export interface DeleteMapResponse {
  deleted: boolean;
  map_id: string;
  files_removed: boolean;
}

export interface CatalogFilters {
  q: string;
  mapName: string;
  agents: string[];
  team: string;
  tournament: string;
  format: "" | SeriesFormat;
  downloadedOnly: boolean;
}

export interface CatalogQueryParams {
  spoilerShield?: boolean;
  search?: string;
  mapName?: string;
  agentName?: string;
  team?: string;
  tournament?: string;
  format?: SeriesFormat | "";
  downloadedOnly?: boolean;
}

export interface VlrSearchItem {
  vlr_match_id: string;
  vlr_url: string;
  title: string;
  team_a_name: string;
  team_b_name: string;
  tournament: string | null;
  stage: string | null;
  match_date: string | null;
  format?: SeriesFormat;
  team_a_series_score?: number;
  team_b_series_score?: number;
}

export interface VlrSearchResponse {
  spoiler_shield: boolean;
  items: VlrSearchItem[];
}

export interface YouTubeCandidate {
  video_id: string;
  url: string;
  title: string;
  channel: string;
  duration_sec: number | null;
  score: number;
  is_full_broadcast_warning: boolean;
  thumbnail_url: string | null;
}

export interface VlrPreviewMap {
  map_number: number;
  map_name: string;
  team_a_score: number;
  team_b_score: number;
  team_a_atk_score: number | null;
  team_a_def_score: number | null;
  team_b_atk_score: number | null;
  team_b_def_score: number | null;
  youtube_vod_urls: string[];
  suggested_youtube_url?: string | null;
  suggested_youtube_section?: string | null;
  youtube_candidates: YouTubeCandidate[];
  player_stats: PlayerStatItem[];
}

export interface VlrBlindPreviewResponse {
  blind: true;
  vlr_match_id: string;
  vlr_url: string;
  title: string;
  tournament: string;
  stage: string | null;
  match_date: string;
  format: SeriesFormat;
  team_a_name: string;
  team_b_name: string;
}

export interface VlrManualPreviewResponse {
  blind: false;
  vlr_match_id: string;
  vlr_url: string;
  title: string;
  tournament: string;
  stage: string | null;
  match_date: string;
  format: SeriesFormat;
  team_a_name: string;
  team_a_tag: string;
  team_b_name: string;
  team_b_tag: string;
  team_a_series_score: number;
  team_b_series_score: number;
  veto_text: string | null;
  maps: VlrPreviewMap[];
}

export type VlrPreviewResponse =
  | VlrBlindPreviewResponse
  | VlrManualPreviewResponse;

export interface BlindIngestResponse {
  series_id: string;
  status: "queued" | "needs_review";
  job_id: string;
}

export interface CommitMapPayload {
  map_number: number;
  map_name: string;
  team_a_score: number;
  team_b_score: number;
  team_a_atk_score?: number | null;
  team_a_def_score?: number | null;
  team_b_atk_score?: number | null;
  team_b_def_score?: number | null;
  youtube_url: string;
  youtube_section?: string | null;
  player_stats: PlayerStatItem[];
}

export interface CommitSeriesPayload {
  vlr_match_id?: string | null;
  vlr_url?: string | null;
  title: string;
  tournament: string;
  stage?: string | null;
  match_date: string;
  format: SeriesFormat;
  team_a_name: string;
  team_a_tag: string;
  team_b_name: string;
  team_b_tag: string;
  team_a_series_score: number;
  team_b_series_score: number;
  veto_text?: string | null;
  maps: CommitMapPayload[];
}

export interface CommitSeriesResponse {
  series_id: string;
  status: "queued";
  maps: Array<{
    map_video_id: string;
    map_number: number;
    status: "queued";
  }>;
}

export interface LocalImportPayload {
  source_path: string;
  series_id?: string | null;
  vlr_match_id?: string | null;
  vlr_url?: string | null;
  title: string;
  tournament: string;
  stage?: string | null;
  match_date: string;
  format?: SeriesFormat;
  team_a_name: string;
  team_a_tag: string;
  team_b_name: string;
  team_b_tag: string;
  team_a_series_score?: number;
  team_b_series_score?: number;
  veto_text?: string | null;
  map_number?: number;
  map_name: string;
  map_title?: string | null;
  team_a_score?: number;
  team_b_score?: number;
  team_a_atk_score?: number | null;
  team_a_def_score?: number | null;
  team_b_atk_score?: number | null;
  team_b_def_score?: number | null;
  player_stats?: PlayerStatItem[];
}

export interface LocalImportResponse {
  series_id: string;
  map_video_id: string;
  status: MapStatus;
}

export interface IngestJobMap {
  map_video_id: string;
  map_number: number;
  map_name: string;
  status: MapStatus;
  stage: string;
  percent: number;
  speed: string | null;
  eta: string | null;
  error_message: string | null;
}

export interface IngestJob {
  series_id: string;
  title: string;
  status: MapStatus;
  progress_pct: number;
  needs_review: boolean;
  maps?: IngestJobMap[];
}

export interface IngestJobsResponse {
  spoiler_shield: boolean;
  jobs: IngestJob[];
}

export interface PublicSettings {
  mobile_quality: MobileQuality;
  pc_max_height: string;
  spoiler_shield_default: boolean;
  hide_duration_in_spoiler: boolean;
  hub_port: number;
}

export interface SettingsPatchPayload {
  mobile_quality?: MobileQuality;
  pc_max_height?: string;
  spoiler_shield_default?: boolean;
  hide_duration_in_spoiler?: boolean;
  hub_port?: number;
}

export interface PairInfoResponse {
  host: string;
  port: number;
  base_url?: string;
  token: string;
  pin: string;
  hub_name: string;
  qr_payload: string;
  firewall_active?: boolean | null;
  firewall_command?: string | null;
}

export interface PairStatusResponse {
  auth_required: boolean;
  authenticated: boolean;
  hub_name: string;
  server_mode: boolean;
  version: string;
}

export interface PairPinResponse {
  token: string;
  hub_name: string;
}

export interface HealthResponse {
  status: string;
  version: string;
  hub_name: string;
  yt_dlp_version: string | null;
  ffmpeg_version: string | null;
}
