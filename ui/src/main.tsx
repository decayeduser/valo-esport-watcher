import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AndroidBridgeAdapter } from "@/api/androidAdapter";
import { isNativePlatform } from "@/api/valoSyncBridge";
import App from "./App";
import "./index.css";

const adapter = isNativePlatform() ? new AndroidBridgeAdapter() : undefined;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App adapter={adapter} />
  </StrictMode>,
);
