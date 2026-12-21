import type { PlatformAdapter } from "@/api/adapter";
import type {
  BlindIngestResponse,
  CatalogQueryParams,
  CommitSeriesPayload,
  CommitSeriesResponse,
  DeleteMapResponse,
  FeedResponse,
  HealthResponse,
  IngestJobsResponse,
  LocalImportPayload,
  LocalImportResponse,
  MapDetailResponse,
  PairInfoResponse,
  PublicSettings,
  SeriesArchiveResponse,
  SeriesDetailResponse,
  SettingsPatchPayload,
  VideoVariant,
  VlrPreviewResponse,
  VlrSearchResponse,
  WatchProgressRecord,
} from "@/types/models";

export const DEFAULT_HUB_BASE_URL = "http://127.0.0.1:8742";
export const HUB_URL_STORAGE_KEY = "valo_univr_hub_base_url";

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function parseValidatedHubUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Hub URL must start with http:// or https://.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Hub URL must start with http:// or https://.");
  }
  if (!parsed.hostname) {
    throw new Error("Hub URL must include a valid host.");
  }
  return normalizeBaseUrl(parsed.origin + parsed.pathname);
}

function readStoredHubBaseUrl(): string | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return null;
    }
    const raw = window.localStorage.getItem(HUB_URL_STORAGE_KEY);
    if (!raw || !raw.trim()) {
      return null;
    }
    return parseValidatedHubUrl(raw);
  } catch {
    return null;
  }
}

function writeStoredHubBaseUrl(url: string | null): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return;
    }
    if (url === null) {
      window.localStorage.removeItem(HUB_URL_STORAGE_KEY);
    } else {
      window.localStorage.setItem(HUB_URL_STORAGE_KEY, url);
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

function buildCatalogQuery(params?: CatalogQueryParams): string {
  if (!params) return "";
  const search = new URLSearchParams();
  if (params.spoilerShield !== undefined) {
    search.set("spoiler_shield", String(params.spoilerShield));
  }
  if (params.search?.trim()) {
    search.set("search", params.search.trim());
  }
  if (params.mapName?.trim()) {
    search.set("map_name", params.mapName.trim());
  }
  if (params.agentName?.trim()) {
    search.set("agent_name", params.agentName.trim());
  }
  if (params.team?.trim()) {
    search.set("team", params.team.trim());
  }
  if (params.tournament?.trim()) {
    search.set("tournament", params.tournament.trim());
  }
  if (params.format) {
    search.set("format", params.format);
  }
  const qs = search.toString();
  return qs ? `?${qs}` : "";
}

function extractErrorDetail(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && "detail" in body) {
    const detail = (body as { detail: unknown }).detail;
    if (typeof detail === "string" && detail.trim()) {
      return detail;
    }
    if (detail !== undefined && detail !== null) {
      return JSON.stringify(detail);
    }
  }
  return fallback;
}

export class PcHttpAdapter implements PlatformAdapter {
  readonly runtime = "pc" as const;
  private readonly explicitBaseUrl: string | null;
  private resolvedBaseUrl: string | null;
  private baseUrlPromise: Promise<string> | null = null;
  private readonly fetchImpl?: typeof fetch;

  constructor(baseUrl?: string, fetchImpl?: typeof fetch) {
    this.explicitBaseUrl = baseUrl ? normalizeBaseUrl(baseUrl) : null;
    this.resolvedBaseUrl = this.explicitBaseUrl;
    this.fetchImpl = fetchImpl;
  }

  getCustomBaseUrl(): string | null {
    if (this.explicitBaseUrl !== null) {
      return null;
    }
    return readStoredHubBaseUrl();
  }

  setCustomBaseUrl(rawUrl: string | null): string {
    if (rawUrl === null || !rawUrl.trim()) {
      writeStoredHubBaseUrl(null);
      this.resolvedBaseUrl = this.explicitBaseUrl;
      this.baseUrlPromise = null;
      return this.explicitBaseUrl ?? DEFAULT_HUB_BASE_URL;
    }
    const normalized = parseValidatedHubUrl(rawUrl);
    writeStoredHubBaseUrl(normalized);
    this.resolvedBaseUrl = normalized;
    this.baseUrlPromise = null;
    return normalized;
  }

  getCurrentBaseUrl(): Promise<string> {
    return this.getBaseUrl();
  }

