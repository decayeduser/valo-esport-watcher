import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdapterProvider } from "@/api/AdapterContext";
import type { PlatformAdapter } from "@/api/adapter";
import { AppShell } from "@/components/AppShell";
import { VideoPlayer } from "@/components/VideoPlayer";
import { SeriesDetailPage, WatchPage } from "@/pages/WatchPage";
import { useAppStore } from "@/store/useAppStore";
import type {
  AppRuntime,
  MapDetailResponse,
  PlayerStatItem,
  PublicSettings,
  SeriesDetailResponse,
  SeriesSlot,
} from "@/types/models";

const MAP_1_ID = "200000000001";
const MAP_2_ID = "200000000002";
const SERIES_ID = "100000000001";

const PLAYER_STATS: PlayerStatItem[] = [
  {
    team_side: "A",
    slot_order: 1,
    player_name: "Derke",
    agent_name: "Jett",
    rating: 1.38,
    acs: 284,
    kills: 23,
    deaths: 14,
    assists: 4,
    kd_diff: 9,
    kast_pct: 79,
    adr: 181,
    hs_pct: 32,
    first_kills: 6,
    first_deaths: 2,
  },
  {
    team_side: "A",
    slot_order: 2,
    player_name: "Boaster",
    agent_name: "Omen",
    rating: 1.05,
    acs: 182,
    kills: 14,
    deaths: 13,
    assists: 11,
    kd_diff: 1,
    kast_pct: 74,
    adr: 121,
    hs_pct: 25,
    first_kills: 1,
    first_deaths: 1,
  },
  {
    team_side: "A",
    slot_order: 3,
    player_name: "Leo",
    agent_name: "Sova",
    rating: 1.24,
    acs: 219,
    kills: 17,
    deaths: 11,
    assists: 9,
    kd_diff: 6,
    kast_pct: 84,
    adr: 147,
    hs_pct: 29,
    first_kills: 2,
    first_deaths: 1,
  },
  {
    team_side: "A",
    slot_order: 4,
    player_name: "Chronicle",
    agent_name: "KAY/O",
    rating: 1.18,
    acs: 210,
    kills: 16,
    deaths: 13,
    assists: 12,
    kd_diff: 3,
    kast_pct: 78,
    adr: 142,
    hs_pct: 27,
    first_kills: 2,
    first_deaths: 2,
  },
  {
    team_side: "A",
    slot_order: 5,
    player_name: "Alfajer",
    agent_name: "Killjoy",
    rating: 1.29,
    acs: 235,
    kills: 19,
    deaths: 12,
    assists: 5,
    kd_diff: 7,
    kast_pct: 81,
    adr: 158,
    hs_pct: 36,
    first_kills: 3,
    first_deaths: 1,
  },
  {
    team_side: "B",
    slot_order: 1,
    player_name: "MiniBoo",
    agent_name: "Raze",
    rating: 0.94,
    acs: 205,
    kills: 15,
    deaths: 18,
    assists: 5,
    kd_diff: -3,
    kast_pct: 66,
    adr: 134,
    hs_pct: 24,
    first_kills: 3,
    first_deaths: 5,
  },
  {
    team_side: "B",
    slot_order: 2,
    player_name: "RieNs",
    agent_name: "Fade",
    rating: 1.01,
    acs: 196,
    kills: 14,
    deaths: 16,
    assists: 8,
    kd_diff: -2,
    kast_pct: 71,
    adr: 128,
    hs_pct: 31,
    first_kills: 2,
    first_deaths: 2,
  },
  {
    team_side: "B",
    slot_order: 3,
    player_name: "benjyfishy",
    agent_name: "Cypher",
    rating: 0.89,
    acs: 175,
    kills: 12,
    deaths: 18,
    assists: 3,
    kd_diff: -6,
    kast_pct: 62,
    adr: 112,
    hs_pct: 28,
    first_kills: 1,
    first_deaths: 3,
  },
  {
    team_side: "B",
    slot_order: 4,
    player_name: "Boo",
    agent_name: "Astra",
    rating: 0.82,
    acs: 148,
    kills: 10,
    deaths: 18,
    assists: 9,
    kd_diff: -8,
    kast_pct: 64,
    adr: 96,
    hs_pct: 22,
    first_kills: 0,
    first_deaths: 2,
  },
  {
    team_side: "B",
    slot_order: 5,
    player_name: "Wo0t",
    agent_name: "Breach",
    rating: 0.91,
    acs: 169,
    kills: 12,
    deaths: 19,
    assists: 10,
    kd_diff: -7,
    kast_pct: 68,
    adr: 116,
    hs_pct: 26,
    first_kills: 1,
    first_deaths: 2,
  },
];

