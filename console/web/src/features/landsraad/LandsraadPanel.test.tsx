import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminApi, type LandsraadOverview } from "../../api/admin";
import { mapsApi } from "../../api/maps";
import { playersApi } from "../../api/players";
import { LandsraadPanel } from "./LandsraadPanel";

vi.mock("../../api/admin", () => ({ adminApi: {
  landsraad: vi.fn(), landsraadBoard: vi.fn(), landsraadDecrees: vi.fn(), landsraadMilestonePreset: vi.fn(), setLandsraadTaskGoal: vi.fn(), setLandsraadTermTaskGoals: vi.fn(), setLandsraadRewardTier: vi.fn(), setLandsraadPlayerContribution: vi.fn()
} }));
vi.mock("../../api/maps", () => ({ mapsApi: { userSettingsValues: vi.fn(), saveUserSettings: vi.fn(), userSettingsRestartPending: vi.fn() } }));
vi.mock("../../api/players", () => ({ playersApi: { listAll: vi.fn() } }));

function overview(overrides: Partial<LandsraadOverview> = {}): LandsraadOverview {
  return {
    capabilities: { landsraad: true, rewards: true },
    term: {
      term_id: 42, start_time: "", end_time: "", reigning_faction: "Atreides",
      active_decree: "ExperienceRateIncrease", elected_decree: "", winning_faction: ""
    },
    decrees: [],
    tasks: [
      { task_id: "601", board_index: 0, house_name: "DA_HouseAlexin", display_name: "Alexin", goal_amount: 56000, faction_progress: 100, completed: false },
      { task_id: "602", board_index: 1, house_name: "DA_HouseNobodyKnown", display_name: "NobodyKnown", goal_amount: 56000, faction_progress: 0, completed: false }
    ],
    rewards: [{ row_locator: "(0,1)", task_id: "601", threshold: 700, template_id: "SolarisCoin", amount: 10000 }],
    ...overrides
  };
}

function renderPanel() {
  render(<LandsraadPanel confirmAction={vi.fn().mockResolvedValue(true)} onError={vi.fn()} restartGate={vi.fn()} />);
}

// Buttons that change every house or global rules ask once more in place.
function confirmClick(button: HTMLElement) {
  fireEvent.click(button);
  fireEvent.click(button);
}

async function openHouse(name: string, tab: "Contributions" | "Rewards" | "Goal") {
  fireEvent.click(await screen.findByRole("button", { name: `Open House ${name}` }));
  const dialog = within(screen.getByRole("dialog", { name }));
  fireEvent.click(dialog.getByRole("tab", { name: new RegExp(`^${tab}`) }));
  return dialog;
}

const closeHouse = () => fireEvent.click(screen.getByRole("button", { name: "Close Details" }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(adminApi.landsraad).mockResolvedValue(overview());
  vi.mocked(adminApi.landsraadMilestonePreset).mockResolvedValue({
    preset: { enabled: false, goalAmount: 0, thresholds: [], lastAppliedTermId: null, lastAppliedAt: "", lastResult: "" }
  });
  vi.mocked(adminApi.landsraadBoard).mockResolvedValue({ termId: "42", startsAt: null, endsAt: null, factions: [], contributors: [], lastVote: null });
  vi.mocked(adminApi.landsraadDecrees).mockResolvedValue({ rotation: [], decrees: [] });
  vi.mocked(playersApi.listAll).mockResolvedValue({ rows: [] } as never);
  vi.mocked(mapsApi.userSettingsValues).mockResolvedValue({ stdout: "" } as never);
  vi.mocked(mapsApi.userSettingsRestartPending).mockResolvedValue({ pending: false });
});

const PLACEHOLDER = "/images/items/image-unavailable.png";

