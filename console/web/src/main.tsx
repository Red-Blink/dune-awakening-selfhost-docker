import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ConsoleRestartHost } from "./components/common/ConsoleRestartHost";
import "./styles.css";
import "./interface.css";
import "./tables.css";
import { syncTableLayouts } from "./lib/tableLayout";
import { syncOverlayViewport } from "./lib/overlayViewport";
import { initTheme } from "./themes/themeBoot";

syncOverlayViewport();
initTheme();

async function boot() {
  if (import.meta.env.VITE_CONSOLE_PREVIEW === "true") {
    const { installPreview } = await import("../preview/installPreview");
    await import("../preview/preview.css");
    installPreview();
  }
  const root = document.getElementById("root")!;
  syncTableLayouts(root);
  createRoot(root).render(
  <React.StrictMode>
    <App />
    <ConsoleRestartHost />
  </React.StrictMode>
);
}
void boot();
