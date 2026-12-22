import fs from "node:fs";
import path from "node:path";

export function validateRemoteServerUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Remote server URL must start with http:// or https://.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Remote server URL must start with http:// or https://.");
  }
  if (!parsed.hostname) {
    throw new Error("Remote server URL must include a valid host.");
  }
  return (parsed.origin + parsed.pathname).replace(/\/+$/, "");
}

export function resolveRemoteServerUrl(
  configPath: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const envUrl = env.VALO_UNIVR_REMOTE_URL?.trim();
  if (envUrl) {
    return validateRemoteServerUrl(envUrl);
  }

  if (!fs.existsSync(configPath)) {
    return null;
  }

  try {
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw) as { remoteServerUrl?: unknown };
    if (
      typeof parsed?.remoteServerUrl === "string" &&
      parsed.remoteServerUrl.trim()
    ) {
      return validateRemoteServerUrl(parsed.remoteServerUrl);
    }
    return null;
  } catch (err) {
    if (err instanceof Error && err.message.includes("Remote server URL")) {
      throw err;
    }
    return null;
  }
}

export function saveRemoteServerUrl(
  configPath: string,
  rawUrl: string | null,
): string | null {
  if (rawUrl === null || !rawUrl.trim()) {
    fs.rmSync(configPath, { force: true });
    return null;
  }

  const normalized = validateRemoteServerUrl(rawUrl);
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(
    configPath,
    JSON.stringify({ remoteServerUrl: normalized }, null, 2) + "\n",
    "utf8",
  );
  return normalized;
}