describe("Landsraad schedule", () => {
  async function openSchedule() {
    vi.mocked(mapsApi.userSettingsValues).mockResolvedValue({ stdout: [
      "landsraad_follow_coriolis\tTrue", "landsraad_cycle_duration_seconds\t604800",
      "landsraad_voting_period_seconds\t118500", "landsraad_suspended_period_seconds\t300",
      "landsraad_player_voting_enabled\tTrue"
    ].join("\n") } as never);
    vi.mocked(mapsApi.saveUserSettings).mockResolvedValue({ task: { status: "succeeded" } } as never);
    renderPanel();
    fireEvent.click(await screen.findByRole("tab", { name: "Cycle" }));
    await screen.findByText("33h");
    return within(screen.getByRole("group", { name: "Cycle" }));
  }

  it("uses minutes for exact voting times and omits the hidden independent duration", async () => {
    const cycle = await openSchedule();
    expect(cycle.queryByLabelText(/Cycle Duration/)).toBeNull();
    expect(cycle.queryByLabelText(/Voting Starts Before/)).toBeNull();
    const toggle = cycle.getByRole("switch", { name: "Follow Coriolis Schedule" });
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(cycle.getByText("32h 55m")).toBeTruthy();
    fireEvent.change(cycle.getByLabelText(/Cycle Duration/), { target: { value: "10" } });
    fireEvent.click(toggle);
    fireEvent.change(cycle.getByLabelText(/Voting Period/), { target: { value: "90" } });
    expect(cycle.getByText("1h 35m")).toBeTruthy();
    confirmClick(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(mapsApi.saveUserSettings).toHaveBeenCalledWith({
      scope: "global", restart: false, values: { landsraad_voting_period_seconds: "5400" }
    }));
  });

  it("saves an independent ten-day term and blocks a voting window longer than the cycle", async () => {
    const cycle = await openSchedule();
    fireEvent.click(cycle.getByRole("switch", { name: "Follow Coriolis Schedule" }));
    fireEvent.change(cycle.getByLabelText(/Cycle Duration/), { target: { value: "10" } });
    const voting = cycle.getByLabelText(/Voting Period/);
    fireEvent.change(voting, { target: { value: "14400" } });
    confirmClick(screen.getByRole("button", { name: "Save Changes" }));
    expect(mapsApi.saveUserSettings).not.toHaveBeenCalled();
    fireEvent.change(voting, { target: { value: "1975" } });
    confirmClick(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(mapsApi.saveUserSettings).toHaveBeenCalledWith({
      scope: "global", restart: false, values: { landsraad_follow_coriolis: "False", landsraad_cycle_duration_seconds: "864000" }
    }));
  });
});

describe("LandsraadPanel drafts", () => {
  it("keeps a failed goal draft and preserves other rows while saving a goal", async () => {
    let finishSave = () => {};
    const save = vi.mocked(adminApi.setLandsraadTaskGoal);
    save.mockRejectedValueOnce(new Error("Unable to save goal")).mockImplementationOnce(() => new Promise((resolve) => {
      finishSave = () => resolve({} as never);
    }));
    renderPanel();

    let house = await openHouse("NobodyKnown", "Goal");
    fireEvent.change(house.getByLabelText(/^Goal of This House/), { target: { value: "72000" } });
    closeHouse();
    house = await openHouse("Alexin", "Goal");
    fireEvent.change(house.getByLabelText(/^Goal of This House/), { target: { value: "64000" } });
    expect(screen.getByText("You have unsaved Landsraad changes.")).toBeInTheDocument();
    fireEvent.click(house.getByRole("button", { name: "Save Goal" }));
    expect(await house.findByText("Unable to save goal")).toBeInTheDocument();
    expect(house.getByLabelText(/^Goal of This House/)).toHaveValue(64000);

    fireEvent.click(house.getByRole("button", { name: "Save Goal" }));
    closeHouse();
    house = await openHouse("NobodyKnown", "Goal");
    expect(house.getByRole("button", { name: "Save Goal" })).toBeDisabled();
    fireEvent.click(house.getByRole("button", { name: "Save Goal" }));
    expect(save.mock.calls).toEqual([["601", 64000], ["601", 64000]]);
    closeHouse();
    house = await openHouse("Alexin", "Goal");
    const reloaded = overview();
    reloaded.tasks[0].goal_amount = 64000;
    vi.mocked(adminApi.landsraad).mockResolvedValueOnce(reloaded);
    finishSave();
    expect(await house.findByText("Goal Saved")).toBeInTheDocument();
    expect(house.getByLabelText(/^Goal of This House/)).toHaveValue(64000);
    closeHouse();
    house = await openHouse("NobodyKnown", "Goal");
    expect(house.getByLabelText(/^Goal of This House/)).toHaveValue(72000);
    expect(screen.getByText("You have unsaved Landsraad changes.")).toBeInTheDocument();
  });

  it("asks in place before setting every goal of the term", async () => {
    vi.mocked(adminApi.setLandsraadTermTaskGoals).mockResolvedValue({ ok: true, updatedRows: 2 });
    renderPanel();
    fireEvent.change(await screen.findByLabelText("Set All Current Goals"), { target: { value: "80000" } });
    const apply = screen.getByRole("button", { name: "Apply To Term" });
    fireEvent.click(apply);
    expect(apply).toHaveTextContent("Update Every Goal?");
    expect(adminApi.setLandsraadTermTaskGoals).not.toHaveBeenCalled();
    fireEvent.click(apply);
    await waitFor(() => expect(adminApi.setLandsraadTermTaskGoals).toHaveBeenCalledWith(42, 80000));
  });

  it("requires a contribution amount after switching targets and clears it on success", async () => {
    vi.mocked(adminApi.landsraad).mockResolvedValue(overview({
      capabilities: { landsraad: true, rewards: true, playerContributions: true }
    }));
    vi.mocked(playersApi.listAll).mockResolvedValue({ rows: [{ actor_id: "100", name: "First" }] } as never);
    vi.mocked(adminApi.setLandsraadPlayerContribution).mockResolvedValue({} as never);
    renderPanel();

    let house = await openHouse("Alexin", "Contributions");
    const amount = () => house.getByRole("spinbutton", { name: "Contribution" });
    const save = () => house.getByRole("button", { name: "Set Contribution" });
    fireEvent.change(amount(), { target: { value: "300" } });
    closeHouse();
    house = await openHouse("NobodyKnown", "Contributions");
    expect(amount()).toHaveValue(null);
    expect(save()).toBeDisabled();
    fireEvent.change(amount(), { target: { value: "0" } });
    fireEvent.click(save());
    expect(await house.findByText("Contribution Saved And Totals Recalculated")).toBeInTheDocument();
    expect(adminApi.setLandsraadPlayerContribution).toHaveBeenCalledTimes(1);
    expect(adminApi.setLandsraadPlayerContribution).toHaveBeenCalledWith({ playerId: "100", taskId: "602", amount: 0 });
    expect(amount()).toHaveValue(null);
  });
});

