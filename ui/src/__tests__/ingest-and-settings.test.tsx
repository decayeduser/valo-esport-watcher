import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdapterProvider } from "@/api/AdapterContext";
import type { PlatformAdapter } from "@/api/adapter";
import { AppShell } from "@/components/AppShell";
import { FeedPage } from "@/pages/FeedPage";
import { IngestPage } from "@/pages/IngestPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { PcHttpAdapter } from "@/api/pcAdapter";
import { useAppStore } from "@/store/useAppStore";
import type {
  AppRuntime,
  BlindIngestResponse,
  CommitSeriesResponse,
  HealthResponse,
  IngestJobsResponse,
  LocalImportResponse,
  PairInfoResponse,
  PublicSettings,
  SeriesDetailResponse,
  VlrBlindPreviewResponse,
  VlrManualPreviewResponse,
  VlrPreviewResponse,
  VlrSearchResponse,
} from "@/types/models";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const VLR_URL = "https://www.vlr.gg/54321/fnc-vs-th";
const SERIES_ID = "100000000001";

const SEARCH_SHIELDED: VlrSearchResponse = {
  spoiler_shield: true,
  items: [
    {
      vlr_match_id: "54321",
      vlr_url: VLR_URL,
      title: "Fnatic vs Team Heretics",
      team_a_name: "Fnatic",
      team_b_name: "Team Heretics",
      tournament: "VCT EMEA Kickoff",
      stage: "Grand Final",
      match_date: "2026-02-20",
      format: "BO3",
    },
  ],
};

const SEARCH_UNSHIELDED: VlrSearchResponse = {
  spoiler_shield: false,
  items: [
    {
      ...SEARCH_SHIELDED.items[0],
      team_a_series_score: 2,
      team_b_series_score: 0,
    },
  ],
};

const BLIND_PREVIEW: VlrBlindPreviewResponse = {
  blind: true,
  vlr_match_id: "54321",
  vlr_url: VLR_URL,
  title: "Fnatic vs Team Heretics",
  tournament: "VCT EMEA Kickoff",
  stage: "Grand Final",
  match_date: "2026-02-20",
  format: "BO3",
  team_a_name: "Fnatic",
  team_b_name: "Team Heretics",
};

const MANUAL_PREVIEW: VlrManualPreviewResponse = {
  blind: false,
  vlr_match_id: "54321",
  vlr_url: VLR_URL,
  title: "Fnatic vs Team Heretics",
  tournament: "VCT EMEA Kickoff",
  stage: "Grand Final",
  match_date: "2026-02-20",
  format: "BO3",
  team_a_name: "Fnatic",
  team_a_tag: "FNC",
  team_b_name: "Team Heretics",
  team_b_tag: "TH",
  team_a_series_score: 2,
  team_b_series_score: 0,
  veto_text: "FNC ban Lotus; TH ban Sunset",
  maps: [
    {
      map_number: 1,
      map_name: "Ascent",
      team_a_score: 13,
      team_b_score: 9,
      team_a_atk_score: 7,
      team_a_def_score: 6,
      team_b_atk_score: 6,
      team_b_def_score: 3,
      youtube_vod_urls: ["https://www.youtube.com/watch?v=abc12345678"],
      youtube_candidates: [
        {
          video_id: "abc12345678",
          url: "https://www.youtube.com/watch?v=abc12345678",
          title: "Fnatic vs Team Heretics FULL BROADCAST DAY 4",
          channel: "VCT EMEA",
          duration_sec: 14400,
          score: 0.52,
          is_full_broadcast_warning: true,
          thumbnail_url: null,
        },
        {
          video_id: "def98765432",
          url: "https://www.youtube.com/watch?v=def98765432",
          title: "FNC vs TH Map 1 Ascent Full VOD",
          channel: "Valorant Esports",
          duration_sec: 2940,
          score: 0.91,
          is_full_broadcast_warning: false,
          thumbnail_url: null,
        },
      ],
      player_stats: [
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
      ],
    },
  ],
};

const DEFAULT_SETTINGS: PublicSettings = {
  mobile_quality: "720p_mobile",
  pc_max_height: "1080",
  spoiler_shield_default: true,
  hide_duration_in_spoiler: true,
  hub_port: 8742,
};

