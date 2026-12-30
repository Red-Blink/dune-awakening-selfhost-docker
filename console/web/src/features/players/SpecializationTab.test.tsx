import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { SpecializationTab } from "../players/SpecializationTab";
import { playersApi } from "../../api/players";

vi.mock("../../api/players", () => ({
  playersApi: {
    specs: vi.fn(),
    addSpecializationXp: vi.fn(),
    grantMaxSpecialization: vi.fn(),
    resetSpecialization: vi.fn(),
    grantAllSpecializationKeystones: vi.fn(),
    resetAllSpecializationKeystones: vi.fn()
  }
}));

const mockConfirmAction = vi.fn();
const mockOnError = vi.fn();
const mockOnSkillBaselineChange = vi.fn();
const mockOnActionLog = vi.fn();

const defaultProps = {
  dbPlayerId: "player-123",
  actionPlayerId: "action-456",
  playerName: "TestPlayer",
  isOnline: false,
  onError: mockOnError,
  confirmAction: mockConfirmAction,
  onSkillBaselineChange: mockOnSkillBaselineChange,
  onActionLog: mockOnActionLog
};

const mockSpecsResponse = {
  rows: [
    { track_type: "Trooper", xp_amount: 5000, level: 3 },
    { track_type: "Mentat", xp_amount: 12000, level: 7 },
    { track_type: "Planetologist", xp_amount: 0, level: 0 }
  ],
  skillModules: [
    { module_id: "Skills.Key.Trooper1", level: 2 }
  ],
  capabilities: {}
};

beforeEach(() => {
  // resetAllMocks, not clearAllMocks: the busy-state tests install deferred
  // implementations that would otherwise leak into every later test in the file.
  vi.resetAllMocks();
  mockConfirmAction.mockResolvedValue(true);
});

const ITEMS: Record<string, string> = { "Grant Max for": "Set to Maximum", Reset: "Reset Track", "Grant All Keystones": "Grant All Keystones", "Reset All Keystones": "Reset All Keystones", Reload: "Reload" };
/** Finds an action in the menu of a track. Actions for every track are in each menu. */
function action(name: string, track = "Trooper") {
  const other = screen.queryByRole("menu");
  if (other && other.getAttribute("aria-label") !== `Actions for ${track}`) fireEvent.keyDown(other, { key: "Escape" });
  if (!screen.queryByRole("menu", { name: `Actions for ${track}` })) fireEvent.click(screen.getByRole("button", { name: `Actions for ${track}` }));
  return screen.getByRole("menuitem", { name: new RegExp(`^${ITEMS[name]}`) });
}
/** Opens the XP field of every track. */
function openXp() {
  for (const button of screen.getAllByRole("button", { name: /^Actions for / })) {
    if (screen.queryByLabelText(`XP amount for ${button.getAttribute("aria-label")!.replace("Actions for ", "")}`)) continue;
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("menuitem", { name: "Add XP…" }));
  }
}

