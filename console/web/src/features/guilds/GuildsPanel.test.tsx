import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { guildsApi, type GuildDirectory, type GuildPlayer } from "../../api/guilds";
import { chatApi } from "../../api/chat";
import { ToastStack, clearToasts } from "../../spatial/toasts";
import { csvCell } from "../../lib/csv";
import { GuildsPanel } from "./GuildsPanel";

vi.mock("../../api/guilds", () => ({ guildsApi: {
  directory: vi.fn(), overview: vi.fn(), bases: vi.fn(), vehicles: vi.fn(), storage: vi.fn(), landsraad: vi.fn(), changes: vi.fn(),
  edit: vi.fn(), setRank: vi.fn(), addMembers: vi.fn(), removeMembers: vi.fn(), acceptInvite: vi.fn(), withdrawInvite: vi.fn(), disband: vi.fn()
} }));
vi.mock("../../api/chat", () => ({ chatApi: { history: vi.fn() } }));

const DAY = 86_400_000;
const player = (playerId: string, name: string, extra: Partial<GuildPlayer> = {}): GuildPlayer => ({
  playerId, actorId: `9${playerId}`, name, online: false, lastSeen: new Date(Date.now() - DAY).toISOString(), map: "HaggaBasin",
  level: 10, factionId: 1, faction: "Atreides", contribution: 0, guildId: "", roleId: 0, ...extra
});
function directory(): GuildDirectory {
  return {
    permissions: { edit: true, rank: true, membership: true, disband: true },
    capabilities: { guilds: true, guildInvites: true, guildRename: true, guildDescription: true }, memberLimit: 4,
    guilds: [
      { id: "1", name: "Spice Guard", description: "Trade", factionId: 1, faction: "Atreides" },
      { id: "2", name: "Water Debt", description: "", factionId: 3, faction: "Neutral" }
    ],
    players: [
      player("10", "Kynes", { guildId: "1", roleId: 100, online: true }),
      player("20", "Vash", { guildId: "1", roleId: 50 }),
      player("30", "Chani", { guildId: "1", roleId: 1, lastSeen: new Date(Date.now() - 45 * DAY).toISOString() }),
      player("40", "Yueh", { guildId: "2", roleId: 1 }),
      player("50", "Duncan"),
      player("60", "Feyd", { factionId: 2, faction: "Harkonnen" })
    ],
    invites: [{ id: "7", guildId: "1", playerId: "50", senderId: "10" }]
  };
}
const ok = { supported: true };

beforeEach(() => {
  vi.clearAllMocks();
  clearToasts();
  vi.mocked(guildsApi.directory).mockImplementation(async () => directory());
  vi.mocked(guildsApi.overview).mockResolvedValue({ days: 14, changes: [{ at: new Date().toISOString(), guildId: "1", action: "add-members", playerIds: ["30"], roleId: 1, previousName: "", guildName: "" }], guilds: { 1: { bases: 3, itemTypes: 12, online: [1, 2, 4] }, 2: { bases: null, itemTypes: null, online: null } } });
  for (const view of [guildsApi.bases, guildsApi.storage, guildsApi.landsraad, guildsApi.changes]) vi.mocked(view).mockResolvedValue({ rows: [] });
  for (const run of [guildsApi.edit, guildsApi.setRank, guildsApi.addMembers, guildsApi.removeMembers, guildsApi.acceptInvite, guildsApi.withdrawInvite, guildsApi.disband]) vi.mocked(run).mockResolvedValue(ok);
});

const detail = () => screen.getByRole("region", { name: "Spice Guard" });
const topDialog = () => screen.getAllByRole("dialog").at(-1)!;
function renderPanel() {
  const onError = vi.fn();
  render(<><GuildsPanel onError={onError} /><ToastStack /></>);
  return { onError };
}
async function openGuild(section?: string) {
  fireEvent.click(await screen.findByRole("button", { name: "Spice Guard" }));
  if (section === "Members" || !section) return;
  fireEvent.click(screen.getByRole("tab", { name: section }));
}
// Opens a menu by its button and picks one entry.
function choose(menu: string | RegExp, item: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name: menu }));
  const name = typeof item === "string" ? new RegExp(`^${item}`) : item;
  fireEvent.click(screen.queryByRole("menuitem", { name }) || screen.getByRole("menuitemradio", { name }));
}
const memberRow = (name: string) => within(detail()).getByText(name, { selector: "strong" }).closest<HTMLElement>(".sp-row")!;
function chooseRank(name: string, rank: string) {
  const row = memberRow(name);
  fireEvent.click(within(row).getByRole("button", { name: /^(Leader|Officer|Member)$/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: new RegExp(`^${rank}`) }));
}

