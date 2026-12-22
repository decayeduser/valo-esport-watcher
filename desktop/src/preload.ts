import { contextBridge, ipcRenderer } from "electron";

interface ValoDesktopBridge {
  getHubBaseUrl(): Promise<string>;
  getRemoteServerUrl(): Promise<string | null>;
  setRemoteServerUrl(url: string | null): Promise<string | null>;
  pickLocalVideoFile(): Promise<string | null>;
  openDataFolder(): Promise<void>;
}

interface ValoDesktopShellBridge {
  retryHubStart(): Promise<void>;
  openLogsFolder(): Promise<void>;
}

const desktopBridge: ValoDesktopBridge = {
  getHubBaseUrl: () => ipcRenderer.invoke("valo:get-hub-base-url"),
  getRemoteServerUrl: () => ipcRenderer.invoke("valo:get-remote-server-url"),
  setRemoteServerUrl: (url: string | null) =>
    ipcRenderer.invoke("valo:set-remote-server-url", url),
  pickLocalVideoFile: () => ipcRenderer.invoke("valo:pick-local-video-file"),
  openDataFolder: () => ipcRenderer.invoke("valo:open-data-folder"),
};

const shellBridge: ValoDesktopShellBridge = {
  retryHubStart: () => ipcRenderer.invoke("valo:retry-hub-start"),
  openLogsFolder: () => ipcRenderer.invoke("valo:open-logs-folder"),
};

contextBridge.exposeInMainWorld("valoDesktop", desktopBridge);
contextBridge.exposeInMainWorld("valoDesktopShell", shellBridge);
