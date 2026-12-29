import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { UpdatesPanel } from "./UpdatesPanel";
import { fetchConsoleAuthState } from "../../api/client";
import { updatesApi } from "../../api/updates";
import type { Task } from "../../api/setup";
import { persistUpdateTask, STACK_UPDATE_TASK_KEY } from "./updateUtils";
import { copyText } from "../../lib/clipboard";
vi.mock("../../lib/clipboard", () => ({ copyText: vi.fn() }));
vi.mock("../../api/client", () => ({ fetchConsoleAuthState: vi.fn() }));
vi.mock("../../api/updates", () => ({ updatesApi: {
  status: vi.fn(), checkGame: vi.fn(), checkStack: vi.fn(), applyStack: vi.fn(), autoGameStatus: vi.fn(), autoStackStatus: vi.fn(), qaStatus: vi.fn(), stackProgress: vi.fn()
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
function openMore() {
  if (!screen.queryByRole("menu")) fireEvent.click(screen.getByRole("button", { name: "More Actions" }));
  return (name: RegExp) => screen.getByRole("menuitem", { name });
}
test("pending IP review adds an explicit warning to the update confirmation", async () => {
  vi.mocked(fetchConsoleAuthState).mockResolvedValue({ config: { consoleAccessReviewRequired: true } });
  const confirm = vi.fn().mockResolvedValue(false);
  mount(confirm);
  fireEvent.click(await screen.findByRole("button", { name: "Install v1.4.48" }));
  await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining("IP restrictions await confirmation")));
  expect(updatesApi.applyStack).not.toHaveBeenCalled();
});
test("empty or active lists keep the existing update wording", async () => {
  vi.mocked(fetchConsoleAuthState).mockResolvedValue({ config: { consoleAccessReviewRequired: false } });
  const confirm = vi.fn().mockResolvedValue(false);
  mount(confirm);
  fireEvent.click(await screen.findByRole("button", { name: "Install v1.4.48" }));
  await waitFor(() => expect(confirm).toHaveBeenCalledWith("Apply the latest console update now?"));
});
test("a failed access preflight prevents starting an update", async () => {
  vi.mocked(fetchConsoleAuthState).mockRejectedValue(new Error("Console state check failed: 403"));
  const confirm = vi.fn(); mount(confirm);
  fireEvent.click(await screen.findByRole("button", { name: "Install v1.4.48" }));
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
  expect((await screen.findAllByText("Up to Date", { exact: true })).length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: /^Install v/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Check Console Only" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Reinstall Console Files" })).toBeNull();
  const reinstall = openMore()(/^Reinstall Console Files/);
  expect(reinstall).toBeEnabled();
  fireEvent.click(reinstall);
  await waitFor(() => expect(updatesApi.applyStack).toHaveBeenCalledTimes(1));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("latest public Console release"));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Local changes to Console files are replaced by the official release."));
  expect(await screen.findByText("Another console update is already running.")).toBeVisible();
});

test("the reinstall confirmation explains leaving an installed QA build after QA logout", async () => {
  vi.mocked(fetchConsoleAuthState).mockResolvedValue({ config: { qaPreviewSha: "1234abcd", consoleAccessReviewRequired: true } });
  const confirm = vi.fn().mockResolvedValue(false);
  mount(confirm);
  await waitFor(() => expect(screen.getByRole("button", { name: "Check for Updates" })).toBeInTheDocument());
  fireEvent.click(openMore()(/^Reinstall Console Files/));
  await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining("switch the Console from QA Preview to the public release")));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("IP restrictions await confirmation"));
  expect(updatesApi.applyStack).not.toHaveBeenCalled();
});

