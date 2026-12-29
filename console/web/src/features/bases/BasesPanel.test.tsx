import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { basesApi, type AutoRefillBase } from "../../api/bases";
import { mapsApi } from "../../api/maps";
import { BasesPanel } from "./BasesPanel";
import { invalidateInstanceNames } from "../maps/instanceNames";

vi.mock("../../api/bases", () => ({
  basesApi: {
    list: vi.fn(),
    supplies: vi.fn(),
    forPlayer: vi.fn(),
    refillGenerators: vi.fn(),
    cancelQueuedRefill: vi.fn(),
    pendingRefills: vi.fn(),
    deleteBase: vi.fn(),
    cancelQueuedDelete: vi.fn(),
    pendingDeletes: vi.fn(),
    autoRefill: vi.fn(),
    autoRefillSettings: vi.fn(),
    saveAutoRefillSettings: vi.fn(),
    setAutoRefill: vi.fn(),
    landClaim: vi.fn(),
    updateLandClaim: vi.fn(),
    permissions: vi.fn(),
    setPermissions: vi.fn(),
    transferToSystemCustodian: vi.fn(),
    permissionCandidates: vi.fn(),
    childAccess: vi.fn(),
    setChildAccess: vi.fn(),
    pendingChildAccess: vi.fn(),
    cancelQueuedChildAccess: vi.fn(),
    water: vi.fn(),
    refillWater: vi.fn(),
    cancelQueuedWaterRefill: vi.fn(),
    pendingWaterRefills: vi.fn(),
    autoRefillWater: vi.fn(),
    setAutoRefillWater: vi.fn(),
    inventory: vi.fn(),
    containerSlots: vi.fn(),
    deleteContainerItem: vi.fn(),
    addContainerItem: vi.fn()
  }
}));

vi.mock("../../api/client", () => ({
  apiDownload: vi.fn()
}));

vi.mock("../../api/maps", () => ({
  mapsApi: {
    sietchDimensions: vi.fn(),
    restartSietch: vi.fn(),
    respawn: vi.fn()
  }
}));

// BaseInventoryTab's Give/Fill panels use ItemCatalogCombobox, which fetches
// the catalog via adminApi.itemCatalog() on mount -- needed by this file's
// own inventory-tab-related tests, the same way BaseInventoryTab.test.tsx
// mocks it directly.
vi.mock("../../api/admin", () => ({
  adminApi: {
    itemCatalog: vi.fn().mockResolvedValue({ rows: [] })
  }
}));

function renderPanel(overrides: Partial<Parameters<typeof BasesPanel>[0]> = {}) {
  const props = {
    onError: vi.fn(),
    confirmAction: vi.fn().mockResolvedValue(true),
    restartGate: vi.fn().mockResolvedValue("immediate"),
    formatMutationResult: vi.fn().mockReturnValue("Action completed."),
    ...overrides
  };
  render(<BasesPanel {...props} />);
  return props;
}

// The same tools in the table of a player's bases, fed from the list mock.
function renderTable(overrides: Partial<Parameters<typeof BasesPanel>[0]> = {}) {
  vi.mocked(basesApi.forPlayer).mockImplementation(async (_id, params) => {
    const response = await basesApi.list(params);
    return { ...response, rows: response.rows.map((row) => ({ relationship: "Owner", ...row })) };
  });
  return renderPanel({ playerId: "42", ...overrides });
}

const commonRow = {
  base_type: "Sub-Fief",
  owner_name: "Chani",
  shared_with: [],
  map: "TheDeepDesert",
  partition_id: 8,
  x: 100,
  y: 200,
  z: 30,
  piece_count: 10,
  placeable_count: 4,
  fuelCells: 0,
  generatorRuntimeSeconds: 0,
  generators: []
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(basesApi.supplies).mockResolvedValue({ supported: true, bases: [] });
  // Instance names are cached at module scope so remounting the panel does not
  // respawn the CLI. That cache outlives a single test, so a case asserting a
  // cold lookup would otherwise read the previous case's resolved names.
  invalidateInstanceNames();
});

describe("BasesPanel player scope", () => {
  it("loads only the selected player's owned and shared bases", async () => {
    vi.mocked(basesApi.forPlayer).mockResolvedValue({
      capabilities: { bases: true },
      totalCount: 2,
      totalBases: 2,
      totalOwned: 1,
      totalShared: 1,
      totalPieces: 20,
      totalPlaceables: 8,
      rows: [
        { ...commonRow, base_id: "4101", name: "Owned Home", relationship: "Owner", generatorDataAvailable: false, generatorCount: 0 },
        { ...commonRow, base_id: "4102", name: "Shared Workshop", owner_name: "Stilgar", relationship: "Associate", generatorDataAvailable: false, generatorCount: 0 }
      ]
    });

    renderPanel({ playerId: "42", playerName: "Chani", embedded: true });

    await waitFor(() => expect(basesApi.forPlayer).toHaveBeenCalledWith("42", expect.objectContaining({ page: 0, pageSize: 5000 })));
    expect(basesApi.list).not.toHaveBeenCalled();
    expect(await screen.findByText("Owned Home")).toBeInTheDocument();
    // Bases merely shared with the player are not listed, and the totals
    // describe only the owned set (10 pieces / 4 placeables of the one base).
    expect(screen.queryByText("Shared Workshop")).not.toBeInTheDocument();
    const summary = screen.getByLabelText("Player base totals");
    expect(summary).toHaveTextContent("1 Owned");
    expect(summary).not.toHaveTextContent("Shared");
    expect(summary).toHaveTextContent("10 Building Pieces");
    expect(summary).toHaveTextContent("4 Placeables");
    expect(screen.getByText(/Bases owned by Chani/)).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Rows" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "First" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Page 1 of/)).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Search ID, name, type, or owner")).not.toBeInTheDocument();
    expect(document.querySelector(".player-bases-panel .bases-table")).toBeInTheDocument();
    expect(screen.getByText("Owned Home").closest("td")).toHaveAttribute("data-label", "Base Name");
    const download = screen.getAllByRole("button", { name: "Download Base" })[0];
    expect(download.closest("td")).toHaveAttribute("data-label", "Actions");
    // Opens the format choice for that base rather than downloading.
    fireEvent.click(download);
    const dialog = screen.getByRole("dialog", { name: "Download Base" });
    expect(dialog).toHaveTextContent("Owned Home");
    expect(within(dialog).getByRole("button", { name: /Download Blueprint/ })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: /Download Base Backup/ })).toBeEnabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Download Base" })).not.toBeInTheDocument();
  });

  it("switches Permission levels: asks the server, drops stale rows while loading, and words the empty state", async () => {
    const empty = { capabilities: { bases: true }, totalCount: 0, totalBases: 0, totalOwned: 0, totalShared: 0, totalPieces: 0, totalPlaceables: 0, rows: [] };
    vi.mocked(basesApi.forPlayer).mockResolvedValueOnce({
      ...empty, totalCount: 1, totalBases: 1, totalOwned: 1, totalPieces: 10, totalPlaceables: 4,
      rows: [{ ...commonRow, base_id: "4101", name: "Owned Home", relationship: "Owner", generatorDataAvailable: false, generatorCount: 0 }]
    });
    renderPanel({ playerId: "42", playerName: "Chani", embedded: true });
    expect(await screen.findByText("Owned Home")).toBeInTheDocument();

    let release!: (value: typeof empty) => void;
    vi.mocked(basesApi.forPlayer).mockReturnValueOnce(new Promise<typeof empty>((resolve) => { release = resolve; }) as never);
    fireEvent.change(screen.getByLabelText("Permission"), { target: { value: "coowner" } });

    await waitFor(() => expect(basesApi.forPlayer).toHaveBeenLastCalledWith("42", expect.objectContaining({ access: "coowner" })));
    // In flight: the previous level's rows are gone, and the dropdown stays visible but locked.
    expect(screen.queryByText("Owned Home")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Permission")).toBeDisabled();

    release(empty);
    expect(await screen.findByText("Chani has no co-owned bases. Try another Permission level.")).toBeInTheDocument();
    expect(screen.getByLabelText("Permission")).toBeEnabled();
    // The loading branch unmounted the select the user used; focus must come back to the live one.
    await waitFor(() => expect(screen.getByLabelText("Permission")).toHaveFocus());

    // "All levels" is the one level with no hint: the player has no bases at all.
    vi.mocked(basesApi.forPlayer).mockResolvedValueOnce(empty);
    fireEvent.change(screen.getByLabelText("Permission"), { target: { value: "all" } });
    expect(await screen.findByText("Chani has no bases.")).toBeInTheDocument();
  });

  it("does not bring back the previous level's rows when the new level fails to load", async () => {
    const owned = {
      capabilities: { bases: true }, totalCount: 1, totalBases: 1, totalOwned: 1, totalShared: 0, totalPieces: 10, totalPlaceables: 4,
      rows: [{ ...commonRow, base_id: "4101", name: "Owned Home", relationship: "Owner", generatorDataAvailable: false, generatorCount: 0 }]
    };
    vi.mocked(basesApi.forPlayer).mockResolvedValueOnce(owned);
    const props = renderPanel({ playerId: "42", playerName: "Chani", embedded: true });
    expect(await screen.findByText("Owned Home")).toBeInTheDocument();

    vi.mocked(basesApi.forPlayer).mockRejectedValueOnce(new Error("database unavailable"));
    fireEvent.change(screen.getByLabelText("Permission"), { target: { value: "coowner" } });

    await waitFor(() => expect(props.onError).toHaveBeenCalledWith(expect.stringContaining("database unavailable")));
    // Loading has ended, so the old level's rows are not what keeps the table empty: they were dropped.
    await waitFor(() => expect(screen.getByLabelText("Permission")).toBeEnabled());
    expect(screen.queryByText("Owned Home")).not.toBeInTheDocument();
    const summary = screen.getByLabelText("Player base totals");
    expect(summary).toHaveTextContent("0 Co-owned");
    expect(summary).toHaveTextContent("0 Building Pieces");
    expect(summary).toHaveTextContent("0 Placeables");
  });

  it("warns when a player's base list is capped instead of silently implying every base is shown", async () => {
    vi.mocked(basesApi.forPlayer).mockResolvedValue({
      capabilities: { bases: true }, totalCount: 5001, totalBases: 5001, totalOwned: 5001,
      totalShared: 0, totalPieces: 50010, totalPlaceables: 20004,
      rows: [{ ...commonRow, base_id: "4101", name: "Owned Home", relationship: "Owner", generatorDataAvailable: false, generatorCount: 0 }]
    });
    renderPanel({ playerId: "42", playerName: "Chani", embedded: true });
    expect(await screen.findByText(/more bases than can be listed here/)).toBeInTheDocument();
    expect(screen.getByLabelText("Player base totals")).toHaveTextContent("5,001 Owned");
  });
});

