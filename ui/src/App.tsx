import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import type { PlatformAdapter } from "@/api/adapter";
import { AdapterProvider } from "@/api/AdapterContext";
import { AppShell } from "@/components/AppShell";
import { RemoteAuthGate } from "@/components/RemoteAuthGate";
import { FeedPage } from "@/pages/FeedPage";
import { IngestPage } from "@/pages/IngestPage";
import { SeriesPage } from "@/pages/SeriesPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { SyncPage } from "@/pages/SyncPage";
import { SeriesDetailPage, WatchPage } from "@/pages/WatchPage";

export function AppRoutes() {
  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<FeedPage />} />
        <Route path="/series" element={<SeriesPage />} />
        <Route path="/series/:seriesId" element={<SeriesDetailPage />} />
        <Route path="/watch/:mapId" element={<WatchPage />} />
        <Route path="/ingest" element={<IngestPage />} />
        <Route path="/sync" element={<SyncPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}

export interface AppProps {
  adapter?: PlatformAdapter;
}

export function App({ adapter }: AppProps) {
  return (
    <AdapterProvider adapter={adapter}>
      <HashRouter>
        <RemoteAuthGate>
          <AppRoutes />
        </RemoteAuthGate>
      </HashRouter>
    </AdapterProvider>
  );
}

export default App;
