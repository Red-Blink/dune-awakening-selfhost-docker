import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminApi } from "../../api/admin";
import { carePackageApi, type CarePackageConfig } from "../../api/carePackage";
import { playersApi } from "../../api/players";
import { ToastStack, clearToasts } from "../../spatial/toasts";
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
  await screen.findByRole("tablist", { name: "Packages" });
  return confirmAction;
}

const card = (name: string) => screen.getByRole("textbox", { name: `${name} Quantity` }).closest<HTMLElement>(".sp-cp-item")!;
const quantity = (name: string) => screen.getByRole("textbox", { name: `${name} Quantity` }) as HTMLInputElement;
const typeQuantity = (name: string, value: string) => { fireEvent.change(quantity(name), { target: { value } }); fireEvent.blur(quantity(name)); };
const hasItem = (name: string) => Boolean(screen.queryByRole("textbox", { name: `${name} Quantity` }));
const tile = (name: string) => within(screen.getByRole("dialog")).getByRole("button", { name });
async function addItems(...names: string[]) {
  fireEvent.click(screen.getByRole("button", { name: /^Add (the First )?Item$/ }));
  await waitFor(() => expect(tile(names[0])).toBeTruthy());
  for (const name of names) fireEvent.click(tile(name));
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
}
const packageTab = (id: string) => screen.getByRole("tab", { name: new RegExp(`^Package ${id}`) });
const choosePackage = (id: string) => fireEvent.click(packageTab(id));

