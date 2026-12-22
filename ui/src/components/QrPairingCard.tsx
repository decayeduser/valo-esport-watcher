import { useEffect, useRef, useState } from "react";
import { Check, Copy, Wifi } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { PairInfoResponse } from "@/types/models";

export interface QrPairingCardProps {
  pairInfo: PairInfoResponse;
  className?: string;
}

export function QrPairingCard({ pairInfo, className }: QrPairingCardProps) {
  const [copiedField, setCopiedField] = useState<
    "url" | "pin" | "qr" | "firewall" | null
  >(null);
  const timerRef = useRef<number | null>(null);

  const serverUrl =
    pairInfo.base_url?.trim() || `http://${pairInfo.host}:${pairInfo.port}`;
  const isHttpsRemote = serverUrl.toLowerCase().startsWith("https://");
  const firewallCommand =
    pairInfo.firewall_command ??
    `sudo ufw allow ${pairInfo.port}/tcp && sudo ufw allow 8743/udp`;

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async (
    field: "url" | "pin" | "qr" | "firewall",
    value: string,
  ) => {
    if (!navigator.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setCopiedField(null);
        timerRef.current = null;
      }, 2000);
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
  };

  return (
    <Card className={cn("rounded-none border border-border bg-card", className)}>
      <CardHeader className="border-b border-border pb-4">
        <div className="flex items-center gap-2 text-primary">
          <Wifi className="h-4 w-4" />
          <span className="font-heading text-xs font-bold uppercase tracking-wider">
            {isHttpsRemote ? "Remote Server Sync" : "Local Network Sync"}
          </span>
        </div>
        <CardTitle className="text-xl">
          {isHttpsRemote ? "Server Sync & Pairing" : "Wi-Fi Sync & Pairing"}
        </CardTitle>
        <CardDescription>
          {isHttpsRemote
            ? "Copy the QR payload or enter this Tailscale HTTPS URL and 6-digit PIN in the Android app to sync offline matches from anywhere."
            : "Copy the QR payload and paste it in the Android companion app on the same Wi-Fi network, or use mDNS discovery and the 6-digit PIN."}
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-5 pt-5">
        <div className="flex flex-col items-center justify-center border border-border bg-background p-5">
          <div
            data-qr-code
            className="inline-flex border border-border bg-background p-3"
          >
            <QRCodeSVG
              value={pairInfo.qr_payload}
              size={192}
              marginSize={4}
              bgColor="#000000"
              fgColor="#FFFFFF"
              level="M"
            />
          </div>
          <p className="mt-3 font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
            {pairInfo.hub_name}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => handleCopy("qr", pairInfo.qr_payload)}
            className={cn(
              "mt-3 h-8 rounded-none border px-3 text-xs",
              copiedField === "qr"
                ? "border-primary bg-surface text-primary hover:bg-surface-hover"
                : "border-border bg-surface text-foreground hover:bg-surface-hover",
            )}
          >
            {copiedField === "qr" ? (
              <>
                <Check className="h-3.5 w-3.5" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>Copy QR Payload</span>
              </>
            )}
          </Button>
        </div>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Hub Name
            </span>
            <div className="border border-border bg-background px-3 py-2 font-mono text-sm text-foreground">
              {pairInfo.hub_name}
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {isHttpsRemote ? "Server URL" : "LAN URL"}
            </span>
            <div className="flex items-stretch gap-2">
              <div className="flex min-w-0 flex-1 items-center overflow-x-auto border border-border bg-background px-3 py-2 font-mono text-sm tabular-nums text-foreground">
                {serverUrl}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleCopy("url", serverUrl)}
                className={cn(
                  "h-auto shrink-0 rounded-none border px-3 text-xs",
                  copiedField === "url"
                    ? "border-primary bg-surface text-primary hover:bg-surface-hover"
                    : "border-border bg-surface text-foreground hover:bg-surface-hover",
                )}
              >
                {copiedField === "url" ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy URL</span>
                  </>
                )}
              </Button>
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              6-Digit Pairing PIN
            </span>
            <div className="flex items-stretch gap-2">
              <div className="flex flex-1 items-center border border-border bg-background px-3 py-2 font-mono text-2xl font-bold tracking-[0.25em] tabular-nums text-primary">
                {pairInfo.pin}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleCopy("pin", pairInfo.pin)}
                className={cn(
                  "h-auto shrink-0 rounded-none border px-3 text-xs",
                  copiedField === "pin"
                    ? "border-primary bg-surface text-primary hover:bg-surface-hover"
                    : "border-border bg-surface text-foreground hover:bg-surface-hover",
                )}
              >
                {copiedField === "pin" ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy PIN</span>
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>

        {!isHttpsRemote && (
          <div
            className={cn(
              "space-y-2.5 border bg-background p-3 text-xs leading-relaxed text-muted-foreground",
              pairInfo.firewall_active
                ? "border-primary"
                : "border-border",
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold uppercase tracking-wider text-foreground">
                {pairInfo.firewall_active
                  ? "Firewall Active"
                  : "Firewall Setup"}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleCopy("firewall", firewallCommand)}
                className={cn(
                  "h-7 rounded-none border px-2.5 text-[11px]",
                  copiedField === "firewall"
                    ? "border-primary bg-surface text-primary hover:bg-surface-hover"
                    : "border-border bg-surface text-foreground hover:bg-surface-hover",
                )}
              >
                {copiedField === "firewall" ? (
                  <>
                    <Check className="h-3 w-3" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    <span>Copy Command</span>
                  </>
                )}
              </Button>
            </div>
            <p className="tabular-nums">
              Allow inbound TCP port {pairInfo.port} and UDP discovery port 8743
              so your phone can discover and reach this PC Hub over Wi-Fi.
            </p>
            <pre className="overflow-x-auto border border-border bg-surface px-2.5 py-2 font-mono text-[11px] tabular-nums text-foreground">
              {firewallCommand}
            </pre>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
