import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mapsApi } from "../../api/maps";
import { ChoamTerminalsEditor, MapsPanel, SpicefieldsEditor } from "./MapsPanel";
import { modifierTopic, openAllModifiers, openGroup } from "./mapsTestHelpers";

vi.mock("../../api/maps", () => ({
  mapsApi: new Proxy({} as Record<string, unknown>, {
    get: (target, prop: string) => {
      if (!target[prop]) {
        target[prop] = vi.fn().mockResolvedValue({
          stdout: "",
          exitCode: 0,
          content: "",
          rows: [],
          placements: [],
          tradeCenters: [],
          partitions: [],
          fields: [],
          partition: [],
          partitionEngine: [],
          mapEngine: [],
          game: [],
          engine: [],
          capabilities: {},
          values: {},
          sampledAt: ""
        });
      }
      return target[prop];
    }
  })
}));

vi.mock("../../api/setup", () => ({
  setupApi: new Proxy({} as Record<string, unknown>, {
    get: (target, prop: string) => {
      if (!target[prop]) target[prop] = vi.fn().mockResolvedValue({});
      return target[prop];
    }
  })
}));

vi.mock("../../lib/usePendingRefills", () => ({
  usePendingRefills: () => ({ pending: null, refresh: () => {} }),
  usePendingQueues: () => ({
    fuel: { pending: null, refresh: () => {} },
    water: { pending: null, refresh: () => {} },
    deletes: { pending: null, refresh: () => {} },
    vehicleDeletes: { pending: null, refresh: () => {} },
    permissions: { pending: null, refresh: () => {} }
  }),
  pendingRefillCountForMap: () => 0,
  pendingRefillCountForPartition: () => 0,
  vehicleDeleteCountForMap: () => 0,
  vehicleDeleteCountForPartition: () => 0,
  childAccessPieceCountForMap: () => 0,
  childAccessPieceCountForPartition: () => 0
}));

// Unsaved run modes survive leaving the page; every test starts without any.
function resetMapsPageStorage() {
  sessionStorage.removeItem("arrakis.mapsModeDrafts");
}

const openModifiersTab = openAllModifiers;

function appliesTo() {
  return screen.getByLabelText("Applies To");
}

function renderMapsPanel(confirmAction = vi.fn().mockResolvedValue(true), waitForTaskWithUpdates = vi.fn()) {
  resetMapsPageStorage();
  render(<MapsPanel
    onError={vi.fn()}
    confirmAction={confirmAction}
    confirmSettingsRestart={vi.fn().mockResolvedValue("manual")}
    waitForTaskWithUpdates={waitForTaskWithUpdates}
    taskTechnicalDetails={vi.fn().mockReturnValue("")}
    restartGate={vi.fn().mockResolvedValue("immediate")}
  />);
}

beforeEach(() => {
  vi.clearAllMocks();
  // One test leaves raw ini reads pending forever; UserGame values load
  // together with the raw file, so later tests need it answering again.
  (mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>).rawUserSettings.mockResolvedValue({ content: "" });
});

const SPICE_PRIME_FIELD = {
  scope: "game", id: "spice_prime_rate_seconds", section: "/Script/DuneSandbox.SpiceHarvestingSystem",
  key: "m_PrimeRateInSeconds", default: "30.000000", type: "number", clientFile: "", category: "Spice Fields",
  description: "Seconds a spice field spends priming before becoming harvestable."
};
const SPICE_TICK_FIELD = {
  scope: "game", id: "spice_manager_tick_rate_seconds", section: "/Script/DuneSandbox.SpiceHarvestingSystem",
  key: "m_ManagerTickRateInSeconds", default: "5.000000", type: "number", clientFile: "", category: "Spice Fields",
  description: "How often (seconds) the spice manager re-evaluates spawn/despawn state."
};
const TWO_DEEP_DESERT_PARTITIONS = "8 | DeepDesert_1 | 0 | | server1 | 33001 | 33101 | true | true\n9 | DeepDesert_1 | 1 | | server1 | 33002 | 33102 | true | true";

// Every userGame request for a target stays pending until the test resolves
// it. A target is asked twice (UserGame values and Spice Field settings), so
// each key keeps a list.
function deferUserGame(api: Record<string, ReturnType<typeof vi.fn>>) {
  const pending = new Map<string, ((value: { stdout: string }) => void)[]>();
  api.userGame.mockImplementation((map: string, partitionId?: string) => {
    const key = `${map}::${partitionId || ""}`;
    return new Promise((resolve) => { pending.set(key, [...(pending.get(key) || []), resolve]); });
  });
  return {
    has: (key: string) => (pending.get(key)?.length || 0) > 0,
    resolve: (key: string, stdout: string) => {
      const resolvers = pending.get(key) || [];
      pending.delete(key);
      for (const resolve of resolvers) resolve({ stdout });
    }
  };
}