test("failed updates keep the installation stage and safe details across reloads", async () => {
  const id = "123e4567-e89b-42d3-a456-426614174000";
  const startedAt = "2026-12-16T17:41:00Z";
  persistUpdateTask(STACK_UPDATE_TASK_KEY, {
    id, type: "updates", operation: "selfUpdateApply", status: "running",
    startedAt, finishedAt: null, errorMessage: null, warnings: [],
    currentStep: "Update helper running", progressMessage: "Installing console release.",
    logLines: [{ timestamp: startedAt, stream: "stdout", line: "Update helper started: private-helper-id" }]
  });
  vi.mocked(updatesApi.stackProgress).mockResolvedValue({
    runId: id, state: "failed", stage: "installing", percent: 62,
    message: "Check file ownership.", events: ["Started backing up the current files."]
  });
  const confirm = vi.fn().mockResolvedValue(false);
  const view = mount(confirm);
  expect(await screen.findByText("Installing Console Release · 62%")).toBeVisible();
  view.unmount();
  mount(confirm);
  expect(await screen.findByText("Installing Console Release · 62%")).toBeVisible();
  expect(screen.queryByText(/private-helper-id/)).toBeNull();
  fireEvent.click(screen.getByText("Update Details"));
  expect(screen.getByText("Started backing up the current files.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Copy Details" }));
  expect(await screen.findByRole("button", { name: "Copied" })).toBeVisible();
  const report = vi.mocked(copyText).mock.calls[0][0];
  expect(report).toContain("Installing Console Release · 62%");
  expect(report).toContain("Check file ownership.");
  expect(report).not.toContain("private-helper-id");
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText("Update Details")).toBeNull();
  expect(window.localStorage.getItem(STACK_UPDATE_TASK_KEY)).toBeNull();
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
  expect(openMore()(/^Reinstall Console Files/)).toBeDisabled();
  expect(await screen.findByRole("heading", { name: "Console Update Interrupted" })).toBeVisible();
  expect(openMore()(/^Reinstall Console Files/)).toBeEnabled();
  view.unmount();
  mount(confirm);
  expect(await screen.findByRole("heading", { name: "Console Update Interrupted" })).toBeVisible();
  expect(await screen.findByText("The update stopped before it finished.")).toBeVisible();
});

test("Check for Updates replaces both results with a skeleton and hands over to the new values", async () => {
  vi.mocked(fetchConsoleAuthState).mockResolvedValue({ config: {} });
  const view = mount(vi.fn());
  const check = await screen.findByRole("button", { name: "Check for Updates" });
  await waitFor(() => expect(check).toBeEnabled());
  const pending: (() => void)[] = [];
  const answer = (lines: string[]) => new Promise((resolve) => pending.push(() => resolve({ task: { status: "succeeded", logLines: lines.map((line) => ({ line })) } })));
  vi.mocked(updatesApi.checkGame).mockReturnValue(answer(["Local build: 100", "Remote build: 200", "Update available."]) as never);
  vi.mocked(updatesApi.checkStack).mockReturnValue(answer(["Current stack version: v1.4.48", "Latest release: v1.4.49", "Update available."]) as never);
  fireEvent.click(check);
  expect(view.container.querySelectorAll('.update-handoff[aria-busy="true"] .update-skeleton')).toHaveLength(2);
  expect(screen.queryByText("v1.4.48")).toBeNull();
  expect(check).toBeDisabled();
  pending.forEach((resolve) => resolve());
  expect(await screen.findByRole("heading", { name: "Build 200 Is Ready to Install" })).toBeVisible();
  expect(await screen.findByRole("button", { name: "Install v1.4.49" })).toBeVisible();
  expect(view.container.querySelectorAll(".update-handoff.handoff")).toHaveLength(2);
  await waitFor(() => expect(view.container.querySelector(".update-skeleton")).toBeNull(), { timeout: 2000 });
});

test("the pre-release channel asks for the QA login and changes nothing by itself", async () => {
  vi.mocked(fetchConsoleAuthState).mockResolvedValue({ config: {} });
  vi.mocked(updatesApi.qaStatus).mockResolvedValue({ authenticated: false, status: "signed_out", channel: { channel: "release", label: "Public Release", commitSha: "", shortSha: "" } });
  mount(vi.fn());
  fireEvent.change(await screen.findByLabelText("Update Channel"), { target: { value: "qa" } });
  expect(screen.getByRole("button", { name: "Log In With Discord" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Apply Pre-Release" })).toBeNull();
  expect(updatesApi.applyStack).not.toHaveBeenCalled();
});
