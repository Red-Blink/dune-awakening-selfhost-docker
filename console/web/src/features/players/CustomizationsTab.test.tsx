import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { playersApi } from "../../api/players";
import { CustomizationsTab } from "./CustomizationsTab";

vi.mock("../../api/players", () => ({
  playersApi: {
    customizations: vi.fn(),
    grantCustomizations: vi.fn()
  }
}));

const groups = [
  { id: "atreides", name: "Atreides", count: 2 },
  { id: "dune-man", name: "Dune Man", count: 1 }
];

const rows = [
  { itemId: "B1C3_Atre_Maula_Pistol", name: "Atreides Pistol", groupId: "atreides", group: "Atreides", status: "Available" },
  { itemId: "B1C3_Atre_Sword", name: "Atreides Sword", groupId: "atreides", group: "Atreides", status: "Pending" },
  { itemId: "MTX_B1C2_DuneManCoverallsSetVariant_Top", name: "Dune Man Jacket", groupId: "dune-man", group: "Dune Man", status: "Available", requiredDlc: "Lost Harvest", entitlementControlled: true }
];

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(playersApi.customizations).mockResolvedValue({ groups, rows, capabilities: { customizationOwnership: false, customizationPending: true } });
});

it("unlocks Halloween cosmetics directly with an offline confirmation and ownership status", async () => {
  const itemId = "Halloween2026_Radsuit_Variant";
  vi.mocked(playersApi.customizations).mockResolvedValue({
    groups: [{ id: "halloween-2026", name: "Halloween 2026", count: 1 }],
    rows: [{ itemId, name: "Derelict Recovery Suit", groupId: "halloween-2026", group: "Halloween 2026", directUnlock: true, status: "Available" }],
    capabilities: {}
  });
  vi.mocked(playersApi.grantCustomizations).mockResolvedValue({
    ok: true, delivered: 0, unlocked: 1, granted: 1, requested: 0, skipped: 0, failed: 0,
    results: [{ itemId, status: "Unlocked", ok: true, ownershipVerified: true }]
  });
  const confirmAction = vi.fn().mockResolvedValue(true);
  render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={confirmAction} />);
  fireEvent.click(await screen.findByRole("button", { name: "Grant" }));
  await waitFor(() => expect(confirmAction).toHaveBeenCalledWith(expect.stringMatching(/1 event cosmetic will be unlocked directly.*fully offline/is), expect.anything()));
  expect(await screen.findByText(/1 unlocked/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Unlocked" })).toBeDisabled();
});

describe("CustomizationsTab", () => {
  it("grants by exact December ID and counts only available tokens in set and all confirmations", async () => {
    const group = { id: "december-2026", name: "December 2026", count: 38 };
    const items = Array.from({ length: 38 }, (_, i) => ({
      itemId: ["MTX_Fremen_Rifle_Variant", "MTX_Fremen_Drillshot"][i] || `December_${i}`,
      name: i < 2 ? "Dervish Karpov" : `Cosmetic ${i}`, groupId: group.id, group: group.name,
      collection: "Dervish", entitlementControlled: true, status: i === 0 ? "Unlocked" : i === 2 ? "Pending" : "Available"
    }));
    vi.mocked(playersApi.customizations).mockResolvedValue({ groups: [group], rows: items, capabilities: {} });
    const confirmAction = vi.fn().mockResolvedValue(false);
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={confirmAction} />);
    fireEvent.click(await screen.findByRole("button", { name: /December 2026/ }));
    fireEvent.change(screen.getByLabelText("Filter Customizations"), { target: { value: "Karpov" } });
    expect(screen.getByRole("button", { name: "Unlocked" })).toBeDisabled();
    for (const name of ["Grant Set", "Grant All Sets"]) {
      fireEvent.click(screen.getByRole("button", { name }));
      await waitFor(() => expect(confirmAction).toHaveBeenLastCalledWith(
        expect.stringMatching(/36 tokens will be delivered.*1 already pending.*1 already unlocked.*entitlement/i), expect.anything()
      ));
    }
    confirmAction.mockResolvedValue(true);
    vi.mocked(playersApi.grantCustomizations).mockResolvedValue({
      granted: 1, ok: true, failed: 0, requested: 0, skipped: 0,
      results: [{ itemId: "MTX_Fremen_Drillshot", status: "Pending", ok: true }]
    });
    fireEvent.click(screen.getByRole("button", { name: "Grant" }));
    await waitFor(() => expect(playersApi.grantCustomizations).toHaveBeenCalledWith("123", {
      itemId: "MTX_Fremen_Drillshot", groupId: undefined, confirmation: "GRANT CUSTOMIZATIONS"
    }));
    expect(confirmAction).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      details: expect.arrayContaining([{ label: "Item ID", value: "MTX_Fremen_Drillshot" }])
    }));
    expect(await screen.findByRole("button", { name: "Pending" })).toBeDisabled();
  });

  it("finds view-only collections and excludes them from all grant counts", async () => {
    const view = { id: "december-2026", name: "December 2026", count: 1, readOnly: true };
    vi.mocked(playersApi.customizations).mockResolvedValue({
      groups: [...groups, view], capabilities: {},
      rows: [...rows, { itemId: "MTX_PS_Swatch", name: "White Shrine Swatch", groupId: view.id, group: view.name,
        status: "Unknown", collection: "PlayStation", readOnly: true }]
    });
    const confirmAction = vi.fn().mockResolvedValue(false);
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={confirmAction} />);
    expect(await screen.findByText("White Shrine Swatch")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Filter Customizations"), { target: { value: "PlayStation" } });
    expect(screen.getByText("Unknown")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Grant" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Grant Set" })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Grant All Sets" }));
    expect(confirmAction).toHaveBeenCalledWith(expect.stringContaining("2 tokens will be delivered"), expect.anything());
    expect(playersApi.grantCustomizations).not.toHaveBeenCalled();
  });

  it("shows Available customizations in green while pending delivery stays a warning", async () => {
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={vi.fn()} />);
    expect((await screen.findAllByText("Available"))[0]).toHaveClass("ok");
    expect(screen.getByText("Pending Login")).toHaveClass("warn");
  });
  it("shows the Unlocked state, the library count and keeps an Unlocked row Unlocked after a grant", async () => {
    vi.mocked(playersApi.customizations).mockResolvedValue({
      groups: [{ id: "atreides", name: "Atreides", count: 2 }],
      rows: [
        { itemId: "B1C3_Atre_Maula_Pistol", name: "Atreides Pistol", groupId: "atreides", group: "Atreides", status: "Unlocked" },
        { itemId: "B1C3_Atre_Sword", name: "Atreides Sword", groupId: "atreides", group: "Atreides", status: "Available" }
      ],
      capabilities: { customizationOwnership: false, customizationPending: true },
      libraryAvailable: true,
      libraryCount: 5
    });
    vi.mocked(playersApi.grantCustomizations).mockResolvedValue({
      ok: true, delivered: 1, granted: 1, requested: 0, skipped: 1, failed: 0,
      results: [
        { itemId: "B1C3_Atre_Maula_Pistol", status: "Unlocked", ok: true, skipped: true },
        { itemId: "B1C3_Atre_Sword", status: "Pending", ok: true }
      ]
    });
    const confirmAction = vi.fn().mockResolvedValue(true);
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={confirmAction} />);
    expect(await screen.findByText(/holds 5 unlocked customization ids/)).toBeVisible();
    expect(screen.getByText(/1 Unlocked/)).toBeVisible();
    const badge = screen.getAllByText("Unlocked").find((element) => element.classList.contains("badge"))!;
    expect(badge).not.toHaveClass("ok");  // neutral, not the green of Available
    expect(badge).not.toHaveClass("warn");
    fireEvent.click(screen.getByText("How it works"));
    expect(screen.getByText(/Pending: a token is already waiting/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Grant Set" }));
    await waitFor(() => expect(confirmAction).toHaveBeenCalledWith(expect.stringMatching(/1 already unlocked will be skipped/), expect.anything()));
    expect(await screen.findByText(/1 delivered/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Unlocked" })).toBeDisabled();
  });
  it("keeps an Unlocked row Unlocked when a response calls it Pending, and marks the other row Pending", async () => {
    vi.mocked(playersApi.customizations).mockResolvedValue({
      groups: [{ id: "atreides", name: "Atreides", count: 2 }],
      rows: [
        { itemId: "B1C3_Atre_Maula_Pistol", name: "Atreides Pistol", groupId: "atreides", group: "Atreides", status: "Unlocked" },
        { itemId: "B1C3_Atre_Sword", name: "Atreides Sword", groupId: "atreides", group: "Atreides", status: "Available" }
      ],
      capabilities: {}, libraryAvailable: true, libraryCount: 1
    });
    vi.mocked(playersApi.grantCustomizations).mockResolvedValue({
      ok: true, delivered: 1, granted: 1, requested: 0, skipped: 0, failed: 0,
      results: [
        { itemId: "B1C3_Atre_Maula_Pistol", status: "Pending", ok: true },
        { itemId: "B1C3_Atre_Sword", status: "Pending", ok: true }
      ]
    });
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={vi.fn().mockResolvedValue(true)} />);
    await screen.findByText("Atreides Pistol");
    fireEvent.click(screen.getByRole("button", { name: "Grant Set" }));
    expect(await screen.findByText(/1 delivered/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Unlocked" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Pending" })).toBeDisabled();
    expect(screen.getAllByText("Unlocked").some((element) => element.classList.contains("badge"))).toBe(true);
    expect(screen.getByText("Pending Login")).toBeVisible();
    expect(screen.getByText(/This count is from the last load/)).toBeVisible();  // the rows moved on, the library count did not
  });
  it("words the library count in the singular, and shows no library note when an older API sends none", async () => {
    vi.mocked(playersApi.customizations).mockResolvedValue({ groups, rows, capabilities: {}, libraryAvailable: true, libraryCount: 1 });
    const { unmount } = render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={vi.fn()} />);
    expect(await screen.findByText("The character's library holds 1 unlocked customization id.")).toBeVisible();
    unmount();
    vi.mocked(playersApi.customizations).mockResolvedValue({ groups, rows, capabilities: {} });
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={vi.fn()} />);
    await screen.findByText("Atreides Pistol");
    expect(screen.queryByText(/unlocked customization id/)).not.toBeInTheDocument();
    expect(screen.queryByText(/no customization library on record/)).not.toBeInTheDocument();
  });
  it("clears the library note while a reload runs and when it fails", async () => {
    vi.mocked(playersApi.customizations).mockResolvedValueOnce({ groups, rows, capabilities: {}, libraryAvailable: true, libraryCount: 5 });
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={vi.fn()} />);
    expect(await screen.findByText(/holds 5 unlocked customization ids/)).toBeVisible();
    let release: (value: Awaited<ReturnType<typeof playersApi.customizations>>) => void = () => {};
    vi.mocked(playersApi.customizations).mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(screen.queryByText(/unlocked customization ids/)).not.toBeInTheDocument());
    release({ groups, rows, capabilities: {}, libraryAvailable: true, libraryCount: 7 });
    expect(await screen.findByText(/holds 7 unlocked customization ids/)).toBeVisible();
    vi.mocked(playersApi.customizations).mockRejectedValueOnce(new Error("The console could not read the character."));
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(screen.queryByText(/unlocked customization ids/)).not.toBeInTheDocument());
    expect(screen.queryByText(/no customization library on record/)).not.toBeInTheDocument();
  });
  it("explains the Pending Login and Delivered badges in the note", async () => {
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={vi.fn()} />);
    expect(screen.getByText(/Delivered: a token was sent/)).not.toBeVisible();
    fireEvent.click(screen.getByText("How it works"));
    expect(await screen.findByText(/Pending: a token is already waiting.*\(shown as Pending Login\)/)).toBeVisible();
    expect(screen.getByText(/Delivered: a token was sent to a character who is online/)).toBeVisible();
  });
  it("does not offer Grant All Sets after a failed load, and offers it again once rows load", async () => {
    vi.mocked(playersApi.customizations).mockRejectedValueOnce(new Error("The console could not read the character."));
    const confirmAction = vi.fn().mockResolvedValue(true);
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={confirmAction} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Reload" })).toBeEnabled());
    const all = screen.getByRole("button", { name: "Grant All Sets" });
    expect(all).toBeDisabled();
    fireEvent.click(all);
    expect(confirmAction).not.toHaveBeenCalled();
    expect(playersApi.grantCustomizations).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await screen.findByText("Atreides Pistol");
    expect(screen.getByRole("button", { name: "Grant All Sets" })).toBeEnabled();
  });
  it("counts an unlocked cosmetic as skipped alongside an available token", async () => {
    vi.mocked(playersApi.customizations).mockResolvedValue({
      groups: [{ id: "atreides", name: "Atreides", count: 2 }],
      rows: [rows[0], { itemId: "B1C3_Atre_Sword", name: "Atreides Sword", groupId: "atreides", group: "Atreides", status: "Unlocked" }],
      capabilities: {}, libraryAvailable: true, libraryCount: 1
    });
    const confirmAction = vi.fn().mockResolvedValue(false);
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={confirmAction} />);
    fireEvent.click(await screen.findByRole("button", { name: "Grant Set" }));
    expect(confirmAction).toHaveBeenCalledWith("Grant Atreides to Chani?\n\n1 token will be delivered. 1 already unlocked will be skipped.", expect.anything());
  });
  it("says so when the character has no customization library, instead of reading as nothing unlocked", async () => {
    vi.mocked(playersApi.customizations).mockResolvedValue({ groups, rows, capabilities: { customizationOwnership: false, customizationPending: true }, libraryAvailable: false, libraryCount: 0 });
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={vi.fn()} />);
    expect(await screen.findByText(/no customization library on record/)).toBeVisible();
  });
  it("keeps the complete customization ID available when the column truncates it", async () => {
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={vi.fn()} />);
    const itemId=rows[0].itemId;
    expect(await screen.findByText(itemId)).toHaveAttribute('title',itemId);
  });
  it("shows grouped sets and marks tokens already waiting for login", async () => {
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={vi.fn().mockResolvedValue(true)} />);
    expect(await screen.findByText("Atreides Pistol")).toBeInTheDocument();
    expect(screen.getByText("Dune Man Jacket")).toBeInTheDocument();
    expect(screen.getByText("Pending Login")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Grant Set" })).toHaveLength(2);
  });

  it("grants a complete set in one request and skips pending tokens", async () => {
    const confirmAction = vi.fn().mockResolvedValue(true);
    vi.mocked(playersApi.grantCustomizations).mockResolvedValue({
      ok: true,
      granted: 1,
      requested: 0,
      skipped: 1,
      failed: 0,
      results: [
        { itemId: "B1C3_Atre_Maula_Pistol", status: "Processing", ok: true },
        { itemId: "B1C3_Atre_Sword", status: "Pending", ok: true, skipped: true }
      ]
    });
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={confirmAction} />);
    await screen.findByText("Atreides Pistol");
    fireEvent.click(screen.getAllByRole("button", { name: "Grant Set" })[0]);
    await waitFor(() => expect(playersApi.grantCustomizations).toHaveBeenCalledWith("123", {
      groupId: "atreides",
      itemId: undefined,
      confirmation: "GRANT CUSTOMIZATIONS"
    }));
    expect(confirmAction).toHaveBeenCalled();
    expect(await screen.findByText(/1 delivered · 1 already pending/i)).toBeInTheDocument();
  });

  it("reports an accepted but immediately consumed token as a delivery request", async () => {
    vi.mocked(playersApi.grantCustomizations).mockResolvedValue({
      ok: true,
      granted: 0,
      requested: 1,
      skipped: 0,
      failed: 0,
      results: [
        { itemId: "B1C3_Atre_Maula_Pistol", status: "Processing", ok: true, verified: false, deliveryRequested: true }
      ]
    });
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={vi.fn().mockResolvedValue(true)} />);
    await screen.findByText("Atreides Pistol");
    fireEvent.click(screen.getAllByRole("button", { name: "Grant" })[0]);
    expect(await screen.findByText(/^1 delivery requested\./i)).toBeInTheDocument();
    expect(screen.getByText(/persistent ownership cannot be verified/i)).toBeInTheDocument();
    expect(screen.queryByText(/1 failed/i)).not.toBeInTheDocument();
  });

  it("shows a DLC requirement in Filmic Archive grant confirmations", async () => {
    const confirmAction = vi.fn().mockResolvedValue(false);
    vi.mocked(playersApi.customizations).mockResolvedValue({
      groups: [{ id: "filmic-archive", name: "Filmic Archive", count: 1 }],
      rows: [{ itemId: "MTX_Fremen_FedaykinArmor_SetVariant", name: "Aegis of an Unwalked Path", groupId: "filmic-archive", group: "Filmic Archive", status: "Available", requiredDlc: "Filmic Archive", image: "/images/items/MTX_Fremen_FedaykinArmor_SetVariant.png" }],
      capabilities: { customizationOwnership: false, customizationPending: true }
    });
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={confirmAction} />);

    fireEvent.click(await screen.findByRole("button", { name: "Grant Set" }));
    expect(confirmAction).toHaveBeenCalledWith(expect.stringMatching(/must own Filmic Archive/i), expect.objectContaining({
      details: expect.arrayContaining([expect.objectContaining({ label: "Requires", value: "Filmic Archive" })])
    }));
  });

  it("labels Dune Man as Lost Harvest content and does not claim ownership", async () => {
    const confirmAction = vi.fn().mockResolvedValue(true);
    vi.mocked(playersApi.grantCustomizations).mockResolvedValue({
      ok: true,
      delivered: 1,
      granted: 1,
      requested: 0,
      skipped: 0,
      failed: 0,
      ownershipVerified: false,
      results: [{ itemId: "MTX_B1C2_DuneManCoverallsSetVariant_Top", status: "Delivered", ok: true, inventoryVerified: true, ownershipVerified: false }]
    });
    render(<CustomizationsTab dbPlayerId="123" playerName="Chani" confirmAction={confirmAction} />);

    fireEvent.click((await screen.findAllByRole("button", { name: "Grant Set" }))[1]);
    expect(confirmAction).toHaveBeenCalledWith(expect.stringMatching(/must own Lost Harvest.*does not grant DLC ownership/is), expect.anything());
    expect(await screen.findByText(/persistent ownership requires the player's account entitlement/i)).toBeInTheDocument();
    expect(screen.getAllByText("Delivered")).toHaveLength(2);
  });
});
