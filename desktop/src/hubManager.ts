import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import path from "node:path";

export const DEFAULT_HUB_PORT = 8742;
export const DEFAULT_BIND_HOST = "0.0.0.0";
export const DEFAULT_HEALTH_HOST = "127.0.0.1";
const DEFAULT_HEALTH_TIMEOUT_MS = 15_000;
const DEFAULT_HEALTH_POLL_INTERVAL_MS = 150;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 4_000;
const DEFAULT_MAX_STDERR_BYTES = 8_192;

export class HubStartupError extends Error {
  readonly stderrTail: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;

  constructor(
    message: string,
    stderrTail: string,
    exitCode: number | null = null,
    signal: NodeJS.Signals | null = null,
  ) {
    super(message);
    this.name = "HubStartupError";
    this.stderrTail = stderrTail;
    this.exitCode = exitCode;
    this.signal = signal;
  }
}

export interface ResolveHubCommandOptions {
  isPackaged: boolean;
  platform: NodeJS.Platform;
  resourcesPath: string;
  hubDir: string;
  host: string;
  port: number;
  parentPid?: number;
}

export interface ResolvedHubCommand {
  command: string;
  args: string[];
}

export function resolveHubCommand(
  options: ResolveHubCommandOptions,
): ResolvedHubCommand {
  const pathImpl = options.platform === "win32" ? path.win32 : path.posix;
  const parentArgs =
    typeof options.parentPid === "number" && options.parentPid > 0
      ? ["--parent-pid", String(options.parentPid)]
      : [];

  if (options.isPackaged) {
    const exeName = options.platform === "win32" ? "valo-hub.exe" : "valo-hub";
    return {
      command: pathImpl.join(options.resourcesPath, "hub", exeName),
      args: ["--host", options.host, "--port", String(options.port), ...parentArgs],
    };
  }

  const pythonPath =
    options.platform === "win32"
      ? pathImpl.join(options.hubDir, ".venv", "Scripts", "python.exe")
      : pathImpl.join(options.hubDir, ".venv", "bin", "python");

  // valo_hub.app defines cli() and create_app() without an __main__ block.
  return {
    command: pythonPath,
    args: [
      "-c",
      "from valo_hub.app import cli; cli()",
      "--host",
      options.host,
      "--port",
      String(options.port),
      ...parentArgs,
    ],
  };
}

export interface HubManagerOptions {
  preferredPort?: number;
  host?: string;
  healthHost?: string;
  healthTimeoutMs?: number;
  healthPollIntervalMs?: number;
  shutdownTimeoutMs?: number;
  isPackaged?: boolean;
  resourcesPath?: string;
  hubDir?: string;
  command?: string;
  args?: string[] | ((port: number) => string[]);
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  maxStderrBytes?: number;
}

export interface HubStartResult {
  port: number;
  baseUrl: string;
}

function parsePort(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) return null;
  return parsed;
}

function tryBindPort(port: number, host: string): Promise<number | null> {
  return new Promise((resolve) => {
    const server = net.createServer();
    let settled = false;
    const finish = (result: number | null) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    server.once("error", () => {
      finish(null);
    });

    server.listen(port, host, () => {
      const addr = server.address();
      const boundPort = addr && typeof addr !== "string" ? addr.port : null;
      server.close(() => finish(boundPort));
    });
  });
}

async function selectAvailablePort(
  preferredPort: number,
  bindHost: string,
): Promise<number> {
  if (preferredPort > 0 && preferredPort <= 65_535) {
    const loopbackFree = await tryBindPort(preferredPort, "127.0.0.1");
    const bindFree =
      bindHost === "127.0.0.1"
        ? loopbackFree
        : await tryBindPort(preferredPort, bindHost);
    if (loopbackFree === preferredPort && bindFree === preferredPort) {
      return preferredPort;
    }
  }

  const ephemeral = await tryBindPort(0, "127.0.0.1");
  if (ephemeral === null) {
    throw new HubStartupError(
      "Unable to allocate a free local TCP port for the hub backend.",
      "",
    );
  }
  return ephemeral;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForChildExit(
  child: ChildProcess,
  timeoutMs: number,
): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.removeListener("exit", onExit);
      resolve(false);
    }, timeoutMs);
    timer.unref();

    const onExit = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(true);
    };

    child.once("exit", onExit);
  });
}

function runTaskkill(pid: number, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    let killer: ChildProcess;
    try {
      killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      finish();
      return;
    }

    const timer = setTimeout(() => {
      try {
        killer.kill();
      } catch {
        // Ignore teardown errors on taskkill timeout.
      }
      finish();
    }, timeoutMs);
    timer.unref();

    killer.once("error", () => {
      clearTimeout(timer);
      finish();
    });
    killer.once("close", () => {
      clearTimeout(timer);
      finish();
    });
  });
}

