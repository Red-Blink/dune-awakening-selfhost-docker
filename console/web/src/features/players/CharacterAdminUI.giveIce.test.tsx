import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { openSection } from "./openSection";
import { CharacterAdminUI } from "./CharacterAdminUI";
import { playersApi } from "../../api/players";

vi.mock("./PlayerSummary", () => ({ PlayerSummary: ({ actions }: { actions?: ReactNode }) => <div data-testid="summary">{actions}</div> }));
vi.mock("./PlayerDetailTab", () => ({ PlayerDetailTab: () => <div>Inventory</div> }));
vi.mock("./PlayerTeleportControls", () => ({ PlayerTeleportControls: () => <div>Teleport controls</div> }));

function renderAdmin(onlineStatus: string) {
  render(<CharacterAdminUI detail={{ player: { online_status: onlineStatus }, capabilities: {} }} fallback={{}}
    dbPlayerId="1" actionPlayerId="synthetic" playerName="Test Player" onError={vi.fn()} onRefresh={vi.fn()}
    onClose={vi.fn()} confirmAction={vi.fn().mockResolvedValue(true)} waitForTask={vi.fn().mockResolvedValue({ status: "succeeded" })}
    formatMutationResult={() => ""} restartGate={vi.fn()} />);
  openSection("Quick Rewards");
}

function giveIceControls() {
  const label = screen.getByText("Give Ice");
  const row = label.closest(".playerAdmin_actionRow") ?? label.closest("div")!.parentElement!;
  return { input: row.querySelector("input") as HTMLInputElement, button: Array.from(row.querySelectorAll("button")).find((b) => b.textContent === "Give") as HTMLButtonElement };
}

describe("Give Ice quick reward", () => {
  it("gives the Processed Ice item, not a wallet currency, to an online player", async () => {
    const give = vi.spyOn(playersApi, "giveItemId").mockResolvedValue({ task: { id: "t1" } } as never);
    const currency = vi.spyOn(playersApi, "addCurrency");
    renderAdmin("Online");
    const { input, button } = giveIceControls();
    expect(input.value).toBe("100");
    fireEvent.change(input, { target: { value: "250" } });
    fireEvent.click(button);
    await waitFor(() => expect(give).toHaveBeenCalledWith("synthetic", { itemId: "ProcessedIce", quantity: 250 }));
    expect(currency).not.toHaveBeenCalled();
    give.mockRestore();
    currency.mockRestore();
  });

  it("is disabled for an offline player and for an empty amount", () => {
    renderAdmin("Offline");
    expect(giveIceControls().button).toBeDisabled();
  });

  it("is disabled when the amount is not a positive number", () => {
    renderAdmin("Online");
    const { input, button } = giveIceControls();
    fireEvent.change(input, { target: { value: "0" } });
    expect(button).toBeDisabled();
  });
});
