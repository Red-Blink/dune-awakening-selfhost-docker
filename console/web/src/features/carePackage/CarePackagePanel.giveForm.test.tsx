import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminApi } from "../../api/admin";
import { carePackageApi, type CarePackageConfig } from "../../api/carePackage";
import { playersApi } from "../../api/players";
import { CarePackagePanel } from "./CarePackagePanel";

const catalogRows = [
  { id: "CopperIngot", itemId: "CopperIngot", name: "Copper Ingot", category: "resource", source: "Resources", stackSize: 500 },
  { id: "Sword", itemId: "Sword", name: "Sword", category: "weapons", source: "Weapons", stackSize: 1 },
  { id: "Mystery", itemId: "Mystery", name: "Mystery Item", category: "misc", source: "Misc" }
];

function config(kitIds: string[] = ["kit-1"], itemsByKit: Record<string, Record<string, unknown>[]> = {}): CarePackageConfig {
  return {
    enabled: true,
    version: kitIds[0],
    activeKitId: kitIds[0],
    autoGrantKitId: kitIds[0],
    kits: kitIds.map((id) => ({ id, name: `Package ${id}`, items: (itemsByKit[id] || []) as never, xp: 0, sendMessage: "" })),
    items: (itemsByKit[kitIds[0]] || []) as never,
    xp: 0,
    allowRepeatGrants: false,
    autoGrantEnabled: false,
    autoGrantIntervalSeconds: 60,
    grantWhen: "first_online",
    autoGrantRules: []
  };
}

type Confirm = (message: string, options?: Record<string, unknown>) => Promise<boolean>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

async function renderPanel(kitIds: string[] = ["kit-1"], confirmAction: Confirm = vi.fn().mockResolvedValue(true), itemsByKit: Record<string, Record<string, unknown>[]> = {}) {
  vi.spyOn(carePackageApi, "config").mockResolvedValue(config(kitIds, itemsByKit));
  render(<CarePackagePanel onError={vi.fn()} confirmAction={confirmAction} />);
  await screen.findByLabelText("Select Package");
  return confirmAction;
}

async function openItems() {
  fireEvent.click(screen.getByRole("button", { name: "Expand Select Items" }));
  await screen.findByRole("button", { name: /Copper Ingot/ });
}

async function pick(name: RegExp) {
  fireEvent.click(await screen.findByRole("button", { name }));
}

const quantityInput = () => screen.getByLabelText("Quantity") as HTMLInputElement;
const addButton = () => screen.getByRole("button", { name: "Add Item" }) as HTMLButtonElement;
const tile = (name: RegExp) => screen.getByRole("button", { name });
const typeQuantity = (value: string) => fireEvent.change(quantityInput(), { target: { value } });
const packageTable = () => document.querySelector(".package-items-table");

