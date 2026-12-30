import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { basesApi, type BasePermissionEntry, type BasePermissionRank } from "../../api/bases";
import { BasePermissionsTab } from "./BasePermissionsTab";

vi.mock("../../api/bases", () => ({
  basesApi: {
    permissions: vi.fn(),
    setPermissions: vi.fn(),
    transferToSystemCustodian: vi.fn(),
    permissionCandidates: vi.fn()
  }
}));

type SystemCustodian = { available: boolean; playerId?: string; name?: string; reason?: string };

function entry(playerId: string, name: string, rank: BasePermissionRank, canonical = true): BasePermissionEntry {
  return { playerId, name, rank, label: "", canonical };
}

function mockRoster(
  entries: BasePermissionEntry[],
  systemCustodian?: SystemCustodian,
  claim: { claimed?: boolean; unclaimedReason?: string } = {}
) {
  vi.mocked(basesApi.permissions).mockResolvedValue({
    supported: true,
    baseId: 1006,
    actorId: "1004",
    map: "DeepDesert",
    mapNameId: 7,
    systemCustodian,
    entries,
    ...claim
  } as never);
}

function renderTab(overrides: Partial<Parameters<typeof BasePermissionsTab>[0]> = {}) {
  const props = {
    baseId: "1006",
    baseName: "Sietch One",
    onSaved: vi.fn(),
    confirmAction: vi.fn().mockResolvedValue(true),
    ...overrides
  };
  render(<BasePermissionsTab {...props} />);
  return props;
}

// The Owner is in the hero card, everyone else is in the roster, so waiting on
// the hero name is the single "the tab has loaded" signal every test needs.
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

