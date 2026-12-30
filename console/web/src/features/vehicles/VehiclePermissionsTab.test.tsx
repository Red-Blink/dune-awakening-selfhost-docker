import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { vehiclesApi, type VehiclePermissionEntry, type VehiclePermissionRank } from "../../api/vehicles";
import { VehiclePermissionsTab } from "./VehiclePermissionsTab";

vi.mock("../../api/vehicles", () => ({
  vehiclesApi: {
    permissions: vi.fn(),
    setPermissions: vi.fn(),
    permissionCandidates: vi.fn(),
    transferToSystemCustodian: vi.fn()
  }
}));

type SystemCustodian = { available: boolean; canCreate?: boolean; playerId?: string; name?: string; reason?: string };

function entry(playerId: string, name: string, rank: VehiclePermissionRank, canonical = true): VehiclePermissionEntry {
  return { playerId, name, rank, label: "", canonical };
}

function mockRoster(
  entries: VehiclePermissionEntry[],
  systemCustodian?: SystemCustodian,
  claim: { claimed?: boolean; unclaimedReason?: string } = {}
) {
  vi.mocked(vehiclesApi.permissions).mockResolvedValue({
    supported: true,
    vehicleId: 3001,
    actorId: "3001",
    map: "DeepDesert",
    mapNameId: 7,
    systemCustodian,
    entries,
    ...claim
  } as never);
}

function renderTab(overrides: Partial<Parameters<typeof VehiclePermissionsTab>[0]> = {}) {
  const props = {
    vehicleId: "3001",
    vehicleName: "Sandcrawler MK-II",
    onSaved: vi.fn(),
    confirmAction: vi.fn().mockResolvedValue(true),
    ...overrides
  };
  render(<VehiclePermissionsTab {...props} />);
  return props;
}

// The first row is the owner's; everyone else follows by rank.
function rows() {
  return [...document.querySelectorAll<HTMLElement>(".sp-access-row")];
}

function ownerName() {
  return rows().find((row) => within(row).queryByRole("button", { name: /^Owner$/ }))?.querySelector(".sp-access-name") || null;
}

function rankButton(who: string) {
  return within(screen.getByRole("group", { name: `Rank for ${who}` })).getByRole("button");
}

async function pickRank(who: string, rank: string) {
  await screen.findByRole("group", { name: `Rank for ${who}` });
  fireEvent.click(rankButton(who));
  fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitemradio", { name: new RegExp(`^${rank}`) }));
}

