import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { AdapterProvider } from "@/api/AdapterContext";
import { ApiError, PcHttpAdapter } from "@/api/pcAdapter";
import { useAppStore } from "@/store/useAppStore";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("PcHttpAdapter", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    delete window.valoDesktop;
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete window.valoDesktop;
    window.localStorage.clear();
  });

  it("passes spoiler_shield flag and formats video/thumbnail URLs cleanly", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        mode: "series",
        spoiler_shield: true,
        items: [],
      }),
    );

    const adapter = new PcHttpAdapter("http://127.0.0.1:8742/");
    expect(adapter.runtime).toBe("pc");

    const feed = await adapter.getFeed({ spoilerShield: true });
    expect(feed).toEqual({
      mode: "series",
      spoiler_shield: true,
      items: [],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:8742/api/catalog/feed?spoiler_shield=true",
      expect.objectContaining({ method: "GET" }),
    );

    expect(await adapter.getVideoUrl("261220194821")).toBe(
      "http://127.0.0.1:8742/api/media/261220194821/video?variant=original",
    );
    expect(await adapter.getVideoUrl("261220194821", "mobile")).toBe(
      "http://127.0.0.1:8742/api/media/261220194821/video?variant=mobile",
    );
    expect(await adapter.getVideoUrl("261220194821", "original")).toBe(
      "http://127.0.0.1:8742/api/media/261220194821/video?variant=original",
    );
    expect(await adapter.getThumbnailUrl("261220194821")).toBe(
      "http://127.0.0.1:8742/api/media/261220194821/thumbnail",
    );
  });

  it("maps catalog filters to exact Hub query params", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ mode: "maps", spoiler_shield: false, items: [] }))
      .mockResolvedValueOnce(jsonResponse({ spoiler_shield: true, items: [], groups: [] }));

    const adapter = new PcHttpAdapter("http://127.0.0.1:8742");
    await adapter.getFeed({
      spoilerShield: false,
      search: "Fnatic",
      mapName: "Ascent",
      agentName: "Jett",
      team: "FNC",
      tournament: "VCT Masters",
      format: "BO3",
    });

    expect(fetchMock.mock.calls[0][0]).toBe(
      "http://127.0.0.1:8742/api/catalog/feed?spoiler_shield=false&search=Fnatic&map_name=Ascent&agent_name=Jett&team=FNC&tournament=VCT+Masters&format=BO3",
    );

    await adapter.getSeriesArchive({ spoilerShield: true, team: "SEN", format: "BO5" });
    expect(fetchMock.mock.calls[1][0]).toBe(
      "http://127.0.0.1:8742/api/catalog/series?spoiler_shield=true&team=SEN&format=BO5",
    );
  });

  it("handles series detail, map detail, watch progress save, and delete", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ spoiler_shield: true, stats_masked: true, series: {}, maps: [], slots: [] }))
      .mockResolvedValueOnce(jsonResponse({ spoiler_shield: true, stats_masked: false, map_video: {}, series: {}, team_comps: { team_a: [], team_b: [] }, player_stats: [], slots: [], watch_progress: null }))
      .mockResolvedValueOnce(jsonResponse({ map_video_id: "261220194821", position_sec: 142.5, completed: true, updated_at: "2026-12-20T20:00:00Z" }))
      .mockResolvedValueOnce(jsonResponse({ deleted: true, map_id: "261220194821", files_removed: true }));

    const adapter = new PcHttpAdapter("http://127.0.0.1:8742");

    await adapter.getSeriesDetail("series-1", true);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "http://127.0.0.1:8742/api/catalog/series/series-1?spoiler_shield=true&revealed=false",
    );

    await adapter.getMapDetail("261220194821", true, true);
    expect(fetchMock.mock.calls[1][0]).toBe(
      "http://127.0.0.1:8742/api/catalog/maps/261220194821?spoiler_shield=true&revealed=true",
    );

    const saved = await adapter.saveProgress("261220194821", 142.5, true);
    expect(saved.completed).toBe(true);
    expect(fetchMock.mock.calls[2][0]).toBe(
      "http://127.0.0.1:8742/api/catalog/maps/261220194821/progress",
    );
    expect(fetchMock.mock.calls[2][1]).toMatchObject({
      method: "PUT",
      body: JSON.stringify({ position_sec: 142.5, completed: true }),
    });

    const del = await adapter.deleteMap("261220194821");
    expect(del.deleted).toBe(true);
    expect(fetchMock.mock.calls[3][0]).toBe(
      "http://127.0.0.1:8742/api/catalog/maps/261220194821",
    );
    expect(fetchMock.mock.calls[3][1]).toMatchObject({ method: "DELETE" });
  });

  it("calls ingest, settings, pair info, and health endpoints with exact bodies", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ spoiler_shield: true, items: [] }))
      .mockResolvedValueOnce(jsonResponse({ blind: true, vlr_match_id: "123" }))
      .mockResolvedValueOnce(jsonResponse({ series_id: "s1", status: "queued", job_id: "s1" }))
      .mockResolvedValueOnce(jsonResponse({ series_id: "s1", status: "queued", maps: [] }))
      .mockResolvedValueOnce(jsonResponse({ series_id: "s1", map_video_id: "m1", status: "ready" }))
      .mockResolvedValueOnce(jsonResponse({ spoiler_shield: true, jobs: [] }))
      .mockResolvedValueOnce(jsonResponse({ mobile_quality: "720p_mobile", pc_max_height: "1080", spoiler_shield_default: true, hide_duration_in_spoiler: true, hub_port: 8742 }))
      .mockResolvedValueOnce(jsonResponse({ mobile_quality: "original", pc_max_height: "1080", spoiler_shield_default: true, hide_duration_in_spoiler: true, hub_port: 8742 }))
      .mockResolvedValueOnce(jsonResponse({ host: "192.168.1.50", port: 8742, token: "tok", pin: "123456", hub_name: "pc", qr_payload: "{}" }))
      .mockResolvedValueOnce(jsonResponse({ status: "ok", version: "0.1.0", hub_name: "pc", yt_dlp_version: "2026.1", ffmpeg_version: "7.0" }));

    const adapter = new PcHttpAdapter("http://127.0.0.1:8742");

    await adapter.searchVlr("fnatic", true);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "http://127.0.0.1:8742/api/ingest/search?q=fnatic&spoiler_shield=true",
    );

    await adapter.previewVlr("https://www.vlr.gg/123/test", true);
    expect(fetchMock.mock.calls[1][0]).toBe(
      "http://127.0.0.1:8742/api/ingest/vlr/preview",
    );
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({
        vlr_url: "https://www.vlr.gg/123/test",
        spoiler_shield: true,
      }),
    });

    await adapter.startBlindIngest("https://www.vlr.gg/123/test");
    expect(fetchMock.mock.calls[2][0]).toBe(
      "http://127.0.0.1:8742/api/ingest/vlr/blind-start",
    );
    expect(fetchMock.mock.calls[2][1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ vlr_url: "https://www.vlr.gg/123/test" }),
    });

    const commitPayload = {
      vlr_match_id: "123",
      vlr_url: "https://www.vlr.gg/123/test",
      title: "FNC vs SEN",
      tournament: "Masters",
      match_date: "2026-12-20",
      format: "BO3" as const,
      team_a_name: "Fnatic",
      team_a_tag: "FNC",
      team_b_name: "Sentinels",
      team_b_tag: "SEN",
      team_a_series_score: 2,
      team_b_series_score: 1,
      maps: [
        {
          map_number: 1,
          map_name: "Ascent",
          team_a_score: 13,
          team_b_score: 9,
          youtube_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          player_stats: [],
        },
      ],
    };
    await adapter.commitManualIngest(commitPayload);
    expect(fetchMock.mock.calls[3][0]).toBe(
      "http://127.0.0.1:8742/api/ingest/vlr/commit",
    );
    expect(fetchMock.mock.calls[3][1]).toMatchObject({
      method: "POST",
      body: JSON.stringify(commitPayload),
    });

    const localPayload = {
      source_path: "/tmp/match.mp4",
      title: "FNC vs SEN",
      tournament: "Masters",
      match_date: "2026-12-20",
      format: "BO1" as const,
      team_a_name: "Fnatic",
      team_a_tag: "FNC",
      team_b_name: "Sentinels",
      team_b_tag: "SEN",
      map_name: "Lotus",
    };
    await adapter.importLocalVideo(localPayload);
    expect(fetchMock.mock.calls[4][0]).toBe(
      "http://127.0.0.1:8742/api/ingest/local",
    );
    expect(fetchMock.mock.calls[4][1]).toMatchObject({
      method: "POST",
      body: JSON.stringify(localPayload),
    });

    await adapter.getIngestJobs(true);
    expect(fetchMock.mock.calls[5][0]).toBe(
      "http://127.0.0.1:8742/api/ingest/jobs?spoiler_shield=true",
    );

    await adapter.getSettings();
    expect(fetchMock.mock.calls[6][0]).toBe("http://127.0.0.1:8742/api/settings");

    await adapter.updateSettings({ mobile_quality: "original" });
    expect(fetchMock.mock.calls[7][0]).toBe("http://127.0.0.1:8742/api/settings");
    expect(fetchMock.mock.calls[7][1]).toMatchObject({
      method: "PATCH",
      body: JSON.stringify({ mobile_quality: "original" }),
    });

    await adapter.getPairInfo();
    expect(fetchMock.mock.calls[8][0]).toBe("http://127.0.0.1:8742/api/pair/info");

    await adapter.getHealth();
    expect(fetchMock.mock.calls[9][0]).toBe("http://127.0.0.1:8742/api/health");
  });

  it("throws ApiError with HTTP status and detail on non-2xx responses", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ detail: "Series not found: missing" }, 404),
    );
    const adapter = new PcHttpAdapter("http://127.0.0.1:8742");
    await expect(adapter.getSeriesDetail("missing", true)).rejects.toMatchObject({
      name: "ApiError",
      status: 404,
      message: "Series not found: missing",
    });
    expect(new ApiError(500, "boom")).toBeInstanceOf(Error);
  });

  it("resolves hub base URL from window.valoDesktop when omitted", async () => {
    window.valoDesktop = {
      getHubBaseUrl: vi.fn().mockResolvedValue("http://127.0.0.1:9999/"),
      pickLocalVideoFile: vi.fn().mockResolvedValue(null),
      openDataFolder: vi.fn().mockResolvedValue(undefined),
    };
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ status: "ok", version: "0.1.0", hub_name: "pc", yt_dlp_version: null, ffmpeg_version: null }),
    );

    const adapter = new PcHttpAdapter();
    await adapter.getHealth();
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:9999/api/health");
    expect(await adapter.getVideoUrl("261220194821")).toBe(
      "http://127.0.0.1:9999/api/media/261220194821/video?variant=original",
    );
  });

  it("invokes globalThis.fetch with globalThis as receiver when fetchImpl is omitted", async () => {
    const strictFetch = function (
      this: unknown,
      _input: RequestInfo | URL,
      _init?: RequestInit,
    ): Promise<Response> {
      if (this !== globalThis) {
        throw new TypeError("Illegal invocation");
      }
      return Promise.resolve(
        jsonResponse({
          status: "ok",
          version: "0.1.0",
          hub_name: "pc",
          yt_dlp_version: null,
          ffmpeg_version: null,
        }),
      );
    };
    vi.stubGlobal("fetch", strictFetch);

    const adapter = new PcHttpAdapter("http://127.0.0.1:8742");
    await expect(adapter.getHealth()).resolves.toMatchObject({ status: "ok" });
  });

  it("retries window.valoDesktop.getHubBaseUrl after a transient rejection", async () => {
    const getHubBaseUrl = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("IPC temporarily unavailable"))
      .mockResolvedValueOnce("http://127.0.0.1:9876/");
    window.valoDesktop = {
      getHubBaseUrl,
      pickLocalVideoFile: vi.fn().mockResolvedValue(null),
      openDataFolder: vi.fn().mockResolvedValue(undefined),
    };
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        status: "ok",
        version: "0.1.0",
        hub_name: "pc",
        yt_dlp_version: null,
        ffmpeg_version: null,
      }),
    );

    const adapter = new PcHttpAdapter();
    await expect(adapter.getHealth()).rejects.toThrow(
      "IPC temporarily unavailable",
    );
    await expect(adapter.getHealth()).resolves.toMatchObject({ status: "ok" });
    expect(getHubBaseUrl).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:9876/api/health");
  });

  it("supports persisting and clearing a custom Hub URL override", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          status: "ok",
          version: "0.1.0",
          hub_name: "pc",
          yt_dlp_version: null,
          ffmpeg_version: null,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "ok",
          version: "0.1.0",
          hub_name: "pc",
          yt_dlp_version: null,
          ffmpeg_version: null,
        }),
      );

    const adapter = new PcHttpAdapter();
    expect(adapter.getCustomBaseUrl()).toBeNull();
    expect(await adapter.getCurrentBaseUrl()).toBe("http://127.0.0.1:8742");

    expect(() => adapter.setCustomBaseUrl("ftp://127.0.0.1:8742")).toThrow(
      /http:\/\/ or https:\/\//i,
    );

    const saved = adapter.setCustomBaseUrl("http://192.168.1.55:9000/");
    expect(saved).toBe("http://192.168.1.55:9000");
    expect(adapter.getCustomBaseUrl()).toBe("http://192.168.1.55:9000");
    expect(await adapter.getCurrentBaseUrl()).toBe("http://192.168.1.55:9000");

    await adapter.getHealth();
    expect(fetchMock.mock.calls[0][0]).toBe("http://192.168.1.55:9000/api/health");

    // New adapter instance reads the persisted custom URL automatically
    const second = new PcHttpAdapter();
    expect(second.getCustomBaseUrl()).toBe("http://192.168.1.55:9000");

    // Resetting clears the custom URL back to default
    adapter.setCustomBaseUrl(null);
    expect(adapter.getCustomBaseUrl()).toBeNull();
    await adapter.getHealth();
    expect(fetchMock.mock.calls[1][0]).toBe("http://127.0.0.1:8742/api/health");
  });

  it("pairs with PIN, sends X-ValoUnivr-Token, appends media query token cross-origin only, and logs out", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ token: "pi5-secret-tok", hub_name: "valo-pi5" }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "ok",
          version: "0.1.0",
          hub_name: "valo-pi5",
          yt_dlp_version: null,
          ffmpeg_version: null,
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ ok: true }));

    const remote = new PcHttpAdapter("https://valo-pi.tail123.ts.net");
    const paired = await remote.pairWithPin("482910");
    expect(paired).toEqual({ token: "pi5-secret-tok", hub_name: "valo-pi5" });
    expect(remote.getAuthToken()).toBe("pi5-secret-tok");

    await remote.getHealth();
    const healthInit = fetchMock.mock.calls[1][1] as RequestInit;
    const hdrs = new Headers(healthInit.headers);
    expect(hdrs.get("X-ValoUnivr-Token")).toBe("pi5-secret-tok");
    expect(healthInit.credentials).toBe("include");

    // Cross-origin media URLs include ?token=
    expect(await remote.getVideoUrl("261220194821", "original")).toBe(
      "https://valo-pi.tail123.ts.net/api/media/261220194821/video?variant=original&token=pi5-secret-tok",
    );
    expect(await remote.getThumbnailUrl("261220194821")).toBe(
      "https://valo-pi.tail123.ts.net/api/media/261220194821/thumbnail?token=pi5-secret-tok",
    );

    // Same-origin media URLs omit ?token= (relies on HttpOnly cookie)
    const sameOrigin = new PcHttpAdapter("");
    sameOrigin.setAuthToken("pi5-secret-tok");
    expect(await sameOrigin.getVideoUrl("261220194821", "original")).toBe(
      "/api/media/261220194821/video?variant=original",
    );
    expect(await sameOrigin.getThumbnailUrl("261220194821")).toBe(
      "/api/media/261220194821/thumbnail",
    );

    await remote.logout();
    expect(remote.getAuthToken()).toBeNull();
  });

  it("clears stored token when switching servers, re-locks on 401, and prefers Electron IPC URL over stale localStorage", async () => {
    const adapter = new PcHttpAdapter(undefined, fetchMock);
    adapter.setCustomBaseUrl("https://server-a.tail123.ts.net");
    adapter.setAuthToken("token-for-a");
    expect(adapter.getAuthToken()).toBe("token-for-a");

    // Switching to another server clears token to prevent cross-server credential leak
    adapter.setCustomBaseUrl("https://server-b.tail123.ts.net");
    expect(adapter.getAuthToken()).toBeNull();

    // Mid-session 401 clears token and dispatches auth-changed event
    adapter.setAuthToken("stale-rotated-token");
    const authChanged = vi.fn();
    window.addEventListener("valo-univr-auth-changed", authChanged);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ detail: "Unauthorized" }, 401),
    );
    await expect(adapter.getFeed({ spoilerShield: true })).rejects.toMatchObject(
      { status: 401 },
    );
    expect(adapter.getAuthToken()).toBeNull();
    expect(authChanged).toHaveBeenCalledTimes(1);
    window.removeEventListener("valo-univr-auth-changed", authChanged);

    // Electron window.valoDesktop.getHubBaseUrl takes precedence over stale localStorage
    window.valoDesktop = {
      getHubBaseUrl: vi
        .fn()
        .mockResolvedValue("https://env-override.tail123.ts.net"),
      pickLocalVideoFile: vi.fn().mockResolvedValue(null),
      openDataFolder: vi.fn().mockResolvedValue(undefined),
    };
    const electronAdapter = new PcHttpAdapter(undefined, fetchMock);
    expect(await electronAdapter.getCurrentBaseUrl()).toBe(
      "https://env-override.tail123.ts.net",
    );
  });
});

