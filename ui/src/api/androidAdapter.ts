import type { PlatformAdapter } from "@/api/adapter";
import {
  ValoSync,
  type SyncProgressEvent,
  type ValoSyncDownloadItem,
  type ValoSyncNativePlugin,
  type ValoSyncThumbnailItem,
} from "@/api/valoSyncBridge";
import type {
  BlindIngestResponse,
  CatalogQueryParams,
  CommitSeriesPayload,
  CommitSeriesResponse,
  DeleteMapResponse,
  FeedMapItem,
  FeedResponse,
  HealthResponse,
  IngestJobsResponse,
  LocalImportPayload,
  LocalImportResponse,
  MapDetailResponse,
  MapVideoSummary,
  MobileQuality,
  PairInfoResponse,
  PlayerStatItem,
  PublicSettings,
  SeriesArchiveGroup,
  SeriesArchiveItem,
  SeriesArchiveResponse,
  SeriesCardItem,
  SeriesDetailResponse,
  SeriesFormat,
  SeriesSlot,
  SeriesSummary,
  SettingsPatchPayload,
  TeamComps,
  VideoVariant,
  VlrPreviewResponse,
  VlrSearchResponse,
  WatchProgressRecord,
} from "@/types/models";

const TOKEN_HEADER = "X-ValoUnivr-Token";
const DEFAULT_HEALTH_TIMEOUT_MS = 6000;
const APK_CHECK_TIMEOUT_MS = 8000;

const FORMAT_SLOTS: Record<SeriesFormat, number> = {
  BO1: 1,
  BO3: 3,
  BO5: 5,
};

const GUARANTEED_SLOTS: Record<SeriesFormat, number> = {
  BO1: 1,
  BO3: 2,
  BO5: 3,
};

const DEFAULT_SETTINGS: PublicSettings = {
  mobile_quality: "original",
  pc_max_height: "1080",
  spoiler_shield_default: true,
  hide_duration_in_spoiler: true,
  hub_port: 8742,
};

export interface ApkMeta {
  version_code: number;
  version_name: string;
  file_name: string;
  sha256: string;
  release_notes: string;
  file_size: number | null;
}

export interface PairingState {
  baseUrl: string;
  host: string;
  port: number;
  token: string;
  hubName: string;
}

export interface DiscoveredHub {
  host: string;
  port: number;
  name: string;
}

export interface LocalCatalogState {
  version: 2;
  last_sync_at: string | null;
  pairing: {
    base_url: string;
    host: string;
    port: number;
    token: string;
    hub_name: string;
  } | null;
  settings: PublicSettings;
  series: Record<string, SeriesSummary>;
  map_videos: Record<string, MapVideoSummary>;
  player_stats: Record<string, PlayerStatItem[]>;
  watch_progress: Record<string, WatchProgressRecord>;
  synced_offloaded: string[];
  latest_apk: ApkMeta | null;
}

export interface SyncNowOptions {
  mode: "all" | "selected";
  selectedSeriesIds?: string[];
  selectedMapIds?: string[];
  quality?: MobileQuality;
  spoilerShield?: boolean;
}

export interface SyncRunResult {
  connected: boolean;
  queuedVideoIds: string[];
  queuedThumbnailIds: string[];
  deletedIds: string[];
  mergedProgressCount: number;
  latestApk: ApkMeta | null;
}

export interface StorageStats {
  videoIds: string[];
  thumbnailIds: string[];
  totalVideoBytes: number;
  totalThumbnailBytes: number;
}

export interface ApkUpdateCheckResult {
  installedVersionCode: number;
  installedVersionName: string;
  latestApk: ApkMeta | null;
  updateAvailable: boolean;
}

export interface LocalCatalogSnapshot {
  pairing: PairingState | null;
  lastSyncAt: string | null;
  settings: PublicSettings;
  series: SeriesSummary[];
  mapVideos: MapVideoSummary[];
  syncedOffloaded: string[];
  latestApk: ApkMeta | null;
}

interface SyncManifestPayload {
  generated_at: string;
  series: SeriesSummary[];
  map_videos: MapVideoSummary[];
  player_stats: Record<string, PlayerStatItem[]>;
  deleted_ids: string[];
  latest_apk: ApkMeta | null;
}

export interface AndroidBridgeAdapterOptions {
  plugin?: ValoSyncNativePlugin;
  fetchImpl?: typeof fetch;
  healthTimeoutMs?: number;
}

function emptyCatalog(): LocalCatalogState {
  return {
    version: 2,
    last_sync_at: null,
    pairing: null,
    settings: { ...DEFAULT_SETTINGS },
    series: {},
    map_videos: {},
    player_stats: {},
    watch_progress: {},
    synced_offloaded: [],
    latest_apk: null,
  };
}

function normalizeHost(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .trim();
}

function assertValidPort(port: number): number {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Port must be an integer between 1 and 65535.");
  }
  return port;
}

function parseServerUrl(raw: string): {
  baseUrl: string;
  host: string;
  port: number;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Server URL is required.");
  }
  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    const hostPart = candidate.split("/")[0].replace(/\.+$/, "").toLowerCase();
    const hasPort = /:\d+$/.test(hostPart);
    if (!hasPort && hostPart.endsWith(".ts.net")) {
      candidate = `https://${candidate}`;
    } else {
      candidate = hasPort ? `http://${candidate}` : `http://${candidate}:8742`;
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("Server URL must start with http:// or https://.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Server URL must start with http:// or https://.");
  }
  if (!parsed.hostname) {
    throw new Error("Server URL must include a valid host.");
  }
  const port = parsed.port
    ? assertValidPort(Number(parsed.port))
    : parsed.protocol === "https:"
      ? 443
      : 80;
  const baseUrl = (parsed.origin + parsed.pathname).replace(/\/+$/, "");
  return {
    baseUrl,
    host: parsed.hostname,
    port,
  };
}

function pairingBaseUrl(pairing: {
  base_url?: string;
  host: string;
  port: number;
}): string {
  if (pairing.base_url && pairing.base_url.trim()) {
    return pairing.base_url.trim().replace(/\/+$/, "");
  }
  return `http://${pairing.host}:${pairing.port}`;
}

function toPairingState(
  pairing: LocalCatalogState["pairing"],
): PairingState | null {
  if (!pairing) return null;
  return {
    baseUrl: pairingBaseUrl(pairing),
    host: pairing.host,
    port: pairing.port,
    token: pairing.token,
    hubName: pairing.hub_name,
  };
}

function extractApiError(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && "detail" in body) {
    const detail = (body as { detail: unknown }).detail;
    if (typeof detail === "string" && detail.trim()) {
      return detail;
    }
  }
  return fallback;
}