beforeEach(() => {
  clearToasts();
  vi.spyOn(adminApi, "itemCatalog").mockResolvedValue({ rows: catalogRows } as never);
  vi.spyOn(carePackageApi, "history").mockResolvedValue({ rows: [] });
  vi.spyOn(playersApi, "listAll").mockResolvedValue({ rows: [{ actor_id: "a1", action_player_id: "test-player-1", character_name: "Test Player", online_status: "Online" }] } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const copper = { itemId: "CopperIngot", itemName: "Copper Ingot", quantity: 40, quality: 0, augments: [] };
const sword = { itemId: "Sword", itemName: "Sword", quantity: 1, quality: 0, augments: [] };

describe("Care Package items (issue #435)", () => {
  it("adds every chosen item once with quantity 1, and pressing it again takes it out", async () => {
    await renderPanel();
    await addItems("Copper Ingot", "Sword");
    expect(quantity("Copper Ingot").value).toBe("1");
    expect(quantity("Sword").value).toBe("1");
    await addItems("Sword");
    expect(hasItem("Sword")).toBe(false);
    expect(hasItem("Copper Ingot")).toBe(true);
  });

  it("never carries a typed quantity over to the next item", async () => {
    await renderPanel();
    await addItems("Copper Ingot");
    typeQuantity("Copper Ingot", "90");
    await waitFor(() => expect(within(card("Copper Ingot")).getByRole("button", { name: "Fewer Copper Ingot" })).toBeEnabled());
    await addItems("Sword");
    expect(quantity("Sword").value).toBe("1");
    expect(quantity("Copper Ingot").value).toBe("90");
  });

  it("asks first above the stack size, names the item and the count, and changes nothing until confirmed", async () => {
    const answer = deferred<boolean>();
    const confirmAction = vi.fn<Confirm>().mockReturnValue(answer.promise);
    const save = vi.spyOn(carePackageApi, "saveConfig").mockImplementation(async (next) => next as never);
    await renderPanel(["kit-1"], confirmAction, { "kit-1": [copper] });
    typeQuantity("Copper Ingot", "501");
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    expect(confirmAction.mock.calls[0][0]).toContain("Copper Ingot");
    expect(confirmAction.mock.calls[0][0]).toContain("501");
    expect(screen.queryByRole("button", { name: "Save Package" })).toBeNull();
    answer.resolve(true);
    fireEvent.click(await screen.findByRole("button", { name: "Save Package" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0].kits[0].items[0]).toMatchObject({ itemId: "CopperIngot", quantity: 501, quality: 0, augments: [] });
  });

  it("keeps the old quantity when the large amount is declined", async () => {
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(false);
    await renderPanel(["kit-1"], confirmAction, { "kit-1": [sword] });
    fireEvent.click(screen.getByRole("button", { name: "More Sword" }));
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(quantity("Sword").value).toBe("1"));
    expect(screen.queryByRole("button", { name: "Save Package" })).toBeNull();
  });

  it("uses 1000 as the limit when the item table has no stack size", async () => {
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(true);
    await renderPanel(["kit-1"], confirmAction);
    await addItems("Mystery Item");
    typeQuantity("Mystery Item", "1000");
    await waitFor(() => expect(screen.getByRole("button", { name: "Fewer Mystery Item" })).toBeEnabled());
    expect(confirmAction).not.toHaveBeenCalled();
  });

  it.each(["0", "-3", "1.5", ""])("does not take over quantity %j and shows why", async (value) => {
    await renderPanel(["kit-1"], undefined, { "kit-1": [copper] });
    typeQuantity("Copper Ingot", value);
    expect(screen.getByRole("alert").textContent).toMatch(/quantity/i);
    expect(quantity("Copper Ingot").value).toBe(value);
    expect(screen.queryByRole("button", { name: "Save Package" })).toBeNull();
  });

  it("asks before a large quantity for an item that is stored by name only", async () => {
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(false);
    await renderPanel(["kit-1"], confirmAction, { "kit-1": [{ itemName: "Sword", quantity: 1, quality: 0, augments: [] }] });
    typeQuantity("Sword", "2");
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    expect(confirmAction.mock.calls[0][0]).toContain("Sword");
    expect(confirmAction.mock.calls[0][0]).toContain("2");
  });

  it("changes the package it was started for, even when another package is chosen while the question is open", async () => {
    const answer = deferred<boolean>();
    const confirmAction = vi.fn<Confirm>().mockReturnValue(answer.promise);
    await renderPanel(["kit-1", "kit-2"], confirmAction, { "kit-2": [copper], "kit-1": [sword] });
    typeQuantity("Copper Ingot", "501");
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    choosePackage("kit-1");
    expect(hasItem("Sword")).toBe(true);
    answer.resolve(true);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(packageTab("kit-1")).toHaveAttribute("aria-selected", "true");
    expect(quantity("Sword").value).toBe("1");
    choosePackage("kit-2");
    await waitFor(() => expect(quantity("Copper Ingot").value).toBe("501"));
  });

  it("applies the package written as text and names the line that is wrong", async () => {
    await renderPanel(["kit-1"], undefined, { "kit-1": [sword] });
    fireEvent.click(screen.getByRole("button", { name: "Edit as Text" }));
    const text = screen.getByRole("textbox", { name: /One Item per Line/ });
    expect(text).toHaveValue("Sword,1");
    fireEvent.change(text, { target: { value: "Copper Ingot, 25\nSword, 0" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(await screen.findByText(/^Line 2:/)).toBeInTheDocument();
    fireEvent.change(text, { target: { value: "Copper Ingot, 25" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(quantity("Copper Ingot").value).toBe("25");
    expect(hasItem("Sword")).toBe(false);
  });
});

describe("Care Package manual grant (issue #435)", () => {
  const player = (name = "Test Player") => screen.getByRole("button", { name: new RegExp(`^${name}`) });
  const sendButton = () => screen.getByRole("button", { name: /^Send to / }) as HTMLButtonElement;
  async function openManual(confirmAction: Confirm = vi.fn().mockResolvedValue(true)) {
    await renderPanel(["kit-1"], confirmAction);
    fireEvent.click(screen.getByRole("button", { name: "Send Now" }));
    await waitFor(() => expect(player()).toBeTruthy());
    fireEvent.click(player());
  }

  it("keeps the chosen player after a failed grant and finishes after a successful one", async () => {
    const grant = vi.spyOn(carePackageApi, "grant").mockRejectedValueOnce(new Error("grant refused")).mockResolvedValueOnce({ ok: true });
    await openManual();
    fireEvent.click(sendButton());
    expect(await screen.findByText(/grant refused/i, { selector: "li" })).toBeInTheDocument();
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    expect(player()).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(sendButton());
    expect(await screen.findByText("Package kit-1 Delivered")).toBeInTheDocument();
    expect(grant).toHaveBeenCalledTimes(2);
    expect(grant).toHaveBeenLastCalledWith("test-player-1", "GRANT CARE PACKAGE", "kit-1");
  });

  it.each([
    ["whose items failed (ok: false)", { ok: false, results: [{ status: "failed" }] }],
    ["that the server skipped (ok: true, status skipped)", { ok: true, status: "skipped", reason: "Already received first-online Care Package", results: [] }]
  ])("shows no success and keeps the player for a grant %s", async (_, answer) => {
    // The server sends this with a success-class HTTP status, so the client does not throw.
    const grant = vi.spyOn(carePackageApi, "grant").mockResolvedValueOnce(answer);
    await openManual();
    fireEvent.click(sendButton());
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    expect(player()).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText(/ Delivered$/)).toBeNull();
  });

  it("does not let the target change while the grant is running", async () => {
    const gate = deferred<Record<string, unknown>>();
    const grant = vi.spyOn(carePackageApi, "grant").mockReturnValue(gate.promise);
    await openManual();
    fireEvent.click(sendButton());
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
    expect(player()).toBeDisabled();
    gate.resolve({ ok: true });
    expect(await screen.findByText("Package kit-1 Delivered")).toBeInTheDocument();
  });

  it("asks only once when the button is clicked twice while the question is open", async () => {
    const grant = vi.spyOn(carePackageApi, "grant").mockResolvedValue({ ok: true });
    const answer = deferred<boolean>();
    const confirmAction = vi.fn<Confirm>().mockReturnValue(answer.promise);
    await openManual(confirmAction);
    const button = sendButton();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    answer.resolve(true);
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
  });
});

describe("Care Package rules", () => {
  const rules = [{ id: "r1", enabled: true, kitId: "kit-1", grantWhen: "first_online" as const, lastSeenDays: 30 }];
  async function renderRules() {
    vi.spyOn(carePackageApi, "config").mockResolvedValue({ ...config(["kit-1", "kit-2"]), autoGrantEnabled: true, autoGrantRules: rules });
    const save = vi.spyOn(carePackageApi, "saveConfig").mockImplementation(async (next) => next as never);
    render(<><CarePackagePanel onError={vi.fn()} confirmAction={vi.fn()} /><ToastStack /></>);
    await screen.findByRole("button", { name: "Delete Rule" });
    return save;
  }

  it("adds a rule switched off, for the first moment no other rule covers", async () => {
    const save = await renderRules();
    fireEvent.click(screen.getByRole("button", { name: "Add Rule" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Package kit-2/ }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0].autoGrantRules[1]).toMatchObject({ enabled: false, kitId: "kit-2", grantWhen: "last_seen", lastSeenDays: 30 });
  });

  it("refuses a second rule for the same moment", async () => {
    const save = await renderRules();
    fireEvent.click(screen.getByRole("button", { name: "Add Rule" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Package kit-2/ }));
    await waitFor(() => expect(screen.getAllByLabelText("Condition")).toHaveLength(2));
    fireEvent.change(screen.getAllByLabelText("Condition")[1], { target: { value: "first_online" } });
    expect(await screen.findByText("Rule Already Exists")).toBeInTheDocument();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("deletes a rule and puts it back with Undo", async () => {
    const save = await renderRules();
    fireEvent.click(screen.getByRole("button", { name: "Delete Rule" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0].autoGrantRules).toEqual([]);
    expect(save.mock.calls[0][0].autoGrantEnabled).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1][0].autoGrantRules).toEqual(rules);
  });
});

describe("Care Package editing", () => {
  const items = [{ itemId: "Sword", itemName: "Sword", quantity: 1, quality: 0, augments: [] }, { itemId: "PlantFiber", itemName: "Plant Fiber", quantity: 10, quality: 0, augments: [] }];

  it("saves the items in the order they were arranged in", async () => {
    const save = vi.spyOn(carePackageApi, "saveConfig").mockImplementation(async (next) => next as never);
    await renderPanel(["kit-1"], undefined, { "kit-1": items });
    fireEvent.keyDown(screen.getByRole("button", { name: "Move Sword" }), { key: "ArrowRight" });
    fireEvent.click(screen.getByRole("button", { name: "Save Package" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0].kits[0].items.map((item) => item.itemId)).toEqual(["PlantFiber", "Sword"]);
    expect(save.mock.calls[0][1]).toBe("SAVE CARE PACKAGE");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save Package" })).toBeNull());
  });

  it("draws no check when the server refuses the package", async () => {
    vi.spyOn(carePackageApi, "saveConfig").mockRejectedValue(new Error("disk full"));
    await renderPanel(["kit-1"], undefined, { "kit-1": items });
    expect(screen.queryByRole("button", { name: "Save Package" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove Sword" }));
    fireEvent.click(screen.getByRole("button", { name: "Save Package" }));
    expect(await screen.findByText(/Package Save Failed/)).toBeInTheDocument();
    expect(screen.queryByText("Saved")).toBeNull();
  });

  it("deletes a package only after a second confirmation", async () => {
    const save = vi.spyOn(carePackageApi, "saveConfig").mockImplementation(async (next) => next as never);
    await renderPanel(["kit-1", "kit-2"]);
    fireEvent.click(screen.getByRole("button", { name: "More Actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Delete Package/ }));
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: "Click Again to Confirm" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0].kits.map((kit) => kit.id)).toEqual(["kit-1"]);
  });

  it("creates a package from the dialog", async () => {
    const save = vi.spyOn(carePackageApi, "saveConfig").mockImplementation(async (next) => next as never);
    await renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "New Package" }));
    fireEvent.change(screen.getByPlaceholderText("Spice Hunter Kit"), { target: { value: "Welcome Back" } });
    fireEvent.submit(document.getElementById("care-package-new")!);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0].kits.at(-1)).toMatchObject({ name: "Welcome Back", items: [], xp: 0 });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

it("stores a rule or a new package without the unsaved edits, and keeps those on screen", async () => {
  const save = vi.spyOn(carePackageApi, "saveConfig").mockImplementation(async (next) => next as never);
  await renderPanel(["kit-1"], undefined, { "kit-1": [copper] });
  typeQuantity("Copper Ingot", "90");
  await screen.findByRole("button", { name: "Save Package" });
  fireEvent.click(screen.getByRole("button", { name: /Add Rule/ }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /^Package kit-1/ }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0].autoGrantRules).toHaveLength(1);
  expect(save.mock.calls[0][0].items[0].quantity).toBe(40);
  expect(save.mock.calls[0][0].kits[0].items[0].quantity).toBe(40);
  await waitFor(() => expect(screen.getByRole("button", { name: "Delete Rule" })).toBeInTheDocument());
  expect(quantity("Copper Ingot").value).toBe("90");
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  expect(quantity("Copper Ingot").value).toBe("40");
  expect(screen.getByRole("button", { name: "Delete Rule" })).toBeInTheDocument();
});
