import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminApi } from "../../api/admin";
import { carePackageApi, type CarePackageConfig } from "../../api/carePackage";
import { playersApi } from "../../api/players";
import { CarePackagePanel } from "./CarePackagePanel";

type Confirm = (message: string, options?: { details?: { label: string; value: string }[] }) => Promise<boolean>;

const packageConfig: CarePackageConfig = {
  enabled: true, version: "kit-1", activeKitId: "kit-1", autoGrantKitId: "kit-1",
  kits: [{ id: "kit-1", name: "Starter", items: [], xp: 0, sendMessage: "" }],
  items: [], xp: 0, allowRepeatGrants: false, autoGrantEnabled: false, autoGrantIntervalSeconds: 60,
  grantWhen: "first_online", autoGrantRules: []
};

beforeEach(() => {
  vi.spyOn(adminApi, "itemCatalog").mockResolvedValue({ rows: [] } as never);
  vi.spyOn(carePackageApi, "config").mockResolvedValue(packageConfig);
  vi.spyOn(carePackageApi, "history").mockResolvedValue({ rows: [] });
  vi.spyOn(playersApi, "listAll").mockResolvedValue({ rows: [
    { actor_id: "a1", action_player_id: "player-one", character_name: "Test Player", online_status: "Online" },
    { actor_id: "a2", action_player_id: "player-two", character_name: "Other Player", online_status: "Online" }
  ] } as never);
});

afterEach(() => vi.restoreAllMocks());

async function openManual(confirmAction: Confirm) {
  render(<CarePackagePanel onError={vi.fn()} confirmAction={confirmAction as never} />);
  await screen.findByLabelText("Select Package");
  fireEvent.click(screen.getByRole("tab", { name: "Manual Grant" }));
  const select = await screen.findByLabelText("Player") as HTMLSelectElement;
  await waitFor(() => expect(screen.getByRole("option", { name: /Test Player/ })).toBeTruthy());
  return select;
}

describe("Care Package manual grant target", () => {
  it("names the manual Admin action ID in the confirmation when one is typed, and grants to it", async () => {
    const grant = vi.spyOn(carePackageApi, "grant").mockResolvedValue({ ok: true });
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(true);
    const select = await openManual(confirmAction);
    fireEvent.change(select, { target: { value: "a1" } });
    fireEvent.change(screen.getByLabelText("Admin action ID"), { target: { value: "Somebody#12345" } });
    fireEvent.click(screen.getByRole("button", { name: "Grant Package" }));
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
    expect(grant).toHaveBeenCalledWith("Somebody#12345", "GRANT CARE PACKAGE", "kit-1");
    const player = confirmAction.mock.calls[0][1]?.details?.find((row) => row.label === "Player");
    expect(player?.value).toContain("Somebody#12345");
    expect(player?.value).not.toContain("Test Player");
  });

  it("drops a typed override when another player is chosen from the list, so the grant goes to the chosen player", async () => {
    const grant = vi.spyOn(carePackageApi, "grant").mockResolvedValue({ ok: true });
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(true);
    const select = await openManual(confirmAction);
    fireEvent.change(screen.getByLabelText("Admin action ID"), { target: { value: "Somebody#12345" } });
    fireEvent.change(select, { target: { value: "a2" } });
    expect((screen.getByLabelText("Admin action ID") as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Grant Package" }));
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
    expect(grant).toHaveBeenCalledWith("player-two", "GRANT CARE PACKAGE", "kit-1");
    expect(confirmAction.mock.calls[0][1]?.details?.find((row) => row.label === "Player")?.value).toBe("Other Player");
  });

  it("names the character when the typed Admin action ID belongs to a player in the list", async () => {
    const grant = vi.spyOn(carePackageApi, "grant").mockResolvedValue({ ok: true });
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(true);
    const select = await openManual(confirmAction);
    fireEvent.change(select, { target: { value: "a1" } });
    fireEvent.change(screen.getByLabelText("Admin action ID"), { target: { value: "PLAYER-TWO" } });
    fireEvent.click(screen.getByRole("button", { name: "Grant Package" }));
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
    const player = confirmAction.mock.calls[0][1]?.details?.find((row) => row.label === "Player");
    expect(player?.value).toContain("Other Player");
    expect(player?.value).not.toContain("Test Player");
    // What is sent is the typed text; the server matches it to the player.
    expect(grant).toHaveBeenCalledWith("PLAYER-TWO", "GRANT CARE PACKAGE", "kit-1");
  });

  // The server matches a typed ID against the player's actor, pawn and account ids as well, so the confirmation has
  // to find the same player instead of saying "not in the player list" for an ID the server will resolve.
  it("names the character when the typed ID is the player's actor id", async () => {
    vi.spyOn(carePackageApi, "grant").mockResolvedValue({ ok: true });
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(true);
    await openManual(confirmAction);
    fireEvent.change(screen.getByLabelText("Admin action ID"), { target: { value: "a2" } });
    fireEvent.click(screen.getByRole("button", { name: "Grant Package" }));
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    const player = confirmAction.mock.calls[0][1]?.details?.find((row) => row.label === "Player");
    expect(player?.value).toContain("Other Player");
    expect(player?.value).not.toContain("not in the player list");
  });

  it("says in the confirmation when the typed Admin action ID is not in the player list", async () => {
    vi.spyOn(carePackageApi, "grant").mockResolvedValue({ ok: true });
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(true);
    await openManual(confirmAction);
    fireEvent.change(screen.getByLabelText("Admin action ID"), { target: { value: "Nobody#00000" } });
    fireEvent.click(screen.getByRole("button", { name: "Grant Package" }));
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    const player = confirmAction.mock.calls[0][1]?.details?.find((row) => row.label === "Player");
    expect(player?.value).toMatch(/Nobody#00000.*not in the player list/);
  });

  it("clears the player chosen in the list when an Admin action ID is typed, so the form shows who gets the package", async () => {
    const select = await openManual(vi.fn<Confirm>().mockResolvedValue(true));
    fireEvent.change(select, { target: { value: "a1" } });
    expect(select.value).toBe("a1");
    fireEvent.change(screen.getByLabelText("Admin action ID"), { target: { value: "Somebody#12345" } });
    expect(select.value).toBe("");
  });

  it("falls back to the player chosen in the list when the typed Admin action ID is only spaces", async () => {
    const grant = vi.spyOn(carePackageApi, "grant").mockResolvedValue({ ok: true });
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(true);
    const select = await openManual(confirmAction);
    fireEvent.change(select, { target: { value: "a1" } });
    fireEvent.change(screen.getByLabelText("Admin action ID"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Grant Package" }));
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
    expect(grant).toHaveBeenCalledWith("player-one", "GRANT CARE PACKAGE", "kit-1");
    expect(confirmAction.mock.calls[0][1]?.details?.find((row) => row.label === "Player")?.value).toBe("Test Player");
  });
});
