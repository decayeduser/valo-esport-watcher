import type {
  CatalogFilters,
  CatalogQueryParams,
  TeamComps,
  WatchProgressRecord,
} from "@/types/models";

export function formatDuration(
  durationSec: number | null | undefined,
): string | null {
  if (
    durationSec === null ||
    durationSec === undefined ||
    !Number.isFinite(durationSec) ||
    durationSec <= 0
  ) {
    return null;
  }
  const totalSeconds = Math.floor(durationSec);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");

  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${minutes}:${pad(seconds)}`;
}

export function buildCatalogQueryParams(
  filters: CatalogFilters,
  spoilerShield: boolean,
): CatalogQueryParams {
  return {
    spoilerShield,
    search: filters.q.trim() || undefined,
    mapName: filters.mapName.trim() || undefined,
    agentName: filters.agents[0]?.trim() || undefined,
    team: filters.team.trim() || undefined,
    tournament: filters.tournament.trim() || undefined,
    format: filters.format || undefined,
    downloadedOnly: filters.downloadedOnly ? true : undefined,
  };
}

export function matchesAdditionalAgents(
  teamComps: TeamComps,
  additionalAgents: string[],
): boolean {
  if (additionalAgents.length === 0) {
    return true;
  }
  const present = new Set(
    [...teamComps.team_a, ...teamComps.team_b].map((agent) =>
      agent.trim().toLowerCase(),
    ),
  );
  return additionalAgents.every((agent) =>
    present.has(agent.trim().toLowerCase()),
  );
}

export function getMapProgressPct(
  progress: WatchProgressRecord | null,
  durationSec: number | null | undefined,
): number {
  if (!progress) {
    return 0;
  }
  if (progress.completed) {
    return 100;
  }
  if (progress.position_sec <= 0) {
    return 0;
  }
  if (durationSec && durationSec > 0) {
    return Math.min(95, (progress.position_sec / durationSec) * 100);
  }
  return 10;
}

export function hasActiveFilters(filters: CatalogFilters): boolean {
  return Boolean(
    filters.q.trim() ||
      filters.mapName.trim() ||
      filters.agents.length > 0 ||
      filters.team.trim() ||
      filters.tournament.trim() ||
      filters.format ||
      filters.downloadedOnly,
  );
}

export function extractErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return "Request failed. Check Hub connection and try again.";
}

const NETWORK_ERROR_PATTERNS = [
  /failed to fetch/i,
  /networkerror/i,
  /network request failed/i,
  /load failed/i,
  /fetch failed/i,
  /err_connection_/i,
  /err_network/i,
  /err_internet_disconnected/i,
  /err_address_unreachable/i,
  /econnrefused/i,
  /connection refused/i,
  /cannot reach/i,
  /not connected to wi-fi/i,
  /no route to host/i,
  /unreachable/i,
  /the operation was aborted/i,
  /signal is aborted/i,
  /timed out/i,
];

export function isNetworkFetchError(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof Error) {
    if (error.name === "AbortError") {
      return true;
    }
    const msg = error.message || "";
    if (NETWORK_ERROR_PATTERNS.some((pattern) => pattern.test(msg))) {
      return true;
    }
    return false;
  }
  if (typeof error === "string") {
    return NETWORK_ERROR_PATTERNS.some((pattern) => pattern.test(error));
  }
  return false;
}
