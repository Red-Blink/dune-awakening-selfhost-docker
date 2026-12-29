import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SYNC_CATEGORIES, defaultPlan, serverTransferApi } from "../../api/serverTransfer";
import type { TransferAnalysis } from "../../api/serverTransfer";
import { ServerTransferImport } from "./ServerTransferImport";

vi.mock("../../api/serverTransfer", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/serverTransfer")>();
  return { ...original, serverTransferApi: { defaults: vi.fn(), analyze: vi.fn(), apply: vi.fn() } };
});

const analysis: TransferAnalysis = {
  ok: true,
  compatibility: { compatible: true, source: { patchesChecksum: "a", appliedPatches: 954 }, target: { patchesChecksum: "a", appliedPatches: 954 } },
  summary: { players: 2, existingPlayers: 1, newPlayers: 1, bases: 1, overlappingBases: 1 },
  players: [
    {
      fls: "A1B2C3D4E5F60718", characterName: "Paul", controllerId: "17", pawnId: "19", online: false,
      existing: { characterName: "Paul Here", pawnId: "6", controllerId: "4", online: false },
      items: [
        { id: "100", templateId: "Stone", stackSize: "167", quality: 0, inventoryType: 0, inventory: "Backpack" },
        { id: "101", templateId: "Ammo", stackSize: "239", quality: 0, inventoryType: 0, inventory: "Backpack" }
      ],
      progression: { xp: 774, skillPoints: 3, unspentSkillPoints: 2, skillsLearned: 3, intel: 6, specializations: [], keystones: 0, buildingSets: 74 }
    },
    { fls: "AAAABBBBCCCCDDDD", characterName: "Chani", controllerId: "30", pawnId: "32", online: false, existing: null }
  ],
  bases: [{
    totemId: "23", buildingId: "24", name: "Sietch", map: "HaggaBasin", partitionMap: "Survival_1", dimensionIndex: 0,
    location: { x: 100, y: 200, z: 900 }, claimRadius: 6491, footprint: 6491,
    owner: { controllerId: "17", fls: "A1B2C3D4E5F60718", name: "Paul" }, pieces: 22, placeables: 3,
    overlaps: [{ totemId: "12", name: "Old Base", origin: "target", distance: 3000, required: 12982 }],
    suggested: { x: 10100, y: 200, z: 900, moved: 10000, offset: { x: 10000, y: 0 } },
    targetPartition: { partitionId: "1", map: "Survival_1", dimensionIndex: 0 },
    ownerOnTarget: { characterName: "Paul Here", pawnId: "6" },
    exportable: true
  }]
};

