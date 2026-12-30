// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { syncTableLayouts } from "./tableLayout";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.documentElement.style.removeProperty("font-size");
  document.body.replaceChildren();
});

it("keeps the same controls, localizes fields and handles new rows as panels resize", async () => {
  vi.useFakeTimers();
  document.documentElement.style.fontSize = "16px";
  const panel = document.createElement("div");
  panel.innerHTML = `<table><thead><tr><th>Name <span aria-hidden="true"></span></th><th>Count</th></tr></thead>
    <tbody><tr><td>Example</td><td><input value="3"></td></tr><tr><td colspan="2">Details</td></tr></tbody></table>`;
  document.body.appendChild(panel);
  const table = panel.querySelector("table")!;
  const input = table.querySelector("input")!;
  const first = table.rows[1].cells[0];
  let width = 340;
  let resize!: () => void;
  Object.defineProperty(panel, "clientWidth", { get: () => width });
  const disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: (entries: { target: Element }[]) => void) {
      resize = () => callback([{ target: panel }]);
    }
    observe() {}
    disconnect = disconnect;
  });
  const stop = syncTableLayouts(panel)!;
  expect(table.dataset.layout).toBe("narrow");
  expect(first.dataset.field).toBe("Name");
  expect(table.rows[2].cells[0].dataset.field).toBeUndefined();
  input.focus();
  input.value = "12";
  table.rows[0].cells[0].textContent = "Nom";
  const added = table.tBodies[0].insertRow().insertCell();
  await Promise.resolve();
  vi.advanceTimersByTime(32);
  expect(first.dataset.field).toBe("Nom");
  expect(added.dataset.field).toBe("Nom");
  width = 940;
  resize();
  vi.advanceTimersByTime(32);
  expect(table.dataset.layout).toBe("table");
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("12");
  stop();
  expect(disconnect).toHaveBeenCalledOnce();
});

it("reflows the full Market Board in a narrow split panel and retains all six columns", () => {
  vi.useFakeTimers();
  document.documentElement.style.fontSize = "16px";
  const panel = document.createElement("div");
  panel.innerHTML = `<table class="market-table"><thead><tr><th>Item</th><th>Grades</th><th>Best Price</th><th>Player vs. Bot</th><th>Stock</th><th>Listings</th></tr></thead><tbody><tr><td>Spice</td><td>Standard</td><td>100</td><td>Same</td><td>20</td><td>5</td></tr></tbody></table>`;
  document.body.appendChild(panel);
  const table = panel.querySelector("table")!;
  let width = 670;
  let resize!: () => void;
  Object.defineProperty(panel, "clientWidth", { get: () => width });
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: (entries: { target: Element }[]) => void) {
      resize = () => callback([{ target: panel }]);
    }
    observe() {}
    disconnect() {}
  });
  const stop = syncTableLayouts(panel)!;
  expect(table.dataset.layout).toBe("cards");
  expect(Array.from(table.rows[1].cells).map(cell => cell.dataset.field)).toEqual(["Item","Grades","Best Price","Player vs. Bot","Stock","Listings"]);
  width = 950;
  resize();
  vi.advanceTimersByTime(32);
  expect(table.dataset.layout).toBe("table");
  expect(table.rows[1].cells.length).toBe(6);
  stop();
});

it("reflows a Give Items dialog added outside the app without replacing its inputs", async () => {
  vi.useFakeTimers();
  document.documentElement.style.fontSize = "16px";
  document.body.innerHTML = '<div id="root"></div>';
  const panel = document.createElement("div");
  panel.className = "playerAdmin_itemsTable package-items-table";
  panel.innerHTML = '<table><thead><tr><th>Quantity</th><th>Actions</th></tr></thead><tbody><tr><td><input value="2"></td><td><button>Edit</button></td></tr></tbody></table>';
  const table = panel.querySelector("table")!;
  const input = panel.querySelector("input")!;
  let width = 960;
  let resize!: () => void;
  Object.defineProperty(panel, "clientWidth", { get: () => width });
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: (entries: { target: Element }[]) => void) {
      resize = () => callback([{ target: panel }]);
    }
    observe() {}
    disconnect() {}
  });
  const stop = syncTableLayouts(document.body)!;
  document.body.appendChild(panel);
  await vi.advanceTimersByTimeAsync(40);
  expect(table.dataset.layout).toBe("cards");
  width = 252;
  resize();
  await vi.advanceTimersByTimeAsync(40);
  expect(table.dataset.layout).toBe("narrow");
  expect(table.rows[1].cells[1].dataset.field).toBe("Actions");
  width = 1200;
  resize();
  await vi.advanceTimersByTimeAsync(40);
  expect(table.dataset.layout).toBe("table");
  expect(panel.querySelector("input")).toBe(input);
  stop();
});
