import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  HubManager,
  HubStartupError,
  resolveHubCommand,
} from "../src/hubManager";
import { buildErrorPageHtml } from "../src/errorPage";
import {
  createUiStaticServer,
  getAllowedDevUrl,
  isAllowedNavigationUrl,
  isTrustedErrorSender,
  isTrustedUiSender,
} from "../src/shellSecurity";
import {
  resolveRemoteServerUrl,
  saveRemoteServerUrl,
} from "../src/remoteConfig";

const MOCK_SERVER_SCRIPT = `
const fs = require("node:fs");
const http = require("node:http");
const { spawn } = require("node:child_process");

const port = Number(process.argv[1]);
const pidFile = process.argv[2];
const grandchildPidFile = process.argv[3];

if (grandchildPidFile) {
  // Do not manually forward SIGTERM to grandchild; HubManager must terminate the POSIX process group (-pid).
  const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 10000)"], {
    stdio: "ignore",
  });
  fs.writeFileSync(grandchildPidFile, String(grandchild.pid), "utf8");
}

const server = http.createServer((req, res) => {
  if (req.url === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok", port }));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(port, "127.0.0.1", () => {
  if (pidFile) {
    fs.writeFileSync(pidFile, String(process.pid), "utf8");
  }
});

process.on("SIGTERM", () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
});
`;

const DELAYED_HEALTH_SCRIPT = `
const fs = require("node:fs");
const http = require("node:http");

const port = Number(process.argv[1]);
const delayMs = Number(process.argv[2]);
const pidFile = process.argv[3];
let ready = false;

const server = http.createServer((req, res) => {
  if (req.url === "/api/health") {
    if (!ready) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "starting" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok", port }));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(port, "127.0.0.1", () => {
  if (pidFile) {
    fs.writeFileSync(pidFile, String(process.pid), "utf8");
  }
  setTimeout(() => {
    ready = true;
  }, delayMs);
});
`;

const IGNORE_SIGTERM_SCRIPT = `
const fs = require("node:fs");
const http = require("node:http");

const port = Number(process.argv[1]);
const pidFile = process.argv[2];

process.on("SIGTERM", () => {
  // Intentionally ignore SIGTERM to exercise SIGKILL fallback.
});

const server = http.createServer((req, res) => {
  if (req.url === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(port, "127.0.0.1", () => {
  if (pidFile) {
    fs.writeFileSync(pidFile, String(process.pid), "utf8");
  }
});
`;

const SLOW_SHUTDOWN_SCRIPT = `
const fs = require("node:fs");
const http = require("node:http");

const port = Number(process.argv[1]);
const shutdownDelayMs = Number(process.argv[2]);
const pidFile = process.argv[3];

const server = http.createServer((req, res) => {
  if (req.url === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(port, "127.0.0.1", () => {
  if (pidFile) {
    fs.writeFileSync(pidFile, String(process.pid), "utf8");
  }
});

process.on("SIGTERM", () => {
  setTimeout(() => {
    server.close(() => process.exit(0));
    process.exit(0);
  }, shutdownDelayMs);
});
`;

const HUNG_SCRIPT = `
const fs = require("node:fs");
const pidFile = process.argv[1];
if (pidFile) {
  fs.writeFileSync(pidFile, String(process.pid), "utf8");
}
process.stderr.write("still booting hub backend\\n");
setInterval(() => {}, 10000);
`;

function listenEphemeral(): Promise<{ server: net.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("Expected TCP address"));
        return;
      }
      resolve({ server, port: addr.port });
    });
  });
}

function closeServer(server: net.Server | http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code !== "ESRCH";
  }

  // In Linux PID namespaces without a reaper, terminated grandchildren linger in state Z.
  if (process.platform === "linux") {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const afterComm = stat.slice(stat.lastIndexOf(")") + 2);
      const state = afterComm.trimStart()[0];
      if (state === "Z") {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

async function waitForPidExit(pid: number, timeoutMs = 2000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 30));
  }
  return !isPidAlive(pid);
}

