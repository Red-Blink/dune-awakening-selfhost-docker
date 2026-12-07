import { render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminApi, type LandsraadOverview } from "../../api/admin";
import { mapsApi } from "../../api/maps";
import { playersApi } from "../../api/players";
import { LandsraadPanel } from "./LandsraadPanel";

vi.mock("../../api/admin", () => ({ adminApi: { landsraad: vi.fn(), landsraadMilestonePreset: vi.fn() } }));
vi.mock("../../api/maps", () => ({ mapsApi: { userSettingsValues: vi.fn(), userSettingsRestartPending: vi.fn() } }));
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