const DEFAULT_PAIR_INFO: PairInfoResponse = {
  host: "192.168.1.42",
  port: 8742,
  token: "secret-pair-token",
  pin: "482910",
  hub_name: "DESKTOP-VALORANT",
  qr_payload: '{"host":"192.168.1.42","port":8742,"token":"secret-pair-token"}',
};

const DEFAULT_HEALTH: HealthResponse = {
  status: "ok",
  version: "0.2.0",
  hub_name: "DESKTOP-VALORANT",
  yt_dlp_version: "2026.02.15",
  ffmpeg_version: "7.1",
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
      async (): Promise<SeriesDetailResponse> => ({
        spoiler_shield: false,
        stats_masked: false,
        series: {
          id: SERIES_ID,
          vlr_match_id: "54321",
          vlr_url: VLR_URL,
          title: "Fnatic vs Team Heretics",
          tournament: "VCT EMEA Kickoff",
          stage: "Grand Final",
          match_date: "2026-02-20",
          format: "BO3",
          team_a_name: "Fnatic",
          team_a_tag: "FNC",
          team_b_name: "Team Heretics",
          team_b_tag: "TH",
          team_a_series_score: 2,
          team_b_series_score: 0,
          created_at: "2026-02-20T12:00:00Z",
          updated_at: "2026-02-20T12:00:00Z",
        },
        maps: [],
        slots: [],
      }),
    ),
    getMapDetail: vi.fn(),
    saveProgress: vi.fn(),
    deleteMap: vi.fn(),
    getVideoUrl: vi.fn(),
    getThumbnailUrl: vi.fn(),
    searchVlr: vi.fn(async (_q, shield) =>
      shield ? SEARCH_SHIELDED : SEARCH_UNSHIELDED,
    ),
    previewVlr: vi.fn(async (_url, shield) =>
      shield ? BLIND_PREVIEW : MANUAL_PREVIEW,
    ),
    startBlindIngest: vi.fn(
      async (): Promise<BlindIngestResponse> => ({
        series_id: SERIES_ID,
        status: "needs_review",
        job_id: SERIES_ID,
      }),
    ),
    commitManualIngest: vi.fn(
      async (): Promise<CommitSeriesResponse> => ({
        series_id: SERIES_ID,
        status: "queued",
        maps: [{ map_video_id: "200000000001", map_number: 1, status: "queued" }],
      }),
    ),
    importLocalVideo: vi.fn(
      async (): Promise<LocalImportResponse> => ({
        series_id: SERIES_ID,
        map_video_id: "200000000009",
        status: "ready",
      }),
    ),
    getIngestJobs: vi.fn(
      async (shield): Promise<IngestJobsResponse> => ({
        spoiler_shield: Boolean(shield),
        jobs: [],
      }),
    ),
    getSettings: vi.fn(async () => DEFAULT_SETTINGS),
    updateSettings: vi.fn(async (patch) => ({ ...DEFAULT_SETTINGS, ...patch })),
    getPairInfo: vi.fn(async () => DEFAULT_PAIR_INFO),
    getHealth: vi.fn(async () => DEFAULT_HEALTH),
    ...overrides,
  };
}

