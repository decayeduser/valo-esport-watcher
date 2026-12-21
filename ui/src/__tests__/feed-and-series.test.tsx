import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdapterProvider } from "@/api/AdapterContext";
import type { PlatformAdapter } from "@/api/adapter";
import { AppShell } from "@/components/AppShell";
import { FeedPage } from "@/pages/FeedPage";
import { SeriesPage } from "@/pages/SeriesPage";
import { useAppStore } from "@/store/useAppStore";
import type {
  AppRuntime,
  FeedResponse,
  MapFeedResponse,
  SeriesArchiveResponse,
  SeriesFeedResponse,
} from "@/types/models";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const SERIES_FEED_RESPONSE: SeriesFeedResponse = {
  mode: "series",
  spoiler_shield: true,
  items: [
    {
      id: "100000000001",
      series_id: "100000000001",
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
      thumbnail_map_id: "200000000001",
      thumbnail_file_name: "200000000001.jpg",
      resume_map_id: "200000000001",
      progress_pct: 42.5,
      score_hidden: true,
      created_at: "2026-02-20T12:00:00Z",
      updated_at: "2026-02-20T12:00:00Z",
    },
    {
      id: "100000000002",
      series_id: "100000000002",
      vlr_match_id: "54322",
      vlr_url: null,
      title: "G2 vs Sentinels",
      tournament: "VCT Americas Kickoff",
      stage: "Upper Final",
      match_date: "2026-02-19",
      format: "BO5",
      team_a_name: "G2 Esports",
      team_a_tag: "G2",
      team_b_name: "Sentinels",
      team_b_tag: "SEN",
      thumbnail_map_id: null,
      thumbnail_file_name: null,
      resume_map_id: null,
      progress_pct: 0,
      score_hidden: true,
      created_at: "2026-02-19T12:00:00Z",
      updated_at: "2026-02-19T12:00:00Z",
    },
  ],
};

const MAP_FEED_RESPONSE: MapFeedResponse = {
  mode: "maps",
  spoiler_shield: false,
  items: [
    {
      id: "200000000001",
      series_id: "100000000001",
      map_number: 1,
      map_name: "Ascent",
      title: "FNC vs TH — Map 1 Ascent",
      team_a_score: 13,
      team_b_score: 9,
      team_a_atk_score: 7,
      team_a_def_score: 6,
      team_b_atk_score: 5,
      team_b_def_score: 4,
      duration_sec: 2825,
      pc_file_name: "200000000001.mp4",
      pc_file_size: 1000,
      pc_sha256: "aaa",
      mobile_file_name: "200000000001_mobile.mp4",
      mobile_file_size: 500,
      mobile_sha256: "bbb",
      thumbnail_file_name: "200000000001.jpg",
      status: "ready",
      created_at: "2026-02-20T12:00:00Z",
      updated_at: "2026-02-20T12:00:00Z",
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
      team_comps: {
        team_a: ["Jett", "Omen", "Sova", "KAY/O", "Killjoy"],
        team_b: ["Raze", "Omen", "Fade", "Breach", "Cypher"],
      },
      watch_progress: {
        map_video_id: "200000000001",
        position_sec: 1412,
        completed: false,
        updated_at: "2026-02-20T13:00:00Z",
      },
    },
    {
      id: "200000000002",
      series_id: "100000000001",
      map_number: 2,
      map_name: "Haven",
      title: "FNC vs TH — Map 2 Haven",
      team_a_score: 13,
      team_b_score: 11,
      team_a_atk_score: 6,
      team_a_def_score: 7,
      team_b_atk_score: 6,
      team_b_def_score: 5,
      duration_sec: 3120,
      pc_file_name: "200000000002.mp4",
      pc_file_size: 1000,
      pc_sha256: "ccc",
      mobile_file_name: "200000000002_mobile.mp4",
      mobile_file_size: 500,
      mobile_sha256: "ddd",
      thumbnail_file_name: "200000000002.jpg",
      status: "ready",
      created_at: "2026-02-20T12:00:00Z",
      updated_at: "2026-02-20T12:00:00Z",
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
      team_comps: {
        team_a: ["Jett", "Viper", "Sova", "Breach", "Cypher"],
        team_b: ["Neon", "Harbor", "Skye", "Gekko", "Killjoy"],
      },
      watch_progress: null,
    },
  ],
};