function parseIsoMs(value: string | undefined | null): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function deriveTeamComps(
  mapVideo: MapVideoSummary,
  stats: PlayerStatItem[] | undefined,
): TeamComps {
  if (
    mapVideo.team_comps &&
    (mapVideo.team_comps.team_a.length > 0 ||
      mapVideo.team_comps.team_b.length > 0)
  ) {
    return {
      team_a: [...mapVideo.team_comps.team_a],
      team_b: [...mapVideo.team_comps.team_b],
    };
  }
  if (!stats || stats.length === 0) {
    return { team_a: [], team_b: [] };
  }
  const ordered = [...stats].sort((a, b) => {
    if (a.team_side !== b.team_side) {
      return a.team_side.localeCompare(b.team_side);
    }
    return a.slot_order - b.slot_order;
  });
  return {
    team_a: ordered.filter((s) => s.team_side === "A").map((s) => s.agent_name),
    team_b: ordered.filter((s) => s.team_side === "B").map((s) => s.agent_name),
  };
}

function isMapVisibleUnderShield(
  mapNum: number,
  byNumber: Map<number, MapVideoSummary>,
  progressById: Record<string, WatchProgressRecord>,
  guaranteed: number,
): boolean {
  if (mapNum <= guaranteed) return true;
  const prevRow = byNumber.get(mapNum - 1);
  const prevProg = prevRow ? progressById[prevRow.id] : undefined;
  const currRow = byNumber.get(mapNum);
  const currProg = currRow ? progressById[currRow.id] : undefined;
  return Boolean(
    (prevProg && prevProg.completed) ||
      (currProg && (currProg.completed || currProg.position_sec > 0)),
  );
}

function getVisibleMapsForShield(
  maps: MapVideoSummary[],
  fmt: SeriesFormat,
  progressById: Record<string, WatchProgressRecord>,
  allMapsForUnlock?: MapVideoSummary[],
): MapVideoSummary[] {
  const context = allMapsForUnlock ?? maps;
  const byNumber = new Map<number, MapVideoSummary>();
  for (const row of context) {
    byNumber.set(row.map_number, row);
  }
  const guaranteed = GUARANTEED_SLOTS[fmt] ?? 1;
  return [...maps]
    .sort((a, b) => a.map_number - b.map_number)
    .filter((row) =>
      isMapVisibleUnderShield(row.map_number, byNumber, progressById, guaranteed),
    );
}

function buildSpoilerSafeSlots(
  fmt: SeriesFormat,
  maps: MapVideoSummary[],
  compsByMap: Record<string, TeamComps>,
  progressById: Record<string, WatchProgressRecord>,
  maskDeciders: boolean,
): SeriesSlot[] {
  const byNumber = new Map<number, MapVideoSummary>();
  let maxMapNum = 1;
  for (const row of maps) {
    byNumber.set(row.map_number, row);
    if (row.map_number > maxMapNum) {
      maxMapNum = row.map_number;
    }
  }
  const slotCount = FORMAT_SLOTS[fmt] ?? maxMapNum;
  const guaranteed = GUARANTEED_SLOTS[fmt] ?? 1;
  const slots: SeriesSlot[] = [];

  for (let mapNum = 1; mapNum <= slotCount; mapNum++) {
    const row = byNumber.get(mapNum);
    const isDecider = mapNum > guaranteed;

    if (maskDeciders && isDecider) {
      const unlocked = isMapVisibleUnderShield(
        mapNum,
        byNumber,
        progressById,
        guaranteed,
      );
      if (!unlocked) {
        slots.push({
          map_number: mapNum,
          map_id: null,
          map_video_id: null,
          map_name: null,
          status: null,
          available: null,
          spoiler_protected: true,
          team_comps: null,
        });
        continue;
      }
      if (!row) {
        slots.push({
          map_number: mapNum,
          map_id: null,
          map_video_id: null,
          map_name: null,
          status: null,
          available: false,
          spoiler_protected: false,
          series_concluded: true,
          team_comps: null,
        });
        continue;
      }
    }

    if (!row) {
      slots.push({
        map_number: mapNum,
        map_id: null,
        map_video_id: null,
        map_name: null,
        status: null,
        available: false,
        spoiler_protected: false,
        team_comps: null,
      });
    } else {
      slots.push({
        map_number: mapNum,
        map_id: row.id,
        map_video_id: row.id,
        map_name: row.map_name,
        status: row.status,
        available: row.status === "ready",
        spoiler_protected: false,
        team_comps: compsByMap[row.id] ?? { team_a: [], team_b: [] },
      });
    }
  }

  return slots;
}

function seriesBaseFields(series: SeriesSummary): SeriesSummary {
  return {
    id: series.id,
    vlr_match_id: series.vlr_match_id,
    vlr_url: series.vlr_url,
    title: series.title,
    tournament: series.tournament,
    stage: series.stage,
    match_date: series.match_date,
    format: series.format,
    team_a_name: series.team_a_name,
    team_a_tag: series.team_a_tag,
    team_b_name: series.team_b_name,
    team_b_tag: series.team_b_tag,
    created_at: series.created_at,
    updated_at: series.updated_at,
  };
}

function serializeMapSummary(
  row: MapVideoSummary,
  comps: TeamComps,
  progress: WatchProgressRecord | null,
  maskStats: boolean,
  hideDuration: boolean,
): MapVideoSummary {
  if (maskStats) {
    return {
      id: row.id,
      series_id: row.series_id,
      map_number: row.map_number,
      map_name: row.map_name,
      title: row.title,
      team_a_score: null,
      team_b_score: null,
      team_a_atk_score: null,
      team_a_def_score: null,
      team_b_atk_score: null,
      team_b_def_score: null,
      duration_sec: hideDuration ? null : row.duration_sec,
      pc_file_name: row.pc_file_name,
      pc_file_size: row.pc_file_size,
      pc_sha256: row.pc_sha256,
      mobile_file_name: row.mobile_file_name,
      mobile_file_size: row.mobile_file_size,
      mobile_sha256: row.mobile_sha256,
      thumbnail_file_name: row.thumbnail_file_name,
      status: row.status,
      created_at: row.created_at,
      updated_at: row.updated_at,
      team_comps: comps,
      watch_progress: progress ? { ...progress } : null,
    };
  }
  return {
    ...row,
    team_comps: comps,
    watch_progress: progress ? { ...progress } : null,
  };
}

function pickResumeMapId(
  maps: MapVideoSummary[],
  progressById: Record<string, WatchProgressRecord>,
): string | null {
  if (maps.length === 0) return null;
  const ordered = [...maps].sort((a, b) => a.map_number - b.map_number);
  for (const row of ordered) {
    const prog = progressById[row.id];
    if (!prog?.completed) {
      return row.id;
    }
  }
  return ordered[0].id;
}