describe("BasesPanel focused navigation", () => {
  it("finds, expands, and focuses a base opened from another panel", async () => {
    vi.mocked(basesApi.list).mockResolvedValue({
      capabilities: { bases: true },
      totalCount: 1,
      totalBases: 1,
      totalPieces: 10,
      totalPlaceables: 4,
      rows: [{
        ...commonRow,
        base_id: "31573",
        name: "Desert Home",
        generatorDataAvailable: false,
        generatorCount: 0
      }]
    });

    renderPanel({ focusRequest: { baseId: "31573", nonce: 1 } });

    await waitFor(() => expect(basesApi.list).toHaveBeenCalledWith(expect.objectContaining({ q: "31573", page: 0 })));
    expect(await screen.findByDisplayValue("31573")).toBeInTheDocument();
    expect(await screen.findByRole("dialog", { name: "Desert Home" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  });
});

describe("BasesPanel page", () => {
  const supply = (baseId: number, name: string, hours: number | null, power: number | null, water: number | null) => ({ baseId, name, ownerName: "Chani", hours, power, water });
  const row = (id: number, name: string, extra = {}) => ({ ...commonRow, base_id: String(id), name, generatorDataAvailable: true, generatorCount: 2, generatorUptimeMultiplier: 1, generators: [{ type: "fuel", name: "Fuel-Powered Generator", fuelName: "Fuel Cell", fuelCells: 5, fuelCapacity: 50, generatorCount: 2, runtimeSeconds: 7200, unstockedCount: 0 }], ...extra });
  const queue = (baseId: number) => ({ supported: true, total: 1, pending: [{ baseId, map: "DeepDesert", partitionId: 59, queuedAt: new Date().toISOString(), attempts: 0, lastError: "" }], byTarget: [] });

  beforeEach(() => {
    vi.mocked(basesApi.list).mockResolvedValue({
      capabilities: { bases: true, generatorRefill: true, generatorRefillQueue: true, waterRefill: true, waterRefillQueue: true, basePermissions: true, baseChildAccess: true, baseDelete: true, baseDeleteQueue: true },
      totalCount: 3, totalBases: 3, totalPieces: 30, totalPlaceables: 12, rows: [row(1, "Dry"), row(2, "Thirsty"), row(3, "Full")]
    } as never);
    vi.mocked(basesApi.supplies).mockResolvedValue({ supported: true, bases: [supply(1, "Dry", 2, 10, 80), supply(2, "Thirsty", 100, 90, 20), supply(3, "Full", 200, 95, 95)] });
    for (const pending of [basesApi.pendingRefills, basesApi.pendingWaterRefills, basesApi.pendingDeletes, basesApi.pendingChildAccess]) vi.mocked(pending).mockResolvedValue({ supported: true, total: 0, pending: [], byTarget: [] });
    const rules = { supported: true, thresholdPercent: 50, windtrapThresholdPercent: 40, intervalHours: 24, nextRunAt: "", lastRunAt: "", lastRunStatus: "", lastRunDetail: "", total: 0, bases: [] };
    vi.mocked(basesApi.autoRefill).mockResolvedValue(rules);
    vi.mocked(basesApi.autoRefillWater).mockResolvedValue(rules);
    vi.mocked(basesApi.water).mockResolvedValue({ supported: true, baseId: 1, containers: [{ type: "waterCistern", name: "Water Cistern", count: 1, stored: 500, capacity: 1000, percent: 50 }] });
  });

  it("asks for the bases in supply order and counts what needs attention", async () => {
    renderPanel();
    expect(await screen.findByRole("heading", { name: "2 Bases Need a Refill" })).toBeInTheDocument();
    expect(basesApi.list).toHaveBeenCalledWith(expect.objectContaining({ sortColumn: "supply", sortDirection: "asc" }));
    const pills = within(screen.getByRole("tablist", { name: "Filter Bases" }));
    expect(pills.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["All3", "Needs Refill2", "No Auto Refill3"]);
    fireEvent.click(pills.getByRole("tab", { name: /^Needs Refill/ }));
    await waitFor(() => expect(basesApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ need: "low", page: 0 })));
  });

  it("refills all bases that need it behind one confirmation, each with only what is low", async () => {
    vi.mocked(basesApi.refillGenerators).mockResolvedValue({ supported: true, result: { ok: true, baseId: 1, queued: true } });
    vi.mocked(basesApi.refillWater).mockRejectedValue(new Error("no storage"));
    const props = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: /Refill All 2/ }));
    await waitFor(() => expect(basesApi.refillWater).toHaveBeenCalledWith("2"));
    expect(vi.mocked(basesApi.refillGenerators).mock.calls).toEqual([["1"]]);
    expect(basesApi.refillWater).toHaveBeenCalledTimes(1);
    expect(props.confirmAction).toHaveBeenCalledTimes(1);
    expect(props.confirmAction).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ warning: expect.stringContaining("queued and applied the next time") }));
    expect(await screen.findByText(/1 refill queued for the next map restart\. Not refilled: Thirsty, water: no storage/)).toBeInTheDocument();
  });

  it("writes nothing when the confirmation is declined", async () => {
    renderPanel({ confirmAction: vi.fn().mockResolvedValue(false) });
    fireEvent.click((await screen.findAllByRole("button", { name: "Refill" }))[0]);
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Refill" })[0]).toBeEnabled());
    expect(basesApi.refillGenerators).not.toHaveBeenCalled();
    expect(basesApi.refillWater).not.toHaveBeenCalled();
  });

  it("drops a base from the list of needy ones once its refill is queued", async () => {
    vi.mocked(basesApi.pendingRefills).mockResolvedValue(queue(1));
    renderPanel();
    expect(await screen.findByRole("heading", { name: "1 Base Needs a Refill" })).toBeInTheDocument();
    expect(await within(await screen.findByRole("button", { name: "Open Dry" })).findByText("Refill Queued")).toBeInTheDocument();
  });

  it("keeps a base open that its refill moved out of the list, until it is closed", async () => {
    vi.mocked(basesApi.refillGenerators).mockResolvedValue({ supported: true, result: { ok: true, baseId: 1 } } as never);
    vi.mocked(basesApi.refillWater).mockResolvedValue({ supported: true, result: { ok: true, baseId: 1 } } as never);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Open Dry" }));
    const loads = vi.mocked(basesApi.list).mock.calls.length;
    vi.mocked(basesApi.list).mockResolvedValue({ capabilities: { bases: true, generatorRefill: true }, totalCount: 1, totalBases: 3, totalPieces: 30, totalPlaceables: 12, rows: [row(2, "Thirsty")] } as never);
    fireEvent.click(within(screen.getByRole("dialog", { name: "Dry" })).getByRole("button", { name: /^Refill/ }));
    await waitFor(() => expect(vi.mocked(basesApi.list).mock.calls.length).toBeGreaterThan(loads));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Open Dry" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "Dry" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close Details" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Dry" })).toBeNull());
  });

  it("says so when the levels cannot be read, instead of calling every base supplied", async () => {
    vi.mocked(basesApi.supplies).mockRejectedValue(new Error("offline"));
    renderPanel();
    expect(await screen.findByText("Supplies Are Not Known")).toBeInTheDocument();
    expect(screen.queryByText("All Bases Are Supplied")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Dry" })).toBeInTheDocument();
  });

  it("opens a base on its overview and keeps every tool in one of its tabs", async () => {
    vi.mocked(basesApi.permissions).mockResolvedValue({ supported: true, baseId: 1, actorId: "1", map: "DeepDesert", mapNameId: 7, entries: [{ playerId: "4", name: "Chani", rank: 1, label: "Owner", canonical: true }] } as never);
    vi.mocked(basesApi.childAccess).mockResolvedValue({ supported: true, inspected: 1, rows: [{ actorId: "9", name: "Main Door", buildingType: "door", group: "door", currentAccess: 3, currentAccessLabel: "Sub-Fief", isSubFief: false }] } as never);
    vi.mocked(basesApi.deleteBase).mockResolvedValue({ supported: true, backupCreated: false, result: { ok: true, baseId: 1, queued: true } });
    vi.mocked(basesApi.setChildAccess).mockResolvedValue({ supported: true, result: { ok: true, baseId: 1, queued: true } });
    const props = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Open Dry" }));
    const dialog = within(screen.getByRole("dialog", { name: "Dry" }));
    expect(dialog.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Overview", "Inventory", "Permissions", "Power and Water", "Land Claim"]);

    fireEvent.click(dialog.getByRole("button", { name: /Delete Base/ }));
    await waitFor(() => expect(basesApi.deleteBase).toHaveBeenCalledWith("1"));
    expect(props.confirmAction).toHaveBeenCalledWith(expect.stringContaining('Delete "Dry"'), expect.objectContaining({ danger: true, warning: expect.stringContaining("full database backup") }));

    fireEvent.click(dialog.getByRole("tab", { name: "Power and Water" }));
    expect(dialog.getByRole("meter", { name: "Fuel-Powered Generator" })).toHaveAttribute("aria-valuenow", "10");
    expect(dialog.getByText("2h 0m left")).toBeInTheDocument();
    expect(await dialog.findByRole("meter", { name: "Water Cistern" })).toHaveAttribute("aria-valuenow", "50");
    expect(dialog.getAllByRole("switch", { name: "Automatic Refill" })).toHaveLength(2);

    fireEvent.click(dialog.getByRole("tab", { name: "Permissions" }));
    expect(await dialog.findByRole("group", { name: "Rank for Chani" })).toBeInTheDocument();
    fireEvent.click(within(await dialog.findByRole("group", { name: "Access to Door" })).getByRole("button"));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Guild" }));
    fireEvent.click(dialog.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(basesApi.setChildAccess).toHaveBeenCalledWith("1", [{ actorId: "9", accessLevel: 4 }]));
  });

  it("keeps a base with a queued delete out of reach for refills and offers to keep it", async () => {
    vi.mocked(basesApi.pendingDeletes).mockResolvedValue(queue(1));
    vi.mocked(basesApi.cancelQueuedDelete).mockResolvedValue({ supported: true, result: { ok: true, baseId: 1, pending: 0 } });
    renderPanel();
    expect(await within(await screen.findByRole("button", { name: "Open Dry" })).findByText("Delete Queued")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open Dry" }));
    const dialog = within(screen.getByRole("dialog", { name: "Dry" }));
    expect(dialog.getByRole("button", { name: /Refill Power and Water/ })).toBeDisabled();
    const keep = dialog.getByRole("button", { name: "Cancel Queued Delete" });
    fireEvent.click(keep);
    expect(basesApi.cancelQueuedDelete).not.toHaveBeenCalled();
    fireEvent.click(keep);
    await waitFor(() => expect(basesApi.cancelQueuedDelete).toHaveBeenCalledWith("1"));
  });
});

describe("BasesPanel generator details", () => {
  it("keeps fuel and spice generators separate and distinguishes unavailable data", async () => {
    vi.mocked(basesApi.list).mockResolvedValue({
      capabilities: { bases: true },
      totalCount: 2,
      totalBases: 2,
      totalPieces: 20,
      totalPlaceables: 8,
      rows: [
        {
          ...commonRow,
          base_id: "1006",
          name: "Sietch One",
          generatorDataAvailable: true,
          generatorCount: 2,
          fuelCells: 3,
          generatorRuntimeSeconds: 7200,
          generatorUptimeMultiplier: 2,
          generatorUptimeEventLabel: "Double generator uptime event",
          generatorUptimeEventEndsAt: "2026-09-01T00:00:00.000Z",
          generators: [
            { type: "fuel", name: "Fuel-Powered Generator", fuelName: "Fuel Cell", fuelCells: 1, generatorCount: 1, runtimeSeconds: 7200 },
            { type: "spice", name: "Spice-Powered Generator", fuelName: "Spice-infused Fuel Cell", fuelCells: 2, generatorCount: 1, runtimeSeconds: 21600 }
          ]
        },
        {
          ...commonRow,
          base_id: "1007",
          name: "Sietch Two",
          generatorDataAvailable: false,
          generatorCount: 0
        }
      ]
    });

    renderTable();

    await waitFor(() => expect(screen.getByText("2 · Lowest Queued Reserve 2h 0m", { selector: ".bases-generator-summary" })).toBeInTheDocument());
    expect(screen.getAllByText("10", { selector: "td, td *" })).toHaveLength(2);
    // A native title tooltip repeats the same text so a hover always shows it
    // in full, even if a narrow column ever clips the visible text.
    expect(screen.getByText("2 · Lowest Queued Reserve 2h 0m", { selector: ".bases-generator-summary" })).toHaveAttribute(
      "title",
      "2 · Lowest Queued Reserve 2h 0m. Queued Reserve counts fuel still in inventory. It excludes fuel currently burning, so the in-game Total Uptime may be higher."
    );
    expect(screen.getByText("Unavailable")).toHaveAttribute("title", "Generator data is unavailable");
    // The chevron always renders now -- every base can be expanded into at
    // least the Water tab, even one with no generator data at all.
    expect(screen.getByRole("button", { name: "Show details for Sietch Two" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show details for Sietch One" }));

    expect(screen.getByText("Fuel-Powered Generator")).toBeInTheDocument();
    expect(screen.getByText("Spice-Powered Generator")).toBeInTheDocument();
    expect(document.querySelectorAll(".bases-card")).toHaveLength(2);
    expect(screen.getAllByText("Fuel Queued")).toHaveLength(2);
    expect(screen.getByText("1 Fuel Cell")).toBeInTheDocument();
    expect(screen.getByText("2 Spice-infused Fuel Cells")).toBeInTheDocument();
    expect(within(screen.getByRole("tabpanel")).getByText("2h 0m")).toBeInTheDocument();
    expect(screen.getByText("6h 0m")).toBeInTheDocument();
    expect(screen.getByText("2× Uptime Event")).toHaveClass("bases-uptime-event-badge");
    expect(screen.getByText(/Ends Aug 31, 2026/)).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("Queued Reserve counts fuel still in inventory");
    expect(screen.getByRole("note")).toHaveTextContent("excludes fuel currently burning");
  });

  it("renders both wind turbine types and reports generators with no queued fuel", async () => {
    vi.mocked(basesApi.list).mockResolvedValue({
      capabilities: { bases: true },
      totalCount: 1,
      totalBases: 1,
      totalPieces: 10,
      totalPlaceables: 4,
      rows: [
        {
          ...commonRow,
          base_id: "1008",
          name: "Sietch Three",
          generatorDataAvailable: true,
          generatorCount: 4,
          // The lowest queued reserve excludes the unstocked fuel generator.
          generatorRuntimeSeconds: 10800,
          generatorUnstockedCount: 1,
          generatorAllUnstocked: false,
          generators: [
            { type: "fuel", name: "Fuel-Powered Generator", fuelName: "Fuel Cell", fuelCells: 0, generatorCount: 1, runtimeSeconds: 0, unstockedCount: 1 },
            { type: "spice", name: "Spice-Powered Generator", fuelName: "Spice-infused Fuel Cell", fuelCells: 2, generatorCount: 1, runtimeSeconds: 10800, unstockedCount: 0 },
            { type: "windTurbineOmni", name: "Omnidirectional Wind Turbine", fuelName: "Lubricant", fuelCells: 467, generatorCount: 1, runtimeSeconds: 1681200, unstockedCount: 0 },
            { type: "windTurbineDirectional", name: "Directional Wind Turbine", fuelName: "Lubricant", fuelCells: 38, generatorCount: 1, runtimeSeconds: 205200, unstockedCount: 0 }
          ]
        }
      ]
    });

    renderTable();

    // Wait for this test's API response specifically. Waiting for any summary
    // is flaky because the panel intentionally renders its module-level cache
    // while the fresh request is in flight.
    const alert = await screen.findByText("1 with no queued fuel", { selector: ".bases-fuel-alert" });
    const summary = alert.closest(".bases-generator-summary");
    expect(summary?.textContent?.replace(/\s+/g, " ").trim()).toBe("4 · 1 with no queued fuel Lowest Queued Reserve 3h 0m");
    expect(summary).toHaveAttribute(
      "title",
      "4 · 1 with no queued fuel · Lowest Queued Reserve 3h 0m. Queued Reserve counts fuel still in inventory. It excludes fuel currently burning, so the in-game Total Uptime may be higher."
    );

    fireEvent.click(screen.getByRole("button", { name: "Show details for Sietch Three" }));

    expect(screen.getByText("Fuel-Powered Generator")).toBeInTheDocument();
    expect(screen.getByText("Spice-Powered Generator")).toBeInTheDocument();
    expect(screen.getByText("Omnidirectional Wind Turbine")).toBeInTheDocument();
    expect(screen.getByText("Directional Wind Turbine")).toBeInTheDocument();
    expect(screen.getByText("1 of 1")).toBeInTheDocument();
  });

  it("shows windtraps in the Power tab with filter wording", async () => {
    vi.mocked(basesApi.list).mockResolvedValue({
      capabilities: { bases: true },
      totalCount: 1,
      totalBases: 1,
      totalPieces: 10,
      totalPlaceables: 3,
      rows: [
        {
          ...commonRow,
          base_id: "1010",
          name: "Sietch Traps",
          generatorDataAvailable: true,
          generatorCount: 1,
          windtrapCount: 2,
          generatorRuntimeSeconds: 3600,
          generatorUnstockedCount: 1,
          generatorAllUnstocked: false,
          generators: [
            { type: "fuel", name: "Fuel-Powered Generator", fuelName: "Fuel Cell", fuelCells: 1, generatorCount: 1, runtimeSeconds: 3600, unstockedCount: 0 },
            { type: "windtrap", name: "Windtrap", fuelName: "Filter", fuelCells: 0, generatorCount: 1, runtimeSeconds: 0, unstockedCount: 1 },
            { type: "largeWindtrap", name: "Large Windtrap", fuelName: "Filter", fuelCells: 4, generatorCount: 1, runtimeSeconds: 345600, unstockedCount: 0 }
          ]
        }
      ]
    });

    renderTable();
    fireEvent.click(await screen.findByRole("button", { name: "Show details for Sietch Traps" }));

    const card = (title: string) => screen.getByText(title, { selector: ".bases-card-title" }).closest(".bases-card");
    expect(card("Windtrap")?.textContent).toContain("Windtraps1Filters Queued0 FiltersNo Queued Filters1 of 1");
    expect(card("Large Windtrap")?.textContent).toContain("Windtraps1Filters Queued4 Filters");
    expect(card("Fuel-Powered Generator")?.textContent).toContain("Generators1Fuel Queued1 Fuel Cell");
  });

  it("shows a cooling system as its own card and does not count it as a generator", async () => {
    vi.mocked(basesApi.list).mockResolvedValue({
      capabilities: { bases: true, generatorRefill: true },
      totalCount: 1,
      totalBases: 1,
      totalPieces: 10,
      totalPlaceables: 1,
      rows: [
        {
          ...commonRow,
          base_id: "1011",
          name: "Sietch Ice",
          generatorDataAvailable: true,
          generatorCount: 0,
          windtrapCount: 0,
          generatorRuntimeSeconds: 0,
          generatorUnstockedCount: 0,
          generatorAllUnstocked: false,
          generators: [
            { type: "coolingSystem", name: "Industrial Cooling System", fuelName: "Processed Ice", fuelCells: 1440, generatorCount: 1, runtimeSeconds: 3600, unstockedCount: 0 }
          ]
        }
      ]
    });

    renderTable();
    fireEvent.click(await screen.findByRole("button", { name: "Show details for Sietch Ice" }));

    const card = screen.getByText("Industrial Cooling System", { selector: ".bases-card-title" }).closest(".bases-card");
    expect(card?.textContent).toContain("Cooling Systems1Fuel Queued1,440 Processed IceLowest Queued Reserve1h 0m");
    expect(screen.getByRole("button", { name: "Refill Generators" })).toBeDisabled();
  });

  it("reports when every generator has no queued fuel without claiming active burns stopped", async () => {
    vi.mocked(basesApi.list).mockResolvedValue({
      capabilities: { bases: true },
      totalCount: 1,
      totalBases: 1,
      totalPieces: 10,
      totalPlaceables: 4,
      rows: [
        {
          ...commonRow,
          base_id: "1009",
          name: "Sietch Four",
          generatorDataAvailable: true,
          generatorCount: 2,
          generatorRuntimeSeconds: 0,
          generatorUnstockedCount: 2,
          generatorAllUnstocked: true,
          generators: [
            { type: "fuel", name: "Fuel-Powered Generator", fuelName: "Fuel Cell", fuelCells: 0, generatorCount: 2, runtimeSeconds: 0, unstockedCount: 2 }
          ]
        }
      ]
    });

    renderTable();

    const alert = await screen.findByText("No generators have queued fuel", { selector: ".bases-fuel-alert" });
    const summary = alert.closest(".bases-generator-summary");
    expect(summary?.textContent?.replace(/\s+/g, " ").trim()).toBe("2 · No generators have queued fuel");
    expect(summary).toHaveAttribute(
      "title",
      "2 · No generators have queued fuel. Queued Reserve counts fuel still in inventory. It excludes fuel currently burning, so the in-game Total Uptime may be higher."
    );
  });
});

describe("BasesPanel generator refill", () => {
  function listResponse(capabilities: Record<string, unknown>, row: Record<string, unknown>) {
    return {
      capabilities,
      totalCount: 1,
      totalBases: 1,
      totalPieces: 10,
      totalPlaceables: 4,
      rows: [{ ...commonRow, ...row }]
    };
  }

  const stockedBase = {
    base_id: "2001",
    name: "Sietch Refill",
    generatorDataAvailable: true,
    generatorCount: 2,
    generatorRuntimeSeconds: 7200,
    generators: [
      { type: "fuel", name: "Fuel-Powered Generator", fuelName: "Fuel Cell", fuelCells: 1, generatorCount: 1, runtimeSeconds: 7200 }
    ]
  };

  // Every test in this file shares the panel's module-level cache, so the
  // previous test's rows render while this test's request is still in flight.
  // Each base name is unique; waiting for it proves the fresh rows landed and
  // that the capability flag alongside them has been applied.
  async function awaitFreshRows(baseName: string) {
    await screen.findByText(baseName);
    return screen.getByRole("button", { name: "Refill Generators" });
  }

  it("leaves Isotope Generators out of the refill, and disables it when a base has nothing else", async () => {
    const isotope = { type: "isotope", name: "Isotope Generator", fuelName: "Isotope Fuel", fuelCells: 5, generatorCount: 1, runtimeSeconds: 36000, unstockedCount: 0 };
    vi.mocked(basesApi.list).mockResolvedValue(listResponse({ bases: true, generatorRefill: true },
      { ...stockedBase, name: "Sietch Isotope Mixed", generatorCount: 3, generators: [isotope] }));
    const props = renderTable();
    fireEvent.click(await awaitFreshRows("Sietch Isotope Mixed"));
    await waitFor(() => expect(props.confirmAction).toHaveBeenCalledWith(
      'Refill 2 power devices at "Sietch Isotope Mixed" to full fuel?', expect.anything()));
    cleanup();

    vi.mocked(basesApi.list).mockResolvedValue(listResponse({ bases: true, generatorRefill: true },
      { ...stockedBase, name: "Sietch Isotope Only", generatorCount: 1, generators: [isotope] }));
    renderTable();
    expect(await awaitFreshRows("Sietch Isotope Only")).toBeDisabled();
  });

  it("confirms, posts the refill, and reports what each device gained", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(listResponse({ bases: true, generatorRefill: true }, stockedBase));
    vi.mocked(basesApi.refillGenerators).mockResolvedValue({
      supported: true,
      result: {
        ok: true,
        baseId: 2001,
        totalAdded: 856,
        devices: [
          { placeableId: "91204", type: "fuel", label: "Fuel-Powered Generator", fuelName: "Fuel Cell", before: 42, after: 499, added: 457, capped: false },
          { placeableId: "91318", type: "windTurbineOmni", label: "Omnidirectional Wind Turbine", fuelName: "Low-grade Lubricant", before: 100, after: 499, added: 399, capped: false }
        ]
      }
    });

    const props = renderTable();
    const refill = await awaitFreshRows("Sietch Refill");
    expect(refill).toBeEnabled();

    fireEvent.click(refill);

    await waitFor(() => expect(props.confirmAction).toHaveBeenCalledWith(
      'Refill 2 power devices at "Sietch Refill" to full fuel?',
      {
        title: "Refill Generators",
        confirmLabel: "Refill",
        // This base's schema reports generatorRefill without generatorRefillQueue,
        // so the dialog must warn about the direct write rather than promise queueing.
        warning: expect.stringContaining("Refill writes fuel straight to the database")
      }
    ));
    await waitFor(() => expect(basesApi.refillGenerators).toHaveBeenCalledWith("2001"));
    expect(await screen.findByText(/Added 856 fuel units across 2 devices/)).toBeInTheDocument();
    expect(screen.getByText(/Fuel-Powered Generator: \+457 Fuel Cells/)).toBeInTheDocument();
    expect(screen.getByText(/Omnidirectional Wind Turbine: \+399 Low-grade Lubricants/)).toBeInTheDocument();
    // The list is refetched so the row shows post-refill fuel, not the cache.
    expect(vi.mocked(basesApi.list).mock.calls.length).toBeGreaterThan(1);
  });

  it("does not post when the confirm dialog is declined", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(listResponse({ bases: true, generatorRefill: true }, { ...stockedBase, base_id: "2002", name: "Sietch Declined" }));

    renderTable({ confirmAction: vi.fn().mockResolvedValue(false) });
    fireEvent.click(await awaitFreshRows("Sietch Declined"));

    await waitFor(() => expect(basesApi.refillGenerators).not.toHaveBeenCalled());
  });

  it("reports an already-full base as nothing added rather than a failure", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(listResponse({ bases: true, generatorRefill: true }, { ...stockedBase, base_id: "2003", name: "Sietch Full" }));
    vi.mocked(basesApi.refillGenerators).mockResolvedValue({
      supported: true,
      result: {
        ok: true,
        baseId: 2003,
        totalAdded: 0,
        devices: [
          { placeableId: "91204", type: "fuel", label: "Fuel-Powered Generator", fuelName: "Fuel Cell", before: 499, after: 499, added: 0, capped: false }
        ]
      }
    });

    renderTable();
    fireEvent.click(await awaitFreshRows("Sietch Full"));

    expect(await screen.findByText("All 1 device was already full. Nothing added.")).toBeInTheDocument();
  });

  it("refills a windtrap-only base without counting its windtraps as generators", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(listResponse({ bases: true, generatorRefill: true }, {
      base_id: "2006",
      name: "Sietch Windtraps",
      generatorDataAvailable: true,
      // The backend keeps windtraps out of the generator totals.
      generatorCount: 0,
      windtrapCount: 2,
      generatorRuntimeSeconds: 0,
      generators: [
        { type: "windtrap", name: "Windtrap", fuelName: "Filter", fuelCells: 3, generatorCount: 2, runtimeSeconds: 28800, unstockedCount: 1 }
      ]
    }));

    vi.mocked(basesApi.refillGenerators).mockResolvedValue({
      supported: true,
      result: {
        ok: true,
        baseId: 2006,
        totalAdded: 3,
        devices: [
          { placeableId: "93001", type: "windtrap", label: "Windtrap", fuelName: "Standard Filter", before: 2, after: 5, added: 3, capped: false },
          { placeableId: "93002", type: "windtrap", label: "Windtrap", fuelName: "Standard Filter", before: 5, after: 5, added: 0, capped: false }
        ]
      }
    });

    const props = renderTable();
    const refill = await awaitFreshRows("Sietch Windtraps");
    // The accessible name stays "Refill Generators"; the tooltip says what it does here.
    expect(refill).toHaveAttribute("title", "Refill Windtrap Filters");
    // The Generators column has nothing to report, but the filters still refill.
    const row = screen.getByText("Sietch Windtraps").closest("tr");
    expect(row).not.toBeNull();
    expect(row?.querySelector(".bases-generator-summary")).toBeNull();
    expect(refill).toBeEnabled();

    fireEvent.click(refill);

    await waitFor(() => expect(props.confirmAction).toHaveBeenCalledWith(
      'Refill 2 power devices at "Sietch Windtraps" to full fuel and filters?',
      expect.objectContaining({ title: "Refill Generators" })
    ));
    // Only filters were added, so the summary must not claim fuel.
    expect(await screen.findByText(/Added 3 filter units across 1 device\./)).toBeInTheDocument();
    expect(screen.getByText(/Windtrap: \+3 Standard Filters/)).toBeInTheDocument();
  });

  it("disables refill when the database cannot support it or the base has no generators", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(listResponse({ bases: true, generatorRefill: false }, { ...stockedBase, base_id: "2004", name: "Sietch Unsupported" }));

    renderTable();

    const refill = await awaitFreshRows("Sietch Unsupported");
    expect(refill).toBeDisabled();
    expect(refill).toHaveAttribute("title", "Refill is unsupported on this database");
  });

  it("disables refill when generator data could not be read", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(listResponse(
      { bases: true, generatorRefill: true },
      { ...stockedBase, base_id: "2005", name: "Sietch Unknown", generatorDataAvailable: false, generatorCount: 0, generators: [] }
    ));

    renderTable();

    const refill = await awaitFreshRows("Sietch Unknown");
    expect(refill).toBeDisabled();
    expect(refill).toHaveAttribute("title", "Generator data is unavailable for this base");
  });
});

