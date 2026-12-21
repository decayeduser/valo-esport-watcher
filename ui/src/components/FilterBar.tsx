import { useState } from "react";
import { Filter, Search, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  SERIES_FORMATS,
  VALORANT_AGENTS,
  VALORANT_MAPS,
  type AgentRole,
} from "@/data/valorant";
import { hasActiveFilters } from "@/lib/catalog";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/useAppStore";
import type { SeriesFormat } from "@/types/models";

const AGENT_ROLES: readonly AgentRole[] = [
  "Duelist",
  "Initiator",
  "Controller",
  "Sentinel",
];

export interface FilterBarProps {
  tournamentSuggestions?: string[];
  className?: string;
}

export function FilterBar({
  tournamentSuggestions = [],
  className,
}: FilterBarProps) {
  const runtime = useAppStore((s) => s.runtime);
  const filters = useAppStore((s) => s.filters);
  const spoilerShield = useAppStore((s) => s.spoilerShield);
  const setFilters = useAppStore((s) => s.setFilters);
  const resetFilters = useAppStore((s) => s.resetFilters);
  const [agentPanelOpen, setAgentPanelOpen] = useState(false);

  const active = hasActiveFilters(filters);

  const toggleAgent = (agentName: string) => {
    const exists = filters.agents.includes(agentName);
    const nextAgents = exists
      ? filters.agents.filter((item) => item !== agentName)
      : [...filters.agents, agentName];
    setFilters({ agents: nextAgents });
  };

  const setFormat = (fmt: "" | SeriesFormat) => {
    setFilters({ format: fmt });
  };

  return (
    <section
      aria-label="Catalog filters"
      className={cn(
        "rounded-none border border-border bg-card p-4",
        className,
      )}
    >
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-12">
        {/* Search */}
        <div className="relative lg:col-span-3">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            aria-label="Search"
            placeholder="Search match, team, or ID"
            value={filters.q}
            onChange={(e) => setFilters({ q: e.target.value })}
            className="pl-9"
          />
        </div>

        {/* Map */}
        <div className="lg:col-span-2">
          <select
            aria-label="Map"
            value={filters.mapName}
            onChange={(e) => setFilters({ mapName: e.target.value })}
            className="flex h-10 w-full rounded-none border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="">All Maps</option>
            {VALORANT_MAPS.map((mapName) => (
              <option key={mapName} value={mapName}>
                {mapName}
              </option>
            ))}
          </select>
        </div>

        {/* Team */}
        <div className="lg:col-span-2">
          <Input
            type="text"
            aria-label="Team"
            placeholder="Team (e.g. FNC)"
            value={filters.team}
            onChange={(e) => setFilters({ team: e.target.value })}
          />
        </div>

        {/* Tournament */}
        <div className="lg:col-span-2">
          <Input
            type="text"
            aria-label="Tournament"
            placeholder="Tournament"
            list="valo-tournament-suggestions"
            value={filters.tournament}
            onChange={(e) => setFilters({ tournament: e.target.value })}
          />
          {tournamentSuggestions.length > 0 && (
            <datalist id="valo-tournament-suggestions">
              {tournamentSuggestions.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          )}
        </div>

        {/* Agent picker trigger */}
        <div className="flex items-center gap-2 lg:col-span-3">
          <Button
            type="button"
            variant={
              filters.agents.length > 0 || agentPanelOpen
                ? "default"
                : "outline"
            }
            aria-expanded={agentPanelOpen}
            onClick={() => setAgentPanelOpen((open) => !open)}
            className="flex-1 justify-between"
          >
            <span className="flex items-center gap-2">
              <Filter className="h-3.5 w-3.5" />
              <span>Agents</span>
            </span>
            <span className="tabular-nums text-xs">
              {filters.agents.length > 0 ? filters.agents.length : "All"}
            </span>
          </Button>

          {active && (
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Clear filters"
              title="Clear filters"
              onClick={() => {
                resetFilters();
                setAgentPanelOpen(false);
              }}
              className="shrink-0"
            >
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      {/* Format segmented chips & selected agents */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
        <div className="flex flex-wrap items-center gap-3">
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label="Series format"
          >
            <span className="mr-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Format
            </span>
            {(["", ...SERIES_FORMATS] as const).map((fmt) => {
              const selected = filters.format === fmt;
              const label = fmt || "ALL";
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setFormat(fmt)}
                  className={cn(
                    "h-7 rounded-none border px-2.5 text-xs font-semibold uppercase tracking-wider tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {runtime === "android" && (
            <button
              type="button"
              aria-pressed={filters.downloadedOnly}
              onClick={() =>
                setFilters({ downloadedOnly: !filters.downloadedOnly })
              }
              className={cn(
                "h-7 rounded-none border px-2.5 text-xs font-semibold uppercase tracking-wider transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                filters.downloadedOnly
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-surface-hover hover:text-foreground",
              )}
            >
              Downloaded Only
            </button>
          )}
        </div>

        {filters.agents.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {filters.agents.map((agent) => (
              <button
                key={agent}
                type="button"
                aria-label={`Remove ${agent}`}
                onClick={() => toggleAgent(agent)}
                className="inline-flex h-7 items-center gap-1 rounded-none border border-primary bg-primary px-2 text-xs font-semibold uppercase tracking-wider text-primary-foreground transition-colors hover:bg-primary-hover"
              >
                <span>{agent}</span>
                <X className="h-3 w-3" />
              </button>
            ))}
          </div>
        )}
      </div>

      {filters.agents.length > 1 && spoilerShield && (
        <p className="mt-2 text-xs text-muted-foreground">
          Server filters by {filters.agents[0]} under Spoiler Shield. Additional
          agent intersection applies when Spoiler Shield is off.
        </p>
      )}

      {/* Expandable agent grid */}
      {agentPanelOpen && (
        <div className="mt-3 space-y-3 border-t border-border pt-3">
          {AGENT_ROLES.map((role) => {
            const roleAgents = VALORANT_AGENTS.filter(
              (agent) => agent.role === role,
            );
            return (
              <div key={role} className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <Badge variant="muted" className="text-[10px]">
                    {role}
                  </Badge>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {roleAgents.map((agent) => {
                    const selected = filters.agents.includes(agent.name);
                    return (
                      <button
                        key={agent.name}
                        type="button"
                        aria-label={agent.name}
                        aria-pressed={selected}
                        onClick={() => toggleAgent(agent.name)}
                        className={cn(
                          "inline-flex h-8 items-center gap-1.5 rounded-none border px-2.5 text-xs font-semibold uppercase tracking-wider transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          selected
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-background text-foreground hover:bg-surface-hover",
                        )}
                      >
                        <span className="font-mono text-[10px] opacity-80">
                          {agent.code}
                        </span>
                        <span>{agent.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
