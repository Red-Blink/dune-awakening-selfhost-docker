import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminApi, type LandsraadOverview } from "../../api/admin";
import { mapsApi } from "../../api/maps";
import { playersApi } from "../../api/players";
import { LandsraadPanel } from "./LandsraadPanel";

vi.mock("../../api/admin", () => ({ adminApi: {
  landsraad: vi.fn(), landsraadMilestonePreset: vi.fn(), setLandsraadTaskGoal: vi.fn(), setLandsraadPlayerContribution: vi.fn()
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

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(adminApi.landsraad).mockResolvedValue(overview());
  vi.mocked(adminApi.landsraadMilestonePreset).mockResolvedValue({
    preset: { enabled: false, goalAmount: 0, thresholds: [], lastAppliedTermId: null, lastAppliedAt: "", lastResult: "" }
  });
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
    await screen.findByText("33h");
    return within(screen.getByRole("group", { name: "Cycle" }));
  }

  it("uses minutes for exact voting times and omits the hidden independent duration", async () => {
    const cycle = await openSchedule();
    expect(cycle.queryByLabelText(/Cycle Duration/)).toBeNull();
    expect(cycle.queryByLabelText(/Voting Starts Before/)).toBeNull();
    const toggle = cycle.getByLabelText("Follow Coriolis Schedule");
    fireEvent.change(toggle, { target: { value: "False" } });
    expect(cycle.getByText("32h 55m")).toBeTruthy();
    fireEvent.change(cycle.getByLabelText(/Cycle Duration/), { target: { value: "10" } });
    fireEvent.change(toggle, { target: { value: "True" } });
    fireEvent.change(cycle.getByLabelText(/Voting Period/), { target: { value: "90" } });
    expect(cycle.getByText("1h 35m")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(mapsApi.saveUserSettings).toHaveBeenCalledWith({
      scope: "global", restart: false, values: { landsraad_voting_period_seconds: "5400" }
    }));
  });

  it("saves an independent ten-day term and blocks a voting window longer than the cycle", async () => {
    const cycle = await openSchedule();
    fireEvent.change(cycle.getByLabelText("Follow Coriolis Schedule"), { target: { value: "False" } });
    fireEvent.change(cycle.getByLabelText(/Cycle Duration/), { target: { value: "10" } });
    const voting = cycle.getByLabelText(/Voting Period/);
    fireEvent.change(voting, { target: { value: "14400" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(mapsApi.saveUserSettings).not.toHaveBeenCalled();
    fireEvent.change(voting, { target: { value: "1975" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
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

    const first = within((await screen.findByText("Alexin", { selector: ".landsraad-task-table span span" })).closest("tr")!);
    const second = within(screen.getByText("NobodyKnown", { selector: ".landsraad-task-table span span" }).closest("tr")!);
    const firstGoal = first.getByRole("spinbutton");
    const secondGoal = second.getByRole("spinbutton");
    fireEvent.change(firstGoal, { target: { value: "64000" } });
    fireEvent.change(secondGoal, { target: { value: "72000" } });
    expect(screen.getByText("You have unsaved Landsraad changes.")).toBeInTheDocument();
    fireEvent.click(first.getByRole("button", { name: "Save" }));
    expect(await first.findByText("Unable to save goal")).toBeInTheDocument();
    expect(firstGoal).toHaveValue(64000);

    fireEvent.click(first.getByRole("button", { name: "Save" }));
    expect(second.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.click(second.getByRole("button", { name: "Save" }));
    expect(save.mock.calls).toEqual([["601", 64000], ["601", 64000]]);
    const reloaded = overview();
    reloaded.tasks[0].goal_amount = 64000;
    vi.mocked(adminApi.landsraad).mockResolvedValueOnce(reloaded);
    finishSave();
    expect(await first.findByText("Goal Saved")).toBeInTheDocument();
    expect(firstGoal).toHaveValue(64000);
    expect(secondGoal).toHaveValue(72000);
    expect(screen.getByText("You have unsaved Landsraad changes.")).toBeInTheDocument();
  });

  it("requires a contribution amount after switching targets and clears it on success", async () => {
    vi.mocked(adminApi.landsraad).mockResolvedValue(overview({
      capabilities: { landsraad: true, rewards: true, playerContributions: true }
    }));
    vi.mocked(playersApi.listAll).mockResolvedValue({ rows: [{ actor_id: "100", name: "First" }] } as never);
    vi.mocked(adminApi.setLandsraadPlayerContribution).mockResolvedValue({} as never);
    renderPanel();

    const form = within((await screen.findByRole("heading", { name: "Player Contribution" })).parentElement!);
    const amount = form.getByRole("spinbutton", { name: "Contribution" });
    const save = form.getByRole("button", { name: "Save" });
    fireEvent.change(amount, { target: { value: "300" } });
    fireEvent.change(form.getByRole("combobox", { name: "Task" }), { target: { value: "602" } });
    expect(amount).toHaveValue(null);
    expect(save).toBeDisabled();
    fireEvent.change(amount, { target: { value: "0" } });
    fireEvent.click(save);
    expect(await form.findByText("Contribution Saved And Totals Recalculated")).toBeInTheDocument();
    expect(adminApi.setLandsraadPlayerContribution).toHaveBeenCalledWith({ playerId: "100", taskId: "602", amount: 0 });
    expect(amount).toHaveValue(null);
  });
});

describe("LandsraadPanel pictures", () => {
  it("shows each house's symbol beside its name, and the placeholder for a house the game has no symbol for", async () => {
    renderPanel();

    const rows = await waitFor(() => {
      const found = Array.from(document.querySelectorAll(".landsraad-task-table tbody tr"));
      expect(found.length).toBe(2);
      return found;
    });
    const alexin = rows[0].querySelector(".game-picture img") as HTMLImageElement;
    expect(alexin.getAttribute("src")).toBe("/images/landsraad/houses/T_UI_IconsLandsraadFactionHouseAlexin_D.png");
    expect(alexin.getAttribute("alt")).toBe("");
    expect(within(rows[0] as HTMLElement).getByText("Alexin")).toBeInTheDocument();
    const unknown = rows[1].querySelector(".game-picture img") as HTMLImageElement;
    expect(unknown.getAttribute("src")).toBe(PLACEHOLDER);
    expect(within(rows[1] as HTMLElement).getByText("NobodyKnown")).toBeInTheDocument();
  });

  it("shows the house symbol in the reward milestones too", async () => {
    renderPanel();

    const row = await waitFor(() => {
      const found = document.querySelector(".landsraad-reward-table tbody tr");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(row.querySelector(".game-picture img")?.getAttribute("src")).toBe("/images/landsraad/houses/T_UI_IconsLandsraadFactionHouseAlexin_D.png");
  });

  it("shows the active decree's picture, and plain None where no decree is set", async () => {
    renderPanel();

    const active = (await screen.findByText("Active Decree")).closest("span") as HTMLElement;
    expect(within(active).getByText("ExperienceRateIncrease")).toBeInTheDocument();
    expect(active.querySelector(".game-picture.wide img")?.getAttribute("src")).toBe("/images/landsraad/decrees/T_UI_LandsraadDecree_XP_D.png");
    const elected = screen.getByText("Elected Decree").closest("span") as HTMLElement;
    expect(within(elected).getByText("None")).toBeInTheDocument();
    expect(elected.querySelector("img")).toBeNull();
  });

  it("uses the placeholder for a decree id the game table does not have", async () => {
    vi.mocked(adminApi.landsraad).mockResolvedValue(overview({
      term: { term_id: 43, active_decree: "SomeFutureDecree", elected_decree: "CraftingCostReduced" }
    }));
    renderPanel();

    const active = (await screen.findByText("Active Decree")).closest("span") as HTMLElement;
    expect(active.querySelector(".game-picture img")?.getAttribute("src")).toBe(PLACEHOLDER);
    const elected = screen.getByText("Elected Decree").closest("span") as HTMLElement;
    expect(elected.querySelector(".game-picture img")?.getAttribute("src")).toBe("/images/landsraad/decrees/T_UI_LandsraadDecree_Choam_D.png");
  });
});
