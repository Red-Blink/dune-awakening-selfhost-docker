import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MenuButton } from "./overlays";

const box = (top: number) => ({ left: 10, right: 50, top, bottom: top + 40, width: 40, height: 40, x: 10, y: top, toJSON: () => "" }) as DOMRect;

describe("MenuButton", () => {
  it("focuses an available command and returns focus on Escape", () => {
    render(<MenuButton text="Partition" items={[{ label: "First", disabled: true }, { label: "Second", checked: true }]} />);
    const trigger = screen.getByRole("button", { name: "Partition" });
    trigger.focus();
    fireEvent.click(trigger);
    const item = screen.getByRole("menuitemradio");
    expect(item).toHaveFocus();
    fireEvent.keyDown(item, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();
  });
  it("stays open while its button stays in place and closes when it scrolls away", () => {
    render(<MenuButton label="Help" items={[{ label: "Sign Out" }]} />);
    const button = screen.getByRole("button", { name: "Help" });
    const place = vi.spyOn(button, "getBoundingClientRect").mockReturnValue(box(100));
    fireEvent.click(button);
    fireEvent.scroll(document);
    expect(screen.getByRole("menuitem", { name: "Sign Out" })).toBeInTheDocument();
    place.mockReturnValue(box(20));
    fireEvent.scroll(document);
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("runs the chosen item once and returns focus to the button", () => {
    const run = vi.fn();
    render(<MenuButton label="Help" items={[{ label: "Sign Out", run }]} />);
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign Out" }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("button", { name: "Help" })).toHaveFocus();
  });
});