beforeEach(() => {
  vi.spyOn(adminApi, "itemCatalog").mockResolvedValue({ rows: catalogRows } as never);
  vi.spyOn(carePackageApi, "history").mockResolvedValue({ rows: [] });
  vi.spyOn(playersApi, "listAll").mockResolvedValue({ rows: [{ actor_id: "a1", action_player_id: "test-player-1", character_name: "Test Player", online_status: "Online" }] } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Care Package item form (issue #435)", () => {
  it("picking another item puts the quantity back to 1", async () => {
    await renderPanel();
    await openItems();
    await pick(/Copper Ingot/);
    typeQuantity("90");
    expect(quantityInput().value).toBe("90");
    await pick(/Sword/);
    expect(quantityInput().value).toBe("1");
  });

  it("adds the item with the typed quantity and then starts over", async () => {
    await renderPanel();
    await openItems();
    await pick(/Copper Ingot/);
    typeQuantity("40");
    fireEvent.click(addButton());
    await waitFor(() => expect(packageTable()?.textContent).toContain("Copper Ingot"));
    expect(packageTable()?.textContent).toContain("40");
    await waitFor(() => expect(quantityInput().value).toBe("1"));
    expect(tile(/Copper Ingot/).className).not.toMatch(/active/);
    expect(addButton().disabled).toBe(true);
  });

  it("asks first above the stack size, names the item and the count, and adds nothing until confirmed", async () => {
    const answer = deferred<boolean>();
    const confirmAction = vi.fn<Confirm>().mockReturnValue(answer.promise);
    await renderPanel(["kit-1"], confirmAction);
    await openItems();
    await pick(/Copper Ingot/);
    typeQuantity("501");
    fireEvent.click(addButton());
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    expect(confirmAction.mock.calls[0][0]).toContain("Copper Ingot");
    expect(confirmAction.mock.calls[0][0]).toContain("501");
    expect(packageTable()).toBeNull();
    answer.resolve(true);
    await waitFor(() => expect(packageTable()?.textContent).toContain("501"));
  });

  it("keeps the form and adds nothing when the large amount is declined", async () => {
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(false);
    await renderPanel(["kit-1"], confirmAction);
    await openItems();
    await pick(/Sword/);
    typeQuantity("2");
    fireEvent.click(addButton());
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(addButton().disabled).toBe(false));
    expect(packageTable()).toBeNull();
    expect(quantityInput().value).toBe("2");
    expect(tile(/Sword/).className).toMatch(/active/);
  });

  it("uses 1000 as the limit when the item table has no stack size", async () => {
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(true);
    await renderPanel(["kit-1"], confirmAction);
    await openItems();
    await pick(/Mystery Item/);
    typeQuantity("1000");
    fireEvent.click(addButton());
    await waitFor(() => expect(packageTable()?.textContent).toContain("Mystery Item"));
    expect(confirmAction).not.toHaveBeenCalled();
  });

  it.each(["0", "-3", "1.5", ""])("does not add quantity %j and shows why", async (value) => {
    await renderPanel();
    await openItems();
    await pick(/Copper Ingot/);
    typeQuantity(value);
    expect(addButton().disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toMatch(/quantity/i);
    fireEvent.click(addButton());
    expect(packageTable()).toBeNull();
    expect(quantityInput().value).toBe(value);
  });

  it("does not save an invalid edit and asks before saving a large one", async () => {
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(false);
    await renderPanel(["kit-1"], confirmAction);
    await openItems();
    await pick(/Copper Ingot/);
    typeQuantity("40");
    fireEvent.click(addButton());
    await waitFor(() => expect(packageTable()).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const editQuantity = () => packageTable()!.querySelector("input") as HTMLInputElement;
    fireEvent.change(editQuantity(), { target: { value: "0" } });
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(editQuantity(), { target: { value: "501" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    expect(confirmAction.mock.calls[0][0]).toContain("Copper Ingot");
    expect(confirmAction.mock.calls[0][0]).toContain("501");
    // Declined: still editing, and the package still holds 40.
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    confirmAction.mockResolvedValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
    expect(packageTable()?.textContent).toContain("501");
  });

  it("asks before saving a large quantity for an item that is stored by name only", async () => {
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(false);
    await renderPanel(["kit-1"], confirmAction, { "kit-1": [{ itemName: "Sword", quantity: 1, quality: 0, augments: [] }] });
    await waitFor(() => expect(packageTable()?.textContent).toContain("Sword"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(packageTable()!.querySelector("input") as HTMLInputElement, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    expect(confirmAction.mock.calls[0][0]).toContain("Sword");
    expect(confirmAction.mock.calls[0][0]).toContain("2");
  });

  it("saves an edit into the package it was started for, even when another package is chosen while the question is open", async () => {
    const answer = deferred<boolean>();
    const confirmAction = vi.fn<Confirm>().mockReturnValue(answer.promise);
    await renderPanel(["kit-1", "kit-2"], confirmAction, { "kit-2": [{ itemId: "CopperIngot", itemName: "Copper Ingot", quantity: 40, quality: 0, augments: [] }], "kit-1": [{ itemId: "Sword", itemName: "Sword", quantity: 1, quality: 0, augments: [] }] });
    await waitFor(() => expect(packageTable()?.textContent).toContain("Copper Ingot"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(packageTable()!.querySelector("input") as HTMLInputElement, { target: { value: "501" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText("Select Package"), { target: { value: "kit-1" } });
    await waitFor(() => expect(packageTable()?.textContent).toContain("Sword"));
    answer.resolve(true);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect((screen.getByLabelText("Select Package") as HTMLSelectElement).value).toBe("kit-1");
    expect(packageTable()?.textContent).toContain("Sword");
    expect(packageTable()?.textContent).not.toContain("501");
    fireEvent.change(screen.getByLabelText("Select Package"), { target: { value: "kit-2" } });
    await waitFor(() => expect(packageTable()?.textContent).toContain("501"));
  });

  it("clears a half-filled form when another package is chosen", async () => {
    await renderPanel(["kit-1", "kit-2"]);
    await openItems();
    await pick(/Copper Ingot/);
    typeQuantity("40");
    fireEvent.change(screen.getByLabelText("Select Package"), { target: { value: "kit-2" } });
    await waitFor(() => expect(quantityInput().value).toBe("1"));
    expect(tile(/Copper Ingot/).className).not.toMatch(/active/);
  });
});

describe("Care Package manual grant (issue #435)", () => {
  async function openManual(confirmAction: Confirm = vi.fn().mockResolvedValue(true)) {
    await renderPanel(["kit-1"], confirmAction);
    fireEvent.click(screen.getByRole("tab", { name: "Manual Grant" }));
    const select = await screen.findByLabelText("Player");
    await waitFor(() => expect(screen.getByRole("option", { name: /Test Player/ })).toBeTruthy());
    fireEvent.change(select, { target: { value: "a1" } });
    return select as HTMLSelectElement;
  }

  it("clears the chosen player after a successful grant and keeps it after a failed one", async () => {
    const grant = vi.spyOn(carePackageApi, "grant").mockRejectedValueOnce(new Error("grant refused")).mockResolvedValueOnce({ ok: true });
    const select = await openManual();
    const button = () => screen.getByRole("button", { name: "Grant Package" }) as HTMLButtonElement;
    fireEvent.click(button());
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(select.value).toBe("a1");
    fireEvent.click(button());
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(select.value).toBe(""));
    expect(grant).toHaveBeenLastCalledWith("test-player-1", "GRANT CARE PACKAGE", "kit-1");
  });

  it("keeps the chosen player when the server answers a grant whose items failed (ok: false)", async () => {
    // The server sends this with a success-class HTTP status, so the client does not throw.
    const grant = vi.spyOn(carePackageApi, "grant").mockResolvedValueOnce({ ok: false, results: [{ status: "failed" }] });
    const select = await openManual();
    const button = () => screen.getByRole("button", { name: "Grant Package" }) as HTMLButtonElement;
    fireEvent.click(button());
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(select.value).toBe("a1");
  });

  it("keeps the chosen player when the server skips the grant and writes nothing (ok: true, status skipped)", async () => {
    const grant = vi.spyOn(carePackageApi, "grant").mockResolvedValueOnce({ ok: true, status: "skipped", reason: "Already received first-online Care Package", results: [] });
    const select = await openManual();
    const button = () => screen.getByRole("button", { name: "Grant Package" }) as HTMLButtonElement;
    fireEvent.click(button());
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(select.value).toBe("a1");
  });

  it("does not clear a different player chosen while the grant was running", async () => {
    vi.spyOn(playersApi, "listAll").mockResolvedValue({ rows: [
      { actor_id: "a1", action_player_id: "test-player-1", character_name: "Test Player", online_status: "Online" },
      { actor_id: "a2", action_player_id: "test-player-2", character_name: "Other Player", online_status: "Online" }
    ] } as never);
    const gate = deferred<Record<string, unknown>>();
    const grant = vi.spyOn(carePackageApi, "grant").mockReturnValue(gate.promise);
    const select = await openManual();
    await waitFor(() => expect(screen.getByRole("option", { name: /Other Player/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Grant Package" }));
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
    fireEvent.change(select, { target: { value: "a2" } });
    gate.resolve({ ok: true });
    await waitFor(() => expect((screen.getByRole("button", { name: "Grant Package" }) as HTMLButtonElement).disabled).toBe(false));
    expect(select.value).toBe("a2");
  });

  it("asks only once when the button is clicked twice while the question is open", async () => {
    const grant = vi.spyOn(carePackageApi, "grant").mockResolvedValue({ ok: true });
    const answer = deferred<boolean>();
    const confirmAction = vi.fn<Confirm>().mockReturnValue(answer.promise);
    await openManual(confirmAction);
    const button = screen.getByRole("button", { name: "Grant Package" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    answer.resolve(true);
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
  });
});
