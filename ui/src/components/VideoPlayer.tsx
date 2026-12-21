import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import {
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
} from "lucide-react";
import { useAdapter } from "@/api/AdapterContext";
import { Button } from "@/components/ui/button";
import { extractErrorMessage } from "@/lib/catalog";
import { cn } from "@/lib/utils";

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
const SAVE_INTERVAL_MS = 5000;
const SKIP_STEP_SEC = 10;

function formatTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "0:00";
  }
  const totalSeconds = Math.floor(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");

  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(secs)}`;
  }
  return `${minutes}:${pad(secs)}`;
}

function roundPosition(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return 0;
  }
  return Math.round(seconds * 100) / 100;
}

export interface VideoPlayerProps {
  mapId: string;
  initialPositionSec?: number;
  spoilerShield?: boolean;
  hideDuration?: boolean;
  onSaveProgress?: (
    positionSec: number,
    completed: boolean,
  ) => void | Promise<unknown>;
  className?: string;
}

export function VideoPlayer({
  mapId,
  initialPositionSec = 0,
  spoilerShield = true,
  hideDuration = true,
  onSaveProgress,
  className,
}: VideoPlayerProps) {
  const adapter = useAdapter();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [loadingUrl, setLoadingUrl] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const playbackRateRef = useRef(1);
  const initialPosRef = useRef(initialPositionSec);
  const hasSeekedInitialRef = useRef(false);
  const metadataLoadedRef = useRef(false);
  const hasMovedRef = useRef(false);
  const lastSavedRef = useRef<{ pos: number; completed: boolean } | null>(null);
  const onSaveProgressRef = useRef(onSaveProgress);
  const lastLandscapeLockRef = useRef<boolean | null>(null);
  const adapterRef = useRef(adapter);

  onSaveProgressRef.current = onSaveProgress;
  initialPosRef.current = initialPositionSec;
  playbackRateRef.current = playbackRate;
  adapterRef.current = adapter;

  const applyLandscapeLock = useCallback((locked: boolean) => {
    if (lastLandscapeLockRef.current === locked) {
      return;
    }
    lastLandscapeLockRef.current = locked;
    try {
      const result = adapterRef.current.setLandscapeLock?.(locked);
      if (result && typeof result.catch === "function") {
        result.catch(() => {});
      }
    } catch {
      // Orientation lock is optional and best-effort.
    }
  }, []);

  const flushProgress = useCallback(
    (
      saveFn: VideoPlayerProps["onSaveProgress"],
      completedOverride?: boolean,
      force = false,
    ) => {
      if (!saveFn) {
        return;
      }
      const video = videoRef.current;
      const rawPos = video ? video.currentTime : currentTimeRef.current;
      const pos = roundPosition(
        Number.isFinite(rawPos) && rawPos >= 0 ? rawPos : currentTimeRef.current,
      );
      const dur = durationRef.current;
      const completed = Boolean(
        completedOverride ??
          video?.ended ??
          (dur > 0 && pos >= dur - 1),
      );

      if (!force && !hasMovedRef.current && !completed) {
        return;
      }

      const prev = lastSavedRef.current;
      if (
        prev &&
        Math.abs(prev.pos - pos) < 0.01 &&
        prev.completed === completed
      ) {
        return;
      }

      if (!prev && !completed && Math.abs(pos - roundPosition(initialPosRef.current)) < 0.01) {
        return;
      }

      lastSavedRef.current = { pos, completed };
      try {
        const res = saveFn(pos, completed);
        if (res && typeof res.catch === "function") {
          res.catch(() => {});
        }
      } catch {
        // Ignore transient save errors inside player lifecycle.
      }
    },
    [],
  );

  // Load video URL asynchronously and reset playback state when mapId changes.
  useEffect(() => {
    const saveForThisMap = onSaveProgressRef.current;
    let cancelled = false;

    setVideoUrl(null);
    setLoadingUrl(true);
    setLoadError(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);

    currentTimeRef.current = 0;
    durationRef.current = 0;
    hasSeekedInitialRef.current = false;
    metadataLoadedRef.current = false;
    hasMovedRef.current = false;
    lastSavedRef.current = null;

    Promise.resolve(adapter.getVideoUrl(mapId))
      .then((url) => {
        if (cancelled) {
          return;
        }
        setVideoUrl(url);
        setLoadingUrl(false);
      })
      .catch((err) => {
        if (cancelled) {
          return;
        }
        setLoadError(extractErrorMessage(err));
        setLoadingUrl(false);
      });

    return () => {
      cancelled = true;
      flushProgress(saveForThisMap);
    };
  }, [adapter, mapId, retryNonce, flushProgress]);

  // Resume to initialPositionSec if it arrives after loadedmetadata fired.
  useEffect(() => {
    const video = videoRef.current;
    if (
      !video ||
      !metadataLoadedRef.current ||
      hasSeekedInitialRef.current ||
      !initialPositionSec ||
      initialPositionSec <= 0
    ) {
      return;
    }
    const dur = durationRef.current;
    const clamped =
      dur > 0
        ? Math.min(initialPositionSec, Math.max(dur - 1, 0))
        : initialPositionSec;
    video.currentTime = clamped;
    currentTimeRef.current = clamped;
    setCurrentTime(clamped);
    hasSeekedInitialRef.current = true;
    lastSavedRef.current = { pos: roundPosition(clamped), completed: false };
  }, [initialPositionSec]);

  // Periodic save every 5s while playing.
  useEffect(() => {
    if (!isPlaying) {
      return;
    }
    const timer = window.setInterval(() => {
      flushProgress(onSaveProgressRef.current);
    }, SAVE_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
    };
  }, [isPlaying, flushProgress]);

  // Track fullscreen changes and release landscape lock on exit or unmount.
  useEffect(() => {
    const handleFullscreenChange = () => {
      const active = document.fullscreenElement === containerRef.current;
      setIsFullscreen(active);
      applyLandscapeLock(active);
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      if (lastLandscapeLockRef.current) {
        applyLandscapeLock(false);
      }
    };
  }, [applyLandscapeLock]);

  const handleLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    durationRef.current = dur;
    setDuration(dur);
    metadataLoadedRef.current = true;
    video.playbackRate = playbackRateRef.current;

    const resumePos = initialPosRef.current;
    if (!hasSeekedInitialRef.current && resumePos > 0) {
      const clamped =
        dur > 0 ? Math.min(resumePos, Math.max(dur - 1, 0)) : resumePos;
      video.currentTime = clamped;
      currentTimeRef.current = clamped;
      setCurrentTime(clamped);
      hasSeekedInitialRef.current = true;
      lastSavedRef.current = { pos: roundPosition(clamped), completed: false };
    }
  };

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    const next = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    if (Math.abs(next - currentTimeRef.current) > 0.01) {
      hasMovedRef.current = true;
    }
    currentTimeRef.current = next;
    setCurrentTime(next);
  };

  const handlePlay = () => {
    setIsPlaying(true);
  };

  const handlePause = () => {
    setIsPlaying(false);
    const video = videoRef.current;
    if (video?.ended) {
      return;
    }
    flushProgress(onSaveProgressRef.current, false);
  };

  const handleEnded = () => {
    setIsPlaying(false);
    hasMovedRef.current = true;
    const video = videoRef.current;
    const finalPos =
      durationRef.current > 0
        ? durationRef.current
        : video?.currentTime ?? currentTimeRef.current;
    if (video) {
      video.currentTime = finalPos;
    }
    currentTimeRef.current = finalPos;
    setCurrentTime(finalPos);
    flushProgress(onSaveProgressRef.current, true, true);
  };

  const handleTogglePlay = () => {
    const video = videoRef.current;
    if (!video || !videoUrl) {
      return;
    }
    if (video.paused || video.ended) {
      const playPromise = video.play?.();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(() => {});
      }
    } else {
      video.pause?.();
    }
  };

  const seekTo = (targetSec: number) => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    const maxSec = durationRef.current;
    const clamped =
      maxSec > 0
        ? Math.max(0, Math.min(maxSec, targetSec))
        : Math.max(0, targetSec);
    video.currentTime = clamped;
    currentTimeRef.current = clamped;
    hasMovedRef.current = true;
    setCurrentTime(clamped);
  };

  const handleSkip = (deltaSec: number) => {
    const video = videoRef.current;
    const base = video ? video.currentTime : currentTimeRef.current;
    seekTo(base + deltaSec);
  };

  const shouldHideDuration = Boolean(spoilerShield && hideDuration);
  const progressPct =
    duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;

  const handleSeekInput = (event: ChangeEvent<HTMLInputElement>) => {
    const raw = Number(event.target.value);
    if (!Number.isFinite(raw) || durationRef.current <= 0) {
      return;
    }
    if (shouldHideDuration) {
      seekTo((raw / 100) * durationRef.current);
    } else {
      seekTo(raw);
    }
  };

  const handleSpeedChange = (event: ChangeEvent<HTMLSelectElement>) => {
    const rate = Number(event.target.value);
    if (!Number.isFinite(rate) || rate <= 0) {
      return;
    }
    setPlaybackRate(rate);
    playbackRateRef.current = rate;
    if (videoRef.current) {
      videoRef.current.playbackRate = rate;
    }
  };

  const handleVideoError = () => {
    if (!videoUrl) {
      return;
    }
    setIsPlaying(false);
    setLoadError("Video playback failed or media file is unavailable.");
  };

  const handleToggleFullscreen = () => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    if (document.fullscreenElement === container) {
      const exitPromise = document.exitFullscreen?.();
      if (exitPromise && typeof exitPromise.catch === "function") {
        exitPromise.catch(() => {});
      }
      applyLandscapeLock(false);
    } else {
      applyLandscapeLock(true);
      try {
        const reqPromise = container.requestFullscreen?.();
        if (reqPromise && typeof reqPromise.catch === "function") {
          reqPromise.catch(() => {
            applyLandscapeLock(false);
          });
        }
      } catch {
        applyLandscapeLock(false);
      }
    }
  };

  const currentLabel = formatTimestamp(currentTime);
  const durationLabel = duration > 0 ? formatTimestamp(duration) : "--:--";

  return (
    <div
      ref={containerRef}
      data-video-container="true"
      className={cn(
        "flex flex-col overflow-hidden rounded-none border border-border bg-background",
        className,
      )}
    >
      <div className="relative aspect-video w-full bg-background">
        <video
          ref={videoRef}
          src={videoUrl ?? undefined}
          preload="metadata"
          playsInline
          onClick={handleTogglePlay}
          onLoadedMetadata={handleLoadedMetadata}
          onTimeUpdate={handleTimeUpdate}
          onPlay={handlePlay}
          onPause={handlePause}
          onEnded={handleEnded}
          onError={handleVideoError}
          className="h-full w-full cursor-pointer bg-background object-contain"
        />

        {loadingUrl && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/80 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Loading video stream...
          </div>
        )}

        {loadError && (
          <div
            role="alert"
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/95 p-6 text-center"
          >
            <p className="text-sm text-destructive">{loadError}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setRetryNonce((n) => n + 1)}
            >
              Retry
            </Button>
          </div>
        )}
      </div>

      {/* Custom sharp obsidian control bar */}
      <div className="rounded-none border-t border-border bg-card px-3 py-2.5">
        <div className="relative flex h-5 items-center">
          <div className="relative h-1.5 w-full bg-border">
            <div
              className="h-full bg-primary"
              style={{ width: `${progressPct}%` }}
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 h-3.5 w-2 -translate-x-1/2 -translate-y-1/2 bg-primary"
              style={{ left: `${progressPct}%` }}
            />
          </div>
          <input
            type="range"
            aria-label="Seek timeline"
            min={0}
            max={shouldHideDuration ? 100 : duration > 0 ? duration : 0}
            step={shouldHideDuration ? 0.1 : 1}
            value={shouldHideDuration ? progressPct : Math.min(currentTime, duration)}
            disabled={duration <= 0}
            onChange={handleSeekInput}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          />
        </div>

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={isPlaying ? "Pause" : "Play"}
              onClick={handleTogglePlay}
              disabled={!videoUrl}
              className="h-8 w-8 rounded-none border border-border bg-background p-0 text-foreground hover:border-primary hover:bg-surface-hover"
            >
              {isPlaying ? (
                <Pause className="h-4 w-4" />
              ) : (
                <Play className="h-4 w-4" />
              )}
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Skip back 10 seconds"
              onClick={() => handleSkip(-SKIP_STEP_SEC)}
              disabled={!videoUrl}
              className="h-8 rounded-none border border-border bg-background px-2 font-mono text-xs tabular-nums text-foreground hover:border-primary hover:bg-surface-hover"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>-10s</span>
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Skip forward 10 seconds"
              onClick={() => handleSkip(SKIP_STEP_SEC)}
              disabled={!videoUrl}
              className="h-8 rounded-none border border-border bg-background px-2 font-mono text-xs tabular-nums text-foreground hover:border-primary hover:bg-surface-hover"
            >
              <RotateCw className="h-3.5 w-3.5" />
              <span>+10s</span>
            </Button>

            <span
              data-testid="video-timestamp"
              className="ml-1 font-mono text-xs tabular-nums text-foreground"
            >
              {shouldHideDuration
                ? currentLabel
                : `${currentLabel} / ${durationLabel}`}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <label className="sr-only" htmlFor={`speed-${mapId}`}>
              Playback speed
            </label>
            <select
              id={`speed-${mapId}`}
              aria-label="Playback speed"
              value={String(playbackRate)}
              onChange={handleSpeedChange}
              className="h-8 rounded-none border border-border bg-background px-2 font-mono text-xs tabular-nums text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {PLAYBACK_RATES.map((rate) => (
                <option key={rate} value={String(rate)}>
                  {`${rate}x`}
                </option>
              ))}
            </select>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              onClick={handleToggleFullscreen}
              className="h-8 w-8 rounded-none border border-border bg-background p-0 text-foreground hover:border-primary hover:bg-surface-hover"
            >
              {isFullscreen ? (
                <Minimize className="h-4 w-4" />
              ) : (
                <Maximize className="h-4 w-4" />
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
