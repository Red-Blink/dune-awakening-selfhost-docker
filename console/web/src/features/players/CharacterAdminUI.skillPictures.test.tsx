import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminApi } from "../../api/admin";
import { playersApi } from "../../api/players";
import { openSection } from "./openSection";
import { CharacterAdminUI } from "./CharacterAdminUI";

const pictureSwitch = vi.hoisted(() => ({ hide: "" }));

vi.mock("./skillPictures", async (importOriginal) => {
  const original = await importOriginal<typeof import("./skillPictures")>();
  return {
    ...original,
    skillPicturePath: (school: string, name: string, moduleId?: string) => (name === pictureSwitch.hide ? null : original.skillPicturePath(school, name, moduleId))
  };
});

vi.mock("../../api/admin", () => ({ adminApi: { itemCatalog: vi.fn(), skillModules: vi.fn(), structuredVehicles: vi.fn() } }));
vi.mock("../../api/players", () => ({
  playersApi: { inventory: vi.fn(), journey: vi.fn(), specs: vi.fn(), giveItems: vi.fn(), addCurrency: vi.fn(), setSkillModule: vi.fn(), setSkillPoints: vi.fn(), spawnVehicle: vi.fn() }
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

beforeEach(() => {
  vi.resetAllMocks();
  pictureSwitch.hide = "";
  vi.mocked(adminApi.itemCatalog).mockResolvedValue({ rows: [] });
  vi.mocked(adminApi.structuredVehicles).mockResolvedValue({ vehicles: [] });
  vi.mocked(adminApi.skillModules).mockResolvedValue({ stdout: "Energy Capsule [Trooper]\n  id: Skills.Ability.EnergyCapsule\n  max level: 1" });
  vi.mocked(playersApi.inventory).mockResolvedValue({} as Awaited<ReturnType<typeof playersApi.inventory>>);
  vi.mocked(playersApi.journey).mockResolvedValue({ capabilities: {}, rows: {} });
  vi.mocked(playersApi.specs).mockResolvedValue({ rows: [], skillModules: [], capabilities: {} });
});

async function openSkills() {
  render(<CharacterAdminUI {...baseProps} detail={{ player: { actual_online_status: "Online" }, capabilities: {} }} />);
  openSection("Skills");
  return screen.findByRole("heading", { name: "Trooper" });
}

describe("Skills tab pictures", () => {
  it("shows the game's skill picture on each skill card and the school picture beside the school heading", async () => {
    const heading = await openSkills();
    const schoolPicture = heading.querySelector("img");
    expect(schoolPicture).toHaveAttribute("src", "/images/skills/schools/T_UI_SkilltreeNavTrooper_D.png");
    expect(schoolPicture).toHaveAttribute("alt", "");
    expect(heading).toHaveTextContent("Trooper");

    const name = await screen.findByText("Energy Capsule");
    const card = name.closest("article") as HTMLElement;
    const picture = card.querySelector("img") as HTMLImageElement;
    // Decorative: the card title beside it names the skill, so a screen reader must not read the name twice.
    expect(picture).toHaveAttribute("alt", "");
    expect(screen.queryByRole("img", { name: "Energy Capsule" })).toBeNull();
    expect(picture).toHaveAttribute("src", "/images/skills/T_UI_IconAbilityEnergyCapsule_D.png");
    expect(picture).toHaveAttribute("loading", "lazy");
    expect(picture).toHaveAttribute("width", "40");
    expect(name).toBeVisible();
    // 9 + 7 + 6 skills in the three Trooper trees, each with its own picture.
    expect(document.querySelectorAll("article.playerAdmin_skillCard img")).toHaveLength(22);
  });

  it("leaves tree headers as text with no picture", async () => {
    await openSkills();
    for (const tree of ["Gunnery", "Suspensor Training", "Tactical Tech"]) {
      const header = screen.getByRole("button", { name: tree });
      expect(header.querySelector("img")).toBeNull();
    }
  });

  it("falls back to the plain text card when a skill has no picture", async () => {
    pictureSwitch.hide = "Energy Capsule";
    await openSkills();
    const name = await screen.findByText("Energy Capsule");
    const card = name.closest("article") as HTMLElement;
    expect(card.querySelector("img")).toBeNull();
    expect(within(card).getByText("Type: Ability")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Set Energy Capsule rank 1" })).toBeInTheDocument();
    // The other cards still have theirs.
    const gunsmith = screen.getAllByText("Gunsmith")[0].closest("article") as HTMLElement;
    expect(gunsmith.querySelector("img")).not.toBeNull();
  });
});