const SERIES_ARCHIVE_SHIELD_ON: SeriesArchiveResponse = {
  spoiler_shield: true,
  items: SERIES_FEED_RESPONSE.items,
  groups: [
    {
      tournament: "VCT EMEA Kickoff",
      match_date: "2026-02-20",
      series: [SERIES_FEED_RESPONSE.items[0]],
    },
    {
      tournament: "VCT Americas Kickoff",
      match_date: "2026-02-19",
      series: [SERIES_FEED_RESPONSE.items[1]],
    },
  ],
};

const SERIES_ARCHIVE_SHIELD_OFF: SeriesArchiveResponse = {
  spoiler_shield: false,
  items: [
    {
      ...SERIES_FEED_RESPONSE.items[0],
      score_hidden: false,
      team_a_series_score: 2,
      team_b_series_score: 0,
      map_count: 2,
      ready_map_count: 2,
      maps: MAP_FEED_RESPONSE.items,
    },
  ],
  groups: [
    {
      tournament: "VCT EMEA Kickoff",
      match_date: "2026-02-20",
      series: [
        {
          ...SERIES_FEED_RESPONSE.items[0],
          score_hidden: false,
          team_a_series_score: 2,
          team_b_series_score: 0,
          map_count: 2,
          ready_map_count: 2,
          maps: MAP_FEED_RESPONSE.items,
        },
      ],
    },
  ],
};

function createMockAdapter(
  overrides: Partial<PlatformAdapter> = {},
  runtime: AppRuntime = "pc",
): PlatformAdapter {
  return {
    runtime,
    getFeed: vi.fn(async (params) =>
      params?.spoilerShield ? SERIES_FEED_RESPONSE : MAP_FEED_RESPONSE,
    ),
    getSeriesArchive: vi.fn(async (params) =>
      params?.spoilerShield
        ? SERIES_ARCHIVE_SHIELD_ON
        : SERIES_ARCHIVE_SHIELD_OFF,
    ),
    getSeriesDetail: vi.fn(),
    getMapDetail: vi.fn(),
    saveProgress: vi.fn(),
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
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
    getPairInfo: vi.fn(),
    getHealth: vi.fn(),
    ...overrides,
  };
}

function RouteEcho({ prefix }: { prefix: string }) {
  const params = useParams();
  const id = params.mapId ?? params.seriesId ?? "";
  return <div>{`${prefix}:${id}`}</div>;
}

function renderWithShell(adapter: PlatformAdapter, initialPath = "/") {
  return render(
    <AdapterProvider adapter={adapter}>
      <MemoryRouter initialEntries={[initialPath]}>
        <AppShell>
          <Routes>
            <Route path="/" element={<FeedPage />} />
            <Route path="/series" element={<SeriesPage />} />
            <Route path="/watch/:mapId" element={<RouteEcho prefix="WATCH" />} />
            <Route
              path="/series/:seriesId"
              element={<RouteEcho prefix="SERIES" />}
            />
            <Route path="/ingest" element={<div>INGEST_VIEW</div>} />
            <Route path="/sync" element={<div>SYNC_VIEW</div>} />
            <Route path="/settings" element={<div>SETTINGS_VIEW</div>} />
          </Routes>
        </AppShell>
      </MemoryRouter>
    </AdapterProvider>,
  );
}

