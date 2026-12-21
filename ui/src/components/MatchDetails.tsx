import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Eye, Shield } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getAgentCode, getAgentRole } from "@/data/valorant";
import { cn } from "@/lib/utils";
import type { MapDetailResponse, PlayerStatItem } from "@/types/models";

export interface MatchDetailsProps {
  detail: MapDetailResponse;
  onRevealStats: () => void;
  revealing?: boolean;
  className?: string;
}

function formatNumber(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return digits > 0 ? value.toFixed(digits) : String(Math.round(value));
}

function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return `${Math.round(value)}%`;
}

function formatKdDiff(value: number): string {
  if (value > 0) return `+${value}`;
  return String(value);
}

function formatFkFd(player: PlayerStatItem): string {
  if (player.first_kills === null && player.first_deaths === null) {
    return "—";
  }
  return `${player.first_kills ?? "—"}/${player.first_deaths ?? "—"}`;
}

interface TeamScoreboardProps {
  teamName: string;
  teamTag: string;
  score: number | null;
  outcome: "Win" | "Loss" | null;
  players: PlayerStatItem[];
  expanded: boolean;
}

function TeamScoreboard({
  teamName,
  teamTag,
  score,
  outcome,
  players,
  expanded,
}: TeamScoreboardProps) {
  return (
    <div className="rounded-none border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="font-heading text-lg font-bold uppercase tracking-wider text-foreground">
            {teamName}
          </span>
          <span className="font-mono text-xs uppercase text-muted-foreground">
            {teamTag}
          </span>
          {outcome === "Win" && (
            <Badge variant="default" className="text-[10px]">
              Win
            </Badge>
          )}
          {outcome === "Loss" && (
            <Badge
              variant="outline"
              className="border-border bg-card text-[10px] text-muted-foreground"
            >
              Loss
            </Badge>
          )}
        </div>
        {score !== null && (
          <span
            className={cn(
              "font-heading text-xl font-bold tabular-nums",
              outcome === "Win" ? "text-primary" : "text-foreground",
            )}
          >
            {score}
          </span>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-border bg-surface text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              <th scope="col" className="px-3 py-2">
                Player
              </th>
              <th scope="col" className="px-3 py-2">
                Agent
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                ACS
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                K/D/A
              </th>
              {expanded && (
                <>
                  <th scope="col" className="px-3 py-2 text-right">
                    +/-
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    KAST
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    ADR
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    HS%
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    FK/FD
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Rating
                  </th>
                </>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {players.map((player) => (
              <tr
                key={`${player.team_side}-${player.slot_order}-${player.player_name}`}
                className="transition-colors hover:bg-surface-hover"
              >
                <td className="whitespace-nowrap px-3 py-2 font-medium text-foreground">
                  {player.player_name}
                </td>
                <td className="whitespace-nowrap px-3 py-2">
                  <span className="inline-flex items-center gap-1.5 text-xs uppercase tracking-wider text-muted-foreground">
                    <span className="border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                      {getAgentCode(player.agent_name)}
                    </span>
                    <span>{player.agent_name}</span>
                  </span>
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-xs tabular-nums text-foreground">
                  {formatNumber(player.acs)}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-xs tabular-nums text-foreground">
                  {`${player.kills}/${player.deaths}/${player.assists}`}
                </td>
                {expanded && (
                  <>
                    <td
                      className={cn(
                        "whitespace-nowrap px-3 py-2 text-right font-mono text-xs font-semibold tabular-nums",
                        player.kd_diff > 0
                          ? "text-primary"
                          : player.kd_diff < 0
                            ? "text-destructive"
                            : "text-muted-foreground",
                      )}
                    >
                      {formatKdDiff(player.kd_diff)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-xs tabular-nums text-foreground">
                      {formatPercent(player.kast_pct)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-xs tabular-nums text-foreground">
                      {formatNumber(player.adr)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-xs tabular-nums text-foreground">
                      {formatPercent(player.hs_pct)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-xs tabular-nums text-foreground">
                      {formatFkFd(player)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-xs tabular-nums text-foreground">
                      {formatNumber(player.rating, 2)}
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function MatchDetails({
  detail,
  onRevealStats,
  revealing = false,
  className,
}: MatchDetailsProps) {
  const { map_video: mapVideo, series, team_comps: teamComps } = detail;
  const [copied, setCopied] = useState(false);
  const [expandedStats, setExpandedStats] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setCopied(false);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [mapVideo.id]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyId = async () => {
    if (!navigator.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(mapVideo.id);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
  };

  const { teamAPlayers, teamBPlayers } = useMemo(() => {
    const stats = detail.player_stats ?? [];
    const teamA = stats
      .filter((p) => p.team_side === "A")
      .sort((a, b) => a.slot_order - b.slot_order);
    const teamB = stats
      .filter((p) => p.team_side === "B")
      .sort((a, b) => a.slot_order - b.slot_order);
    return { teamAPlayers: teamA, teamBPlayers: teamB };
  }, [detail.player_stats]);

  const hasMapScore =
    mapVideo.team_a_score !== null && mapVideo.team_b_score !== null;
  const mapOutcomeA: "Win" | "Loss" | null = hasMapScore
    ? mapVideo.team_a_score! > mapVideo.team_b_score!
      ? "Win"
      : mapVideo.team_a_score! < mapVideo.team_b_score!
        ? "Loss"
        : null
    : null;
  const mapOutcomeB: "Win" | "Loss" | null = hasMapScore
    ? mapVideo.team_b_score! > mapVideo.team_a_score!
      ? "Win"
      : mapVideo.team_b_score! < mapVideo.team_a_score!
        ? "Loss"
        : null
    : null;

  const hasSeriesScore =
    series.team_a_series_score !== null &&
    series.team_a_series_score !== undefined &&
    series.team_b_series_score !== null &&
    series.team_b_series_score !== undefined;

  const hasHalfSplitsA =
    mapVideo.team_a_atk_score !== null || mapVideo.team_a_def_score !== null;
  const hasHalfSplitsB =
    mapVideo.team_b_atk_score !== null || mapVideo.team_b_def_score !== null;

  const renderRosterCard = (
    teamName: string,
    teamTag: string,
    agents: string[],
  ) => (
    <div className="rounded-none border border-border bg-card">
      <div className="flex items-center justify-between border-b border-border bg-background px-4 py-2.5">
        <span className="font-heading text-base font-bold uppercase tracking-wider text-foreground">
          {teamName}
        </span>
        <span className="font-mono text-xs uppercase text-muted-foreground">
          {teamTag}
        </span>
      </div>
      <div className="grid grid-cols-5 divide-x divide-border">
        {agents.map((agent, idx) => {
          const role = getAgentRole(agent);
          return (
            <div
              key={`${teamTag}-${idx}-${agent}`}
              className="flex flex-col items-center justify-center gap-1 px-1.5 py-3 text-center"
            >
              <span className="border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-primary">
                {getAgentCode(agent)}
              </span>
              <span className="text-xs font-medium text-foreground">
                {agent}
              </span>
              {role && (
                <span className="hidden text-[10px] uppercase tracking-wider text-muted-foreground sm:inline">
                  {role}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <section className={cn("space-y-5", className)}>
      {/* Match Header */}
      <div className="rounded-none border border-border bg-card p-4 md:p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs uppercase tracking-wider text-muted-foreground">
              <Badge variant="default" className="text-[10px]">
                {series.format}
              </Badge>
              <span>{series.tournament}</span>
              {series.stage && (
                <>
                  <span aria-hidden="true">/</span>
                  <span>{series.stage}</span>
                </>
              )}
              <span aria-hidden="true">/</span>
              <span className="font-mono tabular-nums">{series.match_date}</span>
            </div>

            <h1 className="font-heading text-2xl font-bold uppercase tracking-wider text-foreground md:text-3xl">
              {`MAP ${mapVideo.map_number} · ${mapVideo.map_name.toUpperCase()}`}
            </h1>
            <p className="text-sm text-muted-foreground">
              {`${series.team_a_name} (${series.team_a_tag}) vs ${series.team_b_name} (${series.team_b_tag})`}
            </p>
          </div>

          <div className="flex items-center gap-2 border border-border bg-background px-3 py-2">
            <div className="flex flex-col">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Video ID
              </span>
              <span className="font-mono text-sm font-semibold tabular-nums text-foreground">
                {mapVideo.id}
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCopyId}
              className={cn(
                "ml-2 h-8 rounded-none border text-xs",
                copied
                  ? "border-primary bg-card text-primary hover:bg-surface-hover"
                  : "border-border bg-surface text-foreground hover:bg-surface-hover",
              )}
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy ID</span>
                </>
              )}
            </Button>
          </div>
        </div>
      </div>

      {/* Team Comps (always visible even under Spoiler Shield) */}
      <div className="space-y-2">
        <h2 className="font-heading text-lg font-bold uppercase tracking-wider text-foreground">
          Team Comps
        </h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {renderRosterCard(
            series.team_a_name,
            series.team_a_tag,
            teamComps.team_a,
          )}
          {renderRosterCard(
            series.team_b_name,
            series.team_b_tag,
            teamComps.team_b,
          )}
        </div>
      </div>

      {/* Masked vs Revealed Scores & Scoreboard */}
      {detail.stats_masked ? (
        <div className="flex flex-col items-center justify-center gap-4 rounded-none border border-border bg-card px-6 py-10 text-center">
          <Shield className="h-6 w-6 text-primary" />
          <div className="space-y-1">
            <h2 className="font-heading text-xl font-bold uppercase tracking-wider text-foreground">
              Match Stats Protected
            </h2>
            <p className="max-w-md text-sm text-muted-foreground">
              Map score, half splits, series score, and the 10-player scoreboard
              are hidden while Spoiler Shield is active.
            </p>
          </div>
          <Button
            type="button"
            variant="default"
            onClick={onRevealStats}
            disabled={revealing}
            className="rounded-none bg-primary font-heading text-sm font-bold uppercase tracking-wider text-primary-foreground hover:bg-primary-hover"
          >
            <Eye className="h-4 w-4" />
            <span>{revealing ? "Revealing..." : "REVEAL MATCH STATS"}</span>
          </Button>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Scores & Half Splits */}
          <div className="grid grid-cols-1 gap-3 rounded-none border border-border bg-card p-4 md:grid-cols-3 md:items-center">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="font-heading text-lg font-bold uppercase tracking-wider text-foreground">
                  {series.team_a_tag}
                </span>
                {mapOutcomeA === "Win" && (
                  <Badge variant="default" className="text-[10px]">
                    Win
                  </Badge>
                )}
              </div>
              {hasHalfSplitsA && (
                <p className="font-mono text-xs tabular-nums text-muted-foreground">
                  {`ATK ${mapVideo.team_a_atk_score ?? "—"} / DEF ${mapVideo.team_a_def_score ?? "—"}`}
                </p>
              )}
            </div>

            <div className="flex flex-col items-center justify-center gap-1 border-y border-border py-3 md:border-x md:border-y-0 md:py-0">
              {hasMapScore && (
                <div className="font-heading text-4xl font-bold leading-none tabular-nums text-foreground">
                  {`${mapVideo.team_a_score} – ${mapVideo.team_b_score}`}
                </div>
              )}
              {hasSeriesScore && (
                <div className="font-mono text-xs uppercase tracking-wider tabular-nums text-muted-foreground">
                  {`Series ${series.team_a_series_score} – ${series.team_b_series_score}`}
                </div>
              )}
            </div>

            <div className="space-y-1 md:text-right">
              <div className="flex items-center gap-2 md:justify-end">
                {mapOutcomeB === "Win" && (
                  <Badge variant="default" className="text-[10px]">
                    Win
                  </Badge>
                )}
                <span className="font-heading text-lg font-bold uppercase tracking-wider text-foreground">
                  {series.team_b_tag}
                </span>
              </div>
              {hasHalfSplitsB && (
                <p className="font-mono text-xs tabular-nums text-muted-foreground">
                  {`ATK ${mapVideo.team_b_atk_score ?? "—"} / DEF ${mapVideo.team_b_def_score ?? "—"}`}
                </p>
              )}
            </div>
          </div>

          {/* 10-Player Scoreboard */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-heading text-lg font-bold uppercase tracking-wider text-foreground">
                Scoreboard
              </h2>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-expanded={expandedStats}
                onClick={() => setExpandedStats((prev) => !prev)}
                className="rounded-none border border-border bg-surface text-xs uppercase tracking-wider text-foreground hover:bg-surface-hover"
              >
                {expandedStats ? "COMPACT STATS" : "EXPAND FULL STATS"}
              </Button>
            </div>

            {teamAPlayers.length === 0 && teamBPlayers.length === 0 ? (
              <div className="rounded-none border border-border bg-card px-4 py-6 text-sm text-muted-foreground">
                No player statistics recorded for this map.
              </div>
            ) : (
              <div className="space-y-4">
                <TeamScoreboard
                  teamName={series.team_a_name}
                  teamTag={series.team_a_tag}
                  score={mapVideo.team_a_score}
                  outcome={mapOutcomeA}
                  players={teamAPlayers}
                  expanded={expandedStats}
                />
                <TeamScoreboard
                  teamName={series.team_b_name}
                  teamTag={series.team_b_tag}
                  score={mapVideo.team_b_score}
                  outcome={mapOutcomeB}
                  players={teamBPlayers}
                  expanded={expandedStats}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
