import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminApi } from "../../api/admin";
import { playersApi } from "../../api/players";
import { CharacterAdminUI } from "./CharacterAdminUI";

vi.mock("../../api/admin", () => ({
  adminApi: {
    itemCatalog: vi.fn()
  }
}));

vi.mock("../../api/players", () => ({
  playersApi: {
    inventory: vi.fn(),
    previewInventoryRepair: vi.fn(),
    repairItems: vi.fn(),
    characterRecovery: vi.fn(),
    recoverDeletedCharacter: vi.fn()
  }
}));

vi.mock("./PlayerSummary", () => ({ PlayerSummary: () => <div>Summary</div> }));
vi.mock("./PlayerDetailTab", () => ({ PlayerDetailTab: () => <div>Inventory</div> }));
vi.mock("./PlayerFactionAssignment", () => ({ PlayerFactionAssignment: () => <div>Faction</div> }));

const recovery = {
  ok: true,
  online: false,
  active: { characterStateId: "60", characterName: "TempDrew", pawnId: "4832", itemCount: 26, transferCount: 0 },
  candidates: [{
    characterStateId: "57",
    characterName: "Drew",
    lastAvatarActivity: "2026-08-17T17:45:22Z",
    lastLoginTime: "2026-08-22T22:06:06Z",
    deletedAt: "2026-08-22T22:06:07Z",
    controllerId: "3764",
    pawnId: "3818",
    playerStateActorId: "3789",
    map: "HaggaBasin",
    partitionId: "1",
    sietch: "Abbir",
    inventoryCount: 14,
    itemCount: 50,
    transferCount: 5,
    removalReason: "new char in fls",
    removalEventTime: "2026-08-22T22:06:07Z",
    replacementDetected: true,
    recoverable: true
  }],
  suggestedCandidateId: "57",
  canRecover: true,
  message: "1 recoverable deleted character state was found."
};