function computeSeriesProgressPct(
  maps: MapVideoSummary[],
  fmt: SeriesFormat,
  progressById: Record<string, WatchProgressRecord>,
  spoilerShield: boolean,
): number {
  if (maps.length === 0) return 0;
  const denominator = spoilerShield
    ? (FORMAT_SLOTS[fmt] ?? maps.length)
    : maps.length;
  if (denominator <= 0) return 0;
  let total = 0;
  for (const row of maps) {
    const prog = progressById[row.id];
    if (!prog) continue;
    if (prog.completed) {
      total += 1;
    } else if (prog.position_sec > 0) {
      if (row.duration_sec && row.duration_sec > 0) {
        total += Math.min(0.95, prog.position_sec / row.duration_sec);
      } else {
        total += 0.1;
      }
    }
  }
  return Math.round(Math.min(100, (total / denominator) * 100) * 10) / 10;
}

function matchesSeriesFilters(
  series: SeriesSummary,
  params?: CatalogQueryParams,
): boolean {
  if (!params) return true;
  if (params.format && series.format !== params.format) {
    return false;
  }
  if (params.tournament?.trim()) {
    const needle = params.tournament.trim().toLowerCase();
    if (!series.tournament.toLowerCase().includes(needle)) {
      return false;
    }
  }
  if (params.team?.trim()) {
    const needle = params.team.trim().toLowerCase();
    const hay = [
      series.team_a_name,
      series.team_a_tag,
      series.team_b_name,
      series.team_b_tag,
    ]
      .join(" ")
      .toLowerCase();
    if (!hay.includes(needle)) {
      return false;
    }
  }
  if (params.search?.trim()) {
    const needle = params.search.trim().toLowerCase();
    const hay = [
      series.id,
      series.title,
      series.tournament,
      series.stage ?? "",
      series.team_a_name,
      series.team_a_tag,
      series.team_b_name,
      series.team_b_tag,
    ]
      .join(" ")
      .toLowerCase();
    if (!hay.includes(needle)) {
      return false;
    }
  }
  return true;
}

function matchesVisibleMapFilters(
  maps: MapVideoSummary[],
  compsByMap: Record<string, TeamComps>,
  params?: CatalogQueryParams,
): boolean {
  if (!params) return true;
  if (params.mapName?.trim()) {
    const target = params.mapName.trim().toLowerCase();
    if (!maps.some((m) => m.map_name.trim().toLowerCase() === target)) {
      return false;
    }
  }
  if (params.agentName?.trim()) {
    const target = params.agentName.trim().toLowerCase();
    const found = maps.some((m) => {
      const comps = compsByMap[m.id] ?? { team_a: [], team_b: [] };
      return [...comps.team_a, ...comps.team_b].some(
        (agent) => agent.trim().toLowerCase() === target,
      );
    });
    if (!found) {
      return false;
    }
  }
  return true;
}

function buildDownloadItem(
  mapVideo: MapVideoSummary,
  quality: MobileQuality,
  pairing: { base_url?: string; host: string; port: number; token: string },
): ValoSyncDownloadItem {
  const useOriginal = quality === "original" && Boolean(mapVideo.pc_file_name);
  const variant = useOriginal ? "original" : "mobile";
  const hasMobile = Boolean(mapVideo.mobile_file_name);
  const expectedSha256 = useOriginal
    ? (mapVideo.pc_sha256 ?? "")
    : hasMobile
      ? (mapVideo.mobile_sha256 ?? "")
      : (mapVideo.pc_sha256 ?? "");
  const fileSizeBytes = useOriginal
    ? (mapVideo.pc_file_size ?? undefined)
    : hasMobile
      ? (mapVideo.mobile_file_size ?? undefined)
      : (mapVideo.pc_file_size ?? undefined);

  return {
    mapId: mapVideo.id,
    url: `${pairingBaseUrl(pairing)}/api/media/${encodeURIComponent(mapVideo.id)}/video?variant=${variant}`,
    token: pairing.token,
    expectedSha256,
    fileSizeBytes,
  };
}

function buildThumbnailItem(
  mapVideo: MapVideoSummary,
  pairing: { base_url?: string; host: string; port: number; token: string },
): ValoSyncThumbnailItem {
  return {
    mapId: mapVideo.id,
    url: `${pairingBaseUrl(pairing)}/api/media/${encodeURIComponent(mapVideo.id)}/thumbnail`,
    token: pairing.token,
  };
}

export class AndroidBridgeAdapter implements PlatformAdapter {
  readonly runtime = "android" as const;
  private readonly plugin: ValoSyncNativePlugin;
  private readonly fetchImpl?: typeof fetch;
  private readonly healthTimeoutMs: number;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(options: AndroidBridgeAdapterOptions = {}) {
    this.plugin = options.plugin ?? ValoSync;
    this.fetchImpl = options.fetchImpl;
    this.healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit = {},
    timeoutMs = 15000,
  ): Promise<Response> {
    if (!this.fetchImpl && typeof this.plugin.hubRequest === "function") {
      const headersRecord: Record<string, string> = {};
      if (init.headers) {
        const hdrs = new Headers(init.headers);
        hdrs.forEach((value, key) => {
          headersRecord[key] = value;
        });
      }
      const res = await this.plugin.hubRequest({
        url,
        method: init.method ?? "GET",
        headers: headersRecord,
        body: typeof init.body === "string" ? init.body : undefined,
        timeoutMs,
      });
      const responseBody =
        res.status === 204 || res.status === 304 ? null : (res.body ?? "");
      return new Response(responseBody, {
        status: res.status,
        statusText: res.statusText || "",
      });
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = globalThis.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const mergedInit: RequestInit = {
        ...init,
        signal: controller.signal,
      };
      return this.fetchImpl
        ? await this.fetchImpl.call(globalThis, url, mergedInit)
        : await globalThis.fetch(url, mergedInit);
    } catch (err) {
      const isAbort =
        timedOut ||
        (err instanceof Error &&
          (err.name === "AbortError" ||
            /signal is aborted|operation was aborted/i.test(err.message)));
      if (isAbort) {
        let origin = url;
        let port = "8742";
        let isRemoteHttps = false;
        try {
          const parsed = new URL(url);
          origin = parsed.origin;
          port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
          isRemoteHttps =
            parsed.protocol === "https:" ||
            parsed.hostname.endsWith(".ts.net");
        } catch {
          // Keep raw URL fallback.
        }
        if (isRemoteHttps) {
          throw new Error(
            `Timed out connecting to ${origin}. Verify Tailscale is connected on your phone and Raspberry Pi 5, and confirm the server is running.`,
          );
        }
        throw new Error(
          `Timed out connecting to ${origin}. Check that your PC firewall allows TCP port ${port} and both devices are on the same Wi-Fi.`,
        );
      }
      throw err;
    } finally {
      globalThis.clearTimeout(timer);
    }
  }

