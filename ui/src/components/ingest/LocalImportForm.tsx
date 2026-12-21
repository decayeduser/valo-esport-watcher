import type { FormEvent } from "react";
import { FolderOpen, HardDriveUpload } from "lucide-react";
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
  type LocalImportFormState,
} from "@/components/ingest/types";
import { SERIES_FORMATS, VALORANT_AGENTS, VALORANT_MAPS } from "@/data/valorant";
import type { SeriesFormat } from "@/types/models";

export interface LocalImportFormProps {
  form: LocalImportFormState;
  hasDesktopPicker: boolean;
  importing: boolean;
  error: string | null;
  notice: string | null;
  onChange: (patch: Partial<LocalImportFormState>) => void;
  onChangeAgent: (side: "A" | "B", idx: number, agent: string) => void;
  onBrowseFile: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function LocalImportForm({
  form,
  hasDesktopPicker,
  importing,
  error,
  notice,
  onChange,
  onChangeAgent,
  onBrowseFile,
  onSubmit,
}: LocalImportFormProps) {
  return (
    <Card>
      <CardHeader className="border-b border-border pb-4">
        <CardTitle className="text-xl">Local Video Import</CardTitle>
        <CardDescription>
          Import an MP4 or MKV file from this PC into the Hub archive with
          optional team compositions and scores.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-5">
        <form onSubmit={onSubmit} className="space-y-5">
          <div className="space-y-1.5">
            <label
              htmlFor="local-source-path"
              className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
            >
              Source File Path
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="local-source-path"
                value={form.source_path}
                onChange={(e) => onChange({ source_path: e.target.value })}
                placeholder="/path/to/match.mp4"
                className="flex-1 font-mono text-xs"
              />
              {hasDesktopPicker && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={onBrowseFile}
                  className="shrink-0 rounded-none"
                >
                  <FolderOpen className="h-4 w-4" />
                  <span>Browse File</span>
                </Button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="local-title"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Title
              </label>
              <Input
                id="local-title"
                value={form.title}
                onChange={(e) => onChange({ title: e.target.value })}
                placeholder="Fnatic vs Team Heretics"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="local-tournament"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Tournament
              </label>
              <Input
                id="local-tournament"
                value={form.tournament}
                onChange={(e) => onChange({ tournament: e.target.value })}
                placeholder="VCT EMEA"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="local-stage"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Stage (optional)
              </label>
              <Input
                id="local-stage"
                value={form.stage}
                onChange={(e) => onChange({ stage: e.target.value })}
                placeholder="Group Stage"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="local-date"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Match Date
              </label>
              <Input
                id="local-date"
                value={form.match_date}
                onChange={(e) => onChange({ match_date: e.target.value })}
                className="font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1.5">
              <label
                htmlFor="local-team-a-name"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Team A Name
              </label>
              <Input
                id="local-team-a-name"
                value={form.team_a_name}
                onChange={(e) => onChange({ team_a_name: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <label
                htmlFor="local-team-a-tag"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Team A Tag
              </label>
              <Input
                id="local-team-a-tag"
                value={form.team_a_tag}
                onChange={(e) => onChange({ team_a_tag: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <label
                htmlFor="local-team-a-series-score"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Team A Series Score
              </label>
              <Input
                id="local-team-a-series-score"
                type="number"
                min={0}
                value={form.team_a_series_score}
                onChange={(e) =>
                  onChange({ team_a_series_score: e.target.value })
                }
                className="tabular-nums"
              />
            </div>
            <div className="space-y-1.5">
              <label
                htmlFor="local-score-a"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Team A Map Score
              </label>
              <Input
                id="local-score-a"
                type="number"
                min={0}
                value={form.team_a_score}
                onChange={(e) => onChange({ team_a_score: e.target.value })}
                className="tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="local-team-b-name"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Team B Name
              </label>
              <Input
                id="local-team-b-name"
                value={form.team_b_name}
                onChange={(e) => onChange({ team_b_name: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <label
                htmlFor="local-team-b-tag"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Team B Tag
              </label>
              <Input
                id="local-team-b-tag"
                value={form.team_b_tag}
                onChange={(e) => onChange({ team_b_tag: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <label
                htmlFor="local-team-b-series-score"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Team B Series Score
              </label>
              <Input
                id="local-team-b-series-score"
                type="number"
                min={0}
                value={form.team_b_series_score}
                onChange={(e) =>
                  onChange({ team_b_series_score: e.target.value })
                }
                className="tabular-nums"
              />
            </div>
            <div className="space-y-1.5">
              <label
                htmlFor="local-score-b"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Team B Map Score
              </label>
              <Input
                id="local-score-b"
                type="number"
                min={0}
                value={form.team_b_score}
                onChange={(e) => onChange({ team_b_score: e.target.value })}
                className="tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <label
                htmlFor="local-format"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Format
              </label>
              <select
                id="local-format"
                value={form.format}
                onChange={(e) =>
                  onChange({ format: e.target.value as SeriesFormat })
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
                htmlFor="local-map-number"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Map Number
              </label>
              <Input
                id="local-map-number"
                type="number"
                min={1}
                max={5}
                value={form.map_number}
                onChange={(e) => onChange({ map_number: e.target.value })}
                className="tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="local-map-name"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Map Name
              </label>
              <select
                id="local-map-name"
                value={form.map_name}
                onChange={(e) => onChange({ map_name: e.target.value })}
                className={SELECT_CLASS}
              >
                {VALORANT_MAPS.map((mapName) => (
                  <option key={mapName} value={mapName}>
                    {mapName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-3 border border-border bg-background p-4">
            <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Optional Team Compositions
            </span>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-5">
              {form.team_a_agents.map((agent, idx) => (
                <select
                  key={`local-a-${idx}`}
                  aria-label={`Team A agent ${idx + 1}`}
                  value={agent}
                  onChange={(e) => onChangeAgent("A", idx, e.target.value)}
                  className={COMPACT_INPUT_CLASS}
                >
                  <option value="">{`A${idx + 1} Agent`}</option>
                  {VALORANT_AGENTS.map((a) => (
                    <option key={a.name} value={a.name}>
                      {a.name}
                    </option>
                  ))}
                </select>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-5">
              {form.team_b_agents.map((agent, idx) => (
                <select
                  key={`local-b-${idx}`}
                  aria-label={`Team B agent ${idx + 1}`}
                  value={agent}
                  onChange={(e) => onChangeAgent("B", idx, e.target.value)}
                  className={COMPACT_INPUT_CLASS}
                >
                  <option value="">{`B${idx + 1} Agent`}</option>
                  {VALORANT_AGENTS.map((a) => (
                    <option key={a.name} value={a.name}>
                      {a.name}
                    </option>
                  ))}
                </select>
              ))}
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="border border-destructive bg-background p-3 text-sm text-foreground"
            >
              {error}
            </div>
          )}

          {notice && (
            <div
              role="status"
              className="border border-primary bg-background p-3 text-sm text-foreground"
            >
              {notice}
            </div>
          )}

          <Button type="submit" disabled={importing} className="rounded-none">
            <HardDriveUpload className="h-4 w-4" />
            <span>{importing ? "Importing..." : "IMPORT LOCAL VIDEO"}</span>
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
