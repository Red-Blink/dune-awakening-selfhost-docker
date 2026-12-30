import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSection } from "./openSection";
import { CharacterAdminUI } from "./CharacterAdminUI";
import { adminApi } from "../../api/admin";
import { playersApi } from "../../api/players";

vi.mock("./PlayerSummary", () => ({ PlayerSummary: ({ actions }: { actions?: ReactNode }) => <div data-testid="summary">{actions}</div> }));
vi.mock("./PlayerDetailTab", () => ({ PlayerDetailTab: () => <div>Inventory</div> }));
vi.mock("./PlayerTeleportControls", () => ({ PlayerTeleportControls: () => <div>Teleport controls</div> }));

const catalogRows = [
  { id: "ScrapMetal", itemId: "ScrapMetal", name: "Salvaged Metal", category: "resources", source: "Resources", stackSize: 500, takesGrade: false },
  { id: "CopperIngot", itemId: "CopperIngot", name: "Copper Ingot", category: "resource", source: "Resources", stackSize: 500 },
  { id: "Sword", itemId: "Sword", name: "Sword", category: "weapons", source: "Weapons", stackSize: 1 },
  { id: "Mystery", itemId: "Mystery", name: "Mystery Item", category: "misc", source: "Misc" },
  { id: "T3_Augment_Dmg", itemId: "T3_Augment_Dmg", name: "Damage Augment", category: "augments", source: "Augments" }
];

type Confirm = (message: string, options?: Record<string, unknown>) => Promise<boolean>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function adminElement(actionPlayerId: string, confirmAction: Confirm, dbPlayerId = "1", status = actionPlayerId ? "Online" : "Offline") {
  return <CharacterAdminUI detail={{ player: { online_status: status }, capabilities: {} }} fallback={{}}
    dbPlayerId={dbPlayerId} actionPlayerId={actionPlayerId} playerName="Test Player" onError={vi.fn()} onRefresh={vi.fn()}
    onClose={vi.fn()} confirmAction={confirmAction} waitForTask={vi.fn().mockResolvedValue({ status: "succeeded" })}
    formatMutationResult={() => ""} restartGate={vi.fn()} />;
}

async function openGiveItems(actionPlayerId = "synthetic", confirmAction: Confirm = vi.fn().mockResolvedValue(true)) {
  const view = render(adminElement(actionPlayerId, confirmAction));
  fireEvent.click(screen.getByRole("tab", { name: "Inventory" }));
  fireEvent.click(screen.getByRole("button", { name: "Give Items" }));
  await screen.findByRole("button", { name: /Copper Ingot/ });
  return { ...view, confirmAction };
}

async function pick(name: RegExp) {
  fireEvent.click(await screen.findByRole("button", { name }));
}

const quantityInput = () => screen.getByLabelText("Quantity") as HTMLInputElement;
const gradeSelect = () => screen.getByLabelText("Grade") as HTMLSelectElement;
const giveButton = () => screen.getByRole("button", { name: /^Give (Item|Package)$/ }) as HTMLButtonElement;
const addButton = () => screen.getByRole("button", { name: "Add Item" }) as HTMLButtonElement;
const tile = (name: RegExp) => screen.getByRole("button", { name });

function typeQuantity(value: string) {
  fireEvent.change(quantityInput(), { target: { value } });
}

