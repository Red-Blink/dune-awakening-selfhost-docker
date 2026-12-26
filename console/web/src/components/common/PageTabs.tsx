import { useState } from "react";
import { moveOptionFocus } from "./accessibility";
import type { LucideIcon } from "lucide-react";
import { useSkinConfig } from "../../skins/useSkinConfig";
import { useConsoleAccess } from "../../lib/consoleAccess";

// Page-level tabs over a page's layout widgets (the Settings design, shared by
// every page with several sections). Each tab lists the LayoutWidget ids it
// shows. In the skin layout editor every widget stays visible, and the tab bar
// is hidden, so widgets can still be arranged across the whole page.
// `needs` lists the console actions of which the signed-in session must hold at least one for
// the tab to be shown (the effective policy the server sent with /api/auth/me, see
// lib/consoleAccess.tsx). A tab without `needs` is always shown.
export type PageTab = { id: string; label: string; icon: LucideIcon; widgets: string[]; needs?: readonly string[]; badge?: string };

function readStoredTab(storageKey: string, tabs: PageTab[]) {
  try {
    const stored = window.localStorage.getItem(storageKey);
    if (tabs.some((tab) => tab.id === stored)) return stored as string;
  } catch {
    // Storage blocked: start on the first tab.
  }
  return tabs[0]?.id || "";
}

export function usePageTabs(storageKey: string, tabs: PageTab[]) {
  const [stored, setStored] = useState(() => readStoredTab(storageKey, tabs));
  const [, layoutEditMode] = useSkinConfig();
  const access = useConsoleAccess();
  // Only tabs the session may use; the open one falls back to the first of these.
  const allowed = tabs.filter((tab) => !tab.needs || access.any(tab.needs));
  const active = allowed.some((tab) => tab.id === stored) ? stored : allowed[0]?.id || "";
  const visible = new Set(layoutEditMode
    ? allowed.flatMap((tab) => tab.widgets)
    : allowed.find((tab) => tab.id === active)?.widgets || []);

  function select(id: string) {
    setStored(id);
    try { window.localStorage.setItem(storageKey, id); } catch { /* per-viewer convenience only */ }
  }

  return { tabs: allowed, active, select, layoutEditMode, shows: (widgetId: string) => visible.has(widgetId) };
}

export function PageTabBar({ tabs, active, onSelect, label, idPrefix, panelId }: {
  tabs: PageTab[];
  active: string;
  onSelect: (id: string) => void;
  label: string;
  idPrefix: string;
  // The element the tabs control, when the page wraps its widgets in one.
  panelId?: string;
}) {
  return <nav className="page-tabs" role="tablist" aria-label={label} onKeyDown={moveOptionFocus}>
    {tabs.map(({ id, label: tabLabel, icon: Icon, badge }) => <button type="button" key={id} role="tab" tabIndex={active === id ? 0 : -1} id={`${idPrefix}-${id}`}
      aria-selected={active === id} aria-controls={panelId} className={active === id ? "active" : ""}
      onClick={() => onSelect(id)}><Icon size={16} aria-hidden="true" /><span>{tabLabel}</span>{badge && <span className="page-tab-badge">{badge}</span>}</button>)}
  </nav>;
}