describe("BasesPanel base deletion", () => {
  function listResponse(capabilities: Record<string, unknown>, row: Record<string, unknown>) {
    return {
      capabilities,
      totalCount: 1,
      totalBases: 1,
      totalPieces: 10,
      totalPlaceables: 4,
      rows: [{ ...commonRow, ...row }]
    };
  }

  const deletableBase = {
    base_id: "2101",
    name: "Sietch Delete",
    generatorDataAvailable: true,
    generatorCount: 1,
    generators: [
      { type: "fuel", name: "Fuel-Powered Generator", fuelName: "Fuel Cell", fuelCells: 1, generatorCount: 1, runtimeSeconds: 0 }
    ]
  };

  beforeEach(() => {
    vi.mocked(basesApi.pendingDeletes).mockResolvedValue({ supported: true, total: 0, pending: [], byTarget: [] });
  });

  async function awaitFreshRows(baseName: string) {
    await screen.findByText(baseName);
    return screen.getByRole("button", { name: "Delete Base" });
  }

  it("hides the Delete Base action when the schema does not support it", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(listResponse({ bases: true }, { ...deletableBase, base_id: "2100", name: "Sietch NoDelete" }));

    renderTable();
    await screen.findByText("Sietch NoDelete");

    expect(screen.queryByRole("button", { name: "Delete Base" })).not.toBeInTheDocument();
  });

  it("confirms with the piece/placeable counts and deletes immediately when the map is already write-safe", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(listResponse({ bases: true, baseDelete: true, baseDeleteQueue: false }, deletableBase));
    vi.mocked(basesApi.deleteBase).mockResolvedValue({
      supported: true,
      backupCreated: true,
      result: { ok: true, baseId: 2101, deletedActorCount: 5, deletedBuildingCount: 3, deletedPlaceableCount: 1 }
    });

    const props = renderTable();
    const deleteButton = await awaitFreshRows("Sietch Delete");
    expect(deleteButton).toBeEnabled();

    fireEvent.click(deleteButton);

    await waitFor(() => expect(props.confirmAction).toHaveBeenCalledWith(
      'Delete "Sietch Delete"? This permanently deletes the base and everything built or stored in it.',
      {
        title: "Delete Base",
        confirmLabel: "Delete",
        danger: true,
        details: [
          { label: "Building Pieces", value: "10", tone: "danger" },
          { label: "Placeables", value: "4", tone: "danger" }
        ],
        // No queue capability on this schema, so the warning must promise an
        // immediate write, not a queued one.
        warning: expect.stringContaining("straight to the database")
      }
    ));
    await waitFor(() => expect(basesApi.deleteBase).toHaveBeenCalledWith("2101"));
    expect(await screen.findByText('"Sietch Delete" was deleted.')).toBeInTheDocument();
    // The row is gone, so the list is refetched rather than patched locally.
    expect(vi.mocked(basesApi.list).mock.calls.length).toBeGreaterThan(1);
  });

  it("does not delete when the confirm dialog is declined", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(listResponse(
      { bases: true, baseDelete: true, baseDeleteQueue: false },
      { ...deletableBase, base_id: "2102", name: "Sietch Declined Delete" }
    ));

    renderTable({ confirmAction: vi.fn().mockResolvedValue(false) });
    fireEvent.click(await awaitFreshRows("Sietch Declined Delete"));

    await waitFor(() => expect(basesApi.deleteBase).not.toHaveBeenCalled());
  });

  it("queues the delete when the map is live and warns that it will apply on the next restart", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(listResponse(
      { bases: true, baseDelete: true, baseDeleteQueue: true },
      { ...deletableBase, base_id: "2103", name: "Sietch Queue Delete" }
    ));
    vi.mocked(basesApi.deleteBase).mockResolvedValue({
      supported: true,
      backupCreated: false,
      result: { ok: true, queued: true, baseId: 2103, map: "HaggaBasin", partitionId: 3 }
    });

    const props = renderTable();
    fireEvent.click(await awaitFreshRows("Sietch Queue Delete"));

    await waitFor(() => expect(props.confirmAction).toHaveBeenCalledWith(
      'Delete "Sietch Queue Delete"? This permanently deletes the base and everything built or stored in it.',
      expect.objectContaining({ warning: expect.stringContaining("queued and applied") })
    ));
    await waitFor(() => expect(basesApi.deleteBase).toHaveBeenCalledWith("2103"));
    expect(await screen.findByText(/is queued and applies when this map next restarts or stops/)).toBeInTheDocument();
    expect(basesApi.pendingDeletes).toHaveBeenCalled();
  });

  it("shows the queued-delete pill, blocks refills on that row, and cancels through basesApi.cancelQueuedDelete", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(listResponse(
      { bases: true, baseDelete: true, baseDeleteQueue: true, generatorRefill: true },
      { ...deletableBase, base_id: "2104", name: "Sietch Pending Delete" }
    ));
    vi.mocked(basesApi.pendingDeletes).mockResolvedValue({
      supported: true,
      total: 1,
      pending: [{ baseId: 2104, map: "HaggaBasin", partitionId: 3, queuedAt: new Date().toISOString(), attempts: 0, lastError: "" }],
      byTarget: [{ map: "HaggaBasin", partitionId: 3, partitionMap: "Survival_1", dimensionIndex: 0, count: 1 }]
    });

    renderTable();
    await screen.findByText("Sietch Pending Delete");

    expect(await screen.findByRole("button", { name: "Cancel Queued Delete" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete Base" })).not.toBeInTheDocument();

    // Server-side, this base rejects every other mutation while its delete is
    // pending -- the row must not offer a control that would just 409.
    const refill = screen.getByRole("button", { name: "Refill Generators" });
    expect(refill).toBeDisabled();
    expect(refill).toHaveAttribute("title", "Blocked while a delete is queued for this base");
  });

  it("cancelling the queued delete calls the API and refreshes the pending list", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(listResponse(
      { bases: true, baseDelete: true, baseDeleteQueue: true },
      { ...deletableBase, base_id: "2105", name: "Sietch Cancel Delete" }
    ));
    vi.mocked(basesApi.pendingDeletes).mockResolvedValue({
      supported: true,
      total: 1,
      pending: [{ baseId: 2105, map: "HaggaBasin", partitionId: 3, queuedAt: new Date().toISOString(), attempts: 0, lastError: "" }],
      byTarget: [{ map: "HaggaBasin", partitionId: 3, partitionMap: "Survival_1", dimensionIndex: 0, count: 1 }]
    });
    vi.mocked(basesApi.cancelQueuedDelete).mockResolvedValue({ supported: true, result: { ok: true, baseId: 2105, pending: 0 } });

    renderTable();
    await screen.findByText("Sietch Cancel Delete");

    // The button asks once more in place; one click alone changes nothing.
    const cancel = await screen.findByRole("button", { name: "Cancel Queued Delete" });
    fireEvent.click(cancel);
    expect(cancel).toHaveTextContent("Cancel Delete?");
    expect(basesApi.cancelQueuedDelete).not.toHaveBeenCalled();
    fireEvent.click(cancel);
    await waitFor(() => expect(basesApi.cancelQueuedDelete).toHaveBeenCalledWith("2105"));
    expect(await screen.findByText('Queued delete for "Sietch Cancel Delete" was canceled.')).toBeInTheDocument();
  });

  // A queued permission change is invisible from the list otherwise: unlike
  // refills and deletes it has no always-present button to swap out, so the
  // badge is the only signal a queue exists before opening the row.
  it("shows the queued-permission pill counting pieces, and discards through basesApi.cancelQueuedChildAccess", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(listResponse(
      { bases: true, baseChildAccess: true, baseChildAccessQueue: true },
      { ...deletableBase, base_id: "2106", name: "Sietch Pending Permissions" }
    ));
    vi.mocked(basesApi.pendingChildAccess).mockResolvedValue({
      supported: true,
      total: 1,
      pending: [{
        baseId: 2106, map: "DeepDesert", partitionId: 59, queuedAt: new Date().toISOString(), attempts: 0, lastError: "",
        updates: [{ actorId: "44186", accessLevel: 3 }, { actorId: "44187", accessLevel: 5 }]
      }],
      byTarget: [{ map: "DeepDesert", partitionId: 59, partitionMap: "Deep_Desert", dimensionIndex: 0, count: 1 }]
    });
    vi.mocked(basesApi.cancelQueuedChildAccess).mockResolvedValue({ supported: true, result: { ok: true, baseId: 2106, pending: 0 } });

    const props = renderTable();
    await screen.findByText("Sietch Pending Permissions");

    fireEvent.click(await screen.findByRole("button", { name: "Discard Queued Permission Changes" }));
    await waitFor(() => expect(basesApi.cancelQueuedChildAccess).toHaveBeenCalledWith("2106"));
    expect(props.confirmAction).toHaveBeenCalled();
  });
});

