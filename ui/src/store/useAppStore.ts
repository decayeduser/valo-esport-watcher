import { create } from "zustand";
import type { AppRuntime, CatalogFilters } from "@/types/models";

export const DEFAULT_FILTERS: CatalogFilters = {
  q: "",
  mapName: "",
  agents: [],
  team: "",
  tournament: "",
  format: "",
  downloadedOnly: false,
};

export interface AppState {
  runtime: AppRuntime;
  spoilerShield: boolean;
  hasUserToggledSpoilerShield: boolean;
  revealedMapIds: Record<string, boolean>;
  filters: CatalogFilters;
  setRuntime: (runtime: AppRuntime) => void;
  setSpoilerShield: (enabled: boolean) => void;
  toggleSpoilerShield: () => void;
  hydrateSpoilerShield: (defaultValue: boolean) => void;
  revealMap: (mapId: string) => void;
  clearRevealedMaps: () => void;
  setFilters: (patch: Partial<CatalogFilters>) => void;
  resetFilters: () => void;
}

export const useAppStore = create<AppState>((set) => ({
  runtime: "pc",
  spoilerShield: true,
  hasUserToggledSpoilerShield: false,
  revealedMapIds: {},
  filters: { ...DEFAULT_FILTERS, agents: [] },

  setRuntime: (runtime) => set({ runtime }),

  setSpoilerShield: (enabled) =>
    set((state) => ({
      spoilerShield: enabled,
      hasUserToggledSpoilerShield: true,
      revealedMapIds: enabled ? {} : state.revealedMapIds,
    })),

  toggleSpoilerShield: () =>
    set((state) => {
      const next = !state.spoilerShield;
      return {
        spoilerShield: next,
        hasUserToggledSpoilerShield: true,
        revealedMapIds: next ? {} : state.revealedMapIds,
      };
    }),

  hydrateSpoilerShield: (defaultValue) =>
    set((state) => {
      if (state.hasUserToggledSpoilerShield) {
        return state;
      }
      return {
        spoilerShield: defaultValue,
        revealedMapIds: defaultValue ? {} : state.revealedMapIds,
      };
    }),

  revealMap: (mapId) =>
    set((state) => ({
      revealedMapIds: {
        ...state.revealedMapIds,
        [mapId]: true,
      },
    })),

  clearRevealedMaps: () => set({ revealedMapIds: {} }),

  setFilters: (patch) =>
    set((state) => ({
      filters: {
        ...state.filters,
        ...patch,
      },
    })),

  resetFilters: () =>
    set({
      filters: { ...DEFAULT_FILTERS, agents: [] },
    }),
}));
