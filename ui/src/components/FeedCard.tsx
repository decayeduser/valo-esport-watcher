import { useEffect, useState } from "react";
import { Shield } from "lucide-react";
import { Link } from "react-router-dom";
import { useAdapter } from "@/api/AdapterContext";
import { Badge } from "@/components/ui/badge";
import { getAgentCode } from "@/data/valorant";
import { formatDuration, getMapProgressPct } from "@/lib/catalog";
import { cn } from "@/lib/utils";
import type { FeedMapItem, SeriesCardItem } from "@/types/models";

interface CardThumbnailProps {
  mapId: string | null;
  alt: string;
  teamATag: string;
  teamBTag: string;
  formatLabel?: string;
}

function CardThumbnail({
  mapId,
  alt,
  teamATag,
  teamBTag,
  formatLabel,
}: CardThumbnailProps) {
  const adapter = useAdapter();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setUrl(null);
    setFailed(false);

    if (!mapId) {
      return undefined;
    }

    adapter
      .getThumbnailUrl(mapId)
      .then((resolved) => {
        if (!cancelled) {
          setUrl(resolved);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [adapter, mapId]);

  if (!mapId || !url || failed) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center bg-muted px-4 text-center">
        <div className="flex items-center gap-3 font-heading text-2xl font-bold uppercase tracking-wider text-foreground">
          <span>{teamATag}</span>
          <span className="text-xs text-muted-foreground">VS</span>
          <span>{teamBTag}</span>
        </div>
        {formatLabel && (
          <span className="mt-1 font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
            {formatLabel}
          </span>
        )}
      </div>
    );
  }

  return (
    <img
      src={url}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
      className="h-full w-full object-cover"
    />
  );
}

interface ProgressStripProps {
  percent: number;
  label: string;
}

