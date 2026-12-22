import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { AdapterProvider } from "@/api/AdapterContext";
import { AndroidBridgeAdapter } from "@/api/androidAdapter";
import type {
  SyncProgressEvent,
  ValoSyncNativePlugin,
} from "@/api/valoSyncBridge";
import { SyncPage } from "@/pages/SyncPage";
import { useAppStore } from "@/store/useAppStore";
import type {
  MapVideoSummary,
  PlayerStatItem,
  SeriesSummary,
} from "@/types/models";

function makeSeries(overrides: Partial<SeriesSummary> = {}): SeriesSummary {
  return {
    id: "series-fnc-sen",
    vlr_match_id: "123456",
    vlr_url: "https://www.vlr.gg/123456/fnc-vs-sen",
    title: "Fnatic vs Sentinels",
    tournament: "VCT Masters Madrid",
    stage: "Grand Final",
    match_date: "2026-03-24",
    format: "BO3",
    team_a_name: "Fnatic",
    team_a_tag: "FNC",
    team_b_name: "Sentinels",
    team_b_tag: "SEN",
    team_a_series_score: 2,
    team_b_series_score: 1,
    veto_text: "FNC ban Icebox; SEN ban Ascent",
    created_at: "2026-12-20T18:00:00Z",
    updated_at: "2026-12-20T18:00:00Z",
    ...overrides,
  };
}

function makeMap(overrides: Partial<MapVideoSummary> = {}): MapVideoSummary {
  return {
    id: "261220194821",
    series_id: "series-fnc-sen",
    map_number: 1,
    map_name: "Lotus",
    title: "FNC vs SEN Map 1 Lotus",
    team_a_score: 13,
    team_b_score: 9,
    team_a_atk_score: 7,
    team_a_def_score: 6,
    team_b_atk_score: 5,
    team_b_def_score: 4,
    youtube_url: "https://youtube.com/watch?v=abc",
    youtube_video_id: "abc",
    youtube_section: null,
    duration_sec: 2700,
    pc_file_name: "261220194821_pc.mp4",
    pc_file_size: 1_500_000_000,
    pc_sha256: "pcsha1",
    mobile_file_name: "261220194821_mobile.mp4",
    mobile_file_size: 420_000_000,
    mobile_sha256: "mobsha1",
    thumbnail_file_name: "261220194821.jpg",
    status: "ready",
    error_message: null,
    created_at: "2026-12-20T18:05:00Z",
    updated_at: "2026-12-20T18:10:00Z",
    deleted_at: null,
    team_comps: {
      team_a: ["Raze", "Omen", "Fade", "Killjoy", "Viper"],
      team_b: ["Raze", "Omen", "Sova", "Cypher", "Harbor"],
    },
    watch_progress: null,
    ...overrides,
  };
}

function makeStats(): PlayerStatItem[] {
  return [
    {
      team_side: "A",
      slot_order: 1,
      player_name: "Derke",
      agent_name: "Raze",
      rating: 1.32,
      acs: 280,
      kills: 24,
      deaths: 14,
      assists: 6,
      kd_diff: 10,
      kast_pct: 79,
      adr: 185,
      hs_pct: 30,
      first_kills: 5,
      first_deaths: 2,
    },
    {
      team_side: "B",
      slot_order: 1,
      player_name: "TenZ",
      agent_name: "Omen",
      rating: 1.08,
      acs: 215,
      kills: 18,
      deaths: 17,
      assists: 9,
      kd_diff: 1,
      kast_pct: 72,
      adr: 142,
      hs_pct: 28,
      first_kills: 2,
      first_deaths: 3,
    },
  ];
}

