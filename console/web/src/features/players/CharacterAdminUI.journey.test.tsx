import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminApi } from "../../api/admin";
import { playersApi } from "../../api/players";
import { CharacterAdminUI } from "./CharacterAdminUI";

vi.mock("../../api/admin", () => ({
  adminApi: {
    itemCatalog: vi.fn(),
    skillModules: vi.fn(),
    structuredVehicles: vi.fn()
  }
}));

vi.mock("../../api/players", () => ({
  playersApi: {
    inventory: vi.fn(),
    journey: vi.fn(),
    specs: vi.fn()
  }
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

const categories = [
  { name: "Story", title: "Story", icon: "story", box: "Story (1)" },
  { name: "Contracts", title: "Contracts", icon: "contract", box: "Contracts (1)" },
  { name: "Codex", title: "Codex", icon: "codex", box: "Codex (1)" },
  { name: "Tutorial", title: "Tutorial", icon: "tutorial", box: "Tutorial (1)" }
];

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(adminApi.itemCatalog).mockResolvedValue({ rows: [] });
  vi.mocked(adminApi.structuredVehicles).mockResolvedValue({ vehicles: [] });
  vi.mocked(adminApi.skillModules).mockResolvedValue({ stdout: "" });
  vi.mocked(playersApi.inventory).mockResolvedValue({} as Awaited<ReturnType<typeof playersApi.inventory>>);
  vi.mocked(playersApi.specs).mockResolvedValue({ rows: [], skillModules: [], capabilities: {} });
  vi.mocked(playersApi.journey).mockResolvedValue({ capabilities: {}, rows: {
    story: [{ id: "s1", name: "Story One", category: "Story", depth: 0, parentId: "" }],
    contract: [{ id: "c1", name: "Contract One", category: "Contract", depth: 0, parentId: "" }],
    codex: [{ id: "x1", name: "Codex One", category: "Codex", depth: 0, parentId: "" }],
    tutorial: [{ id: "t1", name: "Tutorial One", category: "Tutorial", depth: 0, parentId: "" }]
  } });
});

async function openJourney() {
  render(<CharacterAdminUI {...baseProps} detail={{ player: { actual_online_status: "Offline" } }} />);
  fireEvent.click(screen.getByRole("button", { name: "Journey" }));
  return await screen.findByRole("button", { name: "Story (1)" });
}

describe("CharacterAdminUI Journey category icons", () => {
  it("shows each Journey category with its game icon and keeps its name as text", async () => {
    await openJourney();
    const rail = screen.getByLabelText("Category selector");
    for (const category of categories) {
      const button = within(rail).getByRole("button", { name: category.name });
      expect(button).toHaveAttribute("title", category.title);
      expect(button.querySelector("img")).toHaveAttribute("src", `/assets/dune/${category.icon}_icon.png`);
      // the box header keeps the name (and the count) as text
      expect(screen.getByRole("button", { name: category.box })).toBeInTheDocument();
    }
  });

  it("shows all four boxes until a category is chosen, then only that one, opened, with the selected icon", async () => {
    await openJourney();
    const rail = screen.getByLabelText("Category selector");
    fireEvent.click(within(rail).getByRole("button", { name: "Codex" }));
    expect(screen.getByRole("button", { name: "Codex (1)" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Story (1)" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Contracts (1)" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Tutorial (1)" })).toBeNull();
    expect(screen.getByText("Codex One")).toBeVisible();
    const codex = within(rail).getByRole("button", { name: "Codex" });
    expect(codex).toHaveAttribute("aria-pressed", "true");
    expect(codex.querySelector("img")).toHaveAttribute("src", "/assets/dune/codex_icon_selected.png");
    expect(within(rail).getByRole("button", { name: "Story" }).querySelector("img")).toHaveAttribute("src", "/assets/dune/story_icon.png");

    fireEvent.click(within(rail).getByRole("button", { name: "All Categories" }));
    for (const category of categories) expect(screen.getByRole("button", { name: category.box })).toBeInTheDocument();
  });
});