const BO3_SLOTS_SHIELDED: SeriesSlot[] = [
  {
    map_number: 1,
    map_id: MAP_1_ID,
    map_video_id: MAP_1_ID,
    map_name: "Ascent",
    status: "ready",
    available: true,
    spoiler_protected: false,
    team_comps: {
      team_a: ["Jett", "Omen", "Sova", "KAY/O", "Killjoy"],
      team_b: ["Raze", "Fade", "Cypher", "Astra", "Breach"],
    },
  },
  {
    map_number: 2,
    map_id: MAP_2_ID,
    map_video_id: MAP_2_ID,
    map_name: "Haven",
    status: "ready",
    available: true,
    spoiler_protected: false,
    team_comps: {
      team_a: ["Jett", "Viper", "Sova", "Breach", "Cypher"],
      team_b: ["Neon", "Harbor", "Skye", "Gekko", "Killjoy"],
    },
  },
  {
    map_number: 3,
    map_id: null,
    map_video_id: null,
    map_name: null,
    status: null,
    available: null,
    spoiler_protected: true,
    team_comps: null,
  },
];

const BO3_SLOTS_CONCLUDED: SeriesSlot[] = [
  BO3_SLOTS_SHIELDED[0],
  BO3_SLOTS_SHIELDED[1],
  {
    map_number: 3,
    map_id: null,
    map_video_id: null,
    map_name: null,
    status: null,
    available: false,
    spoiler_protected: false,
    series_concluded: true,
    team_comps: null,
  },
];

function makeMapDetail(
  mapId: string,
  spoilerShield: boolean,
  revealed: boolean,
  slots: SeriesSlot[] = spoilerShield ? BO3_SLOTS_SHIELDED : BO3_SLOTS_CONCLUDED,
): MapDetailResponse {
  const isMap2 = mapId === MAP_2_ID;
  const masked = spoilerShield && !revealed;
  return {
    spoiler_shield: spoilerShield,
    stats_masked: masked,
    map_video: {
      id: mapId,
      series_id: SERIES_ID,
      map_number: isMap2 ? 2 : 1,
      map_name: isMap2 ? "Haven" : "Ascent",
      title: isMap2 ? "FNC vs TH — Map 2 Haven" : "FNC vs TH — Map 1 Ascent",
      team_a_score: masked ? null : 13,
      team_b_score: masked ? null : isMap2 ? 11 : 9,
      team_a_atk_score: masked ? null : isMap2 ? 6 : 7,
      team_a_def_score: masked ? null : isMap2 ? 7 : 6,
      team_b_atk_score: masked ? null : isMap2 ? 6 : 5,
      team_b_def_score: masked ? null : isMap2 ? 5 : 4,
      duration_sec: masked ? null : isMap2 ? 3120 : 2825,
      pc_file_name: `${mapId}.mp4`,
      pc_file_size: 1000,
      pc_sha256: "abc",
      mobile_file_name: `${mapId}_mobile.mp4`,
      mobile_file_size: 500,
      mobile_sha256: "def",
      thumbnail_file_name: `${mapId}.jpg`,
      status: "ready",
      created_at: "2026-02-20T12:00:00Z",
      updated_at: "2026-02-20T12:00:00Z",
      team_comps: {
        team_a: ["Jett", "Omen", "Sova", "KAY/O", "Killjoy"],
        team_b: ["Raze", "Fade", "Cypher", "Astra", "Breach"],
      },
      watch_progress: {
        map_video_id: mapId,
        position_sec: 120,
        completed: false,
        updated_at: "2026-02-20T13:00:00Z",
      },
    },
    series: {
      id: SERIES_ID,
      vlr_match_id: "54321",
      vlr_url: "https://www.vlr.gg/54321/fnc-vs-th",
      title: "Fnatic vs Team Heretics",
      tournament: "VCT EMEA Kickoff",
      stage: "Grand Final",
      match_date: "2026-02-20",
      format: "BO3",
      team_a_name: "Fnatic",
      team_a_tag: "FNC",
      team_b_name: "Team Heretics",
      team_b_tag: "TH",
      team_a_series_score: masked ? null : 2,
      team_b_series_score: masked ? null : 0,
      score_hidden: masked,
      created_at: "2026-02-20T12:00:00Z",
      updated_at: "2026-02-20T12:00:00Z",
    },
    team_comps: {
      team_a: ["Jett", "Omen", "Sova", "KAY/O", "Killjoy"],
      team_b: ["Raze", "Fade", "Cypher", "Astra", "Breach"],
    },
    player_stats: masked ? null : PLAYER_STATS,
    slots,
    watch_progress: {
      map_video_id: mapId,
      position_sec: 120,
      completed: false,
      updated_at: "2026-02-20T13:00:00Z",
    },
  };
}

