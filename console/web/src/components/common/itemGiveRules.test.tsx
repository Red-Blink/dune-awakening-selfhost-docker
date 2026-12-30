import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmDialog, type ConfirmDialogRequest } from "./ConfirmDialog";
import {
  MAX_GIVE_QUANTITY,
  UNKNOWN_STACK_CONFIRM_ABOVE,
  confirmLargeQuantities,
  itemDefaultGrade,
  itemDefaultQuantity,
  itemStackSize,
  largeQuantityEntries,
  parseGiveQuantity,
  quantityConfirmThreshold,
  quantityNeedsConfirm,
  type GiveConfirm
} from "./itemGiveRules";

describe("item defaults", () => {
  it("starts every item at quantity 1 and its own minimum grade", () => {
    expect(itemDefaultQuantity()).toBe("1");
    expect(itemDefaultGrade(null)).toBe("0");
    expect(itemDefaultGrade({ id: "Weapon_Sword", source: "Weapons", category: "weapons" })).toBe("0");
    // An augment cannot be grade 0, so its default is its minimum.
    expect(itemDefaultGrade({ id: "T3_Augment_Dmg", source: "Augments", category: "augments" })).toBe("1");
  });
});

describe("itemStackSize and the confirmation threshold", () => {
  it("uses the item table stack size when it is a positive whole number", () => {
    expect(itemStackSize({ stackSize: 500 })).toBe(500);
    expect(quantityConfirmThreshold({ stackSize: 500 })).toBe(500);
  });

  it("treats stack size 1 as a non-stackable item", () => {
    expect(quantityConfirmThreshold({ stackSize: 1 })).toBe(1);
  });

  it.each([0, -5, 2.5, "50", null, undefined, Number.NaN])("ignores an unusable stack size (%s) and falls back to the unknown-stack rule", (stackSize) => {
    expect(itemStackSize({ stackSize })).toBeNull();
    expect(quantityConfirmThreshold({ stackSize })).toBe(UNKNOWN_STACK_CONFIRM_ABOVE);
  });

  it("falls back to the unknown-stack rule when there is no item", () => {
    expect(quantityConfirmThreshold(null)).toBe(1000);
  });
});

describe("quantityNeedsConfirm boundaries", () => {
  it("asks only above the stack size", () => {
    expect(quantityNeedsConfirm({ stackSize: 500 }, 500)).toBe(false);
    expect(quantityNeedsConfirm({ stackSize: 500 }, 501)).toBe(true);
  });

  it("asks for any quantity above 1 on a non-stackable item", () => {
    expect(quantityNeedsConfirm({ stackSize: 1 }, 1)).toBe(false);
    expect(quantityNeedsConfirm({ stackSize: 1 }, 2)).toBe(true);
  });

  it("asks only above 1000 when the item table has no stack size", () => {
    expect(quantityNeedsConfirm({}, 1000)).toBe(false);
    expect(quantityNeedsConfirm({}, 1001)).toBe(true);
  });
});

describe("parseGiveQuantity", () => {
  it.each(["1", "25", " 7 ", String(MAX_GIVE_QUANTITY)])("accepts the whole number %j exactly as typed", (text) => {
    expect(parseGiveQuantity(text)).toEqual({ ok: true, value: Number(text.trim()) });
  });

  it.each(["", "   ", "0", "-1", "-20", "1.5", "2.0", "1e3", "abc", "12abc", "0x10", String(MAX_GIVE_QUANTITY + 1)])("rejects %j instead of changing it", (text) => {
    const result = parseGiveQuantity(text);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message.length).toBeGreaterThan(0);
  });
});

describe("largeQuantityEntries", () => {
  it("keeps only the entries above their own threshold", () => {
    const entries = [
      { name: "Copper Ingot", quantity: 500, stackSize: 500 },
      { name: "Sword", quantity: 2, stackSize: 1 },
      { name: "Mystery", quantity: 1001 }
    ];
    expect(largeQuantityEntries(entries).map((entry) => entry.name)).toEqual(["Sword", "Mystery"]);
  });
});

describe("confirmLargeQuantities", () => {
  it("does not ask and agrees when nothing is above its threshold", async () => {
    const confirm = vi.fn<GiveConfirm>();
    await expect(confirmLargeQuantities(confirm, [{ name: "Copper Ingot", quantity: 500, stackSize: 500 }])).resolves.toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("names the item and the count when a quantity is above its threshold", async () => {
    const confirm = vi.fn<GiveConfirm>().mockResolvedValue(true);
    await expect(confirmLargeQuantities(confirm, [{ name: "Sword", quantity: 500, stackSize: 1 }])).resolves.toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
    const [message, options] = confirm.mock.calls[0];
    expect(message).toContain("Sword");
    expect(message).toContain("500");
    expect(options?.danger).toBe(true);
    expect(options?.details?.[0].label).toBe("Sword");
    expect(options?.details?.[0].value).toContain("500");
  });

  it("returns false when the user says no", async () => {
    const confirm = vi.fn<GiveConfirm>().mockResolvedValue(false);
    await expect(confirmLargeQuantities(confirm, [{ name: "Sword", quantity: 500, stackSize: 1 }])).resolves.toBe(false);
  });

  it("lists every large entry once and leaves the small ones out", async () => {
    const confirm = vi.fn<GiveConfirm>().mockResolvedValue(true);
    await confirmLargeQuantities(confirm, [
      { name: "Sword", quantity: 5, stackSize: 1 },
      { name: "Copper Ingot", quantity: 10, stackSize: 500 },
      { name: "Mystery", quantity: 5000 }
    ]);
    const labels = (confirm.mock.calls[0][1]?.details || []).map((detail) => detail.label);
    expect(labels).toEqual(["Sword", "Mystery"]);
  });

  it("opens the shared ConfirmDialog and sends nothing until the user agrees", async () => {
    const asked = { current: null as Promise<boolean> | null };
    function Harness() {
      const [request, setRequest] = useState<ConfirmDialogRequest | null>(null);
      const confirm: GiveConfirm = (message, options = {}) => new Promise<boolean>((resolve) => {
        setRequest({
          title: options.title || "Continue?",
          message,
          confirmLabel: options.confirmLabel || "Yes",
          cancelLabel: options.cancelLabel || "No",
          danger: options.danger ?? false,
          details: options.details,
          resolve: (outcome) => resolve(outcome === "confirm")
        });
      });
      return <>
        <button onClick={() => { asked.current = confirmLargeQuantities(confirm, [{ name: "Copper Ingot", quantity: 1500, stackSize: 500 }]); }}>go</button>
        <ConfirmDialog request={request} onClose={(outcome) => { request?.resolve(outcome); setRequest(null); }} />
      </>;
    }
    render(<Harness />);
    fireEvent.click(screen.getByText("go"));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(screen.getByText("Confirm Large Quantity")).toBeTruthy();
    expect(screen.getAllByText(/Copper Ingot/).length).toBeGreaterThan(0);
    expect(screen.getByText(/1,500/, { selector: "dd" })).toBeTruthy();
    let settled: boolean | null = null;
    void asked.current!.then((value) => { settled = value; });
    await Promise.resolve();
    expect(settled).toBeNull();
    // Held with a pointer; without one the button asks once more.
    fireEvent.click(screen.getByText("Give Anyway"));
    expect(settled).toBeNull();
    fireEvent.click(screen.getByText("Click Again to Confirm"));
    await expect(asked.current!).resolves.toBe(true);
  });
});
