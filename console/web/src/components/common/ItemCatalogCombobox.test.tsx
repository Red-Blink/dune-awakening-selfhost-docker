import { useLayoutEffect, useState } from "react";
import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ItemCatalogCombobox, type CatalogItem } from "./ItemCatalog";

vi.mock("../../api/admin", () => ({
  adminApi: {
    itemCatalog: async () => ({ rows: [
      { id: "AzuriteOre", name: "AzuriteOre" },
      { id: "UniqueSword_05", name: "Karpov 38" }
    ] })
  }
}));

it("keeps an item ID typed as soon as the input mounts and submits the filtered option on Enter", async () => {
  const picked = vi.fn();
  function Picker() {
    const [value, setValue] = useState<CatalogItem | null>(null);
    useLayoutEffect(() => {
      // Type between the input becoming available and passive effects running.
      const input = screen.getByRole("combobox");
      input.dispatchEvent(createEvent.change(input, { target: { value: "uniquesword_05" } }));
    }, []);
    return <ItemCatalogCombobox ariaLabel="Item to give" value={value} onChange={item => { setValue(item); picked(item); }} />;
  }
  render(<Picker />);
  const input = screen.getByRole("combobox");
  await screen.findByRole("option", { name: /Karpov 38/ });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(picked).toHaveBeenCalledWith(expect.objectContaining({ id: "UniqueSword_05" }));
  expect(input).toHaveValue("Karpov 38");
  fireEvent.change(input, { target: { value: "azu" } });
  expect(picked).toHaveBeenLastCalledWith(null);
  expect(input).toHaveValue("azu");
  expect(screen.queryByRole("option", { name: /Karpov 38/ })).toBeNull();
});

it("reflects external selection and reset without leaving a previous query behind", async () => {
  const picker = (value: CatalogItem | null) => <ItemCatalogCombobox ariaLabel="Item to give" value={value} onChange={() => {}} />;
  const { rerender } = render(picker(null));
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "azu" } });
  await screen.findByRole("option", { name: /AzuriteOre/ });
  rerender(picker({ id: "UniqueSword_05", name: "Karpov 38" }));
  expect(input).toHaveValue("Karpov 38");
  rerender(picker(null));
  expect(input).toHaveValue("");
});