describe("HubManager", () => {
  const managers: HubManager[] = [];
  const servers: Array<net.Server | http.Server> = [];
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "valo-hub-test-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (managers.length > 0) {
      const mgr = managers.pop()!;
      await mgr.stop();
    }
    while (servers.length > 0) {
      await closeServer(servers.pop()!);
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("selects fallback port when default port is occupied and cleans up process group on stop", async () => {
    const { server, port: busyPort } = await listenEphemeral();
    servers.push(server);

    const tmp = makeTempDir();
    const pidFile = path.join(tmp, "child.pid");
    const grandchildPidFile = path.join(tmp, "grandchild.pid");

    const manager = new HubManager({
      preferredPort: busyPort,
      command: process.execPath,
      args: (port) => [
        "-e",
        MOCK_SERVER_SCRIPT,
        String(port),
        pidFile,
        grandchildPidFile,
      ],
      healthTimeoutMs: 5000,
      healthPollIntervalMs: 50,
    });
    managers.push(manager);

    const started = await manager.start();
    expect(started.port).not.toBe(busyPort);
    expect(started.port).toBeGreaterThan(0);
    expect(started.baseUrl).toBe(`http://127.0.0.1:${started.port}`);

    const healthRes = await fetch(`${started.baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const body = (await healthRes.json()) as { status: string; port: number };
    expect(body.status).toBe("ok");
    expect(body.port).toBe(started.port);

    const childPid = Number(fs.readFileSync(pidFile, "utf8").trim());
    const grandchildPid = Number(
      fs.readFileSync(grandchildPidFile, "utf8").trim(),
    );
    expect(isPidAlive(childPid)).toBe(true);
    expect(isPidAlive(grandchildPid)).toBe(true);

    await manager.stop();

    expect(await waitForPidExit(childPid)).toBe(true);
    expect(await waitForPidExit(grandchildPid)).toBe(true);
    await expect(fetch(`${started.baseUrl}/api/health`)).rejects.toThrow();

    // Idempotent second stop
    await expect(manager.stop()).resolves.toBeUndefined();
  });

  it("escalates to SIGKILL when child ignores SIGTERM", async () => {
    const tmp = makeTempDir();
    const pidFile = path.join(tmp, "ignore-sigterm.pid");

    const manager = new HubManager({
      preferredPort: 0,
      command: process.execPath,
      args: (port) => ["-e", IGNORE_SIGTERM_SCRIPT, String(port), pidFile],
      healthTimeoutMs: 5000,
      healthPollIntervalMs: 50,
      shutdownTimeoutMs: 250,
    });
    managers.push(manager);

    await manager.start();
    const childPid = Number(fs.readFileSync(pidFile, "utf8").trim());
    expect(isPidAlive(childPid)).toBe(true);

    await manager.stop();
    expect(await waitForPidExit(childPid, 1500)).toBe(true);
  });

  it("makes concurrent start() callers wait until /api/health is ready and hides unready baseUrl", async () => {
    const tmp = makeTempDir();
    const pidFile = path.join(tmp, "delayed.pid");
    const manager = new HubManager({
      preferredPort: 0,
      command: process.execPath,
      args: (port) => [
        "-e",
        DELAYED_HEALTH_SCRIPT,
        String(port),
        "350",
        pidFile,
      ],
      healthTimeoutMs: 5000,
      healthPollIntervalMs: 40,
    });
    managers.push(manager);

    let firstResolved = false;
    let secondResolved = false;
    const p1 = manager.start().then((res) => {
      firstResolved = true;
      return res;
    });

    // Give the child process time to bind while /api/health is still returning 503.
    await new Promise((r) => setTimeout(r, 120));
    expect(firstResolved).toBe(false);
    expect(manager.getBaseUrl()).toBeNull();
    expect(manager.getPort()).toBeNull();

    const p2 = manager.start().then((res) => {
      secondResolved = true;
      return res;
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(secondResolved).toBe(false);
    expect(manager.getBaseUrl()).toBeNull();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(r2);
    expect(manager.getBaseUrl()).toBe(r1.baseUrl);
    expect(manager.getPort()).toBe(r1.port);

    const res = await fetch(`${r1.baseUrl}/api/health`);
    expect(res.status).toBe(200);
  });

  it("makes concurrent stop() callers await active teardown", async () => {
    const tmp = makeTempDir();
    const pidFile = path.join(tmp, "slow-stop.pid");
    const manager = new HubManager({
      preferredPort: 0,
      command: process.execPath,
      args: (port) => [
        "-e",
        SLOW_SHUTDOWN_SCRIPT,
        String(port),
        "300",
        pidFile,
      ],
      healthTimeoutMs: 5000,
      healthPollIntervalMs: 40,
      shutdownTimeoutMs: 2000,
    });
    managers.push(manager);

    await manager.start();
    const childPid = Number(fs.readFileSync(pidFile, "utf8").trim());
    expect(isPidAlive(childPid)).toBe(true);

    let firstStopDone = false;
    let secondStopAliveAtResolve = true;

    const s1 = manager.stop().then(() => {
      firstStopDone = true;
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(firstStopDone).toBe(false);

    const s2 = manager.stop().then(() => {
      secondStopAliveAtResolve = isPidAlive(childPid);
    });

    await Promise.all([s1, s2]);
    expect(firstStopDone).toBe(true);
    expect(secondStopAliveAtResolve).toBe(false);
    expect(isPidAlive(childPid)).toBe(false);
    expect(manager.getBaseUrl()).toBeNull();
  });

  it("uses preferred port when available", async () => {
    const { server, port: freePort } = await listenEphemeral();
    await closeServer(server);

    const tmp = makeTempDir();
    const pidFile = path.join(tmp, "child.pid");
    const manager = new HubManager({
      preferredPort: freePort,
      command: process.execPath,
      args: (port) => ["-e", MOCK_SERVER_SCRIPT, String(port), pidFile],
      healthTimeoutMs: 5000,
      healthPollIntervalMs: 50,
    });
    managers.push(manager);

    const started = await manager.start();
    expect(started.port).toBe(freePort);
    expect(manager.getBaseUrl()).toBe(`http://127.0.0.1:${freePort}`);

    const childPid = Number(fs.readFileSync(pidFile, "utf8").trim());
    await manager.stop();
    expect(await waitForPidExit(childPid)).toBe(true);
  });

  it("surfaces actionable startup error when hub process exits early", async () => {
    const manager = new HubManager({
      preferredPort: 0,
      command: process.execPath,
      args: [
        "-e",
        "process.stderr.write('boom: missing dependency\\n'); process.exit(42);",
      ],
      healthTimeoutMs: 5000,
      healthPollIntervalMs: 50,
    });
    managers.push(manager);

    let caught: unknown;
    try {
      await manager.start();
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(HubStartupError);
    const startupErr = caught as HubStartupError;
    expect(startupErr.exitCode).toBe(42);
    expect(startupErr.stderrTail).toContain("boom: missing dependency");
    expect(startupErr.message).toMatch(/42/);
  });

  it("terminates child process and surfaces stderr tail on health timeout", async () => {
    const tmp = makeTempDir();
    const pidFile = path.join(tmp, "hung.pid");

    const manager = new HubManager({
      preferredPort: 0,
      command: process.execPath,
      args: ["-e", HUNG_SCRIPT, pidFile],
      healthTimeoutMs: 350,
      healthPollIntervalMs: 50,
    });
    managers.push(manager);

    let caught: unknown;
    try {
      await manager.start();
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(HubStartupError);
    const startupErr = caught as HubStartupError;
    expect(startupErr.message).toMatch(/timed out/i);
    expect(startupErr.stderrTail).toContain("still booting hub backend");

    const childPid = Number(fs.readFileSync(pidFile, "utf8").trim());
    expect(await waitForPidExit(childPid)).toBe(true);
  });

  it("rejects with HubStartupError when executable cannot be spawned", async () => {
    const manager = new HubManager({
      preferredPort: 0,
      command: "/nonexistent/valo-hub-missing-binary",
      args: [],
      healthTimeoutMs: 2000,
    });
    managers.push(manager);

    await expect(manager.start()).rejects.toBeInstanceOf(HubStartupError);
  });

  it("resolves cross-platform spawn commands for packaged and dev modes", () => {
    const linuxPackaged = resolveHubCommand({
      isPackaged: true,
      platform: "linux",
      resourcesPath: "/opt/valo/resources",
      hubDir: "/repo/hub",
      host: "0.0.0.0",
      port: 8742,
    });
    expect(linuxPackaged.command).toBe(
      path.posix.join("/opt/valo/resources", "hub", "valo-hub"),
    );
    expect(linuxPackaged.args).toEqual(["--host", "0.0.0.0", "--port", "8742"]);

    const winPackaged = resolveHubCommand({
      isPackaged: true,
      platform: "win32",
      resourcesPath: "C:\\app\\resources",
      hubDir: "C:\\repo\\hub",
      host: "0.0.0.0",
      port: 8742,
    });
    expect(winPackaged.command).toBe(
      "C:\\app\\resources\\hub\\valo-hub.exe",
    );
    expect(winPackaged.args).toEqual(["--host", "0.0.0.0", "--port", "8742"]);

    const linuxDev = resolveHubCommand({
      isPackaged: false,
      platform: "linux",
      resourcesPath: "/opt/valo/resources",
      hubDir: "/repo/hub",
      host: "0.0.0.0",
      port: 9001,
    });
    expect(linuxDev.command).toBe("/repo/hub/.venv/bin/python");
    expect(linuxDev.args).toContain("--port");
    expect(linuxDev.args).toContain("9001");
    expect(linuxDev.args.join(" ")).toContain("valo_hub.app");

    const winDev = resolveHubCommand({
      isPackaged: false,
      platform: "win32",
      resourcesPath: "C:\\app\\resources",
      hubDir: "C:\\repo\\hub",
      host: "0.0.0.0",
      port: 9001,
    });
    expect(winDev.command).toBe(
      "C:\\repo\\hub\\.venv\\Scripts\\python.exe",
    );

    const withParent = resolveHubCommand({
      isPackaged: true,
      platform: "linux",
      resourcesPath: "/opt/valo/resources",
      hubDir: "/repo/hub",
      host: "0.0.0.0",
      port: 8742,
      parentPid: 12345,
    });
    expect(withParent.args).toEqual([
      "--host",
      "0.0.0.0",
      "--port",
      "8742",
      "--parent-pid",
      "12345",
    ]);
  });
});

describe("shellSecurity & static server", () => {
  const servers: http.Server[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await closeServer(servers.pop()!);
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("enforces loopback dev URL and ignores VALO_UNIVR_DEV_URL when packaged", () => {
    expect(
      getAllowedDevUrl(
        { VALO_UNIVR_DEV_URL: "http://127.0.0.1:5173" },
        true,
      ),
    ).toBeNull();
    expect(
      getAllowedDevUrl(
        { VALO_UNIVR_DEV_URL: "http://127.0.0.1:5173" },
        false,
      ),
    ).toBe("http://127.0.0.1:5173/");
    expect(
      getAllowedDevUrl(
        { VALO_UNIVR_DEV_URL: "http://localhost:5173" },
        false,
      ),
    ).toBe("http://localhost:5173/");
    expect(
      getAllowedDevUrl({ VALO_UNIVR_DEV_URL: "http://[::1]:5173" }, false),
    ).toBe("http://[::1]:5173/");
    expect(() =>
      getAllowedDevUrl({ VALO_UNIVR_DEV_URL: "https://evil.example" }, false),
    ).toThrow(/loopback/i);
    expect(() =>
      getAllowedDevUrl({ VALO_UNIVR_DEV_URL: "file:///etc/passwd" }, false),
    ).toThrow(/protocol/i);
  });

  it("validates navigation URLs and IPC sender origins strictly", () => {
    const errorUrl = "data:text/html;charset=utf-8,%3Ch1%3EError%3C%2Fh1%3E";
    const ctx = {
      uiOrigin: "http://127.0.0.1:41234",
      allowedDevOrigin: "http://localhost:5173",
      activeErrorPageUrl: errorUrl,
    };

    expect(isAllowedNavigationUrl("http://127.0.0.1:41234/#/feed", ctx)).toBe(
      true,
    );
    expect(isAllowedNavigationUrl("http://localhost:5173/watch/1", ctx)).toBe(
      true,
    );
    expect(isAllowedNavigationUrl(errorUrl, ctx)).toBe(true);
    expect(
      isAllowedNavigationUrl("data:text/html,<script>evil()</script>", ctx),
    ).toBe(false);
    expect(isAllowedNavigationUrl("https://evil.example/", ctx)).toBe(false);

    expect(isTrustedUiSender("http://127.0.0.1:41234/", ctx)).toBe(true);
    expect(isTrustedUiSender("http://localhost:5173/", ctx)).toBe(true);
    expect(isTrustedUiSender(errorUrl, ctx)).toBe(false);
    expect(isTrustedUiSender("https://evil.example/", ctx)).toBe(false);
    expect(isTrustedUiSender(undefined, ctx)).toBe(false);

    expect(isTrustedErrorSender(errorUrl, errorUrl)).toBe(true);
    expect(
      isTrustedErrorSender("data:text/html,<script>evil()</script>", errorUrl),
    ).toBe(false);
    expect(isTrustedErrorSender("http://127.0.0.1:41234/", errorUrl)).toBe(
      false,
    );
    expect(isTrustedErrorSender(errorUrl, null)).toBe(false);
  });

  it("rejects %00 null bytes, traversal, bad methods, and missing assets without crashing", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "valo-static-test-"));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, "index.html"), "<html>ok</html>", "utf8");

    const { server, origin } = await createUiStaticServer(dir);
    servers.push(server);

    const nullByteRes = await fetch(`${origin}/index.html%00.js`);
    expect(nullByteRes.status).toBe(400);

    const traversalRes = await new Promise<number>((resolve, reject) => {
      const parsed = new URL(origin);
      const req = http.request(
        {
          host: parsed.hostname,
          port: parsed.port,
          path: "/%2e%2e%2fpackage.json",
          method: "GET",
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(traversalRes).toBe(403);

    const missingAssetRes = await fetch(`${origin}/assets/missing.js`);
    expect(missingAssetRes.status).toBe(404);

    const postRes = await fetch(`${origin}/`, { method: "POST" });
    expect(postRes.status).toBe(405);

    // Server remains healthy after %00 and traversal attempts.
    const okRes = await fetch(`${origin}/`);
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe("<html>ok</html>");
  });
});

describe("buildErrorPageHtml", () => {
  it("renders obsidian sharp-cornered error screen with escaped stderr and no green or exclamation marks", () => {
    const html = buildErrorPageHtml(
      "Hub exited early with code 1",
      "<script>alert(1)</script>\nTraceback: failure",
    );

    expect(html).toContain("#000000");
    expect(html).toContain("#1F1F1F");
    expect(html).toContain("#FF9B22");
    expect(html).toContain("#D9383A");
    expect(html).toContain("border-radius: 0px");
    expect(html).toContain("Retry");
    expect(html).toContain("View Logs");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");

    // Brand invariant checks: zero green colors, zero non-zero border-radius, zero exclamation marks in copy
    expect(html).not.toMatch(/\b(green|lime|emerald|sage)\b|#10B981|#B8FC64|#B7DA97/i);
    const radiusMatches = html.match(/border-radius\s*:\s*([^;}"']+)/gi) ?? [];
    for (const match of radiusMatches) {
      expect(match).toMatch(/border-radius\s*:\s*0(?:px|rem)?$/i);
    }
    const withoutDoctypeAndScripts = html
      .replace(/<!doctype[^>]*>/i, "")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<[^>]+>/g, " ");
    expect(withoutDoctypeAndScripts).not.toContain("!");
  });
});

describe("remoteConfig", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("prioritizes VALO_UNIVR_REMOTE_URL over remote-server.json, validates schemes, and clears on null", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "valo-remote-cfg-"));
    tempDirs.push(tmp);
    const cfgPath = path.join(tmp, "remote-server.json");

    expect(resolveRemoteServerUrl(cfgPath, {})).toBeNull();

    // Persist a valid HTTPS Tailscale URL (trailing slash trimmed)
    const saved = saveRemoteServerUrl(
      cfgPath,
      "https://valo-pi.tail123.ts.net/",
    );
    expect(saved).toBe("https://valo-pi.tail123.ts.net");
    expect(resolveRemoteServerUrl(cfgPath, {})).toBe(
      "https://valo-pi.tail123.ts.net",
    );

    // VALO_UNIVR_REMOTE_URL takes precedence over config file
    expect(
      resolveRemoteServerUrl(cfgPath, {
        VALO_UNIVR_REMOTE_URL: "http://192.168.1.99:8742/",
      }),
    ).toBe("http://192.168.1.99:8742");

    // Rejects unsafe schemes
    expect(() => saveRemoteServerUrl(cfgPath, "file:///etc/passwd")).toThrow(
      /http:\/\/ or https:\/\//i,
    );
    expect(() => saveRemoteServerUrl(cfgPath, "javascript:alert(1)")).toThrow(
      /http:\/\/ or https:\/\//i,
    );
    expect(() =>
      resolveRemoteServerUrl(cfgPath, {
        VALO_UNIVR_REMOTE_URL: "file:///etc/passwd",
      }),
    ).toThrow(/http:\/\/ or https:\/\//i);

    // Clearing removes config file and restores local mode
    expect(saveRemoteServerUrl(cfgPath, null)).toBeNull();
    expect(fs.existsSync(cfgPath)).toBe(false);
    expect(resolveRemoteServerUrl(cfgPath, {})).toBeNull();
  });
});
