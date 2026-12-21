import { useEffect, useMemo, useRef, useState } from "react";
import { Shield } from "lucide-react";
import { useAdapter } from "@/api/AdapterContext";
import { MapFeedCard, SeriesFeedCard } from "@/components/FeedCard";
import { FilterBar } from "@/components/FilterBar";
import { Button } from "@/components/ui/button";
import {
  buildCatalogQueryParams,
  extractErrorMessage,
  matchesAdditionalAgents,
} from "@/lib/catalog";
import { useAppStore } from "@/store/useAppStore";
import type { FeedResponse } from "@/types/models";

interface FeedState {
  spoilerShield: boolean;
  data: FeedResponse | null;
}

export function FeedPage() {
  const adapter = useAdapter();
  const spoilerShield = useAppStore((s) => s.spoilerShield);
  const filters = useAppStore((s) => s.filters);
  const resetFilters = useAppStore((s) => s.resetFilters);

  const [feedState, setFeedState] = useState<FeedState>({
    spoilerShield,
    data: null,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    const reqId = ++requestSeqRef.current;
    let cancelled = false;
    setLoading(true);
    setError(null);

    const params = buildCatalogQueryParams(filters, spoilerShield);

    adapter
      .getFeed(params)
      .then((response) => {
        if (cancelled || reqId !== requestSeqRef.current) {
          return;
        }
        setFeedState({ spoilerShield, data: response });
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled || reqId !== requestSeqRef.current) {
          return;
        }
        setFeedState({ spoilerShield, data: null });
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

  // Synchronously drop stale cards whenever spoilerShield changes so per-map
  // items never flash after flipping Spoiler Shield back ON.
  const activeFeed =
    feedState.spoilerShield === spoilerShield ? feedState.data : null;

  const extraAgents = useMemo(() => filters.agents.slice(1), [filters.agents]);

  const tournamentSuggestions = useMemo(() => {
    if (!activeFeed) return [];
    const set = new Set<string>();
    for (const item of activeFeed.items) {
      if (item.tournament) {
        set.add(item.tournament);
      }
    }
    return Array.from(set).sort();
  }, [activeFeed]);

  const visibleMaps = useMemo(() => {
    if (!activeFeed || activeFeed.mode !== "maps") {
      return [];
    }
    if (extraAgents.length === 0) {
      return activeFeed.items;
    }
    return activeFeed.items.filter((item) =>
      matchesAdditionalAgents(item.team_comps, extraAgents),
    );
  }, [activeFeed, extraAgents]);

  const showLoading = loading || (!error && activeFeed === null);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-3xl font-bold uppercase tracking-wider text-foreground">
            VOD Feed
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {spoilerShield
              ? "Series-grouped view. Match scores and decider map counts remain hidden."
              : "Per-map catalog view with full scores, IDs, and 5v5 agent compositions."}
          </p>
        </div>

        <div className="flex items-center gap-2 border border-border bg-card px-3 py-1.5 text-xs uppercase tracking-wider text-muted-foreground">
          <Shield className="h-3.5 w-3.5 text-primary" />
          <span>{spoilerShield ? "Mode: Series" : "Mode: Maps"}</span>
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
        <div
          aria-busy="true"
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
        >
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="overflow-hidden rounded-none border border-border bg-card"
            >
              <div className="aspect-video w-full bg-muted" />
              <div className="h-1 w-full bg-border" />
              <div className="space-y-2 p-4">
                <div className="h-4 w-3/4 bg-muted" />
                <div className="h-3 w-1/2 bg-muted" />
              </div>
            </div>
          ))}
        </div>
      )}

      {!showLoading && !error && activeFeed?.mode === "series" && (
        activeFeed.items.length > 0 ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {activeFeed.items.map((item) => (
              <SeriesFeedCard key={item.series_id} item={item} />
            ))}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-3 rounded-none border border-border bg-card px-6 py-12 text-center">
            <p className="font-heading text-lg font-bold uppercase tracking-wider text-foreground">
              No matching series
            </p>
            <p className="text-sm text-muted-foreground">
              Adjust filters or ingest a match to populate the archive.
            </p>
            <Button type="button" variant="outline" size="sm" onClick={resetFilters}>
              Reset Filters
            </Button>
          </div>
        )
      )}

      {!showLoading && !error && activeFeed?.mode === "maps" && (
        visibleMaps.length > 0 ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {visibleMaps.map((item) => (
              <MapFeedCard
                key={item.id}
                item={item}
                highlightedAgents={filters.agents}
              />
            ))}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-3 rounded-none border border-border bg-card px-6 py-12 text-center">
            <p className="font-heading text-lg font-bold uppercase tracking-wider text-foreground">
              No matching maps
            </p>
            <p className="text-sm text-muted-foreground">
              No ready maps match the active filter combination.
            </p>
            <Button type="button" variant="outline" size="sm" onClick={resetFilters}>
              Reset Filters
            </Button>
          </div>
        )
      )}
    </div>
  );
}
