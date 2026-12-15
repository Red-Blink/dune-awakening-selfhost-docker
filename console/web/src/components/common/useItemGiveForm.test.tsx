import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { CatalogItem } from "./ItemCatalog";
import { useItemGiveForm } from "./useItemGiveForm";

const ingot: CatalogItem = { id: "CopperIngot", itemId: "CopperIngot", name: "Copper Ingot", category: "resource", source: "Resources", stackSize: 500 };
const sword: CatalogItem = { id: "Sword", itemId: "Sword", name: "Sword", category: "weapons", source: "Weapons", stackSize: 1 };
const augment: CatalogItem = { id: "T3_Augment_Dmg", itemId: "T3_Augment_Dmg", name: "Damage Augment", category: "augments", source: "Augments" };

function deferred() {
  let resolve!: (value: boolean) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<boolean>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe("useItemGiveForm", () => {
  it("starts at quantity 1, grade 0, no item", () => {
    const { result } = renderHook(() => useItemGiveForm());
    expect(result.current.item).toBeNull();
    expect(result.current.quantity).toBe("1");
    expect(result.current.grade).toBe("0");
    expect(result.current.quantityValue).toBe(1);
    expect(result.current.needsConfirm).toBe(false);
  });

  it("can retain a successful grant while still resetting on an explicit clear", async () => {
    const { result } = renderHook(() => useItemGiveForm({ resetOnSuccess: false }));
    act(() => result.current.setItem(ingot));
    act(() => { result.current.setQuantity("42"); result.current.setGrade("2"); });
    await act(async () => { await result.current.submit(async () => true); });
    expect(result.current).toMatchObject({ item: ingot, quantity: "42", grade: "2", submitting: false });
    act(() => result.current.reset());
    expect(result.current).toMatchObject({ item: null, quantity: "1", grade: "0" });
  });

  it("picking another item gives the new item its own defaults, never the old quantity or grade", () => {
    const { result } = renderHook(() => useItemGiveForm());
    act(() => result.current.setItem(ingot));
    act(() => { result.current.setQuantity("500"); result.current.setGrade("3"); });
    expect(result.current.quantity).toBe("500");
    act(() => result.current.setItem(sword));
    expect(result.current.item).toBe(sword);
    expect(result.current.quantity).toBe("1");
    expect(result.current.grade).toBe("0");
    expect(result.current.needsConfirm).toBe(false);
  });

  it("starts an augment at its minimum grade", () => {
    const { result } = renderHook(() => useItemGiveForm());
    act(() => result.current.setItem(augment));
    expect(result.current.grade).toBe("1");
  });

  it("clearing the selection also resets quantity and grade", () => {
    const { result } = renderHook(() => useItemGiveForm());
    act(() => result.current.setItem(ingot));
    act(() => { result.current.setQuantity("77"); result.current.setGrade("2"); });
    act(() => result.current.setItem(null));
    expect(result.current.item).toBeNull();
    expect(result.current.quantity).toBe("1");
    expect(result.current.grade).toBe("0");
  });

  it("uses the given default quantity for every reset", () => {
    const { result } = renderHook(() => useItemGiveForm({ defaultQuantity: "100" }));
    expect(result.current.quantity).toBe("100");
    act(() => result.current.setItem(ingot));
    act(() => result.current.setQuantity("5"));
    act(() => result.current.reset());
    expect(result.current.quantity).toBe("100");
  });

  it("goes back to the defaults after a successful submit", async () => {
    const { result } = renderHook(() => useItemGiveForm());
    act(() => result.current.setItem(ingot));
    act(() => { result.current.setQuantity("500"); result.current.setGrade("4"); });
    let outcome = false;
    await act(async () => { outcome = await result.current.submit(async () => true); });
    expect(outcome).toBe(true);
    expect(result.current.item).toBeNull();
    expect(result.current.quantity).toBe("1");
    expect(result.current.grade).toBe("0");
  });

  it("keeps every value after a failed submit so it can be retried", async () => {
    const { result } = renderHook(() => useItemGiveForm());
    act(() => result.current.setItem(ingot));
    act(() => { result.current.setQuantity("500"); result.current.setGrade("4"); });
    let outcome = true;
    await act(async () => { outcome = await result.current.submit(async () => false); });
    expect(outcome).toBe(false);
    expect(result.current.item).toBe(ingot);
    expect(result.current.quantity).toBe("500");
    expect(result.current.grade).toBe("4");
  });

  it("keeps every value when the request throws, and can submit again afterwards", async () => {
    const { result } = renderHook(() => useItemGiveForm());
    act(() => result.current.setItem(ingot));
    act(() => result.current.setQuantity("42"));
    await act(async () => {
      await expect(result.current.submit(async () => { throw new Error("server said no"); })).rejects.toThrow("server said no");
    });
    expect(result.current.quantity).toBe("42");
    expect(result.current.submitting).toBe(false);
    let outcome = false;
    await act(async () => { outcome = await result.current.submit(async () => true); });
    expect(outcome).toBe(true);
  });

  it("does not run a second submit while one is still running", async () => {
    const { result } = renderHook(() => useItemGiveForm());
    act(() => result.current.setItem(ingot));
    const gate = deferred();
    let runs = 0;
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    await act(async () => {
      first = result.current.submit(() => { runs += 1; return gate.promise; });
      second = result.current.submit(() => { runs += 1; return Promise.resolve(true); });
      await Promise.resolve();
    });
    expect(result.current.submitting).toBe(true);
    await expect(second).resolves.toBe(false);
    expect(runs).toBe(1);
    await act(async () => { gate.resolve(true); await first; });
    expect(result.current.submitting).toBe(false);
    expect(result.current.item).toBeNull();
  });

  describe("quantity validation", () => {
    it.each(["0", "-3", "1.5", "abc", ""])("reports %j as an error and gives no value", (text) => {
      const { result } = renderHook(() => useItemGiveForm());
      act(() => result.current.setItem(ingot));
      act(() => result.current.setQuantity(text));
      expect(result.current.quantityValue).toBeNull();
      expect(result.current.quantityError).not.toBe("");
      expect(result.current.needsConfirm).toBe(false);
    });

    it("never rewrites what was typed", () => {
      const { result } = renderHook(() => useItemGiveForm());
      act(() => result.current.setItem(ingot));
      act(() => result.current.setQuantity("0"));
      expect(result.current.quantity).toBe("0");
    });
  });

  describe("needsConfirm", () => {
    it("turns on above the stack size and off at or below it", () => {
      const { result } = renderHook(() => useItemGiveForm());
      act(() => result.current.setItem(ingot));
      act(() => result.current.setQuantity("500"));
      expect(result.current.needsConfirm).toBe(false);
      act(() => result.current.setQuantity("501"));
      expect(result.current.needsConfirm).toBe(true);
    });

    it("asks for any quantity above 1 on a non-stackable item", () => {
      const { result } = renderHook(() => useItemGiveForm());
      act(() => result.current.setItem(sword));
      act(() => result.current.setQuantity("2"));
      expect(result.current.needsConfirm).toBe(true);
    });

    it("uses 1000 when the item table has no stack size", () => {
      const { result } = renderHook(() => useItemGiveForm());
      act(() => result.current.setItem(augment));
      act(() => result.current.setQuantity("1000"));
      expect(result.current.needsConfirm).toBe(false);
      act(() => result.current.setQuantity("1001"));
      expect(result.current.needsConfirm).toBe(true);
    });
  });

  describe("a draft that changes while a request is running (Copilot review of #1593)", () => {
    it("keeps the next item and quantity the user prepared while the request was pending", async () => {
      const { result } = renderHook(() => useItemGiveForm());
      act(() => result.current.setItem(ingot));
      act(() => result.current.setQuantity("40"));
      const gate = deferred();
      let outcome!: Promise<boolean>;
      act(() => { outcome = result.current.submit(() => gate.promise); });
      act(() => result.current.setItem(sword));
      act(() => result.current.setQuantity("3"));
      await act(async () => { gate.resolve(true); await outcome; });
      await expect(outcome).resolves.toBe(true);
      expect(result.current.item).toBe(sword);
      expect(result.current.quantity).toBe("3");
    });

    it("tells the run whether the draft is still the one it started with", async () => {
      const { result } = renderHook(() => useItemGiveForm());
      act(() => result.current.setItem(ingot));
      const gate = deferred();
      const seen: boolean[] = [];
      let outcome!: Promise<boolean>;
      act(() => {
        outcome = result.current.submit(async (isCurrent) => {
          seen.push(isCurrent());
          const ok = await gate.promise;
          seen.push(isCurrent());
          return ok;
        });
      });
      act(() => result.current.setQuantity("7"));
      await act(async () => { gate.resolve(true); await outcome; });
      expect(seen).toEqual([true, false]);
    });

    it("still resets when nothing was touched while the request ran", async () => {
      const { result } = renderHook(() => useItemGiveForm());
      act(() => result.current.setItem(ingot));
      act(() => result.current.setQuantity("40"));
      const gate = deferred();
      let outcome!: Promise<boolean>;
      act(() => { outcome = result.current.submit(() => gate.promise); });
      await act(async () => { gate.resolve(true); await outcome; });
      expect(result.current.item).toBeNull();
      expect(result.current.quantity).toBe("1");
    });
  });
});