describe("FeedPage, SeriesPage, FilterBar, and AppShell", () => {
  afterEach(() => {
    cleanup();
  });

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

  it("renders series-grouped cards when Spoiler Shield is ON and switches to per-map cards when OFF", async () => {
    const user = userEvent.setup();
    const deferredBackOn = createDeferred<FeedResponse>();
    let callCount = 0;

    const adapter = createMockAdapter({
      getFeed: vi.fn(async (params) => {
        callCount += 1;
        if (callCount === 1) {
          return SERIES_FEED_RESPONSE;
        }
        if (params?.spoilerShield === false) {
          return MAP_FEED_RESPONSE;
        }
        return deferredBackOn.promise;
      }),
    });

    renderWithShell(adapter, "/");

    expect(await screen.findByText("Fnatic vs Team Heretics")).toBeVisible();
    expect(screen.getAllByText("SCORE HIDDEN").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("200000000001")).not.toBeInTheDocument();
    expect(screen.queryByText(/13\s*[–-]\s*9/)).not.toBeInTheDocument();
    expect(screen.queryByText(/2 maps/i)).not.toBeInTheDocument();
    expect(adapter.getFeed).toHaveBeenCalledWith(
      expect.objectContaining({ spoilerShield: true }),
    );
    await waitFor(() => {
      expect(adapter.getThumbnailUrl).toHaveBeenCalledWith("200000000001");
    });

    const progressBars = screen.getAllByRole("progressbar");
    expect(progressBars[0]).toHaveAttribute("aria-valuenow", "43");

    // Turn Spoiler Shield OFF
    const shieldToggle = screen.getByRole("button", {
      name: /spoiler shield on/i,
    });
    await user.click(shieldToggle);

    expect(await screen.findByText("200000000001")).toBeVisible();
    expect(screen.getByText(/ASCENT · MAP 1/i)).toBeVisible();
    expect(screen.getByText(/13\s*[–-]\s*9/)).toBeVisible();
    expect(screen.getByText("47:05")).toBeVisible();
    expect(screen.getAllByLabelText("Jett").length).toBeGreaterThanOrEqual(1);
    expect(adapter.getFeed).toHaveBeenLastCalledWith(
      expect.objectContaining({ spoilerShield: false }),
    );

    // Toggle Spoiler Shield back ON: stale per-map cards must vanish immediately before promise resolves
    await user.click(
      screen.getByRole("button", { name: /spoiler shield off/i }),
    );

    expect(screen.queryByText("200000000001")).not.toBeInTheDocument();
    expect(screen.queryByText(/13\s*[–-]\s*9/)).not.toBeInTheDocument();
    expect(screen.queryByText(/ASCENT · MAP 1/i)).not.toBeInTheDocument();

    deferredBackOn.resolve(SERIES_FEED_RESPONSE);
    expect(await screen.findByText("Fnatic vs Team Heretics")).toBeVisible();
    expect(screen.getAllByText("SCORE HIDDEN").length).toBeGreaterThanOrEqual(1);
  });

  it("ignores stale out-of-order map feed responses after switching Spoiler Shield back ON", async () => {
    const user = userEvent.setup();
    const staleOffResponse = createDeferred<FeedResponse>();
    const getFeed = vi.fn(async (params) => {
      if (params?.spoilerShield === false) {
        return staleOffResponse.promise;
      }
      return SERIES_FEED_RESPONSE;
    });

    const adapter = createMockAdapter({ getFeed });
    renderWithShell(adapter, "/");
    expect(await screen.findByText("Fnatic vs Team Heretics")).toBeVisible();

    await user.click(
      screen.getByRole("button", { name: /spoiler shield on/i }),
    );
    await user.click(
      screen.getByRole("button", { name: /spoiler shield off/i }),
    );

    // Old OFF response resolves after returning to ON; flush microtasks explicitly
    await act(async () => {
      staleOffResponse.resolve(MAP_FEED_RESPONSE);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(await screen.findByText("Fnatic vs Team Heretics")).toBeVisible();
    expect(screen.queryByText("200000000001")).not.toBeInTheDocument();
    expect(screen.queryByText(/13\s*[–-]\s*9/)).not.toBeInTheDocument();
  });

  it("navigates to resume map when clicking a series card with resume_map_id and to series page otherwise", async () => {
    const user = userEvent.setup();
    const adapter = createMockAdapter();
    renderWithShell(adapter, "/");

    const fncCardLink = await screen.findByRole("link", {
      name: /fnatic vs team heretics/i,
    });
    expect(fncCardLink).toHaveAttribute("href", "/watch/200000000001");

    const g2CardLink = screen.getByRole("link", { name: /g2 vs sentinels/i });
    expect(g2CardLink).toHaveAttribute("href", "/series/100000000002");

    await user.click(fncCardLink);
    expect(await screen.findByText("WATCH:200000000001")).toBeVisible();
  });

  it("filters by Map, Agent, Team, Tournament, and Format and intersects multi-agent filters client-side", async () => {
    const user = userEvent.setup();
    const adapter = createMockAdapter();
    renderWithShell(adapter, "/");
    await screen.findByText("Fnatic vs Team Heretics");

    // Select Map="Ascent"
    await user.selectOptions(screen.getByLabelText("Map"), "Ascent");
    await waitFor(() => {
      expect(adapter.getFeed).toHaveBeenLastCalledWith(
        expect.objectContaining({ mapName: "Ascent" }),
      );
    });

    // Open Agent picker and select Jett
    await user.click(screen.getByRole("button", { name: /agents/i }));
    await user.click(screen.getByRole("button", { name: /^jett$/i }));
    await waitFor(() => {
      expect(adapter.getFeed).toHaveBeenLastCalledWith(
        expect.objectContaining({ mapName: "Ascent", agentName: "Jett" }),
      );
    });

    // Team, Tournament, Format
    await user.type(screen.getByLabelText("Team"), "FNC");
    await waitFor(() => {
      expect(adapter.getFeed).toHaveBeenLastCalledWith(
        expect.objectContaining({ team: "FNC" }),
      );
    });

    await user.type(screen.getByLabelText("Tournament"), "EMEA");
    await waitFor(() => {
      expect(adapter.getFeed).toHaveBeenLastCalledWith(
        expect.objectContaining({ tournament: "EMEA" }),
      );
    });

    await user.click(screen.getByRole("button", { name: "BO3" }));
    await waitFor(() => {
      expect(adapter.getFeed).toHaveBeenLastCalledWith(
        expect.objectContaining({ format: "BO3" }),
      );
    });

    // Turn Spoiler Shield OFF and select second agent Omen -> intersects client-side
    await user.click(
      screen.getByRole("button", { name: /spoiler shield on/i }),
    );
    expect(await screen.findByText("200000000001")).toBeVisible();
    expect(screen.getByText("200000000002")).toBeVisible();

    // Agent panel stays open for multi-select; select second agent Omen -> intersects client-side
    await user.click(screen.getByRole("button", { name: /^omen$/i }));

    // Map 1 (Ascent) has Jett + Omen; Map 2 (Haven) has Jett without Omen
    await waitFor(() => {
      expect(screen.getByText("200000000001")).toBeVisible();
      expect(screen.queryByText("200000000002")).not.toBeInTheDocument();
    });
  });

  it("renders SeriesPage grouped by Tournament and handles Shield ON vs OFF click behavior", async () => {
    const user = userEvent.setup();
    const adapter = createMockAdapter();
    renderWithShell(adapter, "/series");

    expect(await screen.findByText("VCT EMEA Kickoff")).toBeVisible();
    expect(screen.getByText("VCT Americas Kickoff")).toBeVisible();
    expect(screen.getAllByText("SCORE HIDDEN").length).toBe(2);
    expect(screen.queryByText(/2\s*[–-]\s*0/)).not.toBeInTheDocument();
    expect(screen.queryByText(/2 maps/i)).not.toBeInTheDocument();

    // Shield ON: series link navigates to /watch/:resume_map_id, or falls back to /series/:seriesId when null
    const fncSeriesLink = screen.getByRole("link", {
      name: /fnatic vs team heretics/i,
    });
    expect(fncSeriesLink).toHaveAttribute("href", "/watch/200000000001");

    const g2SeriesLink = screen.getByRole("link", {
      name: /g2 vs sentinels/i,
    });
    expect(g2SeriesLink).toHaveAttribute("href", "/series/100000000002");

    // Sibling Series View link stays accessible when resume_map_id exists
    expect(screen.getByRole("link", { name: /series view/i })).toHaveAttribute(
      "href",
      "/series/100000000001",
    );

    // Turn Spoiler Shield OFF: shows series score and map count; clicking expands ordered map jump links
    await user.click(
      screen.getByRole("button", { name: /spoiler shield on/i }),
    );
    const expandBtn = await screen.findByRole("button", {
      name: /fnatic vs team heretics/i,
    });
    expect(screen.getByText(/2\s*[–-]\s*0/)).toBeVisible();
    expect(screen.getByText(/2 maps/i)).toBeVisible();
    expect(screen.queryByText(/ASCENT · MAP 1/i)).not.toBeInTheDocument();

    await user.click(expandBtn);
    const map1Link = await screen.findByRole("link", {
      name: /map 1.*ascent/i,
    });
    expect(map1Link).toHaveAttribute("href", "/watch/200000000001");
    expect(
      within(map1Link).getByText(/13\s*[–-]\s*9/),
    ).toBeVisible();

    const map2Link = screen.getByRole("link", { name: /map 2.*haven/i });
    expect(map2Link).toHaveAttribute("href", "/watch/200000000002");
  });

  it("intersects multi-agent filters on SeriesPage when Spoiler Shield is OFF", async () => {
    const user = userEvent.setup();
    const archiveWithTwoSeries: SeriesArchiveResponse = {
      spoiler_shield: false,
      items: [
        ...SERIES_ARCHIVE_SHIELD_OFF.items,
        {
          ...SERIES_FEED_RESPONSE.items[1],
          score_hidden: false,
          team_a_series_score: 2,
          team_b_series_score: 1,
          map_count: 1,
          ready_map_count: 1,
          maps: [
            {
              ...MAP_FEED_RESPONSE.items[1],
              id: "200000000099",
              series_id: "100000000002",
              map_number: 1,
            },
          ],
        },
      ],
      groups: [
        ...SERIES_ARCHIVE_SHIELD_OFF.groups,
        {
          tournament: "VCT Americas Kickoff",
          match_date: "2026-02-19",
          series: [
            {
              ...SERIES_FEED_RESPONSE.items[1],
              score_hidden: false,
              team_a_series_score: 2,
              team_b_series_score: 1,
              map_count: 1,
              ready_map_count: 1,
              maps: [
                {
                  ...MAP_FEED_RESPONSE.items[1],
                  id: "200000000099",
                  series_id: "100000000002",
                  map_number: 1,
                },
              ],
            },
          ],
        },
      ],
    };

    const adapter = createMockAdapter({
      getSeriesArchive: vi.fn(async () => archiveWithTwoSeries),
    });

    useAppStore.getState().setSpoilerShield(false);
    renderWithShell(adapter, "/series");

    expect(await screen.findByText("Fnatic vs Team Heretics")).toBeVisible();
    expect(screen.getByText("G2 vs Sentinels")).toBeVisible();

    await user.click(screen.getByRole("button", { name: /agents/i }));
    await user.click(screen.getByRole("button", { name: /^jett$/i }));
    await user.click(screen.getByRole("button", { name: /^omen$/i }));

    // FNC vs TH Map 1 has Jett + Omen; Map 2 (Jett without Omen) and G2 vs SEN (Jett without Omen) are filtered out
    await waitFor(() => {
      expect(screen.getByText("Fnatic vs Team Heretics")).toBeVisible();
      expect(screen.queryByText("G2 vs Sentinels")).not.toBeInTheDocument();
    });

    expect(screen.getByText(/1 map/i)).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: /fnatic vs team heretics/i }),
    );
    expect(
      await screen.findByRole("link", { name: /map 1.*ascent/i }),
    ).toBeVisible();
    expect(
      screen.queryByRole("link", { name: /map 2.*haven/i }),
    ).not.toBeInTheDocument();
  });

  it("shows Downloaded Only filter only on Android and forwards downloadedOnly to adapters", async () => {
    const user = userEvent.setup();
    const pcAdapter = createMockAdapter({}, "pc");
    const { unmount } = renderWithShell(pcAdapter, "/");
    await screen.findByText("Fnatic vs Team Heretics");
    expect(
      screen.queryByRole("button", { name: /downloaded only/i }),
    ).not.toBeInTheDocument();
    unmount();

    const androidAdapter = createMockAdapter({}, "android");
    renderWithShell(androidAdapter, "/");
    await screen.findByText("Fnatic vs Team Heretics");

    const downloadedBtn = screen.getByRole("button", {
      name: /downloaded only/i,
    });
    expect(downloadedBtn).toHaveAttribute("aria-pressed", "false");
    await user.click(downloadedBtn);

    expect(downloadedBtn).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => {
      expect(androidAdapter.getFeed).toHaveBeenLastCalledWith(
        expect.objectContaining({ downloadedOnly: true }),
      );
    });
  });

  it("shows Ingest tab on PC runtime and Sync tab on Android runtime", async () => {
    const pcAdapter = createMockAdapter({}, "pc");
    const { unmount } = renderWithShell(pcAdapter, "/");
    expect(screen.getAllByRole("link", { name: /ingest/i }).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole("link", { name: /sync/i })).not.toBeInTheDocument();
    unmount();

    const androidAdapter = createMockAdapter({}, "android");
    renderWithShell(androidAdapter, "/");
    await waitFor(() => {
      expect(screen.getAllByRole("link", { name: /sync/i }).length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.queryByRole("link", { name: /ingest/i })).not.toBeInTheDocument();
  });

  it("uses zero exclamation marks in rendered UI copy", async () => {
    const adapter = createMockAdapter();
    renderWithShell(adapter, "/");
    await screen.findByText("Fnatic vs Team Heretics");
    expect(document.body.textContent ?? "").not.toContain("!");
  });
});