function createFakePlugin(initial?: {
  catalogJson?: string | null;
  videoIds?: string[];
  thumbnailIds?: string[];
  totalVideoBytes?: number;
  totalThumbnailBytes?: number;
  versionCode?: number;
  versionName?: string;
}) {
  let catalogJson: string | null = initial?.catalogJson ?? null;
  const videoIds = new Set(initial?.videoIds ?? []);
  const thumbnailIds = new Set(initial?.thumbnailIds ?? []);
  const listeners = new Set<(event: SyncProgressEvent) => void>();

  const plugin: ValoSyncNativePlugin = {
    readCatalog: vi.fn(async () => ({ json: catalogJson })),
    writeCatalog: vi.fn(async ({ json }) => {
      catalogJson = json;
    }),
    startSyncDownloads: vi.fn(async () => {}),
    cancelSync: vi.fn(async () => {}),
    deleteLocalVideo: vi.fn(async ({ mapId }) => {
      const existed = videoIds.delete(mapId);
      return { deleted: existed };
    }),
    listLocalMedia: vi.fn(async () => ({
      videoIds: Array.from(videoIds),
      thumbnailIds: Array.from(thumbnailIds),
      totalVideoBytes: initial?.totalVideoBytes ?? 420_000_000,
      totalThumbnailBytes: initial?.totalThumbnailBytes ?? 1_500_000,
    })),
    getPlaybackUrl: vi.fn(async ({ mapId }) => ({
      url: `https://localhost/_capacitor_file_/videos/${mapId}.mp4`,
    })),
    getThumbnailUrl: vi.fn(async ({ mapId }) => ({
      url: `https://localhost/_capacitor_file_/thumbnails/${mapId}.jpg`,
    })),
    setLandscapeLock: vi.fn(async () => {}),
    discoverHubs: vi.fn(async () => ({
      hubs: [{ host: "192.168.1.44", port: 8742, name: "VALO-DESK" }],
    })),
    getAppVersion: vi.fn(async () => ({
      versionCode: initial?.versionCode ?? 10,
      versionName: initial?.versionName ?? "0.1.0",
    })),
    downloadAndInstallApk: vi.fn(async () => ({
      installedIntentLaunched: true,
    })),
    addListener: vi.fn(async (_eventName, listenerFunc) => {
      listeners.add(listenerFunc);
      return {
        remove: async () => {
          listeners.delete(listenerFunc);
        },
      };
    }),
  };

  return {
    plugin,
    getCatalog: () => (catalogJson ? JSON.parse(catalogJson) : null),
    emitProgress: (event: SyncProgressEvent) => {
      for (const listener of listeners) {
        listener(event);
      }
    },
    addLocalVideo: (id: string) => videoIds.add(id),
    removeLocalVideo: (id: string) => videoIds.delete(id),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("AndroidBridgeAdapter", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    useAppStore.setState({
      runtime: "android",
      spoilerShield: true,
      hasUserToggledSpoilerShield: false,
      revealedMapIds: {},
      filters: {
        q: "",
        mapName: "",
        agents: [],
        team: "",
        tournament: "",
        format: "",
        downloadedOnly: false,
      },
    });
  });

  it("keeps offloaded videos offloaded during subsequent Sync All New runs", async () => {
    const map1 = makeMap({ id: "261220194821", map_number: 1, map_name: "Lotus" });
    const map2 = makeMap({
      id: "261220194822",
      map_number: 2,
      map_name: "Bind",
      title: "FNC vs SEN Map 2 Bind",
      mobile_sha256: "mobsha2",
      thumbnail_file_name: "261220194822.jpg",
    });
    const series = makeSeries();

    const fake = createFakePlugin({
      videoIds: [map1.id, map2.id],
      thumbnailIds: [map1.id, map2.id],
    });

    const manifest = {
      generated_at: "2026-12-21T10:00:00Z",
      series: [series],
      map_videos: [map1, map2],
      player_stats: { [map1.id]: makeStats(), [map2.id]: makeStats() },
      deleted_ids: [],
      latest_apk: null,
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/health")) {
        return jsonResponse({ status: "ok", version: "0.1.0", hub_name: "VALO-DESK" });
      }
      if (url.endsWith("/api/sync/progress")) {
        return jsonResponse({ merged: [] });
      }
      if (url.includes("/api/sync/manifest")) {
        return jsonResponse(manifest);
      }
      return jsonResponse({ detail: "Not found" }, 404);
    });

    const adapter = new AndroidBridgeAdapter({
      plugin: fake.plugin,
      fetchImpl: fetchMock as typeof fetch,
    });

    await adapter.pairWithQr(
      JSON.stringify({
        host: "192.168.1.44",
        port: 8742,
        token: "secret-tok",
        name: "VALO-DESK",
      }),
    );

    // First sync populates catalog
    await adapter.syncNow({ mode: "all" });

    // Offload map 261220194821 -> deletes local file (keeps thumbnail), marks synced_offloaded
    await adapter.offloadLocalVideo("261220194821");
    expect(fake.plugin.deleteLocalVideo).toHaveBeenCalledWith({
      mapId: "261220194821",
      includeThumbnail: false,
    });
    const storedAfterOffload = fake.getCatalog();
    expect(storedAfterOffload.synced_offloaded).toContain("261220194821");
    expect(storedAfterOffload.map_videos["261220194821"]).toBeDefined();

    // Run Sync All New again with manifest still containing 261220194821
    vi.mocked(fake.plugin.startSyncDownloads).mockClear();
    const res = await adapter.syncNow({ mode: "all" });
    expect(res.queuedVideoIds).not.toContain("261220194821");
    expect(fake.plugin.startSyncDownloads).not.toHaveBeenCalled();

    // Explicit re-download clears synced_offloaded and queues it again
    await adapter.redownloadVideo("261220194821", { spoilerShield: true });
    const storedAfterRedownload = fake.getCatalog();
    expect(storedAfterRedownload.synced_offloaded).not.toContain("261220194821");
    expect(fake.plugin.startSyncDownloads).toHaveBeenCalledWith(
      expect.objectContaining({
        spoilerShield: true,
        items: [
          expect.objectContaining({
            mapId: "261220194821",
            url: "http://192.168.1.44:8742/api/media/261220194821/video?variant=original",
            token: "secret-tok",
            expectedSha256: "pcsha1",
          }),
        ],
      }),
    );
  });

  it("executes 6-step sync protocol, merges LWW progress, deletes tombstones, and selects quality variant", async () => {
    const mapKeep = makeMap({
      id: "261220194821",
      pc_file_name: "261220194821_pc.mp4",
      pc_sha256: "pcsha1",
      pc_file_size: 2_000_000_000,
      mobile_file_name: null,
      mobile_sha256: null,
      mobile_file_size: null,
    });
    const mapDeleted = makeMap({ id: "261220194899", map_number: 2 });
    const fake = createFakePlugin({
      videoIds: [mapDeleted.id],
      thumbnailIds: [],
    });

    const seenCalls: Array<{ url: string; token: string | null }> = [];
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        seenCalls.push({ url, token: headers.get("X-ValoUnivr-Token") });

        if (url.endsWith("/api/health")) {
          return jsonResponse({ status: "ok", version: "0.1.0", hub_name: "VALO-DESK" });
        }
        if (url.endsWith("/api/sync/progress")) {
          return jsonResponse({
            merged: [
              {
                map_video_id: "261220194821",
                position_sec: 900,
                completed: false,
                updated_at: "2099-01-01T00:00:00Z",
              },
            ],
          });
        }
        if (url.includes("/api/sync/manifest")) {
          return jsonResponse({
            generated_at: "2026-12-21T12:01:00Z",
            series: [makeSeries()],
            map_videos: [mapKeep],
            player_stats: { [mapKeep.id]: makeStats() },
            deleted_ids: ["261220194899"],
            latest_apk: {
              version_code: 12,
              version_name: "0.2.0",
              file_name: "valo-univr-0.2.0.apk",
              sha256: "apksha12",
              release_notes: "Offline sync fixes",
              file_size: 25_000_000,
            },
          });
        }
        return jsonResponse({}, 404);
      },
    );

    const fetchWithPin = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/pair/pin")) {
          return jsonResponse({ token: "pin-token", hub_name: "VALO-DESK" });
        }
        if (url.endsWith("/api/app/apk/latest")) {
          return jsonResponse({
            version_code: 12,
            version_name: "0.2.0",
            file_name: "valo-univr-0.2.0.apk",
            sha256: "apksha12",
            release_notes: "Offline sync fixes",
            file_size: 25_000_000,
          });
        }
        return fetchMock(input, init);
      },
    );
    const pairedAdapter = new AndroidBridgeAdapter({
      plugin: fake.plugin,
      fetchImpl: fetchWithPin as typeof fetch,
    });

    const pairing = await pairedAdapter.pairWithPin("192.168.1.44", 8742, "654321");
    expect(pairing.token).toBe("pin-token");

    await pairedAdapter.saveProgress("261220194821", 120, false);
    seenCalls.length = 0;

    const result = await pairedAdapter.syncNow({
      mode: "all",
      quality: "720p_mobile",
    });

    expect(seenCalls.map((c) => new URL(c.url).pathname)).toEqual([
      "/api/health",
      "/api/sync/progress",
      "/api/sync/manifest",
    ]);
    expect(seenCalls[1].token).toBe("pin-token");
    expect(seenCalls[2].token).toBe("pin-token");

    // Tombstone deleted including thumbnail
    expect(fake.plugin.deleteLocalVideo).toHaveBeenCalledWith({
      mapId: "261220194899",
      includeThumbnail: true,
    });
    expect(result.deletedIds).toEqual(["261220194899"]);

    // Merged watch progress persisted
    expect(fake.getCatalog().watch_progress["261220194821"].position_sec).toBe(900);

    // Falls back to pc sha256/size when mobile_file_name is absent
    expect(fake.plugin.startSyncDownloads).toHaveBeenCalledWith({
      spoilerShield: true,
      items: [
        {
          mapId: "261220194821",
          url: "http://192.168.1.44:8742/api/media/261220194821/video?variant=mobile",
          token: "pin-token",
          expectedSha256: "pcsha1",
          fileSizeBytes: 2_000_000_000,
        },
      ],
      thumbnails: [
        {
          mapId: "261220194821",
          url: "http://192.168.1.44:8742/api/media/261220194821/thumbnail",
          token: "pin-token",
        },
      ],
    });

    // Latest APK cached
    const apkCheck = await pairedAdapter.checkApkUpdate();
    expect(apkCheck.updateAvailable).toBe(true);
    expect(apkCheck.latestApk?.version_name).toBe("0.2.0");

    await pairedAdapter.installApkUpdate();
    expect(fake.plugin.downloadAndInstallApk).toHaveBeenCalledWith({
      url: "http://192.168.1.44:8742/api/app/apk/download",
      token: "pin-token",
      expectedSha256: "apksha12",
    });
  });

  it("clears offloaded flag when a map's series is explicitly selected in Pick Series sync", async () => {
    const map1 = makeMap({ id: "261220194821", map_number: 1 });
    const fake = createFakePlugin({ videoIds: [], thumbnailIds: [map1.id] });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/health")) return jsonResponse({ status: "ok", version: "0.1.0", hub_name: "PC" });
      if (url.endsWith("/api/sync/progress")) return jsonResponse({ merged: [] });
      if (url.includes("/api/sync/manifest")) {
        return jsonResponse({
          generated_at: "2026-12-21T12:00:00Z",
          series: [makeSeries()],
          map_videos: [map1],
          player_stats: { [map1.id]: makeStats() },
          deleted_ids: [],
          latest_apk: null,
        });
      }
      return jsonResponse({}, 404);
    });

    const adapter = new AndroidBridgeAdapter({
      plugin: fake.plugin,
      fetchImpl: fetchMock as typeof fetch,
    });
    await adapter.pairWithQr(
      JSON.stringify({ host: "10.0.0.5", port: 8742, token: "t1", name: "PC" }),
    );
    await adapter.syncNow({ mode: "all" });
    await adapter.offloadLocalVideo("261220194821");

    vi.mocked(fake.plugin.startSyncDownloads).mockClear();
    const res = await adapter.syncNow({
      mode: "selected",
      selectedSeriesIds: ["series-fnc-sen"],
      quality: "original",
    });
    expect(res.queuedVideoIds).toEqual(["261220194821"]);
    expect(fake.getCatalog().synced_offloaded).toEqual([]);
    expect(fake.plugin.startSyncDownloads).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [
          expect.objectContaining({
            mapId: "261220194821",
            url: "http://10.0.0.5:8742/api/media/261220194821/video?variant=original",
            expectedSha256: "pcsha1",
          }),
        ],
      }),
    );
  });

  it("serves offline feed with downloadedOnly and masks spoilers in series and map details", async () => {
    const map1 = makeMap({ id: "261220194821", map_number: 1, map_name: "Lotus" });
    const map2 = makeMap({
      id: "261220194822",
      map_number: 2,
      map_name: "Bind",
      title: "FNC vs SEN Map 2 Bind",
    });
    const map3 = makeMap({
      id: "261220194823",
      map_number: 3,
      map_name: "Haven",
      title: "FNC vs SEN Map 3 Haven",
    });
    const initialCatalog = {
      version: 1,
      last_sync_at: "2026-12-21T08:00:00Z",
      pairing: { host: "192.168.1.44", port: 8742, token: "tok", hub_name: "PC" },
      settings: {
        mobile_quality: "720p_mobile",
        pc_max_height: "1080",
        spoiler_shield_default: true,
        hide_duration_in_spoiler: true,
        hub_port: 8742,
      },
      series: { "series-fnc-sen": makeSeries() },
      map_videos: {
        [map1.id]: map1,
        [map2.id]: map2,
        [map3.id]: map3,
      },
      player_stats: {
        [map1.id]: makeStats(),
        [map2.id]: makeStats(),
        [map3.id]: makeStats(),
      },
      watch_progress: {},
      synced_offloaded: [],
      latest_apk: null,
    };

    const fake = createFakePlugin({
      catalogJson: JSON.stringify(initialCatalog),
      videoIds: [map1.id],
      thumbnailIds: [map1.id],
    });
    const adapter = new AndroidBridgeAdapter({
      plugin: fake.plugin,
      fetchImpl: vi.fn(async () => {
        throw new Error("Offline");
      }) as typeof fetch,
    });

    // downloadedOnly filters maps feed to only map1
    const mapsFeed = await adapter.getFeed({
      spoilerShield: false,
      downloadedOnly: true,
    });
    expect(mapsFeed.mode).toBe("maps");
    expect(mapsFeed.items.map((m) => m.id)).toEqual([map1.id]);

    // Series detail under spoiler shield hides decider map 3 and masks scores
    const detail = await adapter.getSeriesDetail("series-fnc-sen", true);
    expect(detail.stats_masked).toBe(true);
    expect(detail.series.score_hidden).toBe(true);
    expect(detail.series.team_a_series_score).toBeUndefined();
    expect(detail.slots).toHaveLength(3);
    expect(detail.slots[2].spoiler_protected).toBe(true);
    expect(detail.slots[2].map_name).toBeNull();
    expect(detail.maps.map((m) => m.id)).toEqual([map1.id, map2.id]);

    // Hidden decider map name must not match under spoiler shield
    const hiddenFilterFeed = await adapter.getFeed({
      spoilerShield: true,
      mapName: "Haven",
    });
    expect(hiddenFilterFeed.items).toHaveLength(0);

    // Completing Maps 1 & 2 unlocks Map 3 and sets resume_map_id to Map 3
    await adapter.saveProgress(map1.id, 2700, true);
    await adapter.saveProgress(map2.id, 2700, true);
    const unlockedFeed = await adapter.getFeed({ spoilerShield: true });
    expect(unlockedFeed.mode).toBe("series");
    if (unlockedFeed.mode === "series") {
      expect(unlockedFeed.items[0].resume_map_id).toBe(map3.id);
    }

    // Map detail masks scores and player stats under shield
    const mapDetail = await adapter.getMapDetail(map1.id, true);
    expect(mapDetail.stats_masked).toBe(true);
    expect(mapDetail.map_video.team_a_score).toBeNull();
    expect(mapDetail.map_video.duration_sec).toBeNull();
    expect(mapDetail.player_stats).toBeNull();

    // Playback, thumbnail, and landscape lock delegate to plugin
    expect(await adapter.getVideoUrl(map1.id)).toContain(map1.id);
    expect(await adapter.getThumbnailUrl(map1.id)).toContain(map1.id);
    await adapter.setLandscapeLock(true);
    expect(fake.plugin.setLandscapeLock).toHaveBeenCalledWith({ locked: true });
  });

  it("preserves concurrent saveProgress edits made while syncNow is awaiting network", async () => {
    const map1 = makeMap({ id: "261220194821", map_number: 1 });
    const fake = createFakePlugin({ videoIds: [map1.id], thumbnailIds: [map1.id] });

    let releaseManifest!: () => void;
    const manifestGate = new Promise<void>((resolve) => {
      releaseManifest = resolve;
    });
    let manifestStarted!: () => void;
    const manifestStartedPromise = new Promise<void>((resolve) => {
      manifestStarted = resolve;
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/health")) {
        return jsonResponse({ status: "ok", version: "0.1.0", hub_name: "VALO-DESK" });
      }
      if (url.endsWith("/api/sync/progress")) {
        return jsonResponse({
          merged: [
            {
              map_video_id: "261220194821",
              position_sec: 50,
              completed: false,
              updated_at: "2020-01-01T00:00:00Z",
            },
          ],
        });
      }
      if (url.includes("/api/sync/manifest")) {
        manifestStarted();
        await manifestGate;
        return jsonResponse({
          generated_at: "2026-12-21T16:00:00Z",
          series: [makeSeries()],
          map_videos: [map1],
          player_stats: { [map1.id]: makeStats() },
          deleted_ids: [],
          latest_apk: null,
        });
      }
      return jsonResponse({}, 404);
    });

    const adapter = new AndroidBridgeAdapter({
      plugin: fake.plugin,
      fetchImpl: fetchMock as typeof fetch,
    });
    await adapter.pairWithQr(
      JSON.stringify({ host: "192.168.1.44", port: 8742, token: "tok", name: "VALO-DESK" }),
    );

    const syncPromise = adapter.syncNow({ mode: "all" });
    await manifestStartedPromise;

    await adapter.saveProgress("261220194821", 640, false);
    await adapter.saveProgress("261220194822", 180, true);
    releaseManifest();

    await syncPromise;
    const stored = fake.getCatalog();
    expect(stored.watch_progress["261220194821"].position_sec).toBe(640);
    expect(stored.watch_progress["261220194822"].position_sec).toBe(180);
    expect(stored.watch_progress["261220194822"].completed).toBe(true);
  });

  it("keeps mapId in synced_offloaded when redownloadVideo queueing fails", async () => {
    const map1 = makeMap({ id: "261220194821", map_number: 1 });
    const initialCatalog = {
      version: 2,
      last_sync_at: "2026-12-21T08:00:00Z",
      pairing: {
        base_url: "http://192.168.1.44:8742",
        host: "192.168.1.44",
        port: 8742,
        token: "tok",
        hub_name: "VALO-DESK",
      },
      settings: {
        mobile_quality: "720p_mobile",
        pc_max_height: "1080",
        spoiler_shield_default: true,
        hide_duration_in_spoiler: true,
        hub_port: 8742,
      },
      series: { "series-fnc-sen": makeSeries() },
      map_videos: { [map1.id]: map1 },
      player_stats: {},
      watch_progress: {},
      synced_offloaded: [map1.id],
      latest_apk: null,
    };

    const fake = createFakePlugin({
      catalogJson: JSON.stringify(initialCatalog),
      videoIds: [],
      thumbnailIds: [map1.id],
    });
    vi.mocked(fake.plugin.startSyncDownloads).mockRejectedValueOnce(
      new Error("Service unavailable"),
    );

    const adapter = new AndroidBridgeAdapter({ plugin: fake.plugin });
    await expect(adapter.redownloadVideo(map1.id)).rejects.toThrow(
      "Service unavailable",
    );
    expect(fake.getCatalog().synced_offloaded).toContain(map1.id);
  });

  it("invokes custom fetchImpl with globalThis receiver", async () => {
    const fake = createFakePlugin({
      catalogJson: JSON.stringify({
        version: 1,
        last_sync_at: null,
        pairing: { host: "192.168.1.44", port: 8742, token: "tok", hub_name: "VALO-DESK" },
        settings: {
          mobile_quality: "720p_mobile",
          pc_max_height: "1080",
          spoiler_shield_default: true,
          hide_duration_in_spoiler: true,
          hub_port: 8742,
        },
        series: {},
        map_videos: {},
        player_stats: {},
        watch_progress: {},
        synced_offloaded: [],
        latest_apk: null,
      }),
    });

    const strictFetch = function (
      this: unknown,
      input: RequestInfo | URL,
    ): Promise<Response> {
      if (this !== globalThis) {
        return Promise.reject(new TypeError("Illegal invocation"));
      }
      if (String(input).endsWith("/api/health")) {
        return Promise.resolve(
          jsonResponse({ status: "ok", version: "0.1.0", hub_name: "VALO-DESK" }),
        );
      }
      return Promise.resolve(jsonResponse({}, 404));
    };

    const adapter = new AndroidBridgeAdapter({
      plugin: fake.plugin,
      fetchImpl: strictFetch as typeof fetch,
    });
    const health = await adapter.getHealth();
    expect(health.status).toBe("ok");
  });
});

