import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { openSection } from "./openSection";
import { CharacterAdminUI } from "./CharacterAdminUI";
import { playersApi } from "../../api/players";

vi.mock("./PlayerSummary", () => ({ PlayerSummary: () => <div>Summary</div> }));
vi.mock("./PlayerDetailTab", () => ({ PlayerDetailTab: () => <div>Inventory</div> }));
vi.mock("./PlayerTeleportControls", () => ({ PlayerTeleportControls: () => <div>Teleport controls</div> }));

function renderAdmin(onlineStatus: string, confirmAction = vi.fn().mockResolvedValue(true)) {
  render(<CharacterAdminUI detail={{ player: { online_status: onlineStatus }, capabilities: {} }} fallback={{}}
    dbPlayerId="1" actionPlayerId="synthetic" playerName="Test Player" onError={vi.fn()} onRefresh={vi.fn()}
    onClose={vi.fn()} confirmAction={confirmAction} waitForTask={vi.fn().mockResolvedValue({ status: "succeeded" })}
    formatMutationResult={() => ""} restartGate={vi.fn()} />);
  return { confirmAction };
}

describe("Kicking from the dossier", () => {
  it("kicks only after the button was pressed twice", async () => {
    const kick = vi.spyOn(playersApi, "kick").mockResolvedValue({ task: { id: "t1" } } as never);
    const { confirmAction } = renderAdmin("Online");
    openSection("Admin");
    fireEvent.click(screen.getByRole("button", { name: "Kick" }));
    expect(kick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Kick Now?" }));
    await waitFor(() => expect(kick).toHaveBeenCalledWith("synthetic"));
    expect(confirmAction).not.toHaveBeenCalled();
    kick.mockRestore();
  });

  it("does nothing when the kick is not confirmed", async () => {
    const kick = vi.spyOn(playersApi, "kick").mockResolvedValue({ task: { id: "t1" } } as never);
    renderAdmin("Online");
    openSection("Admin");
    const button = screen.getByRole("button", { name: "Kick" });
    await act(async () => { fireEvent.click(button); });
    await act(async () => { fireEvent.blur(button); });
    expect(button).toHaveTextContent("Kick");
    expect(button).not.toHaveTextContent("Kick Now?");
    expect(kick).not.toHaveBeenCalled();
    kick.mockRestore();
  });

  it("offers no kick for an offline player and keeps the live-only dangers locked", () => {
    renderAdmin("Offline");
    openSection("Admin");
    expect(screen.queryByRole("button", { name: "Kick" })).toBeNull();
    expect(screen.getByRole("button", { name: "Wipe Inventory" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reset Progression" })).toBeDisabled();
    expect(screen.getByText("Teleport controls")).toBeInTheDocument();
  });

  it("asks with every detail before wiping an inventory", async () => {
    const wipe = vi.spyOn(playersApi, "cleanInventory").mockResolvedValue({ task: { id: "t1" } } as never);
    const { confirmAction } = renderAdmin("Online", vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true));
    openSection("Admin");
    fireEvent.click(screen.getByRole("button", { name: "Wipe Inventory" }));
    await waitFor(() => expect(confirmAction).toHaveBeenCalledWith(expect.stringContaining("cannot be undone"), expect.objectContaining({ title: "Wipe Inventory", danger: true })));
    expect(wipe).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Wipe Inventory" }));
    await waitFor(() => expect(wipe).toHaveBeenCalledWith("synthetic", "CLEAN INVENTORY"));
    wipe.mockRestore();
  });
});

describe("Player Journey edits", () => {
  it("requires explicit confirmation of a changed server build before submitting an edit", async () => {
    const journey = vi.spyOn(playersApi, "journey").mockResolvedValue({
      capabilities: { journey: true }, unverifiedBuild: "999",
      rows: { story: [{ id: "DA_Example", name: "Example Journey", category: "Story", status: "Incomplete" }] }
    });
    const complete = vi.spyOn(playersApi, "completeJourneyNode").mockResolvedValue({ supported: true });
    try {
      const confirm = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValue(true);
      renderAdmin("Offline", confirm);
      openSection("Journey");
      fireEvent.click(await screen.findByRole("button", { name: /Story \(1\)/ }));
      const button = await screen.findByRole("button", { name: "Complete" });
      fireEvent.click(button);
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
      expect(complete).not.toHaveBeenCalled();
      fireEvent.click(button);
      await waitFor(() => expect(complete).toHaveBeenCalledWith("1", {
        nodeId: "DA_Example", confirmation: "COMPLETE JOURNEY NODE", confirmedBuild: "999"
      }));
    } finally {
      complete.mockRestore();
      journey.mockRestore();
    }
  });
});

describe("What a tool needs from the player", () => {
  it("says up front whether an offline-only tool can be used", () => {
    renderAdmin("Online");
    openSection("Journey");
    expect(screen.getByText("Player Must Log Out First")).toHaveAttribute("role", "status");
  });

  it("shows an offline player that offline-only changes are allowed", () => {
    renderAdmin("Offline");
    openSection("Journey");
    expect(screen.getByText("Player Is Offline · Changes Allowed")).toBeInTheDocument();
  });

  it("stays neutral while the player's status is unknown", () => {
    renderAdmin("");
    openSection("Journey");
    expect(screen.getByText("Status Unknown")).toBeInTheDocument();
    expect(screen.queryByText("Player Is Offline · Changes Allowed")).not.toBeInTheDocument();
  });
});