function ProgressStrip({ percent, label }: ProgressStripProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
      className="h-1 w-full bg-border"
    >
      <div
        className="h-full bg-primary transition-all"
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

export interface SeriesFeedCardProps {
  item: SeriesCardItem;
}

export function SeriesFeedCard({ item }: SeriesFeedCardProps) {
  const destination = item.resume_map_id
    ? `/watch/${item.resume_map_id}`
    : `/series/${item.series_id}`;
  const durationLabel = formatDuration(item.duration_sec);

  return (
    <article className="group flex flex-col overflow-hidden rounded-none border border-border bg-card transition-colors hover:border-border-strong hover:bg-surface-hover">
      <Link
        to={destination}
        className="flex flex-1 flex-col focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="relative aspect-video w-full overflow-hidden border-b border-border bg-muted">
          <CardThumbnail
            mapId={item.thumbnail_map_id}
            alt={item.title}
            teamATag={item.team_a_tag}
            teamBTag={item.team_b_tag}
            formatLabel={item.format}
          />
          <div className="absolute left-2 top-2 flex items-center gap-1.5">
            <Badge variant="default" className="text-[10px]">
              {item.format}
            </Badge>
            <Badge
              variant="outline"
              className="border-border-strong bg-background/90 text-[10px] text-muted-foreground"
            >
              <Shield className="mr-1 h-3 w-3 text-primary" />
              SCORE HIDDEN
            </Badge>
          </div>
          {durationLabel && (
            <span className="absolute bottom-2 right-2 border border-border bg-background/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-foreground">
              {durationLabel}
            </span>
          )}
        </div>

        <ProgressStrip
          percent={item.progress_pct}
          label={`${item.title} watch progress`}
        />

        <div className="flex flex-1 flex-col justify-between gap-3 p-4">
          <div>
            <h3 className="font-heading text-lg font-bold uppercase leading-tight tracking-wider text-foreground group-hover:text-primary">
              {item.title}
            </h3>
            <p className="mt-1 text-xs uppercase tracking-wider text-muted-foreground">
              {item.team_a_tag} vs {item.team_b_tag}
            </p>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border-subtle pt-2.5 text-xs text-muted-foreground">
            <span className="truncate">
              {item.tournament}
              {item.stage ? ` · ${item.stage}` : ""}
            </span>
            <span className="shrink-0 font-mono tabular-nums">
              {item.match_date}
            </span>
          </div>
        </div>
      </Link>

      {item.resume_map_id && (
        <div className="flex items-center justify-between border-t border-border px-4 py-2 text-[11px] uppercase tracking-wider text-muted-foreground">
          <span className="tabular-nums">
            {Math.round(item.progress_pct)}% watched
          </span>
          <Link
            to={`/series/${item.series_id}`}
            className="font-semibold text-foreground transition-colors hover:text-primary"
          >
            Series View
          </Link>
        </div>
      )}
    </article>
  );
}

interface AgentStripProps {
  teamATag: string;
  teamAAgents: string[];
  teamBTag: string;
  teamBAgents: string[];
  highlightedAgents: string[];
}

function AgentStrip({
  teamATag,
  teamAAgents,
  teamBTag,
  teamBAgents,
  highlightedAgents,
}: AgentStripProps) {
  if (teamAAgents.length === 0 && teamBAgents.length === 0) {
    return null;
  }
  const highlighted = new Set(highlightedAgents.map((a) => a.toLowerCase()));

  const renderAgents = (agents: string[]) =>
    agents.map((agent, idx) => {
      const isMatch = highlighted.has(agent.toLowerCase());
      return (
        <span
          key={`${agent}-${idx}`}
          aria-label={agent}
          title={agent}
          className={cn(
            "inline-flex h-6 min-w-8 items-center justify-center rounded-none border px-1 font-mono text-[10px] font-semibold uppercase tracking-wider",
            isMatch
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border bg-background text-muted-foreground",
          )}
        >
          {getAgentCode(agent)}
        </span>
      );
    });

  return (
    <div className="space-y-1.5 border-t border-border-subtle pt-2.5">
      <div className="flex items-center gap-1.5">
        <span className="w-8 shrink-0 font-mono text-[10px] font-semibold uppercase text-foreground">
          {teamATag}
        </span>
        <div className="flex flex-wrap gap-1">{renderAgents(teamAAgents)}</div>
      </div>
      <div className="flex items-center gap-1.5">
        <span className="w-8 shrink-0 font-mono text-[10px] font-semibold uppercase text-foreground">
          {teamBTag}
        </span>
        <div className="flex flex-wrap gap-1">{renderAgents(teamBAgents)}</div>
      </div>
    </div>
  );
}

export interface MapFeedCardProps {
  item: FeedMapItem;
  highlightedAgents?: string[];
}

export function MapFeedCard({
  item,
  highlightedAgents = [],
}: MapFeedCardProps) {
  const durationLabel = formatDuration(item.duration_sec);
  const progressPct = getMapProgressPct(item.watch_progress, item.duration_sec);
  const teamATag = item.team_a_tag ?? "A";
  const teamBTag = item.team_b_tag ?? "B";
  const hasScore =
    item.team_a_score !== null && item.team_b_score !== null;

  return (
    <article className="group flex flex-col overflow-hidden rounded-none border border-border bg-card transition-colors hover:border-border-strong hover:bg-surface-hover">
      <Link
        to={`/watch/${item.id}`}
        className="flex flex-1 flex-col focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="relative aspect-video w-full overflow-hidden border-b border-border bg-muted">
          <CardThumbnail
            mapId={item.id}
            alt={item.title}
            teamATag={teamATag}
            teamBTag={teamBTag}
            formatLabel={`${item.map_name} · MAP ${item.map_number}`}
          />
          <span className="absolute left-2 top-2 border border-border bg-background/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-foreground">
            {item.id}
          </span>
          <Badge
            variant="default"
            className="absolute bottom-2 left-2 text-[10px]"
          >
            {`${item.map_name.toUpperCase()} · MAP ${item.map_number}`}
          </Badge>
          {durationLabel && (
            <span className="absolute bottom-2 right-2 border border-border bg-background/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-foreground">
              {durationLabel}
            </span>
          )}
        </div>

        <ProgressStrip
          percent={progressPct}
          label={`${item.title} watch progress`}
        />

        <div className="flex flex-1 flex-col justify-between gap-3 p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="truncate font-heading text-lg font-bold uppercase leading-tight tracking-wider text-foreground group-hover:text-primary">
                {item.title}
              </h3>
              <p className="mt-1 text-xs uppercase tracking-wider text-muted-foreground">
                {teamATag} vs {teamBTag}
                {item.format ? ` · ${item.format}` : ""}
              </p>
            </div>
            {hasScore && (
              <Badge
                variant="secondary"
                className="shrink-0 font-mono text-xs font-bold tabular-nums"
              >
                {`${item.team_a_score} – ${item.team_b_score}`}
              </Badge>
            )}
          </div>

          <AgentStrip
            teamATag={teamATag}
            teamAAgents={item.team_comps.team_a}
            teamBTag={teamBTag}
            teamBAgents={item.team_comps.team_b}
            highlightedAgents={highlightedAgents}
          />

          <div className="flex items-center justify-between gap-2 border-t border-border-subtle pt-2.5 text-xs text-muted-foreground">
            <span className="truncate">{item.tournament ?? "Archive"}</span>
            <span className="shrink-0 font-mono tabular-nums">
              {item.match_date ?? ""}
            </span>
          </div>
        </div>
      </Link>
    </article>
  );
}
