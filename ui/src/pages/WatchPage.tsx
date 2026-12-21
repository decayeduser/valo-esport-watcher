import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Lock, Shield } from "lucide-react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { useAdapter } from "@/api/AdapterContext";
import { MatchDetails } from "@/components/MatchDetails";
import { SeriesQueue } from "@/components/SeriesQueue";
import { VideoPlayer } from "@/components/VideoPlayer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { extractErrorMessage } from "@/lib/catalog";
import { useAppStore } from "@/store/useAppStore";
import type {
  MapDetailResponse,
  SeriesDetailResponse,
  SeriesSlot,
} from "@/types/models";

interface ConcludedNoticeProps {
  slot: SeriesSlot;
  onDismiss?: () => void;
}

function ConcludedNoticePanel({ slot, onDismiss }: ConcludedNoticeProps) {
  const isProtected = Boolean(slot.spoiler_protected);
  const isConcluded = Boolean(slot.series_concluded);

  let headingText: string;
  let bodyText: string;
  if (isConcluded) {
    headingText = "Series concluded";
    bodyText = `Map ${slot.map_number} was not played because the series already ended.`;
  } else if (isProtected) {
    headingText = "Series concluded";
    bodyText = `Map ${slot.map_number} is spoiler-protected until earlier maps are finished. If this series ended early, no decider map was played.`;
  } else {
    headingText = "Map unavailable";
    bodyText = `Map ${slot.map_number} is not available for playback yet.`;
  }

  return (
    <div
      role="status"
      className="flex aspect-video w-full flex-col items-center justify-center gap-4 rounded-none border border-border bg-card px-6 py-10 text-center"
    >
      {isProtected ? (
        <Shield className="h-7 w-7 text-primary" />
      ) : (
        <Lock className="h-7 w-7 text-primary" />
      )}
      <div className="space-y-1.5">
        <h2 className="font-heading text-2xl font-bold uppercase tracking-wider text-foreground">
          {headingText}
        </h2>
        <p className="max-w-md text-sm text-muted-foreground">{bodyText}</p>
      </div>
      {onDismiss && (
        <Button type="button" variant="outline" size="sm" onClick={onDismiss}>
          Back to active map
        </Button>
      )}
    </div>
  );
}

interface DetailState {
  mapId: string;
  spoilerShield: boolean;
  revealed: boolean;
  data: MapDetailResponse | null;
}

