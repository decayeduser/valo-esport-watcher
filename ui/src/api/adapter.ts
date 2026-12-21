import type {
  AppRuntime,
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

export interface PlatformAdapter {
  readonly runtime: AppRuntime;

  getFeed(params?: CatalogQueryParams): Promise<FeedResponse>;
  getSeriesArchive(params?: CatalogQueryParams): Promise<SeriesArchiveResponse>;
  getSeriesDetail(
    id: string,
    spoilerShield: boolean,
    revealed?: boolean,
  ): Promise<SeriesDetailResponse>;
  getMapDetail(
    id: string,
    spoilerShield: boolean,
    revealed?: boolean,
  ): Promise<MapDetailResponse>;
  saveProgress(
    mapId: string,
    pos: number,
    completed: boolean,
  ): Promise<WatchProgressRecord>;
  deleteMap(mapId: string): Promise<DeleteMapResponse>;
  getVideoUrl(mapId: string, variant?: VideoVariant): Promise<string>;
  getThumbnailUrl(mapId: string): Promise<string>;
  setLandscapeLock?(locked: boolean): Promise<void> | void;

  searchVlr(q: string, spoilerShield?: boolean): Promise<VlrSearchResponse>;
  previewVlr(
    vlrUrl: string,
    spoilerShield?: boolean,
  ): Promise<VlrPreviewResponse>;
  startBlindIngest(vlrUrl: string): Promise<BlindIngestResponse>;
  commitManualIngest(
    payload: CommitSeriesPayload,
  ): Promise<CommitSeriesResponse>;
  importLocalVideo(payload: LocalImportPayload): Promise<LocalImportResponse>;
  getIngestJobs(spoilerShield?: boolean): Promise<IngestJobsResponse>;

  getSettings(): Promise<PublicSettings>;
  updateSettings(patch: SettingsPatchPayload): Promise<PublicSettings>;
  getPairInfo(): Promise<PairInfoResponse>;
  getHealth(): Promise<HealthResponse>;
}