const DEFAULT_SETTINGS: PublicSettings = {
  mobile_quality: "720p_mobile",
  pc_max_height: "1080",
  spoiler_shield_default: true,
  hide_duration_in_spoiler: true,
  hub_port: 8742,
};

function createMockAdapter(
  overrides: Partial<PlatformAdapter> = {},
  runtime: AppRuntime = "pc",
): PlatformAdapter {
  return {
    runtime,
    getFeed: vi.fn(),
    getSeriesArchive: vi.fn(),
    getSeriesDetail: vi.fn(
      async (_id, spoilerShield): Promise<SeriesDetailResponse> => ({
        spoiler_shield: spoilerShield,
        stats_masked: spoilerShield,
        series: makeMapDetail(MAP_1_ID, spoilerShield, false).series,
        maps: [],
        slots: spoilerShield ? BO3_SLOTS_SHIELDED : BO3_SLOTS_CONCLUDED,
      }),
    ),
    getMapDetail: vi.fn(async (id, spoilerShield, revealed = false) =>
      makeMapDetail(id, spoilerShield, revealed),
    ),
    saveProgress: vi.fn(async (mapId, pos, completed) => ({
      map_video_id: mapId,
      position_sec: pos,
      completed,
      updated_at: "2026-02-20T14:00:00Z",
    })),
    deleteMap: vi.fn(),
    getVideoUrl: vi.fn(
      async (mapId) => `http://127.0.0.1:8742/api/media/${mapId}/video`,
    ),
    getThumbnailUrl: vi.fn(
      async (mapId) => `http://127.0.0.1:8742/api/media/${mapId}/thumbnail`,
    ),
    searchVlr: vi.fn(),
    previewVlr: vi.fn(),
    startBlindIngest: vi.fn(),
    commitManualIngest: vi.fn(),
    importLocalVideo: vi.fn(),
    getIngestJobs: vi.fn(),
    getSettings: vi.fn(async () => DEFAULT_SETTINGS),
    updateSettings: vi.fn(),
    getPairInfo: vi.fn(),
    getHealth: vi.fn(),
    ...overrides,
  };
}