beforeEach(() => {
  vi.spyOn(adminApi, "itemCatalog").mockResolvedValue({ rows: catalogRows } as never);
  vi.spyOn(playersApi, "inventory").mockResolvedValue({} as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Give Items form (issue #435)", () => {
  it("picking another item puts quantity and grade back to that item's defaults", async () => {
    await openGiveItems();
    await pick(/Copper Ingot/);
    typeQuantity("500");
    fireEvent.change(gradeSelect(), { target: { value: "3" } });
    expect(quantityInput().value).toBe("500");
    expect(gradeSelect().value).toBe("3");
    await pick(/Sword/);
    expect(quantityInput().value).toBe("1");
    expect(gradeSelect().value).toBe("0");
  });

  it("starts an augment at its minimum grade and never carries the previous grade over", async () => {
    await openGiveItems();
    await pick(/Sword/);
    fireEvent.change(gradeSelect(), { target: { value: "4" } });
    await pick(/Damage Augment/);
    expect(gradeSelect().value).toBe("1");
  });

  it("keeps item, quantity and grade after giving so a second click repeats the same grant", async () => {
    const give = vi.spyOn(playersApi, "giveItems").mockResolvedValue({ ok: true, results: [] });
    await openGiveItems();
    await pick(/Copper Ingot/);
    typeQuantity("500");
    fireEvent.change(gradeSelect(), { target: { value: "3" } });
    fireEvent.click(giveButton());
    await waitFor(() => expect(give).toHaveBeenCalledTimes(1));
    await screen.findByText(/1 item entry was granted/);
    expect(quantityInput().value).toBe("500");
    expect(gradeSelect().value).toBe("3");
    expect(tile(/Copper Ingot/).className).toMatch(/active/);
    await waitFor(() => expect(giveButton()).toBeEnabled());
    fireEvent.click(giveButton());
    await waitFor(() => expect(give).toHaveBeenCalledTimes(2));
    expect(give.mock.calls[0][1]).toEqual([expect.objectContaining({ itemId: "CopperIngot", quantity: 500, quality: 3 })]);
    expect(give.mock.calls[1]).toEqual(give.mock.calls[0]);
  });

  it("keeps the next item and quantity prepared while the first give was still running", async () => {
    const gate = deferred<{ ok: boolean; results: unknown[] }>();
    const give = vi.spyOn(playersApi, "giveItems").mockReturnValue(gate.promise as never);
    await openGiveItems();
    await pick(/Copper Ingot/);
    typeQuantity("40");
    fireEvent.click(giveButton());
    await waitFor(() => expect(give).toHaveBeenCalledTimes(1));
    await pick(/Sword/);
    typeQuantity("1");
    gate.resolve({ ok: true, results: [] });
    await waitFor(() => expect(giveButton().disabled).toBe(false));
    expect(tile(/Sword/).className).toMatch(/active/);
    expect(tile(/Copper Ingot/).className).not.toMatch(/active/);
    expect(quantityInput().value).toBe("1");
  });

  it("keeps the values after a failed give so it can be retried", async () => {
    const give = vi.spyOn(playersApi, "giveItems").mockRejectedValue(new Error("server said no"));
    await openGiveItems();
    await pick(/Copper Ingot/);
    typeQuantity("500");
    fireEvent.change(gradeSelect(), { target: { value: "2" } });
    fireEvent.click(giveButton());
    await waitFor(() => expect(give).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(giveButton().disabled).toBe(false));
    expect(quantityInput().value).toBe("500");
    expect(gradeSelect().value).toBe("2");
    expect(tile(/Copper Ingot/).className).toMatch(/active/);
  });

  it("lists deliveries and only retries failed items and the remaining quantity of a partial delivery", async () => {
    const give = vi.spyOn(playersApi, "giveItems")
      .mockResolvedValueOnce({ ok: false, results: [
        { index: 0, ok: true },
        { index: 1, ok: false, item: { itemName: "Sword" }, error: "Inventory full" },
        { index: 2, ok: true, result: { clamped: true, given: 1 } }
      ] })
      .mockResolvedValueOnce({ ok: true, results: [] });
    await openGiveItems();
    await pick(/Copper Ingot/);
    typeQuantity("2");
    fireEvent.click(addButton());
    await pick(/Sword/);
    fireEvent.click(addButton());
    await pick(/Mystery Item/);
    typeQuantity("4");
    fireEvent.click(addButton());

    fireEvent.click(giveButton());
    expect(await screen.findByText(/Granted 2 × Copper Ingot, 1 × Mystery Item/)).toHaveTextContent("Failed to grant Sword");
    await waitFor(() => expect(giveButton()).toBeEnabled());
    fireEvent.click(giveButton());
    await waitFor(() => expect(give).toHaveBeenCalledTimes(2));
    expect(give.mock.calls[1][1]).toEqual([
      expect.objectContaining({ itemId: "Sword", quantity: 1 }),
      expect.objectContaining({ itemId: "Mystery", quantity: 3 })
    ]);
    await waitFor(() => expect(giveButton()).toHaveTextContent("Give Item"));
    expect(giveButton()).toBeDisabled();
  });

  it("asks first above the stack size, names the item and the count, and sends nothing until confirmed", async () => {
    const give = vi.spyOn(playersApi, "giveItems").mockResolvedValue({ ok: true, results: [] });
    const answer = deferred<boolean>();
    const confirmAction = vi.fn<Confirm>().mockReturnValue(answer.promise);
    await openGiveItems("synthetic", confirmAction);
    await pick(/Copper Ingot/);
    typeQuantity("501");
    fireEvent.click(giveButton());
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    const [message, options] = confirmAction.mock.calls[0];
    expect(message).toContain("Copper Ingot");
    expect(message).toContain("501");
    expect(JSON.stringify(options)).toContain("Copper Ingot");
    expect(give).not.toHaveBeenCalled();
    answer.resolve(true);
    await waitFor(() => expect(give).toHaveBeenCalledTimes(1));
    expect(give.mock.calls[0][1]).toEqual([expect.objectContaining({ quantity: 501 })]);
  });

  it("sends nothing and keeps the values when the large amount is declined", async () => {
    const give = vi.spyOn(playersApi, "giveItems").mockResolvedValue({ ok: true, results: [] });
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(false);
    await openGiveItems("synthetic", confirmAction);
    await pick(/Sword/);
    typeQuantity("2");
    fireEvent.click(giveButton());
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    expect(confirmAction.mock.calls[0][0]).toContain("Sword");
    await waitFor(() => expect(giveButton().disabled).toBe(false));
    expect(give).not.toHaveBeenCalled();
    expect(quantityInput().value).toBe("2");
  });

  it("does not ask for an amount at or below the limit, and uses 1000 when the item table has no stack size", async () => {
    const give = vi.spyOn(playersApi, "giveItems").mockResolvedValue({ ok: true, results: [] });
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(true);
    await openGiveItems("synthetic", confirmAction);
    await pick(/Mystery Item/);
    typeQuantity("1000");
    fireEvent.click(giveButton());
    await waitFor(() => expect(give).toHaveBeenCalledTimes(1));
    expect(confirmAction).not.toHaveBeenCalled();
    await waitFor(() => expect(giveButton()).toBeEnabled());
    expect(tile(/Mystery Item/).className).toMatch(/active/);
    typeQuantity("1001");
    fireEvent.click(giveButton());
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    expect(confirmAction.mock.calls[0][0]).toContain("1,001");
  });

  it.each(["0", "-3", "1.5", ""])("does not give or queue quantity %j and shows why", async (value) => {
    const give = vi.spyOn(playersApi, "giveItems").mockResolvedValue({ ok: true, results: [] });
    await openGiveItems();
    await pick(/Copper Ingot/);
    typeQuantity(value);
    expect(giveButton().disabled).toBe(true);
    expect(addButton().disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toMatch(/quantity/i);
    fireEvent.click(giveButton());
    expect(give).not.toHaveBeenCalled();
    expect(quantityInput().value).toBe(value);
  });

  it("gives once when the button is clicked twice while the request is running", async () => {
    const gate = deferred<{ ok: boolean; results: never[] }>();
    const give = vi.spyOn(playersApi, "giveItems").mockReturnValue(gate.promise);
    await openGiveItems();
    await pick(/Copper Ingot/);
    typeQuantity("5");
    fireEvent.click(giveButton());
    fireEvent.click(giveButton());
    await waitFor(() => expect(give).toHaveBeenCalledTimes(1));
    expect(giveButton().disabled).toBe(true);
    gate.resolve({ ok: true, results: [] });
    await waitFor(() => expect(giveButton()).toBeEnabled());
    expect(quantityInput().value).toBe("5");
    expect(give).toHaveBeenCalledTimes(1);
  });

  it("asks only once when the button is clicked twice while the question is open", async () => {
    const give = vi.spyOn(playersApi, "giveItems").mockResolvedValue({ ok: true, results: [] });
    const answer = deferred<boolean>();
    const confirmAction = vi.fn<Confirm>().mockReturnValue(answer.promise);
    await openGiveItems("synthetic", confirmAction);
    await pick(/Copper Ingot/);
    typeQuantity("900");
    fireEvent.click(giveButton());
    fireEvent.click(giveButton());
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    answer.resolve(true);
    await waitFor(() => expect(give).toHaveBeenCalledTimes(1));
  });

  it("clears the form after an item is added to the list, and does not save an invalid edit", async () => {
    await openGiveItems();
    await pick(/Copper Ingot/);
    typeQuantity("40");
    fireEvent.click(addButton());
    await waitFor(() => expect(quantityInput().value).toBe("1"));
    expect(tile(/Copper Ingot/).className).not.toMatch(/active/);
    expect(screen.getByRole("button", { name: "Give Package" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const editQuantity = screen.getAllByRole("spinbutton").find((input) => (input as HTMLInputElement).value === "40") as HTMLInputElement;
    fireEvent.change(editQuantity, { target: { value: "0" } });
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(editQuantity, { target: { value: "45" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByText("45")).toBeTruthy());
  });

  it("clears the selection and the queued list when another player is opened", async () => {
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(true);
    const { rerender } = await openGiveItems("player-one", confirmAction);
    await pick(/Copper Ingot/);
    typeQuantity("40");
    fireEvent.click(addButton());
    await pick(/Sword/);
    typeQuantity("1");
    await waitFor(() => expect(screen.getByRole("button", { name: "Give Package" })).toBeTruthy());
    rerender(adminElement("player-two", confirmAction));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Give Package" })).toBeNull());
    expect(giveButton().textContent).toBe("Give Item");
    expect(tile(/Sword/).className).not.toMatch(/active/);
    expect(quantityInput().value).toBe("1");
  });
});

describe("Augment picker reason", () => {
  const reason = /this item is not in the augment compatibility data/i;

  it("says why a catalog weapon with no augment data has no picker, and says nothing for other items", async () => {
    await openGiveItems();
    await pick(/Sword/);
    expect(await screen.findByText(reason)).toBeTruthy();
    expect(screen.queryByText("Augments")).toBeNull();
    await pick(/Copper Ingot/);
    expect(screen.queryByText(reason)).toBeNull();
    await pick(/Damage Augment/);
    expect(screen.queryByText(reason)).toBeNull();
  });
});

describe("Give Ice amount (issue #435)", () => {
  function iceControls() {
    const row = screen.getByText("Give Ice").closest(".playerAdmin_actionRow") as HTMLElement;
    return { input: row.querySelector("input") as HTMLInputElement, button: Array.from(row.querySelectorAll("button")).find((b) => b.textContent === "Give") as HTMLButtonElement };
  }

  it("goes back to 100 after a successful give and keeps the amount after a failed one", async () => {
    const give = vi.spyOn(playersApi, "giveItemId").mockRejectedValueOnce(new Error("no")).mockResolvedValueOnce({ task: { id: "t1" } } as never);
    render(adminElement("synthetic", vi.fn().mockResolvedValue(true)));
    openSection("Quick Rewards");
    fireEvent.change(iceControls().input, { target: { value: "250" } });
    fireEvent.click(iceControls().button);
    await waitFor(() => expect(give).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(iceControls().button.disabled).toBe(false));
    expect(iceControls().input.value).toBe("250");
    fireEvent.click(iceControls().button);
    await waitFor(() => expect(give).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(iceControls().input.value).toBe("100"));
    expect(give).toHaveBeenLastCalledWith("synthetic", { itemId: "ProcessedIce", quantity: 250 });
  });

  it("asks above one stack of 5000, naming the item and the count, and rejects a fraction", async () => {
    const give = vi.spyOn(playersApi, "giveItemId").mockResolvedValue({ task: { id: "t1" } } as never);
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(false);
    render(adminElement("synthetic", confirmAction));
    openSection("Quick Rewards");
    fireEvent.change(iceControls().input, { target: { value: "5001" } });
    fireEvent.click(iceControls().button);
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    expect(confirmAction.mock.calls[0][0]).toContain("Processed Ice");
    expect(confirmAction.mock.calls[0][0]).toContain("5,001");
    expect(give).not.toHaveBeenCalled();
    fireEvent.change(iceControls().input, { target: { value: "2.5" } });
    expect(iceControls().button.disabled).toBe(true);
  });

  it("keeps an amount typed while the previous grant is pending", async () => {
    const pending = deferred<{ task: { id: string } }>();
    const give = vi.spyOn(playersApi, "giveItemId").mockReturnValue(pending.promise as never);
    render(adminElement("synthetic", vi.fn().mockResolvedValue(true)));
    openSection("Quick Rewards");
    fireEvent.change(iceControls().input, { target: { value: "250" } });
    fireEvent.click(iceControls().button);
    await waitFor(() => expect(give).toHaveBeenCalledWith("synthetic", { itemId: "ProcessedIce", quantity: 250 }));
    fireEvent.change(iceControls().input, { target: { value: "375" } });
    pending.resolve({ task: { id: "t1" } });
    await waitFor(() => expect(iceControls().button.disabled).toBe(false));
    expect(iceControls().input.value).toBe("375");
  });
});

describe("One-off player reward forms (issue #453)", () => {
  function rewardControls(label: string) {
    const row = screen.getByText(label).closest(".playerAdmin_actionRow") as HTMLElement;
    return {
      input: row.querySelector("input") as HTMLInputElement,
      select: row.querySelector("select") as HTMLSelectElement,
      button: Array.from(row.querySelectorAll("button")).find((button) => button.textContent === "Give") as HTMLButtonElement
    };
  }

  it("preserves a failed XP amount for retry and resets it after success", async () => {
    const give = vi.spyOn(playersApi, "addXp")
      .mockRejectedValueOnce(new Error("Try again"))
      .mockResolvedValueOnce({ task: { id: "xp" } } as never);
    render(adminElement("synthetic", vi.fn().mockResolvedValue(true)));
    openSection("Quick Rewards");
    const { input, button } = rewardControls("Give XP");
    fireEvent.change(input, { target: { value: "2500" } });
    fireEvent.click(button);
    await waitFor(() => expect(give).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(input.value).toBe("2500");
    fireEvent.click(button);
    await waitFor(() => expect(input.value).toBe("1000"));
    expect(give).toHaveBeenLastCalledWith("synthetic", 2500);
  });

  it("confirms a signed Solari deduction and keeps the amount after cancellation", async () => {
    const adjust = vi.spyOn(playersApi, "addCurrency").mockResolvedValue({ supported: true });
    const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(adminElement("", confirm));
    openSection("Quick Rewards");
    const { input, button } = rewardControls("Adjust Currency");
    fireEvent.change(input, { target: { value: "-100001343" } });
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent("Subtract");
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeEnabled());
    expect(confirm).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      danger: true, cancelLabel: "Cancel",
      details: expect.arrayContaining([
        expect.objectContaining({ value: "Test Player" }),
        expect.objectContaining({ value: "Solari Credit" }),
        expect.objectContaining({ value: (100001343).toLocaleString() })
      ])
    }));
    expect(adjust).not.toHaveBeenCalled();
    expect(input.value).toBe("-100001343");
    fireEvent.click(button);
    await waitFor(() => expect(input.value).toBe("100"));
    expect(adjust).toHaveBeenCalledTimes(1);
    expect(adjust).toHaveBeenCalledWith("1", { currencyId: 0, amount: -100001343, confirmation: "ADD CURRENCY" });
    expect(button).toHaveTextContent("Give");
  });

  it("blocks wallet changes until fully offline and keeps live XP positive", () => {
    const adjust = vi.spyOn(playersApi, "addCurrency");
    const confirm = vi.fn();
    const { rerender } = render(adminElement("synthetic", confirm));
    openSection("Quick Rewards");
    const xp = rewardControls("Give XP");
    expect(xp.button).toBeEnabled();
    fireEvent.change(xp.input, { target: { value: "-3" } });
    expect(xp.button).toBeDisabled();
    const { input, button } = rewardControls("Adjust Currency");
    for (const status of ["Online", "LoggingOut", "Unknown", ""]) {
      rerender(adminElement("synthetic", confirm, "1", status));
      expect(input).toHaveAttribute("aria-description", "The player must be fully offline.");
      for (const value of ["100", "-50"]) {
        fireEvent.change(input, { target: { value } });
        expect(button).toBeDisabled();
        fireEvent.click(button);
      }
    }
    expect(adjust).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    rerender(adminElement("", confirm));
    expect(button).toBeEnabled();
  });

  it("invalidates an open deduction confirmation when the player logs in", async () => {
    const approval = deferred<boolean>();
    const adjust = vi.spyOn(playersApi, "addCurrency");
    const confirm = vi.fn().mockReturnValue(approval.promise);
    const { rerender } = render(adminElement("", confirm));
    openSection("Quick Rewards");
    const { input, button } = rewardControls("Adjust Currency");
    fireEvent.change(input, { target: { value: "-3" } });
    fireEvent.click(button);
    expect(confirm).toHaveBeenCalledOnce();
    rerender(adminElement("", confirm, "1", "Online"));
    await act(async () => { approval.resolve(true); });
    expect(button).toBeDisabled();
    rerender(adminElement("", confirm));
    await waitFor(() => expect(button).toBeEnabled());
    expect(adjust).not.toHaveBeenCalled();
  });

  it("allows only nonzero signed wallet integers within the API limits", () => {
    render(adminElement("", vi.fn().mockResolvedValue(true)));
    openSection("Quick Rewards");
    const { input, button } = rewardControls("Adjust Currency");
    for (const value of ["", "-", "0", "-0", "1.2", "-2.5", "1e3", "1,000", "--1", "1000000000001", "-1000000000001"]) {
      fireEvent.change(input, { target: { value } });
      expect(button).toBeDisabled();
    }
    for (const value of ["-1", "-1000000000000", "1000000000000", "1"]) {
      fireEvent.change(input, { target: { value } });
      expect(button).toBeEnabled();
    }
  });

  it("discards a stale deduction confirmation when a different character is opened", async () => {
    const approval = deferred<boolean>();
    const adjust = vi.spyOn(playersApi, "addCurrency");
    const confirm = vi.fn().mockReturnValue(approval.promise);
    const { rerender } = render(adminElement("", confirm));
    openSection("Quick Rewards");
    const { input, button } = rewardControls("Adjust Currency");
    fireEvent.change(input, { target: { value: "-3" } });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    rerender(adminElement("", confirm, "2"));
    approval.resolve(true);
    await waitFor(() => expect(button).toBeEnabled());
    expect(input.value).toBe("100");
    expect(adjust).not.toHaveBeenCalled();
  });

  it("keeps the selected wallet and negative amount when a deduction fails", async () => {
    const message = "Currency changes require the player to be fully offline. Wait for logout to finish, then refresh and try again.";
    const adjust = vi.spyOn(playersApi, "addCurrency").mockRejectedValueOnce(new Error(message));
    render(adminElement("", vi.fn().mockResolvedValue(true)));
    openSection("Quick Rewards");
    const { input, select, button } = rewardControls("Adjust Currency");
    fireEvent.change(select, { target: { value: "1" } });
    fireEvent.change(input, { target: { value: "-123" } });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeEnabled());
    expect(adjust).toHaveBeenCalledWith("1", { currencyId: 1, amount: -123, confirmation: "ADD CURRENCY" });
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(select.value).toBe("1");
    expect(input.value).toBe("-123");
  });

  it("resets when currency changes and preserves the next draft during an earlier grant", async () => {
    const pending = deferred<unknown>();
    const give = vi.spyOn(playersApi, "addCurrency").mockReturnValue(pending.promise as never);
    render(adminElement("", vi.fn().mockResolvedValue(true)));
    openSection("Quick Rewards");
    const { input, select, button } = rewardControls("Adjust Currency");
    fireEvent.change(input, { target: { value: "50000" } });
    fireEvent.change(select, { target: { value: "1" } });
    expect(input.value).toBe("100");
    fireEvent.change(input, { target: { value: "125" } });
    fireEvent.click(button);
    expect(button.disabled).toBe(true);
    expect(give).toHaveBeenCalledWith("1", { currencyId: 1, amount: 125, confirmation: "ADD CURRENCY" });
    fireEvent.change(select, { target: { value: "0" } });
    fireEvent.change(input, { target: { value: "4000000000" } });
    pending.resolve({ ok: true });
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(input.value).toBe("4000000000");
    expect(select.value).toBe("0");
  });
});

describe("resource grants", () => {
  it("keeps the grade disabled in a queued resource edit and clears the draft on Add", async () => {
    await openGiveItems();
    await pick(/Salvaged Metal/);
    typeQuantity("25");
    fireEvent.click(addButton());
    expect(quantityInput().value).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const grade = document.querySelector(".playerAdmin_itemsTable tbody select") as HTMLSelectElement;
    expect(grade).toBeDisabled();
    expect(grade.value).toBe("0");
  });

  it.each(["synthetic", ""])("keeps a repeat grant ready across a capacity refusal for player %s", async action => {
    const give = vi.spyOn(playersApi, "giveItems")
      .mockResolvedValueOnce({ ok: true, results: [] })
      .mockRejectedValueOnce(new Error("Not enough backpack volume"))
      .mockResolvedValueOnce({ ok: true, results: [] });
    await openGiveItems(action);
    await pick(/Sword/);
    fireEvent.change(gradeSelect(), { target: { value: "4" } });
    await pick(/Salvaged Metal/);
    expect(gradeSelect()).toBeDisabled();
    expect(gradeSelect().value).toBe("0");
    typeQuantity("1000");
    for (let attempt = 1; attempt <= 3; attempt++) {
      await waitFor(() => expect(giveButton()).toBeEnabled());
      fireEvent.click(giveButton());
      await waitFor(() => expect(give).toHaveBeenCalledTimes(attempt));
      await waitFor(() => expect(giveButton()).toBeEnabled());
      expect(give.mock.calls[attempt - 1][1]).toEqual([expect.objectContaining({ itemId: "ScrapMetal", quantity: 1000, quality: 0 })]);
      expect(quantityInput().value).toBe("1000");
      expect(tile(/Salvaged Metal/).className).toMatch(/active/);
    }
    await pick(/Sword/);
    expect(gradeSelect()).toBeEnabled();
  });
});
