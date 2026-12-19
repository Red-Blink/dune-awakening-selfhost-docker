// Data tables also appear inside expanded rows, dialogs and custom dashboards.
// Measure the space the panel gives the table, independent of window width.
function minimumTableWidth(table: HTMLTableElement, count: number) {
  if (table.matches(".backup-table")) return 51;
  if (table.querySelector(":scope > thead .backup-table-actions")) return 57;
  if (table.matches(".bases-table")) return 55;
  if (table.matches(".vehicles-table")) return count >= 8 ? 51 : 44;
  if (table.matches(".player-inventory-table, .playerAdmin_journeyTable, .playerAdmin_previewTable, .community-blueprint-table")) return 56;
  if (table.matches(".maps-overview-table, .playerAdmin_specializationTable, .choam-terminals-table")) return 51;
  if (table.matches(".playerAdmin_schematicTable, .blueprints-table")) return 47;
  if (table.matches(".market-listings")) return 17;
  if (table.matches(".market-bot-items")) return 45;
  if (table.matches(".market-table")) {
    // The open item details hide the optional columns.
    const shown = Array.from(table.tHead?.rows[0]?.cells || []).filter(cell => getComputedStyle(cell).display !== "none").length;
    return shown * 6.5;
  }
  return Math.max(25, count * 7.25);
}

function columnTitle(cell: HTMLTableCellElement) {
  const copy = cell.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("svg, .sort-indicator, .sr-only, [aria-hidden=true]").forEach(node => node.remove());
  return (copy.textContent?.trim() || cell.getAttribute("aria-label") || "").replace(/\s*[]$/, "");
}

// Keep the original cells and controls mounted when switching layouts. A label
// mirrors the displayed header, including language changes and custom columns.
function labelRows(table: HTMLTableElement, headers: HTMLTableCellElement[]) {
  const labels = headers.map(columnTitle);
  for (const body of table.tBodies) {
    for (const row of Array.from(body.rows)) {
      let column = 0;
      for (const cell of Array.from(row.cells)) {
        const label = cell.colSpan === 1 ? labels[column] : "";
        if (label && cell.dataset.field !== label) cell.dataset.field = label;
        else if (!label && cell.hasAttribute("data-field")) cell.removeAttribute("data-field");
        column += cell.colSpan;
      }
    }
  }
}

export function syncTableLayouts(root: HTMLElement) {
  if (typeof ResizeObserver === "undefined") return;
  const tracked = new Map<HTMLTableElement, HTMLElement>();
  const dirty = new Set<HTMLTableElement>();
  const resized = new Set<HTMLTableElement>();
  let frame = 0;
  function layout(table: HTMLTableElement, refresh = false) {
    const panel = tracked.get(table);
    if (!panel || !panel.clientWidth) return;
    const headers = Array.from(table.tHead?.rows[0]?.cells || []);
    if (!headers.length) return;
    const width = panel.clientWidth / parseFloat(getComputedStyle(document.documentElement).fontSize);
    const next = width >= minimumTableWidth(table, headers.length) ? "table" : width < 27 ? "narrow" : "cards";
    if (next === table.dataset.layout && !refresh) return;
    if (next !== "table") labelRows(table, headers);
    table.dataset.layout = next;
  }
  const resize = new ResizeObserver(entries => {
    const changed = new Set(entries.map(entry => entry.target));
    // Changing display in the observer also changes panel height. Apply these
    // writes on the next frame so WebKit can finish the current resize cycle.
    tracked.forEach((panel, table) => { if (changed.has(panel)) resized.add(table); });
    if (resized.size && !frame) frame = requestAnimationFrame(update);
  });
  function register(table: HTMLTableElement) {
    const panel = table.parentElement;
    if (!panel || !table.tHead) return;
    if (tracked.get(table) !== panel) {
      tracked.set(table, panel);
      resize.observe(panel);
    }
    dirty.add(table);
  }
  function discover(node: Element) {
    if (node instanceof HTMLTableElement) register(node);
    node.querySelectorAll("table").forEach(register);
  }
  function update() {
    frame = 0;
    tracked.forEach((panel, table) => {
      if (!root.contains(table)) {
        tracked.delete(table);
        if (![...tracked.values()].includes(panel)) resize.unobserve(panel);
      }
    });
    dirty.forEach(table => layout(table, true));
    resized.forEach(table => { if (!dirty.has(table)) layout(table); });
    resized.clear();
    dirty.clear();
  }
  const observer = new MutationObserver(records => {
    let removed = false;
    for (const record of records) {
      const element = record.target instanceof Element ? record.target : record.target.parentElement;
      if (element?.closest("thead") || element?.matches("table, tbody, tr")) {
        const table = element.closest("table");
        if (table) register(table);
      }
      for (const node of record.addedNodes) if (node instanceof Element) discover(node);
      if (!removed) removed = Array.from(record.removedNodes).some(n => n instanceof Element && (n.matches("table") || n.querySelector("table")));
    }
    if ((dirty.size || removed) && !frame) frame = requestAnimationFrame(update);
  });
  discover(root);
  update();
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    observer.disconnect();
  };
}