describe("BasePermissionsTab layout", () => {
  it("puts the Owner in the hero card and everyone else in the roster", async () => {
    mockRoster(DEFAULT_ROSTER);
    renderTab();

    expect(await screen.findByText("DarkShark", { selector: ".sp-access-name" })).toBeInTheDocument();
    // The Owner has no rank control and no remove button -- promoting someone
    // else is the only way to change who owns the base.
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

  // Regression test for the radio `name` attribute. If two rows shared one group
  // name the browser would treat them as one set, and selecting a rank in one
  // row would silently clear the other's.
  it("keeps each row's rank group independent of the others", async () => {
    mockRoster(DEFAULT_ROSTER);
    renderTab();

    await pickRank("Yaida", "Associate");
    await waitFor(() => expect(rankButton("Yaida").textContent).toBe("Associate"));
    expect(rankButton("Stilgar").textContent).toBe("Associate");
  });

  it("swaps the hero and the roster on promote, and swaps them back", async () => {
    mockRoster(DEFAULT_ROSTER);
    renderTab();

    await pickRank("Yaida", "Owner");
    await waitFor(() => expect(ownerName()).toHaveTextContent("Yaida"));
    expect(rankButton("DarkShark").textContent).toBe("Co-Owner");

    await pickRank("DarkShark", "Owner");
    await waitFor(() => expect(ownerName()).toHaveTextContent("DarkShark"));
    expect(rankButton("Yaida").textContent).toBe("Co-Owner");
  });

  it("lists the owner first, then co-owners, then associates", async () => {
    mockRoster([entry("31", "Stilgar", 3), entry("29", "Yaida", 2), entry("32", "Chani", 3), entry("4", "DarkShark", 1)]);
    renderTab();
    await screen.findByText("DarkShark");
    expect(rows().map((row) => [row.querySelector(".sp-access-name")?.textContent, within(row).getByRole("group").textContent])).toEqual([["DarkShark", "Owner"], ["Yaida", "Co-Owner"], ["Chani", "Associate"], ["Stilgar", "Associate"]]);
  });

  it("renders no breakdown at all when the base is shared with nobody", async () => {
    mockRoster([entry("4", "DarkShark", 1)]);
    renderTab();
    expect(await screen.findByText("DarkShark")).toBeInTheDocument();
    expect(rows()).toHaveLength(1);
  });

  it("does not reserve empty banner space on a clean roster", async () => {
    mockRoster(DEFAULT_ROSTER);
    renderTab();
    await screen.findByRole("group", { name: "Rank for Stilgar" });
    expect(document.querySelector(".sp-access > .sp-note, .sp-access-save")).toBeNull();
  });

  it("clears the player search after adding a result", async () => {
    mockRoster(DEFAULT_ROSTER);
    vi.mocked(basesApi.permissionCandidates).mockResolvedValue({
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

describe("BasePermissionsTab ranks the editor cannot represent", () => {
  // permission_set_player_rank is a plain upsert, so a base the game wrote
  // directly can carry two rank-1 rows. Filtering the roster by rank would drop
  // the second from the screen while leaving it in the draft that Save submits.
  it("keeps a duplicate Owner row visible and removable", async () => {
    mockRoster([entry("4", "DarkShark", 1), entry("9", "Shadout", 1), entry("31", "Stilgar", 3)]);
    renderTab();

    expect(await screen.findByText("DarkShark", { selector: ".sp-access-name" })).toBeInTheDocument();
    // The second rank-1 row is on the roster rather than silently dropped.
    expect(screen.getByRole("group", { name: "Rank for Shadout" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove Shadout" })).toBeEnabled();
    expect(rows()).toHaveLength(3);
    expect(rankButton("Shadout").textContent).toBe("Owner");
  });

  it("resolves a duplicate Owner by promoting it", async () => {
    mockRoster([entry("4", "DarkShark", 1), entry("9", "Shadout", 1)]);
    renderTab();

    await pickRank("Shadout", "Owner");
    await waitFor(() => expect(ownerName()).toHaveTextContent("Shadout"));
    expect(rankButton("DarkShark").textContent).toBe("Co-Owner");
  });

  // listBasePermissions selects par.rank with no filter, and duneDb.js keeps a
  // `Rank ${n}` label fallback precisely because ranks outside 1-3 occur.
  it("surfaces a rank outside 1-3 instead of rendering a blank control", async () => {
    const odd = { ...entry("31", "Stilgar", 7 as never), label: "Rank 7" };
    mockRoster([entry("4", "DarkShark", 1), entry("29", "Yaida", 2), odd]);
    renderTab();

    expect(await screen.findByText("Rank 7")).toBeInTheDocument();
    // No segment claims to represent it.
    expect(rankButton("Stilgar").textContent).not.toBe("Owner");
    expect(rankButton("Stilgar").textContent).not.toBe("Co-Owner");
    expect(rankButton("Stilgar").textContent).not.toBe("Associate");
  });
});

describe("BasePermissionsTab ownerless state", () => {
  it("flags a base with no Owner and refuses to save it", async () => {
    mockRoster([entry("29", "Yaida", 2)]);
    renderTab();

    expect(await screen.findByRole("alert")).toHaveTextContent("This base has no Owner.");

    // Dirty but still unsaveable -- the missing Owner is the blocker, not the
    // absence of edits.
    await pickRank("Yaida", "Associate");
    await waitFor(() => expect(screen.getByRole("button", { name: "Revert" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Save Changes" })).toBeDisabled();
  });
});

// An unclaimed base has no dune.permission_actor row, so every rank write
// against it fails the permission_actor_rank foreign key. On screen it is
// indistinguishable from an ordinary ownerless base, and Transfer -- the
// control that exists to resolve ownerlessness -- was the shortest path to a
// raw PostgreSQL constraint error.
describe("BasePermissionsTab unclaimed base", () => {
  const UNCLAIMED = "This base is not claimed -- it has no dune.permission_actor row.";

  it("explains the unclaimed state and blocks every write, Transfer included", async () => {
    mockRoster([], { available: true, playerId: "900000201", name: "Server" }, {
      claimed: false,
      unclaimedReason: UNCLAIMED
    });
    renderTab();

    expect(await screen.findByText(UNCLAIMED)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Transfer to Server" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save Changes" })).not.toBeInTheDocument();
    // The generic "set an Owner" prompt would describe an action that cannot be
    // completed here, so the reason that can be acted on stands alone.
    expect(screen.queryByText(/This base has no Owner/)).not.toBeInTheDocument();
  });

  it("leaves the roster read-only rather than letting edits accumulate", async () => {
    mockRoster(DEFAULT_ROSTER, undefined, { claimed: false, unclaimedReason: UNCLAIMED });
    renderTab();

    await screen.findByText(UNCLAIMED);
    expect(rankButton("Yaida")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove Yaida" })).toBeDisabled();
  });

  // An API that predates the flag omits it. Reading that as unclaimed would
  // disable editing on every base it serves.
  it("treats a missing flag as claimed", async () => {
    mockRoster(DEFAULT_ROSTER);
    renderTab();

    await screen.findByText("DarkShark", { selector: ".sp-access-name" });
    expect(rankButton("Yaida")).toBeEnabled();
    expect(screen.getByRole("button", { name: "Remove Yaida" })).toBeEnabled();
  });
});

describe("BasePermissionsTab system custodian", () => {
  it("shows the custodian pill in the hero when the custodian owns the base", async () => {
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

  // The reason paragraph moved into the hero card when the standalone custodian
  // section was absorbed. It is the easiest thing to lose in that refactor.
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
    vi.mocked(basesApi.permissionCandidates).mockResolvedValue({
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

describe("BasePermissionsTab entry warnings", () => {
  // Only covered for an Associate before -- an Owner the game ignores is the
  // more urgent case, because the base is effectively unowned in-game.
  it("flags a non-canonical Owner from inside the hero card", async () => {
    mockRoster([entry("4", "DarkShark", 1, false), entry("29", "Yaida", 2)]);
    renderTab();

    const warning = await screen.findByLabelText("Ignored by the game");
    expect(rows()[0]).toContainElement(warning);
  });
});

describe("BasePermissionsTab saving", () => {
  it("disables every control while a save is in flight", async () => {
    mockRoster(DEFAULT_ROSTER);
    // Never resolves, so the saving state stays observable.
    vi.mocked(basesApi.setPermissions).mockReturnValue(new Promise(() => {}) as never);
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
    expect(basesApi.setPermissions).not.toHaveBeenCalled();
  });
});

describe("BasePermissionsTab load states", () => {
  it("reports loading, then the roster", async () => {
    mockRoster(DEFAULT_ROSTER);
    renderTab();
    expect(screen.getByText("Loading Permissions")).toBeInTheDocument();
    expect(await screen.findByRole("group", { name: "Rank for Stilgar" })).toBeInTheDocument();
  });

  it("offers a working Retry when the roster fails to load", async () => {
    vi.mocked(basesApi.permissions).mockRejectedValueOnce(new Error("Permissions are unavailable."));
    renderTab();

    expect(await screen.findByText(/Permissions are unavailable\./)).toBeInTheDocument();
    mockRoster(DEFAULT_ROSTER);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("group", { name: "Rank for Stilgar" })).toBeInTheDocument();
    expect(basesApi.permissions).toHaveBeenCalledTimes(2);
  });
});