describe("MapsPanel loading states", () => {
  it("ends the initial wait on failure and distinguishes a successful empty retry", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockRejectedValueOnce(new Error("Map service offline"));
    api.memory.mockRejectedValueOnce(new Error("Memory service offline"));
    renderMapsPanel();
    expect(screen.getByText("Loading Maps")).toBeVisible();
    expect(await screen.findByText("Map list could not be loaded.")).toBeVisible();
    expect(screen.queryByText("Loading Maps")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No Maps Found")).toBeVisible();
    expect(screen.queryByText("Map list could not be loaded.")).toBeNull();
  });

  it("keeps loaded worlds visible during a manual refresh", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValueOnce({ maps: { stdout: JSON.stringify({ maps: [
      { map: "Survival_1", status: "Ready", mode: "Core Map", partitionId: "1" }
    ] }) } }).mockImplementationOnce(() => new Promise(() => {}));
    renderMapsPanel();
    const world = await screen.findByRole("button", { name: "Open Hagga Basin" });
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(screen.getByRole("button", { name: "Refreshing..." })).toBeDisabled();
    expect(screen.queryByText("Loading Maps")).toBeNull();
    expect(world).toBeVisible();
  });

  it("distinguishes initial tool loads from failed reads", () => {
    const onRetry = vi.fn();
    const spice = { rows: [], allRows: [], loaded: false, filter: "", result: null, onFilterChange: vi.fn(), onRefresh: onRetry };
    const view = render(<SpicefieldsEditor {...spice} />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading Active Spice Fields");
    view.rerender(<SpicefieldsEditor {...spice} loadFailed />);
    expect(screen.getByRole("status")).toHaveTextContent("Spice Fields could not be refreshed");
    const choam = { overview: null, savingKey: "", result: null, onRetry, onInstall: vi.fn(), onRemove: vi.fn(), onSavePosition: vi.fn(), onResetPosition: vi.fn() };
    view.rerender(<ChoamTerminalsEditor {...choam} />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading CHOAM Terminals");
    view.rerender(<ChoamTerminalsEditor {...choam} loadFailed />);
    expect(screen.getByRole("status")).toHaveTextContent("CHOAM terminals could not be refreshed");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("offers a retry instead of waiting indefinitely when modifier settings fail", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.userSettingsSchema.mockRejectedValueOnce(new Error("Settings offline"));
    renderMapsPanel();
    fireEvent.click(screen.getByRole("button", { name: "Modifiers for All Maps" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Modifiers for All Maps" }));
    expect(await dialog.findByText(/Modifier settings could not be loaded/)).toBeVisible();
    expect(dialog.queryByText("Loading Modifier Settings")).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(api.userSettingsSchema).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(dialog.queryByText(/Modifier settings could not be loaded/)).toBeNull());
  });
});

describe("MapsPanel modifier availability", () => {
  it("exposes both staking cooldowns and allows clearing a saved duration", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    const fields = [
      { id: "staking_unit_extension_default_times", key: "m_StakingUnitExtensionDefaultTimes", label: "Horizontal Staking Unit Cooldown (Seconds)" },
      { id: "staking_unit_vertical_extension_default_times", key: "m_StakingUnitVerticalExtensionDefaultTimes", label: "Vertical Staking Unit Cooldown (Seconds)" }
    ].map((field) => ({ ...field, scope: "game", section: "/Script/DuneSandbox.BuildingSettings", default: "", type: "number", minimum: 0.1, maximum: 604800, allowEmpty: true, clientFile: "", category: "", description: "Applies to every extension level. Leave empty to use inherited or game defaults." }));
    api.status.mockResolvedValue({ maps: { stdout: "" }, services: { stdout: "" }, readiness: { stdout: "" } });
    api.userSettingsSchema.mockResolvedValue({ engine: [], mapEngine: [], partitionEngine: [], game: fields, partition: fields, serverCustom: [] });
    api.userGame.mockResolvedValue({ stdout: "staking_unit_extension_default_times\t1.000000\nstaking_unit_vertical_extension_default_times\t1.000000\n" });
    renderMapsPanel();
    await openModifiersTab();
    // Global is the starting target; no Target pick is needed.
    expect(appliesTo()).toHaveValue("__global__::");
    expect(screen.getByRole("heading", { name: "Building, Bases & Taxes", hidden: true })).toBeInTheDocument();
    const horizontal = await screen.findByLabelText("Horizontal Staking Unit Cooldown (Seconds)");
    await waitFor(() => expect(horizontal).toHaveValue(1));
    expect(screen.getByLabelText("Vertical Staking Unit Cooldown (Seconds)")).toHaveValue(1);
    expect(horizontal).toHaveAttribute("min", "0.1");
    expect(horizontal).toHaveAttribute("max", "604800");
    fireEvent.change(horizontal, { target: { value: "0" } });
    expect(screen.getByText(/supported value within the displayed range/i)).toBeVisible();
    expect(screen.getByTitle("Save UserGame")).toBeDisabled();
    fireEvent.change(horizontal, { target: { value: "" } });
    expect(screen.queryByText(/supported value within the displayed range/i)).not.toBeInTheDocument();
    expect(screen.getByTitle("Save UserGame")).toBeEnabled();
    expect(horizontal).toHaveAttribute("placeholder", "Use inherited or game defaults");
    // Empty means inherited: the slider has no handle and says so.
    const slider = screen.getByRole("slider", { name: "Horizontal Staking Unit Cooldown (Seconds) slider" });
    expect(slider).toHaveClass("unset");
    expect(slider).toHaveAttribute("aria-valuetext", "Not set");
  });

  it("shows the selected partition's saved UserGame and Custom modes together without changing them", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    const previousCombat = api.combatState.getMockImplementation();
    api.status.mockResolvedValue({ maps: { stdout: "" }, services: { stdout: "8 | DeepDesert_1 | 0 | | server1 | 33001 | 33101 | true | true" }, readiness: { stdout: "" } });
    const pvp = { scope: "game", id: "partition_pvp_enabled", label: "Partition PvP Selection", section: null, key: null, default: "False", type: "boolean", clientFile: "", category: "Combat", description: "Selects this whole instance, not a desert zone." };
    api.userSettingsSchema.mockResolvedValue({ engine: [], mapEngine: [], partitionEngine: [], game: [pvp], partition: [pvp], serverCustom: [{ ...pvp, scope: "serverCustom", id: "pvp_mode", label: "PvP Mode", key: "PVPMode", type: "text", default: "Limited", options: ["NoPVP", "Limited", "FullPVP"] }] });
    api.combatState.mockImplementation((map: string) => Promise.resolve({ map, mapState: "PVP", partitions: map === "DeepDesert_1" ? [{ map, partitionId: "8", configuredState: "PVP", materializedState: "PVP", source: "partition-pvp-selector", customPvpMode: "NoPVP", customPvpModeSource: "profile", warnings: [], configurationDrift: false }] : [] }));
    api.userGame.mockResolvedValue({ stdout: "partition_pvp_enabled\tTrue\n" });
    api.userSettingsValues.mockResolvedValue({ stdout: "pvp_mode\tNoPVP\n" });
    try {
      renderMapsPanel();
      await openModifiersTab();
      fireEvent.change(appliesTo(), { target: { value: "DeepDesert_1::8" } });
      const summary = await screen.findByRole("complementary", { name: "Combat Configuration" });
      expect(await within(summary).findByText("NoPVP")).toBeVisible();
      expect(within(summary).getByText("PvP")).toBeVisible();
      // The UserGame selector and the Custom Settings mode sit in one list.
      expect(screen.getByLabelText("PvP Mode")).toHaveValue("NoPVP");
      const pvpSwitch = await screen.findByRole("switch", { name: "Partition PvP Selection" });
      expect(pvpSwitch).toHaveAttribute("aria-checked", "true");
      fireEvent.click(pvpSwitch);
      expect(pvpSwitch).toHaveAttribute("aria-checked", "false");
      expect(await within(summary).findByText(/excludes your unsaved edits/)).toBeVisible();
      expect(within(summary).getByText("PvP")).toBeVisible();
      expect(api.saveUserSettings).not.toHaveBeenCalled();
    } finally {
      if (previousCombat) api.combatState.mockImplementation(previousCombat);
      else api.combatState.mockReset();
    }
  });

  it("keeps credits story maps dynamic and explains their fresh-process lifecycle", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({
      maps: { stdout: JSON.stringify({ maps: [{ map: "CB_Story_OrbitalMonitor", status: "Ready", mode: "Dynamic", partitionId: "32" }] }) },
      services: { stdout: "" },
      readiness: { stdout: "" }
    });

    renderMapsPanel();
    await openGroup("Story");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    expect(screen.getByText(/completed instance is retired/i)).toBeVisible();
    // The mode is chosen in the table; this map only offers Dynamic and Disabled.
    fireEvent.click(screen.getByRole("button", { name: /Run mode for Sardaukar Orbital Monitor: Dynamic/ }));
    expect(within(screen.getByRole("menu")).getAllByRole("menuitemradio").map((item) => item.querySelector("strong")?.textContent)).toEqual(["Dynamic", "Disabled"]);
  });

  it("force despawns the whole map instead of only its first partition", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({
      maps: { stdout: JSON.stringify({ maps: [{ map: "CB_Overland_S_08", status: "Ready", mode: "Dynamic", partitionId: "29" }] }) },
      services: { stdout: "" },
      readiness: { stdout: "" }
    });
    api.despawn.mockResolvedValue({ task: { id: "task-1", status: "succeeded" } });

    renderMapsPanel();
    await openGroup("Overland Sites");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(await screen.findByRole("button", { name: "Force Despawn" }));

    await waitFor(() => expect(api.despawn).toHaveBeenCalledWith("CB_Overland_S_08", "DESPAWN MAP"));
  });

  it("opens settings while the live map-status request is still pending", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockImplementation(() => new Promise(() => {}));
    api.userSettingsSchema.mockResolvedValue({
      engine: [{
        scope: "engine",
        id: "mining_output_multiplier",
        section: "ConsoleVariables",
        key: "Dune.GlobalMiningOutputMultiplier",
        default: "1.0",
        type: "number",
        clientFile: "",
        category: "Multipliers",
        description: "Mining output multiplier."
      }],
      mapEngine: [],
      partitionEngine: [],
      game: [],
      partition: []
    });
    api.userEngine.mockResolvedValue({ stdout: "mining_output_multiplier\t2.0\n", exitCode: 0 });
    api.rawUserSettings.mockImplementation(() => new Promise(() => {}));

    renderMapsPanel();

    expect(await screen.findByText("Loading Maps")).toBeInTheDocument();
    expect(api.rawUserSettings).not.toHaveBeenCalledWith("engine");

    await openModifiersTab();

    expect(screen.getByRole("heading", { name: "Resources, Spice & Loot", hidden: true })).toBeInTheDocument();
    expect(screen.getByDisplayValue("2.0")).toBeVisible();
    expect(api.status).toHaveBeenCalledTimes(1);
  });

  it("shows Sub-fief Limit only while Override Per-Map Sub-fief Limits is on, and still saves it", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({
      maps: { stdout: JSON.stringify({ maps: [{ map: "Overmap", status: "Ready", mode: "Core Map", partitionId: "2" }] }) },
      services: { stdout: "" },
      readiness: { stdout: "" }
    });
    const base = { scope: "serverCustom", section: "/Script/DuneSandbox.UserServerCustomSettings", clientFile: "", category: "Building", description: "" };
    api.userSettingsSchema.mockResolvedValue({
      engine: [], mapEngine: [], partitionEngine: [], game: [], partition: [],
      serverCustom: [
        { ...base, id: "override_fiefdom_map_limits", key: "bOverrideFiefdomMapLimits", label: "Override Per-Map Sub-fief Limits", default: "False", type: "boolean" },
        { ...base, id: "fiefdom_limit", key: "FiefdomLimit", label: "Sub-fief Limit", default: "3", type: "number", minimum: 1 }
      ]
    });
    api.userSettingsValues.mockResolvedValue({ stdout: "override_fiefdom_map_limits\tFalse\nfiefdom_limit\t3\n" });

    renderMapsPanel();
    await openModifiersTab();

    const override = await screen.findByLabelText("Override Per-Map Sub-fief Limits");
    expect(override).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByLabelText("Sub-fief Limit")).not.toBeInTheDocument();

    fireEvent.click(override);
    const limit = await screen.findByLabelText("Sub-fief Limit");
    fireEvent.change(limit, { target: { value: "7" } });
    fireEvent.click(override);
    expect(screen.queryByLabelText("Sub-fief Limit")).not.toBeInTheDocument();
    fireEvent.click(override);
    expect(await screen.findByLabelText("Sub-fief Limit")).toHaveValue(7);
    fireEvent.click(screen.getByTitle("Save Custom Settings"));
    await waitFor(() => expect(api.saveUserSettings).toHaveBeenCalledWith(expect.objectContaining({
      values: { override_fiefdom_map_limits: "True", fiefdom_limit: "7" }
    })));

  });

  it("edits native ServerCustomSettings values for the selected target", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({
      maps: { stdout: JSON.stringify({ maps: [{ map: "Overmap", status: "Ready", mode: "Core Map", partitionId: "2" }] }) },
      services: { stdout: "" },
      readiness: { stdout: "" }
    });
    api.userSettingsSchema.mockResolvedValue({
      engine: [], mapEngine: [], partitionEngine: [], game: [], partition: [],
      serverCustom: [{
        scope: "serverCustom", id: "pvp_mode", section: "/Script/DuneSandbox.UserServerCustomSettings",
        key: "PVPMode", default: "Limited", type: "text", options: ["NoPVP", "Limited", "FullPVP"], clientFile: "", category: "Combat", description: ""
      }, {
        scope: "serverCustom", id: "gathering_amount", section: "/Script/DuneSandbox.UserServerCustomSettings",
        key: "GatheringAmount", default: "1.000000", type: "number", minimum: 0.1, maximum: 10, clientFile: "", category: "Crafting And Resources", description: ""
      }, {
        scope: "serverCustom", id: "building_piece_limit_multiplier", section: "/Script/DuneSandbox.UserServerCustomSettings",
        key: "BuildingPieceLimitMultiplier", default: "1.000000", type: "number", minimum: 0.1, maximum: null,
        recommendedMinimum: 0.1, recommendedMaximum: 10, clientFile: "", category: "Building", description: ""
      }, {
        scope: "serverCustom", id: "base_backup_tool_time_restriction", section: "/Script/DuneSandbox.UserServerCustomSettings",
        key: "BaseBackupToolTimeRestriction", label: "Base Reconstruction Cooldown (Hours)", default: "16.000000",
        type: "number", minimum: 0.2, maximum: null, clientFile: "", category: "Building",
        description: "Cooldown in hours before the Base Reconstruction Tool can pack the same base again."
      }]
    });
    api.userGame.mockResolvedValue({ stdout: "" });
    api.userSettingsValues.mockResolvedValue({ stdout: "pvp_mode\tLimited\ngathering_amount\t2.000000\nbuilding_piece_limit_multiplier\t1.000000\nbase_backup_tool_time_restriction\t16.000000\n" });

    renderMapsPanel();
    await openModifiersTab();
    fireEvent.change(appliesTo(), { target: { value: "Overmap::2" } });

    expect(await screen.findByDisplayValue("2.000000")).toBeVisible();
    expect(api.userSettingsValues).toHaveBeenCalledWith("serverCustomPartition", "Overmap", "2");
    // Each topic names the file its settings are written to.
    expect(screen.getAllByText("ServerCustomSettings.ini").length).toBeGreaterThan(0);
    // Custom Settings span several topics here; their file note shows once.
    expect(screen.getAllByText("DifficultyLevel=Custom")).toHaveLength(1);

    const pvpMode = screen.getByDisplayValue("Limited");
    expect(pvpMode.tagName).toBe("SELECT");
    expect(pvpMode).toHaveTextContent("NoPVP");
    expect(pvpMode).toHaveTextContent("FullPVP");

    const gatheringAmount = screen.getByDisplayValue("2.000000");
    expect(gatheringAmount).toHaveAttribute("min", "0.1");
    expect(gatheringAmount).toHaveAttribute("max", "10");
    // The range appears once the value is edited.
    expect(screen.getByText("Allowed: 0.1–10")).toBeInTheDocument();
    fireEvent.change(gatheringAmount, { target: { value: "10.1" } });
    expect(screen.getByText("Allowed: 0.1–10")).toBeVisible();
    expect(screen.getByText(/supported value within the displayed range/i)).toBeVisible();
    expect(screen.getByTitle("Save Custom Settings")).toBeDisabled();

    fireEvent.change(gatheringAmount, { target: { value: "10" } });
    expect(screen.queryByText(/supported value within the displayed range/i)).not.toBeInTheDocument();
    expect(screen.getByTitle("Save Custom Settings")).toBeEnabled();

    const buildingLimit = screen.getByLabelText("Building Piece Limit Multiplier");
    expect(buildingLimit).toHaveAttribute("min", "0.1");
    expect(buildingLimit).not.toHaveAttribute("max");
    expect(screen.getByText("Recommended: 0.1–10")).toBeInTheDocument();
    fireEvent.change(buildingLimit, { target: { value: "20" } });
    expect(screen.getByText(/above Funcom's recommended range/i)).toBeVisible();
    expect(screen.getByTitle("Save Custom Settings")).toBeEnabled();

    const backupCooldown = screen.getByLabelText("Base Reconstruction Cooldown (Hours)");
    expect(backupCooldown).toHaveAttribute("min", "0.2");
    expect(backupCooldown).not.toHaveAttribute("max");
  });

  it("finds a modifier from any file with one search, and narrows by topic and filter", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({ maps: { stdout: "" }, services: { stdout: "" }, readiness: { stdout: "" } });
    api.userSettingsSchema.mockResolvedValue({
      engine: [{ scope: "engine", id: "sandworm_enabled", section: "ConsoleVariables", key: "sandworm.dune.Enabled", label: "Sandworms Enabled", default: "True", type: "boolean", clientFile: "", category: "Sandworm", description: "" }],
      mapEngine: [], partitionEngine: [], partition: [],
      game: [{ scope: "game", id: "sandworm_hunt_speed", section: "/Script/DuneSandbox.SandwormSettings", key: "m_HuntSpeed", label: "Hunt Speed", default: "1.0", type: "number", clientFile: "Game.ini", category: "", description: "How fast a sandworm closes in." }],
      serverCustom: [{ scope: "serverCustom", id: "global_xp_multiplier", section: "/Script/DuneSandbox.UserServerCustomSettings", key: "GlobalXpMultiplier", label: "Global XP Multiplier", default: "1.000000", type: "number", clientFile: "", category: "Progression", description: "" }]
    });
    api.userEngine.mockResolvedValue({ stdout: "sandworm_enabled\tTrue\n" });
    api.userGame.mockResolvedValue({ stdout: "sandworm_hunt_speed\t1.0\n" });
    api.userSettingsValues.mockResolvedValue({ stdout: "global_xp_multiplier\t3.000000\n" });

    renderMapsPanel();
    await openModifiersTab();
    await screen.findByDisplayValue("3.000000");

    // UserEngine and UserGame settings land in the same topic.
    const worms = screen.getByRole("heading", { name: "Sandworms" }).closest("section")!;
    expect(within(worms).getByText("Sandworms Enabled")).toBeVisible();
    expect(within(worms).getByText("Hunt Speed")).toBeVisible();
    expect(within(worms).getByText("UserEngine.ini · UserGame.ini")).toBeVisible();
    expect(within(worms).getByText("How fast a sandworm closes in.")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Show Setting Keys" }));
    expect(within(worms).getByText("Hunt Speed")).toBeVisible();
    expect(within(worms).getByText("How fast a sandworm closes in.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show Sliders" }));

    // Search matches the description too, across files.
    fireEvent.change(screen.getByLabelText("Search Modifiers"), { target: { value: "closes in" } });
    expect(screen.getByText("Hunt Speed")).toBeVisible();
    expect(screen.queryByText("Sandworms Enabled")).not.toBeInTheDocument();
    expect(screen.queryByText("Global XP Multiplier")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search Modifiers"), { target: { value: "" } });

    modifierTopic(/^Changed/);
    expect(screen.getByText("Global XP Multiplier")).toBeVisible();
    expect(screen.queryByText("Hunt Speed")).not.toBeInTheDocument();
    modifierTopic("Needs Client Config");
    expect(screen.getByText("Hunt Speed")).toBeVisible();
    expect(screen.queryByText("Global XP Multiplier")).not.toBeInTheDocument();
    modifierTopic(/^All Modifiers/);

    modifierTopic(/^Progression/);
    expect(screen.getByText("Global XP Multiplier")).toBeVisible();
    expect(screen.queryByText("Hunt Speed")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search Modifiers"), { target: { value: "no such modifier" } });
    expect(screen.getByText("No modifiers match your search.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show All Modifiers" }));
    expect(screen.getByText("Hunt Speed")).toBeVisible();
    expect(screen.getByText("Global XP Multiplier")).toBeVisible();
  });

  it("shows Spice Field settings under Resources and saves them at Global scope", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({
      maps: { stdout: JSON.stringify({ maps: [{ map: "Overmap", status: "Ready", mode: "Core Map", partitionId: "2" }] }) },
      services: { stdout: "" },
      readiness: { stdout: "" }
    });
    api.userSettingsSchema.mockResolvedValue({ engine: [], mapEngine: [], partitionEngine: [], partition: [], game: [SPICE_TICK_FIELD], serverCustom: [] });
    api.userGame.mockImplementation((map: string) =>
      Promise.resolve(map === "__global__" ? { stdout: "spice_manager_tick_rate_seconds\t9.000000\n" } : { stdout: "" })
    );
    api.spicefields.mockResolvedValue({
      activeFields: [{ field_id: "12345", map_name: "HaggaBasin", field_type: "Small", dimension_index: 0, spawn_time: 10, value_remaining: 5000 }],
      reason: ""
    });

    renderMapsPanel();
    await openModifiersTab();

    const resources = (await screen.findByRole("heading", { name: "Resources, Spice & Loot", hidden: true })).closest("section")!;
    expect(await within(resources).findByDisplayValue("9.000000")).toBeVisible();
    expect(within(resources).getByText(/Patch 1\.5 removed the old per-map and per-size active-field caps/)).toBeVisible();
    await waitFor(() => expect(api.userGame).toHaveBeenCalledWith("__global__", undefined));

    fireEvent.change(screen.getByDisplayValue("9.000000"), { target: { value: "" } });
    expect(screen.getByText(/supported value within the displayed range/i)).toBeVisible();
    expect(screen.getByTitle("Save Spice Fields")).toBeDisabled();

    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "3.000000" } });
    expect(screen.queryByText(/supported value within the displayed range/i)).not.toBeInTheDocument();

    // Discard reverts to the last-loaded value, not the field's schema default.
    fireEvent.click(screen.getByRole("button", { name: "Discard Changes" }));
    expect(await screen.findByDisplayValue("9.000000")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Unsaved modifier changes" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByDisplayValue("9.000000"), { target: { value: "3.000000" } });
    fireEvent.click(screen.getByTitle("Save Spice Fields"));
    await waitFor(() => expect(api.saveUserSettings).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "global", map: "Survival_1", values: { spice_manager_tick_rate_seconds: "3.000000" } })
    ));

    // The live table has its own dialog and points back to the settings.
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    fireEvent.click(screen.getByRole("button", { name: "Active Spice Fields" }));
    await waitFor(() => expect(document.querySelector(".spicefields-table")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Open Resources" }));
    expect(screen.getByRole("tab", { name: "Resources" })).toHaveAttribute("aria-selected", "true");
  });

  // Mirrors the live confirmation from issue #996's Test 2 (a Deep Desert
  // partition-scoped spice override surviving a Coriolis re-roll).
  it("scopes Spice Fields to the selected Deep Desert partition instead of always writing Global", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({ maps: { stdout: "" }, services: { stdout: "8 | DeepDesert_1 | 0 | | server1 | 33001 | 33101 | true | true" }, readiness: { stdout: "" } });
    // Spice Fields is defined in both `game` and `partition` (usersettings.py's
    // PARTITION_FIELDS spreads MAP_FIELDS).
    api.userSettingsSchema.mockResolvedValue({ engine: [], mapEngine: [], partitionEngine: [], partition: [SPICE_PRIME_FIELD], game: [SPICE_PRIME_FIELD], serverCustom: [] });
    api.userGame.mockImplementation((map: string, partitionId?: string) =>
      Promise.resolve(map === "DeepDesert_1" && partitionId === "8" ? { stdout: "spice_prime_rate_seconds\t111.000000\n" } : { stdout: "spice_prime_rate_seconds\t30.000000\n" })
    );

    renderMapsPanel();
    await openModifiersTab();
    expect(await screen.findByDisplayValue("30.000000")).toBeVisible();

    fireEvent.change(appliesTo(), { target: { value: "DeepDesert_1::8" } });
    expect(await screen.findByDisplayValue("111.000000")).toBeVisible();
    await waitFor(() => expect(api.userGame).toHaveBeenCalledWith("DeepDesert_1", "8"));

    fireEvent.change(screen.getByDisplayValue("111.000000"), { target: { value: "222.000000" } });
    fireEvent.click(screen.getByTitle("Save Spice Fields"));
    await waitFor(() => expect(api.saveUserSettings).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "partition", map: "DeepDesert_1", partitionId: "8", values: { spice_prime_rate_seconds: "222.000000" } })
    ));
  });

  // Edits belong to the target they were made for. Switching target with
  // unsaved edits asks first; keeping them keeps the target too, so a Save can
  // never write them to the newly picked one.
  it("asks before switching target with unsaved edits, and only switches once they are discarded", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({ maps: { stdout: "" }, services: { stdout: "8 | DeepDesert_1 | 0 | | server1 | 33001 | 33101 | true | true" }, readiness: { stdout: "" } });
    api.userSettingsSchema.mockResolvedValue({ engine: [], mapEngine: [], partitionEngine: [], partition: [SPICE_PRIME_FIELD], game: [SPICE_PRIME_FIELD], serverCustom: [] });
    api.userGame.mockImplementation((map: string, partitionId?: string) =>
      Promise.resolve(map === "DeepDesert_1" && partitionId === "8" ? { stdout: "spice_prime_rate_seconds\t111.000000\n" } : { stdout: "spice_prime_rate_seconds\t30.000000\n" })
    );
    const confirmAction = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    renderMapsPanel(confirmAction);
    await openModifiersTab();
    fireEvent.change(await screen.findByDisplayValue("30.000000"), { target: { value: "999.000000" } });
    const callsBeforeSwitch = api.userGame.mock.calls.length;

    // Keep Editing: target, draft and requests stay as they were.
    fireEvent.change(appliesTo(), { target: { value: "DeepDesert_1::8" } });
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    expect(confirmAction.mock.calls[0][0]).toMatch(/1 unsaved modifier change for Global will be discarded/);
    expect(appliesTo()).toHaveValue("__global__::");
    expect(screen.getByDisplayValue("999.000000")).toBeVisible();
    expect(api.userGame.mock.calls.length).toBe(callsBeforeSwitch);

    // Discard And Switch: the new target's values replace the draft.
    fireEvent.change(appliesTo(), { target: { value: "DeepDesert_1::8" } });
    expect(await screen.findByDisplayValue("111.000000")).toBeVisible();
    expect(appliesTo()).toHaveValue("DeepDesert_1::8");
    expect(screen.queryByDisplayValue("999.000000")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Unsaved modifier changes" })).not.toBeInTheDocument();
    expect(api.saveUserSettings).not.toHaveBeenCalled();
  });

  // Regression test for a /code-review high finding (2026-09-24), now covering
  // every source: switching A -> B -> C quickly, a late response for B must
  // not overwrite C's values.
  it("does not let an out-of-order response overwrite a newer target's already-applied values", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({ maps: { stdout: "" }, services: { stdout: TWO_DEEP_DESERT_PARTITIONS }, readiness: { stdout: "" } });
    const huntSpeed = { scope: "game", id: "sandworm_hunt_speed", section: "/Script/DuneSandbox.SandwormSettings", key: "m_HuntSpeed", label: "Hunt Speed", default: "1.0", type: "number", clientFile: "", category: "", description: "" };
    api.userSettingsSchema.mockResolvedValue({ engine: [], mapEngine: [], partitionEngine: [], partition: [SPICE_PRIME_FIELD, huntSpeed], game: [SPICE_PRIME_FIELD, huntSpeed], serverCustom: [] });
    const userGame = deferUserGame(api);

    renderMapsPanel();
    await waitFor(() => expect(userGame.has("__global__::")).toBe(true));
    userGame.resolve("__global__::", "spice_prime_rate_seconds\t30.000000\nsandworm_hunt_speed\t1.0\n");
    await openModifiersTab();
    expect(await screen.findByDisplayValue("30.000000")).toBeVisible();

    fireEvent.change(appliesTo(), { target: { value: "DeepDesert_1::8" } });
    await waitFor(() => expect(userGame.has("DeepDesert_1::8")).toBe(true));
    fireEvent.change(appliesTo(), { target: { value: "DeepDesert_1::9" } });
    await waitFor(() => expect(userGame.has("DeepDesert_1::9")).toBe(true));

    // Resolve in the wrong order: the current target first, the stale one last.
    userGame.resolve("DeepDesert_1::9", "spice_prime_rate_seconds\t909.000000\nsandworm_hunt_speed\t9.0\n");
    expect(await screen.findByDisplayValue("909.000000")).toBeVisible();
    expect(await screen.findByDisplayValue("9.0")).toBeVisible();
    userGame.resolve("DeepDesert_1::8", "spice_prime_rate_seconds\t808.000000\nsandworm_hunt_speed\t8.0\n");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByDisplayValue("909.000000")).toBeVisible();
    expect(screen.getByDisplayValue("9.0")).toBeVisible();
    expect(screen.queryByDisplayValue("808.000000")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("8.0")).not.toBeInTheDocument();

    // And it is genuinely ready, not just showing the right number: Save works.
    fireEvent.change(screen.getByDisplayValue("909.000000"), { target: { value: "950.000000" } });
    expect(screen.getByTitle("Save Spice Fields")).toBeEnabled();
  });

  it("keeps an unsaved UserEngine edit when UserGame is saved, and holds Save until a new target has loaded", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({ maps: { stdout: "" }, services: { stdout: "8 | DeepDesert_1 | 0 | | server1 | 33001 | 33101 | true | true" }, readiness: { stdout: "" } });
    const engineField = { scope: "engine", id: "fuel_burning_multiplier", section: "ConsoleVariables", key: "dw.FuelBurningMultiplier", label: "Fuel Burning Multiplier", default: "1.0", type: "number", clientFile: "", category: "Multipliers", description: "" };
    const gameField = { scope: "game", id: "sandworm_hunt_speed", section: "/Script/DuneSandbox.SandwormSettings", key: "m_HuntSpeed", label: "Hunt Speed", default: "1.0", type: "number", clientFile: "", category: "", description: "" };
    api.userSettingsSchema.mockResolvedValue({ engine: [engineField], mapEngine: [engineField], partitionEngine: [engineField], game: [gameField], partition: [gameField], serverCustom: [] });
    api.userEngine.mockResolvedValue({ stdout: "fuel_burning_multiplier\t1.0\n" });
    api.userGame.mockResolvedValue({ stdout: "sandworm_hunt_speed\t1.0\n" });
    api.saveUserSettings.mockResolvedValue({ task: { id: "save-1", status: "succeeded" } });

    renderMapsPanel(undefined, vi.fn().mockResolvedValue({ id: "save-1", status: "succeeded" }));
    await openModifiersTab();
    fireEvent.change(await screen.findByLabelText("Fuel Burning Multiplier"), { target: { value: "2.5" } });
    fireEvent.change(screen.getByLabelText("Hunt Speed"), { target: { value: "3" } });
    fireEvent.click(screen.getByTitle("Save UserGame"));
    await waitFor(() => expect(api.saveUserSettings).toHaveBeenCalledWith(expect.objectContaining({ scope: "global", values: { sandworm_hunt_speed: "3" } })));
    // The task refresh reloads UserGame but leaves the dirty UserEngine draft.
    await waitFor(() => expect(screen.queryByTitle("Save UserGame")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Fuel Burning Multiplier")).toHaveValue(2.5);
    expect(screen.getByTitle("Save UserEngine")).toBeEnabled();

    // A target whose values never arrive: the discarded edit is gone and
    // nothing can be saved to the new target until its values load.
    fireEvent.click(screen.getByRole("button", { name: "Discard Changes" }));
    api.userSettingsValues.mockImplementation(() => new Promise(() => {}));
    fireEvent.change(appliesTo(), { target: { value: "DeepDesert_1::8" } });
    expect(await screen.findByText(/Loading Modifier Values for/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Fuel Burning Multiplier"), { target: { value: "4" } });
    expect(screen.getByTitle("Save UserEngine")).toBeDisabled();
    api.userSettingsValues.mockResolvedValue({ stdout: "" });
  });

  it("keeps edits made while a maps task runs, and stays usable when the target changes meanwhile", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({ maps: { stdout: "" }, services: { stdout: "8 | DeepDesert_1 | 0 | | server1 | 33001 | 33101 | true | true" }, readiness: { stdout: "" } });
    const engineField = { scope: "engine", id: "fuel_burning_multiplier", section: "ConsoleVariables", key: "dw.FuelBurningMultiplier", label: "Fuel Burning Multiplier", default: "1.0", type: "number", clientFile: "", category: "Multipliers", description: "" };
    const gameField = { scope: "game", id: "sandworm_hunt_speed", section: "/Script/DuneSandbox.SandwormSettings", key: "m_HuntSpeed", label: "Hunt Speed", default: "1.0", type: "number", clientFile: "", category: "", description: "" };
    api.userSettingsSchema.mockResolvedValue({ engine: [engineField], mapEngine: [engineField], partitionEngine: [engineField], game: [gameField], partition: [gameField], serverCustom: [] });
    api.userEngine.mockResolvedValue({ stdout: "fuel_burning_multiplier\t1.0\n" });
    api.userGame.mockImplementation((map: string) => Promise.resolve({ stdout: map === "__global__" ? "sandworm_hunt_speed\t1.0\n" : "sandworm_hunt_speed\t8.0\n" }));
    api.userSettingsValues.mockResolvedValue({ stdout: "" });
    api.saveUserSettings.mockResolvedValue({ task: { id: "save-1", status: "running" } });
    let finishTask: () => void = () => {};
    const waitForTask = vi.fn().mockImplementation(() => new Promise((resolve) => { finishTask = () => resolve({ id: "save-1", status: "succeeded" }); }));

    renderMapsPanel(undefined, waitForTask);
    await openModifiersTab();
    fireEvent.change(await screen.findByLabelText("Hunt Speed"), { target: { value: "3" } });
    fireEvent.click(screen.getByTitle("Save UserGame"));
    await waitFor(() => expect(waitForTask).toHaveBeenCalled());

    // An edit to another file while the save runs survives the refresh at its end.
    fireEvent.change(screen.getByLabelText("Fuel Burning Multiplier"), { target: { value: "2.5" } });
    expect(screen.getByTitle("Save UserEngine")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Discard Changes" })).toBeDisabled();
    finishTask();
    await waitFor(() => expect(screen.queryByTitle("Save UserGame")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Fuel Burning Multiplier")).toHaveValue(2.5);
    expect(screen.getByTitle("Save UserEngine")).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Discard Changes" }));

    // Another target picked while a save runs keeps its own values, and Save
    // is not held back once the task ends.
    fireEvent.change(screen.getByLabelText("Hunt Speed"), { target: { value: "4" } });
    fireEvent.click(screen.getByTitle("Save UserGame"));
    await waitFor(() => expect(waitForTask).toHaveBeenCalledTimes(2));
    fireEvent.change(appliesTo(), { target: { value: "DeepDesert_1::8" } });
    expect(await screen.findByDisplayValue("8.0")).toBeVisible();
    await waitFor(() => expect(screen.queryByText(/Loading Modifier Values for/)).not.toBeInTheDocument());
    finishTask();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await waitFor(() => expect(screen.queryByText(/Loading Modifier Values for/)).not.toBeInTheDocument());
    expect(screen.getByLabelText("Hunt Speed")).toHaveValue(8);
    fireEvent.change(screen.getByLabelText("Hunt Speed"), { target: { value: "9" } });
    expect(screen.getByTitle("Save UserGame")).toBeEnabled();
  });

  it("keeps an edit to the same file made while that file is being saved", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({ maps: { stdout: "" }, services: { stdout: "" }, readiness: { stdout: "" } });
    const huntSpeed = { scope: "game", id: "sandworm_hunt_speed", section: "/Script/DuneSandbox.SandwormSettings", key: "m_HuntSpeed", label: "Hunt Speed", default: "1.0", type: "number", clientFile: "", category: "", description: "" };
    const wormCount = { ...huntSpeed, id: "sandworm_max_count", key: "m_MaxWorms", label: "Max Worms", default: "4" };
    api.userSettingsSchema.mockResolvedValue({ engine: [], mapEngine: [], partitionEngine: [], game: [huntSpeed, wormCount], partition: [huntSpeed, wormCount], serverCustom: [] });
    api.userGame.mockResolvedValue({ stdout: "sandworm_hunt_speed\t1.0\nsandworm_max_count\t4\n" });
    api.userSettingsValues.mockResolvedValue({ stdout: "" });
    api.saveUserSettings.mockResolvedValue({ task: { id: "save-1", status: "running" } });
    let finishTask: () => void = () => {};
    const waitForTask = vi.fn().mockImplementation(() => new Promise((resolve) => { finishTask = () => resolve({ id: "save-1", status: "succeeded" }); }));

    renderMapsPanel(undefined, waitForTask);
    await openModifiersTab();
    fireEvent.change(await screen.findByLabelText("Hunt Speed"), { target: { value: "3" } });
    fireEvent.click(screen.getByTitle("Save UserGame"));
    await waitFor(() => expect(waitForTask).toHaveBeenCalled());
    await waitFor(() => expect(api.saveUserSettings).toHaveBeenCalledWith(expect.objectContaining({ values: { sandworm_hunt_speed: "3" } })));

    // The server now holds the saved value; an edit to another UserGame field
    // made while the save ran is not part of it and must survive the reload.
    api.userGame.mockResolvedValue({ stdout: "sandworm_hunt_speed\t3\nsandworm_max_count\t4\n" });
    fireEvent.change(screen.getByLabelText("Max Worms"), { target: { value: "7" } });
    finishTask();
    await waitFor(() => expect(screen.getByLabelText("Hunt Speed")).toHaveValue(3));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByLabelText("Max Worms")).toHaveValue(7);
    expect(screen.getByRole("region", { name: "Unsaved modifier changes" })).toHaveTextContent("1 Unsaved Change");
  });

  it("keeps edits made during UserEngine and Custom Settings saves, and locks Save and Discard while a save runs", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({ maps: { stdout: "" }, services: { stdout: "" }, readiness: { stdout: "" } });
    const fuel = { scope: "engine", id: "fuel_burning_multiplier", section: "ConsoleVariables", key: "dw.FuelBurningMultiplier", label: "Fuel Burning Multiplier", default: "1.0", type: "number", clientFile: "", category: "Multipliers", description: "" };
    const mining = { ...fuel, id: "mining_output_multiplier", key: "Dune.GlobalMiningOutputMultiplier", label: "Mining Output Multiplier" };
    const xp = { scope: "serverCustom", id: "global_xp_multiplier", section: "/Script/DuneSandbox.UserServerCustomSettings", key: "GlobalXpMultiplier", label: "Global XP Multiplier", default: "1.000000", type: "number", minimum: 0, maximum: 10, clientFile: "", category: "Progression", description: "" };
    const combatXp = { ...xp, id: "combat_xp", key: "CombatXp", label: "Combat XP" };
    api.userSettingsSchema.mockResolvedValue({ engine: [fuel, mining], mapEngine: [fuel, mining], partitionEngine: [fuel, mining], game: [], partition: [], serverCustom: [xp, combatXp] });
    api.userEngine.mockResolvedValue({ stdout: "fuel_burning_multiplier\t1.0\nmining_output_multiplier\t1.0\n" });
    api.userGame.mockResolvedValue({ stdout: "" });
    api.userSettingsValues.mockResolvedValue({ stdout: "global_xp_multiplier\t1.000000\ncombat_xp\t1.000000\n" });
    api.saveUserSettings.mockResolvedValue({ task: { id: "save", status: "running" } });
    let finishTask: () => void = () => {};
    const waitForTask = vi.fn().mockImplementation(() => new Promise((resolve) => { finishTask = () => resolve({ id: "save", status: "succeeded" }); }));

    renderMapsPanel(undefined, waitForTask);
    await openModifiersTab();
    await waitFor(() => expect(screen.getByLabelText("Global XP Multiplier")).toHaveValue(1));

    // UserEngine: Mining edited while Fuel is saved survives.
    fireEvent.change(screen.getByLabelText("Fuel Burning Multiplier"), { target: { value: "2" } });
    fireEvent.click(screen.getByTitle("Save UserEngine"));
    await waitFor(() => expect(waitForTask).toHaveBeenCalledTimes(1));
    api.userEngine.mockResolvedValue({ stdout: "fuel_burning_multiplier\t2\nmining_output_multiplier\t1.0\n" });
    fireEvent.change(screen.getByLabelText("Mining Output Multiplier"), { target: { value: "5" } });
    finishTask();
    await waitFor(() => expect(screen.getByRole("region", { name: "Unsaved modifier changes" })).toHaveTextContent("1 Unsaved Change"));
    expect(screen.getByLabelText("Fuel Burning Multiplier")).toHaveValue(2);
    expect(screen.getByLabelText("Mining Output Multiplier")).toHaveValue(5);
    fireEvent.click(screen.getByRole("button", { name: "Discard Changes" }));

    // Custom Settings: Combat XP edited while Global XP is saved survives.
    fireEvent.change(screen.getByLabelText("Global XP Multiplier"), { target: { value: "3" } });
    fireEvent.click(screen.getByTitle("Save Custom Settings"));
    await waitFor(() => expect(waitForTask).toHaveBeenCalledTimes(2));
    api.userSettingsValues.mockResolvedValue({ stdout: "global_xp_multiplier\t3.000000\ncombat_xp\t1.000000\n" });
    fireEvent.change(screen.getByLabelText("Combat XP"), { target: { value: "6" } });
    finishTask();
    await waitFor(() => expect(screen.getByLabelText("Global XP Multiplier")).toHaveValue(3));
    await waitFor(() => expect(screen.getByLabelText("Combat XP")).toHaveValue(6));
    fireEvent.click(screen.getByRole("button", { name: "Discard Changes" }));

    // While a save runs, its Save button and Discard Changes are locked, so a
    // second click neither saves the same diff again nor discards mid-save.
    fireEvent.change(screen.getByLabelText("Combat XP"), { target: { value: "4" } });
    const saveCustom = screen.getByTitle("Save Custom Settings");
    fireEvent.click(saveCustom);
    fireEvent.click(saveCustom);
    await waitFor(() => expect(waitForTask).toHaveBeenCalledTimes(3));
    const savesBefore = api.saveUserSettings.mock.calls.length;
    expect(screen.getByTitle("Save Custom Settings")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Discard Changes" })).toBeDisabled();
    fireEvent.click(screen.getByTitle("Save Custom Settings"));
    expect(api.saveUserSettings.mock.calls.length).toBe(savesBefore);
    api.userSettingsValues.mockResolvedValue({ stdout: "global_xp_multiplier\t3.000000\ncombat_xp\t4.000000\n" });
    finishTask();
    await waitFor(() => expect(screen.getByLabelText("Combat XP")).toHaveValue(4));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole("region", { name: "Unsaved modifier changes" })).not.toBeInTheDocument();
    // One save for the double click.
    expect(api.saveUserSettings.mock.calls.filter(([body]) => (body as { values?: Record<string, string> }).values?.combat_xp === "4")).toHaveLength(1);
  });

  it("pairs every number field with a slider and leaves True/False as a switch", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({ maps: { stdout: "" }, services: { stdout: "" }, readiness: { stdout: "" } });
    api.userSettingsSchema.mockResolvedValue({
      engine: [{ scope: "engine", id: "sandworm_enabled", section: "ConsoleVariables", key: "sandworm.dune.Enabled", label: "Sandworms Enabled", default: "True", type: "boolean", clientFile: "", category: "Sandworm", description: "" }],
      mapEngine: [], partitionEngine: [], partition: [],
      game: [{ scope: "game", id: "drop_amount_on_defeat", section: "/Script/DuneSandbox.DuneGameMode", key: "m_DropAmountOnDefeat", label: "Drop Amount On Defeat", default: "0.4", type: "number", clientFile: "", category: "", description: "" }],
      serverCustom: [{ scope: "serverCustom", id: "global_xp_multiplier", section: "/Script/DuneSandbox.UserServerCustomSettings", key: "GlobalXpMultiplier", label: "Global XP Multiplier", default: "1.000000", type: "number", minimum: 0, maximum: 10, clientFile: "", category: "Progression", description: "" }]
    });
    api.userEngine.mockResolvedValue({ stdout: "sandworm_enabled\tTrue\n" });
    api.userGame.mockResolvedValue({ stdout: "drop_amount_on_defeat\t0.4\n" });
    api.userSettingsValues.mockResolvedValue({ stdout: "global_xp_multiplier\t3.000000\n" });

    renderMapsPanel();
    await openModifiersTab();
    const xp = await screen.findByLabelText("Global XP Multiplier");
    await waitFor(() => expect(xp).toHaveValue(3));
    const xpSlider = screen.getByRole("slider", { name: "Global XP Multiplier slider" });
    expect(xpSlider).toHaveAttribute("min", "0");
    expect(xpSlider).toHaveAttribute("max", "10");
    expect(xpSlider).toHaveValue("3");

    // Moving the slider fills the number field, typing moves the slider.
    fireEvent.change(xpSlider, { target: { value: "6.5" } });
    expect(xp).toHaveValue(6.5);
    expect(screen.getByTitle("Save Custom Settings")).toBeEnabled();
    fireEvent.change(xp, { target: { value: "2" } });
    expect(xpSlider).toHaveValue("2");

    // Without schema limits the slider uses the setting's documented range,
    // with no extra text under it; its fill follows the value.
    const drop = screen.getByRole("slider", { name: "Drop Amount On Defeat slider" });
    expect(drop).toHaveAttribute("max", "1");
    expect(drop.style.getPropertyValue("--slider-progress")).toBe("0.4");
    expect(screen.queryByText(/Slider:|documented limit|documented range/)).not.toBeInTheDocument();
    expect(xpSlider.style.getPropertyValue("--slider-progress")).toBe("0.2");

    expect(screen.getByRole("switch", { name: "Sandworms Enabled" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("slider", { name: "Sandworms Enabled slider" })).not.toBeInTheDocument();
  });

  it("spells out seconds as days, hours and minutes while sliding or typing", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({ maps: { stdout: "" }, services: { stdout: "" }, readiness: { stdout: "" } });
    const exit = { scope: "engine", id: "sandworm_invulnerability_on_exit", section: "ConsoleVariables", key: "Vehicle.SandwormInvulnerabilitySecondsOnExit", label: "Sandworm Invulnerability on Exit", default: "900.0", type: "number", clientFile: "", category: "Sandworm", description: "Seconds of invulnerability granted to a vehicle after a player exits it near a sandworm." };
    const threat = { scope: "game", id: "walking_threat_per_sec", section: "/Script/DuneSandbox.SandwormSettings", key: "WalkingThreatPerSec", label: "Walking Threat Per Sec", default: "100.0", type: "number", clientFile: "", category: "", description: "" };
    api.userSettingsSchema.mockResolvedValue({ engine: [exit], mapEngine: [exit], partitionEngine: [exit], game: [threat], partition: [threat], serverCustom: [] });
    api.userEngine.mockResolvedValue({ stdout: "sandworm_invulnerability_on_exit\t900.000000\n" });
    api.userGame.mockResolvedValue({ stdout: "walking_threat_per_sec\t100.0\n" });

    renderMapsPanel();
    await openModifiersTab();
    const exitField = await screen.findByLabelText("Sandworm Invulnerability on Exit");
    await waitFor(() => expect(exitField).toHaveValue(900));
    expect(screen.getByText("= 15 min")).toBeVisible();

    const exitSlider = screen.getByRole("slider", { name: "Sandworm Invulnerability on Exit slider" });
    fireEvent.change(exitSlider, { target: { value: "5400" } });
    expect(screen.getByText("= 1 h 30 min")).toBeVisible();
    // Screen readers hear the duration too.
    expect(exitSlider).toHaveAttribute("aria-valuetext", "5400 seconds, 1 h 30 min");
    // The slider's end is not a limit; the field says so on hover.
    expect(exitField).toHaveAttribute("title", "The slider covers common values. You can type a value beyond it.");
    fireEvent.change(exitField, { target: { value: "90061" } });
    expect(screen.getByText("= 1 d 1 h 1 min 1 s")).toBeVisible();
    // The stored value stays exactly what was typed.
    expect(exitField).toHaveValue(90061);

    // A rate per second is not a duration.
    expect(screen.getByLabelText("Walking Threat Per Sec")).toHaveValue(100);
    expect(document.querySelectorAll(".setting-duration")).toHaveLength(1);
  });

  it("leaves Spice Field settings out for Overmap and says why", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({
      maps: { stdout: JSON.stringify({ maps: [{ map: "Overmap", status: "Ready", mode: "Core Map", partitionId: "2" }] }) },
      services: { stdout: "" },
      readiness: { stdout: "" }
    });
    api.userSettingsSchema.mockResolvedValue({ engine: [], mapEngine: [], partitionEngine: [], partition: [], game: [SPICE_TICK_FIELD], serverCustom: [] });
    api.userGame.mockImplementation((map: string) =>
      Promise.resolve(map === "__global__" ? { stdout: "spice_manager_tick_rate_seconds\t5.000000\n" } : { stdout: "" })
    );

    renderMapsPanel();
    await openModifiersTab();
    expect(await screen.findByDisplayValue("5.000000")).toBeVisible();
    expect(screen.getByRole("button", { name: "Spice Fields" })).toBeEnabled();

    fireEvent.change(appliesTo(), { target: { value: "Overmap::2" } });
    expect(await screen.findByText(/doesn.t host spice fields/i)).toBeVisible();
    expect(screen.queryByDisplayValue("5.000000")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Spice Fields" })).toBeDisabled();
  });

  it("shows each Spice Field setting exactly once, so there is one editable surface per field", async () => {
    const api = mapsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
    api.status.mockResolvedValue({ maps: { stdout: "" }, services: { stdout: "" }, readiness: { stdout: "" } });
    api.userSettingsSchema.mockResolvedValue({
      engine: [], mapEngine: [], partitionEngine: [], partition: [],
      game: [
        { ...SPICE_TICK_FIELD, description: "" },
        { scope: "game", id: "gathering_amount", section: "/Script/DuneSandbox.GuildSettings", key: "GatheringAmount", default: "1.000000", type: "number", clientFile: "", category: "Multipliers", description: "" }
      ],
      serverCustom: []
    });
    api.userGame.mockResolvedValue({ stdout: "spice_manager_tick_rate_seconds\t5.000000\ngathering_amount\t1.000000\n" });

    renderMapsPanel();
    await openModifiersTab();
    expect(await screen.findByLabelText("Gathering Amount")).toBeVisible();
    // Spice Fields come from the Spice Field settings source only; the plain
    // UserGame list leaves them out, so the two drafts can never disagree.
    expect(screen.getAllByLabelText("Spice Manager Tick Rate Seconds")).toHaveLength(1);
  });
});
