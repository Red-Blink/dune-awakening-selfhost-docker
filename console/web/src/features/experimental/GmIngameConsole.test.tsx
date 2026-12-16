import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { GmIngameConsole } from "./GmIngameConsole";
import { gmConsoleApi, type GmActivity } from "./gmConsoleApi";

vi.mock("./gmConsoleApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./gmConsoleApi")>()),
  gmConsoleApi: {
    status: vi.fn(),
    whitelist: vi.fn(),
    clientStatus: vi.fn(),
    clientSetup: vi.fn(),
    lookup: vi.fn(),
    addWhitelist: vi.fn(),
    removeWhitelist: vi.fn(),
    activity: vi.fn(),
    kick: vi.fn(),
    downloadClient: vi.fn(),
  },
}));

const ASTER = "A1B2C3D4E5F60718";
const now = new Date().toISOString();

function activity(overrides: Partial<GmActivity> = {}): GmActivity {
  return { ok: true, installed: true, collectedAt: now, error: null, players: [], events: [], ...overrides };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  vi.mocked(gmConsoleApi.status).mockResolvedValue({
    ok: true, installed: true, preloadConfigured: true, liveLoaded: "loaded",
    active: true, buildId: "auto:834ff7eeb118", whitelistCount: 1, vaultPresent: true,
  });
  vi.mocked(gmConsoleApi.clientStatus).mockResolvedValue({ ok: true, staged: true, fileCount: 25, bytes: 23320696 });
  vi.mocked(gmConsoleApi.whitelist).mockResolvedValue({ ok: true, entries: [{ fls: ASTER, found: true, name: "aster-vale", online: "Offline" }] });
  vi.mocked(gmConsoleApi.clientSetup).mockResolvedValue({ ok: true, markdown: "# GM Ingame Console — Client Setup" });
  vi.mocked(gmConsoleApi.activity).mockResolvedValue(activity());
});

test("shows active status, screenshots and the authorized player", async () => {
  render(<GmIngameConsole confirmAction={vi.fn().mockResolvedValue(true)} />);
  expect(await screen.findByText("Integrated and active")).toBeInTheDocument();
  // All nine GM interface panels are shown.
  expect(screen.getAllByRole("img").length).toBeGreaterThanOrEqual(9);
  await waitFor(() => expect(screen.getAllByText("aster-vale").length).toBeGreaterThan(0));
});

test("shows the hook health check and explains maps whose hooks were not found", async () => {
  vi.mocked(gmConsoleApi.status).mockResolvedValue({
    ok: true, installed: true, preloadConfigured: true, liveLoaded: "loaded",
    active: true, buildId: "5084bf6342d8", whitelistCount: 1, vaultPresent: true,
    hookHealth: {
      overall: "UNSUPPORTED", checkedAt: now,
      maps: [
        { map: "survival-1", state: "OK", buildId: "5084bf6342d8", reason: "all vtable slots and helpers found", nextStep: null },
        { map: "overmap", state: "UNSUPPORTED", buildId: "5084bf6342d8", reason: "no vtable slots matched this server build", nextStep: "the gate source needs an update" },
      ],
    },
  });
  render(<GmIngameConsole confirmAction={vi.fn().mockResolvedValue(true)} />);
  expect(await screen.findByText("Hooks need attention")).toBeInTheDocument();
  expect(screen.getByText(/no vtable slots matched this server build/)).toBeInTheDocument();
  expect(screen.queryByText(/all vtable slots and helpers found/)).not.toBeInTheDocument();
});

test("says when the hook check stopped running", async () => {
  vi.mocked(gmConsoleApi.status).mockResolvedValue({
    ok: true, installed: true, preloadConfigured: true, liveLoaded: "loaded",
    active: true, buildId: "5084bf6342d8", whitelistCount: 1, vaultPresent: true,
    hookHealth: { overall: "STALE", checkedAt: now, maps: [] },
  });
  render(<GmIngameConsole confirmAction={vi.fn().mockResolvedValue(true)} />);
  expect(await screen.findByText("Hook check stopped running")).toBeInTheDocument();
});

