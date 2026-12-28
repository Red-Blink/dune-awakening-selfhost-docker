import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { CharacterAdminUI } from "./CharacterAdminUI";
import { playersApi } from "../../api/players";
import { voiceBlocksApi } from "../../api/voiceRelay";

vi.mock("./PlayerSummary", () => ({ PlayerSummary: ({ actions }: { actions?: ReactNode }) => <div data-testid="summary">{actions}</div> }));
vi.mock("./PlayerDetailTab", () => ({ PlayerDetailTab: () => <div>Inventory</div> }));
vi.mock("./PlayerTeleportControls", () => ({ PlayerTeleportControls: () => <div>Teleport controls</div> }));

function renderAdmin(onlineStatus: string, confirmAction = vi.fn().mockResolvedValue(true)) {
  render(<CharacterAdminUI detail={{ player: { online_status: onlineStatus }, capabilities: {} }} fallback={{}}
    dbPlayerId="1" actionPlayerId="synthetic" playerName="Test Player" onError={vi.fn()} onRefresh={vi.fn()}
    onClose={vi.fn()} confirmAction={confirmAction} waitForTask={vi.fn().mockResolvedValue({ status: "succeeded" })}
    formatMutationResult={() => ""} restartGate={vi.fn()} />);
  return { confirmAction, summary: screen.getByTestId("summary") };
}

describe("Player Summary hero actions", () => {
  it("kicks through the same confirm dialog as the Danger Zone button", async () => {
    const kick = vi.spyOn(playersApi, "kick").mockResolvedValue({ task: { id: "t1" } } as never);
    const { confirmAction, summary } = renderAdmin("Online");
    fireEvent.click(summary.querySelector("button.danger")!);
    await waitFor(() => expect(kick).toHaveBeenCalledWith("synthetic"));
    expect(confirmAction).toHaveBeenCalledWith("Kick Test Player from the server?");
    kick.mockRestore();
  });

  it("does nothing when the kick is not confirmed", async () => {
    const kick = vi.spyOn(playersApi, "kick").mockResolvedValue({ task: { id: "t1" } } as never);
    const { summary } = renderAdmin("Online", vi.fn().mockResolvedValue(false));
    await act(async () => { fireEvent.click(summary.querySelector("button.danger")!); });
    expect(kick).not.toHaveBeenCalled();
    kick.mockRestore();
  });

  it("disables Kick for an offline player", () => {
    const { summary } = renderAdmin("Offline");
    expect(summary.querySelector("button.danger")).toBeDisabled();
  });

  it("opens the Admin tab at the teleport controls", async () => {
    const scrolled: string[] = [];
    const originalScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.className); };
    const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { callback(0); return 1; });
    const { summary } = renderAdmin("Offline");
    expect(screen.queryByText("Teleport controls")).not.toBeInTheDocument();
    fireEvent.click(Array.from(summary.querySelectorAll("button")).find((button) => button.textContent === "Teleport")!);
    expect(screen.getByRole("button", { name: "Admin" })).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByText("Teleport controls")).toBeInTheDocument();
    await waitFor(() => expect(scrolled).toContain("playerAdmin_teleportAnchor"));
    Element.prototype.scrollIntoView = originalScroll;
    frame.mockRestore();
  });
});

describe("Voice blocks in the Danger Zone", () => {
  function renderVoice(player: Record<string, unknown>, confirmAction = vi.fn().mockResolvedValue(true)) {
    const onRefresh = vi.fn();
    render(<CharacterAdminUI detail={{ player: { online_status: "Online", ...player }, capabilities: {} }} fallback={{}}
      dbPlayerId="82" actionPlayerId="synthetic" playerName="Test Player" onError={vi.fn()} onRefresh={onRefresh}
      onClose={vi.fn()} confirmAction={confirmAction} waitForTask={vi.fn()}
      formatMutationResult={(result) => String((result as { message?: string })?.message || "")} restartGate={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Admin" }));
    return { confirmAction, onRefresh };
  }

  it("offers nothing to callers the server didn't mark", () => {
    renderVoice({});
    expect(screen.queryByRole("button", { name: /Block Voice/i })).toBeNull();
  });

  it("blocks with the chosen time and reason, and reports the whisper", async () => {
    const block = vi.spyOn(voiceBlocksApi, "block").mockResolvedValue({ ok: true, enforced: true, notice: "sent" });
    const { onRefresh } = renderVoice({ can_voice_block: true, voice_block: null });
    fireEvent.click(screen.getByRole("button", { name: "Block Voice" }));
    const dialog = screen.getByRole("dialog", { name: "Block Voice" });
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Shouting" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Block Voice" }));
    await waitFor(() => expect(block).toHaveBeenCalledWith("82", 60, "Shouting"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText(/voice was blocked\. They were told by whisper/)).toBeInTheDocument();
    expect(onRefresh).toHaveBeenCalled();
    block.mockRestore();
  });

  it("unblocks after a confirm, and says when the relay or the whisper failed", async () => {
    const unblock = vi.spyOn(voiceBlocksApi, "unblock").mockResolvedValue({ ok: true, wasBlocked: true, enforced: false, notice: "none" });
    const { confirmAction } = renderVoice({ can_voice_block: true, voice_block: { until: "" } }, vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Unblock Voice" })); });
    expect(unblock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Unblock Voice" }));
    await waitFor(() => expect(unblock).toHaveBeenCalledWith("82"));
    expect(confirmAction).toHaveBeenCalledTimes(2);
    expect(await screen.findByText(/rules could not be updated/)).toBeInTheDocument();
    unblock.mockRestore();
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
      fireEvent.click(screen.getByRole("button", { name: "Journey" }));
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

describe("Player section header", () => {
  it("says up front whether an offline-only section can be used", () => {
    renderAdmin("Online");
    fireEvent.click(screen.getByRole("button", { name: "Specialization" }));
    expect(screen.getByRole("heading", { level: 3, name: "Specialization" })).toBeInTheDocument();
    expect(screen.getByText("Player Must Log Out First")).toHaveAttribute("role", "status");
  });

  it("shows an offline player that offline-only changes are allowed", () => {
    renderAdmin("Offline");
    fireEvent.click(screen.getByRole("button", { name: "Journey" }));
    expect(screen.getByText("Player Is Offline · Changes Allowed")).toBeInTheDocument();
  });
});

it("shows a neutral chip while the player's status is unknown", () => {
  renderAdmin("");
  fireEvent.click(screen.getByRole("button", { name: "Specialization" }));
  expect(screen.getByText("Status Unknown")).toBeInTheDocument();
  expect(screen.queryByText("Player Is Offline · Changes Allowed")).not.toBeInTheDocument();
});