describe("CharacterAdminUI repairs and deleted-character recovery", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(adminApi.itemCatalog).mockResolvedValue({ rows: [] });
    vi.mocked(playersApi.inventory).mockResolvedValue({} as Awaited<ReturnType<typeof playersApi.inventory>>);
    vi.mocked(playersApi.characterRecovery).mockResolvedValue(recovery);
    vi.mocked(playersApi.recoverDeletedCharacter).mockResolvedValue({
      supported: true,
      backupCreated: true,
      result: { message: "Drew's saved character data was recovered with 50 items." }
    });
  });

  const preview = { previewId: "one-player", stacks: 2, grades: 2, durability: 1,
    items: [{ id: "CopperBar", name: "Copper Ingot", stacks: 2, grades: 2, durability: 1 }] };
  function openRepair(status = "Offline", approve = true) {
    const confirmAction = vi.fn().mockResolvedValue(approve);
    vi.mocked(playersApi.previewInventoryRepair).mockResolvedValue(preview);
    vi.mocked(playersApi.repairItems).mockResolvedValue({ result: preview, backupCreated: true });
    render(<CharacterAdminUI
      detail={{ player: { actual_online_status: status }, capabilities: {} }}
      fallback={{}}
      dbPlayerId="4832"
      actionPlayerId="synthetic"
      playerName="Test Player"
      onError={vi.fn()}
      onRefresh={vi.fn()}
      onClose={vi.fn()}
      confirmAction={confirmAction}
      waitForTask={vi.fn()}
      formatMutationResult={() => "Action completed."}
      restartGate={vi.fn().mockResolvedValue("immediate")}
    />);
    fireEvent.click(screen.getByRole("button", { name: "Admin" }));
    const button = screen.getByRole("button", { name: "Repair Items" });
    expect(button.closest(".playerAdmin_repairSection")).toBeInTheDocument();
    expect(playersApi.previewInventoryRepair).not.toHaveBeenCalled();
    return { button, confirmAction };
  }

  it("previews and confirms item repairs for the selected character and refreshes the inventory", async () => {
    const { button, confirmAction } = openRepair();
    fireEvent.click(button);
    await screen.findByText("Backup created. Items repaired.");
    expect(playersApi.previewInventoryRepair).toHaveBeenCalledWith("4832");
    expect(confirmAction).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      confirmLabel: "Back Up and Repair",
      details: expect.arrayContaining([
        expect.objectContaining({ label: "Player", value: "Test Player" }),
        { label: "Items", value: "Copper Ingot" },
        { label: "Grades to Clear", value: "2" }
      ])
    }));
    expect(playersApi.repairItems).toHaveBeenCalledWith("4832", "one-player");
    expect(playersApi.inventory).toHaveBeenCalledWith("4832");
  });

  it.each(["Online", "Unknown", ""])("disables item repair with status %s", status => {
    expect(openRepair(status).button).toBeDisabled();
  });

  it("does not ask for a backup when there are no bad items", async () => {
    const { button, confirmAction } = openRepair();
    vi.mocked(playersApi.previewInventoryRepair).mockResolvedValue({ ...preview, stacks: 0, grades: 0, durability: 0, items: [] });
    fireEvent.click(button);
    await screen.findByText("No items need repair.");
    expect(confirmAction).not.toHaveBeenCalled();
    expect(playersApi.repairItems).not.toHaveBeenCalled();
  });

  it("allows canceling the preview without changing any item", async () => {
    const { button, confirmAction } = openRepair("Offline", false);
    fireEvent.click(button);
    await waitFor(() => expect(confirmAction).toHaveBeenCalledOnce());
    expect(playersApi.repairItems).not.toHaveBeenCalled();
    expect(button).toBeEnabled();
  });

  it("shows changed inventory errors and requires a new check", async () => {
    const { button } = openRepair();
    vi.mocked(playersApi.repairItems).mockRejectedValueOnce(new Error("Inventory changed."));
    fireEvent.click(button);
    await screen.findByText("Inventory changed.");
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await screen.findByText("Backup created. Items repaired.");
    expect(playersApi.previewInventoryRepair).toHaveBeenCalledTimes(2);
  });

  it("asks the player to close the game before login-queue repair", async () => {
    const confirmAction = vi.fn().mockResolvedValue(false);
    render(<CharacterAdminUI
      detail={{ player: { actual_online_status: "Offline" }, capabilities: {} }}
      fallback={{}}
      dbPlayerId="4832"
      actionPlayerId="synthetic"
      playerName="Test Player"
      onError={vi.fn()}
      onRefresh={vi.fn()}
      onClose={vi.fn()}
      confirmAction={confirmAction}
      waitForTask={vi.fn()}
      formatMutationResult={() => "Action completed."}
      restartGate={vi.fn().mockResolvedValue("immediate")}
    />);
    fireEvent.click(screen.getByRole("button", { name: "Admin" }));
    fireEvent.click(screen.getByRole("button", { name: "Repair Login Queue" }));
    await waitFor(() => expect(confirmAction).toHaveBeenCalledWith(
      expect.stringContaining("close the game first. Active queues will not be deleted."),
      expect.objectContaining({ title: "Repair Login Queue" })
    ));
  });

  it("shows the retained character details and sends the guarded recovery request", async () => {
    const confirmAction = vi.fn().mockResolvedValue(true);
    render(<CharacterAdminUI
      detail={{ player: { actual_online_status: "Offline" }, capabilities: {} }}
      fallback={{}}
      dbPlayerId="4832"
      actionPlayerId="D76346BB09789D7E"
      playerName="TempDrew"
      onError={vi.fn()}
      onRefresh={vi.fn()}
      onClose={vi.fn()}
      confirmAction={confirmAction}
      waitForTask={vi.fn()}
      formatMutationResult={(result) => String((result as { message?: string })?.message || "Action completed.")}
      restartGate={vi.fn().mockResolvedValue("immediate")}
    />);

    fireEvent.click(screen.getByRole("button", { name: "Admin" }));
    expect(await screen.findByRole("option", { name: /Drew · 50 Items/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Recover Character" }));

    await waitFor(() => expect(playersApi.recoverDeletedCharacter).toHaveBeenCalledWith("4832", "57", "RECOVER DELETED CHARACTER"));
    expect(confirmAction).toHaveBeenCalledWith(expect.stringContaining("current Funcom character name remains TempDrew"), expect.objectContaining({
      title: "Recover Deleted Character",
      confirmLabel: "Recover Character",
      danger: true
    }));
  });
});
