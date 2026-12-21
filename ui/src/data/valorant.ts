import type { SeriesFormat } from "@/types/models";

export type AgentRole = "Duelist" | "Initiator" | "Controller" | "Sentinel";

export interface AgentMeta {
  name: string;
  role: AgentRole;
  code: string;
}

export const SERIES_FORMATS: readonly SeriesFormat[] = ["BO1", "BO3", "BO5"];

export const VALORANT_MAPS: readonly string[] = [
  "Abyss",
  "Ascent",
  "Bind",
  "Breeze",
  "Corrode",
  "Fracture",
  "Haven",
  "Icebox",
  "Lotus",
  "Pearl",
  "Split",
  "Summit",
  "Sunset",
];

export const VALORANT_AGENTS: readonly AgentMeta[] = [
  { name: "Astra", role: "Controller", code: "AST" },
  { name: "Breach", role: "Initiator", code: "BRH" },
  { name: "Brimstone", role: "Controller", code: "BRM" },
  { name: "Chamber", role: "Sentinel", code: "CHM" },
  { name: "Clove", role: "Controller", code: "CLV" },
  { name: "Cypher", role: "Sentinel", code: "CYP" },
  { name: "Deadlock", role: "Sentinel", code: "DLK" },
  { name: "Fade", role: "Initiator", code: "FAD" },
  { name: "Gekko", role: "Initiator", code: "GKO" },
  { name: "Harbor", role: "Controller", code: "HRB" },
  { name: "Iso", role: "Duelist", code: "ISO" },
  { name: "Jett", role: "Duelist", code: "JET" },
  { name: "KAY/O", role: "Initiator", code: "KYO" },
  { name: "Killjoy", role: "Sentinel", code: "KLJ" },
  { name: "Neon", role: "Duelist", code: "NEO" },
  { name: "Omen", role: "Controller", code: "OMN" },
  { name: "Phoenix", role: "Duelist", code: "PHX" },
  { name: "Raze", role: "Duelist", code: "RAZ" },
  { name: "Reyna", role: "Duelist", code: "REY" },
  { name: "Sage", role: "Sentinel", code: "SAG" },
  { name: "Skye", role: "Initiator", code: "SKY" },
  { name: "Sova", role: "Initiator", code: "SOV" },
  { name: "Tejo", role: "Initiator", code: "TEJ" },
  { name: "Viper", role: "Controller", code: "VPR" },
  { name: "Vyse", role: "Sentinel", code: "VYS" },
  { name: "Waylay", role: "Duelist", code: "WAY" },
  { name: "Yoru", role: "Duelist", code: "YOR" },
];

export const AGENT_ROLE_BY_NAME: Readonly<Record<string, AgentRole>> =
  Object.fromEntries(
    VALORANT_AGENTS.map((agent) => [agent.name.toLowerCase(), agent.role]),
  );

export const AGENT_CODE_BY_NAME: Readonly<Record<string, string>> =
  Object.fromEntries(
    VALORANT_AGENTS.map((agent) => [agent.name.toLowerCase(), agent.code]),
  );

export function getAgentCode(agentName: string): string {
  const key = agentName.trim().toLowerCase();
  if (AGENT_CODE_BY_NAME[key]) {
    return AGENT_CODE_BY_NAME[key];
  }
  return agentName.trim().slice(0, 3).toUpperCase() || "---";
}

export function getAgentRole(agentName: string): AgentRole | null {
  return AGENT_ROLE_BY_NAME[agentName.trim().toLowerCase()] ?? null;
}