const DEFAULT_ROSTER = [
  entry("4", "DarkShark", 1),
  entry("29", "Yaida", 2),
  entry("31", "Stilgar", 3)
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("VehiclePermissionsTab layout", () => {
  it("puts the Owner in the card and everyone else in the roster", async () => {
    mockRoster(DEFAULT_ROSTER);
    renderTab();

    expect(await screen.findByText("DarkShark", { selector: ".sp-access-name" })).toBeInTheDocument();
    expect(rows()[0]).toHaveTextContent("DarkShark");
    fireEvent.click(rankButton("DarkShark"));
    expect(screen.getByRole("menuitemradio", { name: /^Co-Owner/ })).toBeDisabled();
    expect(screen.getByRole("menuitemradio", { name: /^Associate/ })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.getByRole("button", { name: "Remove DarkShark" })).toBeDisabled();

    expect(rows()).toHaveLength(3);
    expect(screen.getByRole("group", { name: "Rank for Yaida" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Rank for Stilgar" })).toBeInTheDocument();
  });

  it("checks exactly the segment matching each player's rank", async () => {
    mockRoster(DEFAULT_ROSTER);
    renderTab();
    await screen.findByRole("group", { name: "Rank for Yaida" });

    expect(rankButton("Yaida").textContent).not.toBe("Owner");
    expect(rankButton("Yaida").textContent).toBe("Co-Owner");
    expect(rankButton("Yaida").textContent).not.toBe("Associate");
    expect(rankButton("Stilgar").textContent).toBe("Associate");
  });

  it("keeps each row's rank group independent of the others", async () => {
    mockRoster(DEFAULT_ROSTER);
    renderTab();

    await pickRank("Yaida", "Associate");
    await waitFor(() => expect(rankButton("Yaida").textContent).toBe("Associate"));
    expect(rankButton("Stilgar").textContent).toBe("Associate");
  });

  // The demote-on-already-checked path: clicking a segment that already reads
  // checked fires no native change event, so onClick has to carry it too --
  // this is what would strand a roster with two Owners if it regressed.
  it("swaps the owner and the roster on promote, and swaps them back", async () => {
    mockRoster(DEFAULT_ROSTER);
    renderTab();

    await pickRank("Yaida", "Owner");
    await waitFor(() => expect(ownerName()).toHaveTextContent("Yaida"));
    expect(rankButton("DarkShark").textContent).toBe("Co-Owner");

    await pickRank("DarkShark", "Owner");
    await waitFor(() => expect(ownerName()).toHaveTextContent("DarkShark"));
    expect(rankButton("Yaida").textContent).toBe("Co-Owner");
  });

  it("renders no breakdown at all when the vehicle is shared with nobody", async () => {
    mockRoster([entry("4", "DarkShark", 1)]);
    renderTab();
    expect(await screen.findByText("DarkShark")).toBeInTheDocument();
    expect(rows()).toHaveLength(1);
  });

  it("clears the player search after adding a result", async () => {
    mockRoster(DEFAULT_ROSTER);
    vi.mocked(vehiclesApi.permissionCandidates).mockResolvedValue({
      rows: [{ playerId: "32", name: "Chani" }]
    } as never);
    renderTab();

    const search = await screen.findByPlaceholderText("Search a player to add");
    fireEvent.change(search, { target: { value: "Chani" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add Chani" }));

    await waitFor(() => expect(search).toHaveValue(""));
    expect(screen.queryByRole("button", { name: "Add Chani" })).not.toBeInTheDocument();
    expect(rankButton("Chani").textContent).toBe("Associate");
  });

});

describe("VehiclePermissionsTab ownerless state", () => {
  it("flags a vehicle with no Owner and refuses to save it", async () => {
    mockRoster([entry("29", "Yaida", 2)]);
    renderTab();

    expect(await screen.findByRole("alert")).toHaveTextContent("This vehicle has no Owner.");

    await pickRank("Yaida", "Associate");
    await waitFor(() => expect(screen.getByRole("button", { name: "Revert" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Save Changes" })).toBeDisabled();
  });
});

describe("VehiclePermissionsTab unclaimed vehicle", () => {
  const UNCLAIMED = "This vehicle is not claimed -- it has no dune.permission_actor row.";

  it("explains the unclaimed state and blocks every write, Transfer included", async () => {
    mockRoster([], { available: true, playerId: "900000201", name: "Server" }, {
      claimed: false,
      unclaimedReason: UNCLAIMED
    });
    renderTab();

    expect(await screen.findByText(UNCLAIMED)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Transfer to Server" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save Changes" })).not.toBeInTheDocument();
    expect(screen.queryByText(/This vehicle has no Owner/)).not.toBeInTheDocument();
  });

  it("leaves the roster read-only rather than letting edits accumulate", async () => {
    mockRoster(DEFAULT_ROSTER, undefined, { claimed: false, unclaimedReason: UNCLAIMED });
    renderTab();

    await screen.findByText(UNCLAIMED);
    expect(rankButton("Yaida")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove Yaida" })).toBeDisabled();
  });

  it("treats a missing flag as claimed", async () => {
    mockRoster(DEFAULT_ROSTER);
    renderTab();

    await screen.findByText("DarkShark", { selector: ".sp-access-name" });
    expect(rankButton("Yaida")).toBeEnabled();
    expect(screen.getByRole("button", { name: "Remove Yaida" })).toBeEnabled();
  });
});

describe("VehiclePermissionsTab system custodian", () => {
  it("shows the custodian pill in the hero when the custodian owns the vehicle", async () => {
    mockRoster(
      [entry("900000201", "Server", 1), entry("29", "Yaida", 2)],
      { available: true, playerId: "900000201", name: "Server" }
    );
    renderTab();

    await screen.findByText("Server", { selector: ".sp-access-name" });
    expect(ownerName()?.querySelector(".bases-permissions-system-label")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Owned by Server" })).toBeDisabled();
  });

  it("shows the custodian pill on the roster row when the custodian is not the Owner", async () => {
    mockRoster(
      [entry("4", "DarkShark", 1), entry("900000201", "Server", 3)],
      { available: true, playerId: "900000201", name: "Server" }
    );
    renderTab();

    await screen.findByText("DarkShark", { selector: ".sp-access-name" });
    expect(ownerName()?.querySelector(".bases-permissions-system-label")).toBeNull();
    expect(document.querySelector(".sp-access-row:not(:first-child) .bases-permissions-system-label")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Transfer to Server" })).toBeEnabled();
  });

  it("keeps the unavailability reason inside the owner card", async () => {
    mockRoster(
      [entry("4", "DarkShark", 1)],
      { available: false, reason: "No supported system custodian was found." }
    );
    renderTab();

    const reason = await screen.findByText("No supported system custodian was found.");
    expect(reason.closest("details")).toContainElement(screen.getByRole("button", { name: "Transfer to Custodian" }));
    expect(screen.getByRole("button", { name: "Transfer to Custodian" })).toBeDisabled();
  });

  it("disables Transfer while the roster is dirty", async () => {
    mockRoster(
      [entry("4", "DarkShark", 1), entry("29", "Yaida", 2)],
      { available: true, playerId: "900000201", name: "Server" }
    );
    renderTab();

    await pickRank("Yaida", "Associate");
    await waitFor(() => expect(screen.getByRole("button", { name: "Revert" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Transfer to Server" })).toBeDisabled();
  });

  it("confirms, posts, and reloads on Transfer", async () => {
    mockRoster(
      [entry("4", "DarkShark", 1), entry("29", "Yaida", 2)],
      { available: true, playerId: "900000201", name: "Server" }
    );
    vi.mocked(vehiclesApi.transferToSystemCustodian).mockResolvedValue({
      supported: true,
      result: { ok: true, vehicleId: 3001, actorId: "3001", map: "DeepDesert", added: 1, reranked: 1, removed: 0, total: 2, message: "Ownership was transferred to the Server system custodian." }
    } as never);
    const props = renderTab();

    fireEvent.click(await screen.findByRole("button", { name: "Transfer to Server" }));

    await waitFor(() => expect(vehiclesApi.transferToSystemCustodian).toHaveBeenCalledWith("3001"));
    expect(props.confirmAction).toHaveBeenCalled();
    await waitFor(() => expect(vehiclesApi.permissions).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalled());
  });

  it("does not post when the confirmation is declined", async () => {
    mockRoster(
      [entry("4", "DarkShark", 1), entry("29", "Yaida", 2)],
      { available: true, playerId: "900000201", name: "Server" }
    );
    renderTab({ confirmAction: vi.fn().mockResolvedValue(false) });

    fireEvent.click(await screen.findByRole("button", { name: "Transfer to Server" }));

    await waitFor(() => expect(screen.queryByRole("button", { name: "Saving…" })).not.toBeInTheDocument());
    expect(vehiclesApi.transferToSystemCustodian).not.toHaveBeenCalled();
  });

  it("removes the custodian from the roster, rather than demoting it, when another player is promoted to Owner", async () => {
    mockRoster(
      [entry("900000201", "Server", 1), entry("29", "Yaida", 3)],
      { available: true, playerId: "900000201", name: "Server" }
    );
    renderTab();

    await pickRank("Yaida", "Owner");

    await waitFor(() => expect(ownerName()).toHaveTextContent("Yaida"));
    expect(screen.queryByText("Server")).not.toBeInTheDocument();
    expect(rows()).toHaveLength(1);
  });

  it("removes the custodian from the roster, rather than demoting it, when a new player is added and made Owner", async () => {
    mockRoster(
      [entry("900000201", "Server", 1), entry("29", "Yaida", 3)],
      { available: true, playerId: "900000201", name: "Server" }
    );
    vi.mocked(vehiclesApi.permissionCandidates).mockResolvedValue({
      rows: [{ playerId: "32", name: "Chani" }]
    } as never);
    renderTab();

    await screen.findByText("Yaida", { selector: ".sp-access-name" });
    fireEvent.change(screen.getByPlaceholderText("Search a player to add"), { target: { value: "Chani" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add Chani" }));
    await pickRank("Chani", "Owner");

    await waitFor(() => expect(ownerName()).toHaveTextContent("Chani"));
    expect(screen.queryByText("Server")).not.toBeInTheDocument();
    expect(rankButton("Yaida").textContent).toBe("Associate");
  });
});

describe("VehiclePermissionsTab entry warnings", () => {
  it("flags a non-canonical Owner from inside the owner card", async () => {
    mockRoster([entry("4", "DarkShark", 1, false), entry("29", "Yaida", 2)]);
    renderTab();

    const warning = await screen.findByLabelText("Ignored by the game");
    expect(rows()[0]).toContainElement(warning);
  });
});

describe("VehiclePermissionsTab saving", () => {
  it("disables every control while a save is in flight", async () => {
    mockRoster(DEFAULT_ROSTER);
    vi.mocked(vehiclesApi.setPermissions).mockReturnValue(new Promise(() => {}) as never);
    renderTab();

    await pickRank("Yaida", "Associate");
    await waitFor(() => expect(screen.getByRole("button", { name: "Save Changes" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Saving…" })).toBeInTheDocument());
    screen.getAllByRole("group").forEach((group) => expect(within(group).getByRole("button")).toBeDisabled());
    expect(screen.getByRole("button", { name: "Remove Yaida" })).toBeDisabled();
  });

  it("restores the original segment on Revert without calling the server", async () => {
    mockRoster(DEFAULT_ROSTER);
    renderTab();

    await pickRank("Yaida", "Associate");
    await waitFor(() => expect(screen.getByRole("button", { name: "Revert" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Revert" }));

    await waitFor(() => expect(rankButton("Yaida").textContent).toBe("Co-Owner"));
    expect(vehiclesApi.setPermissions).not.toHaveBeenCalled();
  });

  it("posts the whole roster, not a delta, and refetches on save", async () => {
    mockRoster(DEFAULT_ROSTER);
    vi.mocked(vehiclesApi.setPermissions).mockResolvedValue({
      supported: true,
      result: { ok: true, vehicleId: 3001, actorId: "3001", map: "DeepDesert", added: 0, reranked: 1, removed: 0, total: 3, message: "Permissions were updated." }
    } as never);
    const props = renderTab();

    await pickRank("Yaida", "Associate");
    fireEvent.click(await screen.findByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(vehiclesApi.setPermissions).toHaveBeenCalledWith("3001", [
      { playerId: "4", rank: 1 },
      { playerId: "29", rank: 3 },
      { playerId: "31", rank: 3 }
    ]));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalled());
  });
});

describe("VehiclePermissionsTab load states", () => {
  it("reports loading, then the roster", async () => {
    mockRoster(DEFAULT_ROSTER);
    renderTab();
    expect(screen.getByText("Loading Permissions")).toBeInTheDocument();
    expect(await screen.findByRole("group", { name: "Rank for Stilgar" })).toBeInTheDocument();
  });

  it("offers a working Retry when the roster fails to load", async () => {
    vi.mocked(vehiclesApi.permissions).mockRejectedValueOnce(new Error("Permissions are unavailable."));
    renderTab();

    expect(await screen.findByText(/Permissions are unavailable\./)).toBeInTheDocument();
    mockRoster(DEFAULT_ROSTER);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("group", { name: "Rank for Stilgar" })).toBeInTheDocument();
    expect(vehiclesApi.permissions).toHaveBeenCalledTimes(2);
  });
});
