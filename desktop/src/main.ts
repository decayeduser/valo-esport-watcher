import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  type IpcMainInvokeEvent,
} from "electron";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { resolveDataDir } from "./dataDir";
import { buildErrorPageHtml } from "./errorPage";
import { HubManager, HubStartupError } from "./hubManager";
import { resolveRemoteServerUrl, saveRemoteServerUrl } from "./remoteConfig";
import {
  createUiStaticServer,
  getAllowedDevUrl,
  isAllowedNavigationUrl,
  isTrustedErrorSender,
  isTrustedUiSender,
} from "./shellSecurity";

let mainWindow: BrowserWindow | null = null;
let uiServer: http.Server | null = null;
let uiOrigin: string | null = null;
let activeDevOrigin: string | null = null;
let activeErrorPageUrl: string | null = null;
let activeRemoteServerUrl: string | null = null;
let isQuitting = false;
let isBooting = false;

function getRemoteConfigPath(): string {
  return path.join(app.getPath("userData"), "remote-server.json");
}

const hubManager = new HubManager({
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  hubDir: path.resolve(__dirname, "..", "..", "hub"),
});

function resolveUiDistDir(): string {
  if (app.isPackaged) {
    return path.join(app.getAppPath(), "ui-dist");
  }
  return path.resolve(__dirname, "..", "..", "ui", "dist");
}

function closeStaticServer(): Promise<void> {
  const server = uiServer;
  uiServer = null;
  uiOrigin = null;
  if (!server) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

async function ensureStaticServer(distDir: string): Promise<string> {
  if (uiOrigin && uiServer) {
    return uiOrigin;
  }
  const handle = await createUiStaticServer(distDir);
  uiServer = handle.server;
  uiOrigin = handle.origin;
  return uiOrigin;
}

function assertTrustedUiSender(event: IpcMainInvokeEvent): void {
  const senderUrl = event.senderFrame?.url;
  if (
    !isTrustedUiSender(senderUrl, {
      uiOrigin,
      allowedDevOrigin: activeDevOrigin,
    })
  ) {
    throw new Error("Untrusted IPC sender frame.");
  }
}

function assertTrustedErrorSender(event: IpcMainInvokeEvent): void {
  const senderUrl = event.senderFrame?.url;
  if (!isTrustedErrorSender(senderUrl, activeErrorPageUrl)) {
    throw new Error("Untrusted IPC sender frame.");
  }
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: "#000000",
    title: "Valo Univr",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.setMenuBarVisibility(false);

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, targetUrl) => {
    if (
      isAllowedNavigationUrl(targetUrl, {
        uiOrigin,
        allowedDevOrigin: activeDevOrigin,
        activeErrorPageUrl,
      })
    ) {
      return;
    }
    event.preventDefault();
  });

  win.once("ready-to-show", () => {
    win.show();
  });

  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  return win;
}

async function showErrorPage(win: BrowserWindow, err: unknown): Promise<void> {
  const message =
    err instanceof Error ? err.message : "The local hub backend failed to start.";
  const stderrTail =
    err instanceof HubStartupError ? err.stderrTail : hubManager.getStderrTail();
  const html = buildErrorPageHtml(message, stderrTail);
  const errorUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
  activeDevOrigin = null;
  activeErrorPageUrl = errorUrl;
  await win.loadURL(errorUrl);
  if (!win.isVisible()) {
    win.show();
  }
}