function renderPage(adapter: PlatformAdapter, initialPath: "/ingest" | "/settings") {
  return render(
    <AdapterProvider adapter={adapter}>
      <MemoryRouter initialEntries={[initialPath]}>
        <AppShell>
          <Routes>
            <Route path="/ingest" element={<IngestPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Routes>
        </AppShell>
      </MemoryRouter>
    </AdapterProvider>,
  );
}

describe("IngestPage and SettingsPage", () => {
  beforeEach(() => {
    useAppStore.setState({
      runtime: "pc",
      spoilerShield: true,
      hasUserToggledSpoilerShield: false,
      revealedMapIds: {},
    });
    delete window.valoDesktop;
  });

  afterEach(() => {
    delete window.valoDesktop;
    cleanup();
  });

  it("uses Blind Auto-Ingest when Spoiler Shield is ON and reveals Reveal & Edit escape hatch on needs_review", async () => {
    const user = userEvent.setup();
    const adapter = createMockAdapter({
      getIngestJobs: vi
        .fn()
        .mockResolvedValueOnce({ spoiler_shield: true, jobs: [] })
        .mockResolvedValueOnce({
          spoiler_shield: true,
          jobs: [
            {
              series_id: SERIES_ID,
              title: "Fnatic vs Team Heretics",
              status: "needs_review",
              progress_pct: 33.3,
              needs_review: true,
              maps: [
                {
                  map_video_id: "200000000001",
                  map_number: 1,
                  map_name: "Ascent",
                  status: "needs_review",
                  stage: "waiting",
                  percent: 0,
                  speed: null,
                  eta: null,
                  error_message: "No high-confidence single-map YouTube VOD found",
                },
              ],
            },
          ],
        }),
    });

    renderPage(adapter, "/ingest");

    const searchInput = screen.getByLabelText(/team, tournament, or vlr\.gg url/i);
    await user.type(searchInput, "Fnatic vs Heretics");
    await user.click(screen.getByRole("button", { name: /^search$/i }));

    await waitFor(() => {
      expect(adapter.searchVlr).toHaveBeenCalledWith("Fnatic vs Heretics", true);
    });

    const candidateBtn = await screen.findByRole("button", {
      name: /fnatic vs team heretics/i,
    });
    await user.click(candidateBtn);

    await waitFor(() => {
      expect(adapter.previewVlr).toHaveBeenCalledWith(VLR_URL, true);
    });

    // Blind preview shows non-spoiler header and BLIND AUTO-INGEST button
    const blindBtn = await screen.findByRole("button", {
      name: /blind auto-ingest/i,
    });
    expect(blindBtn).toBeVisible();
    expect(screen.getAllByText("VCT EMEA Kickoff").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/Grand Final/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/2026-02-20/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("BO3").length).toBeGreaterThanOrEqual(2);

    // ZERO map scores, counts, player stats, or YouTube titles/durations rendered
    expect(screen.queryByText(/13\s*[–-]\s*9/)).not.toBeInTheDocument();
    expect(screen.queryByText(/2\s*[–-]\s*0/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Derke/)).not.toBeInTheDocument();
    expect(screen.queryByText(/FULL BROADCAST/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/4:00:00/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Ascent/)).not.toBeInTheDocument();

    // Click Blind Auto-Ingest -> mock returns status="needs_review"
    await user.click(
      screen.getByRole("button", { name: /blind auto-ingest/i }),
    );
    await waitFor(() => {
      expect(adapter.startBlindIngest).toHaveBeenCalledWith(VLR_URL);
    });

    // Renders "Needs Review" status and "REVEAL & EDIT MATCH" escape hatch
    expect((await screen.findAllByText(/needs review/i)).length).toBeGreaterThanOrEqual(1);
    // Shielded job card must NOT leak per-map names even if a mock includes maps[]
    expect(screen.queryByText(/Ascent/)).not.toBeInTheDocument();
    const revealButtons = screen.getAllByRole("button", {
      name: /reveal & edit match/i,
    });
    expect(revealButtons.length).toBeGreaterThanOrEqual(1);

    // Click "REVEAL & EDIT MATCH" -> calls previewVlr with spoilerShield=false
    // without disabling global Spoiler Shield
    await user.click(revealButtons[0]);
    await waitFor(() => {
      expect(adapter.previewVlr).toHaveBeenCalledWith(VLR_URL, false);
    });
    expect(useAppStore.getState().spoilerShield).toBe(true);

    // Full editable preview now visible with YT candidate selector and clip range input
    expect(
      await screen.findByLabelText(/youtube candidate/i),
    ).toBeVisible();
    expect(screen.getAllByText(/120 min/i).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByLabelText(/clip range/i)).toBeVisible();
    expect(screen.getByDisplayValue("Derke")).toBeVisible();
    expect(document.body.textContent ?? "").not.toContain("!");
  }, 15000);

  it("supports full curator preview when Spoiler Shield is OFF and local MP4 import tab", async () => {
    useAppStore.getState().setSpoilerShield(false);
    const user = userEvent.setup();
    const pickLocalVideoFile = vi.fn(async () => "/videos/fnc-ascent.mp4");
    window.valoDesktop = {
      getHubBaseUrl: async () => "http://127.0.0.1:8742",
      pickLocalVideoFile,
      openDataFolder: async () => {},
    };

    const adapter = createMockAdapter();
    renderPage(adapter, "/ingest");

    const searchInput = screen.getByLabelText(/team, tournament, or vlr\.gg url/i);
    await user.type(searchInput, VLR_URL);
    await user.click(screen.getByRole("button", { name: /^search$/i }));

    await waitFor(() => {
      expect(adapter.searchVlr).toHaveBeenCalledWith(VLR_URL, false);
    });

    await user.click(
      await screen.findByRole("button", { name: /fnatic vs team heretics/i }),
    );
    await waitFor(() => {
      expect(adapter.previewVlr).toHaveBeenCalledWith(VLR_URL, false);
    });

    // Verify editable player stats, YT candidate select, custom URL, and clip range
    const playerInput = await screen.findByDisplayValue("Derke");
    await user.clear(playerInput);
    await user.type(playerInput, "DerkeEdited");

    const ytSelect = screen.getByLabelText(/youtube candidate/i);
    expect(within(ytSelect).getByText(/FULL BROADCAST/i)).toBeInTheDocument();
    await user.selectOptions(
      ytSelect,
      "https://www.youtube.com/watch?v=def98765432",
    );

    const clipInput = screen.getByLabelText(/clip range/i);
    await user.type(clipInput, "00:10:00-00:55:00");

    await user.click(
      screen.getByRole("button", { name: /commit & queue download/i }),
    );

    await waitFor(() => {
      expect(adapter.commitManualIngest).toHaveBeenCalledTimes(1);
    });
    const commitArg = vi.mocked(adapter.commitManualIngest).mock.calls[0][0];
    expect(commitArg.vlr_url).toBe(VLR_URL);
    expect(commitArg.maps).toHaveLength(1);
    expect(commitArg.maps[0].youtube_url).toBe(
      "https://www.youtube.com/watch?v=def98765432",
    );
    expect(commitArg.maps[0].youtube_section).toBe("00:10:00-00:55:00");
    expect(commitArg.maps[0].player_stats[0].player_name).toBe("DerkeEdited");

    // Switch to LOCAL IMPORT tab
    await user.click(screen.getByRole("tab", { name: /local import/i }));
    await user.click(screen.getByRole("button", { name: /browse file/i }));
    await waitFor(() => {
      expect(pickLocalVideoFile).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByDisplayValue("/videos/fnc-ascent.mp4")).toBeVisible();

    await user.type(screen.getByLabelText(/^title$/i), "Local Scrim Match");
    await user.type(screen.getByLabelText(/^tournament$/i), "Internal Scrim");
    await user.type(screen.getByLabelText(/^team a name$/i), "Fnatic");
    await user.type(screen.getByLabelText(/^team a tag$/i), "FNC");
    const teamASeriesScore = screen.getByLabelText(/^team a series score$/i);
    await user.clear(teamASeriesScore);
    await user.type(teamASeriesScore, "2");
    await user.type(screen.getByLabelText(/^team b name$/i), "Navi");
    await user.type(screen.getByLabelText(/^team b tag$/i), "NAVI");
    const teamBSeriesScore = screen.getByLabelText(/^team b series score$/i);
    await user.clear(teamBSeriesScore);
    await user.type(teamBSeriesScore, "1");

    await user.click(
      screen.getByRole("button", { name: /import local video/i }),
    );

    await waitFor(() => {
      expect(adapter.importLocalVideo).toHaveBeenCalledTimes(1);
    });
    const localArg = vi.mocked(adapter.importLocalVideo).mock.calls[0][0];
    expect(localArg.source_path).toBe("/videos/fnc-ascent.mp4");
    expect(localArg.title).toBe("Local Scrim Match");
    expect(localArg.tournament).toBe("Internal Scrim");
    expect(localArg.team_a_tag).toBe("FNC");
    expect(localArg.team_b_tag).toBe("NAVI");
    expect(localArg.team_a_series_score).toBe(2);
    expect(localArg.team_b_series_score).toBe(1);
  }, 15000);

  it("shows PC-only notice when IngestPage is opened on android runtime", () => {
    useAppStore.setState({ runtime: "android" });
    const adapter = createMockAdapter({}, "android");
    renderPage(adapter, "/ingest");

    expect(screen.getByText(/pc-only/i)).toBeVisible();
    expect(screen.getByRole("link", { name: /back to feed/i })).toBeVisible();
    expect(screen.getByRole("link", { name: /open sync/i })).toBeVisible();
  });

  it("displays PC Wi-Fi QR pairing card, 6-digit PIN, preferences form, and yt-dlp/ffmpeg health on SettingsPage", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const adapter = createMockAdapter({
      getHealth: vi.fn(async () => ({
        ...DEFAULT_HEALTH,
        ffmpeg_version: null,
      })),
    });

    renderPage(adapter, "/settings");

    // QR SVG, LAN URL, 6-digit PIN, Hub Name
    const qrSvg = await waitFor(() => {
      const svg = document.querySelector("[data-qr-code] svg");
      expect(svg).toBeTruthy();
      return svg!;
    });
    expect(qrSvg).toBeVisible();
    expect(screen.getByText("http://192.168.1.42:8742")).toBeVisible();
    expect(screen.getByText("482910")).toBeVisible();
    expect(screen.getAllByText("DESKTOP-VALORANT").length).toBeGreaterThanOrEqual(1);

    // Copy QR Payload copies raw JSON payload
    await user.click(screen.getByRole("button", { name: /copy qr payload/i }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(DEFAULT_PAIR_INFO.qr_payload);
    });
    expect(await screen.findByRole("button", { name: /copied/i })).toBeVisible();

    // Copy PIN feedback uses orange/white, never green
    await user.click(screen.getByRole("button", { name: /copy pin/i }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("482910");
    });
    expect(screen.getAllByRole("button", { name: /copied/i }).length).toBeGreaterThanOrEqual(1);

    // Health card: Online, version, yt-dlp version, Missing ffmpeg in destructive red
    expect(screen.getAllByText("Online").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("0.2.0")).toBeVisible();
    expect(screen.getByText("2026.02.15")).toBeVisible();
    const missingEl = screen.getByText("Missing");
    expect(missingEl).toBeVisible();
    expect(missingEl.className).toContain("text-destructive");

    // Preferences form controls + Save Settings
    const qualitySelect = screen.getByLabelText(/mobile sync quality/i);
    expect(qualitySelect).toHaveValue("720p_mobile");
    await user.selectOptions(qualitySelect, "original");

    const heightSelect = screen.getByLabelText(/pc max download height/i);
    await user.selectOptions(heightSelect, "1440");

    await user.click(
      screen.getByRole("button", { name: /spoiler shield default/i }),
    );
    await user.click(screen.getByRole("button", { name: /save settings/i }));

    await waitFor(() => {
      expect(adapter.updateSettings).toHaveBeenCalledWith({
        mobile_quality: "original",
        pc_max_height: "1440",
        spoiler_shield_default: false,
        hide_duration_in_spoiler: true,
      });
    });
    expect(await screen.findByText(/^saved$/i)).toBeVisible();
    expect(document.body.textContent ?? "").not.toContain("!");
  });

  it("hides Wi-Fi QR pairing card on android runtime", async () => {
    useAppStore.setState({ runtime: "android" });
    const adapter = createMockAdapter({}, "android");
    renderPage(adapter, "/settings");

    expect((await screen.findAllByText("Online")).length).toBeGreaterThanOrEqual(1);
    expect(adapter.getPairInfo).not.toHaveBeenCalled();
    expect(screen.queryByText("482910")).not.toBeInTheDocument();
  });

  it("reveals a needs_review job from the Ingest Jobs panel via getSeriesDetail when URL is not cached", async () => {
    const user = userEvent.setup();
    const adapter = createMockAdapter({
      getIngestJobs: vi.fn(async () => ({
        spoiler_shield: true,
        jobs: [
          {
            series_id: SERIES_ID,
            title: "Fnatic vs Team Heretics",
            status: "needs_review" as const,
            progress_pct: 33.3,
            needs_review: true,
          },
        ],
      })),
    });

    renderPage(adapter, "/ingest");

    const revealBtn = await screen.findByRole("button", {
      name: /reveal & edit match/i,
    });
    await user.click(revealBtn);

    await waitFor(() => {
      expect(adapter.getSeriesDetail).toHaveBeenCalledWith(
        SERIES_ID,
        false,
        true,
      );
      expect(adapter.previewVlr).toHaveBeenCalledWith(VLR_URL, false);
    });
    expect(useAppStore.getState().spoilerShield).toBe(true);
    expect(await screen.findByLabelText(/youtube candidate/i)).toBeVisible();
  });

  it("clears non-blind curator preview when global Spoiler Shield is turned back ON", async () => {
    useAppStore.getState().setSpoilerShield(false);
    const user = userEvent.setup();
    const adapter = createMockAdapter();

    renderPage(adapter, "/ingest");

    const searchInput = screen.getByLabelText(/team, tournament, or vlr\.gg url/i);
    await user.type(searchInput, VLR_URL);
    await user.click(screen.getByRole("button", { name: /^search$/i }));
    await user.click(
      await screen.findByRole("button", { name: /fnatic vs team heretics/i }),
    );
    expect(await screen.findByDisplayValue("Derke")).toBeVisible();

    await user.click(
      screen.getByRole("button", { name: /spoiler shield off/i }),
    );

    expect(useAppStore.getState().spoilerShield).toBe(true);
    expect(screen.queryByDisplayValue("Derke")).not.toBeInTheDocument();
  }, 15000);

  it("drops an in-flight non-blind previewVlr response if global Spoiler Shield is turned ON before it resolves", async () => {
    useAppStore.getState().setSpoilerShield(false);
    const user = userEvent.setup();
    const deferredPreview = createDeferred<VlrPreviewResponse>();
    const adapter = createMockAdapter({
      previewVlr: vi.fn(() => deferredPreview.promise),
    });

    renderPage(adapter, "/ingest");

    const searchInput = screen.getByLabelText(/team, tournament, or vlr\.gg url/i);
    await user.type(searchInput, VLR_URL);
    await user.click(screen.getByRole("button", { name: /^search$/i }));
    await user.click(
      await screen.findByRole("button", { name: /fnatic vs team heretics/i }),
    );

    await waitFor(() => {
      expect(adapter.previewVlr).toHaveBeenCalledWith(VLR_URL, false);
    });
    expect(screen.getByText(/loading match preview/i)).toBeVisible();

    // Flip global Spoiler Shield ON while the unshielded preview is still pending
    await user.click(
      screen.getByRole("button", { name: /spoiler shield off/i }),
    );
    expect(useAppStore.getState().spoilerShield).toBe(true);

    // Resolve the stale non-blind preview and flush microtasks
    await act(async () => {
      deferredPreview.resolve(MANUAL_PREVIEW);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByText(/curator match editor/i)).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("Derke")).not.toBeInTheDocument();
    expect(screen.queryByText(/FULL BROADCAST/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/13\s*[–-]\s*9/)).not.toBeInTheDocument();
    expect(screen.queryByText(/loading match preview/i)).not.toBeInTheDocument();
  }, 15000);

  it("prompts the user to change Hub settings when FeedPage hits Failed to fetch", async () => {
    const user = userEvent.setup();
    const adapter = createMockAdapter({
      getFeed: vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    });

    render(
      <AdapterProvider adapter={adapter}>
        <MemoryRouter initialEntries={["/"]}>
          <AppShell>
            <Routes>
              <Route path="/" element={<FeedPage />} />
              <Route path="/settings" element={<SettingsPage />} />
            </Routes>
          </AppShell>
        </MemoryRouter>
      </AdapterProvider>,
    );

    expect(await screen.findByText(/cannot reach pc hub/i)).toBeVisible();
    const settingsLink = screen.getByRole("link", {
      name: /change hub settings/i,
    });
    expect(settingsLink).toBeVisible();
    expect(document.body.textContent ?? "").not.toContain("!");

    await user.click(settingsLink);
    expect(
      await screen.findByRole("heading", { name: /^settings$/i }),
    ).toBeVisible();
  });

  it("lets the user update the PC Hub URL from SettingsPage and reconnect after Failed to fetch", async () => {
    window.localStorage.clear();
    const user = userEvent.setup();
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith("http://127.0.0.1:8742")) {
        throw new TypeError("Failed to fetch");
      }
      if (url.endsWith("/api/settings")) {
        return new Response(JSON.stringify(DEFAULT_SETTINGS), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/health")) {
        return new Response(JSON.stringify(DEFAULT_HEALTH), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/pair/info")) {
        return new Response(JSON.stringify(DEFAULT_PAIR_INFO), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not found", { status: 404 });
    });

    const adapter = new PcHttpAdapter(undefined, fetchMock);
    renderPage(adapter, "/settings");

    expect(await screen.findByText(/cannot reach pc hub/i)).toBeVisible();

    const hubUrlInput = screen.getByLabelText(/hub url/i);
    await user.clear(hubUrlInput);
    await user.type(hubUrlInput, "http://127.0.0.1:8799");
    await user.click(
      screen.getByRole("button", { name: /save & reconnect/i }),
    );

    expect(await screen.findByText("482910")).toBeVisible();
    expect(screen.queryByText(/cannot reach pc hub/i)).not.toBeInTheDocument();
    expect(document.body.textContent ?? "").not.toContain("!");
    window.localStorage.clear();
  });

  it("displays copyable firewall command and active firewall notice on SettingsPage", async () => {
    const adapter = createMockAdapter({
      getPairInfo: vi.fn(async () => ({
        ...DEFAULT_PAIR_INFO,
        firewall_active: true,
        firewall_command: "sudo ufw allow 8742/tcp && sudo ufw allow 8743/udp",
      })),
    });

    renderPage(adapter, "/settings");

    expect(await screen.findByText(/firewall active/i)).toBeVisible();
    expect(
      screen.getByText("sudo ufw allow 8742/tcp && sudo ufw allow 8743/udp"),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: /copy command/i }),
    ).toBeVisible();
    expect(document.body.textContent ?? "").not.toContain("!");
  });

  it("displays Tailscale HTTPS base_url on QrPairingCard without local LAN firewall box and supports Sign Out", async () => {
    window.localStorage.clear();
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/settings")) {
        return new Response(JSON.stringify(DEFAULT_SETTINGS), { status: 200 });
      }
      if (url.endsWith("/api/health")) {
        return new Response(JSON.stringify(DEFAULT_HEALTH), { status: 200 });
      }
      if (url.endsWith("/api/pair/info")) {
        return new Response(
          JSON.stringify({
            ...DEFAULT_PAIR_INFO,
            base_url: "https://valo-pi.tail123.ts.net",
            firewall_active: true,
            firewall_command: "sudo ufw allow 8742/tcp",
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/pair/logout")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    });

    const adapter = new PcHttpAdapter("https://valo-pi.tail123.ts.net", fetchMock);
    adapter.setAuthToken("active-pi-token");

    renderPage(adapter, "/settings");

    expect(
      await screen.findByText("https://valo-pi.tail123.ts.net"),
    ).toBeVisible();
    expect(screen.queryByText(/sudo ufw allow/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /sign out/i }),
    ).toBeVisible();
    expect(document.body.textContent ?? "").not.toContain("!");
    window.localStorage.clear();
  });

  it("shows RemoteAuthGate PIN Sign-In when server requires auth and unlocks on valid PIN", async () => {
    window.localStorage.clear();
    const { RemoteAuthGate } = await import("@/components/RemoteAuthGate");
    const user = userEvent.setup();
    let authed = false;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/pair/status")) {
        return new Response(
          JSON.stringify({
            auth_required: true,
            authenticated: authed,
            hub_name: "valo-pi5",
            server_mode: true,
            version: "0.1.0",
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/pair/pin")) {
        authed = true;
        return new Response(
          JSON.stringify({ token: "pi-session-token", hub_name: "valo-pi5" }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    });

    const adapter = new PcHttpAdapter("https://valo-pi.tail123.ts.net", fetchMock);

    render(
      <AdapterProvider adapter={adapter}>
        <MemoryRouter>
          <RemoteAuthGate>
            <div>UNLOCKED_CONTENT</div>
          </RemoteAuthGate>
        </MemoryRouter>
      </AdapterProvider>,
    );

    expect(
      await screen.findByText(/connect to valo univr server/i),
    ).toBeVisible();
    expect(screen.queryByText("UNLOCKED_CONTENT")).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(/6-digit pairing pin/i), "482910");
    await user.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await screen.findByText("UNLOCKED_CONTENT")).toBeVisible();
    expect(adapter.getAuthToken()).toBe("pi-session-token");
    expect(document.body.textContent ?? "").not.toContain("!");
    window.localStorage.clear();
  });
});
