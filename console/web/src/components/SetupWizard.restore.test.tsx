import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SetupWizard } from "./SetupWizard";
import { setupApi } from "../api/setup";
import { backupsApi } from "../api/backups";
import { updatesApi } from "../api/updates";
import { serverApi } from "../api/server";
import { apiUpload } from "../api/client";

vi.mock("../api/setup", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/setup")>();
  return { ...original, setupApi: { state: vi.fn(), tasks: vi.fn(), task: vi.fn(), preflight: vi.fn(), writeConfig: vi.fn(), saveToken: vi.fn(), init: vi.fn() } };
});
vi.mock("../api/backups", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/backups")>();
  return { ...original, backupsApi: { ...original.backupsApi, restoreSystem: vi.fn(), listSystem: vi.fn(), importSystemUrl: vi.fn(original.backupsApi.importSystemUrl) } };
});
vi.mock("../api/updates", () => ({ updatesApi: { installAssets: vi.fn() } }));
vi.mock("../api/server", () => ({ serverApi: { reloadConsole: vi.fn(), start: vi.fn() } }));
vi.mock("../api/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/client")>();
  return { ...original, apiUpload: vi.fn() };
});

// jsdom implements no EventSource, and TaskProgress opens one as soon as a task
// is rendered. Without this the whole panel fails to mount.
class FakeEventSource {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}
vi.stubGlobal("EventSource", FakeEventSource);

const done = (id: string) => ({ id, type: "backup", operation: "x", status: "succeeded", currentStep: "", progressMessage: "", logLines: [], warnings: [], startedAt: "", finishedAt: "", exitCode: 0, errorMessage: null });

function renderWizard() {
  return render(<SetupWizard mode="first-run" />);
}

async function chooseRestore() {
  renderWizard();
  fireEvent.click(await screen.findByText("Restore a Dune Docker System Backup"));
}

// The host step gates Next until its checks pass. They start on their own when
// the step opens, so the test waits for them the way the operator does.
async function walkToArchive() {
  await chooseRestore();
  fireEvent.click(screen.getByText("Next"));
  await waitFor(() => expect(setupApi.preflight).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByText("Next")).not.toBeDisabled());
  fireEvent.click(screen.getByText("Next"));
  return screen.findByLabelText("System backup archive");
}

