import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Check,
  Download,
  HardDrive,
  Link2,
  QrCode,
  Radar,
  RefreshCw,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { Link } from "react-router-dom";
import { useAdapter } from "@/api/AdapterContext";
import type {
  AndroidBridgeAdapter,
  ApkUpdateCheckResult,
  DiscoveredHub,
  LocalCatalogSnapshot,
  StorageStats,
} from "@/api/androidAdapter";
import type { SyncProgressEvent } from "@/api/valoSyncBridge";
import { ConnectionErrorPrompt } from "@/components/ConnectionErrorPrompt";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/useAppStore";
import type { MapVideoSummary, MobileQuality } from "@/types/models";

type SelectiveMode = "series" | "maps";

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return "0.0 MB";
  }
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  return `${mb.toFixed(1)} MB`;
}

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) {
    return "0.0 MB/s";
  }
  return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
}

function getMapSizeBytes(
  mapVideo: MapVideoSummary,
  quality: MobileQuality,
): number | null {
  if (quality === "original") {
    return mapVideo.pc_file_size ?? mapVideo.mobile_file_size;
  }
  return mapVideo.mobile_file_size ?? mapVideo.pc_file_size;
}

function statusLabel(status: SyncProgressEvent["status"]): string {
  switch (status) {
    case "downloading":
      return "Downloading";
    case "verifying":
      return "Verifying";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
  }
}

