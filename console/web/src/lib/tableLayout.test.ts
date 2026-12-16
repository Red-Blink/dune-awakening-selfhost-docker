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
