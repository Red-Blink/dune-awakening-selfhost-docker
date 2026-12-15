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
});