describe("setup wizard restore path", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(setupApi.state).mockResolvedValue({ files: {}, serverConfig: {} } as never);
    vi.mocked(setupApi.tasks).mockResolvedValue({ tasks: [] } as never);
    vi.mocked(setupApi.preflight).mockResolvedValue({ checks: [{ id: "docker", label: "Docker", status: "pass", detail: "" }] } as never);
    vi.mocked(setupApi.task).mockImplementation(async (id: string) => ({ task: done(id) }) as never);
    vi.mocked(apiUpload).mockResolvedValue({ status: 200, body: { ok: true, backup: "dune-system-20260907-004052.tar.gz.enc" } } as never);
    vi.mocked(updatesApi.installAssets).mockResolvedValue({ task: done("assets") } as never);
    vi.mocked(backupsApi.restoreSystem).mockResolvedValue({ task: done("restore") } as never);
    vi.mocked(serverApi.reloadConsole).mockResolvedValue({ task: done("reload") } as never);
    vi.mocked(serverApi.start).mockResolvedValue({ task: done("start") } as never);
    vi.mocked(backupsApi.listSystem).mockResolvedValue({ rows: [{ name: "dune-system-x.tar.gz.enc" }] } as never);
    window.localStorage.clear();
  });

  it("keeps completed deployment on Install until Next, then offers immediate Console access", async () => {
    vi.useFakeTimers();
    try {
      const completed = { ...done("deployment"), type: "setup", operation: "init" };
      vi.mocked(setupApi.init).mockResolvedValue({ task: completed } as never);
      vi.mocked(setupApi.task).mockResolvedValue({ task: completed } as never);
      const onSetupComplete = vi.fn();
      render(<SetupWizard mode="first-run" initialStep={6} onSetupComplete={onSetupComplete} />);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Start Deployment" })); });
      await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
      expect(screen.getByRole("button", { name: "Deployment Complete" })).toBeDisabled();
      expect(screen.getByRole("heading", { name: "Deployment Complete!" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
      expect(screen.queryByText("Deployment complete.")).not.toBeInTheDocument();
      expect(screen.queryByText("Congratulations")).not.toBeInTheDocument();
      expect(screen.queryByText(/Opening the finish step/)).not.toBeInTheDocument();
      expect(onSetupComplete).not.toHaveBeenCalled();
      expect(document.querySelector(".deployment-progress")).toHaveClass("result-ok");
      fireEvent.click(screen.getByRole("button", { name: /^Next$/ }));
      expect(screen.getByText("Congratulations")).toBeInTheDocument();
      expect(document.querySelector(".setup-success-countdown strong")).toHaveTextContent("15");
      fireEvent.click(screen.getByRole("button", { name: "Open the Console Now" }));
      expect(onSetupComplete).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
      expect(onSetupComplete).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("opens the Console automatically only after the Finish countdown", async () => {
    vi.useFakeTimers();
    try {
      const completed = { ...done("deployment"), type: "setup", operation: "init" };
      vi.mocked(setupApi.init).mockResolvedValue({ task: completed } as never);
      vi.mocked(setupApi.task).mockResolvedValue({ task: completed } as never);
      const onSetupComplete = vi.fn();
      render(<SetupWizard mode="first-run" initialStep={6} onSetupComplete={onSetupComplete} />);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Start Deployment" })); });
      fireEvent.click(screen.getByRole("button", { name: /^Next$/ }));
      for (let second = 0; second < 14; second++) await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(onSetupComplete).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(onSetupComplete).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("retains the banner across steps and uses the requested Review labels", async () => {
    const { container } = render(<SetupWizard mode="first-run" initialStep={2} />);
    const banner = container.querySelector(".setup-banner img");
    expect(banner).toHaveAttribute("src", "/images/features/five_survivors.png");
    expect(screen.getByRole("radio", { name: "Install Mode: Public" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("button", { name: /^Next$/ }));
    fireEvent.change(screen.getByPlaceholderText("Paste token"), { target: { value: "preview-token" } });
    fireEvent.click(screen.getByRole("button", { name: /^Next$/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/ }));
    expect(container.querySelector(".setup-banner img")).toBe(banner);
    for (const text of ["Funcom Token", "Admin Auth", "Secret Storage", "Ready to Save", "Enabled Unless ADMIN_AUTH_DISABLED is Set", "Saved Privately on Server", "Don't Expose Publicly"]) {
      expect(within(container.querySelector(".setup-review-grid") as HTMLElement).getByText(text, { exact: true })).toBeInTheDocument();
    }
    expect(screen.getByText(/\/TCP Private Only$/)).toBeInTheDocument();
    expect(screen.getAllByText(/\/UDP$/)).toHaveLength(2);
  });

  it("swaps in the restore steps and drops the ones the archive supplies", async () => {
    await chooseRestore();
    // Identity, token, ports and review all collect values the restore
    // overwrites; asking for them would be typing for nothing.
    expect(screen.queryByRole("button", { name: /Server Identity$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Funcom Token$/ })).toBeNull();
    expect(await screen.findByRole("button", { name: "3. Backup Archive" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "4. Passphrase" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "5. Restore" })).toBeTruthy();
  });

  it("links the Funcom token requirement to the account site", async () => {
    // The welcome step names the token as a prerequisite without saying where
    // to get one, which is the first thing a new operator has to go and find.
    renderWizard();
    const link = await screen.findByRole("link", { name: "Funcom self-host token" });
    expect(link.getAttribute("href")).toBe("https://account.duneawakening.com/");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("re-locks the stepper when the operator switches path", async () => {
    // The two paths are different step lists, so progress through one says
    // nothing about the other. Walking the restore path and switching back
    // unlocked a deploy step that was never satisfied.
    await walkToArchive();

    fireEvent.click(screen.getByRole("button", { name: "1. Welcome" }));
    fireEvent.click(await screen.findByText("Deploy a New Server"));

    const identity = await screen.findByRole("button", { name: "3. Server Identity" });
    expect(identity).toBeDisabled();
  });

  it("refuses a Funcom database backup in the browser, before uploading", async () => {
    const picker = await walkToArchive();
    fireEvent.change(picker, { target: { files: [new File(["x"], "steelheart-20260907.backup")] } });

    // The step already carries a standing warning about Funcom backups, so match
    // the rejection itself rather than the phrase they share.
    expect(await screen.findByText(/not a system backup/i)).toBeTruthy();
    expect(screen.getByText(/Look for dune-system/i)).toBeTruthy();
    // The point of the client-side check: no upload is attempted at all.
    expect(apiUpload).not.toHaveBeenCalled();
  });

  it("uploads an archive and reports the name it was stored under", async () => {
    const picker = await walkToArchive();
    fireEvent.change(picker, { target: { files: [new File(["x"], "dune-system-20260907-004052.tar")] } });

    await waitFor(() => expect(apiUpload).toHaveBeenCalled());
    expect(await screen.findByText(/dune-system-20260907-004052\.tar\.gz\.enc/)).toBeTruthy();
  });

  it("restores by the name the server stored, not the local filename", async () => {
    // A .tar bundle is unwrapped server-side into dune-system-*.tar.gz.enc, and
    // every later route validates that shape. Restoring by the uploaded file's
    // own name fails with "Invalid system backup name".
    const picker = await walkToArchive();
    fireEvent.change(picker, { target: { files: [new File(["x"], "my-download (1).tar")] } });
    await waitFor(() => expect(apiUpload).toHaveBeenCalled());
    // Starting the upload is not its completion; Next remains disabled until
    // the server's stored archive name has reached the rendered wizard state.
    await screen.findByText("dune-system-20260907-004052.tar.gz.enc");
    await waitFor(() => expect(screen.getByText("Next")).toBeEnabled());

    fireEvent.click(screen.getByText("Next"));
    const field = await screen.findByLabelText("Archive passphrase");
    fireEvent.change(field, { target: { value: "correct-horse-battery" } });
    fireEvent.click(screen.getByText("Next"));
    fireEvent.click(await screen.findByText("Start Restore"));

    await waitFor(() => expect(backupsApi.restoreSystem).toHaveBeenCalledWith(
      "dune-system-20260907-004052.tar.gz.enc",
      expect.anything()
    ));
  });

  it("surfaces an upload the server refused instead of carrying on", async () => {
    vi.mocked(apiUpload).mockResolvedValue({ status: 400, body: { error: "That is not an OpenPGP message." } } as never);
    const picker = await walkToArchive();
    fireEvent.change(picker, { target: { files: [new File(["x"], "dune-system-20260907.tar")] } });

    expect(await screen.findByText(/not an OpenPGP message/i)).toBeTruthy();
  });

  it("runs install, dry run, apply and console reload in that order", async () => {
    const order: string[] = [];
    vi.mocked(updatesApi.installAssets).mockImplementation(async () => { order.push("install"); return { task: done("assets") } as never; });
    vi.mocked(backupsApi.restoreSystem).mockImplementation(async (_name: string, options: { apply?: boolean }) => {
      order.push(options.apply ? "apply" : "dry-run");
      return { task: done("restore") } as never;
    });
    vi.mocked(serverApi.start).mockImplementation(async () => { order.push("start"); return { task: done("start") } as never; });
    vi.mocked(serverApi.reloadConsole).mockImplementation(async () => { order.push("reload"); return { task: done("reload") } as never; });

    window.localStorage.setItem("arrakis.setupRestore", JSON.stringify({ archive: "dune-system-x.tar.gz.enc", stage: "uploaded" }));
    renderWizard();
    const field = await screen.findByLabelText("Archive passphrase");
    fireEvent.change(field, { target: { value: "correct-horse-battery" } });
    fireEvent.click(screen.getByText("Next"));
    fireEvent.click(await screen.findByText("Start Restore"));

    // The reload is deliberately not in this list: it is held behind the finish
    // screen's countdown, because restarting the console takes the page away
    // and that screen is the only confirmation the operator ever gets.
    await waitFor(() => expect(order).toEqual(["install", "dry-run", "apply", "start"]));
    expect(await screen.findByText("Congratulations")).toBeTruthy();
    expect(screen.getByText(/Restarting the console in/)).toBeTruthy();
    expect(serverApi.reloadConsole).not.toHaveBeenCalled();
  });

  it("restarts the console only once the countdown has run down", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      window.localStorage.setItem("arrakis.setupRestore", JSON.stringify({ archive: "dune-system-x.tar.gz.enc", stage: "uploaded" }));
      renderWizard();
      const field = await screen.findByLabelText("Archive passphrase");
      fireEvent.change(field, { target: { value: "correct-horse-battery" } });
      fireEvent.click(screen.getByText("Next"));
      fireEvent.click(await screen.findByText("Start Restore"));
      await waitFor(() => expect(backupsApi.restoreSystem).toHaveBeenCalledTimes(2));

      // One second at a time: each tick schedules the next from a React effect,
      // so a single large advance only ever processes one of them.
      const tick = async (times: number) => {
        for (let i = 0; i < times; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      };

      // Well short of the hold: still on screen, console untouched.
      await tick(10);
      expect(screen.getByText(/Restarting the console in/)).toBeTruthy();
      expect(serverApi.reloadConsole).not.toHaveBeenCalled();

      await tick(6);
      await waitFor(() => expect(serverApi.reloadConsole).toHaveBeenCalled());
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a Battlegroup that will not start without failing the restore", async () => {
    // The restore is already applied by then. Failing the whole thing over the
    // start would misdescribe what happened and hide that the data is in place.
    vi.mocked(serverApi.start).mockRejectedValue(new Error("Docker refused to start dune-director."));
    window.localStorage.setItem("arrakis.setupRestore", JSON.stringify({ archive: "dune-system-x.tar.gz.enc", stage: "uploaded" }));
    renderWizard();
    const field = await screen.findByLabelText("Archive passphrase");
    fireEvent.change(field, { target: { value: "correct-horse-battery" } });
    fireEvent.click(screen.getByText("Next"));
    fireEvent.click(await screen.findByText("Start Restore"));

    expect(await screen.findByText("Congratulations")).toBeTruthy();
    expect(screen.getByText(/Docker refused to start dune-director/)).toBeTruthy();
  });

  it("starts at the welcome step when the stored archive is gone", async () => {
    // The hint lives in the browser, so it outlives the host: a rebuilt server
    // still had it and opened on the passphrase step of a restore that could not
    // happen, past the step where deploy-or-restore is chosen.
    vi.mocked(backupsApi.listSystem).mockResolvedValue({ rows: [] } as never);
    window.localStorage.setItem("arrakis.setupRestore", JSON.stringify({ archive: "dune-system-gone.tar.gz.enc", stage: "uploaded" }));

    renderWizard();
    expect(await screen.findByText("Welcome to Dune Docker Console")).toBeTruthy();
    expect(screen.queryByLabelText("Archive passphrase")).toBeNull();
    // and the dead hint is not left to do the same thing again next time.
    await waitFor(() => expect(window.localStorage.getItem("arrakis.setupRestore")).toBeNull());
  });

  it("still resumes when the stored archive is really there", async () => {
    window.localStorage.setItem("arrakis.setupRestore", JSON.stringify({ archive: "dune-system-x.tar.gz.enc", stage: "uploaded" }));

    renderWizard();
    expect(await screen.findByLabelText("Archive passphrase")).toBeTruthy();
  });

  it("resumes rather than discarding progress when the listing cannot be read", async () => {
    // Refusing to resume because the check itself failed would be the worse of
    // the two mistakes: it strands a restore that is genuinely in progress.
    vi.mocked(backupsApi.listSystem).mockRejectedValue(new Error("Postgres is not running."));
    window.localStorage.setItem("arrakis.setupRestore", JSON.stringify({ archive: "dune-system-x.tar.gz.enc", stage: "uploaded" }));

    renderWizard();
    expect(await screen.findByLabelText("Archive passphrase")).toBeTruthy();
  });

  it("does not resume a restore in the redeploy wizard, which has no restore path", async () => {
    // redeploySteps is a different, shorter list. Resuming into restoreSteps
    // there sets a step index past its end, so no stepper entry is active and
    // Next is inert -- the wizard reads as broken rather than as a stale hint.
    window.localStorage.setItem("arrakis.setupRestore", JSON.stringify({ archive: "dune-system-x.tar.gz.enc", stage: "uploaded" }));
    render(<SetupWizard mode="redeploy" />);

    expect(await screen.findByRole("heading", { level: 2, name: "Server Identity" })).toBeTruthy();
    expect(screen.queryByLabelText("Archive passphrase")).toBeNull();
    await waitFor(() => expect(document.querySelector(".setup-stepper button[aria-current=\"step\"]")).not.toBeNull());
    expect(screen.getByText("Next")).not.toBeDisabled();
  });

  it("surfaces a failed poll on the resumed restore instead of stalling", async () => {
    // The sequence's own watch is inside a try/catch; the one started on
    // resume was not, so a rejected poll killed the loop with no error shown
    // and no further updates -- indistinguishable from a very slow restore.
    vi.mocked(setupApi.tasks).mockResolvedValue({
      tasks: [{ ...done("running"), operation: "backupSystemRestore", status: "running" }]
    } as never);
    vi.mocked(setupApi.task).mockRejectedValue(new Error("The console lost the task."));
    window.localStorage.setItem("arrakis.setupRestore", JSON.stringify({ archive: "dune-system-x.tar.gz.enc", stage: "apply" }));

    renderWizard();

    expect(await screen.findByText(/The console lost the task/)).toBeTruthy();
  });

  it("forgets the stored restore once the operator chooses to deploy instead", async () => {
    // A failed or abandoned restore leaves the hint behind, and it lives in the
    // browser, so every later load returned to the restore path. The stepper
    // always allows walking back to Welcome; choosing deploy there is the
    // operator saying what they want, and it has to survive a reload.
    window.localStorage.setItem("arrakis.setupRestore", JSON.stringify({ archive: "dune-system-x.tar.gz.enc", stage: "uploaded" }));
    renderWizard();
    expect(await screen.findByLabelText("Archive passphrase")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "1. Welcome" }));
    fireEvent.click(await screen.findByText("Deploy a New Server"));

    expect(window.localStorage.getItem("arrakis.setupRestore")).toBeNull();
  });

  it("comes back to the restore step after a reload mid-restore", async () => {
    // install-assets writes image-tags.env, which is enough for the server to
    // call setup complete -- without this the operator lands on the console.
    vi.mocked(setupApi.tasks).mockResolvedValue({
      tasks: [{ ...done("running"), operation: "backupSystemRestore", status: "running" }]
    } as never);
    window.localStorage.setItem("arrakis.setupRestore", JSON.stringify({ archive: "dune-system-x.tar.gz.enc", stage: "apply" }));

    // Still running: that is what "mid-restore" means. With a task that has
    // already finished the wizard now completes it instead (see below), so
    // leaving this succeeded would assert a state that only existed while the
    // resumed watch had no terminal handler.
    vi.mocked(setupApi.task).mockImplementation(async (id: string) => ({ task: { ...done(id), status: "running" } }) as never);

    renderWizard();
    expect(await screen.findByRole("heading", { level: 2, name: "Restore" })).toBeTruthy();
    // The checklist has to come back mid-sequence, not restart at the top:
    // the install already ran, and re-running it is a multi-gigabyte download.
    expect(screen.getByText("Game files installed").closest("li")?.className).toContain("restore-step-done");
    expect(screen.getByText("Restoring database, config and secrets").closest("li")?.className).toContain("restore-step-active");
    expect(screen.getByText("Restart the console").closest("li")?.className).toContain("restore-step-pending");
  });

  it("finishes a restore that was applying when the page reloaded", async () => {
    // The resumed watch used to have no success handler, so when the task ended
    // the row stayed spinning and start/reload never ran -- the wizard was stuck
    // until another manual reload.
    vi.mocked(setupApi.tasks).mockResolvedValue({
      tasks: [{ ...done("running"), operation: "backupSystemRestore", status: "running" }]
    } as never);
    window.localStorage.setItem("arrakis.setupRestore", JSON.stringify({ archive: "dune-system-x.tar.gz.enc", stage: "apply" }));

    renderWizard();

    // It reaches the end on its own: the Battlegroup is started and the finish
    // step is shown, without the operator touching anything.
    await waitFor(() => expect(serverApi.start).toHaveBeenCalled());
    expect(await screen.findByText(/This host now carries the archive/i)).toBeTruthy();
    // The resume hint is spent, so a later load does not return here.
    expect(window.localStorage.getItem("arrakis.setupRestore")).toBeNull();
  });

  it("asks for the passphrase again when the reload interrupted an earlier step", async () => {
    // The passphrase is deliberately never persisted, so a run interrupted
    // before apply cannot issue the calls that remain. It must say so rather
    // than silently stop -- and must NOT report a restore that never applied
    // as complete.
    vi.mocked(setupApi.tasks).mockResolvedValue({
      tasks: [{ ...done("running"), operation: "backupSystemRestore", status: "running" }]
    } as never);
    window.localStorage.setItem("arrakis.setupRestore", JSON.stringify({ archive: "dune-system-x.tar.gz.enc", stage: "verify" }));

    renderWizard();

    expect(await screen.findByText(/interrupted before it finished/i)).toBeTruthy();
    expect(serverApi.start).not.toHaveBeenCalled();
    expect(screen.queryByText("Restore Complete")).toBeNull();
  });

  it("lets the operator retry a restore that failed", async () => {
    // The failed step stays on the checklist, which used to hide Start Restore
    // for good while Next stayed disabled -- a dead end escapable only by a
    // page reload, which restarts at the passphrase and re-runs the whole
    // multi-gigabyte asset install.
    vi.mocked(setupApi.task).mockImplementation(async (id: string) => (
      id === "assets"
        ? { task: { ...done(id), status: "failed", errorMessage: "Steam ran out of disk." } }
        : { task: done(id) }
    ) as never);

    await walkToArchive();
    fireEvent.change(screen.getByLabelText("System backup archive"), { target: { files: [new File(["x"], "dune-system-x.tar.gz.enc")] } });
    await waitFor(() => expect(screen.getByText("Next")).not.toBeDisabled());
    fireEvent.click(screen.getByText("Next"));
    fireEvent.change(screen.getByLabelText("Archive passphrase"), { target: { value: "passphrase-1234" } });
    fireEvent.click(screen.getByText("Next"));

    fireEvent.click(await screen.findByText("Start Restore"));
    // Scoped: the task panel echoes the same text, and what matters is that the
    // restore step itself reports the failure.
    expect(await screen.findByText(/Steam ran out of disk/, { selector: ".danger-note" })).toBeTruthy();

    // The way forward is on screen, and it runs the sequence again.
    const retry = await screen.findByText("Retry Restore");
    vi.mocked(setupApi.task).mockImplementation(async (id: string) => ({ task: done(id) }) as never);
    fireEvent.click(retry);
    await waitFor(() => expect(backupsApi.restoreSystem).toHaveBeenCalled());
  });
});
