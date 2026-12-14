import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { vehiclesApi } from "../../api/vehicles";
import { VehiclePsuAugmentEditor } from "./VehiclePsuAugmentEditor";

vi.mock("../../api/vehicles", () => ({ vehiclesApi: { updatePsuAugments: vi.fn() } }));

it("shows the map impact, keeps a rejected augment draft, and sends the loaded baseline on retry", async () => {
  const saved = vi.fn();
  const update = vi.mocked(vehiclesApi.updatePsuAugments);
  update.mockRejectedValueOnce(new Error("The owner must log out."))
    .mockResolvedValueOnce({ supported: true, result: { changed: true } });
  render(<VehiclePsuAugmentEditor vehicleId="100" module={{
    id: "200", name: "Coldstart Buggy Generator Mk6", templateId: "BuggyGenerator_PolarCap_6_Unique",
    condition: 42, maxCondition: 55, conditionPercent: 76,
    augments: [{ id: "T6_Augment_Vehicle_InventorySlots1", name: "Freightmaster Cargo Rack" }]
  }} onSaved={saved} />);

  fireEvent.click(screen.getByRole("button", { name: "Edit Augments" }));
  expect(screen.getByText(/disconnecting everyone on that map/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Freightmaster Cargo Rack/ }));
  const hardcase = screen.getByRole("checkbox", { name: /Hardcase Plating/ });
  fireEvent.click(hardcase);
  fireEvent.change(screen.getByRole("combobox", { name: "Grade for New Augments" }), { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Augments" }));
  expect(screen.getByRole("button", { name: "Saving Augments…" })).toBeDisabled();
  expect(await screen.findByRole("alert")).toHaveTextContent("The owner must log out.");
  expect(hardcase).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Save Augments" }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(screen.getByRole("status")).toHaveTextContent("Vehicle augments saved.");
  expect(update).toHaveBeenLastCalledWith("100", "200",
    ["T6_Augment_Vehicle_InventorySlots1", "T6_Augment_Vehicle_Armor1"],
    ["T6_Augment_Vehicle_InventorySlots1"], 3);
});
