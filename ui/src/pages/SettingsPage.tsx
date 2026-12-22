import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { FolderOpen, Link2, LogOut, RefreshCw, Server } from "lucide-react";
import { useLocation } from "react-router-dom";
import { useAdapter } from "@/api/AdapterContext";
import { DEFAULT_HUB_BASE_URL, PcHttpAdapter } from "@/api/pcAdapter";
import { ConnectionErrorPrompt } from "@/components/ConnectionErrorPrompt";
import { QrPairingCard } from "@/components/QrPairingCard";
import { AUTH_STATE_CHANGED_EVENT } from "@/components/RemoteAuthGate";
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
import { extractErrorMessage, isNetworkFetchError } from "@/lib/catalog";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/useAppStore";
import type {
  HealthResponse,
  MobileQuality,
  PairInfoResponse,
  PublicSettings,
} from "@/types/models";

interface SettingsFormState {
  spoiler_shield_default: boolean;
  hide_duration_in_spoiler: boolean;
  mobile_quality: MobileQuality;
  pc_max_height: string;
}

const SELECT_CLASS_NAME =
  "flex h-10 w-full rounded-none border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

const HEIGHT_OPTIONS = ["720", "1080", "1440", "2160"] as const;

function readDataDir(health: HealthResponse | null): string {
  if (health && "data_dir" in health) {
    const candidate = (health as { data_dir?: unknown }).data_dir;
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate;
    }
  }
  return "Default Hub data directory (VALO_UNIVR_DATA_DIR)";
}