function signalPosixProcessTree(
  child: ChildProcess,
  signal: NodeJS.Signals,
): void {
  const pid = child.pid;
  if (typeof pid === "number" && pid > 0) {
    try {
      process.kill(-pid, signal);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ESRCH") {
        // Process group may already be gone; try direct child only if still marked running.
      } else {
        try {
          child.kill(signal);
        } catch {
          // Process already exited.
        }
        return;
      }
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Process already exited.
  }
}

export class HubManager {
  private readonly options: HubManagerOptions;
  private child: ChildProcess | null = null;
  private port: number | null = null;
  private baseUrl: string | null = null;
  private ready = false;
  private startPromise: Promise<HubStartResult> | null = null;
  private stopPromise: Promise<void> | null = null;
  private stderrBuffer: Buffer = Buffer.alloc(0);
  private lastError: HubStartupError | null = null;
  private generation = 0;

  constructor(options: HubManagerOptions = {}) {
    this.options = options;
  }

  getBaseUrl(): string | null {
    return this.ready ? this.baseUrl : null;
  }

  getPort(): number | null {
    return this.ready ? this.port : null;
  }

  getLastError(): HubStartupError | null {
    return this.lastError;
  }

  getStderrTail(): string {
    return this.stderrBuffer.toString("utf8");
  }

  private appendStderr(chunk: Buffer | string): void {
    const maxBytes = this.options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    const combined = Buffer.concat([this.stderrBuffer, incoming]);
    this.stderrBuffer =
      combined.length > maxBytes
        ? combined.subarray(combined.length - maxBytes)
        : combined;
  }

  async start(): Promise<HubStartResult> {
    if (this.startPromise) {
      return this.startPromise;
    }

    if (
      this.ready &&
      this.child &&
      this.child.exitCode === null &&
      this.child.signalCode === null &&
      this.port !== null &&
      this.baseUrl !== null
    ) {
      return { port: this.port, baseUrl: this.baseUrl };
    }

    const activeGeneration = ++this.generation;
    const promise = this.startInternal(activeGeneration);
    this.startPromise = promise;
    try {
      return await promise;
    } finally {
      if (this.startPromise === promise) {
        this.startPromise = null;
      }
    }
  }

  private async startInternal(activeGeneration: number): Promise<HubStartResult> {
    this.stderrBuffer = Buffer.alloc(0);
    this.lastError = null;
    this.ready = false;
    this.port = null;
    this.baseUrl = null;

    if (this.stopPromise) {
      await this.stopPromise;
      if (this.generation !== activeGeneration) {
        throw new HubStartupError(
          "Hub startup was cancelled.",
          this.getStderrTail(),
        );
      }
    }

    const platform = this.options.platform ?? process.platform;
    const bindHost = this.options.host ?? DEFAULT_BIND_HOST;
    const healthHost = this.options.healthHost ?? DEFAULT_HEALTH_HOST;
    const healthTimeoutMs =
      this.options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
    const pollIntervalMs =
      this.options.healthPollIntervalMs ?? DEFAULT_HEALTH_POLL_INTERVAL_MS;
    const preferredPort =
      this.options.preferredPort ??
      parsePort(process.env.VALO_UNIVR_PORT) ??
      DEFAULT_HUB_PORT;

    const port = await selectAvailablePort(preferredPort, bindHost);
    if (this.generation !== activeGeneration) {
      throw new HubStartupError("Hub startup was cancelled.", this.getStderrTail());
    }

    const baseUrl = `http://${healthHost}:${port}`;
    const isPackaged = this.options.isPackaged ?? false;
    const resourcesPath = this.options.resourcesPath ?? process.resourcesPath ?? "";
    const hubDir =
      this.options.hubDir ?? path.resolve(__dirname, "..", "..", "hub");
    const resolved =
      this.options.command !== undefined
        ? {
            command: this.options.command,
            args:
              typeof this.options.args === "function"
                ? this.options.args(port)
                : (this.options.args ?? []),
          }
        : resolveHubCommand({
            isPackaged,
            platform,
            resourcesPath,
            hubDir,
            host: bindHost,
            port,
            parentPid: process.pid,
          });

    const spawnCwd =
      this.options.cwd !== undefined
        ? this.options.cwd
        : this.options.command !== undefined
          ? undefined
          : isPackaged
            ? (platform === "win32" ? path.win32 : path.posix).join(
                resourcesPath,
                "hub",
              )
            : hubDir;

    const spawnEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...this.options.env,
      VALO_UNIVR_PORT: String(port),
      VALO_UNIVR_HOST: bindHost,
      PYTHONUNBUFFERED: "1",
    };

    const child = spawn(resolved.command, resolved.args, {
      cwd: spawnCwd,
      env: spawnEnv,
      stdio: ["ignore", "ignore", "pipe"],
      detached: platform !== "win32",
      windowsHide: true,
    });

    this.child = child;
    this.ready = false;
    this.port = null;
    this.baseUrl = null;

