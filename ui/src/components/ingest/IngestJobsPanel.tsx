import { AlertTriangle, Eye, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  formatStatusLabel,
  statusBadgeVariant,
} from "@/components/ingest/types";
import { cn } from "@/lib/utils";
import type { IngestJob } from "@/types/models";

export interface IngestJobsPanelProps {
  jobs: IngestJob[];
  spoilerShield: boolean;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onRevealAndEditJob: (job: IngestJob) => void;
}

export function IngestJobsPanel({
  jobs,
  spoilerShield,
  loading,
  error,
  onRefresh,
  onRevealAndEditJob,
}: IngestJobsPanelProps) {
  return (
    <Card>
      <CardHeader className="border-b border-border pb-4">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-xl">Ingest Jobs</CardTitle>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRefresh}
            disabled={loading}
            className="rounded-none"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </Button>
        </div>
        <CardDescription>
          {spoilerShield
            ? "Series-level download status. Per-map counts stay masked."
            : "Live series and per-map download queue."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 pt-5">
        {error && (
          <div
            role="alert"
            className="border border-destructive bg-background p-3 text-xs text-foreground"
          >
            {error}
          </div>
        )}

        {jobs.length === 0 ? (
          <p className="border border-border bg-background p-4 text-sm text-muted-foreground">
            No active or recent ingest jobs.
          </p>
        ) : (
          jobs.map((job) => {
            const pct = Math.min(100, Math.max(0, job.progress_pct));
            return (
              <div
                key={job.series_id}
                className="space-y-3 border border-border bg-background p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-heading text-base font-bold uppercase tracking-wider text-foreground">
                      {job.title}
                    </p>
                    <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {`${Math.round(pct)}%`}
                    </p>
                  </div>
                  <Badge
                    variant={statusBadgeVariant(job.status)}
                    className="shrink-0 text-[10px]"
                  >
                    {formatStatusLabel(job.status)}
                  </Badge>
                </div>

                <div className="h-1.5 w-full bg-surface">
                  <div
                    className={cn(
                      "h-full transition-all",
                      job.needs_review || job.status === "failed"
                        ? "bg-destructive"
                        : "bg-primary",
                    )}
                    style={{ width: `${pct}%` }}
                  />
                </div>

                {!spoilerShield && job.maps && job.maps.length > 0 && (
                  <div className="divide-y divide-border border border-border bg-card">
                    {job.maps.map((mapJob) => (
                      <div
                        key={mapJob.map_video_id}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                      >
                        <span className="truncate text-foreground">
                          {`Map ${mapJob.map_number} · ${mapJob.map_name}`}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                          {`${formatStatusLabel(mapJob.status)} ${Math.round(mapJob.percent)}%`}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {job.needs_review && (
                  <div className="space-y-2 border border-destructive bg-card p-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-destructive">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      <span>Needs Review</span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onRevealAndEditJob(job)}
                      className="w-full rounded-none border-primary text-primary hover:bg-surface-hover"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      <span>REVEAL &amp; EDIT MATCH</span>
                    </Button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </CardContent>
    </Card>
  );
}