describe("guild list", () => {
  it("finds a guild through one of its members", async () => {
    renderPanel();
    fireEvent.change(await screen.findByLabelText("Search Guild or Member"), { target: { value: "chani" } });
    expect(screen.getByRole("button", { name: "Spice Guard" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Water Debt" })).toBeNull();
    expect(screen.getByText("Member: Chani")).toBeInTheDocument();
  });

  it("filters guilds without a leader", async () => {
    renderPanel();
    await screen.findByRole("button", { name: "Spice Guard" });
    choose("Sort and Filter", "Without a Leader (1)".replace(/[()]/g, "\\$&"));
    expect(screen.queryByRole("button", { name: "Spice Guard" })).toBeNull();
    expect(screen.getByText("No Leader")).toBeInTheDocument();
  });

  it("explains an unsupported database", async () => {
    vi.mocked(guildsApi.directory).mockResolvedValue({ capabilities: { guilds: false }, reason: "Missing dune.guilds", memberLimit: null });
    renderPanel();
    expect(await screen.findByText("Missing dune.guilds")).toBeInTheDocument();
  });

  it("accepts an invite for the player", async () => {
    renderPanel();
    await screen.findByRole("button", { name: "Spice Guard" });
    choose(/^Invite of/, "Accept for Player");
    expect(guildsApi.acceptInvite).not.toHaveBeenCalled();
    fireEvent.click(within(topDialog()).getByRole("button", { name: "Accept Invite" }));
    await waitFor(() => expect(guildsApi.acceptInvite).toHaveBeenCalledWith("1", "7"));
  });

  it("can cancel an invite withdrawal without changing the guild", async () => {
    renderPanel();
    await screen.findByRole("button", { name: "Spice Guard" });
    choose(/^Invite of/, "Withdraw Invite");
    fireEvent.click(within(topDialog()).getByRole("button", { name: "Cancel" }));
    expect(guildsApi.withdrawInvite).not.toHaveBeenCalled();
    choose(/^Invite of/, "Withdraw Invite");
    fireEvent.click(within(topDialog()).getByRole("button", { name: "Withdraw Invite" }));
    await waitFor(() => expect(guildsApi.withdrawInvite).toHaveBeenCalledWith("1", "7"));
  });

  it("lists an invited character once, with the invite and the other guilds in one menu", async () => {
    renderPanel();
    await screen.findByRole("button", { name: "Spice Guard" });
    const open = screen.getByRole("button", { name: /^Invite of/ });
    const name = open.getAttribute("aria-label")!.replace("Invite of ", "");
    expect(screen.getAllByText(name, { selector: "strong" })).toHaveLength(1);
    fireEvent.click(open);
    expect(screen.getByRole("menuitem", { name: /^Withdraw Invite/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^Add to Water Debt/ })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /^Add to Spice Guard/ })).toBeNull();
  });

  it("shows the recorded numbers and says so when there are none", async () => {
    renderPanel();
    const card = await screen.findByRole("button", { name: "Spice Guard" });
    expect(await within(card).findByText("Peak 4")).toBeInTheDocument();
    expect(within(card).getByText("Bases").nextElementSibling).toHaveTextContent("3");
    expect(within(card).getByText("Storage").nextElementSibling).toHaveTextContent("12");
    const other = screen.getByRole("button", { name: "Water Debt" });
    expect(within(other).getByText("Member Slots")).toBeInTheDocument();
    expect(within(other).getByText("Bases").nextElementSibling).toHaveTextContent("–");
    expect(screen.getByText("Chani joined Spice Guard")).toBeInTheDocument();
  });

  it("adds a player without a guild and can undo it", async () => {
    renderPanel();
    await screen.findByRole("button", { name: "Spice Guard" });
    fireEvent.click(screen.getByRole("button", { name: "Add Feyd to a Guild" }));
    expect(screen.getByRole("menuitem", { name: /Add to Spice Guard/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to Water Debt" }));
    await waitFor(() => expect(guildsApi.addMembers).toHaveBeenCalledWith("2", ["60"], 1));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(guildsApi.removeMembers).toHaveBeenCalledWith("2", ["60"]));
  });

  it("keeps formulas out of the CSV export", () => {
    expect(csvCell("=1+1")).toBe("\"'=1+1\"");
    expect(csvCell('A "B"')).toBe('"A ""B"""');
  });
});

describe("guild page", () => {
  it("shows all sections inline and returns to the original guild with search intact", async () => {
    renderPanel();
    fireEvent.change(await screen.findByLabelText("Search Guild or Member"), { target: { value: "chani" } });
    await openGuild();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(detail()).getAllByRole("tab")).toHaveLength(8);
    expect(screen.getByRole("button", { name: "Back to Guilds" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Back to Guilds" }));
    expect(screen.getByLabelText("Search Guild or Member")).toHaveValue("chani");
    expect(screen.getByRole("button", { name: "Spice Guard" })).toHaveFocus();
  });

  it("sets a rank at once and can undo it", async () => {
    renderPanel();
    await openGuild("Members");
    chooseRank("Chani", "Officer");
    await waitFor(() => expect(guildsApi.setRank).toHaveBeenCalledWith("1", ["30"], 50));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(guildsApi.setRank).toHaveBeenLastCalledWith("1", ["30"], 1));
  });

  it("removes several picked members after asking", async () => {
    renderPanel();
    await openGuild();
    fireEvent.click(screen.getByRole("button", { name: "Select Several" }));
    expect(screen.getByRole("checkbox", { name: "Select Kynes" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Select All" }));
    fireEvent.click(within(screen.getByRole("region", { name: "Selected Members" })).getByRole("button", { name: "Remove" }));
    fireEvent.click(within(topDialog()).getByRole("button", { name: "Remove 2 Members" }));
    await waitFor(() => expect(guildsApi.removeMembers).toHaveBeenCalledWith("1", ["20", "30"]));
  });

  it("asks before the leader changes", async () => {
    renderPanel();
    await openGuild("Members");
    chooseRank("Vash", "Leader");
    const dialog = topDialog();
    expect(within(dialog).getByText("Kynes becomes Officer")).toBeInTheDocument();
    expect(guildsApi.setRank).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Transfer Leadership" }));
    await waitFor(() => expect(guildsApi.setRank).toHaveBeenCalledWith("1", ["20"], 100));
  });

  it("removes only the inactive members left checked", async () => {
    renderPanel();
    await openGuild("Settings");
    fireEvent.click(screen.getByRole("button", { name: "Review List" }));
    fireEvent.click(within(topDialog()).getByRole("button", { name: "Remove Member" }));
    await waitFor(() => expect(guildsApi.removeMembers).toHaveBeenCalledWith("1", ["30"]));
  });

  it("shows why a player cannot join and keeps a failed dialog open", async () => {
    vi.mocked(guildsApi.addMembers).mockRejectedValue(new Error("This guild is full."));
    renderPanel();
    await openGuild();
    fireEvent.click(screen.getByRole("button", { name: "Add Member" }));
    const dialog = topDialog();
    expect(within(dialog).getByRole("checkbox", { name: /Feyd/ })).toBeDisabled();
    expect(within(dialog).getByText("Different Faction")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Duncan/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Add to Guild" }));
    expect(await within(dialog).findByText("This guild is full.")).toBeInTheDocument();
    expect(guildsApi.addMembers).toHaveBeenCalledWith("1", ["50"], 1);
  });

  it("keeps what is typed in a dialog when the list refreshes", async () => {
    renderPanel();
    await openGuild("Settings");
    fireEvent.change(screen.getByRole("textbox", { name: /^Guild Name/ }), { target: { value: "Half Typed" } });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await waitFor(() => expect(vi.mocked(guildsApi.directory).mock.calls.length).toBeGreaterThan(1));
    expect(screen.getByRole("textbox", { name: /^Guild Name/ })).toHaveValue("Half Typed");
  });

  it("checks a new name and sends only what changed", async () => {
    renderPanel();
    await openGuild("Settings");
    const dialog = detail();
    const name = within(dialog).getByRole("textbox", { name: /^Guild Name/ });
    const save = within(dialog).getByRole("button", { name: "Save Guild" });
    for (const [value, reason] of [["water debt", /already uses this name/], ['A"B', /Quotation marks/], [" ", /Enter a name/]] as const) {
      fireEvent.change(name, { target: { value } });
      expect(within(dialog).getByText(reason)).toBeVisible();
      expect(save).toBeDisabled();
    }
    fireEvent.change(name, { target: { value: "Spice Riders" } });
    fireEvent.click(save);
    await waitFor(() => expect(guildsApi.edit).toHaveBeenCalledWith("1", { name: "Spice Riders" }));
  });

  it("keeps guild details readable without enabling unavailable mutations", async () => {
    vi.mocked(guildsApi.directory).mockResolvedValue({ ...directory(), permissions: undefined });
    renderPanel();
    await openGuild("Members");
    expect(within(memberRow("Chani")).getByRole("button", { name: "Member" })).toBeDisabled();
    expect(within(memberRow("Chani")).getByRole("button", { name: "Remove" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Select Several" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add Member" })).toBeDisabled();
    fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
    expect(screen.getByRole("textbox", { name: /^Guild Name/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save Guild" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Disband Guild" })).toBeDisabled();
  });

  it("disbands only after the name is typed", async () => {
    renderPanel();
    await openGuild("Settings");
    fireEvent.click(screen.getByRole("button", { name: "Disband Guild" }));
    const dialog = topDialog();
    const confirm = within(dialog).getByRole("button", { name: "Disband Guild" });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Spice Guard" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(guildsApi.disband).toHaveBeenCalledWith("1", "DISBAND GUILD"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Without a Guild")).toBeInTheDocument();
  });

  it("shows only messages of this guild", async () => {
    const row = { id: "a", capturedAt: new Date().toISOString(), channel: "Guild", sender: "x", senderName: "Kynes", contextName: "", text: "Ours", context: "1" };
    vi.mocked(chatApi.history).mockResolvedValue({ settings: { enabled: true, retentionDays: 7 }, rows: [row, { ...row, id: "b", context: "12", text: "Theirs" }] } as never);
    renderPanel();
    await openGuild("Guild Chat");
    expect(await screen.findByText("Ours")).toBeInTheDocument();
    expect(screen.queryByText("Theirs")).toBeNull();
  });
});
