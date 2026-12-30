import { fireEvent, render, screen } from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ItemCatalogCombobox, type CatalogItem } from "./ItemCatalog";

const ROWS = [
  { itemId: "AzuriteOre", id: "AzuriteOre", name: "Azurite Ore" },
  { itemId: "UniqueSword_05", id: "UniqueSword_05", name: "Karpov 38" }
];

vi.mock("../../api/admin", () => ({
  adminApi: { itemCatalog: vi.fn(async () => ({ rows: ROWS })) }
}));

const input = () => screen.getByRole("combobox", { name: "Item" }) as HTMLInputElement;

function Harness({ initial = null, typeOnMount }: { initial?: CatalogItem | null; typeOnMount?: string }) {
  const [value, setValue] = useState<CatalogItem | null>(initial);
  // Layout effects run before the combobox's own mount effects, so this is
  // the earliest an operator could type.
  useLayoutEffect(() => {
    if (typeOnMount) fireEvent.change(input(), { target: { value: typeOnMount } });
  }, []);
  return <>
    <ItemCatalogCombobox value={value} onChange={setValue} ariaLabel="Item" />
    <output>{value?.id ?? "none"}</output>
    <button onClick={() => setValue(null)}>Clear</button>
    <button onClick={() => setValue(ROWS[0])}>Choose Azurite</button>
  </>;
}

const chosen = () => screen.getByRole("status").textContent;

describe("ItemCatalogCombobox", () => {
  it("keeps text typed before its mount effects run, so Enter picks the searched item", async () => {
    render(<Harness typeOnMount="uniquesword_05" />);
    await screen.findByRole("option", { name: /Karpov 38/ });
    expect(input().value).toBe("uniquesword_05");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(chosen()).toBe("UniqueSword_05");
  });

  it("keeps text typed over an initial selection before its mount effects run", () => {
    render(<Harness initial={ROWS[0]} typeOnMount="karp" />);
    expect(input().value).toBe("karp");
    expect(chosen()).toBe("none");
  });

  it("follows a selection set or cleared by the parent", () => {
    render(<Harness initial={ROWS[1]} />);
    expect(input().value).toBe("Karpov 38");
    fireEvent.click(screen.getByRole("button", { name: "Choose Azurite" }));
    expect(input().value).toBe("Azurite Ore");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(input().value).toBe("");
  });

  it("clears the selection but keeps the text when the operator edits it", () => {
    render(<Harness initial={ROWS[1]} />);
    fireEvent.change(input(), { target: { value: "Karpov 3" } });
    expect(chosen()).toBe("none");
    expect(input().value).toBe("Karpov 3");
  });
});