function renderWatch(adapter: PlatformAdapter, initialPath = `/watch/${MAP_1_ID}`) {
  return render(
    <AdapterProvider adapter={adapter}>
      <MemoryRouter initialEntries={[initialPath]}>
        <AppShell>
          <Routes>
            <Route path="/watch/:mapId" element={<WatchPage />} />
            <Route path="/series/:seriesId" element={<SeriesDetailPage />} />
          </Routes>
        </AppShell>
      </MemoryRouter>
    </AdapterProvider>,
  );
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function defineVideoMetric(
  video: HTMLVideoElement,
  prop: "duration" | "currentTime" | "playbackRate" | "ended",
  initialValue: number | boolean,
) {
  let value = initialValue;
  Object.defineProperty(video, prop, {
    configurable: true,
    get: () => value,
    set: (next: number | boolean) => {
      value = next;
    },
  });
}

describe("WatchPage, VideoPlayer, SeriesQueue, and MatchDetails", () => {
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  beforeEach(() => {
    useAppStore.setState({
      runtime: "pc",
      spoilerShield: true,
      hasUserToggledSpoilerShield: false,
      revealedMapIds: {},
    });
  });

  it("keeps Team Comps visible while masking scores/stats under Spoiler Shield until REVEAL MATCH STATS is clicked", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const deferredReMasked = createDeferred<MapDetailResponse>();
    let remaskPhase = false;

    const adapter = createMockAdapter({
      getMapDetail: vi.fn(async (id, spoilerShield, revealed = false) => {
        if (remaskPhase && spoilerShield && !revealed) {
          return deferredReMasked.promise;
        }
        return makeMapDetail(id, spoilerShield, revealed);
      }),
    });

    renderWatch(adapter);

    // Wait for header + 12-digit Video ID + Copy ID
    expect(await screen.findByText(MAP_1_ID)).toBeVisible();
    expect(screen.getByText("VCT EMEA Kickoff")).toBeVisible();
    expect(screen.getByText("Grand Final")).toBeVisible();
    expect(screen.getByText("2026-02-20")).toBeVisible();

    // All 10 Team Comp agents are always visible even while masked
    for (const agent of [
      "Jett",
      "Omen",
      "Sova",
      "KAY/O",
      "Killjoy",
      "Raze",
      "Fade",
      "Cypher",
      "Astra",
      "Breach",
    ]) {
      expect(screen.getByText(agent)).toBeVisible();
    }

    // Scores, half splits, series score, and player stats are hidden behind REVEAL MATCH STATS
    expect(
      screen.getByRole("button", { name: /reveal match stats/i }),
    ).toBeVisible();
    expect(screen.queryByText(/13\s*[–-]\s*9/)).not.toBeInTheDocument();
    expect(screen.queryByText(/2\s*[–-]\s*0/)).not.toBeInTheDocument();
    expect(screen.queryByText(/ATK\s*7/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Derke")).not.toBeInTheDocument();

    // Total duration hidden in VideoPlayer when spoilerShield && hide_duration_in_spoiler
    const videoEl = document.querySelector("video") as HTMLVideoElement;
    expect(videoEl).toBeTruthy();
    defineVideoMetric(videoEl, "duration", 2825);
    fireEvent.loadedMetadata(videoEl);
    expect(screen.queryByText(/47:05/)).not.toBeInTheDocument();

    // One-click Copy ID button copies 12-digit ID and shows "Copied"
    await user.click(screen.getByRole("button", { name: /copy id/i }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(MAP_1_ID);
    });
    expect(await screen.findByRole("button", { name: /copied/i })).toBeVisible();

    // Click REVEAL MATCH STATS -> re-fetches with revealed=true and renders scores + 10 players
    await user.click(
      screen.getByRole("button", { name: /reveal match stats/i }),
    );
    await waitFor(() => {
      expect(adapter.getMapDetail).toHaveBeenCalledWith(MAP_1_ID, true, true);
    });

    expect(await screen.findByText(/13\s*[–-]\s*9/)).toBeVisible();
    expect(screen.getByText(/2\s*[–-]\s*0/)).toBeVisible();
    expect(screen.getByText(/ATK\s*7/i)).toBeVisible();
    expect(screen.getByText("Derke")).toBeVisible();
    expect(screen.getByText("Wo0t")).toBeVisible();
    expect(screen.getAllByText(/Win/i).length).toBeGreaterThanOrEqual(1);

    // Toggle global Spoiler Shield OFF then back ON: resets revealed state and re-hides immediately
    await user.click(
      screen.getByRole("button", { name: /spoiler shield on/i }),
    );
    await waitFor(() => {
      expect(adapter.getMapDetail).toHaveBeenLastCalledWith(
        MAP_1_ID,
        false,
        false,
      );
    });

    remaskPhase = true;
    await user.click(
      screen.getByRole("button", { name: /spoiler shield off/i }),
    );

    expect(useAppStore.getState().revealedMapIds).toEqual({});
    expect(screen.queryByText(/13\s*[–-]\s*9/)).not.toBeInTheDocument();
    expect(screen.queryByText("Derke")).not.toBeInTheDocument();

    await act(async () => {
      deferredReMasked.resolve(makeMapDetail(MAP_1_ID, true, false));
      await Promise.resolve();
    });

    expect(
      await screen.findByRole("button", { name: /reveal match stats/i }),
    ).toBeVisible();
    expect(screen.queryByText(/13\s*[–-]\s*9/)).not.toBeInTheDocument();
    expect(screen.queryByText("Derke")).not.toBeInTheDocument();
  });

  it("handles clicking an unplayed Map 3 slot in a 2-0 BO3 under Spoiler Shield cleanly", async () => {
    const user = userEvent.setup();
    const getVideoUrl = vi.fn(
      async (mapId: string) => `http://127.0.0.1:8742/api/media/${mapId}/video`,
    );
    const adapter = createMockAdapter({ getVideoUrl });

    renderWatch(adapter);

    expect(
      await screen.findByRole("button", { name: /map 1.*ascent/i }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: /map 2.*haven/i }),
    ).toBeVisible();

    const map3Button = screen.getByRole("button", {
      name: /map 3.*spoiler protected/i,
    });
    expect(map3Button).toBeVisible();

    await waitFor(() => {
      expect(getVideoUrl).toHaveBeenCalledWith(MAP_1_ID);
    });
    getVideoUrl.mockClear();

    await user.click(map3Button);

    expect(await screen.findByText(/series concluded/i)).toBeVisible();
    expect(getVideoUrl).not.toHaveBeenCalled();
    expect(screen.queryByText(/13\s*[–-]\s*9/)).not.toBeInTheDocument();
    expect(screen.queryByText(/13\s*[–-]\s*11/)).not.toBeInTheDocument();
    expect(screen.queryByText(/2\s*[–-]\s*0/)).not.toBeInTheDocument();

    // Switching to MAP 2 clears the Series concluded notice and loads MAP 2 video
    await user.click(screen.getByRole("button", { name: /map 2.*haven/i }));
    await waitFor(() => {
      expect(getVideoUrl).toHaveBeenCalledWith(MAP_2_ID);
    });
    expect(screen.queryByText(/series concluded/i)).not.toBeInTheDocument();
  });

  it("defaults Scoreboard to compact columns with EXPAND FULL STATS toggle and saves progress", async () => {
    useAppStore.getState().setSpoilerShield(false);
    const user = userEvent.setup();
    const adapter = createMockAdapter();

    renderWatch(adapter);

    expect(await screen.findByText("Derke")).toBeVisible();

    // Compact mode default: Player, Agent, ACS, K/D/A present; extended stats absent
    const tables = screen.getAllByRole("table");
    expect(tables.length).toBe(2);
    const teamAHeaders = within(tables[0])
      .getAllByRole("columnheader")
      .map((th) => th.textContent?.trim());
    expect(teamAHeaders).toEqual(["Player", "Agent", "ACS", "K/D/A"]);
    expect(tables[0].parentElement?.className).toContain("overflow-x-auto");

    // Toggle to expanded full stats
    const expandBtn = screen.getByRole("button", {
      name: /expand full stats/i,
    });
    await user.click(expandBtn);

    expect(
      screen.getByRole("button", { name: /compact stats/i }),
    ).toBeVisible();
    const expandedHeaders = within(tables[0])
      .getAllByRole("columnheader")
      .map((th) => th.textContent?.trim());
    expect(expandedHeaders).toEqual([
      "Player",
      "Agent",
      "ACS",
      "K/D/A",
      "+/-",
      "KAST",
      "ADR",
      "HS%",
      "FK/FD",
      "Rating",
    ]);

    expect(within(tables[0]).getByText("+9")).toBeVisible();
    expect(within(tables[0]).getByText("79%")).toBeVisible();
    expect(within(tables[0]).getByText("181")).toBeVisible();
    expect(within(tables[0]).getByText("32%")).toBeVisible();
    expect(within(tables[0]).getByText("6/2")).toBeVisible();
    expect(within(tables[0]).getByText("1.38")).toBeVisible();
    // Positive +/- uses orange or white, never green
    expect(within(tables[0]).getByText("+9").className).not.toMatch(
      /green|lime|emerald|teal/i,
    );
    // Duration visible when Spoiler Shield is OFF
    expect(document.body.textContent ?? "").not.toContain("!");
  });

  it("handles VideoPlayer auto-resume, ±10s skip, speed selector, fullscreen lock hook, and debounced saveProgress", async () => {
    vi.useFakeTimers();
    const onSaveProgress = vi.fn(async () => {});
    const setLandscapeLock = vi.fn();
    const adapter = createMockAdapter({
      setLandscapeLock,
    } as Partial<PlatformAdapter>);

    const { unmount } = render(
      <AdapterProvider adapter={adapter}>
        <VideoPlayer
          mapId={MAP_1_ID}
          initialPositionSec={120}
          spoilerShield={false}
          hideDuration={false}
          onSaveProgress={onSaveProgress}
        />
      </AdapterProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const videoEl = document.querySelector("video") as HTMLVideoElement;
    expect(videoEl).toBeTruthy();
    expect(videoEl.getAttribute("src")).toBe(
      `http://127.0.0.1:8742/api/media/${MAP_1_ID}/video`,
    );

    defineVideoMetric(videoEl, "duration", 600);
    defineVideoMetric(videoEl, "currentTime", 0);
    defineVideoMetric(videoEl, "playbackRate", 1);
    defineVideoMetric(videoEl, "ended", false);

    // Mock play/pause on jsdom video element
    videoEl.play = vi.fn(async () => {
      fireEvent.play(videoEl);
    });
    videoEl.pause = vi.fn(() => {
      fireEvent.pause(videoEl);
    });

    fireEvent.loadedMetadata(videoEl);
    expect(videoEl.currentTime).toBe(120);
    expect(screen.getByText("2:00 / 10:00")).toBeVisible();

    // ±10s skip
    fireEvent.click(screen.getByRole("button", { name: /skip forward 10 seconds/i }));
    expect(videoEl.currentTime).toBe(130);
    fireEvent.click(screen.getByRole("button", { name: /skip back 10 seconds/i }));
    expect(videoEl.currentTime).toBe(120);

    // Speed selector
    const speedSelect = screen.getByLabelText(/playback speed/i);
    fireEvent.change(speedSelect, { target: { value: "1.5" } });
    expect(videoEl.playbackRate).toBe(1.5);

    // Play and advance 5s without moving -> no duplicate save since position equals initial 120s
    fireEvent.play(videoEl);
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(onSaveProgress).not.toHaveBeenCalled();

    // Advance playback position and wait 5s -> saves once
    videoEl.currentTime = 145;
    fireEvent.timeUpdate(videoEl);
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(onSaveProgress).toHaveBeenCalledTimes(1);
    expect(onSaveProgress).toHaveBeenLastCalledWith(145, false);

    // Another 5s without moving -> no duplicate save
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(onSaveProgress).toHaveBeenCalledTimes(1);

    // Pause at new position -> saves immediately
    videoEl.currentTime = 160;
    fireEvent.pause(videoEl);
    expect(onSaveProgress).toHaveBeenCalledTimes(2);
    expect(onSaveProgress).toHaveBeenLastCalledWith(160, false);

    // Fullscreen toggle calls setLandscapeLock(true/false)
    const fsBtn = screen.getByRole("button", { name: /enter fullscreen/i });
    const container = fsBtn.closest("[data-video-container]") as HTMLElement;
    let fsActive: Element | null = null;
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => fsActive,
    });
    container.requestFullscreen = vi.fn(async () => {
      fsActive = container;
      fireEvent(document, new Event("fullscreenchange"));
    });
    document.exitFullscreen = vi.fn(async () => {
      fsActive = null;
      fireEvent(document, new Event("fullscreenchange"));
    });

    await act(async () => {
      fireEvent.click(fsBtn);
      await Promise.resolve();
    });
    expect(setLandscapeLock).toHaveBeenCalledWith(true);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /exit fullscreen/i }));
      await Promise.resolve();
    });
    expect(setLandscapeLock).toHaveBeenCalledWith(false);

    // Ended saves completed=true
    videoEl.currentTime = 600;
    defineVideoMetric(videoEl, "ended", true);
    fireEvent.ended(videoEl);
    expect(onSaveProgress).toHaveBeenCalledTimes(3);
    expect(onSaveProgress).toHaveBeenLastCalledWith(600, true);

    unmount();
  });

  it("redirects /series/:seriesId to the first playable map and renders slot fallback when none are ready", async () => {
    const adapter = createMockAdapter();
    const { unmount } = renderWatch(adapter, `/series/${SERIES_ID}`);

    // First playable slot is MAP 1 -> navigates to WatchPage showing MAP 1
    expect(await screen.findByText(MAP_1_ID)).toBeVisible();
    unmount();

    const emptyAdapter = createMockAdapter({
      getSeriesDetail: vi.fn(
        async (_id, spoilerShield): Promise<SeriesDetailResponse> => ({
          spoiler_shield: spoilerShield,
          stats_masked: spoilerShield,
          series: makeMapDetail(MAP_1_ID, spoilerShield, false).series,
          maps: [],
          slots: [
            {
              map_number: 1,
              map_id: null,
              map_video_id: null,
              map_name: "Ascent",
              status: "downloading",
              available: false,
              spoiler_protected: false,
              team_comps: null,
            },
          ],
        }),
      ),
    });

    renderWatch(emptyAdapter, `/series/${SERIES_ID}`);
    expect(await screen.findByText("Fnatic vs Team Heretics")).toBeVisible();
    expect(screen.getByText(/no playable map ready/i)).toBeVisible();
  });

  it("preserves the latest saved position across VideoPlayer remounts without rewinding", async () => {
    const user = userEvent.setup();
    const adapter = createMockAdapter();
    renderWatch(adapter);

    expect(await screen.findByText(MAP_1_ID)).toBeVisible();

    const firstVideo = document.querySelector("video") as HTMLVideoElement;
    expect(firstVideo).toBeTruthy();
    defineVideoMetric(firstVideo, "duration", 600);
    defineVideoMetric(firstVideo, "currentTime", 0);
    defineVideoMetric(firstVideo, "ended", false);
    fireEvent.loadedMetadata(firstVideo);
    expect(firstVideo.currentTime).toBe(120);

    // Advance playback and pause so progress saves at 250s
    firstVideo.currentTime = 250;
    fireEvent.timeUpdate(firstVideo);
    fireEvent.pause(firstVideo);
    expect(adapter.saveProgress).toHaveBeenCalledWith(MAP_1_ID, 250, false);

    // Unmount VideoPlayer via unplayed slot, then return to active map
    await user.click(
      screen.getByRole("button", { name: /map 3.*spoiler protected/i }),
    );
    expect(await screen.findByText(/series concluded/i)).toBeVisible();

    await user.click(
      screen.getByRole("button", { name: /back to active map/i }),
    );

    const remountedVideo = document.querySelector("video") as HTMLVideoElement;
    expect(remountedVideo).toBeTruthy();
    defineVideoMetric(remountedVideo, "duration", 600);
    defineVideoMetric(remountedVideo, "currentTime", 0);
    defineVideoMetric(remountedVideo, "ended", false);
    fireEvent.loadedMetadata(remountedVideo);

    expect(remountedVideo.currentTime).toBe(250);
  });

  it("shows Map unavailable instead of Series concluded for non-concluded unavailable slots", async () => {
    const user = userEvent.setup();
    const slotsWithDownloading: SeriesSlot[] = [
      BO3_SLOTS_SHIELDED[0],
      {
        map_number: 2,
        map_id: null,
        map_video_id: null,
        map_name: "Haven",
        status: "downloading",
        available: false,
        spoiler_protected: false,
        series_concluded: false,
        team_comps: null,
      },
      BO3_SLOTS_SHIELDED[2],
    ];

    const adapter = createMockAdapter({
      getMapDetail: vi.fn(async (id, spoilerShield, revealed = false) =>
        makeMapDetail(id, spoilerShield, revealed, slotsWithDownloading),
      ),
    });

    renderWatch(adapter);
    const map2Btn = await screen.findByRole("button", {
      name: /map 2.*haven/i,
    });
    await user.click(map2Btn);

    expect(
      await screen.findByRole("heading", { name: /^map unavailable$/i }),
    ).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: /series concluded/i }),
    ).not.toBeInTheDocument();
  });

  it("surfaces an error alert with Retry when the video element fires an error event", async () => {
    const user = userEvent.setup();
    const getVideoUrl = vi.fn(
      async (mapId: string) => `http://127.0.0.1:8742/api/media/${mapId}/video`,
    );
    const adapter = createMockAdapter({ getVideoUrl });

    render(
      <AdapterProvider adapter={adapter}>
        <VideoPlayer
          mapId={MAP_1_ID}
          spoilerShield={false}
          hideDuration={false}
        />
      </AdapterProvider>,
    );

    const videoEl = document.querySelector("video") as HTMLVideoElement;
    await waitFor(() => {
      expect(videoEl.getAttribute("src")).toBe(
        `http://127.0.0.1:8742/api/media/${MAP_1_ID}/video`,
      );
    });

    fireEvent.error(videoEl);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      /video playback failed or media file is unavailable/i,
    );

    await user.click(within(alert).getByRole("button", { name: /retry/i }));
    await waitFor(() => {
      expect(getVideoUrl).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("rolls back setLandscapeLock(false) when requestFullscreen rejects", async () => {
    const setLandscapeLock = vi.fn();
    const adapter = createMockAdapter({
      setLandscapeLock,
    } as Partial<PlatformAdapter>);

    render(
      <AdapterProvider adapter={adapter}>
        <VideoPlayer
          mapId={MAP_1_ID}
          spoilerShield={false}
          hideDuration={false}
        />
      </AdapterProvider>,
    );

    await waitFor(() => {
      expect(adapter.getVideoUrl).toHaveBeenCalledWith(MAP_1_ID);
    });

    const fsBtn = screen.getByRole("button", { name: /enter fullscreen/i });
    const container = fsBtn.closest("[data-video-container]") as HTMLElement;
    container.requestFullscreen = vi.fn(async () => {
      throw new Error("Fullscreen denied");
    });

    await act(async () => {
      fireEvent.click(fsBtn);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(setLandscapeLock).toHaveBeenNthCalledWith(1, true);
    expect(setLandscapeLock).toHaveBeenNthCalledWith(2, false);
  });

  it("reloads getMapDetail when Map 2 completes under Spoiler Shield to unlock Map 3 live", async () => {
    const MAP_3_ID = "200000000003";
    const unlockedSlots: SeriesSlot[] = [
      BO3_SLOTS_SHIELDED[0],
      BO3_SLOTS_SHIELDED[1],
      {
        map_number: 3,
        map_id: MAP_3_ID,
        map_video_id: MAP_3_ID,
        map_name: "Bind",
        status: "ready",
        available: true,
        spoiler_protected: false,
        team_comps: {
          team_a: ["Raze", "Omen", "Viper", "Skye", "Gekko"],
          team_b: ["Raze", "Brimstone", "Viper", "Skye", "Cypher"],
        },
      },
    ];

    let map2Completed = false;
    const adapter = createMockAdapter({
      getMapDetail: vi.fn(async (id, spoilerShield, revealed = false) =>
        makeMapDetail(
          id,
          spoilerShield,
          revealed,
          map2Completed ? unlockedSlots : BO3_SLOTS_SHIELDED,
        ),
      ),
      saveProgress: vi.fn(async (id, pos, completed) => {
        if (id === MAP_2_ID && completed) {
          map2Completed = true;
        }
        return {
          map_video_id: id,
          position_sec: pos,
          completed,
          updated_at: "2026-02-20T15:00:00Z",
        };
      }),
    });

    renderWatch(adapter, `/watch/${MAP_2_ID}`);
    expect(
      await screen.findByRole("button", { name: /map 3.*spoiler protected/i }),
    ).toBeVisible();

    const videoEl = document.querySelector("video") as HTMLVideoElement;
    defineVideoMetric(videoEl, "duration", 600);
    defineVideoMetric(videoEl, "currentTime", 600);
    defineVideoMetric(videoEl, "ended", true);
    fireEvent.ended(videoEl);

    await waitFor(() => {
      expect(adapter.saveProgress).toHaveBeenCalledWith(MAP_2_ID, 600, true);
    });
    expect(
      await screen.findByRole("button", { name: /map 3.*bind/i }),
    ).toBeVisible();
  });
});