describe("SyncPage", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    useAppStore.setState({
      runtime: "android",
      spoilerShield: true,
      hasUserToggledSpoilerShield: false,
      revealedMapIds: {},
      filters: {
        q: "",
        mapName: "",
        agents: [],
        team: "",
        tournament: "",
        format: "",
        downloadedOnly: false,
      },
    });
  });

  function renderSyncPage(adapter: AndroidBridgeAdapter) {
    return render(
      <AdapterProvider adapter={adapter}>
        <MemoryRouter>
          <SyncPage />
        </MemoryRouter>
      </AdapterProvider>,
    );
  }

  it("limits selective sync UI to Pick Series without map counts when Spoiler Shield is ON", async () => {
    const map1 = makeMap({ id: "261220194821", map_number: 1, map_name: "Lotus" });
    const map2 = makeMap({
      id: "261220194822",
      map_number: 2,
      map_name: "Bind",
      title: "FNC vs SEN Map 2 Bind",
      mobile_file_size: 380_000_000,
    });
    const map3 = makeMap({
      id: "261220194823",
      map_number: 3,
      map_name: "Haven",
      title: "FNC vs SEN Map 3 Haven",
      mobile_file_size: 410_000_000,
    });

    const initialCatalog = {
      version: 2,
      last_sync_at: "2026-12-21T08:00:00Z",
      pairing: {
        base_url: "http://192.168.1.44:8742",
        host: "192.168.1.44",
        port: 8742,
        token: "tok",
        hub_name: "VALO-DESK",
      },
      settings: {
        mobile_quality: "720p_mobile",
        pc_max_height: "1080",
        spoiler_shield_default: true,
        hide_duration_in_spoiler: true,
        hub_port: 8742,
      },
      series: { "series-fnc-sen": makeSeries() },
      map_videos: {
        [map1.id]: map1,
        [map2.id]: map2,
        [map3.id]: map3,
      },
      player_stats: {},
      watch_progress: {},
      synced_offloaded: [map2.id],
      latest_apk: {
        version_code: 12,
        version_name: "0.2.0",
        file_name: "valo-univr-0.2.0.apk",
        sha256: "apksha12",
        release_notes: "Faster LAN sync",
        file_size: 25_000_000,
      },
    };

    const fake = createFakePlugin({
      catalogJson: JSON.stringify(initialCatalog),
      videoIds: [map1.id],
      thumbnailIds: [map1.id],
      totalVideoBytes: 420_000_000,
      totalThumbnailBytes: 1_500_000,
    });
    const adapter = new AndroidBridgeAdapter({
      plugin: fake.plugin,
      fetchImpl: vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/api/app/apk/latest")) {
          return jsonResponse(initialCatalog.latest_apk);
        }
        return jsonResponse({ status: "ok", version: "0.1.0", hub_name: "VALO-DESK" });
      }) as typeof fetch,
    });

    const user = userEvent.setup();
    renderSyncPage(adapter);

    // Wait for initial load
    await waitFor(() => {
      expect(screen.getAllByText("Fnatic vs Sentinels").length).toBeGreaterThanOrEqual(1);
    });

    const selectiveSection = screen.getByRole("region", { name: /sync controls/i });
    expect(within(selectiveSection).getByRole("button", { name: /pick series/i })).toBeInTheDocument();
    expect(within(selectiveSection).queryByRole("button", { name: /pick maps/i })).not.toBeInTheDocument();

    // Zero map count text and zero scores leaked under Spoiler Shield ON
    expect(selectiveSection.textContent).not.toMatch(/\b\d+\s*maps?\b/i);
    expect(selectiveSection.textContent).not.toMatch(/\b\d+\s*ready\b/i);
    expect(selectiveSection.textContent).not.toMatch(/2\s*[-:]\s*1/);
    expect(selectiveSection.textContent).not.toContain("261220194823");

    // Toggle Spoiler Shield OFF -> shows Pick Maps with individual map checkboxes & file sizes
    useAppStore.getState().setSpoilerShield(false);
    const pickMapsBtn = await within(selectiveSection).findByRole("button", {
      name: /pick maps/i,
    });
    await user.click(pickMapsBtn);

    expect(within(selectiveSection).getByText("261220194821")).toBeInTheDocument();
    expect(within(selectiveSection).getByText("261220194822")).toBeInTheDocument();
    expect(within(selectiveSection).getByText("261220194823")).toBeInTheDocument();
    expect(within(selectiveSection).getByText(/400\.5\s*MB|420\.0\s*MB/i)).toBeInTheDocument();

    // APK Update button triggers installApkUpdate
    const updateBtn = screen.getByRole("button", { name: /update app/i });
    await user.click(updateBtn);
    await waitFor(() => {
      expect(fake.plugin.downloadAndInstallApk).toHaveBeenCalledWith({
        url: "http://192.168.1.44:8742/api/app/apk/download",
        token: "tok",
        expectedSha256: "apksha12",
      });
    });
  });

  it("supports pairing discovery, QR paste, manual PIN, live progress cancel, and no exclamation marks in copy", async () => {
    const fake = createFakePlugin();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/pair/pin")) {
        return jsonResponse({ token: "pin-tok", hub_name: "VALO-DESK" });
      }
      if (url.endsWith("/api/health")) {
        return jsonResponse({ status: "ok", version: "0.1.0", hub_name: "VALO-DESK" });
      }
      return jsonResponse({}, 404);
    });
    const adapter = new AndroidBridgeAdapter({
      plugin: fake.plugin,
      fetchImpl: fetchMock as typeof fetch,
    });

    const user = userEvent.setup();
    const { container } = renderSyncPage(adapter);

    await waitFor(() => {
      expect(screen.getByText(/unpaired/i)).toBeInTheDocument();
    });

    // Discover PCs fills Server URL form on click
    await user.click(screen.getByRole("button", { name: /discover pcs/i }));
    const foundHub = await screen.findByRole("button", { name: /VALO-DESK/i });
    await user.click(foundHub);

    expect(screen.getByLabelText(/server url/i)).toHaveValue(
      "http://192.168.1.44:8742",
    );
    await user.type(screen.getByLabelText(/6-digit pin/i), "123456");
    await user.click(screen.getByRole("button", { name: /pair with pin/i }));

    await waitFor(() => {
      expect(screen.getByText(/connected/i)).toBeInTheDocument();
    });

    // Live progress event displays cancel button
    fake.emitProgress({
      mapId: "261220194821",
      bytesDownloaded: 100_000_000,
      totalBytes: 400_000_000,
      speedBps: 20_000_000,
      status: "downloading",
    });

    const cancelBtn = await screen.findByRole("button", { name: /cancel sync/i });
    await user.click(cancelBtn);
    expect(fake.plugin.cancelSync).toHaveBeenCalled();

    // Brand voice: zero exclamation points anywhere in visible text
    expect(container.textContent).not.toContain("!");
  });

  it("aggregates active transfer queue without map IDs or counts when Spoiler Shield is ON", async () => {
    const fake = createFakePlugin({
      catalogJson: JSON.stringify({
        version: 1,
        last_sync_at: "2026-12-21T08:00:00Z",
        pairing: { host: "192.168.1.44", port: 8742, token: "tok", hub_name: "VALO-DESK" },
        settings: {
          mobile_quality: "720p_mobile",
          pc_max_height: "1080",
          spoiler_shield_default: true,
          hide_duration_in_spoiler: true,
          hub_port: 8742,
        },
        series: { "series-fnc-sen": makeSeries() },
        map_videos: {},
        player_stats: {},
        watch_progress: {},
        synced_offloaded: [],
        latest_apk: null,
      }),
    });

    const adapter = new AndroidBridgeAdapter({
      plugin: fake.plugin,
      fetchImpl: vi.fn(async () =>
        jsonResponse({ status: "ok", version: "0.1.0", hub_name: "VALO-DESK" }),
      ) as typeof fetch,
    });

    renderSyncPage(adapter);
    await waitFor(() => {
      expect(fake.plugin.addListener).toHaveBeenCalled();
    });

    fake.emitProgress({
      mapId: "261220194821",
      bytesDownloaded: 100_000_000,
      totalBytes: 200_000_000,
      speedBps: 10_000_000,
      status: "downloading",
    });
    fake.emitProgress({
      mapId: "261220194822",
      bytesDownloaded: 200_000_000,
      totalBytes: 200_000_000,
      speedBps: 0,
      status: "completed",
    });
    fake.emitProgress({
      mapId: "261220194823",
      bytesDownloaded: 50_000_000,
      totalBytes: 200_000_000,
      speedBps: 15_000_000,
      status: "downloading",
    });

    const selectiveSection = screen.getByRole("region", { name: /sync controls/i });
    await within(selectiveSection).findByText(/batch transfer/i);

    expect(selectiveSection.textContent).not.toContain("261220194821");
    expect(selectiveSection.textContent).not.toContain("261220194822");
    expect(selectiveSection.textContent).not.toContain("261220194823");
    expect(selectiveSection.textContent).not.toMatch(/\b3\s*(?:maps?|files?|videos?|items?)\b/i);
    expect(within(selectiveSection).getByText("58%")).toBeInTheDocument();

    // Toggling Spoiler Shield OFF reveals individual map rows
    useAppStore.getState().setSpoilerShield(false);
    expect(await within(selectiveSection).findByText("261220194821")).toBeInTheDocument();
    expect(within(selectiveSection).getByText("261220194822")).toBeInTheDocument();
    expect(within(selectiveSection).getByText("261220194823")).toBeInTheDocument();
  });

  it("shows unknown-apps Settings guidance when APK installer intent is not launched", async () => {
    const fake = createFakePlugin({
      catalogJson: JSON.stringify({
        version: 1,
        last_sync_at: "2026-12-21T08:00:00Z",
        pairing: { host: "192.168.1.44", port: 8742, token: "tok", hub_name: "VALO-DESK" },
        settings: {
          mobile_quality: "720p_mobile",
          pc_max_height: "1080",
          spoiler_shield_default: true,
          hide_duration_in_spoiler: true,
          hub_port: 8742,
        },
        series: {},
        map_videos: {},
        player_stats: {},
        watch_progress: {},
        synced_offloaded: [],
        latest_apk: {
          version_code: 12,
          version_name: "0.2.0",
          file_name: "valo-univr-0.2.0.apk",
          sha256: "apksha12",
          release_notes: "Update notes",
          file_size: 25_000_000,
        },
      }),
    });
    vi.mocked(fake.plugin.downloadAndInstallApk).mockResolvedValueOnce({
      installedIntentLaunched: false,
    });
    const adapter = new AndroidBridgeAdapter({
      plugin: fake.plugin,
      fetchImpl: vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/api/app/apk/latest")) {
          return jsonResponse({
            version_code: 12,
            version_name: "0.2.0",
            file_name: "valo-univr-0.2.0.apk",
            sha256: "apksha12",
            release_notes: "Update notes",
            file_size: 25_000_000,
          });
        }
        return jsonResponse({ status: "ok", version: "0.1.0", hub_name: "VALO-DESK" });
      }) as typeof fetch,
    });

    const user = userEvent.setup();
    renderSyncPage(adapter);
    const updateBtn = await screen.findByRole("button", { name: /update app/i });
    await waitFor(() => expect(updateBtn).not.toBeDisabled());
    await user.click(updateBtn);

    expect(
      await screen.findByText(
        "APK verified. Enable Install unknown apps for Valo Univr in Android Settings, then tap Update App again.",
      ),
    ).toBeVisible();
  });

  it("prompts to change pairing or Wi-Fi settings when SyncPage hits Failed to fetch", async () => {
    const fake = createFakePlugin({
      catalogJson: JSON.stringify({
        version: 1,
        last_sync_at: null,
        pairing: { host: "192.168.1.44", port: 8742, token: "tok", hub_name: "VALO-DESK" },
        settings: {
          mobile_quality: "720p_mobile",
          pc_max_height: "1080",
          spoiler_shield_default: true,
          hide_duration_in_spoiler: true,
          hub_port: 8742,
        },
        series: {},
        map_videos: {},
        player_stats: {},
        watch_progress: {},
        synced_offloaded: [],
        latest_apk: null,
      }),
    });
    const openWifiSettings = vi.fn(async () => ({ opened: true }));
    fake.plugin.openWifiSettings = openWifiSettings;

    const adapter = new AndroidBridgeAdapter({
      plugin: fake.plugin,
      fetchImpl: vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }) as typeof fetch,
    });

    const user = userEvent.setup();
    const { container } = renderSyncPage(adapter);

    const syncAllBtn = await screen.findByRole("button", { name: /sync all new/i });
    await user.click(syncAllBtn);

    expect(await screen.findByText(/cannot reach pc hub/i)).toBeVisible();
    const changePairingBtn = screen.getByRole("button", {
      name: /change pairing settings/i,
    });
    const wifiSettingsBtn = screen.getByRole("button", {
      name: /open wi-fi settings/i,
    });

    await user.click(changePairingBtn);
    const serverUrlInput = screen.getByLabelText(/server url/i);
    expect(serverUrlInput).toHaveValue("http://192.168.1.44:8742");
    expect(serverUrlInput).toHaveFocus();

    await user.click(wifiSettingsBtn);
    expect(openWifiSettings).toHaveBeenCalledTimes(1);

    expect(container.textContent ?? "").not.toContain("!");
  });

  it("uses native plugin.hubRequest when available and replaces raw abort errors with actionable timeout text", async () => {
    const fake = createFakePlugin({
      catalogJson: JSON.stringify({
        version: 1,
        last_sync_at: null,
        pairing: { host: "192.168.1.147", port: 8742, token: "tok", hub_name: "VALO-DESK" },
        settings: {
          mobile_quality: "720p_mobile",
          pc_max_height: "1080",
          spoiler_shield_default: true,
          hide_duration_in_spoiler: true,
          hub_port: 8742,
        },
        series: {},
        map_videos: {},
        player_stats: {},
        watch_progress: {},
        synced_offloaded: [],
        latest_apk: null,
      }),
    });
    const hubRequest = vi.fn(async () => ({
      status: 200,
      statusText: "OK",
      body: JSON.stringify({
        status: "ok",
        version: "0.1.0",
        hub_name: "VALO-DESK",
        yt_dlp_version: null,
        ffmpeg_version: null,
      }),
    }));
    fake.plugin.hubRequest = hubRequest;

    const nativeAdapter = new AndroidBridgeAdapter({ plugin: fake.plugin });
    const health = await nativeAdapter.getHealth();
    expect(health.hub_name).toBe("VALO-DESK");
    expect(hubRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "http://192.168.1.147:8742/api/health",
        method: "GET",
      }),
    );

    // Fallback fetch abort must never expose raw "signal is aborted without reason"
    const abortingAdapter = new AndroidBridgeAdapter({
      plugin: createFakePlugin({
        catalogJson: JSON.stringify({
          version: 1,
          last_sync_at: null,
          pairing: { host: "192.168.1.147", port: 8742, token: "tok", hub_name: "VALO-DESK" },
          settings: {
            mobile_quality: "720p_mobile",
            pc_max_height: "1080",
            spoiler_shield_default: true,
            hide_duration_in_spoiler: true,
            hub_port: 8742,
          },
          series: {},
          map_videos: {},
          player_stats: {},
          watch_progress: {},
          synced_offloaded: [],
          latest_apk: null,
        }),
      }).plugin,
      fetchImpl: vi.fn(async () => {
        const err = new Error("signal is aborted without reason");
        err.name = "AbortError";
        throw err;
      }) as typeof fetch,
    });

    await expect(abortingAdapter.getHealth()).rejects.toThrow(
      /timed out connecting to http:\/\/192\.168\.1\.147:8742/i,
    );
  });

  it("pairs via HTTPS Tailscale base_url in QR or URL+PIN and persists v2 catalog", async () => {
    const fake = createFakePlugin();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://valo-pi.tail123.ts.net/api/pair/pin") {
        return jsonResponse({ token: "ts-pin-tok", hub_name: "valo-pi5" });
      }
      if (url === "https://valo-pi.tail123.ts.net/api/health") {
        return jsonResponse({
          status: "ok",
          version: "0.2.0",
          hub_name: "valo-pi5",
        });
      }
      return jsonResponse({}, 404);
    });
    const adapter = new AndroidBridgeAdapter({
      plugin: fake.plugin,
      fetchImpl: fetchMock as typeof fetch,
    });

    const qrPaired = await adapter.pairWithQr(
      JSON.stringify({
        base_url: "https://valo-pi.tail123.ts.net",
        token: "qr-tok",
        name: "pi5",
      }),
    );
    expect(qrPaired.baseUrl).toBe("https://valo-pi.tail123.ts.net");
    expect(fake.getCatalog().version).toBe(2);
    expect(fake.getCatalog().pairing.base_url).toBe(
      "https://valo-pi.tail123.ts.net",
    );

    const pinPaired = await adapter.pairWithUrlAndPin(
      "https://valo-pi.tail123.ts.net/",
      "123456",
    );
    expect(pinPaired.baseUrl).toBe("https://valo-pi.tail123.ts.net");
    expect(pinPaired.token).toBe("ts-pin-tok");
    expect(pinPaired.hubName).toBe("valo-pi5");

    // Bare *.ts.net hostname without scheme defaults to https:// (port 443), not http://:8742
    const barePaired = await adapter.pairWithUrlAndPin(
      "valo-pi.tail123.ts.net",
      "123456",
    );
    expect(barePaired.baseUrl).toBe("https://valo-pi.tail123.ts.net");
    expect(barePaired.port).toBe(443);

    const health = await adapter.getHealth();
    expect(health.hub_name).toBe("valo-pi5");
  });

  it("migrates legacy v1 catalog to v2 once, flipping mobile_quality to original while honoring later toggles", async () => {
    const v1Catalog = {
      version: 1,
      last_sync_at: "2026-12-21T08:00:00Z",
      pairing: {
        host: "192.168.1.44",
        port: 8742,
        token: "legacy-tok",
        hub_name: "VALO-DESK",
      },
      settings: {
        mobile_quality: "720p_mobile",
        pc_max_height: "1080",
        spoiler_shield_default: true,
        hide_duration_in_spoiler: true,
        hub_port: 8742,
      },
      series: {},
      map_videos: {},
      player_stats: {},
      watch_progress: {},
      synced_offloaded: [],
      latest_apk: null,
    };

    const fake = createFakePlugin({ catalogJson: JSON.stringify(v1Catalog) });
    const adapter = new AndroidBridgeAdapter({ plugin: fake.plugin });

    const snap = await adapter.getLocalCatalogSnapshot();
    expect(snap.settings.mobile_quality).toBe("original");
    expect(snap.pairing?.baseUrl).toBe("http://192.168.1.44:8742");
    expect(snap.pairing?.token).toBe("legacy-tok");

    // Persisted catalog must now be version 2
    expect(fake.getCatalog().version).toBe(2);
    expect(fake.getCatalog().settings.mobile_quality).toBe("original");

    // Subsequent explicit toggle back to 720p_mobile must be preserved
    await adapter.updateSettings({ mobile_quality: "720p_mobile" });
    const snapAfterToggle = await adapter.getLocalCatalogSnapshot();
    expect(snapAfterToggle.settings.mobile_quality).toBe("720p_mobile");
    expect(fake.getCatalog().version).toBe(2);
  });

  it("pairs over Tailscale HTTPS URL from SyncPage Server URL input with zero exclamation marks", async () => {
    const fake = createFakePlugin();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://valo-pi.tail123.ts.net/api/pair/pin") {
        return jsonResponse({ token: "ts-tok", hub_name: "valo-pi5" });
      }
      if (url === "https://valo-pi.tail123.ts.net/api/health") {
        return jsonResponse({
          status: "ok",
          version: "0.2.0",
          hub_name: "valo-pi5",
        });
      }
      return jsonResponse({}, 404);
    });
    const adapter = new AndroidBridgeAdapter({
      plugin: fake.plugin,
      fetchImpl: fetchMock as typeof fetch,
    });

    const user = userEvent.setup();
    const { container } = renderSyncPage(adapter);

    await waitFor(() => {
      expect(screen.getByText(/unpaired/i)).toBeInTheDocument();
    });

    const urlInput = screen.getByLabelText(/server url/i);
    await user.clear(urlInput);
    await user.type(urlInput, "https://valo-pi.tail123.ts.net");
    await user.type(screen.getByLabelText(/6-digit pin/i), "482910");
    await user.click(screen.getByRole("button", { name: /pair with pin/i }));

    await waitFor(() => {
      expect(screen.getByText(/connected/i)).toBeInTheDocument();
    });
    expect(screen.getByText("https://valo-pi.tail123.ts.net")).toBeVisible();
    expect(container.textContent ?? "").not.toContain("!");
  });
});