test("shows no hook check without the optional safeguard", async () => {
  vi.mocked(gmConsoleApi.status).mockResolvedValue({
    ok: true, installed: true, preloadConfigured: true, liveLoaded: "loaded",
    active: true, buildId: "auto:834ff7eeb118", whitelistCount: 1, vaultPresent: false,
  });
  render(<GmIngameConsole confirmAction={vi.fn().mockResolvedValue(true)} />);
  expect(await screen.findByText("Integrated and active")).toBeInTheDocument();
  expect(screen.queryByText(/Hook check/)).not.toBeInTheDocument();
});

test("asks for the hook check when the safeguard is installed but has not reported", async () => {
  render(<GmIngameConsole confirmAction={vi.fn().mockResolvedValue(true)} />);
  expect(await screen.findByText("Hook check not installed")).toBeInTheDocument();
});

test("checks an FLS id against the server before adding and shows the resolved name", async () => {
  vi.mocked(gmConsoleApi.lookup).mockResolvedValue({ ok: true, fls: "AABBCCDDEEFF0011", found: true, name: "TestGuy", online: "Online", whitelisted: false });
  render(<GmIngameConsole confirmAction={vi.fn().mockResolvedValue(true)} />);
  const input = await screen.findByLabelText("Player FLS ID");
  fireEvent.change(input, { target: { value: "aabbccddeeff0011" } });
  fireEvent.click(screen.getByRole("button", { name: /Check/ }));
  await waitFor(() => expect(gmConsoleApi.lookup).toHaveBeenCalledWith("AABBCCDDEEFF0011"));
  expect(await screen.findByText("TestGuy")).toBeInTheDocument();
});

test("downloads the client package (the same for every player)", async () => {
  vi.mocked(gmConsoleApi.downloadClient).mockResolvedValue({
    headers: new Headers({ "content-disposition": 'attachment; filename="x.zip"' }),
    blob: async () => new Blob(["zip"]),
  } as unknown as Response);
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:x"), revokeObjectURL: vi.fn() });
  render(<GmIngameConsole confirmAction={vi.fn().mockResolvedValue(true)} />);
  fireEvent.click(await screen.findByRole("button", { name: /Download Client Files/ }));
  await waitFor(() => expect(gmConsoleApi.downloadClient).toHaveBeenCalledWith());
});

async function removeAster(confirmAction: Parameters<typeof GmIngameConsole>[0]["confirmAction"]) {
  render(<GmIngameConsole confirmAction={confirmAction} />);
  fireEvent.click(await screen.findByRole("button", { name: `Remove ${ASTER}` }));
  await waitFor(() => expect(gmConsoleApi.removeWhitelist).toHaveBeenCalledWith(ASTER));
}

test("removing an online player offers a kick and sends it", async () => {
  vi.mocked(gmConsoleApi.whitelist).mockResolvedValue({ ok: true, entries: [{ fls: ASTER, found: true, name: "aster-vale", online: "Online" }] });
  vi.mocked(gmConsoleApi.removeWhitelist).mockResolvedValue({ ok: true, removed: true });
  vi.mocked(gmConsoleApi.kick).mockResolvedValue({ task: {} } as Awaited<ReturnType<typeof gmConsoleApi.kick>>);
  const confirmAction = vi.fn().mockResolvedValue(true);
  await removeAster(confirmAction);
  await waitFor(() => expect(gmConsoleApi.kick).toHaveBeenCalledWith(ASTER));
  expect(confirmAction).toHaveBeenLastCalledWith(expect.stringContaining("aster-vale is online"), expect.objectContaining({ confirmLabel: "Kick now" }));
  expect(await screen.findByText("Kick sent for aster-vale.")).toBeInTheDocument();
});

test("keeping a removed player online sends no kick", async () => {
  vi.mocked(gmConsoleApi.whitelist).mockResolvedValue({ ok: true, entries: [{ fls: ASTER, found: true, name: "aster-vale", online: "Online" }] });
  vi.mocked(gmConsoleApi.removeWhitelist).mockResolvedValue({ ok: true, removed: true });
  const confirmAction = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await removeAster(confirmAction);
  await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(2));
  expect(gmConsoleApi.kick).not.toHaveBeenCalled();
});

