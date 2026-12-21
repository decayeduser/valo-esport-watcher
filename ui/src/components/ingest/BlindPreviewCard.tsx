import { AlertTriangle, Eye, Shield } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { BlindFeedback } from "@/components/ingest/types";
import type { VlrBlindPreviewResponse } from "@/types/models";

export interface BlindPreviewCardProps {
  preview: VlrBlindPreviewResponse;
  starting: boolean;
  feedback: BlindFeedback | null;
  onStartBlindIngest: (vlrUrl: string) => void;
  onRevealAndEdit: (vlrUrl: string) => void;
}

export function BlindPreviewCard({
  preview,
  starting,
  feedback,
  onStartBlindIngest,
  onRevealAndEdit,
}: BlindPreviewCardProps) {
  const showFeedback = feedback !== null && feedback.vlrUrl === preview.vlr_url;

  return (
    <Card>
      <CardHeader className="border-b border-border pb-4">
        <div className="flex flex-wrap items-center gap-2 text-xs uppercase tracking-wider text-muted-foreground">
          <Badge variant="default" className="text-[10px]">
            {preview.format}
          </Badge>
          <span>{preview.tournament}</span>
          {preview.stage && (
            <>
              <span aria-hidden="true">/</span>
              <span>{preview.stage}</span>
            </>
          )}
          <span aria-hidden="true">/</span>
          <span className="font-mono tabular-nums">{preview.match_date}</span>
        </div>
        <CardTitle className="mt-2 text-2xl">{preview.title}</CardTitle>
        <CardDescription>
          Spoiler Shield is hiding map counts, scores, player stats, and YouTube
          video titles during automatic ingest.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4 pt-5">
        <Button
          type="button"
          disabled={starting}
          onClick={() => onStartBlindIngest(preview.vlr_url)}
          className="rounded-none bg-primary font-heading text-sm font-bold uppercase tracking-wider text-primary-foreground hover:bg-primary-hover"
        >
          <Shield className="h-4 w-4" />
          <span>
            {starting ? "STARTING BLIND INGEST..." : "BLIND AUTO-INGEST"}
          </span>
        </Button>

        {showFeedback &&
          (feedback.status === "needs_review" ? (
            <div
              role="alert"
              className="space-y-3 border border-destructive bg-background p-4"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                <div className="space-y-1">
                  <p className="font-heading text-base font-bold uppercase tracking-wider text-foreground">
                    Needs Review
                  </p>
                  <p className="text-sm text-muted-foreground">
                    Automatic lookup could not confirm a high-confidence
                    single-map YouTube VOD for every map. Reveal this match only
                    to pick candidates manually without turning off global
                    Spoiler Shield.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => onRevealAndEdit(feedback.vlrUrl)}
                className="rounded-none border-primary text-primary hover:bg-surface-hover"
              >
                <Eye className="h-4 w-4" />
                <span>REVEAL &amp; EDIT MATCH</span>
              </Button>
            </div>
          ) : (
            <div
              role="status"
              className="border border-primary bg-background p-4 text-sm text-foreground"
            >
              Queued for automatic download. Progress appears in Ingest Jobs.
            </div>
          ))}
      </CardContent>
    </Card>
  );
}