describe("SpecializationTab", () => {
  describe("rendering", () => {
    it("shows loading state when no data", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue({ rows: [], skillModules: [], capabilities: {} });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText(/No specialization tracks were found/i)).toBeInTheDocument();
      });
    });

    it("renders specialization tracks from API", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
        expect(screen.getByText("Mentat")).toBeInTheDocument();
        expect(screen.getByText("Planetologist")).toBeInTheDocument();
      });
    });

    it("shows the game's track icon beside each known track and keeps the trophy for an unknown one", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue({
        ...mockSpecsResponse,
        rows: [
          { track_type: "Combat", xp_amount: 1, level: 1 },
          { track_type: "Sabotage", xp_amount: 2, level: 2 },
          { track_type: "Trooper", xp_amount: 3, level: 3 }
        ]
      });
      render(<SpecializationTab {...defaultProps} />);
      const rowOf = async (name: string) => screen.findByRole("group", { name });

      const combat = (await rowOf("Combat")).querySelector("img") as HTMLImageElement;
      expect(combat.getAttribute("src")).toBe("/images/specialization/T_UI_IconSpecialization_Path_Combat_D.png");
      expect(combat.getAttribute("alt")).toBe("");
      expect((await rowOf("Sabotage")).querySelector("img")?.getAttribute("src")).toBe("/images/specialization/T_UI_IconSpecialization_Path_Sabotage_D.png");
      // A track the game has no icon for keeps the trophy glyph and shows no image.
      const trooper = await rowOf("Trooper");
      expect(trooper.querySelector("img")).toBeNull();
      expect(trooper.querySelector("svg.lucide-trophy")).not.toBeNull();
    });

    it("displays XP values formatted with locale", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("5,000")).toBeInTheDocument();
        expect(screen.getByText("12,000")).toBeInTheDocument();
      });
    });

    it("displays level badges", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue({
        ...mockSpecsResponse,
        rows: [
          ...mockSpecsResponse.rows.slice(0, 2),
          { track_type: "Planetologist", xp_amount: 0, level: 12.146068 }
        ]
      });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("3")).toBeInTheDocument();
        expect(screen.getByText("7")).toBeInTheDocument();
        expect(screen.getByText("12")).toBeInTheDocument();
        expect(screen.queryByText("12.146068")).not.toBeInTheDocument();
      });
    });

    it("shows error message when API fails", async () => {
      vi.mocked(playersApi.specs).mockRejectedValue(new Error("Database connection failed"));
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText(/Database connection failed/i)).toBeInTheDocument();
      });
    });

    it("calls onSkillBaselineChange with parsed skill modules", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(mockOnSkillBaselineChange).toHaveBeenCalledWith({
          "Skills.Key.Trooper1": 2
        });
      });
    });
  });

  describe("keystone column", () => {
    it("shows Granted when every keystone for the track is owned", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue({
        rows: [{ track_type: "Combat", xp_amount: 0, level: 0, keystone_count: 41, keystone_total: 41, has_keystone: true }],
        skillModules: [],
        capabilities: {}
      });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText(/41 of 41 keystones/)).toBeInTheDocument();
      });
    });

    it("shows a partial count when only some keystones are owned", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue({
        rows: [{ track_type: "Combat", xp_amount: 0, level: 0, keystone_count: 12, keystone_total: 41, has_keystone: false }],
        skillModules: [],
        capabilities: {}
      });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText(/12 of 41 keystones/)).toBeInTheDocument();
      });
      expect(screen.queryByText("Granted")).not.toBeInTheDocument();
    });

    it("shows the empty marker when no keystones are owned", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue({
        rows: [{ track_type: "Combat", xp_amount: 0, level: 0, keystone_count: 0, keystone_total: 41, has_keystone: false }],
        skillModules: [],
        capabilities: {}
      });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Combat")).toBeInTheDocument();
      });
      expect(screen.queryByText("Granted")).not.toBeInTheDocument();
      expect(screen.getByText(/0 of 41 keystones/)).toBeInTheDocument();
    });
  });

  describe("keystone action feedback", () => {
    it("reports how many keystones were reset", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      vi.mocked(playersApi.resetAllSpecializationKeystones).mockResolvedValue({ supported: true, result: { deletedRows: 205 } });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      fireEvent.click(action("Reset All Keystones"));

      await waitFor(() => {
        expect(screen.getByText(/205 keystones reset/i)).toBeInTheDocument();
      });
    });

    it("says nothing was reset when the player had no keystones", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      vi.mocked(playersApi.resetAllSpecializationKeystones).mockResolvedValue({ supported: true, result: { deletedRows: 0 } });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      fireEvent.click(action("Reset All Keystones"));

      await waitFor(() => {
        expect(screen.getByText(/no keystones to reset/i)).toBeInTheDocument();
      });
      expect(mockOnActionLog).toHaveBeenCalledWith("Reset All Keystones", "TestPlayer", "0", "Succeeded");
    });

    it("reports how many keystones were granted", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      vi.mocked(playersApi.grantAllSpecializationKeystones).mockResolvedValue({ supported: true, result: { insertedRows: 205 } });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      fireEvent.click(action("Grant All Keystones"));

      await waitFor(() => {
        expect(screen.getByText(/205 keystones granted/i)).toBeInTheDocument();
      });
    });

    it("says nothing changed when every keystone was already granted", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      vi.mocked(playersApi.grantAllSpecializationKeystones).mockResolvedValue({ supported: true, result: { insertedRows: 0 } });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      fireEvent.click(action("Grant All Keystones"));

      await waitFor(() => {
        expect(screen.getByText(/already granted/i)).toBeInTheDocument();
      });
    });
  });

  describe("offline gating", () => {
    it("disables action buttons when player is online", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      render(<SpecializationTab {...defaultProps} isOnline={true} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      openXp();
      const addButtons = screen.getAllByRole("button", { name: /Add XP to/i });
      expect(addButtons.length).toBeGreaterThan(0);
      addButtons.forEach((btn) => {
        expect(btn).toBeDisabled();
      });
    });

    it("disables Grant All Keystones button when player is online", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      render(<SpecializationTab {...defaultProps} isOnline={true} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      const keystoneButton = action("Grant All Keystones");
      expect(keystoneButton).toBeDisabled();
    });

    it("disables Reset All Keystones button when player is online", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      render(<SpecializationTab {...defaultProps} isOnline={true} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      expect(action("Reset All Keystones")).toBeDisabled();
      expect(playersApi.resetAllSpecializationKeystones).not.toHaveBeenCalled();
    });

    it("enables action buttons when player is offline", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      render(<SpecializationTab {...defaultProps} isOnline={false} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      openXp();
      const addButtons = screen.getAllByRole("button", { name: /Add XP to/i });
      addButtons.forEach((btn) => expect(btn).not.toBeDisabled());
      for (const track of ["Trooper", "Mentat", "Planetologist"]) {
        expect(action("Grant Max for", track)).not.toBeDisabled();
        expect(action("Reset", track)).not.toBeDisabled();
      }
    });

    it("shows offline notice in header", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      render(<SpecializationTab {...defaultProps} isOnline />);
      await waitFor(() => {
        expect(screen.getByText(/offline for all specialization changes/i)).toBeInTheDocument();
      });
    });
  });

  describe("Add XP", () => {
    it("keeps the amount after failure and resets just the submitted track after success", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      vi.mocked(playersApi.addSpecializationXp)
        .mockRejectedValueOnce(new Error("Unable to add XP"))
        .mockResolvedValueOnce({ supported: true });
      render(<SpecializationTab {...defaultProps} />);

      await screen.findByText("Trooper");
      openXp();
      const amount = await screen.findByRole("spinbutton", { name: "XP amount for Trooper" });
      const other = screen.getByRole("spinbutton", { name: "XP amount for Mentat" });
      const add = screen.getByRole("button", { name: "Add XP to Trooper" });
      fireEvent.change(amount, { target: { value: "2500" } });
      fireEvent.change(other, { target: { value: "800" } });
      fireEvent.click(add);
      expect(await screen.findByText("Unable to add XP.")).toBeInTheDocument();
      expect(amount).toHaveValue(2500);
      fireEvent.click(add);
      await waitFor(() => expect(amount).toHaveValue(1000));
      expect(other).toHaveValue(800);
    });

    it("calls addSpecializationXp with correct parameters", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      vi.mocked(playersApi.addSpecializationXp).mockResolvedValue({ supported: true });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      openXp();
      const addButtons = screen.getAllByRole("button", { name: /Add XP to/i });
      await act(async () => {
        fireEvent.click(addButtons[0]);
      });

      await waitFor(() => {
        expect(playersApi.addSpecializationXp).toHaveBeenCalledWith("player-123", {
          trackType: "Trooper",
          amount: 1000,
          confirmation: "ADD SPECIALIZATION XP"
        });
        expect(mockOnActionLog).toHaveBeenCalledWith("Add Specialization XP", "Trooper", "1000", "Succeeded");
        expect(playersApi.specs).toHaveBeenCalledTimes(2);
      });
    });

    it("shows error when XP amount is empty", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      openXp();
      const xpInputs = screen.getAllByRole("spinbutton");
      await fireEvent.change(xpInputs[0], { target: { value: "" } });

      const addButtons = screen.getAllByRole("button", { name: /Add XP to/i });
      await fireEvent.click(addButtons[0]);

      await waitFor(() => {
        expect(screen.getByText(/Enter an XP amount first/i)).toBeInTheDocument();
      });
    });

    it("keeps the XP amount independent for each track", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      openXp();
      const xpInputs = screen.getAllByRole("spinbutton");
      await fireEvent.change(xpInputs[0], { target: { value: "5000" } });

      expect(xpInputs[0]).toHaveValue(5000);
      expect(xpInputs[1]).toHaveValue(1000);
      expect(xpInputs[2]).toHaveValue(1000);
    });

    it("submits each track with its own XP amount", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      vi.mocked(playersApi.addSpecializationXp).mockResolvedValue({ supported: true });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      openXp();
      await fireEvent.change(screen.getAllByRole("spinbutton")[0], { target: { value: "5000" } });

      const addButtons = screen.getAllByRole("button", { name: /Add XP to/i });
      await act(async () => {
        fireEvent.click(addButtons[1]);
      });

      await waitFor(() => {
        expect(playersApi.addSpecializationXp).toHaveBeenCalledWith("player-123", {
          trackType: "Mentat",
          amount: 1000,
          confirmation: "ADD SPECIALIZATION XP"
        });
      });

      await act(async () => {
        fireEvent.click(addButtons[0]);
      });

      await waitFor(() => {
        expect(playersApi.addSpecializationXp).toHaveBeenCalledWith("player-123", {
          trackType: "Trooper",
          amount: 5000,
          confirmation: "ADD SPECIALIZATION XP"
        });
      });
    });

    it("resets XP amounts when the selected player changes", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      const { rerender } = render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      openXp();
      await fireEvent.change(screen.getAllByRole("spinbutton")[0], { target: { value: "5000" } });
      expect(screen.getAllByRole("spinbutton")[0]).toHaveValue(5000);

      rerender(<SpecializationTab {...defaultProps} dbPlayerId="player-999" />);

      await waitFor(() => {
        expect(screen.getAllByRole("spinbutton")[0]).toHaveValue(1000);
      });
    });

    it("ignores a completed action and reload from the previously selected player", async () => {
      const nextPlayerResponse = {
        rows: [{ track_type: "Swordmaster", xp_amount: 9000, level: 5 }],
        skillModules: [],
        capabilities: {}
      };
      vi.mocked(playersApi.specs).mockImplementation(async (playerId) => (
        playerId === "player-999" ? nextPlayerResponse : mockSpecsResponse
      ));
      let resolveAdd: (value: { supported: boolean }) => void = () => {};
      vi.mocked(playersApi.addSpecializationXp).mockImplementation(
        () => new Promise<{ supported: boolean }>((resolve) => { resolveAdd = resolve; })
      );

      const { rerender } = render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      openXp();
      fireEvent.click(screen.getByRole("button", { name: "Add XP to Trooper" }));
      await waitFor(() => {
        expect(playersApi.addSpecializationXp).toHaveBeenCalledTimes(1);
      });

      rerender(<SpecializationTab {...defaultProps} dbPlayerId="player-999" playerName="NextPlayer" />);
      await waitFor(() => {
        expect(screen.getByText("Swordmaster")).toBeInTheDocument();
      });

      await act(async () => {
        resolveAdd({ supported: true });
      });

      expect(screen.getByText("Swordmaster")).toBeInTheDocument();
      expect(screen.queryByText("Trooper")).not.toBeInTheDocument();
      expect(screen.queryByText("XP updated. Relog required.")).not.toBeInTheDocument();
      expect(playersApi.specs).toHaveBeenCalledTimes(2);
      expect(playersApi.specs).toHaveBeenLastCalledWith("player-999");
    });

    it("does not dispatch a confirmed action after the selected player changes", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      let resolveConfirmation: (value: boolean) => void = () => {};
      mockConfirmAction.mockImplementation(
        () => new Promise<boolean>((resolve) => { resolveConfirmation = resolve; })
      );

      const { rerender } = render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      fireEvent.click(action("Grant Max for", "Trooper"));
      await waitFor(() => {
        expect(mockConfirmAction).toHaveBeenCalledTimes(1);
      });

      rerender(<SpecializationTab {...defaultProps} dbPlayerId="player-999" playerName="NextPlayer" />);
      await act(async () => {
        resolveConfirmation(true);
      });

      expect(playersApi.grantMaxSpecialization).not.toHaveBeenCalled();
    });

    it("does not submit Add XP while the player is online", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      render(<SpecializationTab {...defaultProps} isOnline={true} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      openXp();
      const addButtons = screen.getAllByRole("button", { name: /Add XP to/i });
      fireEvent.click(addButtons[0]);
      expect(addButtons[0]).toBeDisabled();
      expect(playersApi.addSpecializationXp).not.toHaveBeenCalled();
    });
  });

  describe("busy state", () => {
    type SpecActionResult = { supported: boolean; result?: Record<string, unknown>; reason?: string };

    it("locks only the row whose action is in flight", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      let resolveAdd: (value: SpecActionResult) => void = () => {};
      vi.mocked(playersApi.addSpecializationXp).mockImplementation(
        () => new Promise<SpecActionResult>((resolve) => { resolveAdd = resolve; })
      );
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      openXp();
      const addButtons = screen.getAllByRole("button", { name: /Add XP to/i });
      await act(async () => {
        fireEvent.click(addButtons[0]);
      });

      expect(addButtons[0]).toBeDisabled();
      expect(action("Grant Max for", "Trooper")).toBeDisabled();
      expect(addButtons[1]).not.toBeDisabled();
      expect(screen.getAllByRole("spinbutton")[1]).not.toBeDisabled();
      expect(action("Grant Max for", "Mentat")).not.toBeDisabled();

      await act(async () => {
        resolveAdd({ supported: true });
      });
    });

    it("locks every row while a keystone action is in flight", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      let resolveGrant: (value: SpecActionResult) => void = () => {};
      vi.mocked(playersApi.grantAllSpecializationKeystones).mockImplementation(
        () => new Promise<SpecActionResult>((resolve) => { resolveGrant = resolve; })
      );
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      const grantAll = action("Grant All Keystones");
      await act(async () => {
        fireEvent.click(grantAll);
      });

      await waitFor(() => {
      openXp();
        screen.getAllByRole("button", { name: /Add XP to/i }).forEach((btn) => {
          expect(btn).toBeDisabled();
        });
      });

      await act(async () => {
        resolveGrant({ supported: true });
      });
    });
  });

  describe("Grant Max", () => {
    it("requests confirmation before granting", async () => {
      mockConfirmAction.mockResolvedValueOnce(false);
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      vi.mocked(playersApi.grantMaxSpecialization).mockResolvedValue({ supported: true });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      fireEvent.click(action("Grant Max for"));

      await waitFor(() => {
        expect(mockConfirmAction).toHaveBeenCalledWith(
          expect.stringContaining("Grant max level for Trooper"),
          expect.objectContaining({ danger: true })
        );
      });
    });

    it("calls grantMaxSpecialization when confirmed", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      vi.mocked(playersApi.grantMaxSpecialization).mockResolvedValue({ supported: true });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      fireEvent.click(action("Grant Max for"));

      await waitFor(() => {
        expect(playersApi.grantMaxSpecialization).toHaveBeenCalledWith("player-123", {
          trackType: "Trooper",
          confirmation: "GRANT MAX SPECIALIZATION"
        });
      });
    });
  });

  describe("Reset", () => {
    it("requests confirmation before resetting", async () => {
      mockConfirmAction.mockResolvedValueOnce(false);
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      vi.mocked(playersApi.resetSpecialization).mockResolvedValue({ supported: true });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      fireEvent.click(action("Reset"));

      await waitFor(() => {
        expect(mockConfirmAction).toHaveBeenCalledWith(
          expect.stringContaining("Reset Trooper specialization"),
          expect.objectContaining({ danger: true })
        );
      });
    });

    it("does not reset when confirmation is cancelled", async () => {
      mockConfirmAction.mockResolvedValue(false);
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      fireEvent.click(action("Reset"));

      await waitFor(() => {
        expect(mockConfirmAction).toHaveBeenCalled();
      });
      expect(playersApi.resetSpecialization).not.toHaveBeenCalled();
    });
  });

  describe("Grant All Keystones", () => {
    it("requests confirmation before granting", async () => {
      mockConfirmAction.mockResolvedValueOnce(false);
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      vi.mocked(playersApi.grantAllSpecializationKeystones).mockResolvedValue({ supported: true });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      const keystoneButton = action("Grant All Keystones");
      fireEvent.click(keystoneButton!);

      await waitFor(() => {
        expect(mockConfirmAction).toHaveBeenCalledWith(
          expect.stringContaining("Grant all specialization keystones"),
          expect.objectContaining({ danger: true })
        );
      });
    });

    it("calls grantAllSpecializationKeystones when confirmed", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      vi.mocked(playersApi.grantAllSpecializationKeystones).mockResolvedValue({ supported: true });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      const keystoneButton = action("Grant All Keystones");
      fireEvent.click(keystoneButton!);

      await waitFor(() => {
        expect(playersApi.grantAllSpecializationKeystones).toHaveBeenCalledWith(
          "player-123",
          "GRANT ALL KEYSTONES"
        );
      });
    });
  });

  describe("Reset All Keystones", () => {
    it("requests confirmation before resetting", async () => {
      mockConfirmAction.mockResolvedValueOnce(false);
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      vi.mocked(playersApi.resetAllSpecializationKeystones).mockResolvedValue({ supported: true });
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      const resetButton = action("Reset All Keystones");
      fireEvent.click(resetButton!);

      await waitFor(() => {
        expect(mockConfirmAction).toHaveBeenCalledWith(
          expect.stringContaining("Reset all specialization keystones"),
          expect.objectContaining({ danger: true })
        );
      });
    });
  });

  describe("Reload", () => {
    it("calls specs API when Reload is clicked", async () => {
      vi.mocked(playersApi.specs).mockResolvedValue(mockSpecsResponse);
      render(<SpecializationTab {...defaultProps} />);
      await waitFor(() => {
        expect(screen.getByText("Trooper")).toBeInTheDocument();
      });

      vi.mocked(playersApi.specs).mockResolvedValue({
        rows: [{ track_type: "Bene Gesserit", xp_amount: 20000, level: 10 }],
        skillModules: [],
        capabilities: {}
      });

      const reloadButton = action("Reload");
      fireEvent.click(reloadButton!);

      await waitFor(() => {
        expect(playersApi.specs).toHaveBeenCalledTimes(2);
        expect(screen.getByText("Bene Gesserit")).toBeInTheDocument();
      });
    });
  });

  describe("empty state", () => {
    it("shows empty message when no dbPlayerId", async () => {
      render(<SpecializationTab {...defaultProps} dbPlayerId="" />);
      await waitFor(() => {
        expect(screen.getByText(/No specialization tracks were found/i)).toBeInTheDocument();
      });
    });
  });
});
