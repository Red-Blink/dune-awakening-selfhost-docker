import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { playersApi } from "../../api/players";
import { GiveDialog } from "./GiveDialog";

vi.mock("../../components/common/ItemTiles", () => ({ ItemTiles: () => null }));

it("does not send the water packs again when only the containers failed", async () => {
  const done = { task: { id: "t", status: "succeeded" } } as never;
  const packs = vi.spyOn(playersApi, "giveItemId").mockResolvedValue(done);
  const fill = vi.spyOn(playersApi, "refillWater").mockRejectedValueOnce(new Error("Timed out")).mockResolvedValue(done);
  const onClose = vi.fn();
  render(<GiveDialog players={[{ id: "101", actionId: "Aster#101", name: "Aster Vale", online: true, note: "" }]} confirmAction={vi.fn()} onDone={vi.fn()} onClose={onClose} />);
  fireEvent.click(screen.getByRole("tab", { name: "Water" }));
  fireEvent.click(screen.getByRole("button", { name: "Give to Aster Vale" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Timed out");
  fireEvent.click(screen.getByRole("button", { name: "Give to Aster Vale" }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(packs).toHaveBeenCalledTimes(1);
  expect(fill).toHaveBeenCalledTimes(2);
});