export function SettingsPage() {
  const adapter = useAdapter();
  const runtime = useAppStore((s) => s.runtime);
  const location = useLocation();
  const pcAdapter = adapter instanceof PcHttpAdapter ? adapter : null;
  const hubUrlInputRef = useRef<HTMLInputElement | null>(null);

  const [form, setForm] = useState<SettingsFormState | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">(
    "idle",
  );
  const [saveError, setSaveError] = useState<string | null>(null);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [pairInfo, setPairInfo] = useState<PairInfoResponse | null>(null);
  const [pairError, setPairError] = useState<string | null>(null);

  const [hubUrlInput, setHubUrlInput] = useState<string>(DEFAULT_HUB_BASE_URL);
  const [hubUrlError, setHubUrlError] = useState<string | null>(null);
  const [hubUrlNotice, setHubUrlNotice] = useState<string | null>(null);
  const [hasAuthToken, setHasAuthToken] = useState<boolean>(() =>
    Boolean(pcAdapter?.getAuthToken()),
  );

  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!pcAdapter) return;
    setHasAuthToken(Boolean(pcAdapter.getAuthToken()));
    let cancelled = false;
    void pcAdapter
      .getCurrentBaseUrl()
      .then((current) => {
        if (!cancelled) {
          const displayUrl =
            current ||
            (typeof window !== "undefined" && window.location?.origin
              ? window.location.origin
              : DEFAULT_HUB_BASE_URL);
          setHubUrlInput(displayUrl);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHubUrlInput(DEFAULT_HUB_BASE_URL);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [pcAdapter]);

  useEffect(() => {
    const focusParam = new URLSearchParams(location.search).get("focus");
    if (
      (focusParam === "hub-connection" || location.hash === "#hub-connection") &&
      hubUrlInputRef.current
    ) {
      hubUrlInputRef.current.focus();
    }
  }, [location.hash, location.search]);

  const applySettings = (settings: PublicSettings) => {
    setForm({
      spoiler_shield_default: settings.spoiler_shield_default,
      hide_duration_in_spoiler: settings.hide_duration_in_spoiler,
      mobile_quality: settings.mobile_quality,
      pc_max_height: String(settings.pc_max_height),
    });
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    setSettingsError(null);
    setHealthError(null);
    setPairError(null);

    const [settingsRes, healthRes, pairRes] = await Promise.allSettled([
      adapter.getSettings(),
      adapter.getHealth(),
      runtime === "pc" ? adapter.getPairInfo() : Promise.resolve(null),
    ]);

    if (settingsRes.status === "fulfilled") {
      applySettings(settingsRes.value);
    } else {
      setSettingsError(extractErrorMessage(settingsRes.reason));
    }

    if (healthRes.status === "fulfilled") {
      setHealth(healthRes.value);
    } else {
      setHealth(null);
      setHealthError(extractErrorMessage(healthRes.reason));
    }

    if (runtime === "pc") {
      if (pairRes.status === "fulfilled") {
        setPairInfo(pairRes.value);
      } else {
        setPairInfo(null);
        setPairError(extractErrorMessage(pairRes.reason));
      }
    } else {
      setPairInfo(null);
    }

    setLoading(false);
  }, [adapter, runtime]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!form) return;

    setSaveState("saving");
    setSaveError(null);
    try {
      const updated = await adapter.updateSettings({
        mobile_quality: form.mobile_quality,
        pc_max_height: form.pc_max_height,
        spoiler_shield_default: form.spoiler_shield_default,
        hide_duration_in_spoiler: form.hide_duration_in_spoiler,
      });
      applySettings(updated);
      setSaveState("saved");
    } catch (err) {
      setSaveState("idle");
      setSaveError(extractErrorMessage(err));
    }
  };

  const handleOpenDataFolder = async () => {
    if (window.valoDesktop?.openDataFolder) {
      await window.valoDesktop.openDataFolder();
    }
  };

  const focusHubUrlInput = () => {
    const input = hubUrlInputRef.current;
    if (!input) return;
    if (typeof input.scrollIntoView === "function") {
      input.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    input.focus();
  };

  const handleSaveHubUrl = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!pcAdapter) return;
    setHubUrlError(null);
    setHubUrlNotice(null);
    try {
      const trimmed = hubUrlInput.trim();
      const desktopTarget = window.valoDesktop?.setRemoteServerUrl
        ? await window.valoDesktop.setRemoteServerUrl(trimmed)
        : trimmed;
      const normalized = pcAdapter.setCustomBaseUrl(desktopTarget ?? trimmed);
      setHasAuthToken(Boolean(pcAdapter.getAuthToken()));
      setHubUrlInput(normalized);
      setHubUrlNotice(`Connected target updated to ${normalized}.`);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(AUTH_STATE_CHANGED_EVENT));
      }
      await loadAll();
    } catch (err) {
      setHubUrlError(extractErrorMessage(err));
    }
  };

  const handleResetHubUrl = async () => {
    if (!pcAdapter) return;
    setHubUrlError(null);
    setHubUrlNotice(null);
    try {
      if (window.valoDesktop?.setRemoteServerUrl) {
        await window.valoDesktop.setRemoteServerUrl(null);
      }
      pcAdapter.setCustomBaseUrl(null);
      setHasAuthToken(Boolean(pcAdapter.getAuthToken()));
      const current = await pcAdapter.getCurrentBaseUrl();
      const displayFallback =
        current ||
        (typeof window !== "undefined" && window.location?.origin
          ? window.location.origin
          : DEFAULT_HUB_BASE_URL);
      setHubUrlInput(displayFallback);
      setHubUrlNotice(`Reset Hub URL to ${displayFallback}.`);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(AUTH_STATE_CHANGED_EVENT));
      }
      await loadAll();
    } catch (err) {
      setHubUrlError(extractErrorMessage(err));
    }
  };

  const handleSignOut = async () => {
    if (!pcAdapter) return;
    setHubUrlError(null);
    setHubUrlNotice(null);
    try {
      await pcAdapter.logout();
    } catch {
      // Token is cleared locally even if the server cannot be reached.
    }
    setHasAuthToken(false);
    setHubUrlNotice("Signed out of this server session.");
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(AUTH_STATE_CHANGED_EVENT));
    }
    await loadAll();
  };

  const isHubOnline = Boolean(health && health.status === "ok" && !healthError);
  const canOpenDataFolder =
    typeof window !== "undefined" &&
    typeof window.valoDesktop?.openDataFolder === "function";
  const connectionFailure =
    [settingsError, healthError, pairError].find((err) =>
      isNetworkFetchError(err),
    ) ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-3xl font-bold uppercase tracking-wider text-foreground">
            Settings
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Spoiler Shield defaults, download quality, Hub diagnostics, and LAN
            pairing.
          </p>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void loadAll()}
          disabled={loading}
          className="rounded-none"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Refresh Status</span>
        </Button>
      </div>

      {connectionFailure && (
        <ConnectionErrorPrompt
          error={connectionFailure}
          runtime={runtime}
          onRetry={() => void loadAll()}
          onOpenConnectionSettings={
            runtime === "pc" && pcAdapter ? focusHubUrlInput : undefined
          }
        />
      )}

      <div
        className={cn(
          "grid grid-cols-1 gap-6",
          runtime === "pc" ? "lg:grid-cols-12" : "max-w-3xl",
        )}
      >
        <div
          className={cn(
            "space-y-6",
            runtime === "pc" ? "lg:col-span-7" : undefined,
          )}
        >
          {/* Hub Connection Card (PC) */}
          {runtime === "pc" && pcAdapter && (
            <Card id="hub-connection">
              <CardHeader className="border-b border-border pb-4">
                <div className="flex items-center gap-2 text-primary">
                  <Link2 className="h-4 w-4" />
                  <span className="font-heading text-xs font-bold uppercase tracking-wider">
                    Connection
                  </span>
                </div>
                <CardTitle className="text-xl">Hub Connection</CardTitle>
                <CardDescription>
                  Point the web UI to your local PC Hub or remote Raspberry Pi 5
                  server URL.
                </CardDescription>
              </CardHeader>
              <CardContent className="pt-5">
                <form
                  onSubmit={(e) => void handleSaveHubUrl(e)}
                  className="space-y-4"
                >
                  <div className="space-y-1.5">
                    <label
                      htmlFor="setting-hub-url"
                      className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      Hub URL
                    </label>
                    <Input
                      ref={hubUrlInputRef}
                      id="setting-hub-url"
                      type="text"
                      placeholder={DEFAULT_HUB_BASE_URL}
                      className="font-mono tabular-nums"
                      value={hubUrlInput}
                      onChange={(e) => {
                        setHubUrlError(null);
                        setHubUrlNotice(null);
                        setHubUrlInput(e.target.value);
                      }}
                    />
                  </div>

                  {hubUrlError && (
                    <div
                      role="alert"
                      className="border border-destructive bg-background p-3 text-sm text-foreground"
                    >
                      {hubUrlError}
                    </div>
                  )}

                  {hubUrlNotice && !hubUrlError && (
                    <div
                      role="status"
                      className="border border-primary bg-background p-3 text-xs text-foreground"
                    >
                      {hubUrlNotice}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3">
                    <Button type="submit" className="rounded-none">
                      Save &amp; Reconnect
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void handleResetHubUrl()}
                      className="rounded-none"
                    >
                      Reset Default
                    </Button>
                    {hasAuthToken && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => void handleSignOut()}
                        className="rounded-none border-destructive text-destructive hover:bg-destructive hover:text-destructive-foreground"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        <span>Sign Out</span>
                      </Button>
                    )}
                  </div>
                </form>
              </CardContent>
            </Card>
          )}

          {/* Preferences Card */}
          <Card>
            <CardHeader className="border-b border-border pb-4">
              <CardTitle className="text-xl">Preferences</CardTitle>
              <CardDescription>
                Default playback privacy and media transcoding limits applied by
                the Hub.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-5">
              {loading && !form ? (
                <p className="text-sm text-muted-foreground">
                  Loading settings...
                </p>
              ) : settingsError && !form ? (
                <div
                  role="alert"
                  className="border border-destructive bg-background p-4 text-sm text-foreground"
                >
                  {settingsError}
                </div>
              ) : form ? (
                <form onSubmit={(e) => void handleSave(e)} className="space-y-5">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="setting-spoiler-default"
                        className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                      >
                        Spoiler Shield Default
                      </label>
                      <button
                        id="setting-spoiler-default"
                        type="button"
                        aria-pressed={form.spoiler_shield_default}
                        onClick={() => {
                          setSaveState("idle");
                          setForm((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  spoiler_shield_default:
                                    !prev.spoiler_shield_default,
                                }
                              : prev,
                          );
                        }}
                        className={cn(
                          "flex h-10 w-full items-center justify-between border px-3 text-xs font-semibold uppercase tracking-wider transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          form.spoiler_shield_default
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-surface text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                        )}
                      >
                        <span>
                          {form.spoiler_shield_default ? "Enabled" : "Disabled"}
                        </span>
                        <span className="font-mono">
                          {form.spoiler_shield_default ? "ON" : "OFF"}
                        </span>
                      </button>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="setting-hide-duration"
                        className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                      >
                        Hide Duration Under Spoiler Shield
                      </label>
                      <button
                        id="setting-hide-duration"
                        type="button"
                        aria-pressed={form.hide_duration_in_spoiler}
                        onClick={() => {
                          setSaveState("idle");
                          setForm((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  hide_duration_in_spoiler:
                                    !prev.hide_duration_in_spoiler,
                                }
                              : prev,
                          );
                        }}
                        className={cn(
                          "flex h-10 w-full items-center justify-between border px-3 text-xs font-semibold uppercase tracking-wider transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          form.hide_duration_in_spoiler
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-surface text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                        )}
                      >
                        <span>
                          {form.hide_duration_in_spoiler
                            ? "Hidden"
                            : "Visible"}
                        </span>
                        <span className="font-mono">
                          {form.hide_duration_in_spoiler ? "ON" : "OFF"}
                        </span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="setting-mobile-quality"
                        className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                      >
                        Mobile Sync Quality
                      </label>
                      <select
                        id="setting-mobile-quality"
                        value={form.mobile_quality}
                        onChange={(e) => {
                          setSaveState("idle");
                          setForm((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  mobile_quality: e.target
                                    .value as MobileQuality,
                                }
                              : prev,
                          );
                        }}
                        className={SELECT_CLASS_NAME}
                      >
                        <option value="720p_mobile">720p Mobile</option>
                        <option value="original">Original</option>
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="setting-pc-max-height"
                        className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                      >
                        PC Max Download Height
                      </label>
                      <select
                        id="setting-pc-max-height"
                        value={form.pc_max_height}
                        onChange={(e) => {
                          setSaveState("idle");
                          setForm((prev) =>
                            prev
                              ? { ...prev, pc_max_height: e.target.value }
                              : prev,
                          );
                        }}
                        className={SELECT_CLASS_NAME}
                      >
                        {HEIGHT_OPTIONS.map((height) => (
                          <option key={height} value={height}>
                            {`${height}p`}
                          </option>
                        ))}
                        {!HEIGHT_OPTIONS.includes(
                          form.pc_max_height as (typeof HEIGHT_OPTIONS)[number],
                        ) && (
                          <option value={form.pc_max_height}>
                            {`${form.pc_max_height}p`}
                          </option>
                        )}
                      </select>
                    </div>
                  </div>

                  {saveError && (
                    <div
                      role="alert"
                      className="border border-destructive bg-background p-3 text-sm text-foreground"
                    >
                      {saveError}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <Button
                      type="submit"
                      disabled={saveState === "saving"}
                      className="rounded-none"
                    >
                      {saveState === "saving" ? "Saving..." : "Save Settings"}
                    </Button>

                    {saveState === "saved" && (
                      <span
                        role="status"
                        className="border border-primary bg-background px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-primary"
                      >
                        Saved
                      </span>
                    )}
                  </div>
                </form>
              ) : null}
            </CardContent>
          </Card>

          {/* System Health Card */}
          <Card>
            <CardHeader className="border-b border-border pb-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Server className="h-4 w-4 text-primary" />
                  <CardTitle className="text-xl">System Health</CardTitle>
                </div>
                <Badge
                  variant={isHubOnline ? "default" : "destructive"}
                  className={cn(
                    "text-[10px]",
                    isHubOnline
                      ? "bg-primary text-primary-foreground"
                      : "bg-destructive text-destructive-foreground",
                  )}
                >
                  {isHubOnline ? "Online" : "Offline"}
                </Badge>
              </div>
              <CardDescription>
                Connected Hub version, media download binaries, and storage
                location.
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-4 pt-5">
              {healthError && (
                <div
                  role="alert"
                  className="border border-destructive bg-background p-3 text-sm text-foreground"
                >
                  {healthError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="border border-border bg-background p-3">
                  <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Hub Status
                  </span>
                  <span
                    className={cn(
                      "mt-1 block font-heading text-lg font-bold uppercase tracking-wider",
                      isHubOnline ? "text-primary" : "text-destructive",
                    )}
                  >
                    {isHubOnline ? "Online" : "Offline"}
                  </span>
                </div>

                <div className="border border-border bg-background p-3">
                  <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Hub Version
                  </span>
                  <span className="mt-1 block font-mono text-sm tabular-nums text-foreground">
                    {health?.version ?? "—"}
                  </span>
                </div>

                <div className="border border-border bg-background p-3">
                  <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    yt-dlp Version
                  </span>
                  <span
                    className={cn(
                      "mt-1 block font-mono text-sm tabular-nums",
                      health?.yt_dlp_version
                        ? "text-foreground"
                        : "font-semibold uppercase text-destructive",
                    )}
                  >
                    {health ? (health.yt_dlp_version ?? "Missing") : "—"}
                  </span>
                </div>

                <div className="border border-border bg-background p-3">
                  <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    ffmpeg Version
                  </span>
                  <span
                    className={cn(
                      "mt-1 block font-mono text-sm tabular-nums",
                      health?.ffmpeg_version
                        ? "text-foreground"
                        : "font-semibold uppercase text-destructive",
                    )}
                  >
                    {health ? (health.ffmpeg_version ?? "Missing") : "—"}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border border-border bg-background p-3">
                <div className="min-w-0">
                  <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Data Directory
                  </span>
                  <span className="mt-1 block break-all font-mono text-xs text-foreground">
                    {readDataDir(health)}
                  </span>
                </div>

                {canOpenDataFolder && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleOpenDataFolder()}
                    className="shrink-0 rounded-none"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    <span>Open Folder</span>
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* PC Wi-Fi Sync Server & QR Pairing */}
        {runtime === "pc" && (
          <div className="lg:col-span-5">
            {loading && !pairInfo && !pairError ? (
              <Card>
                <CardContent className="p-6 text-sm text-muted-foreground">
                  Loading pairing details...
                </CardContent>
              </Card>
            ) : pairInfo ? (
              <QrPairingCard pairInfo={pairInfo} />
            ) : (
              <Card className="border-destructive">
                <CardHeader>
                  <CardTitle className="text-xl">
                    Wi-Fi Sync &amp; Pairing
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-sm text-foreground">
                    {pairError ?? "Unable to load Hub pairing info."}
                  </p>
                </CardContent>
              </Card>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
