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

it("gives credit only to offline players and keeps the ones who are still online", async () => {
  const add = vi.spyOn(playersApi, "addCurrency").mockResolvedValue({ supported: true });
  render(<GiveDialog players={[{ id: "101", actionId: "Aster#101", name: "Aster Vale", online: true, note: "" }, { id: "105", actionId: "", name: "Rook Ashford", online: false, note: "" }]} confirmAction={vi.fn()} onDone={vi.fn()} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("tab", { name: "Currency" }));
  expect(screen.getByText(/The player must be offline/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Give to 2 Players" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Aster Vale: The player must be offline.");
  expect(add).toHaveBeenCalledTimes(1);
  expect(add).toHaveBeenCalledWith("105", expect.objectContaining({ currencyId: 0 }));
  expect(screen.getByRole("button", { name: "Give to Aster Vale" })).toBeInTheDocument();
});
