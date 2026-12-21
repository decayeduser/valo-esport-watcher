import { contextBridge, ipcRenderer } from "electron";

interface ValoDesktopBridge {
  getHubBaseUrl(): Promise<string>;
  pickLocalVideoFile(): Promise<string | null>;
  openDataFolder(): Promise<void>;
}

interface ValoDesktopShellBridge {
  retryHubStart(): Promise<void>;
  openLogsFolder(): Promise<void>;
}

const desktopBridge: ValoDesktopBridge = {
  getHubBaseUrl: () => ipcRenderer.invoke("valo:get-hub-base-url"),
  pickLocalVideoFile: () => ipcRenderer.invoke("valo:pick-local-video-file"),
  openDataFolder: () => ipcRenderer.invoke("valo:open-data-folder"),
};

const shellBridge: ValoDesktopShellBridge = {
  retryHubStart: () => ipcRenderer.invoke("valo:retry-hub-start"),
  openLogsFolder: () => ipcRenderer.invoke("valo:open-logs-folder"),
};

contextBridge.exposeInMainWorld("valoDesktop", desktopBridge);
contextBridge.exposeInMainWorld("valoDesktopShell", shellBridge);
