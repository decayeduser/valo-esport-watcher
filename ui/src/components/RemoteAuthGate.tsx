import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { KeyRound, Link2, Server } from "lucide-react";
import { useAdapter } from "@/api/AdapterContext";
import { DEFAULT_HUB_BASE_URL, PcHttpAdapter } from "@/api/pcAdapter";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { extractErrorMessage } from "@/lib/catalog";

export const AUTH_STATE_CHANGED_EVENT = "valo-univr-auth-changed";

export interface RemoteAuthGateProps {
  children: ReactNode;
}

export function RemoteAuthGate({ children }: RemoteAuthGateProps) {
  const adapter = useAdapter();
  const pcAdapter = adapter instanceof PcHttpAdapter ? adapter : null;

  const [gateState, setGateState] = useState<"checking" | "locked" | "unlocked">(
    () => (pcAdapter ? "checking" : "unlocked"),
  );
  const [hubName, setHubName] = useState<string | null>(null);
  const [serverUrl, setServerUrl] = useState<string>("");
  const [pin, setPin] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showUrlForm, setShowUrlForm] = useState(false);
  const [urlInput, setUrlInput] = useState<string>(DEFAULT_HUB_BASE_URL);
  const [urlError, setUrlError] = useState<string | null>(null);

  const checkStatus = useCallback(async () => {
    if (!pcAdapter) {
      setGateState("unlocked");
      return;
    }
    try {
      const currentUrl = await pcAdapter.getCurrentBaseUrl();
      const displayUrl =
        currentUrl ||
        (typeof window !== "undefined" && window.location?.origin
          ? window.location.origin
          : DEFAULT_HUB_BASE_URL);
      setServerUrl(displayUrl);
      setUrlInput(currentUrl || displayUrl);

      const status = await pcAdapter.getAuthStatus();
      setHubName(status.hub_name || null);
      if (status.auth_required && !status.authenticated) {
        setGateState("locked");
      } else {
        setGateState("unlocked");
      }
    } catch {
      // Passive when Hub is offline or unreachable so standard error prompts handle it.
      setGateState("unlocked");
    }
  }, [pcAdapter]);

  useEffect(() => {
    if (!pcAdapter) {
      setGateState("unlocked");
      return;
    }
    void checkStatus();
  }, [pcAdapter, checkStatus]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onAuthChanged = () => {
      void checkStatus();
    };
    window.addEventListener(AUTH_STATE_CHANGED_EVENT, onAuthChanged);
    return () => {
      window.removeEventListener(AUTH_STATE_CHANGED_EVENT, onAuthChanged);
    };
  }, [checkStatus]);

  const handlePinSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!pcAdapter) return;
    const trimmed = pin.trim();
    if (!trimmed) {
      setError("Enter the 6-digit pairing PIN from your server.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await pcAdapter.pairWithPin(trimmed);
      setPin("");
      setGateState("unlocked");
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(AUTH_STATE_CHANGED_EVENT));
      }
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleUrlSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!pcAdapter) return;
    setUrlError(null);
    try {
      const trimmed = urlInput.trim();
      const targetUrl = window.valoDesktop?.setRemoteServerUrl
        ? (await window.valoDesktop.setRemoteServerUrl(trimmed)) ?? trimmed
        : trimmed;
      const normalized = pcAdapter.setCustomBaseUrl(targetUrl);
      setServerUrl(normalized);
      setUrlInput(normalized);
      setShowUrlForm(false);
      await checkStatus();
    } catch (err) {
      setUrlError(extractErrorMessage(err));
    }
  };

  if (gateState === "unlocked") {
    return <>{children}</>;
  }

  if (gateState === "checking") {
    return <div className="min-h-screen bg-background" />;
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-10 text-foreground">
      <Card className="w-full max-w-md rounded-none border border-border bg-card">
        <CardHeader className="border-b border-border pb-4">
          <div className="flex items-center gap-2 text-primary">
            <Server className="h-4 w-4" />
            <span className="font-heading text-xs font-bold uppercase tracking-wider">
              Remote Server Access
            </span>
          </div>
          <CardTitle className="font-heading text-2xl font-bold uppercase tracking-wider">
            Connect to Valo Univr Server
          </CardTitle>
          <CardDescription>
            Enter the 6-digit pairing PIN from your Raspberry Pi 5 server to
            unlock the library and download controls.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-5 pt-5">
          <div className="border border-border bg-background px-3 py-2">
            <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {hubName ? `Server (${hubName})` : "Server Address"}
            </span>
            <span className="mt-0.5 block truncate font-mono text-xs tabular-nums text-foreground">
              {serverUrl}
            </span>
          </div>

          <form
            onSubmit={(e) => void handlePinSubmit(e)}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <label
                htmlFor="remote-auth-pin"
                className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                6-Digit Pairing PIN
              </label>
              <Input
                id="remote-auth-pin"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="482910"
                className="rounded-none font-mono text-lg tracking-[0.25em] tabular-nums"
                value={pin}
                onChange={(e) => {
                  setError(null);
                  setPin(e.target.value);
                }}
              />
            </div>

            {error && (
              <div
                role="alert"
                className="border border-destructive bg-background p-3 text-sm text-foreground"
              >
                {error}
              </div>
            )}

            <Button
              type="submit"
              disabled={submitting}
              className="w-full rounded-none"
            >
              <KeyRound className="h-4 w-4" />
              <span>{submitting ? "Signing In..." : "Sign In"}</span>
            </Button>
          </form>

          <p className="border-t border-border pt-4 text-xs leading-relaxed text-muted-foreground">
            Run <code className="font-mono text-foreground">valo-hub pair-info</code>{" "}
            on your Pi 5 over SSH to print the active 6-digit pairing PIN.
          </p>

          <div className="space-y-3 border-t border-border pt-4">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowUrlForm((prev) => !prev)}
              className="w-full rounded-none"
            >
              <Link2 className="h-3.5 w-3.5" />
              <span>
                {showUrlForm ? "Hide Server URL" : "Change Server URL"}
              </span>
            </Button>

            {showUrlForm && (
              <form
                onSubmit={(e) => void handleUrlSave(e)}
                className="space-y-3 border border-border bg-background p-3"
              >
                <div className="space-y-1.5">
                  <label
                    htmlFor="remote-auth-url"
                    className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                  >
                    Server URL
                  </label>
                  <Input
                    id="remote-auth-url"
                    type="text"
                    placeholder="https://valo-pi.tail.ts.net"
                    className="rounded-none font-mono text-xs tabular-nums"
                    value={urlInput}
                    onChange={(e) => {
                      setUrlError(null);
                      setUrlInput(e.target.value);
                    }}
                  />
                </div>
                {urlError && (
                  <div
                    role="alert"
                    className="border border-destructive bg-card p-2 text-xs text-foreground"
                  >
                    {urlError}
                  </div>
                )}
                <Button type="submit" size="sm" className="rounded-none">
                  Save Server URL
                </Button>
              </form>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
