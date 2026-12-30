import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CarePackageGrantHistory } from "./CarePackageGrantHistory";
import { CarePackagePanel } from "./CarePackagePanel";

vi.mock("../../api/carePackage", () => ({ carePackageApi: {
  config: vi.fn().mockResolvedValue({ enabled: false, kits: [], items: [], xp: 0, autoGrantRules: [] }),
  history: vi.fn().mockResolvedValue({ rows: [{ id: "integration-grant", character_name: "Example Player", kitName: "Starter Package", status: "partial_failed", summary: "misleading raw summary", results: [
    { ok: true, operation: "adminAddXp", amount: 50 },
    { ok: false, item: { itemName: "Fiber", quantity: 10 }, stderr: "Inventory is full." }
  ] }] })
} }));
vi.mock("../../api/players", () => ({ playersApi: { listAll: vi.fn().mockResolvedValue({ rows: [] }) } }));
vi.mock("../../api/admin", () => ({ adminApi: { itemCatalog: vi.fn().mockResolvedValue({ rows: [] }) } }));

const grant = {
  id: "grant-example", character_name: "Example Player", kitName: "Starter Package", action_player_id: "internal-player-id",
  timestamp: "2026-10-31T18:00:00.000Z", source: "Manual", status: "partial_failed",
  summary: "1 Succeeded, 1 Failed; internal-operation-name failed: unknown error",
  results: [{ ok: true, item: "Water x2", warning: "Reconnect to see this item." }, { ok: false, item: "Fiber x10", error: "Inventory is full." }]
};
function show(row = grant) {
  const onRetry = vi.fn();
  render(<CarePackageGrantHistory rows={[row]} describeAction={action => String(action.item || "Package")} actionError={action => String(action.error || action.warning || "")} onRetry={onRetry} />);
  return { onRetry };
}

describe("Care Package Grant History", () => {
  it("connects the Care Package page to structured item/XP results and actual failure reasons", async () => {
    render(<CarePackagePanel onError={vi.fn()} confirmAction={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Starter Package for Example Player" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("50 XP")).toBeVisible();
    expect(within(dialog).getByText("Fiber").nextElementSibling).toHaveTextContent("10");
    expect(within(dialog).getByText("Inventory is full.")).toBeVisible();
    expect(screen.queryByText("misleading raw summary")).toBeNull();
  });
  it("shows failures from recorded actions instead of the raw summary", () => {
    show();
    expect(screen.getByText("1 of 2 Failed")).toBeVisible();
    expect(screen.queryByText(/internal-operation-name/)).toBeNull();
    expect(screen.queryByText("internal-player-id")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("filters the failed grants", () => {
    render(<CarePackageGrantHistory rows={[grant, { ...grant, id: "fine", character_name: "Happy Player", status: "granted", results: [grant.results[0]] }]} describeAction={() => "Package"} actionError={() => ""} onRetry={vi.fn()} />);
    expect(screen.getByText("Delivered")).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: /Failed/ }));
    expect(screen.queryByText("Happy Player")).toBeNull();
    expect(screen.getByText("Example Player")).toBeVisible();
  });

  it("opens a clean per-item breakdown with the real failure and delivery warning", () => {
    show(); fireEvent.click(screen.getByRole("button", { name: "Starter Package for Example Player" }));
    const dialog = screen.getByRole("dialog", { name: "Starter Package for Example Player" });
    expect(within(dialog).getByText("Water x2")).toBeVisible();
    expect(within(dialog).getByText("Fiber x10")).toBeVisible();
    expect(within(dialog).getByText("Inventory is full.")).toBeVisible();
    expect(within(dialog).getByText("Reconnect to see this item.")).toBeVisible();
    expect(within(dialog).getByText("Manual")).toBeVisible();
    expect(within(dialog).queryByRole("button", { name: "Send Again" })).toBeNull();
  });

  it("closes with Escape and returns focus to the grant", async () => {
    // jsdom has no layout, and only visible controls take the focus.
    const rects = vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 10, 10)] as never);
    show(); const details = screen.getByRole("button", { name: "Starter Package for Example Player" }); details.focus(); fireEvent.click(details);
    await waitFor(() => expect(screen.getByRole("button", { name: "Close Details" })).toHaveFocus());
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()); expect(details).toHaveFocus();
    rects.mockRestore();
  });

  it("only dismisses on an outside click", async () => {
    show(); fireEvent.click(screen.getByRole("button", { name: "Starter Package for Example Player" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.mouseDown(dialog); expect(screen.getByRole("dialog")).toBeVisible();
    fireEvent.mouseDown(dialog.parentElement!); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps failed-grant retry available without repeating partially successful grants", async () => {
    const row = { ...grant, status: "failed", results: [grant.results[1]] };
    const { onRetry } = show(row); fireEvent.click(screen.getByRole("button", { name: "Starter Package for Example Player" }));
    fireEvent.click(screen.getByRole("button", { name: "Send Again" }));
    expect(onRetry).toHaveBeenCalledWith(row); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("handles legacy grants without inventing per-item counts", () => {
    show({ ...grant, status: "granted", results: [] });
    expect(screen.getByText("Delivered")).toBeVisible();
    expect(screen.queryByText(/\d of \d/)).toBeNull();
  });
});
