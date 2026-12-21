import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { HardDriveUpload, Search, Shield } from "lucide-react";
import { Link } from "react-router-dom";
import { useAdapter } from "@/api/AdapterContext";
import { BlindPreviewCard } from "@/components/ingest/BlindPreviewCard";
import { CuratorEditorForm } from "@/components/ingest/CuratorEditorForm";
import { IngestJobsPanel } from "@/components/ingest/IngestJobsPanel";
import { LocalImportForm } from "@/components/ingest/LocalImportForm";
import {
  buildEditableSeries,
  buildOptionalPlayerStats,
  createInitialLocalForm,
  formatStatusLabel,
  parseOptionalInt,
  parseRequiredInt,
  todayIsoDate,
  type BlindFeedback,
  type EditableMapState,
  type EditableSeriesState,
  type IngestTab,
  type JobsState,
  type LocalImportFormState,
} from "@/components/ingest/types";
import { VlrSearchPanel } from "@/components/ingest/VlrSearchPanel";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { VALORANT_MAPS } from "@/data/valorant";
import { extractErrorMessage } from "@/lib/catalog";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/useAppStore";
import type {
  CommitMapPayload,
  CommitSeriesPayload,
  IngestJob,
  LocalImportPayload,
  PlayerStatItem,
  VlrBlindPreviewResponse,
  VlrSearchItem,
} from "@/types/models";