test("removing an offline player asks only once and sends no kick", async () => {
  vi.mocked(gmConsoleApi.removeWhitelist).mockResolvedValue({ ok: true, removed: true });
  const confirmAction = vi.fn().mockResolvedValue(true);
  await removeAster(confirmAction);
  expect(confirmAction).toHaveBeenCalledTimes(1);
  expect(gmConsoleApi.kick).not.toHaveBeenCalled();
});

test("shows an online GM's server-read and inferred switches", async () => {
  vi.mocked(gmConsoleApi.whitelist).mockResolvedValue({ ok: true, entries: [{ fls: ASTER, found: true, name: "aster-vale", online: "Online" }] });
  vi.mocked(gmConsoleApi.activity).mockResolvedValue(activity({
    players: [{ fls: ASTER, map: "survival-1", grantedAt: now, elevated: true, lastCommandAt: now, live: { checkedAt: now, cheats: [3, 9] }, lastSet: ["god", "fly"] }],
  }));
  render(<GmIngameConsole confirmAction={vi.fn().mockResolvedValue(true)} />);
  expect(await screen.findByText(/Online · GM on survival-1 since/)).toBeInTheDocument();
  expect(screen.getByText("No stamina cost")).toHaveClass("gm-switch");
  expect(screen.getByText("Cheat mode 9")).toBeInTheDocument();
  expect(screen.getByText("God mode")).toHaveClass("inferred");
  expect(screen.getByText("Fly")).toHaveClass("inferred");
});

test("an offline player shows nothing active even with earlier state", async () => {
  vi.mocked(gmConsoleApi.activity).mockResolvedValue(activity({
    players: [{ fls: ASTER, map: "survival-1", grantedAt: now, elevated: true, lastCommandAt: now, live: { checkedAt: now, cheats: [3] }, lastSet: ["god"] }],
  }));
  render(<GmIngameConsole confirmAction={vi.fn().mockResolvedValue(true)} />);
  expect(await screen.findByText("Offline · nothing active")).toBeInTheDocument();
  expect(screen.queryByText("God mode")).not.toBeInTheDocument();
});

test("an activity refresh also picks up a player coming online", async () => {
  render(<GmIngameConsole confirmAction={vi.fn().mockResolvedValue(true)} />);
  expect(await screen.findByText("Offline · nothing active")).toBeInTheDocument();
  vi.mocked(gmConsoleApi.whitelist).mockResolvedValue({ ok: true, entries: [{ fls: ASTER, found: true, name: "aster-vale", online: "Online" }] });
  fireEvent.click(screen.getByRole("button", { name: "Refresh activity" }));
  expect(await screen.findByText("Online · no GM rights")).toBeInTheDocument();
});

test("lists recent commands with refused ones marked", async () => {
  vi.mocked(gmConsoleApi.activity).mockResolvedValue(activity({
    events: [
      { type: "exec", at: now, map: "survival-1", fls: ASTER, allowed: true, priv: 255, cheats: [], command: "Fly" },
      { type: "exec", at: now, map: "survival-1", fls: "0C4F2A9E61D8B357", allowed: false, priv: 0, cheats: [], command: "God" },
      { type: "granted", at: now, map: "survival-1", fls: ASTER, priv: 255 },
    ],
  }));
  render(<GmIngameConsole confirmAction={vi.fn().mockResolvedValue(true)} />);
  const log = await screen.findByRole("table", { name: "Recent GM commands" });
  expect(within(log).getByText("Fly")).toBeInTheDocument();
  expect(within(log).getAllByText("aster-vale").length).toBe(2);
  const refused = within(log).getByText("Refused: God");
  expect(refused.closest(".gm-log-row")).toHaveClass("refused");
  expect(within(log).getByText("0C4F…B357")).toBeInTheDocument();
  expect(within(log).getByText("GM rights granted")).toBeInTheDocument();
});
