import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Shield } from "lucide-react";
import { Link } from "react-router-dom";
import { useAdapter } from "@/api/AdapterContext";
import { FilterBar } from "@/components/FilterBar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  buildCatalogQueryParams,
  extractErrorMessage,
  formatDuration,
  matchesAdditionalAgents,
} from "@/lib/catalog";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/useAppStore";
import type {
  SeriesArchiveGroup,
  SeriesArchiveItem,
  SeriesArchiveResponse,
} from "@/types/models";

interface ArchiveState {
  spoilerShield: boolean;
  data: SeriesArchiveResponse | null;
}

function buildFallbackGroups(
  items: SeriesArchiveItem[],
): SeriesArchiveGroup[] {
  const map = new Map<string, SeriesArchiveGroup>();
  for (const item of items) {
    const key = `${item.tournament}::${item.match_date}`;
    const existing = map.get(key);
    if (existing) {
      existing.series.push(item);
    } else {
      map.set(key, {
        tournament: item.tournament,
        match_date: item.match_date,
        series: [item],
      });
    }
  }
  return Array.from(map.values());
}

export function SeriesPage() {
  const adapter = useAdapter();
  const spoilerShield = useAppStore((s) => s.spoilerShield);
  const filters = useAppStore((s) => s.filters);
  const resetFilters = useAppStore((s) => s.resetFilters);

  const [archiveState, setArchiveState] = useState<ArchiveState>({
    spoilerShield,
    data: null,
  });
  const [expandedSeriesIds, setExpandedSeriesIds] = useState<
    Record<string, boolean>
  >({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    if (spoilerShield) {
      setExpandedSeriesIds({});
    }
  }, [spoilerShield]);

  useEffect(() => {
    const reqId = ++requestSeqRef.current;
    let cancelled = false;
    setLoading(true);
    setError(null);

    const params = buildCatalogQueryParams(filters, spoilerShield);

    adapter
      .getSeriesArchive(params)
      .then((response) => {
        if (cancelled || reqId !== requestSeqRef.current) {
          return;
        }
        setArchiveState({ spoilerShield, data: response });
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled || reqId !== requestSeqRef.current) {
          return;
        }
        setArchiveState({ spoilerShield, data: null });
        setError(extractErrorMessage(err));
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    adapter,
    spoilerShield,
    filters.q,
    filters.mapName,
    filters.agents,
    filters.team,
    filters.tournament,
    filters.format,
    filters.downloadedOnly,
    reloadNonce,
  ]);

  const activeArchive =
    archiveState.spoilerShield === spoilerShield ? archiveState.data : null;

  const extraAgents = useMemo(() => filters.agents.slice(1), [filters.agents]);

  const groups = useMemo(() => {
    if (!activeArchive) return [];
    const baseGroups =
      activeArchive.groups.length > 0
        ? activeArchive.groups
        : buildFallbackGroups(activeArchive.items);

    if (spoilerShield || extraAgents.length === 0) {
      return baseGroups;
    }

    const filteredGroups: SeriesArchiveGroup[] = [];
    for (const group of baseGroups) {
      const filteredSeries: SeriesArchiveItem[] = [];
      for (const series of group.series) {
        const matchingMaps = (series.maps ?? []).filter((mapItem) =>
          matchesAdditionalAgents(mapItem.team_comps, extraAgents),
        );
        if (matchingMaps.length > 0) {
          filteredSeries.push({ ...series, maps: matchingMaps });
        }
      }
      if (filteredSeries.length > 0) {
        filteredGroups.push({ ...group, series: filteredSeries });
      }
    }
    return filteredGroups;
  }, [activeArchive, spoilerShield, extraAgents]);

  const tournamentSuggestions = useMemo(() => {
    const set = new Set<string>();
    for (const group of groups) {
      if (group.tournament) {
        set.add(group.tournament);
      }
    }
    return Array.from(set).sort();
  }, [groups]);

  const toggleExpanded = (seriesId: string) => {
    setExpandedSeriesIds((prev) => ({
      ...prev,
      [seriesId]: !prev[seriesId],
    }));
  };

  const showLoading = loading || (!error && activeArchive === null);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-3xl font-bold uppercase tracking-wider text-foreground">
            Series Archive
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {spoilerShield
              ? "Grouped by tournament and date. Select a series to open its spoiler-safe detail view."
              : "Grouped by tournament and date. Select a series to expand ordered map jump links."}
          </p>
        </div>

        <div className="flex items-center gap-2 border border-border bg-card px-3 py-1.5 text-xs uppercase tracking-wider text-muted-foreground">
          <Shield className="h-3.5 w-3.5 text-primary" />
          <span>{spoilerShield ? "Scores Hidden" : "Scores Visible"}</span>
        </div>
      </div>

      <FilterBar tournamentSuggestions={tournamentSuggestions} />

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

      {showLoading && (
        <div aria-busy="true" className="space-y-4">
          {Array.from({ length: 3 }).map((_, idx) => (
            <div
              key={idx}
              className="h-24 rounded-none border border-border bg-card"
            />
          ))}
        </div>
      )}

      {!showLoading && !error && groups.length === 0 && (
        <div className="flex flex-col items-center justify-center gap-3 rounded-none border border-border bg-card px-6 py-12 text-center">
          <p className="font-heading text-lg font-bold uppercase tracking-wider text-foreground">
            No series archived
          </p>
          <p className="text-sm text-muted-foreground">
            No series match the current filters.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={resetFilters}>
            Reset Filters
          </Button>
        </div>
      )}

      {!showLoading && !error && groups.length > 0 && (
        <div className="space-y-8">
          {groups.map((group) => (
            <section
              key={`${group.tournament}-${group.match_date}`}
              className="space-y-3"
            >
              <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border pb-2">
                <h2 className="font-heading text-2xl font-bold uppercase tracking-wider text-foreground">
                  {group.tournament}
                </h2>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {group.match_date}
                </span>
              </header>

              <div className="space-y-3">
                {group.series.map((series) => {
                  const progressClamped = Math.max(
                    0,
                    Math.min(100, Math.round(series.progress_pct)),
                  );

                  if (spoilerShield) {
                    const destination = series.resume_map_id
                      ? `/watch/${series.resume_map_id}`
                      : `/series/${series.series_id}`;
                    return (
                      <article
                        key={series.series_id}
                        className="overflow-hidden rounded-none border border-border bg-card transition-colors hover:border-border-strong hover:bg-surface-hover"
                      >
                        <Link
                          to={destination}
                          className="block p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge variant="default" className="text-[10px]">
                                  {series.format}
                                </Badge>
                                <h3 className="font-heading text-xl font-bold uppercase tracking-wider text-foreground">
                                  {series.title}
                                </h3>
                              </div>
                              <p className="mt-1 text-xs uppercase tracking-wider text-muted-foreground">
                                {series.team_a_name} ({series.team_a_tag}) vs{" "}
                                {series.team_b_name} ({series.team_b_tag})
                                {series.stage ? ` · ${series.stage}` : ""}
                              </p>
                            </div>

                            <Badge
                              variant="outline"
                              className="border-border-strong bg-background text-[10px] text-muted-foreground"
                            >
                              <Shield className="mr-1 h-3 w-3 text-primary" />
                              SCORE HIDDEN
                            </Badge>
                          </div>
                        </Link>

                        <div
                          role="progressbar"
                          aria-label={`${series.title} progress`}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={progressClamped}
                          className="h-1 w-full bg-border"
                        >
                          <div
                            className="h-full bg-primary transition-all"
                            style={{ width: `${progressClamped}%` }}
                          />
                        </div>

                        {series.resume_map_id && (
                          <div className="flex items-center justify-between border-t border-border px-4 py-2 text-[11px] uppercase tracking-wider text-muted-foreground">
                            <span className="tabular-nums">
                              {progressClamped}% watched
                            </span>
                            <Link
                              to={`/series/${series.series_id}`}
                              className="font-semibold text-foreground transition-colors hover:text-primary"
                            >
                              Series View
                            </Link>
                          </div>
                        )}
                      </article>
                    );
                  }

                  const isExpanded = Boolean(
                    expandedSeriesIds[series.series_id],
                  );
                  const orderedMaps = [...(series.maps ?? [])].sort(
                    (a, b) => a.map_number - b.map_number,
                  );
                  const mapCount =
                    extraAgents.length > 0
                      ? orderedMaps.length
                      : (series.map_count ?? orderedMaps.length);
                  const hasSeriesScore =
                    series.team_a_series_score !== null &&
                    series.team_a_series_score !== undefined &&
                    series.team_b_series_score !== null &&
                    series.team_b_series_score !== undefined;

                  return (
                    <article
                      key={series.series_id}
                      className="overflow-hidden rounded-none border border-border bg-card"
                    >
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() => toggleExpanded(series.series_id)}
                        className="flex w-full flex-wrap items-center justify-between gap-3 p-4 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="default" className="text-[10px]">
                              {series.format}
                            </Badge>
                            <h3 className="font-heading text-xl font-bold uppercase tracking-wider text-foreground">
                              {series.title}
                            </h3>
                          </div>
                          <p className="mt-1 text-xs uppercase tracking-wider text-muted-foreground">
                            {series.team_a_tag} vs {series.team_b_tag}
                            {series.stage ? ` · ${series.stage}` : ""}
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <Badge variant="muted" className="tabular-nums">
                            {`${mapCount} ${mapCount === 1 ? "map" : "maps"}`}
                          </Badge>
                          {hasSeriesScore && (
                            <Badge
                              variant="secondary"
                              className="font-mono text-xs font-bold tabular-nums"
                            >
                              {`${series.team_a_series_score} – ${series.team_b_series_score}`}
                            </Badge>
                          )}
                          {isExpanded ? (
                            <ChevronUp className="h-4 w-4 text-muted-foreground" />
                          ) : (
                            <ChevronDown className="h-4 w-4 text-muted-foreground" />
                          )}
                        </div>
                      </button>

                      <div
                        role="progressbar"
                        aria-label={`${series.title} progress`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={progressClamped}
                        className="h-1 w-full bg-border"
                      >
                        <div
                          className="h-full bg-primary transition-all"
                          style={{ width: `${progressClamped}%` }}
                        />
                      </div>

                      {isExpanded && (
                        <div className="divide-y divide-border border-t border-border bg-background">
                          {orderedMaps.length > 0 ? (
                            orderedMaps.map((mapItem) => {
                              const durationLabel = formatDuration(
                                mapItem.duration_sec,
                              );
                              const hasMapScore =
                                mapItem.team_a_score !== null &&
                                mapItem.team_b_score !== null;

                              return (
                                <Link
                                  key={mapItem.id}
                                  to={`/watch/${mapItem.id}`}
                                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  <div className="flex min-w-0 items-center gap-3">
                                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                                      {mapItem.id}
                                    </span>
                                    <span className="font-heading text-base font-bold uppercase tracking-wider text-foreground">
                                      {`MAP ${mapItem.map_number} · ${mapItem.map_name.toUpperCase()}`}
                                    </span>
                                  </div>

                                  <div className="flex items-center gap-3">
                                    {durationLabel && (
                                      <span className="font-mono text-xs tabular-nums text-muted-foreground">
                                        {durationLabel}
                                      </span>
                                    )}
                                    {hasMapScore && (
                                      <Badge
                                        variant="outline"
                                        className={cn(
                                          "font-mono text-xs font-bold tabular-nums",
                                        )}
                                      >
                                        {`${mapItem.team_a_score} – ${mapItem.team_b_score}`}
                                      </Badge>
                                    )}
                                  </div>
                                </Link>
                              );
                            })
                          ) : (
                            <p className="px-4 py-3 text-xs text-muted-foreground">
                              No maps recorded for this series.
                            </p>
                          )}

                          <div className="flex justify-end px-4 py-2">
                            <Link
                              to={`/series/${series.series_id}`}
                              className="text-xs font-semibold uppercase tracking-wider text-primary hover:underline"
                            >
                              Open Series Detail
                            </Link>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