export function IngestPage() {
  const adapter = useAdapter();
  const runtime = useAppStore((s) => s.runtime);
  const spoilerShield = useAppStore((s) => s.spoilerShield);

  const spoilerShieldRef = useRef(spoilerShield);
  spoilerShieldRef.current = spoilerShield;

  const [activeTab, setActiveTab] = useState<IngestTab>("search");

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<{
    spoilerShield: boolean;
    items: VlrSearchItem[];
  } | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [blindPreview, setBlindPreview] =
    useState<VlrBlindPreviewResponse | null>(null);
  const [curatorSeries, setCuratorSeries] =
    useState<EditableSeriesState | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [blindStarting, setBlindStarting] = useState(false);
  const [blindFeedback, setBlindFeedback] = useState<BlindFeedback | null>(
    null,
  );
  const [seriesUrlById, setSeriesUrlById] = useState<Record<string, string>>(
    {},
  );

  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [commitNotice, setCommitNotice] = useState<string | null>(null);

  const [localForm, setLocalForm] = useState<LocalImportFormState>(() =>
    createInitialLocalForm(VALORANT_MAPS[0]),
  );
  const [importingLocal, setImportingLocal] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localNotice, setLocalNotice] = useState<string | null>(null);

  const [jobsState, setJobsState] = useState<JobsState>({
    spoilerShield,
    jobs: [],
  });
  const [jobsLoading, setJobsLoading] = useState(false);
  const [jobsError, setJobsError] = useState<string | null>(null);

  const jobsSeqRef = useRef(0);
  const previewSeqRef = useRef(0);
  const searchSeqRef = useRef(0);
  const prevShieldRef = useRef(spoilerShield);

  const hasDesktopPicker =
    typeof window !== "undefined" &&
    typeof window.valoDesktop?.pickLocalVideoFile === "function";

  const refreshJobs = useCallback(async () => {
    if (runtime === "android") return;
    const reqId = ++jobsSeqRef.current;
    setJobsLoading(true);
    setJobsError(null);
    try {
      const response = await adapter.getIngestJobs(spoilerShield);
      if (reqId !== jobsSeqRef.current) return;
      setJobsState({ spoilerShield, jobs: response.jobs });
    } catch (err) {
      if (reqId !== jobsSeqRef.current) return;
      setJobsError(extractErrorMessage(err));
    } finally {
      if (reqId === jobsSeqRef.current) {
        setJobsLoading(false);
      }
    }
  }, [adapter, runtime, spoilerShield]);

  useEffect(() => {
    void refreshJobs();
  }, [refreshJobs]);

  useEffect(() => {
    if (prevShieldRef.current !== spoilerShield) {
      previewSeqRef.current += 1;
      searchSeqRef.current += 1;
      setPreviewLoading(false);
      setSearching(false);
      if (!prevShieldRef.current && spoilerShield) {
        setCuratorSeries(null);
        setSearchResults(null);
      }
      prevShieldRef.current = spoilerShield;
    }
  }, [spoilerShield]);

  const handleSearch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchError("Enter a team name, tournament, or VLR.gg URL.");
      return;
    }
    const reqId = ++searchSeqRef.current;
    const requestedShield = spoilerShield;
    setSearching(true);
    setSearchError(null);
    setPreviewError(null);
    setBlindFeedback(null);
    setCommitNotice(null);

    try {
      const res = await adapter.searchVlr(trimmed, requestedShield);
      if (reqId !== searchSeqRef.current) return;
      if (!requestedShield && spoilerShieldRef.current) return;
      setSearchResults({ spoilerShield: requestedShield, items: res.items });
    } catch (err) {
      if (reqId !== searchSeqRef.current) return;
      setSearchError(extractErrorMessage(err));
      setSearchResults(null);
    } finally {
      if (reqId === searchSeqRef.current) {
        setSearching(false);
      }
    }
  };

  const handleSelectCandidate = async (candidate: VlrSearchItem) => {
    const reqId = ++previewSeqRef.current;
    const requestedShield = spoilerShield;
    setPreviewLoading(true);
    setPreviewError(null);
    setBlindFeedback(null);
    setCommitError(null);
    setCommitNotice(null);
    try {
      const preview = await adapter.previewVlr(
        candidate.vlr_url,
        requestedShield,
      );
      if (reqId !== previewSeqRef.current) return;
      if (preview.blind) {
        setBlindPreview(preview);
        setCuratorSeries(null);
      } else {
        if (spoilerShieldRef.current) return;
        setBlindPreview(null);
        setCuratorSeries(buildEditableSeries(preview));
      }
    } catch (err) {
      if (reqId !== previewSeqRef.current) return;
      setPreviewError(extractErrorMessage(err));
    } finally {
      if (reqId === previewSeqRef.current) {
        setPreviewLoading(false);
      }
    }
  };

  const handleStartBlindIngest = async (vlrUrl: string) => {
    setBlindStarting(true);
    setPreviewError(null);
    setBlindFeedback(null);
    try {
      const res = await adapter.startBlindIngest(vlrUrl);
      setSeriesUrlById((prev) => ({ ...prev, [res.series_id]: vlrUrl }));
      setBlindFeedback({
        vlrUrl,
        seriesId: res.series_id,
        status: res.status,
      });
      await refreshJobs();
    } catch (err) {
      setPreviewError(extractErrorMessage(err));
    } finally {
      setBlindStarting(false);
    }
  };

  const handleRevealAndEditUrl = async (vlrUrl: string) => {
    const reqId = ++previewSeqRef.current;
    setActiveTab("search");
    setPreviewLoading(true);
    setPreviewError(null);
    setCommitError(null);
    setCommitNotice(null);
    try {
      const preview = await adapter.previewVlr(vlrUrl, false);
      if (reqId !== previewSeqRef.current) return;
      if (!preview.blind) {
        setBlindPreview(null);
        setBlindFeedback(null);
        setCuratorSeries(buildEditableSeries(preview));
      }
    } catch (err) {
      if (reqId !== previewSeqRef.current) return;
      setPreviewError(extractErrorMessage(err));
    } finally {
      if (reqId === previewSeqRef.current) {
        setPreviewLoading(false);
      }
    }
  };

  const handleRevealAndEditJob = async (job: IngestJob) => {
    const knownUrl = seriesUrlById[job.series_id];
    if (knownUrl) {
      await handleRevealAndEditUrl(knownUrl);
      return;
    }
    const reqId = ++previewSeqRef.current;
    setActiveTab("search");
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const detail = await adapter.getSeriesDetail(job.series_id, false, true);
      if (reqId !== previewSeqRef.current) return;
      const url = detail.series.vlr_url;
      if (!url) {
        setPreviewError(
          "No VLR.gg URL is linked to this series. Re-search the match above to edit it.",
        );
        return;
      }
      setSeriesUrlById((prev) => ({ ...prev, [job.series_id]: url }));
      const preview = await adapter.previewVlr(url, false);
      if (reqId !== previewSeqRef.current) return;
      if (!preview.blind) {
        setBlindPreview(null);
        setBlindFeedback(null);
        setCuratorSeries(buildEditableSeries(preview));
      }
    } catch (err) {
      if (reqId !== previewSeqRef.current) return;
      setPreviewError(extractErrorMessage(err));
    } finally {
      if (reqId === previewSeqRef.current) {
        setPreviewLoading(false);
      }
    }
  };

  const handleUpdateSeries = (patch: Partial<EditableSeriesState>) => {
    setCuratorSeries((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const handleUpdateMap = <K extends keyof EditableMapState>(
    mapIdx: number,
    key: K,
    value: EditableMapState[K],
  ) => {
    setCuratorSeries((prev) => {
      if (!prev) return prev;
      const maps = prev.maps.map((m, i) =>
        i === mapIdx ? { ...m, [key]: value } : m,
      );
      return { ...prev, maps };
    });
  };

  const handleUpdatePlayer = <K extends keyof PlayerStatItem>(
    mapIdx: number,
    playerIdx: number,
    key: K,
    value: PlayerStatItem[K],
  ) => {
    setCuratorSeries((prev) => {
      if (!prev) return prev;
      const maps = prev.maps.map((m, i) => {
        if (i !== mapIdx) return m;
        const player_stats = m.player_stats.map((ps, pi) => {
          if (pi !== playerIdx) return ps;
          const next = { ...ps, [key]: value };
          next.kd_diff = next.kills - next.deaths;
          return next;
        });
        return { ...m, player_stats };
      });
      return { ...prev, maps };
    });
  };

  const handleCommitManualIngest = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!curatorSeries) return;

    const includedMaps = curatorSeries.maps.filter((m) => !m.skip);
    if (includedMaps.length === 0) {
      setCommitError("Include at least one map before committing.");
      return;
    }
    const missingUrl = includedMaps.find((m) => !m.youtube_url.trim());
    if (missingUrl) {
      setCommitError(
        `Map ${missingUrl.map_number} (${missingUrl.map_name}) requires a YouTube URL.`,
      );
      return;
    }

    const mapsPayload: CommitMapPayload[] = includedMaps.map((m) => ({
      map_number: m.map_number,
      map_name: m.map_name.trim(),
      team_a_score: m.team_a_score,
      team_b_score: m.team_b_score,
      team_a_atk_score: parseOptionalInt(m.team_a_atk_score),
      team_a_def_score: parseOptionalInt(m.team_a_def_score),
      team_b_atk_score: parseOptionalInt(m.team_b_atk_score),
      team_b_def_score: parseOptionalInt(m.team_b_def_score),
      youtube_url: m.youtube_url.trim(),
      youtube_section: m.youtube_section.trim() || null,
      player_stats: m.player_stats.map((ps) => ({
        ...ps,
        kd_diff: ps.kills - ps.deaths,
      })),
    }));

    const payload: CommitSeriesPayload = {
      vlr_match_id: curatorSeries.vlr_match_id,
      vlr_url: curatorSeries.vlr_url,
      title: curatorSeries.title.trim(),
      tournament: curatorSeries.tournament.trim(),
      stage: curatorSeries.stage.trim() || null,
      match_date: curatorSeries.match_date.trim(),
      format: curatorSeries.format,
      team_a_name: curatorSeries.team_a_name.trim(),
      team_a_tag: curatorSeries.team_a_tag.trim(),
      team_b_name: curatorSeries.team_b_name.trim(),
      team_b_tag: curatorSeries.team_b_tag.trim(),
      team_a_series_score: curatorSeries.team_a_series_score,
      team_b_series_score: curatorSeries.team_b_series_score,
      veto_text: curatorSeries.veto_text.trim() || null,
      maps: mapsPayload,
    };

    setCommitting(true);
    setCommitError(null);
    setCommitNotice(null);
    try {
      const res = await adapter.commitManualIngest(payload);
      if (curatorSeries.vlr_url) {
        setSeriesUrlById((prev) => ({
          ...prev,
          [res.series_id]: curatorSeries.vlr_url!,
        }));
      }
      setCommitNotice(
        `Queued ${res.maps.length} map${res.maps.length === 1 ? "" : "s"} for download.`,
      );
      setCuratorSeries(null);
      await refreshJobs();
    } catch (err) {
      setCommitError(extractErrorMessage(err));
    } finally {
      setCommitting(false);
    }
  };

  const handleBrowseLocalFile = async () => {
    if (!window.valoDesktop?.pickLocalVideoFile) return;
    const selected = await window.valoDesktop.pickLocalVideoFile();
    if (selected) {
      setLocalForm((prev) => ({ ...prev, source_path: selected }));
    }
  };

  const handleLocalChangeAgent = (
    side: "A" | "B",
    idx: number,
    agent: string,
  ) => {
    setLocalForm((prev) => {
      const key = side === "A" ? "team_a_agents" : "team_b_agents";
      const next = [...prev[key]];
      next[idx] = agent;
      return { ...prev, [key]: next };
    });
  };

  const handleImportLocal = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      !localForm.source_path.trim() ||
      !localForm.title.trim() ||
      !localForm.tournament.trim() ||
      !localForm.team_a_name.trim() ||
      !localForm.team_a_tag.trim() ||
      !localForm.team_b_name.trim() ||
      !localForm.team_b_tag.trim()
    ) {
      setLocalError("Fill in source path, series info, and both teams.");
      return;
    }

    const playerStats = buildOptionalPlayerStats(
      localForm.team_a_agents,
      localForm.team_b_agents,
    );

    const payload: LocalImportPayload = {
      source_path: localForm.source_path.trim(),
      title: localForm.title.trim(),
      tournament: localForm.tournament.trim(),
      stage: localForm.stage.trim() || null,
      match_date: localForm.match_date.trim() || todayIsoDate(),
      format: localForm.format,
      team_a_name: localForm.team_a_name.trim(),
      team_a_tag: localForm.team_a_tag.trim(),
      team_b_name: localForm.team_b_name.trim(),
      team_b_tag: localForm.team_b_tag.trim(),
      team_a_series_score: parseRequiredInt(localForm.team_a_series_score, 0),
      team_b_series_score: parseRequiredInt(localForm.team_b_series_score, 0),
      map_number: Math.min(
        5,
        Math.max(1, parseRequiredInt(localForm.map_number, 1)),
      ),
      map_name: localForm.map_name.trim(),
      team_a_score: parseRequiredInt(localForm.team_a_score, 0),
      team_b_score: parseRequiredInt(localForm.team_b_score, 0),
      player_stats: playerStats.length > 0 ? playerStats : undefined,
    };

    setImportingLocal(true);
    setLocalError(null);
    setLocalNotice(null);
    try {
      const res = await adapter.importLocalVideo(payload);
      setLocalNotice(
        `Imported map ${res.map_video_id} (${formatStatusLabel(res.status)}).`,
      );
      setLocalForm(createInitialLocalForm(VALORANT_MAPS[0]));
      await refreshJobs();
    } catch (err) {
      setLocalError(extractErrorMessage(err));
    } finally {
      setImportingLocal(false);
    }
  };

  if (runtime === "android") {
    return (
      <Card className="mx-auto max-w-xl">
        <CardHeader>
          <CardTitle className="text-2xl">PC-Only Ingest Studio</CardTitle>
          <CardDescription>
            Match scraping, YouTube downloads, and local video imports run on
            the PC Hub. Sync downloaded VODs from the Sync tab on Android.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          <Link
            to="/"
            className="inline-flex h-10 items-center border border-border bg-surface px-4 text-xs font-semibold uppercase tracking-wider text-foreground hover:bg-surface-hover"
          >
            Back to Feed
          </Link>
          <Link
            to="/sync"
            className="inline-flex h-10 items-center bg-primary px-4 text-xs font-semibold uppercase tracking-wider text-primary-foreground hover:bg-primary-hover"
          >
            Open Sync
          </Link>
        </CardContent>
      </Card>
    );
  }

  const activeSearchItems =
    searchResults && searchResults.spoilerShield === spoilerShield
      ? searchResults.items
      : null;

  const activeJobs =
    jobsState.spoilerShield === spoilerShield ? jobsState.jobs : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-3xl font-bold uppercase tracking-wider text-foreground">
            Ingest Studio
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {spoilerShield
              ? "Spoiler Shield is active. VLR matches use Blind Auto-Ingest unless you reveal a specific match."
              : "Curator mode enabled. Review scores, player stats, YouTube candidates, and clip ranges before download."}
          </p>
        </div>

        <div className="flex items-center gap-2 border border-border bg-card px-3 py-1.5 text-xs uppercase tracking-wider text-muted-foreground">
          <Shield className="h-3.5 w-3.5 text-primary" />
          <span>{spoilerShield ? "Blind Mode" : "Curator Mode"}</span>
        </div>
      </div>

      <div
        role="tablist"
        aria-label="Ingest source tabs"
        className="flex border-b border-border"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "search"}
          onClick={() => setActiveTab("search")}
          className={cn(
            "flex items-center gap-2 border-b-2 px-5 py-3 font-heading text-sm font-bold uppercase tracking-wider transition-colors",
            activeTab === "search"
              ? "border-primary bg-card text-primary"
              : "border-transparent text-muted-foreground hover:bg-surface-hover hover:text-foreground",
          )}
        >
          <Search className="h-4 w-4" />
          <span>VLR DEEP SEARCH</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "local"}
          onClick={() => setActiveTab("local")}
          className={cn(
            "flex items-center gap-2 border-b-2 px-5 py-3 font-heading text-sm font-bold uppercase tracking-wider transition-colors",
            activeTab === "local"
              ? "border-primary bg-card text-primary"
              : "border-transparent text-muted-foreground hover:bg-surface-hover hover:text-foreground",
          )}
        >
          <HardDriveUpload className="h-4 w-4" />
          <span>LOCAL IMPORT</span>
        </button>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div className="space-y-6 xl:col-span-8">
          {activeTab === "search" ? (
            <div className="space-y-6">
              <VlrSearchPanel
                query={searchQuery}
                onQueryChange={setSearchQuery}
                onSearch={(e) => void handleSearch(e)}
                searching={searching}
                error={searchError}
                items={activeSearchItems}
                spoilerShield={spoilerShield}
                onSelectCandidate={(item) => void handleSelectCandidate(item)}
              />

              {previewLoading && (
                <Card>
                  <CardContent className="p-6 text-sm text-muted-foreground">
                    Loading match preview...
                  </CardContent>
                </Card>
              )}

              {previewError && (
                <div
                  role="alert"
                  className="border border-destructive bg-card p-4 text-sm text-foreground"
                >
                  {previewError}
                </div>
              )}

              {commitNotice && (
                <div
                  role="status"
                  className="border border-primary bg-card p-4 text-sm text-foreground"
                >
                  {commitNotice}
                </div>
              )}

              {blindPreview && !previewLoading && (
                <BlindPreviewCard
                  preview={blindPreview}
                  starting={blindStarting}
                  feedback={blindFeedback}
                  onStartBlindIngest={(url) => void handleStartBlindIngest(url)}
                  onRevealAndEdit={(url) => void handleRevealAndEditUrl(url)}
                />
              )}

              {curatorSeries && !previewLoading && (
                <CuratorEditorForm
                  series={curatorSeries}
                  committing={committing}
                  error={commitError}
                  onUpdateSeries={handleUpdateSeries}
                  onUpdateMap={handleUpdateMap}
                  onUpdatePlayer={handleUpdatePlayer}
                  onSubmit={(e) => void handleCommitManualIngest(e)}
                  onCancel={() => {
                    setCuratorSeries(null);
                    setCommitError(null);
                  }}
                />
              )}
            </div>
          ) : (
            <LocalImportForm
              form={localForm}
              hasDesktopPicker={hasDesktopPicker}
              importing={importingLocal}
              error={localError}
              notice={localNotice}
              onChange={(patch) =>
                setLocalForm((prev) => ({ ...prev, ...patch }))
              }
              onChangeAgent={handleLocalChangeAgent}
              onBrowseFile={() => void handleBrowseLocalFile()}
              onSubmit={(e) => void handleImportLocal(e)}
            />
          )}
        </div>

        <aside className="xl:col-span-4">
          <IngestJobsPanel
            jobs={activeJobs}
            spoilerShield={spoilerShield}
            loading={jobsLoading}
            error={jobsError}
            onRefresh={() => void refreshJobs()}
            onRevealAndEditJob={(job) => void handleRevealAndEditJob(job)}
          />
        </aside>
      </div>
    </div>
  );
}
