import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { UpdatesPanel } from "./UpdatesPanel";
import { fetchConsoleAuthState } from "../../api/client";
import { updatesApi } from "../../api/updates";
import type { Task } from "../../api/setup";
import { persistUpdateTask, STACK_UPDATE_TASK_KEY } from "./updateUtils";
vi.mock("../../api/client", () => ({ fetchConsoleAuthState: vi.fn() }));
vi.mock("../../api/updates", () => ({ updatesApi: {
  status: vi.fn(), checkStack: vi.fn(), applyStack: vi.fn(), autoGameStatus: vi.fn(), autoStackStatus: vi.fn(), qaStatus: vi.fn(), stackProgress: vi.fn()
} }));
vi.stubGlobal("EventSource", class { close() {} });
beforeEach(() => {
  vi.clearAllMocks(); window.localStorage.clear(); window.sessionStorage.clear();
  vi.mocked(updatesApi.checkStack).mockResolvedValue({ task: {
    status: "succeeded", logLines: ["Current stack version: v1.4.47", "Latest release:        v1.4.48", "Update available."].map((line) => ({ line }))
  } } as never);
});
function mount(confirmAction: (m: string) => Promise<boolean>) {
  return render(<UpdatesPanel confirmAction={confirmAction} waitForTask={async (task) => task}
    parseKeyValueText={() => ({})} formatTimerStatus={(s) => s}
    commandStatusSummary={() => ({ status: "", reason: "" })} taskTechnicalDetails={() => ""}
    formatResultTitle={(s) => String(s)} formatResultMessage={(s) => String(s)} />);
}
test("pending IP review adds an explicit warning to the update confirmation", async () => {
  vi.mocked(fetchConsoleAuthState).mockResolvedValue({ config: { consoleAccessReviewRequired: true } });
  const confirm = vi.fn().mockResolvedValue(false);
  mount(confirm);
  fireEvent.click(await screen.findByRole("button", { name: "Apply Console Update" }));
  await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining("IP restrictions await confirmation")));
  expect(updatesApi.applyStack).not.toHaveBeenCalled();
});
test("empty or active lists keep the existing update wording", async () => {
  vi.mocked(fetchConsoleAuthState).mockResolvedValue({ config: { consoleAccessReviewRequired: false } });
  const confirm = vi.fn().mockResolvedValue(false);
  mount(confirm);
  fireEvent.click(await screen.findByRole("button", { name: "Apply Console Update" }));
  await waitFor(() => expect(confirm).toHaveBeenCalledWith("Apply the latest console update now?"));
});
test("a failed access preflight prevents starting an update", async () => {
  vi.mocked(fetchConsoleAuthState).mockRejectedValue(new Error("Console state check failed: 403"));
  const confirm = vi.fn(); mount(confirm);
  fireEvent.click(await screen.findByRole("button", { name: "Apply Console Update" }));
  expect(await screen.findByText("Console state check failed: 403")).toBeVisible();
  expect(confirm).not.toHaveBeenCalled(); expect(updatesApi.applyStack).not.toHaveBeenCalled();
});

test("a current public installation can reinstall through the existing Console updater", async () => {
  vi.mocked(updatesApi.checkStack).mockResolvedValue({ task: {
    status: "succeeded", logLines: ["Current stack version: v1.4.48", "Latest release:        v1.4.48", "Already up to date."].map((line) => ({ line }))
  } } as never);
  vi.mocked(fetchConsoleAuthState).mockResolvedValue({ config: { version: "v1.4.48" } });
  vi.mocked(updatesApi.applyStack).mockRejectedValueOnce(new Error("Another console update is already running."));
  const confirm = vi.fn().mockResolvedValue(true);
  mount(confirm);
  const reinstall = await screen.findByRole("button", { name: "Reinstall Console Files" });
  expect((await screen.findAllByText("Latest", { exact: true })).length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: "Apply Console Update" })).toBeNull();
  expect(reinstall).toBeEnabled();
  fireEvent.click(reinstall);
  await waitFor(() => expect(updatesApi.applyStack).toHaveBeenCalledTimes(1));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("latest public Console release"));
  expect(await screen.findByText("Another console update is already running.")).toBeVisible();
});

test("the reinstall confirmation explains leaving an installed QA build after QA logout", async () => {
  vi.mocked(fetchConsoleAuthState).mockResolvedValue({ config: { qaPreviewSha: "1234abcd", consoleAccessReviewRequired: true } });
  const confirm = vi.fn().mockResolvedValue(false);
  mount(confirm);
  fireEvent.click(await screen.findByRole("button", { name: "Reinstall Console Files" }));
  await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining("switch the Console from QA Preview to the public release")));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("IP restrictions await confirmation"));
  expect(updatesApi.applyStack).not.toHaveBeenCalled();
});

test("an interrupted detached update unlocks reinstall and retains the result on return", async () => {
  const task: Task = {
    id: "123e4567-e89b-42d3-a456-426614174000", type: "updates", operation: "selfUpdateApply", status: "running",
    startedAt: "2026-12-09T10:00:00Z", finishedAt: null, errorMessage: null, warnings: [],
    currentStep: "Update helper running", progressMessage: "Building the updated web console.",
    logLines: [{ timestamp: "2026-12-09T10:00:00Z", stream: "stdout", line: "Update helper started: helper-id" }]
  };
  persistUpdateTask(STACK_UPDATE_TASK_KEY, task);
  vi.mocked(updatesApi.stackProgress).mockResolvedValue({
    runId: task.id, state: "failed", stage: "interrupted", percent: 83, message: "The update stopped before it finished."
  });
  const confirm = vi.fn().mockResolvedValue(false);
  const view = mount(confirm);
  expect(screen.getByRole("button", { name: "Reinstall Console Files" })).toBeDisabled();
  expect(await screen.findByRole("heading", { name: "Console Update Interrupted" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Reinstall Console Files" })).toBeEnabled();
  view.unmount();
  mount(confirm);
  expect(await screen.findByRole("heading", { name: "Console Update Interrupted" })).toBeVisible();
  expect(await screen.findByText("The update stopped before it finished.")).toBeVisible();
});
