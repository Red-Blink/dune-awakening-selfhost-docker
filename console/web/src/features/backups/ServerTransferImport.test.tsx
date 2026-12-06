import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultPlan, serverTransferApi } from "../../api/serverTransfer";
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

  it("proposes create for new players, merge for existing ones, and the world for placeable bases", () => {
    const plan = defaultPlan(analysis);
    expect(plan.dryRun).toBe(true);
    expect(plan.players.map((p) => p.mode)).toEqual(["merge", "create"]);
    expect(plan.players[0].merge.itemIds).toEqual([]);
    expect(plan.bases).toEqual([{ totemId: "23", owner: "player", placement: "world" }]);
  });

  it("flags the FLS conflict, asks who owns the bases, warns about the overlap and sends the chosen plan", async () => {
    render(<ServerTransferImport confirmAction={vi.fn().mockResolvedValue(true)} />);
    fireEvent.click(screen.getByRole("button", { name: "Analyze Source Server" }));
    await screen.findByText(/A player with the same FLS ID already exists on this server/);
    expect(screen.getByText(/Who should own them here\?/)).toBeTruthy();
    expect(screen.getByText(/Overlaps Old Base: will be moved 100 m/)).toBeTruthy();
    expect(screen.getByLabelText("Import Chani")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Transfer Stone"));
    fireEvent.click(screen.getByLabelText(/Skills, XP and Intel/));
    fireEvent.click(screen.getByLabelText(/Transfer without an owner/));
    fireEvent.click(screen.getByRole("button", { name: "Start Dry Run" }));

    await waitFor(() => expect(serverTransferApi.apply).toHaveBeenCalled());
    const [, plan] = vi.mocked(serverTransferApi.apply).mock.calls[0];
    expect(plan.dryRun).toBe(true);
    expect(plan.players[0]).toEqual({ fls: "A1B2C3D4E5F60718", mode: "merge", merge: { itemIds: ["100"], progression: true, specializations: false, buildingSets: false } });
    expect(plan.players[1].mode).toBe("create");
    expect(plan.bases).toEqual([{ totemId: "23", owner: "unassigned", placement: "world" }]);
    await screen.findByText("Dry Run Result");
  });

  it("asks for confirmation before a real import and does nothing when cancelled", async () => {
    const confirm = vi.fn().mockResolvedValue(false);
    render(<ServerTransferImport confirmAction={confirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Analyze Source Server" }));
    fireEvent.click(await screen.findByRole("button", { name: "Run Import" }));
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
    fireEvent.click(screen.getByRole("button", { name: "Analyze Source Server" }));
    expect(await screen.findByText(/own game database is not running/)).toBeTruthy();
  });

  it("explains the loopback-only AMP database instead of the generic Postgres message", async () => {
    const { ApiError } = await import("../../api/client");
    vi.mocked(serverTransferApi.defaults).mockResolvedValue({ source: { host: "127.0.0.1", port: 15532, database: "dune", user: "postgres" } });
    vi.mocked(serverTransferApi.analyze).mockRejectedValue(new ApiError("connect ECONNREFUSED", 502, { code: "source_unreachable" }));
    render(<ServerTransferImport confirmAction={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Analyze Source Server" }));
    expect(await screen.findByText(/only listens on 127\.0\.0\.1/)).toBeTruthy();
  });
});

describe("ServerTransferImport over SSH", () => {
  it("sends the SSH settings, an automatic database port and no source host", async () => {
    vi.clearAllMocks();
    vi.mocked(serverTransferApi.defaults).mockResolvedValue({ source: { host: "127.0.0.1", port: 15532, database: "dune", user: "postgres" } });
    vi.mocked(serverTransferApi.analyze).mockResolvedValue({ ...analysis, connection: { mode: "ssh", sshHost: "203.0.113.9", sshUser: "root", ampInstance: "dune01", databasePort: 15632 } });
    render(<ServerTransferImport confirmAction={vi.fn()} />);
    fireEvent.click(screen.getByLabelText(/On another server \(SSH tunnel\)/));
    const analyzeButton = screen.getByRole("button", { name: "Analyze Source Server" });
    expect((analyzeButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("SSH Host"), { target: { value: "203.0.113.9" } });
    fireEvent.change(screen.getByLabelText("SSH Password"), { target: { value: "s3cret" } });
    fireEvent.click(analyzeButton);
    await waitFor(() => expect(serverTransferApi.analyze).toHaveBeenCalled());
    const [source, ssh] = vi.mocked(serverTransferApi.analyze).mock.calls[0];
    expect(source).toMatchObject({ host: "127.0.0.1", port: 0, database: "dune" });
    expect(ssh).toEqual({ host: "203.0.113.9", port: 22, user: "root", instance: "", password: "s3cret" });

    // Switching to a key sends only the key.
    fireEvent.click(screen.getByLabelText(/Private key/));
    fireEvent.change(screen.getByLabelText("SSH Private Key"), { target: { value: ["-----BEGIN", "OPENSSH", "PRIVATE", "KEY-----\nabc\n-----END", "OPENSSH", "PRIVATE", "KEY-----"].join(" ") } });
    fireEvent.click(screen.getByRole("button", { name: "Analyze Source Server" }));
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
    fireEvent.click(screen.getByRole("button", { name: "Analyze Source Server" }));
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
    fireEvent.click(screen.getByRole("button", { name: "Analyze Source Server" }));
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