  private async getBaseUrl(): Promise<string> {
    if (this.resolvedBaseUrl !== null) {
      return this.resolvedBaseUrl;
    }
    const storedOverride = readStoredHubBaseUrl();
    if (storedOverride !== null) {
      this.resolvedBaseUrl = storedOverride;
      return storedOverride;
    }
    if (!this.baseUrlPromise) {
      this.baseUrlPromise = (async () => {
        if (typeof window !== "undefined" && window.valoDesktop?.getHubBaseUrl) {
          const detected = await window.valoDesktop.getHubBaseUrl();
          return normalizeBaseUrl(detected || DEFAULT_HUB_BASE_URL);
        }
        return DEFAULT_HUB_BASE_URL;
      })();
    }
    const pending = this.baseUrlPromise;
    try {
      const baseUrl = await pending;
      this.resolvedBaseUrl = baseUrl;
      return baseUrl;
    } catch (error) {
      if (this.baseUrlPromise === pending) {
        this.baseUrlPromise = null;
      }
      throw error;
    }
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const baseUrl = await this.getBaseUrl();
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const url = `${baseUrl}${path}`;
    const reqInit: RequestInit = {
      ...init,
      method: init.method ?? "GET",
      headers,
    };
    const response = this.fetchImpl
      ? await this.fetchImpl(url, reqInit)
      : await globalThis.fetch(url, reqInit);

    const rawText = await response.text();
    let parsed: unknown = undefined;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = rawText;
      }
    }

    if (!response.ok) {
      const message = extractErrorDetail(
        parsed,
        response.statusText || `Request failed with status ${response.status}`,
      );
      throw new ApiError(response.status, message, parsed);
    }

    return parsed as T;
  }

  getFeed(params?: CatalogQueryParams): Promise<FeedResponse> {
    return this.request<FeedResponse>(
      `/api/catalog/feed${buildCatalogQuery(params)}`,
    );
  }

  getSeriesArchive(
    params?: CatalogQueryParams,
  ): Promise<SeriesArchiveResponse> {
    return this.request<SeriesArchiveResponse>(
      `/api/catalog/series${buildCatalogQuery(params)}`,
    );
  }

  getSeriesDetail(
    id: string,
    spoilerShield: boolean,
    revealed = false,
  ): Promise<SeriesDetailResponse> {
    const qs = new URLSearchParams({
      spoiler_shield: String(spoilerShield),
      revealed: String(revealed),
    }).toString();
    return this.request<SeriesDetailResponse>(
      `/api/catalog/series/${encodeURIComponent(id)}?${qs}`,
    );
  }

  getMapDetail(
    id: string,
    spoilerShield: boolean,
    revealed = false,
  ): Promise<MapDetailResponse> {
    const qs = new URLSearchParams({
      spoiler_shield: String(spoilerShield),
      revealed: String(revealed),
    }).toString();
    return this.request<MapDetailResponse>(
      `/api/catalog/maps/${encodeURIComponent(id)}?${qs}`,
    );
  }

  saveProgress(
    mapId: string,
    pos: number,
    completed: boolean,
  ): Promise<WatchProgressRecord> {
    return this.request<WatchProgressRecord>(
      `/api/catalog/maps/${encodeURIComponent(mapId)}/progress`,
      {
        method: "PUT",
        body: JSON.stringify({
          position_sec: pos,
          completed,
        }),
      },
    );
  }

  deleteMap(mapId: string): Promise<DeleteMapResponse> {
    return this.request<DeleteMapResponse>(
      `/api/catalog/maps/${encodeURIComponent(mapId)}`,
      { method: "DELETE" },
    );
  }

  async getVideoUrl(
    mapId: string,
    variant: VideoVariant = "original",
  ): Promise<string> {
    const baseUrl = await this.getBaseUrl();
    return `${baseUrl}/api/media/${encodeURIComponent(mapId)}/video?variant=${encodeURIComponent(variant)}`;
  }

  async getThumbnailUrl(mapId: string): Promise<string> {
    const baseUrl = await this.getBaseUrl();
    return `${baseUrl}/api/media/${encodeURIComponent(mapId)}/thumbnail`;
  }

  searchVlr(q: string, spoilerShield?: boolean): Promise<VlrSearchResponse> {
    const search = new URLSearchParams({ q });
    if (spoilerShield !== undefined) {
      search.set("spoiler_shield", String(spoilerShield));
    }
    return this.request<VlrSearchResponse>(
      `/api/ingest/search?${search.toString()}`,
    );
  }

  previewVlr(
    vlrUrl: string,
    spoilerShield?: boolean,
  ): Promise<VlrPreviewResponse> {
    const body: { vlr_url: string; spoiler_shield?: boolean } = {
      vlr_url: vlrUrl,
    };
    if (spoilerShield !== undefined) {
      body.spoiler_shield = spoilerShield;
    }
    return this.request<VlrPreviewResponse>("/api/ingest/vlr/preview", {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  startBlindIngest(vlrUrl: string): Promise<BlindIngestResponse> {
    return this.request<BlindIngestResponse>("/api/ingest/vlr/blind-start", {
      method: "POST",
      body: JSON.stringify({ vlr_url: vlrUrl }),
    });
  }

  commitManualIngest(
    payload: CommitSeriesPayload,
  ): Promise<CommitSeriesResponse> {
    return this.request<CommitSeriesResponse>("/api/ingest/vlr/commit", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  importLocalVideo(payload: LocalImportPayload): Promise<LocalImportResponse> {
    return this.request<LocalImportResponse>("/api/ingest/local", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  getIngestJobs(spoilerShield?: boolean): Promise<IngestJobsResponse> {
    const qs =
      spoilerShield !== undefined
        ? `?spoiler_shield=${String(spoilerShield)}`
        : "";
    return this.request<IngestJobsResponse>(`/api/ingest/jobs${qs}`);
  }

  getSettings(): Promise<PublicSettings> {
    return this.request<PublicSettings>("/api/settings");
  }

  updateSettings(patch: SettingsPatchPayload): Promise<PublicSettings> {
    return this.request<PublicSettings>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
  }

  getPairInfo(): Promise<PairInfoResponse> {
    return this.request<PairInfoResponse>("/api/pair/info");
  }

  getHealth(): Promise<HealthResponse> {
    return this.request<HealthResponse>("/api/health");
  }
}