async function bootHubAndLoadUi(): Promise<void> {
  if (!mainWindow || isBooting) return;
  isBooting = true;
  try {
    activeRemoteServerUrl = resolveRemoteServerUrl(
      getRemoteConfigPath(),
      process.env,
    );
    if (activeRemoteServerUrl) {
      await hubManager.stop();
    } else {
      await hubManager.start();
    }
    const devUrl = getAllowedDevUrl(process.env, app.isPackaged);
    if (devUrl) {
      activeDevOrigin = new URL(devUrl).origin;
      await mainWindow.loadURL(devUrl);
      activeErrorPageUrl = null;
      return;
    }
    activeDevOrigin = null;
    // Serve ../ui/dist over loopback http://127.0.0.1 so FastAPI CORS permits renderer fetches.
    const origin = await ensureStaticServer(resolveUiDistDir());
    await mainWindow.loadURL(`${origin}/`);
    activeErrorPageUrl = null;
  } catch (err) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      await showErrorPage(mainWindow, err);
    }
  } finally {
    isBooting = false;
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle("valo:get-hub-base-url", (event) => {
    assertTrustedUiSender(event);
    if (activeRemoteServerUrl) {
      return activeRemoteServerUrl;
    }
    const baseUrl = hubManager.getBaseUrl();
    if (!baseUrl) {
      throw new Error("Hub backend is not running.");
    }
    return baseUrl;
  });

  ipcMain.handle("valo:get-remote-server-url", (event) => {
    assertTrustedUiSender(event);
    return activeRemoteServerUrl;
  });

  ipcMain.handle(
    "valo:set-remote-server-url",
    async (event, rawUrl: string | null) => {
      assertTrustedUiSender(event);
      const saved = saveRemoteServerUrl(getRemoteConfigPath(), rawUrl);
      if (saved) {
        activeRemoteServerUrl = saved;
        await hubManager.stop();
        return saved;
      }
      activeRemoteServerUrl = resolveRemoteServerUrl(
        getRemoteConfigPath(),
        process.env,
      );
      if (!activeRemoteServerUrl) {
        await hubManager.start();
      }
      return activeRemoteServerUrl;
    },
  );

  ipcMain.handle("valo:pick-local-video-file", async (event) => {
    assertTrustedUiSender(event);
    const targetWindow = mainWindow ?? undefined;
    const options: Electron.OpenDialogOptions = {
      title: "Select Local Video File",
      properties: ["openFile"],
      filters: [
        { name: "Video Files", extensions: ["mp4", "mkv", "webm", "mov"] },
      ],
    };
    const result = targetWindow
      ? await dialog.showOpenDialog(targetWindow, options)
      : await dialog.showOpenDialog(options);

    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle("valo:open-data-folder", async (event) => {
    assertTrustedUiSender(event);
    const dataDir = resolveDataDir();
    fs.mkdirSync(dataDir, { recursive: true });
    await shell.openPath(dataDir);
  });

  ipcMain.handle("valo:open-logs-folder", async (event) => {
    assertTrustedErrorSender(event);
    const logsDir = path.join(resolveDataDir(), "logs");
    fs.mkdirSync(logsDir, { recursive: true });
    await shell.openPath(logsDir);
  });

  ipcMain.handle("valo:retry-hub-start", async (event) => {
    assertTrustedErrorSender(event);
    if (isBooting) return;
    await hubManager.stop();
    await bootHubAndLoadUi();
  });
}

function shutdownAndExit(exitCode = 0): void {
  if (isQuitting) return;
  isQuitting = true;
  void Promise.allSettled([hubManager.stop(), closeStaticServer()]).finally(
    () => {
      app.exit(exitCode);
    },
  );
}

app.on("before-quit", (event) => {
  if (isQuitting) return;
  event.preventDefault();
  isQuitting = true;
  void Promise.allSettled([hubManager.stop(), closeStaticServer()]).finally(
    () => {
      app.quit();
    },
  );
});

process.on("SIGINT", () => shutdownAndExit(0));
process.on("SIGTERM", () => shutdownAndExit(0));
if (process.platform !== "win32") {
  process.on("SIGHUP", () => shutdownAndExit(0));
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && !isQuitting) {
    mainWindow = createWindow();
    void bootHubAndLoadUi();
  }
});

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  void app.whenReady().then(() => {
    registerIpcHandlers();
    mainWindow = createWindow();
    void bootHubAndLoadUi();
  });
}
