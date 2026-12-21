import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  type ReactNode,
} from "react";
import type { PlatformAdapter } from "@/api/adapter";
import { PcHttpAdapter } from "@/api/pcAdapter";
import { useAppStore } from "@/store/useAppStore";

const defaultAdapter = new PcHttpAdapter();

const AdapterContext = createContext<PlatformAdapter | null>(null);

export interface AdapterProviderProps {
  adapter?: PlatformAdapter;
  children: ReactNode;
}

export function AdapterProvider({ adapter, children }: AdapterProviderProps) {
  const resolvedAdapter = useMemo(
    () => adapter ?? defaultAdapter,
    [adapter],
  );

  useLayoutEffect(() => {
    useAppStore.getState().setRuntime(resolvedAdapter.runtime);
  }, [resolvedAdapter.runtime]);

  useEffect(() => {
    let cancelled = false;
    try {
      const maybePromise = resolvedAdapter.getSettings?.();
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise
          .then((settings) => {
            if (
              !cancelled &&
              typeof settings?.spoiler_shield_default === "boolean"
            ) {
              useAppStore
                .getState()
                .hydrateSpoilerShield(settings.spoiler_shield_default);
            }
          })
          .catch(() => {
            // Keep spoiler-safe initial state when offline or uninitialized.
          });
      }
    } catch {
      // Keep spoiler-safe initial state when settings lookup throws.
    }
    return () => {
      cancelled = true;
    };
  }, [resolvedAdapter]);

  return (
    <AdapterContext.Provider value={resolvedAdapter}>
      {children}
    </AdapterContext.Provider>
  );
}

export function useAdapter(): PlatformAdapter {
  const ctx = useContext(AdapterContext);
  if (!ctx) {
    throw new Error("useAdapter must be used within an AdapterProvider");
  }
  return ctx;
}