export function WatchPage() {
  const { mapId } = useParams();
  const navigate = useNavigate();
  const adapter = useAdapter();
  const spoilerShield = useAppStore((s) => s.spoilerShield);
  const revealedMapIds = useAppStore((s) => s.revealedMapIds);
  const revealMap = useAppStore((s) => s.revealMap);

  const isRevealed = Boolean(
    mapId && spoilerShield && revealedMapIds[mapId],
  );

  const [detailState, setDetailState] = useState<DetailState>({
    mapId: mapId ?? "",
    spoilerShield,
    revealed: isRevealed,
    data: null,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [concludedSlot, setConcludedSlot] = useState<SeriesSlot | null>(null);
  const [hideDurationInSpoiler, setHideDurationInSpoiler] = useState(true);
  const requestSeqRef = useRef(0);
  const latestPositionsRef = useRef<Record<string, number>>({});
  const activeMapIdRef = useRef(mapId);
  activeMapIdRef.current = mapId;

  // Reset concluded notice whenever mapId or global spoilerShield changes.
  useEffect(() => {
    setConcludedSlot(null);
  }, [mapId, spoilerShield]);

  // Read hide_duration_in_spoiler preference safely (fallback true).
  useEffect(() => {
    let cancelled = false;
    try {
      const maybePromise = adapter.getSettings?.();
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise
          .then((settings) => {
            if (!cancelled && typeof settings?.hide_duration_in_spoiler === "boolean") {
              setHideDurationInSpoiler(settings.hide_duration_in_spoiler);
            }
          })
          .catch(() => {
            // Keep spoiler-safe default true.
          });
      }
    } catch {
      // Keep spoiler-safe default true.
    }
    return () => {
      cancelled = true;
    };
  }, [adapter]);

  useEffect(() => {
    if (!mapId) {
      setLoading(false);
      setError("Missing map ID.");
      return;
    }

    const reqId = ++requestSeqRef.current;
    let cancelled = false;
    setLoading(true);
    setError(null);

    Promise.resolve(adapter.getMapDetail(mapId, spoilerShield, isRevealed))
      .then((response) => {
        if (cancelled || reqId !== requestSeqRef.current) {
          return;
        }
        setDetailState({
          mapId,
          spoilerShield,
          revealed: isRevealed,
          data: response,
        });
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled || reqId !== requestSeqRef.current) {
          return;
        }
        setDetailState({
          mapId,
          spoilerShield,
          revealed: isRevealed,
          data: null,
        });
        setError(extractErrorMessage(err));
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [adapter, mapId, spoilerShield, isRevealed, reloadNonce]);

  const safeDetail = (() => {
    const candidate = detailState.data;
    if (!candidate || !mapId || candidate.map_video.id !== mapId) {
      return null;
    }
    // Never flash unmasked stats when Spoiler Shield is ON and map is not revealed.
    if (spoilerShield && !isRevealed && !candidate.stats_masked) {
      return null;
    }
    return candidate;
  })();

  const isRevealing = Boolean(
    loading &&
      safeDetail &&
      spoilerShield &&
      isRevealed &&
      safeDetail.stats_masked,
  );

  const handleSaveProgress = useCallback(
    (positionSec: number, completed: boolean) => {
      if (!mapId) {
        return;
      }
      if (Number.isFinite(positionSec) && positionSec >= 0) {
        latestPositionsRef.current[mapId] = positionSec;
      }
      const saveResult = adapter.saveProgress(mapId, positionSec, completed);
      if (completed && spoilerShield) {
        return Promise.resolve(saveResult).then((saved) => {
          if (activeMapIdRef.current === mapId) {
            setReloadNonce((n) => n + 1);
          }
          return saved;
        });
      }
      return saveResult;
    },
    [adapter, mapId, spoilerShield],
  );

  const handleRevealStats = useCallback(() => {
    if (!mapId) {
      return;
    }
    revealMap(mapId);
  }, [mapId, revealMap]);

  const handleSelectSlot = useCallback(
    (slot: SeriesSlot) => {
      const targetId = slot.map_id ?? slot.map_video_id;
      if (targetId) {
        setConcludedSlot(null);
        if (targetId !== mapId) {
          navigate(`/watch/${targetId}`);
        }
        return;
      }
      setConcludedSlot(slot);
    },
    [mapId, navigate],
  );

  const showInitialLoading = !safeDetail && loading && !error;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <Link
            to="/"
            className="inline-flex h-8 items-center gap-1.5 rounded-none border border-border bg-card px-3 text-xs font-semibold uppercase tracking-wider text-foreground transition-colors hover:bg-surface-hover"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Feed</span>
          </Link>
          <Link
            to="/series"
            className="inline-flex h-8 items-center rounded-none border border-border bg-card px-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
          >
            Series Archive
          </Link>
        </div>

        {spoilerShield && !isRevealed && (
          <div className="flex items-center gap-1.5 border border-border bg-card px-2.5 py-1 text-[11px] uppercase tracking-wider text-muted-foreground">
            <Shield className="h-3.5 w-3.5 text-primary" />
            <span>Spoiler Shield Active</span>
          </div>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-none border border-destructive bg-card p-4 text-sm text-foreground"
        >
          <span>{error}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            Retry
          </Button>
        </div>
      )}

      {showInitialLoading && (
        <div
          aria-busy="true"
          className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_320px]"
        >
          <div className="space-y-5">
            <div className="aspect-video w-full border border-border bg-card" />
            <div className="h-44 border border-border bg-card" />
          </div>
          <div className="h-64 border border-border bg-card" />
        </div>
      )}

      {safeDetail && mapId && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start">
          {/* Mobile order 1 / Desktop left top: Player or Series concluded panel */}
          <div className="order-1 min-w-0 lg:col-start-1 lg:row-start-1">
            {concludedSlot ? (
              <ConcludedNoticePanel
                slot={concludedSlot}
                onDismiss={() => setConcludedSlot(null)}
              />
            ) : (
              <VideoPlayer
                key={mapId}
                mapId={mapId}
                initialPositionSec={
                  latestPositionsRef.current[mapId] ??
                  safeDetail.watch_progress?.position_sec ??
                  safeDetail.map_video.watch_progress?.position_sec ??
                  0
                }
                spoilerShield={spoilerShield && !isRevealed}
                hideDuration={hideDurationInSpoiler}
                onSaveProgress={handleSaveProgress}
              />
            )}
          </div>

          {/* Mobile order 2 / Desktop right sidebar: Series Queue */}
          <div className="order-2 min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1">
            <SeriesQueue
              format={safeDetail.series.format}
              slots={safeDetail.slots}
              activeMapId={concludedSlot ? null : mapId}
              selectedUnplayedMapNumber={concludedSlot?.map_number ?? null}
              onSelectSlot={handleSelectSlot}
            />
          </div>

          {/* Mobile order 3 / Desktop left bottom: Match Details */}
          <div className="order-3 min-w-0 lg:col-start-1 lg:row-start-2">
            <MatchDetails
              detail={safeDetail}
              onRevealStats={handleRevealStats}
              revealing={isRevealing}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function findFirstPlayableMapId(detail: SeriesDetailResponse): string | null {
  const orderedSlots = [...detail.slots].sort(
    (a, b) => a.map_number - b.map_number,
  );
  for (const slot of orderedSlots) {
    const candidateId = slot.map_id ?? slot.map_video_id;
    if (candidateId && slot.available !== false) {
      return candidateId;
    }
  }
  const readyMap = [...detail.maps]
    .sort((a, b) => a.map_number - b.map_number)
    .find((m) => m.status === "ready");
  return readyMap?.id ?? null;
}

export function SeriesDetailPage() {
  const { seriesId } = useParams();
  const navigate = useNavigate();
  const adapter = useAdapter();
  const spoilerShield = useAppStore((s) => s.spoilerShield);

  const [detail, setDetail] = useState<SeriesDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [concludedSlot, setConcludedSlot] = useState<SeriesSlot | null>(null);

  useEffect(() => {
    if (!seriesId) {
      setLoading(false);
      setError("Missing series ID.");
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setConcludedSlot(null);

    Promise.resolve(adapter.getSeriesDetail(seriesId, spoilerShield))
      .then((response) => {
        if (cancelled) {
          return;
        }
        setDetail(response);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) {
          return;
        }
        setError(extractErrorMessage(err));
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [adapter, seriesId, spoilerShield]);

  const playableMapId = detail ? findFirstPlayableMapId(detail) : null;
  if (playableMapId) {
    return <Navigate to={`/watch/${playableMapId}`} replace />;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Link
          to="/series"
          className="inline-flex h-8 items-center gap-1.5 rounded-none border border-border bg-card px-3 text-xs font-semibold uppercase tracking-wider text-foreground transition-colors hover:bg-surface-hover"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Series Archive</span>
        </Link>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-none border border-destructive bg-card p-4 text-sm text-foreground"
        >
          {error}
        </div>
      )}

      {loading && !error && (
        <div
          aria-busy="true"
          className="h-56 rounded-none border border-border bg-card"
        />
      )}

      {!loading && !error && detail && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-4">
            <div className="rounded-none border border-border bg-card p-5">
              <div className="flex flex-wrap items-center gap-2 text-xs uppercase tracking-wider text-muted-foreground">
                <Badge variant="default" className="text-[10px]">
                  {detail.series.format}
                </Badge>
                <span>{detail.series.tournament}</span>
                {detail.series.stage && (
                  <>
                    <span aria-hidden="true">/</span>
                    <span>{detail.series.stage}</span>
                  </>
                )}
                <span aria-hidden="true">/</span>
                <span className="font-mono tabular-nums">
                  {detail.series.match_date}
                </span>
              </div>
              <h1 className="mt-2 font-heading text-3xl font-bold uppercase tracking-wider text-foreground">
                {detail.series.title}
              </h1>
              <p className="mt-1 text-sm text-muted-foreground">
                {`${detail.series.team_a_name} (${detail.series.team_a_tag}) vs ${detail.series.team_b_name} (${detail.series.team_b_tag})`}
              </p>
            </div>

            {concludedSlot ? (
              <ConcludedNoticePanel
                slot={concludedSlot}
                onDismiss={() => setConcludedSlot(null)}
              />
            ) : (
              <div className="rounded-none border border-border bg-card px-6 py-10 text-center">
                <p className="font-heading text-xl font-bold uppercase tracking-wider text-foreground">
                  No playable map ready yet
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Select a slot in the series queue to inspect its status.
                </p>
              </div>
            )}
          </div>

          <SeriesQueue
            format={detail.series.format}
            slots={detail.slots}
            activeMapId={null}
            selectedUnplayedMapNumber={concludedSlot?.map_number ?? null}
            onSelectSlot={(slot) => {
              const targetId = slot.map_id ?? slot.map_video_id;
              if (targetId && slot.available !== false) {
                navigate(`/watch/${targetId}`);
              } else {
                setConcludedSlot(slot);
              }
            }}
          />
        </div>
      )}
    </div>
  );
}