describe("BasesPanel auto-refill", () => {
  const enrollableBase = {
    ...commonRow,
    generatorDataAvailable: true,
    generatorCount: 2,
    fuelCells: 12,
    generatorRuntimeSeconds: 7200,
    generators: [
      { type: "fuel", name: "Fuel-Powered Generator", fuelName: "Fuel Cell", fuelCells: 12, generatorCount: 2, runtimeSeconds: 7200 }
    ]
  };

  function queueCapableList(row: Record<string, unknown>) {
    return {
      capabilities: { bases: true, generatorRefill: true, generatorRefillQueue: true },
      totalCount: 1,
      totalBases: 1,
      totalPieces: 10,
      totalPlaceables: 4,
      rows: [{ ...enrollableBase, ...row }]
    };
  }

  function enrolled(baseId: number, overrides: Partial<AutoRefillBase> = {}): AutoRefillBase {
    return {
      baseId,
      enabledAt: "2026-07-29T12:00:00.000Z",
      lastCheckedAt: "",
      lastQueuedAt: "",
      lastLowestPercent: null,
      consecutiveQueues: 0,
      stalledAt: "",
      ...overrides
    };
  }

  function autoRefillState(bases: AutoRefillBase[] = []) {
    return {
      supported: true,
      thresholdPercent: 50,
      windtrapThresholdPercent: 40,
      intervalHours: 24,
      nextRunAt: "2026-07-31T12:00:00.000Z",
      lastRunAt: "",
      lastRunStatus: "",
      lastRunDetail: "",
      total: bases.length,
      bases
    };
  }

  function autoRefillSettingsState() {
    const keys = ["thresholdPercent", "windtrapThresholdPercent", "intervalHours", "waterThresholdPercent", "waterIntervalHours"] as const;
    const byKey = <T,>(value: T) => Object.fromEntries(keys.map((key) => [key, value])) as Record<typeof keys[number], T>;
    return {
      settings: { thresholdPercent: 50, windtrapThresholdPercent: 40, intervalHours: 24, waterThresholdPercent: 50, waterIntervalHours: 24 },
      sources: byKey("default" as const),
      defaults: { thresholdPercent: 50, windtrapThresholdPercent: 40, intervalHours: 24, waterThresholdPercent: 50, waterIntervalHours: 24 },
      limits: byKey({ min: 1, max: 168 }),
      envNames: byKey("ADMIN_AUTO_REFILL_THRESHOLD_PERCENT")
    };
  }

  beforeEach(() => {
    vi.mocked(basesApi.pendingRefills).mockResolvedValue({ supported: true, total: 0, pending: [], byTarget: [] });
    vi.mocked(basesApi.autoRefill).mockResolvedValue(autoRefillState());
    vi.mocked(basesApi.autoRefillSettings).mockResolvedValue(autoRefillSettingsState());
  });

  it("shows the auto-refill rules, saves a new limit once it is let go, and opens all settings", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(queueCapableList({ base_id: "3002", name: "Sietch Enroll" }));
    vi.mocked(basesApi.saveAutoRefillSettings).mockResolvedValue({} as never);
    renderPanel();
    const slider = await screen.findByRole("slider", { name: "Refill Below" });
    expect(slider).toHaveValue("50");
    fireEvent.change(slider, { target: { value: "35" } });
    fireEvent.change(slider, { target: { value: "30" } });
    expect(basesApi.saveAutoRefillSettings).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider);
    fireEvent.blur(slider);
    await waitFor(() => expect(basesApi.saveAutoRefillSettings).toHaveBeenCalledTimes(1));
    // Only what this server can automate is written.
    expect(basesApi.saveAutoRefillSettings).toHaveBeenCalledWith({ thresholdPercent: 30 });

    fireEvent.click(screen.getByText("Windtraps and Single Values"));
    expect(await screen.findByText("Auto-refill settings", { selector: "h3" })).toBeInTheDocument();
  });

  it("turns automatic refill on for every base that does not have it, after one confirmation", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(queueCapableList({ base_id: "1", name: "One" }));
    vi.mocked(basesApi.supplies).mockResolvedValue({ supported: true, bases: [1, 2, 3].map((baseId) => ({ baseId, name: `Base ${baseId}`, ownerName: "Chani", power: 90, hours: 40, water: 90 })) });
    vi.mocked(basesApi.autoRefill).mockResolvedValue(autoRefillState([enrolled(2)]));
    vi.mocked(basesApi.setAutoRefill).mockImplementation(async (id) => { if (id === "3") throw new Error("limit reached"); return { ok: true, baseId: Number(id), enabled: true, total: 2 }; });
    const props = renderPanel();
    expect(await screen.findByText("On for 1 of 3 bases.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Generators" }));
    await waitFor(() => expect(vi.mocked(basesApi.setAutoRefill).mock.calls).toEqual([["1", true], ["3", true]]));
    expect(props.confirmAction).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/on for 1 more base\. 1 could not be changed: limit reached/)).toBeInTheDocument();
  });

  // Without the refill queue there is no scanner to tune, so the gear goes --
  // matching how the per-base toggles hide entirely in the same situation.
  it("hides the settings gear when the database has no refill queue", async () => {
    vi.mocked(basesApi.list).mockResolvedValue({
      ...queueCapableList({ base_id: "3002", name: "Sietch NoQueue" }),
      capabilities: { bases: true, generatorRefill: true }
    });
    renderPanel();
    await screen.findByText("Sietch NoQueue");
    expect(screen.getByText("This database does not support automatic refills.")).toBeInTheDocument();
    expect(screen.queryByText("Windtraps and Single Values")).not.toBeInTheDocument();
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  });

  async function expandRow(name: string) {
    await screen.findByText(name);
    fireEvent.click(await screen.findByRole("button", { name: `Show details for ${name}` }));
  }

  it("offers the toggle only when the database supports the refill queue", async () => {
    vi.mocked(basesApi.list).mockResolvedValue({
      capabilities: { bases: true, generatorRefill: true },
      totalCount: 1,
      totalBases: 1,
      totalPieces: 10,
      totalPlaceables: 4,
      rows: [{ ...enrollableBase, base_id: "3001", name: "Sietch NoQueue" }]
    });

    renderTable();
    await expandRow("Sietch NoQueue");

    // Without dune.world_partition a refill cannot wait for a safe window, so
    // automating it would write into a possibly-live base.
    expect(screen.queryByText("Auto-Refill")).not.toBeInTheDocument();
    expect(basesApi.autoRefill).not.toHaveBeenCalled();
  });

  it("shows the rule and turns auto-refill on without refetching the base list", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(queueCapableList({ base_id: "3002", name: "Sietch Enroll" }));
    vi.mocked(basesApi.setAutoRefill).mockResolvedValue({ ok: true, baseId: 3002, enabled: true, total: 1 });

    const props = renderTable();
    await waitFor(() => expect(basesApi.autoRefill).toHaveBeenCalled());
    await expandRow("Sietch Enroll");

    expect(screen.getByText("Auto-Refill")).toBeInTheDocument();
    expect(screen.getByText("OFF")).toBeInTheDocument();
    // The rule explanation lives in an InfoTooltip (the same component Maps
    // uses for Host Memory Protection etc.), not as visible text -- the row's
    // grid column can be as narrow as 240px.
    expect(screen.getByRole("tooltip")).toHaveTextContent("Checked every 24h. Queues a refill when any generator drops below 50% or any windtrap below 40%.");

    const listCallsBefore = vi.mocked(basesApi.list).mock.calls.length;
    fireEvent.click(screen.getByText("Auto-Refill"));

    await waitFor(() => expect(props.confirmAction).toHaveBeenCalledWith(
      'Turn on auto-refill for "Sietch Enroll"?',
      {
        title: "Auto-Refill",
        confirmLabel: "Turn On",
        // The dialog must be explicit that this never restarts a map by itself.
        warning: expect.stringContaining("auto-refill never restarts a map by itself")
      }
    ));
    await waitFor(() => expect(basesApi.setAutoRefill).toHaveBeenCalledWith("3002", true));
    expect(await screen.findByText("ON")).toBeInTheDocument();
    // Enrollment is not part of a base row, and basesApi.list is expensive.
    expect(vi.mocked(basesApi.list).mock.calls.length).toBe(listCallsBefore);
  });

  it("does not enroll when the confirm dialog is declined", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(queueCapableList({ base_id: "3003", name: "Sietch Declined Auto" }));

    renderTable({ confirmAction: vi.fn().mockResolvedValue(false) });
    await expandRow("Sietch Declined Auto");
    fireEvent.click(screen.getByText("Auto-Refill"));

    await waitFor(() => expect(basesApi.setAutoRefill).not.toHaveBeenCalled());
  });

  it("turns auto-refill off without a confirm dialog", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(queueCapableList({ base_id: "3004", name: "Sietch Disable" }));
    vi.mocked(basesApi.autoRefill).mockResolvedValue(autoRefillState([
      enrolled(3004)
    ]));
    vi.mocked(basesApi.setAutoRefill).mockResolvedValue({ ok: true, baseId: 3004, enabled: false, total: 0 });

    const props = renderTable();
    await expandRow("Sietch Disable");

    expect(await screen.findByText("ON")).toBeInTheDocument();
    expect(screen.getByRole("tooltip")).toHaveTextContent("Not checked yet.");

    fireEvent.click(screen.getByText("Auto-Refill"));

    await waitFor(() => expect(basesApi.setAutoRefill).toHaveBeenCalledWith("3004", false));
    // Turning automation off is not a destructive action.
    expect(props.confirmAction).not.toHaveBeenCalled();
    expect(await screen.findByText("OFF")).toBeInTheDocument();
  });

  it("reports the last check result once a scan has run", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(queueCapableList({ base_id: "3005", name: "Sietch Checked" }));
    vi.mocked(basesApi.autoRefill).mockResolvedValue(autoRefillState([
      enrolled(3005, { lastCheckedAt: new Date(Date.now() - 3 * 3600_000).toISOString(), lastLowestPercent: 78 })
    ]));

    renderTable();
    await expandRow("Sietch Checked");

    await waitFor(() => expect(screen.getByRole("tooltip")).toHaveTextContent(/Last checked 3h ago . lowest 78%\./));
  });

  it("marks the refill button as automated while keeping it clickable", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(queueCapableList({ base_id: "3006", name: "Sietch Marked" }));
    vi.mocked(basesApi.autoRefill).mockResolvedValue(autoRefillState([
      enrolled(3006)
    ]));
    vi.mocked(basesApi.refillGenerators).mockResolvedValue({
      supported: true,
      result: { ok: true, baseId: 3006, queued: true, map: "DeepDesert_1", partitionId: 8 }
    });

    renderTable();
    await screen.findByText("Sietch Marked");

    // No new column and no extra glyph: the actions column is a fixed 96px.
    const refill = await screen.findByRole("button", { name: "Refill Generators (auto-refill on)" });
    expect(refill).toHaveClass("bases-auto-refill-on");
    expect(refill).toHaveAttribute("title", expect.stringContaining("Click to refill now"));
    // Enrolling a base must not cost the operator the on-demand refill.
    expect(refill).toBeEnabled();

    fireEvent.click(refill);

    await waitFor(() => expect(basesApi.refillGenerators).toHaveBeenCalledWith("3006"));
  });

  it("keeps the queued pill when a base is both enrolled and already queued", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(queueCapableList({ base_id: "3007", name: "Sietch Queued Auto" }));
    vi.mocked(basesApi.autoRefill).mockResolvedValue(autoRefillState([
      enrolled(3007, { lastQueuedAt: "2026-07-30T11:00:00.000Z", lastLowestPercent: 12 })
    ]));
    vi.mocked(basesApi.pendingRefills).mockResolvedValue({
      supported: true,
      total: 1,
      pending: [{ baseId: 3007, map: "DeepDesert", partitionId: 8, queuedAt: new Date().toISOString(), attempts: 0, lastError: "" }],
      byTarget: [{ map: "DeepDesert", partitionId: 8, partitionMap: "DeepDesert_1", dimensionIndex: 0, count: 1 }]
    });

    renderTable();
    await screen.findByText("Sietch Queued Auto");

    // The queued state has to keep that slot: its X is the only way to cancel.
    expect(await screen.findByRole("button", { name: "Cancel Queued Refill" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Refill Generators (auto-refill on)" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Refill Generators" })).not.toBeInTheDocument();
  });

  it("calls out queued refills that have waited more than a day", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(queueCapableList({ base_id: "3008", name: "Sietch Stale" }));
    vi.mocked(basesApi.pendingRefills).mockResolvedValue({
      supported: true,
      total: 2,
      pending: [
        { baseId: 3008, map: "DeepDesert", partitionId: 8, queuedAt: new Date(Date.now() - 30 * 3600_000).toISOString(), attempts: 0, lastError: "" },
        { baseId: 3009, map: "DeepDesert", partitionId: 8, queuedAt: new Date().toISOString(), attempts: 0, lastError: "" }
      ],
      byTarget: [{ map: "DeepDesert", partitionId: 8, partitionMap: "DeepDesert_1", dimensionIndex: 0, count: 2 }]
    });

    renderPanel();

    // Otherwise an entry on an always-up map expires silently after 7 days.
    expect(await screen.findByText(/1 queued over 24h/)).toBeInTheDocument();
    expect(screen.getByText(/Restart above to apply\./)).toBeInTheDocument();
  });

  it("points a stale refill at the Maps tab when the banner has no restart button", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(queueCapableList({ base_id: "3010", name: "Sietch Unresolved" }));
    vi.mocked(basesApi.pendingRefills).mockResolvedValue({
      supported: true,
      total: 1,
      // partitionId 0 means the partition never resolved, so this group renders
      // "Restart this map from the Maps tab" instead of a button.
      pending: [{ baseId: 3010, map: "DeepDesert", partitionId: 0, queuedAt: new Date(Date.now() - 30 * 3600_000).toISOString(), attempts: 0, lastError: "" }],
      byTarget: [{ map: "DeepDesert", partitionId: 0, partitionMap: "", dimensionIndex: 0, count: 1 }]
    });

    renderPanel();

    expect(await screen.findByText(/1 queued over 24h/)).toBeInTheDocument();
    // Telling the operator to "restart above" when there is no control above
    // would be wrong exactly when they most need correct guidance.
    expect(screen.getByText(/Restart from the Maps tab to apply\./)).toBeInTheDocument();
    expect(screen.queryByText(/Restart above to apply\./)).not.toBeInTheDocument();
  });

  it("says the enrollment state is unreadable rather than reporting it as off", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(queueCapableList({ base_id: "3011", name: "Sietch Unreadable" }));
    vi.mocked(basesApi.autoRefill).mockRejectedValue(new Error("Postgres is not running"));

    renderTable();
    await expandRow("Sietch Unreadable");

    // Rendering OFF here would let an operator conclude automation had stopped
    // for every enrolled base and start managing fuel by hand.
    expect(await screen.findByText(/Auto-refill state could not be read/)).toBeInTheDocument();
    expect(screen.queryByText("OFF")).not.toBeInTheDocument();
    expect(screen.queryByText("ON")).not.toBeInTheDocument();

    // And it is recoverable without reloading the page.
    vi.mocked(basesApi.autoRefill).mockResolvedValue(autoRefillState([enrolled(3011)]));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("ON")).toBeInTheDocument();
  });

  it("reports a base whose refills keep failing instead of looking healthy", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(queueCapableList({ base_id: "3012", name: "Sietch Stalled" }));
    vi.mocked(basesApi.autoRefill).mockResolvedValue(autoRefillState([
      enrolled(3012, {
        lastCheckedAt: new Date(Date.now() - 3600_000).toISOString(),
        lastQueuedAt: new Date(Date.now() - 3600_000).toISOString(),
        lastLowestPercent: 8,
        consecutiveQueues: 3,
        stalledAt: new Date(Date.now() - 3600_000).toISOString()
      })
    ]));

    renderTable();

    // The actions-column icon turns red rather than staying the "healthy"
    // green: a stalled base is a worse state than "on", not a variant of it.
    const refill = await screen.findByRole("button", { name: "Refill Generators (auto-refill stalled)" });
    expect(refill).toHaveClass("bases-auto-refill-stalled-icon");
    expect(refill).not.toHaveClass("bases-auto-refill-on");
    expect(refill).toHaveAttribute("title", expect.stringContaining("Auto-refill has stalled after 3 refills"));

    await expandRow("Sietch Stalled");

    // Auto-refill giving up has to be visible in the row too, or the operator
    // believes fuel is handled while this base quietly stays empty. Two
    // role="alert" elements now exist (the page banner and this row), so this
    // has to be scoped to the row's own paragraph rather than a bare query.
    const rowAlert = screen.getByText(/Paused after 3 refills that did not raise this base's fuel/);
    expect(rowAlert).toHaveAttribute("role", "alert");
    // Still shown as enrolled, because it is.
    expect(screen.getByText("ON")).toBeInTheDocument();
  });

  it("does not show the stalled banner or icon for a base that is merely queued, not stalled", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(queueCapableList({ base_id: "3013", name: "Sietch Healthy Auto" }));
    vi.mocked(basesApi.autoRefill).mockResolvedValue(autoRefillState([
      enrolled(3013, { lastLowestPercent: 30, consecutiveQueues: 1 })
    ]));

    renderPanel();
    await screen.findByText("Sietch Healthy Auto");

    expect(screen.queryByText(/stalled auto-refill/)).not.toBeInTheDocument();
    expect(screen.queryByText("Refill Stalled")).not.toBeInTheDocument();
  });
});

