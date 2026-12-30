import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { updatesApi } from "../../api/updates";
import { UpdatesPanel } from "./UpdatesPanel";

vi.mock("../../api/client", () => ({ fetchConsoleAuthState: vi.fn() }));
vi.mock("../../api/updates", () => ({ updatesApi: {
  status: vi.fn(), checkGame: vi.fn(), checkStack: vi.fn(), applyStack: vi.fn(), autoGameStatus: vi.fn(), autoStackStatus: vi.fn(), qaStatus: vi.fn(), stackProgress: vi.fn(), releaseNotes: vi.fn()
} }));
vi.stubGlobal("EventSource", class { close() {} });

beforeEach(() => {
  vi.clearAllMocks(); window.localStorage.clear(); window.sessionStorage.clear();
  vi.mocked(updatesApi.releaseNotes).mockImplementation(async (version) => ({ version: version || "v0", notes: [`Changes in ${version}`] }));
});
function mount(...lines: string[]) {
  vi.mocked(updatesApi.checkStack).mockResolvedValue({ task: { status: "succeeded", logLines: lines.map((line) => ({ line })) } } as never);
  render(<UpdatesPanel confirmAction={vi.fn()} waitForTask={async (task) => task} parseKeyValueText={() => ({})} formatTimerStatus={(s) => s}
    commandStatusSummary={() => ({ status: "", reason: "" })} taskTechnicalDetails={() => ""} formatResultTitle={(s) => String(s)} formatResultMessage={(s) => String(s)} />);
}

it("shows the notes of the update on offer", async () => {
  mount("Current stack version: v1.4.83", "Latest release:        v1.4.84", "Update available.");
  expect(await screen.findByText("Changes in v1.4.84")).toBeVisible();
  expect(updatesApi.releaseNotes).toHaveBeenLastCalledWith("v1.4.84");
});

it("shows the notes of the installed release when it is the latest", async () => {
  mount("Current stack version: v1.4.83", "Latest release:        v1.4.83", "Already up to date.");
  expect(await screen.findByText("Changes in v1.4.83")).toBeVisible();
});

it("leaves only the link when no notes can be read", async () => {
  vi.mocked(updatesApi.releaseNotes).mockResolvedValue({ version: "", notes: [] });
  mount("Repository: Red-Blink/dune-awakening-selfhost-docker", "Current stack version: v1.4.83", "Latest release:        v1.4.83");
  await waitFor(() => expect(updatesApi.releaseNotes).toHaveBeenCalled());
  expect(screen.queryByText(/Patch Notes for/)).toBeNull();
});
