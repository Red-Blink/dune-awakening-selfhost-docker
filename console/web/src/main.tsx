import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import "./interface.css";
import "./tables.css";
import "./spatial/spatial.css";
import { installSpatialBehaviors } from "./spatial/behaviors";
import { syncTableLayouts } from "./lib/tableLayout";
import { syncOverlayViewport } from "./lib/overlayViewport";
import { initTheme } from "./themes/themeBoot";

syncOverlayViewport();
initTheme();
installSpatialBehaviors();

async function boot() {
  if (import.meta.env.VITE_CONSOLE_PREVIEW === "true") {
    const { installPreview } = await import("../preview/installPreview");
    await import("../preview/preview.css");
    installPreview();
  }
  const root = document.getElementById("root")!;
  // Tables also live in dialogs rendered through portals outside the app root.
  syncTableLayouts(document.body);
  createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
}
void boot();