describe("ServerTransferImport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(serverTransferApi.defaults).mockResolvedValue({ source: { host: "127.0.0.1", port: 15532, database: "dune", user: "postgres" } });
    vi.mocked(serverTransferApi.analyze).mockResolvedValue(analysis);
    vi.mocked(serverTransferApi.apply).mockResolvedValue({ ok: true, dryRun: true, players: [], bases: [], warnings: [] });
  });

  it("proposes create for new players, progress sync for existing ones, and the world for placeable bases", () => {
    const plan = defaultPlan(analysis);
    expect(plan.dryRun).toBe(true);
    expect(plan.players.map((p) => p.mode)).toEqual(["sync", "create"]);
    expect(plan.players[0].sync.categories).toEqual(SYNC_CATEGORIES.filter((category) => category !== "items"));
    expect(plan.players[0].merge.itemIds).toEqual([]);
    expect(plan.bases).toEqual([{ totemId: "23", owner: "player", placement: "world" }]);
  });

  it("merges by hand when the source character is online and leaves out bases transferred before", () => {
    const plan = defaultPlan({
      ...analysis,
      players: [{ ...analysis.players[0], online: true }, analysis.players[1]],
      bases: [{ ...analysis.bases[0], previousTransfer: { at: "2026-12-01 10:00:00", fls: "A1B2C3D4E5F60718", targetRef: "7" } }]
    });
    expect(plan.players[0].mode).toBe("merge");
    expect(plan.bases).toEqual([]);
  });

  it("flags the FLS conflict, asks who owns the bases, warns about the overlap and sends the chosen plan", async () => {
    render(<ServerTransferImport confirmAction={vi.fn().mockResolvedValue(true)} />);
    fireEvent.click(screen.getByRole("button", { name: "Analyze Server" }));
    await screen.findByText(/A player with the same FLS ID already exists on this server/);
    expect(screen.getByText(/Who should own them here\?/)).toBeTruthy();
    expect(screen.getByText(/Overlaps Old Base: will be moved 100 m/)).toBeTruthy();
    expect(screen.getByLabelText("Import Chani")).toBeTruthy();

    fireEvent.change(screen.getByDisplayValue("Sync selected data that is missing or older here"), { target: { value: "merge" } });
    fireEvent.click(screen.getByLabelText("Transfer Stone"));
    fireEvent.click(screen.getByLabelText(/Skills, XP and Intel/));
    fireEvent.click(screen.getByLabelText(/Transfer without an owner/));
    fireEvent.click(screen.getByRole("button", { name: "Start Dry Run" }));

    await waitFor(() => expect(serverTransferApi.apply).toHaveBeenCalled());
    const [, plan] = vi.mocked(serverTransferApi.apply).mock.calls[0];
    expect(plan.dryRun).toBe(true);
    expect(plan.players[0]).toEqual({
      fls: "A1B2C3D4E5F60718", mode: "merge",
      merge: { itemIds: ["100"], progression: true, specializations: false, buildingSets: false },
      sync: { categories: SYNC_CATEGORIES.filter((category) => category !== "items") }
    });
    expect(plan.players[1].mode).toBe("create");
    expect(plan.bases).toEqual([{ totemId: "23", owner: "unassigned", placement: "world" }]);
    await screen.findByText("Dry Run Result");
  });

  it("shows the sync preview, notes a previous transfer and sends the chosen categories", async () => {
    vi.mocked(serverTransferApi.analyze).mockResolvedValue({
      ...analysis,
      players: [{
        ...analysis.players[0],
        previousTransfer: { at: "2026-12-01T10:00:00Z", mode: "create" },
        transferredItems: 12,
        sync: { changes: 4, sourceNewer: false, summary: { journeys: { added: 3, updated: 1, kept: 20 }, items: { added: 0, updated: 0, kept: 12 } } }
      }, analysis.players[1]]
    });
    render(<ServerTransferImport confirmAction={vi.fn().mockResolvedValue(true)} />);
    fireEvent.click(screen.getByRole("button", { name: "Analyze Server" }));
    await screen.findByText("Sync Overview");
    expect(screen.getByText(/Already transferred from this source server/)).toBeTruthy();
    expect(screen.getByText("3 new, 1 older here, 20 up to date")).toBeTruthy();
    expect(screen.getByText("12 up to date")).toBeTruthy();
    expect(screen.getByText("4 change(s) found")).toBeTruthy();
    const items = screen.getByLabelText("Sync Items");
    expect(items).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    fireEvent.click(screen.getByRole("button", { name: "Select All Progress" }));
    expect(items).not.toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    fireEvent.click(screen.getByLabelText("Sync Journeys"));
    fireEvent.click(screen.getByLabelText("Sync Research"));
    fireEvent.click(screen.getByRole("button", { name: "Start Dry Run" }));
    await waitFor(() => expect(serverTransferApi.apply).toHaveBeenCalled());
    const [, plan] = vi.mocked(serverTransferApi.apply).mock.calls[0];
    expect(plan.players[0].mode).toBe("sync");
    expect(plan.players[0].sync.categories).toEqual(["research", "journeys"]);
  });

  it("asks before copying a base a second time", async () => {
    vi.mocked(serverTransferApi.analyze).mockResolvedValue({
      ...analysis,
      bases: [{ ...analysis.bases[0], previousTransfer: { at: "2026-12-01T10:00:00Z", fls: "A1B2C3D4E5F60718", targetRef: "7" } }]
    });
    render(<ServerTransferImport confirmAction={vi.fn().mockResolvedValue(true)} />);
    fireEvent.click(screen.getByRole("button", { name: "Analyze Server" }));
    await screen.findByText("Transferred before");
    const checkbox = screen.getByLabelText("Import base Sietch") as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByLabelText("Create A Second Copy"));
    fireEvent.click(screen.getByRole("button", { name: "Start Dry Run" }));
    await waitFor(() => expect(serverTransferApi.apply).toHaveBeenCalled());
    expect(vi.mocked(serverTransferApi.apply).mock.calls[0][1].bases[0]).toMatchObject({ totemId: "23", repeat: true });
  });

  it("offers the import after a dry run and ends on its result", async () => {
    render(<ServerTransferImport confirmAction={vi.fn().mockResolvedValue(true)} />);
    fireEvent.click(screen.getByRole("button", { name: "Analyze Server" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start Dry Run" }));
    expect(await screen.findByText("The Dry Run Worked")).toBeTruthy();
    vi.mocked(serverTransferApi.apply).mockResolvedValue({ ok: true, dryRun: false, backupCreated: true, players: [], bases: [], warnings: [] } as never);
    fireEvent.click(screen.getByRole("button", { name: "Run Import" }));
    expect(await screen.findByText("The Import Is Finished")).toBeTruthy();
    expect(vi.mocked(serverTransferApi.apply).mock.calls[1][1].dryRun).toBe(false);
    expect(screen.getByText(/safety backup was created/)).toBeTruthy();
  });

  it("asks for confirmation before a real import and does nothing when cancelled", async () => {
    const confirm = vi.fn().mockResolvedValue(false);
    render(<ServerTransferImport confirmAction={confirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Analyze Server" }));
    await screen.findByLabelText("Import Chani");
    fireEvent.click(screen.getByRole("button", { name: "More Import Actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Import Without a Dry Run" }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(serverTransferApi.apply).not.toHaveBeenCalled();
  });
});

describe("ServerTransferImport errors", () => {
  it("says when this server's own database is down", async () => {
    const { ApiError } = await import("../../api/client");
    vi.mocked(serverTransferApi.defaults).mockResolvedValue({ source: { host: "127.0.0.1", port: 15532, database: "dune", user: "postgres" } });
    vi.mocked(serverTransferApi.analyze).mockRejectedValue(new ApiError("down", 503, { code: "target_unavailable" }));
    render(<ServerTransferImport confirmAction={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Analyze Server" }));
    expect(await screen.findByText(/own game database is not running/)).toBeTruthy();
  });

  it("explains the loopback-only AMP database instead of the generic Postgres message", async () => {
    const { ApiError } = await import("../../api/client");
    vi.mocked(serverTransferApi.defaults).mockResolvedValue({ source: { host: "127.0.0.1", port: 15532, database: "dune", user: "postgres" } });
    vi.mocked(serverTransferApi.analyze).mockRejectedValue(new ApiError("connect ECONNREFUSED", 502, { code: "source_unreachable" }));
    render(<ServerTransferImport confirmAction={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Analyze Server" }));
    expect(await screen.findByText(/only listens on 127\.0\.0\.1/)).toBeTruthy();
  });
});

describe("ServerTransferImport over SSH", () => {
  it("sends the SSH settings, an automatic database port and no source host", async () => {
    vi.clearAllMocks();
    vi.mocked(serverTransferApi.defaults).mockResolvedValue({ source: { host: "127.0.0.1", port: 15532, database: "dune", user: "postgres" } });
    vi.mocked(serverTransferApi.analyze).mockResolvedValue({ ...analysis, connection: { mode: "ssh", sshHost: "203.0.113.9", sshUser: "root", ampInstance: "dune01", databasePort: 15632 } });
    render(<ServerTransferImport confirmAction={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Location"), { target: { value: "ssh" } });
    const analyzeButton = screen.getByRole("button", { name: "Analyze Server" });
    expect((analyzeButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("SSH Host"), { target: { value: "203.0.113.9" } });
    fireEvent.change(screen.getByLabelText("SSH Password"), { target: { value: "s3cret" } });
    fireEvent.click(analyzeButton);
    await waitFor(() => expect(serverTransferApi.analyze).toHaveBeenCalled());
    const [source, ssh] = vi.mocked(serverTransferApi.analyze).mock.calls[0];
    expect(source).toMatchObject({ host: "127.0.0.1", port: 0, database: "dune" });
    expect(ssh).toEqual({ host: "203.0.113.9", port: 22, user: "root", instance: "", password: "s3cret" });

    // Switching to a key sends only the key.
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    fireEvent.change(screen.getByLabelText("SSH Private Key"), { target: { value: ["-----BEGIN", "OPENSSH", "PRIVATE", "KEY-----\nabc\n-----END", "OPENSSH", "PRIVATE", "KEY-----"].join(" ") } });
    fireEvent.click(screen.getByRole("button", { name: "Analyze Server" }));
    await waitFor(() => expect(serverTransferApi.analyze).toHaveBeenCalledTimes(2));
    expect(vi.mocked(serverTransferApi.analyze).mock.calls[1][1]).not.toHaveProperty("password");
    expect(await screen.findByText(/Connected over SSH to/)).toBeTruthy();
  });
});

describe("ServerTransferImport database status", () => {
  it("names the database that is down: this server, not the AMP source", async () => {
    vi.clearAllMocks();
    const { ApiError } = await import("../../api/client");
    vi.mocked(serverTransferApi.defaults).mockResolvedValue({ source: { host: "127.0.0.1", port: 15532, database: "dune", user: "postgres" } });
    vi.mocked(serverTransferApi.analyze).mockRejectedValue(new ApiError("Not available", 503, {
      code: "databases_unavailable",
      databases: { target: { state: "down", detail: "connect ECONNREFUSED 127.0.0.1:15432" }, source: { state: "ok" } }
    }));
    render(<ServerTransferImport confirmAction={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Analyze Server" }));
    expect(await screen.findByText("Dune Docker database (target)")).toBeTruthy();
    expect(screen.getByText(/Start Dune Docker under Server Control/)).toBeTruthy();
    expect(screen.getByText("Reachable")).toBeTruthy();
    expect(screen.queryByText(/Postgres is not running/)).toBeNull();
  });
});

describe("ServerTransferImport new players table", () => {
  it("filters by search and selects or skips the visible players in bulk", async () => {
    vi.clearAllMocks();
    const many = { ...analysis, players: [analysis.players[0],
      { fls: "AAAA000000000001", characterName: "Irulan", controllerId: "41", pawnId: "42", online: false, existing: null },
      { fls: "AAAA000000000002", characterName: "Stilgar", controllerId: "51", pawnId: "52", online: false, existing: null },
      { fls: "AAAA000000000003", characterName: "Jessica", controllerId: "61", pawnId: "62", online: true, existing: null }] };
    vi.mocked(serverTransferApi.defaults).mockResolvedValue({ source: { host: "127.0.0.1", port: 15532, database: "dune", user: "postgres" } });
    vi.mocked(serverTransferApi.analyze).mockResolvedValue(many);
    vi.mocked(serverTransferApi.apply).mockResolvedValue({ ok: true, dryRun: true, players: [], bases: [], warnings: [] });
    render(<ServerTransferImport confirmAction={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Analyze Server" }));
    await screen.findByLabelText("Import Irulan");
    expect((screen.getByLabelText("Import Jessica") as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Search new players"), { target: { value: "stil" } });
    expect(screen.queryByLabelText("Import Irulan")).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "None" })[0]);
    fireEvent.change(screen.getByLabelText("Search new players"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Start Dry Run" }));
    await waitFor(() => expect(serverTransferApi.apply).toHaveBeenCalled());
    const modes = Object.fromEntries(vi.mocked(serverTransferApi.apply).mock.calls[0][1].players.map((p) => [p.fls, p.mode]));
    expect(modes).toMatchObject({ AAAA000000000001: "create", AAAA000000000002: "skip", AAAA000000000003: "skip" });
  });
});
