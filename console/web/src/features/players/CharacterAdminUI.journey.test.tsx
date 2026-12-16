import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
    characterRecovery: vi.fn(),
    repairThirdAbilitySlot: vi.fn(),
    inventory: vi.fn(),
    journey: vi.fn(),
    completeJourneyNode: vi.fn(),
    resetJourneyNode: vi.fn(),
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
  baseProps.confirmAction.mockResolvedValue(true);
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

describe("Third ability slot repair", () => {
  async function openRepair(status: string) {
    const confirmAction = vi.fn().mockResolvedValue(true);
    vi.mocked(playersApi.characterRecovery).mockResolvedValue({ candidates: [] } as never);
    render(<CharacterAdminUI {...baseProps} confirmAction={confirmAction}
      formatMutationResult={(response: unknown) => (response as { message?: string }).message || ""}
      detail={{ player: { actual_online_status: status } }} />);
    fireEvent.click(screen.getByRole("button", { name: "Admin" }));
    const button = await screen.findByRole("button", { name: "Repair Slot" });
    return { button, confirmAction };
  }

  it.each(["Online", "LoggingOut", "Unknown"])("blocks the action while %s", async (status) => {
    const { button } = await openRepair(status);
    expect(button).toBeDisabled();
  });

  it("asks for confirmation and respects cancellation", async () => {
    const { button, confirmAction } = await openRepair("Offline");
    confirmAction.mockResolvedValueOnce(false);
    fireEvent.click(button);
    await waitFor(() => expect(confirmAction).toHaveBeenCalledWith(expect.stringContaining("OfflinePlayer"),
      expect.objectContaining({ title: "Repair Third Ability Slot" })));
    expect(playersApi.repairThirdAbilitySlot).not.toHaveBeenCalled();
  });

  it("uses the selected DB player, reports the result and leaves progress alone", async () => {
    const { button } = await openRepair("Offline");
    vi.mocked(playersApi.repairThirdAbilitySlot).mockResolvedValue({
      supported: true, backupCreated: false, result: { repairCount: 0, message: "No repair was needed." }
    });
    fireEvent.click(button);
    expect(await screen.findByText("No repair was needed.")).toBeVisible();
    expect(playersApi.repairThirdAbilitySlot).toHaveBeenCalledWith("101", "REPAIR THIRD ABILITY SLOT");
  });
});

describe("Journey results", () => {
  it.each([[9, 1], [0, 10]])("reports %i granted and %i locked recipes after refreshing the row", async (granted, locked) => {
    vi.mocked(playersApi.completeJourneyNode).mockResolvedValue({
      supported: true, result: { updatedRows: 1, recipesGranted: granted, recipesSkippedLocked: locked }
    });
    await openJourney();
    fireEvent.click(screen.getByRole("button", { name: "Story (1)" }));
    fireEvent.click(screen.getByRole("button", { name: "Complete" }));
    await waitFor(() => expect(playersApi.journey).toHaveBeenCalledTimes(2));
    const result = await screen.findByText(new RegExp(`${granted} granted, ${locked} locked`));
    expect(result).toHaveClass("neutral");
  });

  it("reports an unchanged contract without claiming that it was reset", async () => {
    vi.mocked(playersApi.resetJourneyNode).mockResolvedValue({
      supported: true, result: { contract: true, tagsRemoved: 0, skillsRemoved: 0 }
    });
    await openJourney();
    fireEvent.click(screen.getByRole("button", { name: "Contracts (1)" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(await screen.findByText(/No contract progress to reset/)).toBeVisible();
    expect(baseProps.confirmAction).toHaveBeenCalledWith(expect.stringContaining("Learned skills"), expect.anything());
  });
});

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
