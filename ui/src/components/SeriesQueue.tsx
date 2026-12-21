import { Lock, Play, Shield } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { SeriesFormat, SeriesSlot } from "@/types/models";

export interface SeriesQueueProps {
  format: SeriesFormat;
  slots: SeriesSlot[];
  activeMapId: string | null;
  onSelectSlot: (slot: SeriesSlot) => void;
  selectedUnplayedMapNumber?: number | null;
  className?: string;
}

function getSlotStatusLabel(slot: SeriesSlot, isActive: boolean): string {
  if (isActive) {
    return "Playing";
  }
  if (!slot.status) {
    return slot.available === false ? "Unavailable" : "Ready";
  }
  switch (slot.status) {
    case "ready":
      return "Ready";
    case "downloading":
      return "Downloading";
    case "processing":
      return "Processing";
    case "queued":
      return "Queued";
    case "failed":
      return "Failed";
    case "needs_review":
      return "Needs review";
  }
}

export function SeriesQueue({
  format,
  slots,
  activeMapId,
  onSelectSlot,
  selectedUnplayedMapNumber = null,
  className,
}: SeriesQueueProps) {
  const orderedSlots = [...slots].sort((a, b) => a.map_number - b.map_number);

  return (
    <aside
      aria-label="Series queue"
      className={cn(
        "overflow-hidden rounded-none border border-border bg-card",
        className,
      )}
    >
      <div className="flex items-center justify-between border-b border-border bg-background px-4 py-3">
        <h2 className="font-heading text-base font-bold uppercase tracking-wider text-foreground">
          Series Queue
        </h2>
        <Badge variant="default" className="text-[10px]">
          {format}
        </Badge>
      </div>

      <div className="divide-y divide-border">
        {orderedSlots.length === 0 ? (
          <div className="px-4 py-6 text-xs text-muted-foreground">
            No map slots available for this series.
          </div>
        ) : (
          orderedSlots.map((slot) => {
            const slotMapId = slot.map_id ?? slot.map_video_id;
            const isProtected = Boolean(slot.spoiler_protected && !slotMapId);
            const isConcluded = Boolean(slot.series_concluded && !slotMapId);
            const isActive = Boolean(slotMapId && slotMapId === activeMapId);
            const isSelectedNotice = Boolean(
              !slotMapId && selectedUnplayedMapNumber === slot.map_number,
            );

            let primaryLabel: string;
            let secondaryLabel: string;

            if (isProtected) {
              primaryLabel = `MAP ${slot.map_number} · SPOILER PROTECTED`;
              secondaryLabel = "Protected slot";
            } else if (isConcluded) {
              primaryLabel = `MAP ${slot.map_number} · NOT PLAYED`;
              secondaryLabel = "Series concluded";
            } else if (slotMapId) {
              primaryLabel = slot.map_name
                ? `MAP ${slot.map_number} · ${slot.map_name.toUpperCase()}`
                : `MAP ${slot.map_number}`;
              secondaryLabel = getSlotStatusLabel(slot, isActive);
            } else {
              primaryLabel = slot.map_name
                ? `MAP ${slot.map_number} · ${slot.map_name.toUpperCase()}`
                : `MAP ${slot.map_number} · PENDING`;
              secondaryLabel = slot.status
                ? getSlotStatusLabel(slot, false)
                : "Unavailable";
            }

            return (
              <button
                key={slot.map_number}
                type="button"
                aria-current={isActive ? "true" : undefined}
                onClick={() => onSelectSlot(slot)}
                className={cn(
                  "flex w-full items-center justify-between gap-3 rounded-none border-l-2 px-4 py-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  isActive
                    ? "border-l-primary bg-surface-active text-foreground"
                    : isSelectedNotice
                      ? "border-l-primary bg-surface-hover text-foreground"
                      : "border-l-transparent bg-card text-foreground hover:bg-surface-hover",
                )}
              >
                <div className="min-w-0">
                  <div className="font-heading text-base font-bold uppercase tracking-wider text-foreground">
                    {primaryLabel}
                  </div>
                  <div
                    className={cn(
                      "mt-0.5 text-[11px] uppercase tracking-wider",
                      isActive ? "text-primary" : "text-muted-foreground",
                    )}
                  >
                    {secondaryLabel}
                  </div>
                </div>

                <div className="shrink-0">
                  {isProtected ? (
                    <Shield
                      className={cn(
                        "h-4 w-4",
                        isSelectedNotice
                          ? "text-primary"
                          : "text-muted-foreground",
                      )}
                    />
                  ) : isConcluded ? (
                    <Lock
                      className={cn(
                        "h-4 w-4",
                        isSelectedNotice
                          ? "text-primary"
                          : "text-muted-foreground",
                      )}
                    />
                  ) : isActive ? (
                    <Play className="h-4 w-4 fill-primary text-primary" />
                  ) : null}
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
