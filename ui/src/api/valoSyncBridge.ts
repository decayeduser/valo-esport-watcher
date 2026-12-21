import { Capacitor, registerPlugin } from "@capacitor/core";

export interface ValoSyncDownloadItem {
  mapId: string;
  url: string;
  token: string;
  expectedSha256: string;
  fileSizeBytes?: number;
}

export interface ValoSyncThumbnailItem {
  mapId: string;
  url: string;
  token: string;
}

export interface SyncProgressEvent {
  mapId: string;
  bytesDownloaded: number;
  totalBytes: number;
  speedBps: number;
  status: "downloading" | "verifying" | "completed" | "failed" | "cancelled";
  error?: string;
}

export interface ValoSyncNativePlugin {
  readCatalog(): Promise<{ json: string | null }>;
  writeCatalog(options: { json: string }): Promise<void>;
  startSyncDownloads(options: {
    items: ValoSyncDownloadItem[];
    thumbnails?: ValoSyncThumbnailItem[];
    spoilerShield?: boolean;
  }): Promise<void>;
  cancelSync(): Promise<void>;
  deleteLocalVideo(options: {
    mapId: string;
    includeThumbnail?: boolean;
  }): Promise<{ deleted: boolean }>;
  listLocalMedia(): Promise<{
    videoIds: string[];
    thumbnailIds: string[];
    totalVideoBytes: number;
    totalThumbnailBytes: number;
  }>;
  getPlaybackUrl(options: { mapId: string }): Promise<{ url: string }>;
  getThumbnailUrl(options: { mapId: string }): Promise<{ url: string }>;
  setLandscapeLock(options: { locked: boolean }): Promise<void>;
  discoverHubs(options?: {
    timeoutMs?: number;
  }): Promise<{ hubs: Array<{ host: string; port: number; name: string }> }>;
  getAppVersion(): Promise<{ versionCode: number; versionName: string }>;
  openWifiSettings?(): Promise<{ opened: boolean }>;
  hubRequest?(options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }): Promise<{ status: number; statusText: string; body: string }>;
  downloadAndInstallApk(options: {
    url: string;
    token: string;
    expectedSha256: string;
  }): Promise<{ installedIntentLaunched: boolean }>;
  addListener(
    eventName: "syncProgress",
    listenerFunc: (event: SyncProgressEvent) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}

export const ValoSync = registerPlugin<ValoSyncNativePlugin>("ValoSync");

export function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform();
}