describe("LandsraadPanel pictures", () => {
  it("shows each house's symbol beside its name, and the placeholder for a house the game has no symbol for", async () => {
    renderPanel();

    const rows = [await screen.findByRole("button", { name: "Open House Alexin" }), screen.getByRole("button", { name: "Open House NobodyKnown" })];
    const alexin = rows[0].querySelector("img") as HTMLImageElement;
    expect(alexin.getAttribute("src")).toBe("/images/landsraad/houses/T_UI_IconsLandsraadFactionHouseAlexin_D.png");
    expect(alexin.getAttribute("alt")).toBe("");
    expect(within(rows[0]).getByText("Alexin")).toBeInTheDocument();
    const unknown = rows[1].querySelector("img") as HTMLImageElement;
    expect(unknown.getAttribute("src")).toBe(PLACEHOLDER);
    expect(within(rows[1]).getByText("NobodyKnown")).toBeInTheDocument();
  });

  it("edits a house's reward milestones next to its symbol", async () => {
    vi.mocked(adminApi.setLandsraadRewardTier).mockResolvedValue({ ok: true });
    renderPanel();
    const house = await openHouse("Alexin", "Rewards");
    expect(screen.getByRole("dialog").querySelector("img")?.getAttribute("src")).toBe("/images/landsraad/houses/T_UI_IconsLandsraadFactionHouseAlexin_D.png");
    expect(house.getByLabelText("Threshold")).toHaveValue(700);
    fireEvent.change(house.getByLabelText("Amount"), { target: { value: "12000" } });
    fireEvent.click(house.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(adminApi.setLandsraadRewardTier).toHaveBeenCalledWith({ rowLocator: "(0,1)", taskId: "601", threshold: 700, newThreshold: 700, templateId: "SolarisCoin", amount: 12000 }));
  });

  it("counts down only when the database names a time zone", async () => {
    vi.mocked(adminApi.landsraad).mockResolvedValue(overview({ term: { term_id: 44, start_time: "2020-01-01 00:00:00", end_time: "2999-01-01 00:00:00" } }));
    const view = render(<LandsraadPanel confirmAction={vi.fn()} onError={vi.fn()} restartGate={vi.fn()} />);
    await screen.findByText("Term 44");
    expect(screen.queryByText("until the term ends")).toBeNull();
    view.unmount();
    vi.mocked(adminApi.landsraad).mockResolvedValue(overview({ term: { term_id: 45, start_time: "2020-01-01 00:00:00+00", end_time: "2999-01-01 00:00:00+00" } }));
    renderPanel();
    expect(await screen.findByText("until the term ends")).toBeInTheDocument();
  });

  it("shows the active decree's picture and readable name, and plain None where no decree is set", async () => {
    const view = render(<LandsraadPanel confirmAction={vi.fn()} onError={vi.fn()} restartGate={vi.fn()} />);
    const active = await screen.findByText("Experience Rate Increase");
    expect(active).toHaveAttribute("title", "ExperienceRateIncrease");
    const card = active.closest("section") as HTMLElement;
    expect(card.querySelector("img")?.getAttribute("src")).toBe("/images/landsraad/decrees/T_UI_LandsraadDecree_XP_D.png");
    view.unmount();

    vi.mocked(adminApi.landsraad).mockResolvedValue(overview({ term: { term_id: 43, active_decree: "", elected_decree: "" } }));
    renderPanel();
    const none = await screen.findByText("None");
    expect(none.closest("section")?.querySelector("img")).toBeNull();
  });

  it("draws a plain symbol for a decree id the game table does not have", async () => {
    vi.mocked(adminApi.landsraad).mockResolvedValue(overview({ term: { term_id: 43, active_decree: "SomeFutureDecree", elected_decree: "CraftingCostReduced" } }));
    renderPanel();
    expect((await screen.findByText("Some Future Decree")).closest("section")?.querySelector("img")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Last Vote" }));
    const elected = screen.getByText("Crafting Cost Reduced").closest(".sp-landsraad-decree") as HTMLElement;
    expect(elected.querySelector("img")?.getAttribute("src")).toBe("/images/landsraad/decrees/T_UI_LandsraadDecree_Choam_D.png");
  });
});

describe("LandsraadPanel board data", () => {
  it("races both factions, names winners and close races, and keeps one bar without the split", async () => {
    const tasks = overview().tasks;
    vi.mocked(adminApi.landsraad).mockResolvedValue(overview({ tasks: [{ ...tasks[0], completed: true, winning_faction: "Atreides" }, tasks[1]] }));
    vi.mocked(adminApi.landsraadBoard).mockResolvedValue({ termId: "42", startsAt: null, endsAt: null, lastVote: null,
      factions: [{ taskId: "601", faction: "Atreides", amount: 56000 }, { taskId: "601", faction: "Harkonnen", amount: 900 }, { taskId: "602", faction: "Atreides", amount: 9000 }, { taskId: "602", faction: "Harkonnen", amount: 10000 }],
      contributors: [{ taskId: "601", playerId: "7", name: "Chani", faction: "Atreides", amount: 8000 }] });
    const view = render(<LandsraadPanel confirmAction={vi.fn()} onError={vi.fn()} restartGate={vi.fn()} />);
    const won = await screen.findByRole("button", { name: "Open House Alexin" }), close = screen.getByRole("button", { name: "Open House NobodyKnown" });
    expect(won).toHaveTextContent("Atreides won");
    expect(close).toHaveTextContent("Close Race");
    expect(within(close).getByRole("meter", { name: "Harkonnen" })).toHaveAttribute("aria-valuenow", "10000");
    expect(screen.getByRole("img", { name: "1 houses for Atreides, 0 for Harkonnen, 1 open" })).toBeInTheDocument();
    expect((await openHouse("Alexin", "Contributions")).getByText("Chani")).toBeInTheDocument();
    view.unmount();

    // Data of another term, or a failed request, never decorates this one.
    vi.mocked(adminApi.landsraadBoard).mockRejectedValue(new Error("offline"));
    renderPanel();
    const single = await screen.findByRole("button", { name: "Open House NobodyKnown" });
    expect(within(single).getAllByRole("meter")).toHaveLength(1);
    expect(single).toHaveTextContent("No Leader Yet");
  });

  it("shows the rotation for the next vote and the recorded votes of the last one", async () => {
    vi.mocked(adminApi.landsraadDecrees).mockResolvedValue({ rotation: ["CraftingCostReduced"], decrees: [
      { name: "CraftingCostReduced", weight: 2.5, disabled: false, inRotation: true, active: false, elected: false },
      { name: "MeleeDamageIncreased", weight: 1, disabled: true, inRotation: false, active: false, elected: false }] });
    vi.mocked(adminApi.landsraadBoard).mockResolvedValue({ termId: "42", startsAt: null, endsAt: null, factions: [], contributors: [], lastVote: { termId: "41", decrees: [{ name: "MeleeDamageIncreased", votes: 3 }, { name: "CraftingCostReduced", votes: 1 }] } });
    renderPanel();
    expect(await screen.findByText("Crafting Cost Reduced")).toBeInTheDocument();
    expect(screen.queryByText("Melee Damage Increased")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View All Decrees" }));
    expect(within(screen.getByRole("dialog")).getByText("Disabled, Weight 1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Last Vote", hidden: true }));
    expect(screen.getByText("75%")).toBeInTheDocument();
    expect(screen.getByText("Term 41, 4 votes.")).toBeInTheDocument();
  });
});
