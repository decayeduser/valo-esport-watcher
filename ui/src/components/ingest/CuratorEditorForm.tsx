import type { FormEvent } from "react";
import { AlertTriangle } from "lucide-react";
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
import {
  COMPACT_INPUT_CLASS,
  SELECT_CLASS,
  formatCandidateOptionLabel,
  isFullBroadcastCandidate,
  parseOptionalInt,
  parseRequiredInt,
  type EditableMapState,
  type EditableSeriesState,
} from "@/components/ingest/types";
import { SERIES_FORMATS, VALORANT_AGENTS, VALORANT_MAPS } from "@/data/valorant";
import { cn } from "@/lib/utils";
import type { PlayerStatItem, SeriesFormat } from "@/types/models";

export interface CuratorEditorFormProps {
  series: EditableSeriesState;
  committing: boolean;
  error: string | null;
  onUpdateSeries: (patch: Partial<EditableSeriesState>) => void;
  onUpdateMap: <K extends keyof EditableMapState>(
    mapIdx: number,
    key: K,
    value: EditableMapState[K],
  ) => void;
  onUpdatePlayer: <K extends keyof PlayerStatItem>(
    mapIdx: number,
    playerIdx: number,
    key: K,
    value: PlayerStatItem[K],
  ) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

export function CuratorEditorForm({
  series,
  committing,
  error,
  onUpdateSeries,
  onUpdateMap,
  onUpdatePlayer,
  onSubmit,
  onCancel,
}: CuratorEditorFormProps) {
  return (
    <form onSubmit={onSubmit} className="space-y-6">
      <Card>
        <CardHeader className="border-b border-border pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-xl">Curator Match Editor</CardTitle>
            <Badge variant="outline" className="text-[10px]">
              {series.format}
            </Badge>
          </div>
          <CardDescription>
            Review series metadata, swap YouTube VOD candidates, set optional
            clip ranges, or edit player statistics.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-4 pt-5 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1.5 sm:col-span-2">
            <label
              htmlFor="curator-title"
              className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
            >
              Series Title
            </label>
            <Input
              id="curator-title"
              value={series.title}
              onChange={(e) => onUpdateSeries({ title: e.target.value })}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="curator-format"
              className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
            >
              Format
            </label>
            <select
              id="curator-format"
              value={series.format}
              onChange={(e) =>
                onUpdateSeries({ format: e.target.value as SeriesFormat })
              }
              className={SELECT_CLASS}
            >
              {SERIES_FORMATS.map((fmt) => (
                <option key={fmt} value={fmt}>
                  {fmt}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="curator-tournament"
              className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
            >
              Tournament
            </label>
            <Input
              id="curator-tournament"
              value={series.tournament}
              onChange={(e) => onUpdateSeries({ tournament: e.target.value })}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="curator-stage"
              className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
            >
              Stage
            </label>
            <Input
              id="curator-stage"
              value={series.stage}
              onChange={(e) => onUpdateSeries({ stage: e.target.value })}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="curator-date"
              className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
            >
              Match Date
            </label>
            <Input
              id="curator-date"
              value={series.match_date}
              onChange={(e) => onUpdateSeries({ match_date: e.target.value })}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="curator-team-a-score"
              className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
            >
              {`${series.team_a_tag} Series Score`}
            </label>
            <Input
              id="curator-team-a-score"
              type="number"
              min={0}
              value={series.team_a_series_score}
              onChange={(e) =>
                onUpdateSeries({
                  team_a_series_score: parseRequiredInt(e.target.value, 0),
                })
              }
              className="tabular-nums"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="curator-team-b-score"
              className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
            >
              {`${series.team_b_tag} Series Score`}
            </label>
            <Input
              id="curator-team-b-score"
              type="number"
              min={0}
              value={series.team_b_series_score}
              onChange={(e) =>
                onUpdateSeries({
                  team_b_series_score: parseRequiredInt(e.target.value, 0),
                })
              }
              className="tabular-nums"
            />
          </div>
        </CardContent>
      </Card>

      {series.maps.map((mapItem, mapIdx) => {
        const selectedCandidate = mapItem.youtube_candidates.find(
          (c) => c.url === mapItem.youtube_url,
        );
        const hasFullBroadcastWarning =
          selectedCandidate !== undefined &&
          isFullBroadcastCandidate(selectedCandidate);

        return (
          <Card
            key={`${mapItem.map_number}-${mapIdx}`}
            className={cn(mapItem.skip ? "opacity-60" : undefined)}
          >
            <CardHeader className="border-b border-border pb-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <CardTitle className="text-lg">
                  {`Map ${mapItem.map_number} — ${mapItem.map_name}`}
                </CardTitle>
                <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={mapItem.skip}
                    onChange={(e) =>
                      onUpdateMap(mapIdx, "skip", e.target.checked)
                    }
                    className="h-4 w-4 rounded-none border border-border bg-background accent-primary"
                  />
                  <span>Skip map</span>
                </label>
              </div>
            </CardHeader>

            {!mapItem.skip && (
              <CardContent className="space-y-5 pt-5">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`map-${mapIdx}-name`}
                      className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      Map Name
                    </label>
                    <select
                      id={`map-${mapIdx}-name`}
                      value={mapItem.map_name}
                      onChange={(e) =>
                        onUpdateMap(mapIdx, "map_name", e.target.value)
                      }
                      className={SELECT_CLASS}
                    >
                      {VALORANT_MAPS.map((mapName) => (
                        <option key={mapName} value={mapName}>
                          {mapName}
                        </option>
                      ))}
                      {!VALORANT_MAPS.includes(mapItem.map_name) && (
                        <option value={mapItem.map_name}>
                          {mapItem.map_name}
                        </option>
                      )}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor={`map-${mapIdx}-score-a`}
                      className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      {`${series.team_a_tag} Score`}
                    </label>
                    <Input
                      id={`map-${mapIdx}-score-a`}
                      type="number"
                      min={0}
                      value={mapItem.team_a_score}
                      onChange={(e) =>
                        onUpdateMap(
                          mapIdx,
                          "team_a_score",
                          parseRequiredInt(e.target.value, 0),
                        )
                      }
                      className="tabular-nums"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor={`map-${mapIdx}-score-b`}
                      className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      {`${series.team_b_tag} Score`}
                    </label>
                    <Input
                      id={`map-${mapIdx}-score-b`}
                      type="number"
                      min={0}
                      value={mapItem.team_b_score}
                      onChange={(e) =>
                        onUpdateMap(
                          mapIdx,
                          "team_b_score",
                          parseRequiredInt(e.target.value, 0),
                        )
                      }
                      className="tabular-nums"
                    />
                  </div>
                </div>

                <div className="space-y-4 border border-border bg-background p-4">
                  {mapItem.youtube_candidates.length > 0 && (
                    <div className="space-y-1.5">
                      <label
                        htmlFor={`map-${mapIdx}-yt-candidate`}
                        className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                      >
                        YouTube Candidate
                      </label>
                      <select
                        id={`map-${mapIdx}-yt-candidate`}
                        value={
                          mapItem.youtube_candidates.some(
                            (c) => c.url === mapItem.youtube_url,
                          )
                            ? mapItem.youtube_url
                            : ""
                        }
                        onChange={(e) => {
                          if (e.target.value) {
                            onUpdateMap(mapIdx, "youtube_url", e.target.value);
                          }
                        }}
                        className={SELECT_CLASS}
                      >
                        <option value="">
                          Select a ranked candidate or paste a URL
                        </option>
                        {mapItem.youtube_candidates.map((cand) => (
                          <option key={cand.url} value={cand.url}>
                            {formatCandidateOptionLabel(cand)}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {hasFullBroadcastWarning && (
                    <div className="flex items-start gap-2 border border-primary bg-card p-3 text-xs text-foreground">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                      <span>
                        Selected candidate exceeds 120 minutes (possible full
                        broadcast). Enter a clip range below or pick a
                        single-map VOD.
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div className="space-y-1.5 sm:col-span-2">
                      <label
                        htmlFor={`map-${mapIdx}-yt-url`}
                        className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                      >
                        Custom YouTube URL
                      </label>
                      <Input
                        id={`map-${mapIdx}-yt-url`}
                        value={mapItem.youtube_url}
                        onChange={(e) =>
                          onUpdateMap(mapIdx, "youtube_url", e.target.value)
                        }
                        placeholder="https://www.youtube.com/watch?v=..."
                        className="font-mono text-xs"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor={`map-${mapIdx}-clip-range`}
                        className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                      >
                        Clip Range (optional)
                      </label>
                      <Input
                        id={`map-${mapIdx}-clip-range`}
                        value={mapItem.youtube_section}
                        onChange={(e) =>
                          onUpdateMap(mapIdx, "youtube_section", e.target.value)
                        }
                        placeholder="HH:MM:SS-HH:MM:SS"
                        className="font-mono text-xs tabular-nums"
                      />
                    </div>
                  </div>
                </div>

                {mapItem.player_stats.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="font-heading text-sm font-bold uppercase tracking-wider text-foreground">
                      Player Stats
                    </h4>
                    <div className="overflow-x-auto border border-border">
                      <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-border bg-background text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                            <th className="px-2 py-2">Team</th>
                            <th className="px-2 py-2">Player</th>
                            <th className="px-2 py-2">Agent</th>
                            <th className="px-2 py-2">ACS</th>
                            <th className="px-2 py-2">K</th>
                            <th className="px-2 py-2">D</th>
                            <th className="px-2 py-2">A</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {mapItem.player_stats.map((ps, playerIdx) => (
                            <tr
                              key={`${ps.team_side}-${ps.slot_order}-${playerIdx}`}
                            >
                              <td className="px-2 py-1.5 font-mono text-muted-foreground">
                                {ps.team_side === "A"
                                  ? series.team_a_tag
                                  : series.team_b_tag}
                              </td>
                              <td className="px-2 py-1.5">
                                <input
                                  aria-label={`Map ${mapItem.map_number} player ${playerIdx + 1} name`}
                                  value={ps.player_name}
                                  onChange={(e) =>
                                    onUpdatePlayer(
                                      mapIdx,
                                      playerIdx,
                                      "player_name",
                                      e.target.value,
                                    )
                                  }
                                  className={COMPACT_INPUT_CLASS}
                                />
                              </td>
                              <td className="px-2 py-1.5">
                                <select
                                  aria-label={`Map ${mapItem.map_number} player ${playerIdx + 1} agent`}
                                  value={ps.agent_name}
                                  onChange={(e) =>
                                    onUpdatePlayer(
                                      mapIdx,
                                      playerIdx,
                                      "agent_name",
                                      e.target.value,
                                    )
                                  }
                                  className={COMPACT_INPUT_CLASS}
                                >
                                  {VALORANT_AGENTS.map((agent) => (
                                    <option key={agent.name} value={agent.name}>
                                      {agent.name}
                                    </option>
                                  ))}
                                  {!VALORANT_AGENTS.some(
                                    (a) => a.name === ps.agent_name,
                                  ) && (
                                    <option value={ps.agent_name}>
                                      {ps.agent_name}
                                    </option>
                                  )}
                                </select>
                              </td>
                              <td className="w-20 px-2 py-1.5">
                                <input
                                  type="number"
                                  aria-label={`Map ${mapItem.map_number} player ${playerIdx + 1} ACS`}
                                  value={ps.acs ?? ""}
                                  onChange={(e) =>
                                    onUpdatePlayer(
                                      mapIdx,
                                      playerIdx,
                                      "acs",
                                      parseOptionalInt(e.target.value),
                                    )
                                  }
                                  className={cn(
                                    COMPACT_INPUT_CLASS,
                                    "tabular-nums",
                                  )}
                                />
                              </td>
                              <td className="w-16 px-2 py-1.5">
                                <input
                                  type="number"
                                  aria-label={`Map ${mapItem.map_number} player ${playerIdx + 1} kills`}
                                  value={ps.kills}
                                  onChange={(e) =>
                                    onUpdatePlayer(
                                      mapIdx,
                                      playerIdx,
                                      "kills",
                                      parseRequiredInt(e.target.value, 0),
                                    )
                                  }
                                  className={cn(
                                    COMPACT_INPUT_CLASS,
                                    "tabular-nums",
                                  )}
                                />
                              </td>
                              <td className="w-16 px-2 py-1.5">
                                <input
                                  type="number"
                                  aria-label={`Map ${mapItem.map_number} player ${playerIdx + 1} deaths`}
                                  value={ps.deaths}
                                  onChange={(e) =>
                                    onUpdatePlayer(
                                      mapIdx,
                                      playerIdx,
                                      "deaths",
                                      parseRequiredInt(e.target.value, 0),
                                    )
                                  }
                                  className={cn(
                                    COMPACT_INPUT_CLASS,
                                    "tabular-nums",
                                  )}
                                />
                              </td>
                              <td className="w-16 px-2 py-1.5">
                                <input
                                  type="number"
                                  aria-label={`Map ${mapItem.map_number} player ${playerIdx + 1} assists`}
                                  value={ps.assists}
                                  onChange={(e) =>
                                    onUpdatePlayer(
                                      mapIdx,
                                      playerIdx,
                                      "assists",
                                      parseRequiredInt(e.target.value, 0),
                                    )
                                  }
                                  className={cn(
                                    COMPACT_INPUT_CLASS,
                                    "tabular-nums",
                                  )}
                                />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </CardContent>
            )}
          </Card>
        );
      })}

      {error && (
        <div
          role="alert"
          className="border border-destructive bg-card p-4 text-sm text-foreground"
        >
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={committing} className="rounded-none">
          {committing ? "Queuing..." : "COMMIT & QUEUE DOWNLOAD"}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          className="rounded-none"
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
