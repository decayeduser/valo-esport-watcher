import type { FormEvent } from "react";
import { Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { VlrSearchItem } from "@/types/models";

export interface VlrSearchPanelProps {
  query: string;
  onQueryChange: (value: string) => void;
  onSearch: (event: FormEvent<HTMLFormElement>) => void;
  searching: boolean;
  error: string | null;
  items: VlrSearchItem[] | null;
  spoilerShield: boolean;
  onSelectCandidate: (candidate: VlrSearchItem) => void;
}

export function VlrSearchPanel({
  query,
  onQueryChange,
  onSearch,
  searching,
  error,
  items,
  spoilerShield,
  onSelectCandidate,
}: VlrSearchPanelProps) {
  return (
    <Card>
      <CardHeader className="border-b border-border pb-4">
        <CardTitle className="text-xl">VLR.gg Lookup</CardTitle>
        <CardDescription>
          Search by team or tournament, or paste a direct VLR.gg match URL.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 pt-5">
        <form onSubmit={onSearch} className="space-y-3">
          <div className="space-y-1.5">
            <label
              htmlFor="vlr-search-input"
              className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
            >
              Team, Tournament, or VLR.gg URL
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="vlr-search-input"
                value={query}
                onChange={(e) => onQueryChange(e.target.value)}
                placeholder="e.g. Fnatic vs Heretics or https://www.vlr.gg/..."
                className="flex-1"
              />
              <Button
                type="submit"
                disabled={searching}
                className="shrink-0 rounded-none"
              >
                <Search className="h-4 w-4" />
                <span>{searching ? "Searching..." : "Search"}</span>
              </Button>
            </div>
          </div>
        </form>

        {error && (
          <div
            role="alert"
            className="border border-destructive bg-background p-3 text-sm text-foreground"
          >
            {error}
          </div>
        )}

        {items && (
          <div className="space-y-2">
            {items.length === 0 ? (
              <p className="border border-border bg-background p-4 text-sm text-muted-foreground">
                No matching VLR.gg series found.
              </p>
            ) : (
              items.map((item) => (
                <button
                  key={item.vlr_url}
                  type="button"
                  onClick={() => onSelectCandidate(item)}
                  className="flex w-full flex-wrap items-center justify-between gap-3 border border-border bg-background p-4 text-left transition-colors hover:border-primary hover:bg-surface-hover"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="font-heading text-lg font-bold uppercase tracking-wider text-foreground">
                      {item.title}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs uppercase tracking-wider text-muted-foreground">
                      {item.tournament && <span>{item.tournament}</span>}
                      {item.stage && <span>/ {item.stage}</span>}
                      {item.match_date && (
                        <span className="font-mono tabular-nums">
                          / {item.match_date}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {item.format && (
                      <Badge variant="outline" className="text-[10px]">
                        {item.format}
                      </Badge>
                    )}
                    {!spoilerShield &&
                      item.team_a_series_score !== undefined &&
                      item.team_b_series_score !== undefined && (
                        <Badge
                          variant="default"
                          className="font-mono text-[10px]"
                        >
                          {`${item.team_a_series_score} - ${item.team_b_series_score}`}
                        </Badge>
                      )}
                  </div>
                </button>
              ))
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