    if (child.stderr) {
      child.stderr.on("data", (chunk: Buffer | string) => {
        this.appendStderr(chunk);
      });
    }

    let spawnError: Error | null = null;
    let exited = false;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;

    const closeDone = new Promise<void>((resolve) => {
      child.once("error", (err) => {
        spawnError = err;
        exited = true;
        resolve();
      });
      child.once("close", (code, signal) => {
        exited = true;
        exitCode = code;
        exitSignal = signal;
        resolve();
      });
    });

    child.once("exit", (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
      this.clearIfCurrent(child);
    });

    const deadline = Date.now() + healthTimeoutMs;

    while (Date.now() < deadline) {
      if (this.generation !== activeGeneration) {
        if (this.stopPromise) {
          await this.stopPromise;
        }
        throw new HubStartupError(
          "Hub startup was cancelled.",
          this.getStderrTail(),
        );
      }

      if (spawnError) {
        await closeDone;
        this.clearIfCurrent(child);
        const err = new HubStartupError(
          `Failed to start hub executable "${resolved.command}": ${(spawnError as Error).message}`,
          this.getStderrTail(),
          exitCode,
          exitSignal,
        );
        this.lastError = err;
        throw err;
      }

      if (exited) {
        await closeDone;
        this.clearIfCurrent(child);
        const exitDetail =
          exitSignal !== null
            ? `signal ${exitSignal}`
            : `exit code ${exitCode ?? "unknown"}`;
        const err = new HubStartupError(
          `Hub backend exited early with ${exitDetail}.`,
          this.getStderrTail(),
          exitCode,
          exitSignal,
        );
        this.lastError = err;
        throw err;
      }

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;

      const healthy = await this.probeHealth(
        `${baseUrl}/api/health`,
        Math.min(1_000, remainingMs),
      );
      if (healthy) {
        if (this.generation !== activeGeneration || exited) {
          if (this.stopPromise) {
            await this.stopPromise;
          }
          throw new HubStartupError(
            "Hub startup was cancelled.",
            this.getStderrTail(),
          );
        }
        this.port = port;
        this.baseUrl = baseUrl;
        this.ready = true;
        return { port, baseUrl };
      }

      const waitMs = Math.min(pollIntervalMs, Math.max(0, deadline - Date.now()));
      if (waitMs > 0) {
        await Promise.race([sleep(waitMs), closeDone]);
      }
    }

    if (exited) {
      await closeDone;
      this.clearIfCurrent(child);
      const exitDetail =
        exitSignal !== null
          ? `signal ${exitSignal}`
          : `exit code ${exitCode ?? "unknown"}`;
      const err = new HubStartupError(
        `Hub backend exited early with ${exitDetail}.`,
        this.getStderrTail(),
        exitCode,
        exitSignal,
      );
      this.lastError = err;
      throw err;
    }

    await this.stop();
    const err = new HubStartupError(
      `Hub backend health check timed out after ${healthTimeoutMs}ms at ${baseUrl}/api/health.`,
      this.getStderrTail(),
      null,
      null,
    );
    this.lastError = err;
    throw err;
  }

  private clearIfCurrent(child: ChildProcess): void {
    if (this.child === child) {
      this.child = null;
      this.port = null;
      this.baseUrl = null;
      this.ready = false;
    }
  }

  private async probeHealth(url: string, timeoutMs: number): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref();
    try {
      const response = await fetch(url, {
        method: "GET",
        signal: controller.signal,
      });
      return response.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private async terminateChild(
    child: ChildProcess,
    platform: NodeJS.Platform,
  ): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    const shutdownTimeoutMs =
      this.options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;

    if (platform === "win32") {
      if (typeof child.pid === "number" && child.pid > 0) {
        await runTaskkill(child.pid, shutdownTimeoutMs);
      }
      await waitForChildExit(child, shutdownTimeoutMs);
      return;
    }

    signalPosixProcessTree(child, "SIGTERM");
    const exitedGracefully = await waitForChildExit(child, shutdownTimeoutMs);
    if (!exitedGracefully) {
      signalPosixProcessTree(child, "SIGKILL");
      await waitForChildExit(child, 1_000);
    }
  }

  async stop(): Promise<void> {
    this.generation += 1;
    const activeChild = this.child;
    this.child = null;
    this.port = null;
    this.baseUrl = null;
    this.ready = false;
    this.startPromise = null;

    if (!activeChild) {
      if (this.stopPromise) {
        await this.stopPromise;
      }
      return;
    }

    const previousStop = this.stopPromise;
    const platform = this.options.platform ?? process.platform;
    const teardown = (async () => {
      if (previousStop) {
        await previousStop;
      }
      await this.terminateChild(activeChild, platform);
    })();

    this.stopPromise = teardown;
    try {
      await teardown;
    } finally {
      if (this.stopPromise === teardown) {
        this.stopPromise = null;
      }
    }
  }
}