describe("useAppStore", () => {
  beforeEach(() => {
    useAppStore.setState({
      runtime: "pc",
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

  it("hydrates spoiler_shield_default from settings without overriding explicit user toggles", async () => {
    const adapter = new PcHttpAdapter("http://127.0.0.1:8742");
    vi.spyOn(adapter, "getSettings").mockResolvedValue({
      mobile_quality: "720p_mobile",
      pc_max_height: "1080",
      spoiler_shield_default: false,
      hide_duration_in_spoiler: true,
      hub_port: 8742,
    });

    const first = render(
      createElement(AdapterProvider, { adapter, children: null }),
    );
    await waitFor(() => {
      expect(useAppStore.getState().spoilerShield).toBe(false);
    });
    first.unmount();

    // Once user toggles explicitly, hydrateSpoilerShield must not overwrite it.
    useAppStore.getState().setSpoilerShield(true);
    expect(useAppStore.getState().hasUserToggledSpoilerShield).toBe(true);
    useAppStore.getState().hydrateSpoilerShield(false);
    expect(useAppStore.getState().spoilerShield).toBe(true);
  });

  it("clears revealedMapIds immediately when setSpoilerShield(true) is called", () => {
    const store = useAppStore.getState();
    expect(store.spoilerShield).toBe(true);

    store.revealMap("map-1");
    store.revealMap("map-2");
    expect(useAppStore.getState().revealedMapIds).toEqual({
      "map-1": true,
      "map-2": true,
    });

    store.setSpoilerShield(false);
    expect(useAppStore.getState().spoilerShield).toBe(false);

    store.setSpoilerShield(true);
    expect(useAppStore.getState().spoilerShield).toBe(true);
    expect(useAppStore.getState().revealedMapIds).toEqual({});

    // Also clears when re-enabled while already true.
    useAppStore.getState().revealMap("map-3");
    useAppStore.getState().setSpoilerShield(true);
    expect(useAppStore.getState().revealedMapIds).toEqual({});
  });

  it("merges and resets catalog filters cleanly", () => {
    useAppStore.getState().setFilters({
      q: "tokyo",
      agents: ["Jett", "Omen"],
      downloadedOnly: true,
      format: "BO3",
    });

    expect(useAppStore.getState().filters).toEqual({
      q: "tokyo",
      mapName: "",
      agents: ["Jett", "Omen"],
      team: "",
      tournament: "",
      format: "BO3",
      downloadedOnly: true,
    });

    useAppStore.getState().resetFilters();
    expect(useAppStore.getState().filters).toEqual({
      q: "",
      mapName: "",
      agents: [],
      team: "",
      tournament: "",
      format: "",
      downloadedOnly: false,
    });
  });
});
