import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Actions, RowActions, SortableGrid } from "./controls";

const original = Element.prototype.animate;
afterEach(() => { Element.prototype.animate = original; vi.restoreAllMocks(); });

function Board() {
  const [ids, setIds] = useState(["a", "b", "c"]);
  return <SortableGrid items={ids.map((id) => ({ id }))} onOrder={setIds} handleLabel={(item) => `Move ${item.id}`} render={(item, handle) => <article>{item.id}{handle}</article>} />;
}

it("keeps the dragged card under the pointer, swaps once per card and stores the order", () => {
  // Three cards of 100 x 100 side by side, in their current order.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const item = this.closest("[data-sort-id]"), index = item ? [...item.parentElement!.children].indexOf(item) : 0;
    return { left: index * 100, right: index * 100 + 100, top: 0, bottom: 100, width: 100, height: 100, x: index * 100, y: 0, toJSON: () => "" } as DOMRect;
  });
  const moved: { id?: string; animation: { onfinish: (() => void) | null; cancel: () => void } }[] = [];
  Element.prototype.animate = function (this: HTMLElement) {
    const animation = { onfinish: null as (() => void) | null, cancel: () => undefined };
    moved.push({ id: this.dataset.sortId, animation });
    return animation as unknown as Animation;
  };
  const order = () => [...document.querySelectorAll("[data-sort-id]")].map((node) => node.getAttribute("data-sort-id")).join("");
  render(<Board />);
  fireEvent.pointerDown(screen.getByRole("button", { name: "Move a" }), { button: 0, clientX: 50, clientY: 50 });
  act(() => { fireEvent.pointerMove(window, { clientX: 150, clientY: 50 }); });
  expect(order()).toBe("bac");
  // The place of the dragged card is never animated: that would carry the fixed card away.
  expect(moved.map((entry) => entry.id)).toEqual(["b"]);
  // While a card still glides, nothing swaps back.
  act(() => { fireEvent.pointerMove(window, { clientX: 50, clientY: 50 }); });
  expect(order()).toBe("bac");
  act(() => { moved[0].animation.onfinish?.(); });
  act(() => { fireEvent.pointerMove(window, { clientX: 250, clientY: 50 }); });
  expect(order()).toBe("bca");
  act(() => { fireEvent.pointerUp(window); });
  act(() => { moved.at(-1)!.animation.onfinish?.(); });
  expect(order()).toBe("bca");
  expect(document.querySelector(".sp-dragging")).toBeNull();
});

it("moves a card with the arrow keys", () => {
  render(<Board />);
  fireEvent.keyDown(screen.getByRole("button", { name: "Move a" }), { key: "ArrowRight" });
  expect([...document.querySelectorAll("[data-sort-id]")].map((node) => node.getAttribute("data-sort-id"))).toEqual(["b", "a", "c"]);
});

it("shows the commands of a row side by side and keeps the hold for risky ones", () => {
  const copy = vi.fn(), kick = vi.fn(), open = vi.fn();
  render(<div onClick={open}><RowActions label="Actions for Chani" items={[{ heading: "Chani" }, { label: "Copy", run: copy }, "-", { label: "Hold to Kick", hold: true, run: kick }]} /></div>);
  const row = within(screen.getByRole("group", { name: "Actions for Chani" }));
  expect(row.getAllByRole("button")).toHaveLength(2);
  fireEvent.click(row.getByRole("button", { name: "Copy" }));
  expect(copy).toHaveBeenCalledTimes(1);
  // The row itself opens on click; its commands must not.
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(row.getByRole("button", { name: "Hold to Kick" }));
  expect(kick).not.toHaveBeenCalled();
});

describe("Refresh in a page head", () => {
  it("keeps its place, its symbol and the focus while the label changes", () => {
    const head = (label: string) => <Actions more={[{ label: "Goals", run: () => {} }, { label, refresh: true, run: () => {} }]} />;
    const { rerender } = render(head("Refresh"));
    const button = screen.getByRole("button", { name: "Refresh" });
    button.focus();
    rerender(head("Loading"));
    expect(screen.getByRole("button", { name: "Loading" })).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(button.className).toContain("sp-refresh");
    expect(button.nextElementSibling?.textContent).toBe("Goals");
  });
});