describe("BasesPanel permissions editing", () => {
  const permissionRow = {
    ...commonRow,
    base_id: "1006",
    name: "Sietch One",
    owner_name: "DarkShark",
    shared_with: [{ name: "Yaida", rank: 2, label: "Co-Owner" }],
    generatorDataAvailable: true,
    generatorCount: 0,
    generatorUptimeMultiplier: 1,
    generatorUptimeEventLabel: "",
    generatorUptimeEventEndsAt: "",
    generatorUnstockedCount: 0,
    generatorAllUnstocked: false
  };

  function mockList(basePermissions: boolean) {
    vi.mocked(basesApi.list).mockResolvedValue({
      capabilities: { bases: true, basePermissions },
      totalCount: 1,
      totalBases: 1,
      totalPieces: 10,
      totalPlaceables: 4,
      rows: [permissionRow]
    } as never);
  }

  // The only route into the editor now that the pencil is gone: expand the row,
  // then switch to Permissions.
  async function openPermissionsTab() {
    fireEvent.click(await screen.findByRole("button", { name: "Show details for Sietch One" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Sub-Fief Permissions" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "Sub-Fief Permissions" })).toHaveAttribute("aria-selected", "true"));
  }

  const rankButton = (who: string) => within(screen.getByRole("group", { name: `Rank for ${who}` })).getByRole("button");

  function mockRoster() {
    vi.mocked(basesApi.permissions).mockResolvedValue({
      supported: true,
      baseId: 1006,
      actorId: "1004",
      map: "DeepDesert",
      mapNameId: 7,
      systemCustodian: { available: true, playerId: "900000201", name: "Server" },
      entries: [
        { playerId: "4", name: "DarkShark", rank: 1, label: "Owner", canonical: true },
        { playerId: "29", name: "Yaida", rank: 2, label: "Co-Owner", canonical: true }
      ]
    } as never);
  }

  it("hides the Permissions tab when the schema does not support it, but still allows expanding into Power/Water", async () => {
    mockList(false);
    renderTable();
    expect(await screen.findByText("Sietch One")).toBeInTheDocument();
    // The chevron always renders now -- every base can always be expanded
    // into at least the Water tab -- so this base's lack of permission
    // support has to be checked by expanding it, not by the chevron's absence.
    fireEvent.click(await screen.findByRole("button", { name: "Show details for Sietch One" }));
    const powerTab = screen.getByRole("tab", { name: "Power" });
    expect(powerTab).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Water" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Inventory" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Sub-Fief Permissions" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Base Permissions" })).not.toBeInTheDocument();
  });

  it("shows the Base Permissions tab only when the schema supports child access auditing", async () => {
    vi.mocked(basesApi.list).mockResolvedValue({
      capabilities: { bases: true, basePermissions: false, baseChildAccess: true },
      totalCount: 1,
      totalBases: 1,
      totalPieces: 10,
      totalPlaceables: 4,
      rows: [permissionRow]
    } as never);
    vi.mocked(basesApi.childAccess).mockResolvedValue({
      supported: true,
      inspected: 1,
      rows: [{ actorId: "14274", name: "Generator", buildingType: "Generator_Placeable", currentAccess: 2, currentAccessLabel: "Guild", isSubFief: false }]
    } as never);
    renderTable();

    fireEvent.click(await screen.findByRole("button", { name: "Show details for Sietch One" }));
    expect(screen.queryByRole("tab", { name: "Sub-Fief Permissions" })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("tab", { name: "Base Permissions" }));
    expect(await screen.findByText("Generator", { selector: "strong" })).toBeInTheDocument();
  });

  // Inventory sits between Water and Permissions, and is ungated the way Water
  // is: the backend response, not the tab's absence, reports an unreadable
  // schema.
  it("opens the Inventory tab and loads that base's stored items", async () => {
    mockList(false);
    vi.mocked(basesApi.inventory).mockResolvedValue({
      supported: true,
      baseId: 1006,
      groups: [
        { key: "storage", name: "Storage", containerCount: 1, itemCount: 1000 },
        { key: "refining", name: "Refining", containerCount: 0, itemCount: 0 },
        { key: "crafting", name: "Crafting", containerCount: 0, itemCount: 0 },
        { key: "other", name: "Other", containerCount: 0, itemCount: 0 }
      ],
      containers: [{
        placeableId: "40001", name: "Vault", typeName: "Storage Container", group: "storage",
        usedSlots: 1, maxSlots: 45, itemCount: 1000,
        items: [{ templateId: "Stone", name: "Granite Stone", quantity: 1000 }]
      }],
      items: [{
        templateId: "Stone", name: "Granite Stone", image: "/images/items/image-unavailable.png",
        category: "resources", quantity: 1000, containerCount: 1,
        containers: [{ placeableId: "40001", name: "Vault", typeName: "Storage Container", group: "storage", quantity: 1000 }]
      }],
      totals: { items: 1000, distinct: 1, containers: 1, usedSlots: 1, maxSlots: 45 }
    } as never);

    renderTable();
    fireEvent.click(await screen.findByRole("button", { name: "Show details for Sietch One" }));

    const tabs = screen.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label") || tab.textContent);
    expect(tabs).toEqual(["Power", "Water", "Inventory", "Land Claim Editor"]);

    fireEvent.click(screen.getByRole("tab", { name: "Inventory" }));
    // The tab opens on the container cards, not the item rollup.
    expect(await screen.findByText("Vault")).toBeInTheDocument();
    expect(document.querySelectorAll(".bases-inventory-cards .bases-card")).toHaveLength(1);
    await waitFor(() => expect(basesApi.inventory).toHaveBeenCalledWith("1006"));
  });

  // BaseInventoryTab reaches confirmAction/onError/baseName only through this
  // panel. Types prove the props are passed at all; this proves the values are
  // the right ones, which is what a delete confirmation actually shows the
  // operator before destroying something.
  it("wires the inventory tab's delete through to the panel's confirm and base name", async () => {
    mockList(false);
    vi.mocked(basesApi.inventory).mockResolvedValue({
      supported: true,
      baseId: 1006,
      groups: [
        { key: "storage", name: "Storage", containerCount: 1, itemCount: 500 },
        { key: "refining", name: "Refining", containerCount: 0, itemCount: 0 },
        { key: "crafting", name: "Crafting", containerCount: 0, itemCount: 0 },
        { key: "other", name: "Other", containerCount: 0, itemCount: 0 }
      ],
      containers: [{
        placeableId: "40001", name: "Vault", typeName: "Storage Container", group: "storage",
        usedSlots: 1, maxSlots: 45, itemCount: 500,
        items: [{ templateId: "Stone", name: "Granite Stone", quantity: 500 }]
      }],
      items: [{
        templateId: "Stone", name: "Granite Stone", image: "/images/items/image-unavailable.png",
        category: "resources", quantity: 500, containerCount: 1,
        containers: [{ placeableId: "40001", name: "Vault", typeName: "Storage Container", group: "storage", quantity: 500 }]
      }],
      totals: { items: 500, distinct: 1, containers: 1, usedSlots: 1, maxSlots: 45 }
    } as never);
    vi.mocked(basesApi.containerSlots).mockResolvedValue({
      supported: true, found: true, baseId: 1006, placeableId: "40001",
      typeName: "Storage Container", group: "storage", maxSlots: 45, usedSlots: 1,
      deleteSafety: { safe: true, known: true, map: "HaggaBasin", partitionId: 1, reason: "" },
      addSafety: { safe: true, known: true, map: "HaggaBasin", partitionId: 1, reason: "" },
      inventories: [{
        inventoryId: "9001", maxSlots: 45, usedSlots: 1,
        slots: [{ itemId: "501", templateId: "Stone", name: "Granite Stone", positionIndex: 0, quantity: 500, qualityLevel: 0, currentDurability: null, maxDurability: null }]
      }]
    } as never);
    vi.mocked(basesApi.deleteContainerItem).mockResolvedValue({
      supported: true,
      result: {
        ok: true, partial: false, typeName: "Storage Container", group: "storage",
        removed: { itemId: "501", templateId: "Stone", count: 500, remaining: 0 },
        message: "Stone was deleted from the database.",
        deleteSafety: { safe: true, known: true, map: "HaggaBasin", partitionId: 1, reason: "" }
      }
    } as never);

    const props = renderTable();
    fireEvent.click(await screen.findByRole("button", { name: "Show details for Sietch One" }));
    fireEvent.click(screen.getByRole("tab", { name: "Inventory" }));
    expect(await screen.findByText("Vault")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /View Contents/ }));
    await waitFor(() => expect(basesApi.containerSlots).toHaveBeenCalledWith("1006", "40001"));
    // The overlay opens on grid; the per-row delete button lives in the list.
    await waitFor(() => expect(document.querySelectorAll(".bases-inventory-slot-cell").length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button", { name: /^List/ }));

    fireEvent.click(await screen.findByRole("button", { name: /^Delete Granite Stone/ }));
    await waitFor(() => expect(props.confirmAction).toHaveBeenCalled());
    // The panel's own confirm, carrying the panel's own base name -- not a
    // placeholder and not the base id.
    const options = vi.mocked(props.confirmAction).mock.calls[0][1] as { details?: { label: string; value: string }[] };
    expect(options.details?.find((detail) => detail.label === "Base")?.value).toBe("Sietch One");
    await waitFor(() => expect(basesApi.deleteContainerItem)
      .toHaveBeenCalledWith("1006", "40001", "501", "DELETE ITEM", undefined));
  });

  // A base with no generators had no expand chevron before this feature. It
  // needs one now, or the Permissions tab would be unreachable for those rows.
  it("gives a generator-less base an expand chevron once permissions are editable", async () => {
    mockList(true);
    mockRoster();
    renderTable();
    expect(await screen.findByRole("button", { name: "Show details for Sietch One" })).toBeInTheDocument();
  });

  it("reaches the roster by expanding the row and switching tabs", async () => {
    mockList(true);
    mockRoster();
    renderTable();
    await openPermissionsTab();
    // The selector scopes past the Owner cell of the row above, which also says "DarkShark".
    expect(await screen.findByText("DarkShark", { selector: ".sp-access-name" })).toBeInTheDocument();
    expect(rankButton("Yaida")).toHaveTextContent("Co-Owner");
  });

  it("defaults to the Power tab when the row is expanded normally", async () => {
    mockList(true);
    mockRoster();
    renderTable();
    fireEvent.click(await screen.findByText("Sietch One"));
    await waitFor(() => expect(screen.getByRole("tab", { name: "Power" })).toHaveAttribute("aria-selected", "true"));
  });

  // Promoting has to demote the incumbent in the same edit, so the one-owner
  // rule can never be violated on screen.
  it("demotes the current owner when another player is promoted", async () => {
    mockList(true);
    mockRoster();
    renderTable();
    await openPermissionsTab();
    await screen.findByRole("group", { name: "Rank for Yaida" });
    fireEvent.click(rankButton("Yaida"));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Owner/ }));
    await waitFor(() => {
      expect(rankButton("Yaida").textContent).toBe("Owner");
      expect(rankButton("DarkShark").textContent).toBe("Co-Owner");
    });
    // The one owner is always the first row.
    expect(document.querySelector(".sp-access-row")).toHaveTextContent("Yaida");
  });

  it("blocks removing the owner and enables Save only once the roster is dirty", async () => {
    mockList(true);
    mockRoster();
    renderTable();
    await openPermissionsTab();
    // Promoting a replacement is the only way to free the Owner.
    expect(await screen.findByText("DarkShark", { selector: ".sp-access-name" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove DarkShark" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove Yaida" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Save Changes" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remove Yaida" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save Changes" })).toBeEnabled());
  });

  it("reverts local edits without calling the server", async () => {
    mockList(true);
    mockRoster();
    renderTable();
    await openPermissionsTab();
    fireEvent.click(await screen.findByRole("button", { name: "Remove Yaida" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Revert" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Revert" }));
    await waitFor(() => expect(rankButton("Yaida")).toHaveTextContent("Co-Owner"));
    expect(basesApi.setPermissions).not.toHaveBeenCalled();
  });

  it("saves the whole roster as one request", async () => {
    mockList(true);
    mockRoster();
    vi.mocked(basesApi.setPermissions).mockResolvedValue({
      supported: true,
      result: { ok: true, baseId: 1006, actorId: "1004", map: "DeepDesert", added: 0, reranked: 0, removed: 1, total: 1, message: "Permissions were updated." }
    } as never);
    renderTable();
    await openPermissionsTab();
    fireEvent.click(await screen.findByRole("button", { name: "Remove Yaida" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save Changes" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(basesApi.setPermissions).toHaveBeenCalledWith("1006", [{ playerId: "4", rank: 1 }]));
  });

  it("confirms and transfers to the detected Server custodian without exposing it in player search", async () => {
    mockList(true);
    mockRoster();
    vi.mocked(basesApi.transferToSystemCustodian).mockResolvedValue({
      supported: true,
      result: { ok: true, baseId: 1006, actorId: "1004", map: "DeepDesert", added: 1, reranked: 1, removed: 0, total: 3, message: "Ownership was transferred to the Server system custodian." }
    });
    const props = renderTable();
    await openPermissionsTab();
    fireEvent.click(await screen.findByRole("button", { name: "Transfer to Server" }));
    await waitFor(() => expect(props.confirmAction).toHaveBeenCalledWith(
      expect.stringContaining("reserved Server identity"),
      expect.objectContaining({ title: "Transfer to Server Custodian", confirmLabel: "Transfer Ownership" })
    ));
    await waitFor(() => expect(basesApi.transferToSystemCustodian).toHaveBeenCalledWith("1006"));
    expect(basesApi.permissionCandidates).not.toHaveBeenCalled();
    expect(await screen.findByText("Ownership was transferred to the Server system custodian.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Transfer to Server" }).closest("details")).toHaveTextContent("Server Ownership");
  });

  it("disables the custodian transfer when Server is unavailable", async () => {
    mockList(true);
    vi.mocked(basesApi.permissions).mockResolvedValue({
      supported: true,
      baseId: 1006,
      actorId: "1004",
      map: "DeepDesert",
      mapNameId: 7,
      systemCustodian: { available: false, reason: "No supported system custodian was found." },
      entries: [{ playerId: "4", name: "DarkShark", rank: 1, label: "Owner", canonical: true }]
    });
    renderTable();
    await openPermissionsTab();
    expect(await screen.findByRole("button", { name: "Transfer to Custodian" })).toBeDisabled();
    expect(screen.getByText(/No supported system custodian/)).toBeInTheDocument();
  });

  it("offers to create Server while transferring when no service has provisioned it", async () => {
    mockList(true);
    vi.mocked(basesApi.permissions).mockResolvedValue({
      supported: true,
      baseId: 1006,
      actorId: "1004",
      map: "DeepDesert",
      mapNameId: 7,
      systemCustodian: {
        available: false,
        canCreate: true,
        playerId: "900000201",
        name: "Server",
        reason: "The reserved Server identity will be created when ownership is transferred."
      },
      entries: [{ playerId: "4", name: "DarkShark", rank: 1, label: "Owner", canonical: true }]
    });
    vi.mocked(basesApi.transferToSystemCustodian).mockResolvedValue({
      supported: true,
      result: { ok: true, baseId: 1006, actorId: "1004", map: "DeepDesert", added: 1, reranked: 1, removed: 0, total: 2, message: "Ownership was transferred to the Server system custodian." }
    });
    const props = renderTable();
    await openPermissionsTab();
    const transfer = await screen.findByRole("button", { name: "Transfer to Server" });
    expect(transfer).toBeEnabled();
    expect(screen.getByText(/will be created when ownership is transferred/)).toBeInTheDocument();
    fireEvent.click(transfer);
    await waitFor(() => expect(props.confirmAction).toHaveBeenCalledWith(
      expect.stringContaining("reserved Server identity"),
      expect.objectContaining({ title: "Transfer to Server Custodian" })
    ));
    await waitFor(() => expect(basesApi.transferToSystemCustodian).toHaveBeenCalledWith("1006"));
  });

  it("uses the detected GM identity when Server is not present", async () => {
    mockList(true);
    vi.mocked(basesApi.permissions).mockResolvedValue({
      supported: true,
      baseId: 1006,
      actorId: "1004",
      map: "DeepDesert",
      mapNameId: 7,
      systemCustodian: { available: true, playerId: "900000101", name: "GM" },
      entries: [{ playerId: "4", name: "DarkShark", rank: 1, label: "Owner", canonical: true }]
    });
    vi.mocked(basesApi.transferToSystemCustodian).mockResolvedValue({
      supported: true,
      result: { ok: true, baseId: 1006, actorId: "1004", map: "DeepDesert", added: 1, reranked: 1, removed: 0, total: 2, message: "Ownership was transferred to the GM system custodian." }
    });
    const props = renderTable();
    await openPermissionsTab();
    fireEvent.click(await screen.findByRole("button", { name: "Transfer to GM" }));
    await waitFor(() => expect(props.confirmAction).toHaveBeenCalledWith(
      expect.stringContaining("reserved GM identity"),
      expect.objectContaining({ title: "Transfer to GM Custodian" })
    ));
    await waitFor(() => expect(basesApi.transferToSystemCustodian).toHaveBeenCalledWith("1006"));
  });

  // A roster row naming a non-canonical actor is one the game ignores. The
  // console can see it and the game client cannot, so it must be visible here.
  // Both entries below are named "DarkShark" on purpose, and it is load-bearing
  // that one of them is the Owner: the Owner renders in the hero card, so only
  // one node ends up carrying the warning and findByLabelText stays unambiguous.
  it("flags a roster entry the game ignores", async () => {
    mockList(true);
    vi.mocked(basesApi.permissions).mockResolvedValue({
      supported: true,
      baseId: 1006,
      actorId: "1004",
      map: "DeepDesert",
      mapNameId: 7,
      entries: [
        { playerId: "4", name: "DarkShark", rank: 1, label: "Owner", canonical: true },
        { playerId: "5", name: "DarkShark", rank: 3, label: "Associate", canonical: false }
      ]
    } as never);
    renderTable();
    await openPermissionsTab();
    expect(await screen.findByLabelText("Ignored by the game")).toBeInTheDocument();
  });
});

describe("BasesPanel water refill", () => {
  const waterCapableBase = {
    ...commonRow,
    generatorDataAvailable: true,
    generatorCount: 0,
    generators: []
  };

  function waterCapableList(row: Record<string, unknown>) {
    return {
      capabilities: { bases: true, waterRefill: true, waterRefillQueue: true },
      totalCount: 1,
      totalBases: 1,
      totalPieces: 10,
      totalPlaceables: 4,
      rows: [{ ...waterCapableBase, ...row }]
    };
  }

  beforeEach(() => {
    vi.mocked(basesApi.pendingRefills).mockResolvedValue({ supported: true, total: 0, pending: [], byTarget: [] });
    vi.mocked(basesApi.pendingWaterRefills).mockResolvedValue({ supported: true, total: 0, pending: [], byTarget: [] });
    vi.mocked(basesApi.autoRefillWater).mockResolvedValue({
      supported: true, thresholdPercent: 50, intervalHours: 24, nextRunAt: "", lastRunAt: "", lastRunStatus: "", lastRunDetail: "", total: 0, bases: []
    });
  });

  it("checks water immediately when auto-refill is enabled and reports the queued refill", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(waterCapableList({ base_id: "4001", name: "Sietch Auto Water" }));
    vi.mocked(basesApi.autoRefillWater)
      .mockResolvedValueOnce({
        supported: true, thresholdPercent: 50, intervalHours: 24, nextRunAt: "", lastRunAt: "", lastRunStatus: "", lastRunDetail: "", total: 0, bases: []
      })
      .mockResolvedValue({
        supported: true,
        thresholdPercent: 50,
        intervalHours: 24,
        nextRunAt: "2026-08-15T12:00:00.000Z",
        lastRunAt: "2026-08-14T12:00:00.000Z",
        lastRunStatus: "ok",
        lastRunDetail: "Checked 1, queued 1",
        total: 1,
        bases: [{
          baseId: 4001,
          enabledAt: "2026-08-14T12:00:00.000Z",
          lastCheckedAt: "2026-08-14T12:00:00.000Z",
          lastQueuedAt: "2026-08-14T12:00:00.000Z",
          lastLowestPercent: 2.3,
          consecutiveQueues: 1,
          stalledAt: ""
        }]
      });
    vi.mocked(basesApi.water).mockResolvedValue({
      supported: true,
      baseId: 4001,
      containers: [{ type: "waterCistern", name: "Water Cistern", count: 1, stored: 23000, capacity: 1000000, percent: 2.3 }]
    });
    vi.mocked(basesApi.setAutoRefillWater).mockResolvedValue({
      ok: true,
      baseId: 4001,
      enabled: true,
      newlyEnabled: true,
      total: 1,
      initialCheck: { status: "ok", detail: "Checked 1, queued 1", checked: 1, queued: 1, failures: 0 }
    });

    const props = renderTable();
    await screen.findByText("Sietch Auto Water");
    fireEvent.click(await screen.findByRole("button", { name: "Show details for Sietch Auto Water" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Water" }));
    await screen.findByText("23 / 1,000 L");

    fireEvent.click(screen.getByText("Auto-Refill"));

    await waitFor(() => expect(props.confirmAction).toHaveBeenCalledWith(
      'Turn on water auto-refill for "Sietch Auto Water"?',
      expect.objectContaining({ warning: expect.stringContaining("checked now, then every 24h") })
    ));
    await waitFor(() => expect(basesApi.setAutoRefillWater).toHaveBeenCalledWith("4001", true));
    expect(await screen.findByText(/A refill is queued for the next map stop or restart/)).toBeInTheDocument();
    expect(await screen.findByText("ON")).toBeInTheDocument();
  });

  // Water isn't part of the row/list data the way generator fuel is --
  // BaseWaterTab fetches its own container levels -- so an immediate
  // (non-queued) refill needs its own signal to make an already-open Water
  // tab refetch, rather than relying on the bases list reloading.
  it("refetches the open Water tab's container levels after an immediate refill", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(waterCapableList({ base_id: "4002", name: "Sietch Immediate" }));
    vi.mocked(basesApi.water)
      .mockResolvedValueOnce({
        supported: true,
        baseId: 1006,
        containers: [{ type: "waterCistern", name: "Water Cistern", count: 1, stored: 1250, capacity: 5000, percent: 25 }]
      })
      .mockResolvedValueOnce({
        supported: true,
        baseId: 1006,
        containers: [{ type: "waterCistern", name: "Water Cistern", count: 1, stored: 5000, capacity: 5000, percent: 100 }]
      });
    vi.mocked(basesApi.refillWater).mockResolvedValue({
      supported: true,
      result: {
        ok: true,
        baseId: 1006,
        totalAdded: 3750,
        devices: [{ placeableId: "9101", type: "waterCistern", label: "Water Cistern", before: 1250, after: 5000, added: 3750 }]
      }
    });

    renderTable();
    await screen.findByText("Sietch Immediate");
    fireEvent.click(await screen.findByRole("button", { name: "Show details for Sietch Immediate" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Water" }));

    expect(await screen.findByText("1.25 / 5 L")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Refill Water" }));
    await waitFor(() => expect(basesApi.refillWater).toHaveBeenCalledWith("4002"));

    expect(await screen.findByText("5 / 5 L")).toBeInTheDocument();
    expect(vi.mocked(basesApi.water).mock.calls.length).toBe(2);
  });

  it("does not refetch the Water tab when the refill is queued instead of applied immediately", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(waterCapableList({ base_id: "4003", name: "Sietch Queued Water" }));
    vi.mocked(basesApi.water).mockResolvedValue({
      supported: true,
      baseId: 4003,
      containers: [{ type: "waterCistern", name: "Water Cistern", count: 1, stored: 1250, capacity: 5000, percent: 25 }]
    });
    vi.mocked(basesApi.refillWater).mockResolvedValue({
      supported: true,
      result: { ok: true, baseId: 4003, queued: true, map: "DeepDesert_1", partitionId: 8 }
    });

    renderTable();
    await screen.findByText("Sietch Queued Water");
    fireEvent.click(await screen.findByRole("button", { name: "Show details for Sietch Queued Water" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Water" }));

    await screen.findByText("1.25 / 5 L");
    fireEvent.click(screen.getByRole("button", { name: "Refill Water" }));
    await waitFor(() => expect(basesApi.refillWater).toHaveBeenCalledWith("4003"));

    // Queued refills are applied later by a map restart, not written yet -- so
    // there is nothing fresh to refetch, and the queue banner is what should
    // update instead (covered by basesApi.pendingWaterRefills below).
    await waitFor(() => expect(basesApi.pendingWaterRefills).toHaveBeenCalled());
    expect(vi.mocked(basesApi.water).mock.calls.length).toBe(1);
  });

  // A schema that cannot back the tab is a settled answer, not a transient
  // failure: it arrives as a 200 carrying supported:false, so it must not be
  // rendered in the error style with a Retry that could only fail identically.
  it("states the reason with no Retry when the schema cannot back the Water tab", async () => {
    vi.mocked(basesApi.list).mockResolvedValue(waterCapableList({ base_id: "4004", name: "Sietch Unsupported" }));
    vi.mocked(basesApi.water).mockResolvedValue({
      supported: false,
      reason: "Unsupported by detected schema. Missing required table(s): dune.placeables",
      baseId: 4004,
      containers: []
    });

    renderTable();
    await screen.findByText("Sietch Unsupported");
    fireEvent.click(await screen.findByRole("button", { name: "Show details for Sietch Unsupported" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Water" }));

    const notice = await screen.findByText(/Missing required table\(s\): dune\.placeables/);
    expect(notice).toHaveAttribute("role", "status");
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    // Not the empty-base wording either -- "no water storage" would read as a
    // fact about this base rather than about the database.
    expect(screen.queryByText("No water storage at this base.")).not.toBeInTheDocument();
    // Auto-refill acts on the very devices this schema cannot describe.
    expect(screen.queryByRole("checkbox", { name: /Auto-Refill/ })).not.toBeInTheDocument();
  });
});

describe("BasesPanel combined fuel/water queue and stalled banners", () => {
  beforeEach(() => {
    vi.mocked(basesApi.pendingRefills).mockResolvedValue({ supported: true, total: 0, pending: [], byTarget: [] });
    vi.mocked(basesApi.autoRefill).mockResolvedValue({
      supported: true, thresholdPercent: 50, windtrapThresholdPercent: 40, intervalHours: 24, nextRunAt: "", lastRunAt: "", lastRunStatus: "", lastRunDetail: "", total: 0, bases: []
    });
  });

  it("shows only the water badge, not a fuel badge, when only water refills are queued", async () => {
    vi.mocked(basesApi.list).mockResolvedValue({
      capabilities: { bases: true, waterRefill: true, waterRefillQueue: true },
      totalCount: 1,
      totalBases: 1,
      totalPieces: 10,
      totalPlaceables: 4,
      rows: [{ ...commonRow, base_id: "4101", name: "Sietch Water Only", generatorDataAvailable: true, generatorCount: 0, generators: [] }]
    });
    vi.mocked(basesApi.pendingWaterRefills).mockResolvedValue({
      supported: true,
      total: 1,
      pending: [{ baseId: 4101, map: "DeepDesert", partitionId: 8, queuedAt: new Date().toISOString(), attempts: 0, lastError: "" }],
      byTarget: [{ map: "DeepDesert", partitionId: 8, partitionMap: "DeepDesert_1", dimensionIndex: 0, count: 1 }]
    });
    vi.mocked(basesApi.autoRefillWater).mockResolvedValue({
      supported: true, thresholdPercent: 50, intervalHours: 24, nextRunAt: "", lastRunAt: "", lastRunStatus: "", lastRunDetail: "", total: 0, bases: []
    });

    renderPanel();

    expect(await screen.findByText("Refills queued")).toBeInTheDocument();
    expect(screen.getByText("1 water")).toBeInTheDocument();
    // The banner's title badges and each row's badges are gated on
    // fuelCount/waterCount independently -- with zero fuel queued, no "fuel"
    // badge should render alongside the water one.
    expect(screen.queryByText(/\d+ fuel\b/)).not.toBeInTheDocument();
  });

  it("scopes the stalled-banner explanation to only the resource that actually stalled", async () => {
    vi.mocked(basesApi.list).mockResolvedValue({
      capabilities: { bases: true, waterRefill: true, waterRefillQueue: true },
      totalCount: 1,
      totalBases: 1,
      totalPieces: 10,
      totalPlaceables: 4,
      rows: [{ ...commonRow, base_id: "4102", name: "Sietch Stalled Water", generatorDataAvailable: true, generatorCount: 0, generators: [] }]
    });
    vi.mocked(basesApi.pendingWaterRefills).mockResolvedValue({ supported: true, total: 0, pending: [], byTarget: [] });
    vi.mocked(basesApi.autoRefillWater).mockResolvedValue({
      supported: true, thresholdPercent: 50, intervalHours: 24, nextRunAt: "", lastRunAt: "", lastRunStatus: "", lastRunDetail: "",
      total: 1,
      bases: [{
        baseId: 4102,
        enabledAt: "2026-07-29T12:00:00.000Z",
        lastCheckedAt: "",
        lastQueuedAt: "",
        lastLowestPercent: 8,
        consecutiveQueues: 3,
        stalledAt: new Date().toISOString()
      }]
    });

    renderPanel();

    expect(await screen.findByText("1 base has stalled auto-refill")).toBeInTheDocument();
    expect(screen.getByText(/without raising the water on this base/)).toBeInTheDocument();
    expect(screen.queryByText(/fuel or water/)).not.toBeInTheDocument();
  });

  it("merges both resources into one queued-refills banner with per-type badges", async () => {
    vi.mocked(basesApi.list).mockResolvedValue({
      capabilities: { bases: true, generatorRefill: true, generatorRefillQueue: true, waterRefill: true, waterRefillQueue: true },
      totalCount: 1,
      totalBases: 1,
      totalPieces: 10,
      totalPlaceables: 4,
      rows: [{ ...commonRow, base_id: "4103", name: "Sietch Both Queued", generatorDataAvailable: true, generatorCount: 1, generators: [] }]
    });
    vi.mocked(basesApi.pendingRefills).mockResolvedValue({
      supported: true,
      total: 1,
      pending: [{ baseId: 4103, map: "DeepDesert", partitionId: 8, queuedAt: new Date().toISOString(), attempts: 0, lastError: "" }],
      byTarget: [{ map: "DeepDesert", partitionId: 8, partitionMap: "DeepDesert_1", dimensionIndex: 0, count: 1 }]
    });
    vi.mocked(basesApi.pendingWaterRefills).mockResolvedValue({
      supported: true,
      total: 1,
      pending: [{ baseId: 4103, map: "DeepDesert", partitionId: 8, queuedAt: new Date().toISOString(), attempts: 0, lastError: "" }],
      byTarget: [{ map: "DeepDesert", partitionId: 8, partitionMap: "DeepDesert_1", dimensionIndex: 0, count: 1 }]
    });
    vi.mocked(basesApi.autoRefillWater).mockResolvedValue({
      supported: true, thresholdPercent: 50, intervalHours: 24, nextRunAt: "", lastRunAt: "", lastRunStatus: "", lastRunDetail: "", total: 0, bases: []
    });

    renderPanel();

    // One target, one queued fuel refill and one queued water refill: a single
    // combined banner, not two separate ones, and the title splits the total
    // per resource rather than reporting a bare "2".
    expect(await screen.findByText("Refills queued")).toBeInTheDocument();
    expect(screen.getByText("1 fuel")).toBeInTheDocument();
    expect(screen.getByText("1 water")).toBeInTheDocument();
    expect(document.querySelectorAll(".bases-pending-refills")).toHaveLength(1);
  });
});

describe("BasesPanel map column", () => {
  // Verbatim `dune sietches dimensions DeepDesert_1` output from the live
  // server, paired with its `--ids` output: two instances of one map, which is
  // exactly the case the map name alone cannot distinguish.
  const DEEP_DESERT_TABLE = [
    "DIMENSION  DISPLAY NAME                     PASSWORD",
    "0          Deep Desert PvP                  (unset)",
    "1          Deep Desert PvE                  (unset)"
  ].join("\n");
  const DEEP_DESERT_IDS = "8\n59\n";

  function mockTwoDeepDesertBases() {
    vi.mocked(basesApi.list).mockResolvedValue({
      capabilities: { bases: true },
      totalCount: 2,
      totalBases: 2,
      totalPieces: 20,
      totalPlaceables: 8,
      rows: [
        { ...commonRow, base_id: "5001", name: "PvP Outpost", map: "DeepDesert", partition_id: 8, partitionMap: "DeepDesert_1", dimensionIndex: 0, generatorDataAvailable: false, generatorCount: 0 },
        { ...commonRow, base_id: "5002", name: "PvE Outpost", map: "DeepDesert", partition_id: 59, partitionMap: "DeepDesert_1", dimensionIndex: 1, generatorDataAvailable: false, generatorCount: 0 }
      ]
    } as never);
  }

  function mapCells() {
    return [...document.querySelectorAll(".bases-map-cell")].map((cell) => ({
      map: cell.querySelector(".bases-map-name")?.textContent,
      instance: cell.querySelector(".bases-map-instance")?.textContent
    }));
  }

  it("renders the friendly map name and upgrades the partition to its instance name", async () => {
    mockTwoDeepDesertBases();
    vi.mocked(mapsApi.sietchDimensions).mockImplementation((_map?: string, ids?: boolean) =>
      Promise.resolve({ stdout: ids ? DEEP_DESERT_IDS : DEEP_DESERT_TABLE }) as never);

    renderTable();
    expect(await screen.findByText("PvP Outpost")).toBeInTheDocument();

    // "DeepDesert" is the game's internal name; the column shows the real one,
    // keeping the raw value in the title for anyone matching against the DB.
    await waitFor(() => expect(mapCells()).toEqual([
      { map: "Deep Desert", instance: "Deep Desert PvP" },
      { map: "Deep Desert", instance: "Deep Desert PvE" }
    ]));
    expect(document.querySelector(".bases-map-name")).toHaveAttribute("title", "DeepDesert");
    // One pair of requests for the single distinct partition map, not per row.
    expect(vi.mocked(mapsApi.sietchDimensions).mock.calls.map((call) => call[0])).toEqual(["DeepDesert_1", "DeepDesert_1"]);
  });

  it("falls back to the partition number when the instance names cannot be read", async () => {
    // These endpoints shell out to the runtime CLI and are absent on a
    // console-only install. The rows must still identify their instance.
    mockTwoDeepDesertBases();
    vi.mocked(mapsApi.sietchDimensions).mockRejectedValue(new Error("spawn runtime/scripts/dune ENOENT"));

    renderTable();
    expect(await screen.findByText("PvP Outpost")).toBeInTheDocument();

    expect(mapCells()).toEqual([
      { map: "Deep Desert", instance: "Partition 8" },
      { map: "Deep Desert", instance: "Partition 59" }
    ]);
  });

  // Two bases on two different maps, which is what makes the id keyspace
  // matter: a partition number is only unique once its map is fixed.
  function mockOneBasePerMap() {
    vi.mocked(basesApi.list).mockResolvedValue({
      capabilities: { bases: true },
      totalCount: 2,
      totalBases: 2,
      totalPieces: 20,
      totalPlaceables: 8,
      rows: [
        { ...commonRow, base_id: "5001", name: "Basin Hold", map: "HaggaBasin", partition_id: 1, partitionMap: "Survival_1", dimensionIndex: 0, generatorDataAvailable: false, generatorCount: 0 },
        { ...commonRow, base_id: "5002", name: "PvP Outpost", map: "DeepDesert", partition_id: 8, partitionMap: "DeepDesert_1", dimensionIndex: 0, generatorDataAvailable: false, generatorCount: 0 }
      ]
    } as never);
  }

  // Both assertions below are negative -- an instance name must NOT appear --
  // so they need a sync point that does not depend on one arriving. A
  // module-level cache means the panel mounts with the previous test's rows and
  // fires this effect twice, so the call count is not usable either; wait for
  // the call the current rows triggered, then drain the resolve pass.
  async function settleInstanceNames(map: string) {
    await waitFor(() => expect(vi.mocked(mapsApi.sietchDimensions)).toHaveBeenCalledWith(map, true));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }

  // The dimension table lists rows 0 and 1 while --ids comes back empty, so
  // parseSietchRows keys those rows by dimension index. Pooled into one map
  // across every partition map, DeepDesert_1's dimension 1 then answers the
  // lookup for Survival_1's partition 1 and labels the Hagga Basin base
  // "Deep Desert PvE".
  it("does not label a base with another map's instance when partition ids are missing", async () => {
    mockOneBasePerMap();
    vi.mocked(mapsApi.sietchDimensions).mockImplementation((map?: string, ids?: boolean) =>
      Promise.resolve({ stdout: map === "DeepDesert_1" && !ids ? DEEP_DESERT_TABLE : "" }) as never);

    renderTable();
    expect(await screen.findByText("Basin Hold")).toBeInTheDocument();
    await settleInstanceNames("Survival_1");

    expect(mapCells()).toEqual([
      // Never "Deep Desert PvE": that name is keyed by a dimension index, and
      // this base is on a different map entirely.
      { map: "Hagga Basin", instance: "Partition 1" },
      { map: "Deep Desert", instance: "Partition 8" }
    ]);
  });

  // commandJson answers 200 with an empty stdout when the CLI exits non-zero,
  // so the failure is only visible in exitCode.
  it("keeps the partition fallback when the CLI reports a non-zero exit", async () => {
    mockTwoDeepDesertBases();
    // Plausible stdout, but the command failed -- trusting it would publish
    // instance names read from a stale or partial table.
    vi.mocked(mapsApi.sietchDimensions).mockImplementation((_map?: string, ids?: boolean) =>
      Promise.resolve({ stdout: ids ? DEEP_DESERT_IDS : DEEP_DESERT_TABLE, exitCode: 1 }) as never);

    renderTable();
    expect(await screen.findByText("PvP Outpost")).toBeInTheDocument();
    await settleInstanceNames("DeepDesert_1");

    expect(mapCells()).toEqual([
      { map: "Deep Desert", instance: "Partition 8" },
      { map: "Deep Desert", instance: "Partition 59" }
    ]);
  });
});
