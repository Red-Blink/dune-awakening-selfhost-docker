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

const tile = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });
const send = () => fireEvent.click(screen.getByRole("button", { name: /^Send to / }));
const chosen = (name: string) => tile(name).getAttribute("aria-pressed") === "true";
async function openManual(confirmAction: Confirm) {
  render(<CarePackagePanel onError={vi.fn()} confirmAction={confirmAction as never} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Send Now" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Send Now" }));
  await waitFor(() => expect(tile("Test Player")).toBeTruthy());
}

describe("Care Package manual grant target", () => {
  it("names the manual Admin action ID in the confirmation when one is typed, and grants to it", async () => {
    const grant = vi.spyOn(carePackageApi, "grant").mockResolvedValue({ ok: true });
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(true);
    await openManual(confirmAction);
    fireEvent.click(tile("Test Player"));
    fireEvent.change(screen.getByLabelText("Admin action ID"), { target: { value: "Somebody#12345" } });
    send();
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
    expect(grant).toHaveBeenCalledWith("Somebody#12345", "GRANT CARE PACKAGE", "kit-1");
    const player = confirmAction.mock.calls[0][1]?.details?.find((row) => row.label === "Player");
    expect(player?.value).toContain("Somebody#12345");
    expect(player?.value).not.toContain("Test Player");
  });

  it("drops a typed override when another player is chosen from the list, so the grant goes to the chosen player", async () => {
    const grant = vi.spyOn(carePackageApi, "grant").mockResolvedValue({ ok: true });
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(true);
    await openManual(confirmAction);
    fireEvent.change(screen.getByLabelText("Admin action ID"), { target: { value: "Somebody#12345" } });
    fireEvent.click(tile("Other Player"));
    expect((screen.getByLabelText("Admin action ID") as HTMLInputElement).value).toBe("");
    send();
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
    expect(grant).toHaveBeenCalledWith("player-two", "GRANT CARE PACKAGE", "kit-1");
    expect(confirmAction.mock.calls[0][1]?.details?.find((row) => row.label === "Player")?.value).toBe("Other Player");
  });

  it("names the character when the typed Admin action ID belongs to a player in the list", async () => {
    const grant = vi.spyOn(carePackageApi, "grant").mockResolvedValue({ ok: true });
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(true);
    await openManual(confirmAction);
    fireEvent.click(tile("Test Player"));
    fireEvent.change(screen.getByLabelText("Admin action ID"), { target: { value: "PLAYER-TWO" } });
    send();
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
    send();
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
    send();
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    const player = confirmAction.mock.calls[0][1]?.details?.find((row) => row.label === "Player");
    expect(player?.value).toMatch(/Nobody#00000.*not in the player list/);
  });

  it("clears the player chosen in the list when an Admin action ID is typed, so the form shows who gets the package", async () => {
    await openManual(vi.fn<Confirm>().mockResolvedValue(true));
    fireEvent.click(tile("Test Player"));
    expect(chosen("Test Player")).toBe(true);
    fireEvent.change(screen.getByLabelText("Admin action ID"), { target: { value: "Somebody#12345" } });
    expect(chosen("Test Player")).toBe(false);
  });

  it("falls back to the player chosen in the list when the typed Admin action ID is only spaces", async () => {
    const grant = vi.spyOn(carePackageApi, "grant").mockResolvedValue({ ok: true });
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(true);
    await openManual(confirmAction);
    fireEvent.click(tile("Test Player"));
    fireEvent.change(screen.getByLabelText("Admin action ID"), { target: { value: "   " } });
    send();
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(1));
    expect(grant).toHaveBeenCalledWith("player-one", "GRANT CARE PACKAGE", "kit-1");
    expect(confirmAction.mock.calls[0][1]?.details?.find((row) => row.label === "Player")?.value).toBe("Test Player");
  });

  it("sends to several players one after another and keeps the ones that failed", async () => {
    const grant = vi.spyOn(carePackageApi, "grant").mockImplementation(async (id) => id === "player-one" ? { ok: true } : { ok: false, summary: "Inventory is full." });
    const confirmAction = vi.fn<Confirm>().mockResolvedValue(true);
    await openManual(confirmAction);
    fireEvent.click(screen.getByRole("button", { name: "Everyone Online" }));
    fireEvent.click(screen.getByRole("button", { name: "Send to 2 players" }));
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(2));
    expect(confirmAction.mock.calls[0][1]?.details?.find((row) => row.label === "Players")?.value).toBe("Test Player, Other Player");
    expect(await screen.findByText("Delivered to Test Player.")).toBeInTheDocument();
    expect(screen.getByText(/Inventory is full/, { selector: "li" })).toBeInTheDocument();
    expect(chosen("Test Player")).toBe(false);
    expect(chosen("Other Player")).toBe(true);
  });
});
