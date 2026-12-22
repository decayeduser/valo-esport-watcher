import { AlertTriangle, RefreshCw, Settings, Wifi } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { isNetworkFetchError } from "@/lib/catalog";
import { useAppStore } from "@/store/useAppStore";
import type { AppRuntime } from "@/types/models";

export interface ConnectionErrorPromptProps {
  error: string | null;
  runtime?: AppRuntime;
  onRetry?: () => void;
  onOpenConnectionSettings?: () => void;
  onOpenWifiSettings?: () => void;
  settingsHref?: string;
}

export function ConnectionErrorPrompt({
  error,
  runtime,
  onRetry,
  onOpenConnectionSettings,
  onOpenWifiSettings,
  settingsHref,
}: ConnectionErrorPromptProps) {
  const storeRuntime = useAppStore((s) => s.runtime);
  const activeRuntime = runtime ?? storeRuntime;

  if (!error) {
    return null;
  }

  const isConnectionFailure = isNetworkFetchError(error);

  if (!isConnectionFailure) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-none border border-destructive bg-card p-4 text-sm text-foreground"
      >
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <span>{error}</span>
        </div>
        {onRetry && (
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Retry</span>
          </Button>
        )}
      </div>
    );
  }

  const targetHref =
    settingsHref ??
    (activeRuntime === "android" ? "/sync" : "/settings?focus=hub-connection");
  const isRemoteTailscaleError = /tailscale|\.ts\.net|https:\/\//i.test(error);

  return (
    <div
      role="alert"
      className="space-y-4 rounded-none border border-destructive bg-card p-4 text-sm text-foreground"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
        <div className="min-w-0 space-y-1.5">
          <p className="font-heading text-base font-bold uppercase tracking-wider text-foreground">
            {isRemoteTailscaleError
              ? "Cannot reach Valo Univr Server"
              : "Cannot reach PC Hub"}
          </p>
          {activeRuntime === "android" ? (
            isRemoteTailscaleError ? (
              <p className="text-sm text-muted-foreground">
                Verify Tailscale is connected on your phone and Raspberry Pi 5,
                the Valo Univr server is running, and the Server URL in Pairing
                Settings matches your Tailscale HTTPS address.
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                Verify your phone and PC are on the same Wi-Fi network (or
                connect via Tailscale), the Hub is running, your firewall allows
                TCP port{" "}
                <span className="font-mono tabular-nums text-foreground">
                  8742
                </span>
                , and the Server URL in Pairing Settings is correct.
              </p>
            )
          ) : (
            <p className="text-sm text-muted-foreground">
              Start the local Hub server (
              <span className="font-mono text-foreground">valo-hub</span>) or
              update the Hub URL and port in Settings to match your running
              local or Raspberry Pi 5 server.
            </p>
          )}
          <p className="font-mono text-xs text-muted-foreground">
            Details: {error}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        {onOpenConnectionSettings ? (
          <Button
            type="button"
            size="sm"
            onClick={onOpenConnectionSettings}
            className="rounded-none"
          >
            <Settings className="h-3.5 w-3.5" />
            <span>
              {activeRuntime === "android"
                ? "Change Pairing Settings"
                : "Change Hub Settings"}
            </span>
          </Button>
        ) : (
          <Button asChild size="sm" className="rounded-none">
            <Link to={targetHref}>
              <Settings className="h-3.5 w-3.5" />
              <span>
                {activeRuntime === "android"
                  ? "Open Sync Settings"
                  : "Change Hub Settings"}
              </span>
            </Link>
          </Button>
        )}

        {activeRuntime === "android" &&
          onOpenWifiSettings &&
          !isRemoteTailscaleError && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenWifiSettings}
              className="rounded-none"
            >
              <Wifi className="h-3.5 w-3.5" />
              <span>Open Wi-Fi Settings</span>
            </Button>
          )}

        {onRetry && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRetry}
            className="rounded-none"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Retry</span>
          </Button>
        )}
      </div>
    </div>
  );
}
