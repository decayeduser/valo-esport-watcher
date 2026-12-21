import os from "node:os";
import path from "node:path";

export function resolveDataDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir(),
): string {
  const override = (env.VALO_UNIVR_DATA_DIR ?? "").trim();
  if (override) {
    if (override === "~") return homeDir;
    if (override.startsWith("~/") || override.startsWith("~\\")) {
      return path.join(homeDir, override.slice(2));
    }
    return override;
  }

  if (platform === "win32") {
    const localAppData = (env.LOCALAPPDATA ?? "").trim();
    if (localAppData) {
      return path.win32.join(localAppData, "valo-univr");
    }
    return path.win32.join(homeDir, "AppData", "Local", "valo-univr");
  }

  const xdgDataHome = (env.XDG_DATA_HOME ?? "").trim();
  if (xdgDataHome) {
    return path.posix.join(xdgDataHome, "valo-univr");
  }
  return path.posix.join(homeDir, ".local", "share", "valo-univr");
}