export function SyncPage() {
  const adapter = useAdapter();
  const runtime = useAppStore((s) => s.runtime);
  const spoilerShield = useAppStore((s) => s.spoilerShield);

  const isAndroidAdapter =
    runtime === "android" && "syncNow" in adapter && "offloadLocalVideo" in adapter;
  const androidAdapter = isAndroidAdapter
    ? (adapter as AndroidBridgeAdapter)
    : null;

  const [snapshot, setSnapshot] = useState<LocalCatalogSnapshot | null>(null);
  const [storage, setStorage] = useState<StorageStats>({
    videoIds: [],
    thumbnailIds: [],
    totalVideoBytes: 0,
    totalThumbnailBytes: 0,
  });
  const [connected, setConnected] = useState<boolean>(false);
  const [apkInfo, setApkInfo] = useState<ApkUpdateCheckResult | null>(null);
  const [quality, setQuality] = useState<MobileQuality>("720p_mobile");

  const [discoveredHubs, setDiscoveredHubs] = useState<DiscoveredHub[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [qrInput, setQrInput] = useState("");
  const [manualHost, setManualHost] = useState("");
  const [manualPort, setManualPort] = useState("8742");
  const [manualPin, setManualPin] = useState("");

  const [selectiveMode, setSelectiveMode] = useState<SelectiveMode>("series");
  const [selectedSeriesIds, setSelectedSeriesIds] = useState<string[]>([]);
  const [selectedMapIds, setSelectedMapIds] = useState<string[]>([]);

  const [progressByMap, setProgressByMap] = useState<
    Record<string, SyncProgressEvent>
  >({});
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const manualHostInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveSelectiveMode: SelectiveMode = spoilerShield
    ? "series"
    : selectiveMode;

  const refreshState = useCallback(
    async (runHealthCheck = true) => {
      if (!androidAdapter) return;
      const [snap, stats] = await Promise.all([
        androidAdapter.getLocalCatalogSnapshot(),
        androidAdapter.getStorageStats(),
      ]);
      setSnapshot(snap);
      setStorage(stats);
      setQuality(snap.settings.mobile_quality);

      if (snap.pairing && runHealthCheck) {
        try {
          await androidAdapter.getHealth();
          setConnected(true);
        } catch {
          setConnected(false);
        }
      } else if (!snap.pairing) {
        setConnected(false);
      }

      try {
        const apk = await androidAdapter.checkApkUpdate();
        setApkInfo(apk);
      } catch {
        // Ignore version lookup failures in offline mode.
      }
    },
    [androidAdapter],
  );

  useEffect(() => {
    if (!androidAdapter) return;
    void refreshState(true);

    let disposed = false;
    let removeListener: (() => Promise<void>) | null = null;

    void androidAdapter
      .onSyncProgress((event) => {
        if (disposed) return;
        setProgressByMap((prev) => ({
          ...prev,
          [event.mapId]: event,
        }));
        if (event.status === "completed") {
          void androidAdapter.getStorageStats().then((stats) => {
            if (!disposed) {
              setStorage(stats);
            }
          });
        }
      })
      .then((handle) => {
        if (disposed) {
          void handle.remove();
        } else {
          removeListener = handle.remove;
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      if (removeListener) {
        void removeListener();
      }
    };
  }, [androidAdapter, refreshState]);

  const downloadedSet = useMemo(
    () => new Set(storage.videoIds),
    [storage.videoIds],
  );
  const offloadedSet = useMemo(
    () => new Set(snapshot?.syncedOffloaded ?? []),
    [snapshot?.syncedOffloaded],
  );

  const seriesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of snapshot?.series ?? []) {
      map.set(s.id, s.title);
    }
    return map;
  }, [snapshot?.series]);

  const readyMaps = useMemo(
    () =>
      (snapshot?.mapVideos ?? []).filter(
        (m) => m.status === "ready" && !m.deleted_at,
      ),
    [snapshot?.mapVideos],
  );

  const activeProgressEvents = useMemo(
    () => Object.values(progressByMap),
    [progressByMap],
  );

  const hasActiveDownload = activeProgressEvents.some(
    (ev) => ev.status === "downloading" || ev.status === "verifying",
  );

  if (!androidAdapter) {
    return (
      <Card className="mx-auto max-w-2xl">
        <CardHeader>
          <CardTitle className="text-2xl">Wi-Fi Sync</CardTitle>
          <CardDescription>
            Offline Wi-Fi sync runs inside the Android companion app. Pair your
            phone using the QR code on the Settings page.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex gap-3">
          <Button asChild>
            <Link to="/settings">Open Settings</Link>
          </Button>
          <Button asChild variant="outline">
            <Link to="/ingest">Open Ingest</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  const handleDiscover = async () => {
    setError(null);
    setNotice(null);
    setDiscovering(true);
    try {
      const hubs = await androidAdapter.discoverHubs(4000);
      setDiscoveredHubs(hubs);
      if (hubs.length === 0) {
        setNotice("No PC Hubs found on this Wi-Fi network. Enter the IP and PIN manually.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Discovery failed.");
    } finally {
      setDiscovering(false);
    }
  };

  const handlePairQr = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusyAction("pair-qr");
    try {
      const pairing = await androidAdapter.pairWithQr(qrInput);
      setQrInput("");
      setNotice(`Paired with ${pairing.hubName} at ${pairing.host}:${pairing.port}.`);
      await refreshState(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid QR payload.");
    } finally {
      setBusyAction(null);
    }
  };

  const handlePairPin = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusyAction("pair-pin");
    try {
      const pairing = await androidAdapter.pairWithPin(
        manualHost,
        Number(manualPort),
        manualPin,
      );
      setManualPin("");
      setNotice(`Paired with ${pairing.hubName} at ${pairing.host}:${pairing.port}.`);
      await refreshState(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Pairing with PIN failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleQualityChange = async (nextQuality: MobileQuality) => {
    setQuality(nextQuality);
    await androidAdapter.updateSettings({ mobile_quality: nextQuality });
  };

  const handleSyncAll = async () => {
    setError(null);
    setNotice(null);
    setBusyAction("sync-all");
    try {
      const result = await androidAdapter.syncNow({
        mode: "all",
        quality,
        spoilerShield,
      });
      setConnected(true);
      setNotice(
        result.queuedVideoIds.length > 0
          ? "Sync started for new videos."
          : "Library is up to date. Offloaded videos stay offloaded until re-downloaded.",
      );
      await refreshState(false);
    } catch (err) {
      setConnected(false);
      setError(err instanceof Error ? err.message : "Sync failed. Check Hub connection.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncSelected = async () => {
    setError(null);
    setNotice(null);
    setBusyAction("sync-selected");
    try {
      const result = await androidAdapter.syncNow(
        effectiveSelectiveMode === "series"
          ? {
              mode: "selected",
              selectedSeriesIds,
              quality,
              spoilerShield,
            }
          : {
              mode: "selected",
              selectedMapIds,
              quality,
              spoilerShield,
            },
      );
      setConnected(true);
      setNotice(
        result.queuedVideoIds.length > 0
          ? "Selected items queued for download."
          : "Selected items are already stored on this device.",
      );
      await refreshState(false);
    } catch (err) {
      setConnected(false);
      setError(err instanceof Error ? err.message : "Selected sync failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelSync = async () => {
    setError(null);
    try {
      await androidAdapter.cancelSync();
      setNotice("Sync cancellation requested.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to cancel sync.");
    }
  };

  const handleOffloadMap = async (mapId: string) => {
    setError(null);
    setNotice(null);
    setBusyAction(`offload-${mapId}`);
    try {
      await androidAdapter.offloadLocalVideo(mapId);
      setNotice("Local video offloaded. Catalog entry remains available.");
      await refreshState(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Offload failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleRedownloadMap = async (mapId: string) => {
    setError(null);
    setNotice(null);
    setBusyAction(`redownload-${mapId}`);
    try {
      await androidAdapter.redownloadVideo(mapId, { spoilerShield });
      setNotice("Re-download queued.");
      await refreshState(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Re-download failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleOffloadSeries = async (seriesId: string) => {
    setError(null);
    setNotice(null);
    setBusyAction(`offload-series-${seriesId}`);
    try {
      const targets = readyMaps.filter(
        (m) => m.series_id === seriesId && downloadedSet.has(m.id),
      );
      for (const m of targets) {
        await androidAdapter.offloadLocalVideo(m.id);
      }
      setNotice("Series local files offloaded.");
      await refreshState(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Series offload failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleRedownloadSeries = async (seriesId: string) => {
    setError(null);
    setNotice(null);
    setBusyAction(`redownload-series-${seriesId}`);
    try {
      const result = await androidAdapter.syncNow({
        mode: "selected",
        selectedSeriesIds: [seriesId],
        quality,
        spoilerShield,
      });
      setConnected(true);
      setNotice(
        result.queuedVideoIds.length > 0
          ? "Series queued for re-download."
          : "Series files are already stored on this device.",
      );
      await refreshState(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Series re-download failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCheckApk = async () => {
    setError(null);
    setNotice(null);
    setBusyAction("check-apk");
    try {
      const result = await androidAdapter.checkApkUpdate();
      setApkInfo(result);
      setNotice(
        result.updateAvailable
          ? "A newer APK is available on the PC Hub."
          : "Installed app matches the latest available release.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update check failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleInstallApk = async () => {
    setError(null);
    setNotice(null);
    setBusyAction("install-apk");
    try {
      const result = await androidAdapter.installApkUpdate();
      setNotice(
        result.installedIntentLaunched
          ? "APK download verified. Follow Android installer prompts."
          : "APK verified. Enable Install unknown apps for Valo Univr in Android Settings, then tap Update App again.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "APK update failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCheckConnection = async () => {
    if (!androidAdapter) return;
    setError(null);
    setNotice(null);
    setBusyAction("check-connection");
    try {
      await androidAdapter.getHealth();
      setConnected(true);
      setNotice("Connected to PC Hub.");
      await refreshState(false);
    } catch (err) {
      setConnected(false);
      setError(
        err instanceof Error ? err.message : "Failed to reach PC Hub.",
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenPairingSettings = () => {
    const activePairing = snapshot?.pairing;
    if (activePairing) {
      if (!manualHost.trim()) {
        setManualHost(activePairing.host);
      }
      if (!manualPort.trim() || manualPort === "8742") {
        setManualPort(String(activePairing.port));
      }
    }
    const input = manualHostInputRef.current;
    if (input) {
      if (typeof input.scrollIntoView === "function") {
        input.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      input.focus();
    }
  };

  const handleOpenWifiSettings = async () => {
    if (!androidAdapter) return;
    try {
      const opened = await androidAdapter.openWifiSettings();
      if (!opened) {
        setNotice(
          "Open Android Wi-Fi settings and connect to the same network as your PC.",
        );
      }
    } catch {
      setNotice(
        "Open Android Wi-Fi settings and connect to the same network as your PC.",
      );
    }
  };

  const toggleSeriesSelection = (seriesId: string) => {
    setSelectedSeriesIds((prev) =>
      prev.includes(seriesId)
        ? prev.filter((id) => id !== seriesId)
        : [...prev, seriesId],
    );
  };

  const toggleMapSelection = (mapId: string) => {
    setSelectedMapIds((prev) =>
      prev.includes(mapId) ? prev.filter((id) => id !== mapId) : [...prev, mapId],
    );
  };

  const pairing = snapshot?.pairing ?? null;
  const statusBadgeText = !pairing
    ? "Unpaired"
    : connected
      ? "Connected"
      : "Offline Mode";

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading text-3xl font-bold uppercase tracking-wider text-foreground">
            Wi-Fi Sync
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Pair with your PC Hub over local Wi-Fi to transfer VODs, watch
            progress, and APK updates for offline viewing.
          </p>
        </div>

        <Badge
          variant={connected ? "default" : "outline"}
          className={cn(
            "gap-1.5 px-3 py-1.5 text-xs",
            connected && "border border-primary bg-primary text-primary-foreground",
            !connected && pairing && "border-border bg-card text-foreground",
            !pairing && "border-border bg-card text-muted-foreground",
          )}
        >
          {connected ? (
            <Wifi className="h-3.5 w-3.5" />
          ) : (
            <WifiOff className="h-3.5 w-3.5" />
          )}
          <span>{statusBadgeText}</span>
        </Badge>
      </div>

      {error && (
        <ConnectionErrorPrompt
          error={error}
          runtime="android"
          onOpenConnectionSettings={handleOpenPairingSettings}
          onOpenWifiSettings={() => void handleOpenWifiSettings()}
          onRetry={pairing ? () => void handleCheckConnection() : undefined}
        />
      )}

      {notice && !error && (
        <div
          role="status"
          className="flex items-start gap-2.5 border border-primary bg-card p-3.5 text-sm text-foreground"
        >
          <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <span>{notice}</span>
        </div>
      )}

      {/* Section 1: Wi-Fi Pairing & Connection */}
      <section aria-label="Wi-Fi pairing">
        <Card>
          <CardHeader className="border-b border-border pb-4">
            <div className="flex items-center gap-2 text-primary">
              <Link2 className="h-4 w-4" />
              <span className="font-heading text-xs font-bold uppercase tracking-wider">
                Connection
              </span>
            </div>
            <CardTitle className="text-xl">Pairing &amp; Status</CardTitle>
            <CardDescription>
              Use the QR payload from your PC Hub Settings page, discover PCs on
              your Wi-Fi network, or enter the host, port, and 6-digit PIN.
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-5 pt-5">
            {pairing && (
              <div className="flex flex-wrap items-center justify-between gap-3 border border-border bg-background p-4">
                <div className="space-y-1">
                  <p className="font-heading text-sm font-bold uppercase tracking-wider text-foreground">
                    {pairing.hubName}
                  </p>
                  <p className="font-mono text-xs tabular-nums text-muted-foreground">
                    http://{pairing.host}:{pairing.port}
                  </p>
                  {snapshot?.lastSyncAt && (
                    <p className="text-xs tabular-nums text-muted-foreground">
                      Last sync: {snapshot.lastSyncAt}
                    </p>
                  )}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busyAction === "check-connection"}
                  onClick={() => void handleCheckConnection()}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Check Connection</span>
                </Button>
              </div>
            )}

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              {/* Discover + QR Payload */}
              <div className="space-y-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Network Discovery
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={discovering}
                      onClick={() => void handleDiscover()}
                    >
                      <Radar className="h-3.5 w-3.5" />
                      <span>{discovering ? "Scanning..." : "Discover PCs"}</span>
                    </Button>
                  </div>

                  {discoveredHubs.length > 0 && (
                    <div className="space-y-2">
                      {discoveredHubs.map((hub) => (
                        <button
                          key={`${hub.host}:${hub.port}`}
                          type="button"
                          onClick={() => {
                            setManualHost(hub.host);
                            setManualPort(String(hub.port));
                          }}
                          className="flex w-full items-center justify-between border border-border bg-background px-3 py-2.5 text-left transition-colors hover:bg-surface-hover"
                        >
                          <span className="font-heading text-sm font-bold uppercase tracking-wider text-foreground">
                            {hub.name}
                          </span>
                          <span className="font-mono text-xs tabular-nums text-primary">
                            {hub.host}:{hub.port}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <form onSubmit={(e) => void handlePairQr(e)} className="space-y-2">
                  <label
                    htmlFor="sync-qr-payload"
                    className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                  >
                    <QrCode className="h-3.5 w-3.5" />
                    <span>QR Payload</span>
                  </label>
                  <Input
                    id="sync-qr-payload"
                    type="text"
                    placeholder='{"host":"192.168.1.44","port":8742,"token":"..."}'
                    value={qrInput}
                    onChange={(e) => setQrInput(e.target.value)}
                  />
                  <Button
                    type="submit"
                    variant="outline"
                    size="sm"
                    disabled={!qrInput.trim() || busyAction === "pair-qr"}
                  >
                    <span>Pair with QR</span>
                  </Button>
                </form>
              </div>

              {/* Manual Host + Port + PIN */}
              <form onSubmit={(e) => void handlePairPin(e)} className="space-y-3">
                <span className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Manual Pairing
                </span>
                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2 space-y-1">
                    <label
                      htmlFor="sync-manual-host"
                      className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      Host
                    </label>
                    <Input
                      ref={manualHostInputRef}
                      id="sync-manual-host"
                      type="text"
                      placeholder="192.168.1.44"
                      value={manualHost}
                      onChange={(e) => setManualHost(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="sync-manual-port"
                      className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      Port
                    </label>
                    <Input
                      id="sync-manual-port"
                      type="number"
                      min={1}
                      max={65535}
                      className="tabular-nums"
                      value={manualPort}
                      onChange={(e) => setManualPort(e.target.value)}
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="sync-manual-pin"
                    className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                  >
                    6-Digit PIN
                  </label>
                  <Input
                    id="sync-manual-pin"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="000000"
                    className="font-mono tracking-[0.2em] tabular-nums"
                    value={manualPin}
                    onChange={(e) => setManualPin(e.target.value)}
                  />
                </div>

                <Button
                  type="submit"
                  disabled={
                    !manualHost.trim() ||
                    !manualPin.trim() ||
                    busyAction === "pair-pin"
                  }
                >
                  <span>Pair with PIN</span>
                </Button>
              </form>
            </div>
          </CardContent>
        </Card>
      </section>

      {/* Section 2: Sync Controls & Queue */}
      <section aria-label="Sync controls">
        <Card>
          <CardHeader className="border-b border-border pb-4">
            <div className="flex items-center gap-2 text-primary">
              <RefreshCw className="h-4 w-4" />
              <span className="font-heading text-xs font-bold uppercase tracking-wider">
                Sync Queue
              </span>
            </div>
            <CardTitle className="text-xl">Sync Controls</CardTitle>
            <CardDescription>
              {spoilerShield
                ? "Spoiler Shield is ON. Selective sync shows series only and hides map counts and scores."
                : "Spoiler Shield is OFF. Choose full series or individual map files to transfer."}
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-5 pt-5">
            <div className="flex flex-wrap items-center justify-between gap-4 border border-border bg-background p-4">
              <div className="space-y-1.5">
                <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Download Quality
                </span>
                <div className="flex gap-2" role="group" aria-label="Download quality">
                  <Button
                    type="button"
                    size="sm"
                    variant={quality === "720p_mobile" ? "default" : "outline"}
                    aria-pressed={quality === "720p_mobile"}
                    onClick={() => void handleQualityChange("720p_mobile")}
                  >
                    720p Mobile
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={quality === "original" ? "default" : "outline"}
                    aria-pressed={quality === "original"}
                    onClick={() => void handleQualityChange("original")}
                  >
                    Original
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={!pairing || busyAction === "sync-all"}
                  onClick={() => void handleSyncAll()}
                >
                  <Download className="h-4 w-4" />
                  <span>Sync All New</span>
                </Button>
              </div>
            </div>

            {/* Selective Sync Toggle */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex gap-2" role="group" aria-label="Selective sync mode">
                  <Button
                    type="button"
                    size="sm"
                    variant={effectiveSelectiveMode === "series" ? "default" : "outline"}
                    aria-pressed={effectiveSelectiveMode === "series"}
                    onClick={() => setSelectiveMode("series")}
                  >
                    Pick Series
                  </Button>
                  {!spoilerShield && (
                    <Button
                      type="button"
                      size="sm"
                      variant={effectiveSelectiveMode === "maps" ? "default" : "outline"}
                      aria-pressed={effectiveSelectiveMode === "maps"}
                      onClick={() => setSelectiveMode("maps")}
                    >
                      Pick Maps
                    </Button>
                  )}
                </div>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={
                    !pairing ||
                    busyAction === "sync-selected" ||
                    (effectiveSelectiveMode === "series"
                      ? selectedSeriesIds.length === 0
                      : selectedMapIds.length === 0)
                  }
                  onClick={() => void handleSyncSelected()}
                >
                  <span>
                    {effectiveSelectiveMode === "series"
                      ? "Sync Selected Series"
                      : "Sync Selected Maps"}
                  </span>
                </Button>
              </div>

              {effectiveSelectiveMode === "series" ? (
                <div className="space-y-2">
                  {(snapshot?.series ?? []).length === 0 ? (
                    <div className="border border-border bg-background px-4 py-6 text-center text-sm text-muted-foreground">
                      No series synced yet. Pair with a PC Hub and run Sync All New.
                    </div>
                  ) : (
                    (snapshot?.series ?? []).map((series) => {
                      const checked = selectedSeriesIds.includes(series.id);
                      return (
                        <label
                          key={series.id}
                          className={cn(
                            "flex cursor-pointer items-center justify-between gap-3 border px-4 py-3 transition-colors",
                            checked
                              ? "border-primary bg-surface"
                              : "border-border bg-background hover:bg-surface-hover",
                          )}
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleSeriesSelection(series.id)}
                              className="h-4 w-4 accent-primary"
                            />
                            <div className="min-w-0">
                              <p className="truncate font-heading text-base font-bold uppercase tracking-wider text-foreground">
                                {series.title}
                              </p>
                              <p className="truncate text-xs text-muted-foreground">
                                {series.tournament}
                              </p>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <Badge variant="outline" className="tabular-nums">
                              {series.format}
                            </Badge>
                            <span className="font-mono text-xs tabular-nums text-muted-foreground">
                              {series.match_date}
                            </span>
                          </div>
                        </label>
                      );
                    })
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  {readyMaps.length === 0 ? (
                    <div className="border border-border bg-background px-4 py-6 text-center text-sm text-muted-foreground">
                      No maps synced yet.
                    </div>
                  ) : (
                    readyMaps.map((m) => {
                      const checked = selectedMapIds.includes(m.id);
                      const sizeBytes = getMapSizeBytes(m, quality);
                      const isDownloaded = downloadedSet.has(m.id);
                      const isOffloaded = offloadedSet.has(m.id);
                      return (
                        <label
                          key={m.id}
                          className={cn(
                            "flex cursor-pointer flex-wrap items-center justify-between gap-3 border px-4 py-3 transition-colors",
                            checked
                              ? "border-primary bg-surface"
                              : "border-border bg-background hover:bg-surface-hover",
                          )}
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleMapSelection(m.id)}
                              className="h-4 w-4 accent-primary"
                            />
                            <div className="min-w-0">
                              <p className="truncate font-heading text-sm font-bold uppercase tracking-wider text-foreground">
                                {m.map_name}
                              </p>
                              <p className="truncate text-xs text-muted-foreground">
                                {seriesById.get(m.series_id) ?? m.title}
                              </p>
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs tabular-nums text-muted-foreground">
                              {m.id}
                            </span>
                            {sizeBytes !== null && (
                              <Badge variant="muted" className="tabular-nums">
                                {formatBytes(sizeBytes)}
                              </Badge>
                            )}
                            <Badge variant={isDownloaded ? "default" : "outline"}>
                              {isDownloaded
                                ? "Downloaded"
                                : isOffloaded
                                  ? "Offloaded"
                                  : "Pending"}
                            </Badge>
                          </div>
                        </label>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            {/* Live Progress Queue */}
            {activeProgressEvents.length > 0 && (
              <div className="space-y-3 border-t border-border pt-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Transfer Queue
                  </span>
                  {hasActiveDownload && (
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      onClick={() => void handleCancelSync()}
                    >
                      <X className="h-3.5 w-3.5" />
                      <span>Cancel Sync</span>
                    </Button>
                  )}
                </div>

                {spoilerShield ? (
                  (() => {
                    const totalBytes = activeProgressEvents.reduce(
                      (sum, ev) => sum + Math.max(0, ev.totalBytes),
                      0,
                    );
                    const bytesDownloaded = activeProgressEvents.reduce(
                      (sum, ev) => sum + Math.max(0, ev.bytesDownloaded),
                      0,
                    );
                    const speedBps = activeProgressEvents
                      .filter((ev) => ev.status === "downloading")
                      .reduce((sum, ev) => sum + Math.max(0, ev.speedBps), 0);
                    const batchStatus: SyncProgressEvent["status"] =
                      activeProgressEvents.some((ev) => ev.status === "downloading")
                        ? "downloading"
                        : activeProgressEvents.some((ev) => ev.status === "verifying")
                          ? "verifying"
                          : activeProgressEvents.some((ev) => ev.status === "failed")
                            ? "failed"
                            : activeProgressEvents.some((ev) => ev.status === "cancelled")
                              ? "cancelled"
                              : "completed";
                    const pct =
                      totalBytes > 0
                        ? Math.min(100, Math.round((bytesDownloaded / totalBytes) * 100))
                        : batchStatus === "completed"
                          ? 100
                          : 0;
                    return (
                      <div className="space-y-2 border border-border bg-background p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-heading font-bold uppercase tracking-wider text-foreground">
                            Batch Transfer
                          </span>
                          <div className="flex items-center gap-3 tabular-nums text-muted-foreground">
                            <span>
                              {formatBytes(bytesDownloaded)} / {formatBytes(totalBytes)}
                            </span>
                            {batchStatus === "downloading" && (
                              <span>{formatSpeed(speedBps)}</span>
                            )}
                            <span className="font-mono text-foreground">{pct}%</span>
                            <Badge
                              variant={
                                batchStatus === "failed"
                                  ? "destructive"
                                  : batchStatus === "completed" ||
                                      batchStatus === "downloading" ||
                                      batchStatus === "verifying"
                                    ? "default"
                                    : "muted"
                              }
                            >
                              {statusLabel(batchStatus)}
                            </Badge>
                          </div>
                        </div>

                        <div className="h-1.5 w-full bg-border">
                          <div
                            className={cn(
                              "h-full transition-all",
                              batchStatus === "failed"
                                ? "bg-destructive"
                                : "bg-primary",
                            )}
                            style={{ width: `${pct}%` }}
                          />
                        </div>

                        {batchStatus === "failed" && (
                          <p className="text-xs text-destructive">
                            Transfer failed. Turn Spoiler Shield OFF to inspect details.
                          </p>
                        )}
                      </div>
                    );
                  })()
                ) : (
                  <div className="space-y-2.5">
                    {activeProgressEvents.map((ev) => {
                      const pct =
                        ev.totalBytes > 0
                          ? Math.min(
                              100,
                              Math.round((ev.bytesDownloaded / ev.totalBytes) * 100),
                            )
                          : ev.status === "completed"
                            ? 100
                            : 0;
                      return (
                        <div
                          key={ev.mapId}
                          className="space-y-2 border border-border bg-background p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="font-mono tabular-nums text-foreground">
                              {ev.mapId}
                            </span>
                            <div className="flex items-center gap-3 tabular-nums text-muted-foreground">
                              <span>
                                {formatBytes(ev.bytesDownloaded)} / {formatBytes(ev.totalBytes)}
                              </span>
                              {ev.status === "downloading" && (
                                <span>{formatSpeed(ev.speedBps)}</span>
                              )}
                              <Badge
                                variant={
                                  ev.status === "failed"
                                    ? "destructive"
                                    : ev.status === "completed" ||
                                        ev.status === "downloading" ||
                                        ev.status === "verifying"
                                      ? "default"
                                      : "muted"
                                }
                              >
                                {statusLabel(ev.status)}
                              </Badge>
                            </div>
                          </div>

                          <div className="h-1.5 w-full bg-border">
                            <div
                              className={cn(
                                "h-full transition-all",
                                ev.status === "failed"
                                  ? "bg-destructive"
                                  : "bg-primary",
                              )}
                              style={{ width: `${pct}%` }}
                            />
                          </div>

                          {ev.error && (
                            <p className="text-xs text-destructive">{ev.error}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </section>

      {/* Section 3: Local Storage & Offload */}
      <section aria-label="Local storage">
        <Card>
          <CardHeader className="border-b border-border pb-4">
            <div className="flex items-center gap-2 text-primary">
              <HardDrive className="h-4 w-4" />
              <span className="font-heading text-xs font-bold uppercase tracking-wider">
                Device Storage
              </span>
            </div>
            <CardTitle className="text-xl">Local Storage &amp; Offload</CardTitle>
            <CardDescription>
              Offloading removes the local MP4 file while keeping the catalog
              entry intact. Offloaded items stay skipped during Sync All New
              until you re-download them.
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-5 pt-5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="border border-border bg-background p-4">
                <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Video Storage
                </span>
                <p className="mt-1 font-heading text-2xl font-bold tabular-nums text-foreground">
                  {formatBytes(storage.totalVideoBytes)}
                </p>
                {!spoilerShield && (
                  <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                    {storage.videoIds.length} stored
                  </p>
                )}
              </div>

              <div className="border border-border bg-background p-4">
                <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Thumbnail Storage
                </span>
                <p className="mt-1 font-heading text-2xl font-bold tabular-nums text-foreground">
                  {formatBytes(storage.totalThumbnailBytes)}
                </p>
                {!spoilerShield && (
                  <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                    {storage.thumbnailIds.length} cached
                  </p>
                )}
              </div>
            </div>

            {spoilerShield ? (
              <div className="space-y-2">
                {(snapshot?.series ?? []).map((series) => {
                  const seriesMaps = readyMaps.filter(
                    (m) => m.series_id === series.id,
                  );
                  const hasDownloaded = seriesMaps.some((m) =>
                    downloadedSet.has(m.id),
                  );
                  const hasOffloaded = seriesMaps.some((m) =>
                    offloadedSet.has(m.id),
                  );
                  return (
                    <div
                      key={series.id}
                      className="flex flex-wrap items-center justify-between gap-3 border border-border bg-background px-4 py-3"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-heading text-sm font-bold uppercase tracking-wider text-foreground">
                          {series.title}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {series.tournament}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {hasOffloaded && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={
                              !pairing ||
                              busyAction === `redownload-series-${series.id}`
                            }
                            onClick={() => void handleRedownloadSeries(series.id)}
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>Re-download</span>
                          </Button>
                        )}
                        {hasDownloaded && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={
                              busyAction === `offload-series-${series.id}`
                            }
                            onClick={() => void handleOffloadSeries(series.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>Offload</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-2">
                {readyMaps.map((m) => {
                  const isDownloaded = downloadedSet.has(m.id);
                  const isOffloaded = offloadedSet.has(m.id);
                  const sizeBytes = getMapSizeBytes(m, quality);
                  return (
                    <div
                      key={m.id}
                      className="flex flex-wrap items-center justify-between gap-3 border border-border bg-background px-4 py-3"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-heading text-sm font-bold uppercase tracking-wider text-foreground">
                          {m.map_name}
                        </p>
                        <p className="font-mono text-xs tabular-nums text-muted-foreground">
                          {m.id}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {sizeBytes !== null && (
                          <span className="text-xs tabular-nums text-muted-foreground">
                            {formatBytes(sizeBytes)}
                          </span>
                        )}
                        <Badge variant={isDownloaded ? "default" : "outline"}>
                          {isDownloaded
                            ? "Downloaded"
                            : isOffloaded
                              ? "Offloaded"
                              : "Pending"}
                        </Badge>
                        {isDownloaded ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busyAction === `offload-${m.id}`}
                            onClick={() => void handleOffloadMap(m.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>Offload</span>
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={
                              !pairing || busyAction === `redownload-${m.id}`
                            }
                            onClick={() => void handleRedownloadMap(m.id)}
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>Re-download</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </section>

      {/* Section 4: Wi-Fi App Update (APK) */}
      <section aria-label="App update">
        <Card>
          <CardHeader className="border-b border-border pb-4">
            <div className="flex items-center gap-2 text-primary">
              <Download className="h-4 w-4" />
              <span className="font-heading text-xs font-bold uppercase tracking-wider">
                Companion App
              </span>
            </div>
            <CardTitle className="text-xl">Wi-Fi App Update</CardTitle>
            <CardDescription>
              Check the paired PC Hub for a newer signed APK and launch the
              Android installer over Wi-Fi.
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-4 pt-5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="border border-border bg-background p-4">
                <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Installed Version
                </span>
                <p className="mt-1 font-mono text-lg font-bold tabular-nums text-foreground">
                  {apkInfo
                    ? `v${apkInfo.installedVersionName} (${apkInfo.installedVersionCode})`
                    : "Unknown"}
                </p>
              </div>
              <div className="border border-border bg-background p-4">
                <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Hub Latest APK
                </span>
                <p className="mt-1 font-mono text-lg font-bold tabular-nums text-foreground">
                  {apkInfo?.latestApk
                    ? `v${apkInfo.latestApk.version_name} (${apkInfo.latestApk.version_code})`
                    : "None available"}
                </p>
                {apkInfo?.latestApk?.file_size && (
                  <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                    {formatBytes(apkInfo.latestApk.file_size)}
                  </p>
                )}
              </div>
            </div>

            {apkInfo?.latestApk?.release_notes && (
              <div className="border border-border bg-background p-3 text-xs text-muted-foreground">
                {apkInfo.latestApk.release_notes}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="outline"
                disabled={busyAction === "check-apk"}
                onClick={() => void handleCheckApk()}
              >
                <RefreshCw className="h-4 w-4" />
                <span>Check for Update</span>
              </Button>
              <Button
                type="button"
                disabled={
                  !pairing ||
                  !apkInfo?.updateAvailable ||
                  busyAction === "install-apk"
                }
                onClick={() => void handleInstallApk()}
              >
                <Download className="h-4 w-4" />
                <span>Update App</span>
              </Button>
              {apkInfo && (
                <Badge variant={apkInfo.updateAvailable ? "default" : "muted"}>
                  {apkInfo.updateAvailable ? "Update Available" : "Up to Date"}
                </Badge>
              )}
            </div>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
