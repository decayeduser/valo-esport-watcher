import type { ComponentType, ReactNode } from "react";
import {
  Download,
  Layers,
  LayoutGrid,
  RefreshCw,
  Settings,
  Shield,
  ShieldOff,
} from "lucide-react";
import { NavLink, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/useAppStore";

interface NavItem {
  to: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  end?: boolean;
}

function getPageLabel(pathname: string): string {
  if (pathname === "/") return "Feed";
  if (pathname.startsWith("/series/")) return "Series Detail";
  if (pathname.startsWith("/series")) return "Series";
  if (pathname.startsWith("/watch/")) return "Watch";
  if (pathname.startsWith("/ingest")) return "Ingest";
  if (pathname.startsWith("/sync")) return "Sync";
  if (pathname.startsWith("/settings")) return "Settings";
  return "Feed";
}

export interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const location = useLocation();
  const runtime = useAppStore((s) => s.runtime);
  const spoilerShield = useAppStore((s) => s.spoilerShield);
  const setSpoilerShield = useAppStore((s) => s.setSpoilerShield);

  const primaryNavItems: NavItem[] = [
    { to: "/", label: "Feed", icon: LayoutGrid, end: true },
    { to: "/series", label: "Series", icon: Layers },
    runtime === "android"
      ? { to: "/sync", label: "Sync", icon: RefreshCw }
      : { to: "/ingest", label: "Ingest", icon: Download },
  ];

  const settingsItem: NavItem = {
    to: "/settings",
    label: "Settings",
    icon: Settings,
  };

  const mobileNavItems = [...primaryNavItems, settingsItem];
  const currentPageLabel = getPageLabel(location.pathname);

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      {/* Desktop 56px left icon rail */}
      <aside
        aria-label="Primary navigation"
        className="hidden md:flex md:w-rail md:shrink-0 md:flex-col md:border-r md:border-border md:bg-background md:sticky md:top-0 md:h-screen"
      >
        <NavLink
          to="/"
          aria-label="Valo Univr Home"
          title="Valo Univr"
          className="flex h-14 w-full items-center justify-center border-b border-border bg-primary font-heading text-lg font-bold uppercase tracking-wider text-primary-foreground transition-colors hover:bg-primary-hover"
        >
          VU
        </NavLink>

        <nav className="flex flex-1 flex-col items-stretch py-2">
          {primaryNavItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                aria-label={item.label}
                title={item.label}
                className={({ isActive }) =>
                  cn(
                    "relative flex h-12 w-full items-center justify-center border-l-2 transition-colors",
                    isActive
                      ? "border-primary bg-surface text-primary"
                      : "border-transparent text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                  )
                }
              >
                <Icon className="h-5 w-5" />
              </NavLink>
            );
          })}
        </nav>

        <div className="border-t border-border py-2">
          <NavLink
            to={settingsItem.to}
            aria-label={settingsItem.label}
            title={settingsItem.label}
            className={({ isActive }) =>
              cn(
                "relative flex h-12 w-full items-center justify-center border-l-2 transition-colors",
                isActive
                  ? "border-primary bg-surface text-primary"
                  : "border-transparent text-muted-foreground hover:bg-surface-hover hover:text-foreground",
              )
            }
          >
            <Settings className="h-5 w-5" />
          </NavLink>
        </div>
      </aside>

      {/* Main viewport column */}
      <div className="flex min-w-0 flex-1 flex-col pb-16 md:pb-0">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-border bg-background/95 px-4 backdrop-blur-sm md:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center bg-primary font-heading text-xs font-bold uppercase tracking-wider text-primary-foreground md:hidden">
              VU
            </div>
            <span className="font-heading text-lg font-bold uppercase tracking-wider text-foreground">
              Valo Univr
            </span>
            <span className="text-muted-foreground" aria-hidden="true">
              /
            </span>
            <span className="truncate font-heading text-base font-bold uppercase tracking-wider text-muted-foreground">
              {currentPageLabel}
            </span>
          </div>

          <Button
            type="button"
            size="sm"
            variant={spoilerShield ? "default" : "outline"}
            aria-pressed={spoilerShield}
            onClick={() => setSpoilerShield(!spoilerShield)}
            className={cn(
              "shrink-0 rounded-none border font-heading text-xs font-bold uppercase tracking-wider",
              spoilerShield
                ? "border-primary bg-primary text-primary-foreground hover:bg-primary-hover"
                : "border-border bg-surface text-muted-foreground hover:bg-surface-hover hover:text-foreground",
            )}
          >
            {spoilerShield ? (
              <Shield className="h-4 w-4" />
            ) : (
              <ShieldOff className="h-4 w-4" />
            )}
            <span>
              {spoilerShield ? "Spoiler Shield ON" : "Spoiler Shield OFF"}
            </span>
          </Button>
        </header>

        <main className="mx-auto w-full max-w-[1440px] flex-1 p-4 md:p-6">
          {children}
        </main>
      </div>

      {/* Mobile bottom navigation bar */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-30 grid h-16 grid-cols-4 border-t border-border bg-background md:hidden"
      >
        {mobileNavItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                cn(
                  "flex flex-col items-center justify-center gap-1 border-t-2 text-[10px] font-semibold uppercase tracking-wider transition-colors",
                  isActive
                    ? "border-primary bg-surface text-primary"
                    : "border-transparent text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                )
              }
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}