  private async readJsonResponse<T>(response: Response): Promise<T> {
    const raw = await response.text();
    let parsed: unknown = undefined;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = raw;
      }
    }
    if (!response.ok) {
      throw new Error(
        extractApiError(
          parsed,
          response.statusText || `Request failed with status ${response.status}`,
        ),
      );
    }
    return parsed as T;
  }

  private async loadCatalog(
    persistMigration = true,
  ): Promise<LocalCatalogState> {
    const res = await this.plugin.readCatalog();
    if (!res?.json) {
      return emptyCatalog();
    }
    try {
      const parsed = JSON.parse(res.json) as Partial<
        Omit<LocalCatalogState, "version" | "pairing">
      > & {
        version?: number;
        pairing?: {
          base_url?: string;
          host: string;
          port: number;
          token: string;
          hub_name: string;
        } | null;
      };
      const isLegacyV1 = parsed.version !== 2;
      const migratedPairing = parsed.pairing
        ? {
            base_url: pairingBaseUrl(parsed.pairing),
            host: parsed.pairing.host,
            port: parsed.pairing.port,
            token: parsed.pairing.token,
            hub_name: parsed.pairing.hub_name,
          }
        : null;
      const mergedSettings: PublicSettings = {
        ...DEFAULT_SETTINGS,
        ...(parsed.settings ?? {}),
      };
      if (isLegacyV1) {
        // One-time v1 -> v2 migration adopts single 1080p HD default while preserving later toggles.
        mergedSettings.mobile_quality = "original";
      }

      const catalog: LocalCatalogState = {
        version: 2,
        last_sync_at: parsed.last_sync_at ?? null,
        pairing: migratedPairing,
        settings: mergedSettings,
        series: parsed.series ?? {},
        map_videos: parsed.map_videos ?? {},
        player_stats: parsed.player_stats ?? {},
        watch_progress: parsed.watch_progress ?? {},
        synced_offloaded: Array.isArray(parsed.synced_offloaded)
          ? Array.from(new Set(parsed.synced_offloaded))
          : [],
        latest_apk: parsed.latest_apk ?? null,
      };
      if (isLegacyV1 && persistMigration) {
        const persistRun = this.writeQueue.then(async () => {
          const latestRes = await this.plugin.readCatalog();
          if (!latestRes?.json) return;
          try {
            const latestParsed = JSON.parse(latestRes.json) as {
              version?: number;
            };
            if (latestParsed.version === 2) {
              return;
            }
          } catch {
            return;
          }
          const latestMigrated = await this.loadCatalog(false);
          await this.plugin.writeCatalog({
            json: JSON.stringify(latestMigrated),
          });
        });
        this.writeQueue = persistRun.then(
          () => undefined,
          () => undefined,
        );
        await persistRun;
      }
      return catalog;
    } catch {
      return emptyCatalog();
    }
  }

  private mutateCatalog<T>(
    mutator: (catalog: LocalCatalogState) => T | Promise<T>,
  ): Promise<T> {
    const run = this.writeQueue.then(async () => {
      const latest = await this.loadCatalog(false);
      const result = await mutator(latest);
      await this.plugin.writeCatalog({ json: JSON.stringify(latest) });
      return result;
    });
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async listLocalMediaSets(): Promise<{
    stats: StorageStats;
    videoSet: Set<string>;
    thumbSet: Set<string>;
  }> {
    const stats = await this.plugin.listLocalMedia();
    return {
      stats,
      videoSet: new Set(stats.videoIds),
      thumbSet: new Set(stats.thumbnailIds),
    };
  }

  private buildCompsMap(catalog: LocalCatalogState): Record<string, TeamComps> {
    const comps: Record<string, TeamComps> = {};
    for (const mapVideo of Object.values(catalog.map_videos)) {
      comps[mapVideo.id] = deriveTeamComps(
        mapVideo,
        catalog.player_stats[mapVideo.id],
      );
    }
    return comps;
  }

  private buildSeriesCard(
    series: SeriesSummary,
    maps: MapVideoSummary[],
    progressById: Record<string, WatchProgressRecord>,
    spoilerShield: boolean,
    hideDuration: boolean,
    allMapsForUnlock?: MapVideoSummary[],
  ): SeriesCardItem {
    const orderedMaps = spoilerShield
      ? getVisibleMapsForShield(
          maps,
          series.format,
          progressById,
          allMapsForUnlock,
        )
      : [...maps].sort((a, b) => a.map_number - b.map_number);
    const thumbMap = orderedMaps[0] ?? null;
    const base = seriesBaseFields(series);
    const card: SeriesCardItem = {
      ...base,
      series_id: series.id,
      thumbnail_map_id: thumbMap?.id ?? null,
      thumbnail_file_name: thumbMap?.thumbnail_file_name ?? null,
      resume_map_id: pickResumeMapId(orderedMaps, progressById),
      progress_pct: computeSeriesProgressPct(
        orderedMaps,
        series.format,
        progressById,
        spoilerShield,
      ),
      score_hidden: spoilerShield,
    };

    if (spoilerShield) {
      if (!hideDuration && thumbMap && thumbMap.duration_sec !== null) {
        card.duration_sec = thumbMap.duration_sec;
      }
    } else {
      card.team_a_series_score = series.team_a_series_score;
      card.team_b_series_score = series.team_b_series_score;
      card.veto_text = series.veto_text;
      card.map_count = series.map_count ?? orderedMaps.length;
      card.ready_map_count =
        series.ready_map_count ??
        orderedMaps.filter((m) => m.status === "ready").length;
    }

    return card;
  }

  async getPairingState(): Promise<PairingState | null> {
    const catalog = await this.loadCatalog();
    return toPairingState(catalog.pairing);
  }

  async getLocalCatalogSnapshot(): Promise<LocalCatalogSnapshot> {
    const catalog = await this.loadCatalog();
    return {
      pairing: toPairingState(catalog.pairing),
      lastSyncAt: catalog.last_sync_at,
      settings: { ...catalog.settings },
      series: Object.values(catalog.series).sort((a, b) =>
        b.match_date.localeCompare(a.match_date),
      ),
      mapVideos: Object.values(catalog.map_videos).sort((a, b) => {
        if (a.series_id !== b.series_id) {
          return a.series_id.localeCompare(b.series_id);
        }
        return a.map_number - b.map_number;
      }),
      syncedOffloaded: [...catalog.synced_offloaded],
      latestApk: catalog.latest_apk,
    };
  }

  async pairWithQr(qrPayloadJson: string): Promise<PairingState> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(qrPayloadJson);
    } catch {
      throw new Error("QR payload must be valid JSON.");
    }
    if (!parsed || typeof parsed !== "object") {
      throw new Error("QR payload must be a JSON object.");
    }
    const obj = parsed as Record<string, unknown>;
    const token = typeof obj.token === "string" ? obj.token.trim() : "";
    if (!token) {
      throw new Error("QR payload is missing pairing token.");
    }

    let baseUrl: string;
    let host: string;
    let port: number;
    if (typeof obj.base_url === "string" && obj.base_url.trim()) {
      const parsedUrl = parseServerUrl(obj.base_url);
      baseUrl = parsedUrl.baseUrl;
      host = parsedUrl.host;
      port = parsedUrl.port;
    } else {
      host = typeof obj.host === "string" ? normalizeHost(obj.host) : "";
      port = assertValidPort(Number(obj.port));
      if (!host) {
        throw new Error("QR payload is missing host.");
      }
      baseUrl = `http://${host}:${port}`;
    }

    const hubName =
      typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : host;

    await this.mutateCatalog((catalog) => {
      catalog.pairing = {
        base_url: baseUrl,
        host,
        port,
        token,
        hub_name: hubName,
      };
    });
    return { baseUrl, host, port, token, hubName };
  }

  async pairWithUrlAndPin(
    serverUrl: string,
    pin: string,
  ): Promise<PairingState> {
    const { baseUrl, host, port } = parseServerUrl(serverUrl);
    const cleanPin = pin.trim();
    if (!cleanPin) {
      throw new Error("Pairing PIN is required.");
    }

    const response = await this.fetchWithTimeout(
      `${baseUrl}/api/pair/pin`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: cleanPin }),
      },
      10000,
    );
    const data = await this.readJsonResponse<{
      token: string;
      hub_name?: string;
    }>(response);
    const token = (data.token ?? "").trim();
    if (!token) {
      throw new Error("Server did not return a pairing token.");
    }
    const hubName = data.hub_name?.trim() || host;

    await this.mutateCatalog((catalog) => {
      catalog.pairing = {
        base_url: baseUrl,
        host,
        port,
        token,
        hub_name: hubName,
      };
    });
    return { baseUrl, host, port, token, hubName };
  }

  async pairWithPin(
    host: string,
    port: number,
    pin: string,
  ): Promise<PairingState> {
    const cleanHost = normalizeHost(host);
    if (!cleanHost) {
      throw new Error("Host is required.");
    }
    const validPort = assertValidPort(Number(port));
    return this.pairWithUrlAndPin(`http://${cleanHost}:${validPort}`, pin);
  }

  async clearPairing(): Promise<void> {
    await this.mutateCatalog((catalog) => {
      catalog.pairing = null;
    });
  }

  async discoverHubs(timeoutMs?: number): Promise<DiscoveredHub[]> {
    const result = await this.plugin.discoverHubs(
      timeoutMs !== undefined ? { timeoutMs } : undefined,
    );
    return result.hubs ?? [];
  }

  async getStorageStats(): Promise<StorageStats> {
    return this.plugin.listLocalMedia();
  }

  async cancelSync(): Promise<void> {
    await this.plugin.cancelSync();
  }

  async openWifiSettings(): Promise<boolean> {
    if (typeof this.plugin.openWifiSettings !== "function") {
      return false;
    }
    const result = await this.plugin.openWifiSettings();
    return Boolean(result?.opened);
  }

  onSyncProgress(
    listener: (event: SyncProgressEvent) => void,
  ): Promise<{ remove: () => Promise<void> }> {
    return this.plugin.addListener("syncProgress", listener);
  }

  async offloadLocalVideo(
    mapId: string,
  ): Promise<{ deleted: boolean; offloaded: true }> {
    const res = await this.plugin.deleteLocalVideo({
      mapId,
      includeThumbnail: false,
    });
    await this.mutateCatalog((catalog) => {
      if (!catalog.synced_offloaded.includes(mapId)) {
        catalog.synced_offloaded.push(mapId);
      }
    });
    return { deleted: res.deleted, offloaded: true };
  }

  async redownloadVideo(
    mapId: string,
    options?: { spoilerShield?: boolean },
  ): Promise<ValoSyncDownloadItem> {
    const catalog = await this.loadCatalog();
    if (!catalog.pairing) {
      throw new Error("Pair with a PC Hub before downloading.");
    }
    const mapVideo = catalog.map_videos[mapId];
    if (!mapVideo) {
      throw new Error(`Map video not found in local catalog: ${mapId}`);
    }

    const { thumbSet } = await this.listLocalMediaSets();
    const downloadItem = buildDownloadItem(
      mapVideo,
      catalog.settings.mobile_quality,
      catalog.pairing,
    );
    const thumbnails: ValoSyncThumbnailItem[] =
      mapVideo.thumbnail_file_name && !thumbSet.has(mapId)
        ? [buildThumbnailItem(mapVideo, catalog.pairing)]
        : [];
    const spoilerShield =
      options?.spoilerShield ?? catalog.settings.spoiler_shield_default;

    await this.plugin.startSyncDownloads({
      items: [downloadItem],
      thumbnails,
      spoilerShield,
    });

    await this.mutateCatalog((latest) => {
      latest.synced_offloaded = latest.synced_offloaded.filter(
        (id) => id !== mapId,
      );
    });
    return downloadItem;
  }

  async syncNow(options: SyncNowOptions): Promise<SyncRunResult> {
    const initialCatalog = await this.loadCatalog();
    if (!initialCatalog.pairing) {
      throw new Error("Pair with a PC Hub before syncing.");
    }
    const pairing = initialCatalog.pairing;
    const baseUrl = pairingBaseUrl(pairing);
    const authHeaders = {
      [TOKEN_HEADER]: pairing.token,
    };

    // Step 1: Health check (3s timeout)
    const healthRes = await this.fetchWithTimeout(
      `${baseUrl}/api/health`,
      { method: "GET" },
      this.healthTimeoutMs,
    );
    await this.readJsonResponse<HealthResponse>(healthRes);

    // Step 2: Merge watch progress (Last Write Wins)
    const localProgressItems = Object.values(initialCatalog.watch_progress);
    const progressRes = await this.fetchWithTimeout(
      `${baseUrl}/api/sync/progress`,
      {
        method: "POST",
        headers: {
          ...authHeaders,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ items: localProgressItems }),
      },
      15000,
    );
    const progressData = await this.readJsonResponse<{
      merged: WatchProgressRecord[];
    }>(progressRes);
    const mergedList = progressData.merged ?? [];

    // Step 3: Fetch manifest delta
    const manifestQs = initialCatalog.last_sync_at
      ? `?since=${encodeURIComponent(initialCatalog.last_sync_at)}`
      : "";
    const manifestRes = await this.fetchWithTimeout(
      `${baseUrl}/api/sync/manifest${manifestQs}`,
      {
        method: "GET",
        headers: authHeaders,
      },
      30000,
    );
    const manifest = await this.readJsonResponse<SyncManifestPayload>(manifestRes);

    // Step 4: Delete tombstones locally
    const deletedIds = manifest.deleted_ids ?? [];
    const deletedSet = new Set(deletedIds);
    for (const deletedId of deletedIds) {
      await this.plugin.deleteLocalVideo({
        mapId: deletedId,
        includeThumbnail: true,
      });
    }

    // Step 5: Compute missing thumbnails & videos against latest catalog state
    const currentCatalog = await this.loadCatalog();
    const mergedMaps: Record<string, MapVideoSummary> = {
      ...currentCatalog.map_videos,
    };
    for (const m of manifest.map_videos ?? []) {
      mergedMaps[m.id] = m;
    }
    for (const deletedId of deletedIds) {
      delete mergedMaps[deletedId];
    }

    const currentOffloadedSet = new Set(currentCatalog.synced_offloaded);
    for (const deletedId of deletedIds) {
      currentOffloadedSet.delete(deletedId);
    }

    const { videoSet, thumbSet } = await this.listLocalMediaSets();
    const quality = options.quality ?? currentCatalog.settings.mobile_quality;
    const allReadyMaps = Object.values(mergedMaps).filter(
      (m) => m.status === "ready" && !m.deleted_at,
    );

    const downloadItems: ValoSyncDownloadItem[] = [];
    const clearedOffloadedIds: string[] = [];
    if (options.mode === "all") {
      for (const m of allReadyMaps) {
        if (videoSet.has(m.id)) continue;
        if (currentOffloadedSet.has(m.id)) continue;
        downloadItems.push(buildDownloadItem(m, quality, pairing));
      }
    } else {
      const selectedSeriesSet = new Set(options.selectedSeriesIds ?? []);
      const selectedMapSet = new Set(options.selectedMapIds ?? []);
      for (const m of allReadyMaps) {
        const explicitlySelected =
          selectedMapSet.has(m.id) || selectedSeriesSet.has(m.series_id);
        if (!explicitlySelected) continue;
        clearedOffloadedIds.push(m.id);
        if (videoSet.has(m.id)) continue;
        downloadItems.push(buildDownloadItem(m, quality, pairing));
      }
    }

    const thumbnailItems: ValoSyncThumbnailItem[] = [];
    for (const m of allReadyMaps) {
      if (m.thumbnail_file_name && !thumbSet.has(m.id)) {
        thumbnailItems.push(buildThumbnailItem(m, pairing));
      }
    }

    if (downloadItems.length > 0 || thumbnailItems.length > 0) {
      const spoilerShield =
        options.spoilerShield ?? currentCatalog.settings.spoiler_shield_default;
      await this.plugin.startSyncDownloads({
        items: downloadItems,
        thumbnails: thumbnailItems,
        spoilerShield,
      });
    }

    // Step 6: Merge delta onto latest catalog.json inside serialized queue
    const latestApk = await this.mutateCatalog((latest) => {
      for (const s of manifest.series ?? []) {
        latest.series[s.id] = s;
      }
      for (const m of manifest.map_videos ?? []) {
        latest.map_videos[m.id] = m;
      }
      for (const [mapId, stats] of Object.entries(manifest.player_stats ?? {})) {
        latest.player_stats[mapId] = stats;
      }
      for (const rec of mergedList) {
        const existing = latest.watch_progress[rec.map_video_id];
        if (!existing || parseIsoMs(rec.updated_at) >= parseIsoMs(existing.updated_at)) {
          latest.watch_progress[rec.map_video_id] = rec;
        }
      }
      const nextOffloaded = new Set(latest.synced_offloaded);
      for (const deletedId of deletedSet) {
        delete latest.map_videos[deletedId];
        delete latest.player_stats[deletedId];
        delete latest.watch_progress[deletedId];
        nextOffloaded.delete(deletedId);
      }
      for (const clearedId of clearedOffloadedIds) {
        nextOffloaded.delete(clearedId);
      }
      latest.synced_offloaded = Array.from(nextOffloaded);
      latest.latest_apk = manifest.latest_apk ?? null;
      latest.last_sync_at = manifest.generated_at;
      return latest.latest_apk;
    });

    return {
      connected: true,
      queuedVideoIds: downloadItems.map((item) => item.mapId),
      queuedThumbnailIds: thumbnailItems.map((item) => item.mapId),
      deletedIds,
      mergedProgressCount: mergedList.length,
      latestApk,
    };
  }

  async checkApkUpdate(): Promise<ApkUpdateCheckResult> {
    const installed = await this.plugin.getAppVersion();
    const catalog = await this.loadCatalog();
    let latestApk = catalog.latest_apk;

    if (catalog.pairing) {
      try {
        const res = await this.fetchWithTimeout(
          `${pairingBaseUrl(catalog.pairing)}/api/app/apk/latest`,
          {
            method: "GET",
            headers: { [TOKEN_HEADER]: catalog.pairing.token },
          },
          APK_CHECK_TIMEOUT_MS,
        );
        const fetched = await this.readJsonResponse<ApkMeta | null>(res);
        if (fetched === null) {
          latestApk = null;
          await this.mutateCatalog((latest) => {
            latest.latest_apk = null;
          });
        } else if (
          typeof fetched === "object" &&
          typeof fetched.version_code === "number" &&
          typeof fetched.version_name === "string" &&
          typeof fetched.sha256 === "string"
        ) {
          latestApk = fetched;
          await this.mutateCatalog((latest) => {
            latest.latest_apk = fetched;
          });
        }
      } catch {
        // Offline fallback uses cached latest_apk.
      }
    }

    return {
      installedVersionCode: installed.versionCode,
      installedVersionName: installed.versionName,
      latestApk,
      updateAvailable: Boolean(
        latestApk && latestApk.version_code > installed.versionCode,
      ),
    };
  }

  async installApkUpdate(): Promise<{ installedIntentLaunched: boolean }> {
    const catalog = await this.loadCatalog();
    if (!catalog.pairing) {
      throw new Error("Pair with a PC Hub before updating the app.");
    }
    if (!catalog.latest_apk || !catalog.latest_apk.sha256) {
      throw new Error("No APK update metadata is available.");
    }
    return this.plugin.downloadAndInstallApk({
      url: `${pairingBaseUrl(catalog.pairing)}/api/app/apk/download`,
      token: catalog.pairing.token,
      expectedSha256: catalog.latest_apk.sha256,
    });
  }

  async getFeed(params?: CatalogQueryParams): Promise<FeedResponse> {
    const catalog = await this.loadCatalog();
    const shield =
      params?.spoilerShield ?? catalog.settings.spoiler_shield_default;
    const hideDuration = catalog.settings.hide_duration_in_spoiler;
    const compsByMap = this.buildCompsMap(catalog);
    const allMaps = Object.values(catalog.map_videos).filter(
      (m) => !m.deleted_at,
    );
    const downloadedSet = params?.downloadedOnly
      ? (await this.listLocalMediaSets()).videoSet
      : null;

    if (shield) {
      const seriesList = Object.values(catalog.series)
        .filter((s) => matchesSeriesFilters(s, params))
        .sort((a, b) => b.match_date.localeCompare(a.match_date));
      const items: SeriesCardItem[] = [];

      for (const s of seriesList) {
        const seriesAllMaps = allMaps.filter((m) => m.series_id === s.id);
        const readyMaps = seriesAllMaps.filter((m) => m.status === "ready");
        if (readyMaps.length === 0) continue;

        const visibleAllMaps = getVisibleMapsForShield(
          seriesAllMaps,
          s.format,
          catalog.watch_progress,
          seriesAllMaps,
        );
        if (!matchesVisibleMapFilters(visibleAllMaps, compsByMap, params)) {
          continue;
        }

        const filteredReadyMaps = downloadedSet
          ? readyMaps.filter((m) => downloadedSet.has(m.id))
          : readyMaps;
        if (filteredReadyMaps.length === 0) continue;
        if (downloadedSet) {
          const visibleDownloaded = getVisibleMapsForShield(
            filteredReadyMaps,
            s.format,
            catalog.watch_progress,
            seriesAllMaps,
          );
          if (visibleDownloaded.length === 0) continue;
        }

        items.push(
          this.buildSeriesCard(
            s,
            filteredReadyMaps,
            catalog.watch_progress,
            true,
            hideDuration,
            seriesAllMaps,
          ),
        );
      }

      return { mode: "series", spoiler_shield: true, items };
    }

    const items: FeedMapItem[] = [];
    for (const m of allMaps) {
      if (m.status !== "ready") continue;
      if (downloadedSet && !downloadedSet.has(m.id)) continue;
      const series = catalog.series[m.series_id];
      if (series && !matchesSeriesFilters(series, { ...params, search: undefined })) {
        continue;
      }
      if (!series && (params?.format || params?.tournament || params?.team)) {
        continue;
      }
      if (!matchesVisibleMapFilters([m], compsByMap, params)) continue;
      if (params?.search?.trim()) {
        const needle = params.search.trim().toLowerCase();
        const hay = [
          m.id,
          m.title,
          m.map_name,
          series?.id ?? "",
          series?.title ?? "",
          series?.tournament ?? "",
          series?.team_a_name ?? "",
          series?.team_a_tag ?? "",
          series?.team_b_name ?? "",
          series?.team_b_tag ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(needle)) continue;
      }

      const serialized = serializeMapSummary(
        m,
        compsByMap[m.id] ?? { team_a: [], team_b: [] },
        catalog.watch_progress[m.id] ?? null,
        false,
        false,
      );
      items.push({
        ...serialized,
        tournament: series?.tournament,
        stage: series?.stage,
        match_date: series?.match_date,
        format: series?.format,
        team_a_name: series?.team_a_name,
        team_a_tag: series?.team_a_tag,
        team_b_name: series?.team_b_name,
        team_b_tag: series?.team_b_tag,
        team_a_series_score: series?.team_a_series_score,
        team_b_series_score: series?.team_b_series_score,
      });
    }

    items.sort((a, b) => {
      const dateCmp = (b.match_date ?? "").localeCompare(a.match_date ?? "");
      if (dateCmp !== 0) return dateCmp;
      return a.map_number - b.map_number;
    });

    return { mode: "maps", spoiler_shield: false, items };
  }

  async getSeriesArchive(
    params?: CatalogQueryParams,
  ): Promise<SeriesArchiveResponse> {
    const catalog = await this.loadCatalog();
    const shield =
      params?.spoilerShield ?? catalog.settings.spoiler_shield_default;
    const hideDuration = catalog.settings.hide_duration_in_spoiler;
    const compsByMap = this.buildCompsMap(catalog);
    const allMaps = Object.values(catalog.map_videos).filter(
      (m) => !m.deleted_at,
    );
    const downloadedSet = params?.downloadedOnly
      ? (await this.listLocalMediaSets()).videoSet
      : null;

    const seriesList = Object.values(catalog.series)
      .filter((s) => matchesSeriesFilters(s, params))
      .sort((a, b) => b.match_date.localeCompare(a.match_date));

    const items: SeriesArchiveItem[] = [];
    const groupMap = new Map<string, SeriesArchiveGroup>();

    for (const s of seriesList) {
      const maps = allMaps
        .filter((m) => m.series_id === s.id)
        .sort((a, b) => a.map_number - b.map_number);
      const visibleMaps = shield
        ? getVisibleMapsForShield(maps, s.format, catalog.watch_progress, maps)
        : maps;

      if (!matchesVisibleMapFilters(visibleMaps, compsByMap, params)) {
        continue;
      }
      if (downloadedSet) {
        const candidateMaps = shield ? visibleMaps : maps;
        if (!candidateMaps.some((m) => downloadedSet.has(m.id))) {
          continue;
        }
      }

      const card: SeriesArchiveItem = this.buildSeriesCard(
        s,
        maps,
        catalog.watch_progress,
        shield,
        hideDuration,
        maps,
      );
      if (!shield) {
        card.maps = maps.map((m) =>
          serializeMapSummary(
            m,
            compsByMap[m.id] ?? { team_a: [], team_b: [] },
            catalog.watch_progress[m.id] ?? null,
            false,
            false,
          ),
        );
      }
      items.push(card);

      const groupKey = `${s.tournament}::${s.match_date}`;
      let group = groupMap.get(groupKey);
      if (!group) {
        group = {
          tournament: s.tournament,
          match_date: s.match_date,
          series: [],
        };
        groupMap.set(groupKey, group);
      }
      group.series.push(card);
    }

    return {
      spoiler_shield: shield,
      items,
      groups: Array.from(groupMap.values()),
    };
  }

  async getSeriesDetail(
    id: string,
    spoilerShield: boolean,
    revealed = false,
  ): Promise<SeriesDetailResponse> {
    const catalog = await this.loadCatalog();
    const series = catalog.series[id];
    if (!series) {
      throw new Error(`Series not found: ${id}`);
    }
    const maskStats = spoilerShield && !revealed;
    const hideDuration = maskStats && catalog.settings.hide_duration_in_spoiler;
    const compsByMap = this.buildCompsMap(catalog);
    const maps = Object.values(catalog.map_videos)
      .filter((m) => m.series_id === id && !m.deleted_at)
      .sort((a, b) => a.map_number - b.map_number);

    const slots = buildSpoilerSafeSlots(
      series.format,
      maps,
      compsByMap,
      catalog.watch_progress,
      maskStats,
    );

    let seriesPayload: SeriesSummary;
    let visibleMaps: MapVideoSummary[];

    if (maskStats) {
      seriesPayload = { ...seriesBaseFields(series), score_hidden: true };
      const visibleMapIds = new Set(
        slots
          .filter((slot) => !slot.spoiler_protected && slot.map_id)
          .map((slot) => slot.map_id as string),
      );
      visibleMaps = maps
        .filter((m) => visibleMapIds.has(m.id))
        .map((m) =>
          serializeMapSummary(
            m,
            compsByMap[m.id] ?? { team_a: [], team_b: [] },
            catalog.watch_progress[m.id] ?? null,
            true,
            hideDuration,
          ),
        );
    } else {
      seriesPayload = { ...series, score_hidden: false };
      visibleMaps = maps.map((m) =>
        serializeMapSummary(
          m,
          compsByMap[m.id] ?? { team_a: [], team_b: [] },
          catalog.watch_progress[m.id] ?? null,
          false,
          false,
        ),
      );
    }

    return {
      spoiler_shield: spoilerShield,
      stats_masked: maskStats,
      series: seriesPayload,
      maps: visibleMaps,
      slots,
    };
  }

  async getMapDetail(
    id: string,
    spoilerShield: boolean,
    revealed = false,
  ): Promise<MapDetailResponse> {
    const catalog = await this.loadCatalog();
    const mapRow = catalog.map_videos[id];
    if (!mapRow || mapRow.deleted_at) {
      throw new Error(`Map video not found: ${id}`);
    }
    const series = catalog.series[mapRow.series_id];
    if (!series) {
      throw new Error(`Series not found for map: ${id}`);
    }

    const maskStats = spoilerShield && !revealed;
    const hideDuration = maskStats && catalog.settings.hide_duration_in_spoiler;
    const compsByMap = this.buildCompsMap(catalog);
    const siblings = Object.values(catalog.map_videos)
      .filter((m) => m.series_id === series.id && !m.deleted_at)
      .sort((a, b) => a.map_number - b.map_number);
    const slots = buildSpoilerSafeSlots(
      series.format,
      siblings,
      compsByMap,
      catalog.watch_progress,
      maskStats,
    );
    const watchProgress = catalog.watch_progress[id] ?? null;
    const teamComps = compsByMap[id] ?? { team_a: [], team_b: [] };

    const mapPayload = serializeMapSummary(
      mapRow,
      teamComps,
      watchProgress,
      maskStats,
      hideDuration,
    );

    const seriesPayload: SeriesSummary = maskStats
      ? {
          ...seriesBaseFields(series),
          team_a_series_score: null,
          team_b_series_score: null,
          veto_text: null,
          score_hidden: true,
        }
      : { ...series, score_hidden: false };

    return {
      spoiler_shield: spoilerShield,
      stats_masked: maskStats,
      map_video: mapPayload,
      series: seriesPayload,
      team_comps: teamComps,
      player_stats: maskStats ? null : (catalog.player_stats[id] ?? []),
      slots,
      watch_progress: watchProgress ? { ...watchProgress } : null,
    };
  }

  async saveProgress(
    mapId: string,
    pos: number,
    completed: boolean,
  ): Promise<WatchProgressRecord> {
    return this.mutateCatalog((catalog) => {
      const record: WatchProgressRecord = {
        map_video_id: mapId,
        position_sec: Math.max(0, pos),
        completed,
        updated_at: new Date().toISOString(),
      };
      catalog.watch_progress[mapId] = record;
      return record;
    });
  }

  async deleteMap(mapId: string): Promise<DeleteMapResponse> {
    const res = await this.offloadLocalVideo(mapId);
    return {
      deleted: res.deleted,
      map_id: mapId,
      files_removed: res.deleted,
    };
  }

  async getVideoUrl(mapId: string, _variant?: VideoVariant): Promise<string> {
    const res = await this.plugin.getPlaybackUrl({ mapId });
    return res.url;
  }

  async getThumbnailUrl(mapId: string): Promise<string> {
    const res = await this.plugin.getThumbnailUrl({ mapId });
    return res.url;
  }

  async setLandscapeLock(locked: boolean): Promise<void> {
    await this.plugin.setLandscapeLock({ locked });
  }

  async getSettings(): Promise<PublicSettings> {
    const catalog = await this.loadCatalog();
    return { ...catalog.settings };
  }

  async updateSettings(patch: SettingsPatchPayload): Promise<PublicSettings> {
    return this.mutateCatalog((catalog) => {
      catalog.settings = {
        ...catalog.settings,
        ...patch,
      };
      return { ...catalog.settings };
    });
  }

  async getHealth(): Promise<HealthResponse> {
    const catalog = await this.loadCatalog();
    if (!catalog.pairing) {
      throw new Error("Offline Mode: Not paired with a PC Hub.");
    }
    const res = await this.fetchWithTimeout(
      `${pairingBaseUrl(catalog.pairing)}/api/health`,
      { method: "GET" },
      this.healthTimeoutMs,
    );
    return this.readJsonResponse<HealthResponse>(res);
  }

  async searchVlr(
    _q: string,
    _spoilerShield?: boolean,
  ): Promise<VlrSearchResponse> {
    throw new Error("VLR search is only available on PC Hub.");
  }

  async previewVlr(
    _vlrUrl: string,
    _spoilerShield?: boolean,
  ): Promise<VlrPreviewResponse> {
    throw new Error("VLR preview is only available on PC Hub.");
  }

  async startBlindIngest(_vlrUrl: string): Promise<BlindIngestResponse> {
    throw new Error("Ingest is only available on PC Hub.");
  }

  async commitManualIngest(
    _payload: CommitSeriesPayload,
  ): Promise<CommitSeriesResponse> {
    throw new Error("Ingest is only available on PC Hub.");
  }

  async importLocalVideo(
    _payload: LocalImportPayload,
  ): Promise<LocalImportResponse> {
    throw new Error("Local video import is only available on PC Hub.");
  }

  async getIngestJobs(_spoilerShield?: boolean): Promise<IngestJobsResponse> {
    throw new Error("Ingest jobs are only available on PC Hub.");
  }

  async getPairInfo(): Promise<PairInfoResponse> {
    throw new Error("QR pairing info is only generated on PC Hub.");
  }
}
