import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminApi } from "../../api/admin";
import { playersApi } from "../../api/players";
import { openSection } from "./openSection";
import { CharacterAdminUI } from "./CharacterAdminUI";

vi.mock("../../api/admin", () => ({
  adminApi: { itemCatalog: vi.fn(), skillModules: vi.fn(), structuredVehicles: vi.fn() }
}));

vi.mock("../../api/players", () => ({
  playersApi: { inventory: vi.fn(), journey: vi.fn(), specs: vi.fn() }
}));

vi.mock("./PlayerSummary", () => ({ PlayerSummary: () => <div>Summary</div> }));
vi.mock("./PlayerDetailTab", () => ({ PlayerDetailTab: () => <div>Inventory</div> }));

const baseProps = {
  fallback: {},
  dbPlayerId: "101",
  actionPlayerId: "FLS_TEST",
  playerName: "OfflinePlayer",
  onError: vi.fn(),
  onRefresh: vi.fn(),
  onClose: vi.fn(),
  confirmAction: vi.fn().mockResolvedValue(true),
  waitForTask: vi.fn(),
  formatMutationResult: vi.fn().mockReturnValue("Action completed."),
  restartGate: vi.fn().mockResolvedValue("immediate" as const)
};

const contract = (shortName: string, name: string) => ({
  id: `DA_CT_${shortName}`, name, rawName: shortName, category: "Contract", depth: 0, parentId: "", status: "Incomplete"
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(adminApi.itemCatalog).mockResolvedValue({ rows: [] });
  vi.mocked(adminApi.structuredVehicles).mockResolvedValue({ vehicles: [] });
  vi.mocked(adminApi.skillModules).mockResolvedValue({ stdout: "" });
  vi.mocked(playersApi.inventory).mockResolvedValue({} as Awaited<ReturnType<typeof playersApi.inventory>>);
  vi.mocked(playersApi.specs).mockResolvedValue({ rows: [], skillModules: [], capabilities: {} });
  vi.mocked(playersApi.journey).mockResolvedValue({ capabilities: {}, rows: { contract: [
    contract("PolarCap_CairnHouse_1", "My Missing Mentor"),
    contract("Fac_Atre_Rank04_05_Skorda", "Skorda’s Last Stand"),
    contract("PolarCap_Chingo1_BareShelves", "Bare Shelves")
  ] } });
});

async function openContracts() {
  render(<CharacterAdminUI {...baseProps} detail={{ player: { actual_online_status: "Offline" } }} />);
  openSection("Journey");
  await screen.findByRole("button", { name: "Contracts (3)" });
  fireEvent.click(screen.getByRole("button", { name: "Contracts (3)" }));
}

describe("Journey filter with contract titles", () => {
  it("shows the game title and still finds a contract by the name it showed before titles", async () => {
    await openContracts();
    expect(screen.getByText("My Missing Mentor")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Filter Journey Browser"), { target: { value: "Polar Cap Cairn House 1" } });
    expect(screen.getByText("My Missing Mentor")).toBeVisible();
    expect(screen.queryByText("Bare Shelves")).toBeNull();
    fireEvent.change(screen.getByLabelText("Filter Journey Browser"), { target: { value: "missing mentor" } });
    expect(screen.getByText("My Missing Mentor")).toBeVisible();
  });

  it("finds a title with a curly apostrophe from a straight one", async () => {
    await openContracts();
    fireEvent.change(screen.getByLabelText("Filter Journey Browser"), { target: { value: "Skorda's last" } });
    expect(screen.getByText("Skorda’s Last Stand")).toBeVisible();
    expect(screen.queryByText("My Missing Mentor")).toBeNull();
    fireEvent.change(screen.getByLabelText("Filter Journey Browser"), { target: { value: "Skorda’s" } });
    expect(screen.getByText("Skorda’s Last Stand")).toBeVisible();
  });
});
