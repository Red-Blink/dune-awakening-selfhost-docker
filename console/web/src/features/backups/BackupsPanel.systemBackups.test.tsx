import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { backupsApi } from "../../api/backups";
import { setCsrfToken } from "../../api/client";
import { BackupsPanel } from "./BackupsPanel";
// The real stylesheet, so the preview's own output can be asserted to be
// visible rather than merely present: .technical-details is display:none
// outside body.debug, which hid the restore preview's replace list on a live
// host while every DOM-only assertion still passed.
import "../../styles.css";

const assert_eq = (actual: unknown, expected: unknown) => expect(actual).toEqual(expected);

vi.mock("../../api/backups", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/backups")>();
  return {
    ...original,
    backupsApi: {
      list: vi.fn(),
      autoStatus: vi.fn(),
      listSystem: vi.fn(),
      createSystem: vi.fn(),
      create: vi.fn(),
      restore: vi.fn(),
      delete: vi.fn(),
      deleteAll: vi.fn(),
      deleteSelected: vi.fn(),
      importExternal: vi.fn(),
      saveAuto: vi.fn(),
      downloadUrl: vi.fn(original.backupsApi.downloadUrl),
      systemDownloadUrl: vi.fn(original.backupsApi.systemDownloadUrl),
      deleteSystem: vi.fn(),
      deleteSystemSelected: vi.fn(),
      deleteSystemAll: vi.fn(),
      restoreSystem: vi.fn(),
      importSystemUrl: vi.fn(original.backupsApi.importSystemUrl),
      createSystemWithSavedPassphrase: vi.fn(),
      systemAutoStatus: vi.fn(),
      saveSystemAuto: vi.fn(),
      saveSystemPassphrase: vi.fn(),
      removeSystemPassphrase: vi.fn()
    }
  };
});

const ARCHIVE = "dune-system-20260830-120000-4711-9931.tar.gz.enc";
const PASSPHRASE = "correct-horse-battery-staple";

// These tests exercise the System Backups tab, so they start on it, the way the
// panel remembers it across visits.
function renderPanel(overrides: Partial<Parameters<typeof BackupsPanel>[0]> = {}, view: "funcom" | "system" = "system") {
  localStorage.setItem("dune-console.backups.view", view);
  return render(<BackupsPanel
    backupRestoreTask={null}
    setBackupRestoreTask={() => {}}
    onError={() => {}}
    confirmAction={vi.fn(async () => true)}
    chooseBackupIdentity={vi.fn(async () => "keep-current" as const)}
    chooseAuditLogAction={vi.fn(async () => "keep-current" as const)}
    onInstallGameFiles={() => {}}
    chooseImportConflict={vi.fn(async () => "rename" as const)}
    waitForTask={vi.fn(async (task) => ({ ...task, status: "succeeded" }))}
    waitForTaskWithUpdates={vi.fn(async (task) => task)}
    withTimeout={((promise: Promise<unknown>) => promise) as never}
    toHourMinuteTime={(value) => String(value ?? "")}
    sanitizeTimeInput={(value) => value}
    isValidHourMinuteTime={() => true}
    commandStatusSummary={() => ({ status: "ok" })}
    taskTechnicalDetails={() => ""}
    isTerminalTask={() => true}
    {...overrides}
  />);
}

async function openCreate() {
  // The button now opens the panel rather than creating straight away, so the
  // passphrase fields do not exist until it is clicked.
  const create = await screen.findByRole("button", { name: "Create Backup" });
  await waitFor(() => expect(create).toBeEnabled());
  fireEvent.click(create);
}

async function fillPassphrases(first: string, second: string) {
  await openCreate();
  const passphrase = await screen.findByLabelText(/^Passphrase$/);
  const confirm = await screen.findByLabelText(/Confirm Passphrase/);
  fireEvent.change(passphrase, { target: { value: first } });
  fireEvent.change(confirm, { target: { value: second } });
  return { passphrase, confirm };
}


const system = () => within(document.querySelectorAll<HTMLElement>(".backups-tab-group")[1]);
async function openRow() {
  fireEvent.click(await system().findByRole("button", { name: `System backup ${ARCHIVE}` }, { timeout: 5000 }));
}
async function rowAction(name: RegExp) {
  const row = within(await system().findByRole("group", { name: `Actions for ${ARCHIVE}` }, { timeout: 5000 }));
  return row.queryByRole("link", { name }) || row.getByRole("button", { name });
}
async function more(name: RegExp) {
  fireEvent.click(await screen.findByRole("button", { name: "Danger Zone" }));
  return screen.getByRole("menuitem", { name });
}

describe("system backups", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(backupsApi.list).mockResolvedValue({ stdout: "", currentBattlegroupId: "sh-1", rows: [] });
    vi.mocked(backupsApi.autoStatus).mockResolvedValue({ stdout: "", status: { enabled: false } });
    vi.mocked(backupsApi.listSystem).mockResolvedValue({ rows: [] });
    vi.mocked(backupsApi.createSystem).mockResolvedValue({ task: { id: "t1", status: "queued" } as never });
    vi.mocked(backupsApi.systemAutoStatus).mockResolvedValue({ status: { ok: true, enabled: false, passphraseSaved: false, automaticCount: 0, automaticBytes: 0 } });
  });

  it("lists archives like database backups and opens one into all of its facts", async () => {
    vi.mocked(backupsApi.listSystem).mockResolvedValue({ rows: [{
      name: ARCHIVE, createdAt: "2026-08-30T12:00:00-04:00", origin: "manual",
      encryption: "aes-256-ocb-gpg-aead", serverTitle: "Kovalt", battlegroupId: "sh-abc-def",
      type: "Manual Backup", source: "Local", hasSidecar: true, includesAuditLog: false, sizeBytes: 2048, size: "2 KB"
    }] });
    renderPanel();
    await openRow();
    const view = within(screen.getByRole("dialog", { name: ARCHIVE }));
    for (const text of [ARCHIVE, "2 KB", "Kovalt", "sh-abc-def", "aes-256-ocb-gpg-aead"]) expect(view.getByText(text)).toBeVisible();
    expect(view.getAllByText("Manual").length).toBeGreaterThan(0);
  });

  it("says what each kind of backup holds so the two are distinguishable", async () => {
    renderPanel();
    expect(await screen.findByText(/no settings and no credentials/i)).toBeTruthy();
    expect(screen.getByText(/holds the database, all settings and credentials/i)).toBeTruthy();
    expect(screen.getByText(/no way to recover it without the passphrase/i)).toBeTruthy();
  });

  it("starts on Database when no tab has been chosen yet", async () => {
    localStorage.removeItem("dune-console.backups.view");
    render(<BackupsPanel
      backupRestoreTask={null} setBackupRestoreTask={() => {}} onError={() => {}}
      confirmAction={vi.fn(async () => true)}
      chooseBackupIdentity={vi.fn(async () => "keep-current" as const)} chooseAuditLogAction={vi.fn(async () => "keep-current" as const)}
      onInstallGameFiles={() => {}} chooseImportConflict={vi.fn(async () => "rename" as const)}
      waitForTask={vi.fn(async (task) => ({ ...task, status: "succeeded" }))} waitForTaskWithUpdates={vi.fn(async (task) => task)}
      withTimeout={((promise: Promise<unknown>) => promise) as never}
      toHourMinuteTime={(value) => String(value ?? "")} sanitizeTimeInput={(value) => value} isValidHourMinuteTime={() => true}
      commandStatusSummary={() => ({ status: "ok" })} taskTechnicalDetails={() => ""} isTerminalTask={() => true}
    />);
    expect(await screen.findByRole("tab", { name: "Database" })).toHaveAttribute("aria-selected", "true");
    expect([...document.querySelectorAll(".backups-tab-group")].map((group) => group.hasAttribute("hidden"))).toEqual([false, true, true]);
  });

  it("switches tabs and remembers the choice", async () => {
    renderPanel({}, "funcom");
    fireEvent.click(await screen.findByRole("tab", { name: "System" }));
    expect([...document.querySelectorAll(".backups-tab-group")].map((group) => group.hasAttribute("hidden"))).toEqual([true, false, true]);
    expect(localStorage.getItem("dune-console.backups.view")).toBe("system");
  });

  it("keeps half-typed connection details when switching tabs and back", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("tab", { name: "Server Transfer" }));
    fireEvent.change(screen.getByLabelText("Source Host"), { target: { value: "10.0.0.24" } });
    fireEvent.click(screen.getByRole("tab", { name: "Database" }));
    fireEvent.click(screen.getByRole("tab", { name: "Server Transfer" }));
    expect(screen.getByLabelText("Source Host")).toHaveValue("10.0.0.24");
  });

  it("offers the saved passphrase and never sends a typed one with it", async () => {
    vi.mocked(backupsApi.systemAutoStatus).mockResolvedValue({ status: { ok: true, passphraseSaved: true, passphraseSavedAt: "2026-11-09T10:00:00.000Z" } });
    vi.mocked(backupsApi.createSystemWithSavedPassphrase).mockResolvedValue({ task: { id: "t2", status: "queued", logLines: [] } as never });
    renderPanel();
    await openCreate();
    const dialog = () => within(screen.getByRole("dialog", { name: "Create Backup" }));
    expect(await screen.findByRole("switch", { name: "Use Saved Passphrase" })).toBeChecked();
    expect(screen.queryByLabelText(/^Passphrase$/)).toBeNull();
    const diagnostics = dialog().getByRole("switch", { name: "Include Diagnostic Logs" });
    expect(diagnostics).not.toBeChecked();
    fireEvent.click(diagnostics);
    fireEvent.click(screen.getByLabelText("Create the system backup"));
    await waitFor(() => expect(backupsApi.createSystemWithSavedPassphrase).toHaveBeenCalledWith(true));
    expect(backupsApi.createSystem).not.toHaveBeenCalled();

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Unticking it brings back the typed fields.
    await openCreate();
    expect(dialog().getByRole("switch", { name: "Include Diagnostic Logs" })).not.toBeChecked();
    fireEvent.click(await screen.findByRole("switch", { name: "Use Saved Passphrase" }));
    expect(await screen.findByLabelText(/^Passphrase$/)).toBeTruthy();
  });

  it("keeps the passphrase fields masked", async () => {
    renderPanel();
    const { passphrase, confirm } = await fillPassphrases(PASSPHRASE, PASSPHRASE);
    expect(passphrase.getAttribute("type")).toBe("password");
    expect(confirm.getAttribute("type")).toBe("password");
  });

  it("will not create until both fields are filled", async () => {
    renderPanel();
    await openCreate();
    const button = await screen.findByLabelText("Create the system backup");
    expect(button).toBeDisabled();
    const passphrase = await screen.findByLabelText(/^Passphrase$/);
    const confirm = await screen.findByLabelText(/Confirm Passphrase/);
    fireEvent.change(passphrase, { target: { value: PASSPHRASE } });
    fireEvent.change(confirm, { target: { value: PASSPHRASE } });
    expect(button).not.toBeDisabled();
  });

  it("refuses a mismatch without calling the API", async () => {
    renderPanel();
    await fillPassphrases(PASSPHRASE, "something-else-entirely");
    fireEvent.click(await screen.findByLabelText("Create the system backup"));
    await waitFor(() => expect(screen.getByText(/do not match/i)).toBeTruthy());
    expect(backupsApi.createSystem).not.toHaveBeenCalled();
  });

  it("refuses a degenerate passphrase without calling the API", async () => {
    renderPanel();
    await fillPassphrases("aaaaaaaaaaaaaa", "aaaaaaaaaaaaaa");
    fireEvent.click(await screen.findByLabelText("Create the system backup"));
    await waitFor(() => expect(screen.getByText(/at least 5 different characters/i)).toBeTruthy());
    expect(backupsApi.createSystem).not.toHaveBeenCalled();
  });

  it("refuses a short passphrase without calling the API", async () => {
    renderPanel();
    await fillPassphrases("short", "short");
    fireEvent.click(await screen.findByLabelText("Create the system backup"));
    await waitFor(() => expect(screen.getByText(/at least 12 characters/i)).toBeTruthy());
    expect(backupsApi.createSystem).not.toHaveBeenCalled();
  });

  it("sends the passphrase and then clears both fields", async () => {
    renderPanel();
    const { passphrase, confirm } = await fillPassphrases(PASSPHRASE, PASSPHRASE);
    fireEvent.click(await screen.findByLabelText("Create the system backup"));
    await waitFor(() => expect(backupsApi.createSystem).toHaveBeenCalledWith(PASSPHRASE, false));
    // Never leave a passphrase sitting in the DOM.
    await waitFor(() => expect((passphrase as HTMLInputElement).value).toBe(""));
    expect((confirm as HTMLInputElement).value).toBe("");
  });

  it("clears the fields on failure too", async () => {
    vi.mocked(backupsApi.createSystem).mockRejectedValue(new Error("gpg exploded"));
    renderPanel();
    const { passphrase, confirm } = await fillPassphrases(PASSPHRASE, PASSPHRASE);
    fireEvent.click(await screen.findByLabelText("Create the system backup"));
    await waitFor(() => expect((passphrase as HTMLInputElement).value).toBe(""));
    expect((confirm as HTMLInputElement).value).toBe("");
  });

  it("lists existing archives with a download link", async () => {
    vi.mocked(backupsApi.listSystem).mockResolvedValue({
      rows: [{
        name: ARCHIVE, createdAt: "2026-08-30T12:00:00-04:00", origin: "manual",
        encryption: "aes-256-ocb-gpg-aead", serverTitle: "Kovalt", battlegroupId: "sh-abc-def",
        type: "Manual Backup", source: "Local",
        hasSidecar: true, includesAuditLog: false, sizeBytes: 2048, size: "2 KB"
      }]
    });
    renderPanel();
    const link = await rowAction(/^Download/);
    expect(link.getAttribute("href")).toBe(`/api/backups/system/${encodeURIComponent(ARCHIVE)}/download`);
  });
});

describe("deleting system backups", () => {
  // Sibling describe, so the other block's beforeEach does not run here --
  // clear and stub everything this one needs rather than inheriting state.
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(backupsApi.list).mockResolvedValue({ stdout: "", currentBattlegroupId: "sh-1", rows: [] });
    vi.mocked(backupsApi.autoStatus).mockResolvedValue({ stdout: "", status: { enabled: false } });
    vi.mocked(backupsApi.listSystem).mockResolvedValue({ rows: [{
        name: ARCHIVE, createdAt: "2026-08-30T12:00:00-04:00", origin: "manual",
        encryption: "aes-256-ocb-gpg-aead", serverTitle: "Kovalt", battlegroupId: "sh-abc-def",
        type: "Manual Backup", source: "Local",
        hasSidecar: true, includesAuditLog: false, sizeBytes: 2048, size: "2 KB"
    }] });
    vi.mocked(backupsApi.deleteSystem).mockResolvedValue({ task: { id: "d1", status: "queued" } as never });
    vi.mocked(backupsApi.deleteSystemAll).mockResolvedValue({ task: { id: "d2", status: "queued" } as never });
    vi.mocked(backupsApi.deleteSystemSelected).mockResolvedValue({ task: { id: "d3", status: "queued" } as never });
  });

  it("deletes a single archive after confirmation", async () => {
    renderPanel();
    fireEvent.click(await rowAction(/^Delete Backup/));
    await waitFor(() => expect(backupsApi.deleteSystem).toHaveBeenCalledWith(ARCHIVE));
  });

  it("does not delete when the confirmation is declined", async () => {
    renderPanel({ confirmAction: vi.fn(async () => false) });
    fireEvent.click(await rowAction(/^Delete Backup/));
    await waitFor(() => expect(screen.getByRole("button", { name: `System backup ${ARCHIVE}` })).toBeTruthy());
    expect(backupsApi.deleteSystem).not.toHaveBeenCalled();
  });

  it("enables Delete Selected only once something is selected", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Select Several", pressed: false }));
    const button = screen.getByRole("button", { name: "Delete Selected" });
    expect(button).toBeDisabled();
    fireEvent.click(await screen.findByLabelText(`Select system backup ${ARCHIVE}`));
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    await waitFor(() => expect(backupsApi.deleteSystemSelected).toHaveBeenCalledWith([ARCHIVE]));
  });

  it("deletes them all", async () => {
    renderPanel();
    await screen.findByRole("button", { name: `System backup ${ARCHIVE}` });
    fireEvent.click(await more(/^Delete All System Backups/));
    await waitFor(() => expect(backupsApi.deleteSystemAll).toHaveBeenCalled());
  });
});

describe("restoring a system backup", () => {
  // Sibling describe: stub everything it needs rather than inheriting state.
  const ROW = {
    name: ARCHIVE, createdAt: "2026-08-30T12:00:00-04:00", origin: "manual",
    encryption: "aes-256-ocb-gpg-aead", serverTitle: "Kovalt", battlegroupId: "sh-abc-def",
    type: "Manual Backup", source: "Local", hasSidecar: true, includesAuditLog: false, sizeBytes: 2048, size: "2 KB"
  };
  const RESTORE_PASSPHRASE = "correct-horse-battery-staple";

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(backupsApi.list).mockResolvedValue({ stdout: "", currentBattlegroupId: "sh-1", rows: [] });
    vi.mocked(backupsApi.autoStatus).mockResolvedValue({ stdout: "", status: { enabled: false } });
    vi.mocked(backupsApi.listSystem).mockResolvedValue({ rows: [ROW] });
    vi.mocked(backupsApi.restoreSystem).mockResolvedValue(
      { task: { id: "r1", status: "queued", logLines: [{ line: "Dry run: nothing was changed" }] } } as never
    );
  });

  async function openRestore() {
    await openRow();
    return screen.findByLabelText("Restore passphrase");
  }

  async function preview(passphrase = RESTORE_PASSPHRASE, overrides: Parameters<typeof renderPanel>[0] = {}) {
    renderPanel(overrides);
    const field = await openRestore();
    fireEvent.change(field, { target: { value: passphrase } });
    fireEvent.click(await screen.findByText("Preview Restore"));
    return field;
  }

  it("previews without applying, so a first click can never replace the host", async () => {
    await preview();
    await waitFor(() => expect(backupsApi.restoreSystem).toHaveBeenCalledWith(ARCHIVE, {
      passphrase: RESTORE_PASSPHRASE, apply: false
    }));
  });

  it("keeps Apply disabled until a preview has succeeded", async () => {
    renderPanel();
    const field = await openRestore();
    const applyButton = await screen.findByText("Apply Restore");
    expect(applyButton).toBeDisabled();
    fireEvent.change(field, { target: { value: RESTORE_PASSPHRASE } });
    // Still locked: a filled field is not proof the passphrase opens the archive.
    expect(applyButton).toBeDisabled();
    fireEvent.click(await screen.findByText("Preview Restore"));
    await waitFor(() => expect(applyButton).not.toBeDisabled());
  });

  it("re-locks Apply when the passphrase is edited after a preview", async () => {
    const field = await preview();
    const applyButton = await screen.findByText("Apply Restore");
    await waitFor(() => expect(applyButton).not.toBeDisabled());
    // Otherwise apply would run under a passphrase the preview never proved.
    fireEvent.change(field, { target: { value: `${RESTORE_PASSPHRASE}x` } });
    expect(applyButton).toBeDisabled();
  });

  it("leaves Apply locked when the preview fails", async () => {
    vi.mocked(backupsApi.restoreSystem).mockRejectedValue(new Error("could not be decrypted"));
    await preview("wrong-passphrase-here");
    await waitFor(() => expect(screen.getByText(/could not be decrypted/i)).toBeTruthy());
    expect(await screen.findByText("Apply Restore")).toBeDisabled();
  });

  it("brings the preview result into view and focuses it once it is readable", async () => {
    // jsdom implements neither, so they are installed as spies rather than
    // stubbed out -- which is also the only way to observe the call.
    const scrollIntoView = vi.fn();
    const focus = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const originalFocus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = focus;
    try {
      await preview();
      await screen.findByText(/Preview Only - Nothing Changed/);
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
      // nearest, so a card already on screen does not make the page jump.
      expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    } finally {
      HTMLElement.prototype.focus = originalFocus;
      delete (Element.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("adopts the archive's identity when this host has none", async () => {
    // A fresh host receiving a migration has no Battlegroup ID, so the two do
    // not "differ" and no dialog is shown -- but keep-current is refused by
    // import_db, which cannot verify continuity against an ID that is absent.
    vi.mocked(backupsApi.list).mockResolvedValue({ stdout: "", currentBattlegroupId: "Unknown", rows: [] });
    const field = await preview();
    await waitFor(async () => expect(await screen.findByText("Apply Restore")).not.toBeDisabled());
    fireEvent.click(await screen.findByText("Apply Restore"));
    await waitFor(() => expect(backupsApi.restoreSystem).toHaveBeenCalledWith(ARCHIVE, expect.objectContaining({
      apply: true,
      identityMode: "adopt-backup"
    })));
    expect(field).toBeTruthy();
  });

  it("counts down to a console restart after a restore applies", async () => {
    // The Console reads .env at startup, so after a restore it is running the
    // configuration the restore just replaced.
    const field = await preview();
    await waitFor(async () => expect(await screen.findByText("Apply Restore")).not.toBeDisabled());
    fireEvent.click(await screen.findByText("Apply Restore"));
    await waitFor(() => expect(screen.getByText(/Restarting The Console In 5s/i)).toBeTruthy());
    expect(screen.getByText(/sign in again/i)).toBeTruthy();
    expect(field).toBeTruthy();
  });

  it("lets the restart be cancelled before it fires", async () => {
    await preview();
    await waitFor(async () => expect(await screen.findByText("Apply Restore")).not.toBeDisabled());
    fireEvent.click(await screen.findByText("Apply Restore"));
    const cancel = await screen.findByLabelText("Cancel the console restart");
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByText(/Restarting The Console/i)).toBeNull());
  });

  it("does not arm the restart when the restore failed", async () => {
    // Nothing was replaced, so the running configuration is still correct.
    renderPanel({ waitForTask: vi.fn(async (task) => ({ ...task, status: "failed", errorMessage: "failed with exit 1" })) as never });
    const field = await openRestore();
    fireEvent.change(field, { target: { value: RESTORE_PASSPHRASE } });
    fireEvent.click(await screen.findByText("Preview Restore"));
    await waitFor(() => expect(screen.getByText(/failed with exit 1/i)).toBeTruthy());
    expect(screen.queryByText(/Restarting The Console/i)).toBeNull();
  });

  it("keeps the preview card on screen instead of letting it fade itself out", async () => {
    await preview();
    await screen.findByText(/Preview Only - Nothing Changed/);
    // .backup-result.result-ok animates to opacity 0 after 5s. A preview that
    // erases itself takes the replace list with it.
    const card = document.querySelector("section.backup-result");
    expect(card?.classList.contains("result-persistent")).toBe(true);
  });

  it("keeps a failed preview card on screen too, so the reason stays readable", async () => {
    vi.mocked(backupsApi.restoreSystem).mockRejectedValue(new Error("could not be decrypted"));
    await preview("wrong-passphrase-here");
    await waitFor(() => expect(screen.getByText(/could not be decrypted/i)).toBeTruthy());
    const card = document.querySelector("section.backup-result");
    expect(card?.classList.contains("result-persistent")).toBe(true);
  });

  it("offers Install Game Files when a restore failed for want of them", async () => {
    // The restore cannot proceed until the images exist, and the page that
    // installs them is a different tab. The failure itself should carry the fix.
    const onInstallGameFiles = vi.fn();
    vi.mocked(backupsApi.restoreSystem).mockResolvedValue(
      { task: { id: "r7", status: "queued", logLines: [
        { line: "Restoring database..." },
        { line: "DUNE_GAME_ASSETS_MISSING" },
        { line: "Cannot start Postgres: the Funcom database image is not installed on this host." }
      ] } } as never
    );
    renderPanel({
      onInstallGameFiles,
      waitForTask: vi.fn(async (task) => ({ ...task, status: "failed", errorMessage: "failed with exit 1" })) as never
    });
    const field = await openRestore();
    fireEvent.change(field, { target: { value: RESTORE_PASSPHRASE } });
    fireEvent.click(await screen.findByText("Preview Restore"));

    const button = await screen.findByText("Install Game Files");
    fireEvent.click(button);
    expect(onInstallGameFiles).toHaveBeenCalled();
  });

  it("does not offer it for an unrelated restore failure", async () => {
    const onInstallGameFiles = vi.fn();
    vi.mocked(backupsApi.restoreSystem).mockResolvedValue(
      { task: { id: "r8", status: "queued", logLines: [
        { line: "The archive could not be decrypted: wrong passphrase." }
      ] } } as never
    );
    renderPanel({
      onInstallGameFiles,
      waitForTask: vi.fn(async (task) => ({ ...task, status: "failed", errorMessage: "failed with exit 1" })) as never
    });
    const field = await openRestore();
    fireEvent.change(field, { target: { value: RESTORE_PASSPHRASE } });
    fireEvent.click(await screen.findByText("Preview Restore"));

    await waitFor(() => expect(screen.getByText(/failed with exit 1/i)).toBeTruthy());
    expect(screen.queryByText("Install Game Files")).toBeNull();
    expect(onInstallGameFiles).not.toHaveBeenCalled();
  });

  it("shows a failed restore's log, where the actual reason is", async () => {
    // The card's own message is only the exit line. "dune-postgres is not
    // running", and the fact that nothing was changed, live in the log --
    // which is useless behind a display:none debug gate.
    vi.mocked(backupsApi.restoreSystem).mockResolvedValue(
      { task: { id: "r9", status: "queued", logLines: [
        { line: "Restoring database..." },
        { line: "dune-postgres is not running." },
        { line: "Database restore failed (exit 1). Configuration and secrets were NOT changed." }
      ] } } as never
    );
    renderPanel({ waitForTask: vi.fn(async (task) => ({ ...task, status: "failed", errorMessage: "dune db restore-system ... failed with exit 1" })) as never });
    const field = await openRestore();
    fireEvent.change(field, { target: { value: RESTORE_PASSPHRASE } });
    fireEvent.click(await screen.findByText("Preview Restore"));

    const details = await waitFor(() => {
      const found = document.querySelector("details.technical-details");
      if (!found) throw new Error("no details element");
      return found as HTMLDetailsElement;
    });
    expect(details.open).toBe(true);
    expect(getComputedStyle(details).display).not.toBe("none");
    expect(details.textContent).toContain("dune-postgres is not running.");
    expect(details.textContent).toContain("were NOT changed");
  });

  it("opens the technical details on a successful preview, since its message promises the replace list is shown below", async () => {
    await preview();
    await screen.findByText(/Preview Only - Nothing Changed/);
    // TechnicalDetails renders a native <details>, collapsed by default -- a
    // preview result must override that or "Review what it would replace
    // below" points at content the operator cannot see without an extra click.
    const detailsElement = document.querySelector("details.technical-details");
    expect(detailsElement).not.toBeNull();
    expect((detailsElement as HTMLDetailsElement).open).toBe(true);
    expect(within(detailsElement as HTMLElement).getByText("Dry run: nothing was changed")).toBeTruthy();
    // Present in the DOM is not the same as on screen: styles.css hides every
    // .technical-details outside body.debug, so this needs the real
    // stylesheet's computed value, not just the element.
    expect(getComputedStyle(detailsElement as HTMLElement).display).not.toBe("none");
  });

  it("applies only after confirmation, carrying the identity choice", async () => {
    await preview();
    await waitFor(() => expect(screen.getByText("Apply Restore")).not.toBeDisabled());
    fireEvent.click(screen.getByText("Apply Restore"));
    // ROW.includesAuditLog is false, so chooseAuditLogAction is never asked and
    // auditLogMode carries its unused default -- restore_system() ignores it
    // entirely when the archive has no audit log to make a choice about.
    await waitFor(() => expect(backupsApi.restoreSystem).toHaveBeenLastCalledWith(ARCHIVE, {
      passphrase: RESTORE_PASSPHRASE, apply: true, identityMode: "keep-current", auditLogMode: "keep-current"
    }));
  });

  it("asks about the audit log only when the sidecar says the archive carries one", async () => {
    const chooseAuditLogAction = vi.fn(async () => "adopt-backup" as const);
    await preview(RESTORE_PASSPHRASE, { chooseAuditLogAction });
    await waitFor(() => expect(screen.getByText("Apply Restore")).not.toBeDisabled());
    fireEvent.click(screen.getByText("Apply Restore"));
    // The default fixture row has includesAuditLog: false, so nothing should
    // have been asked -- this is the negative half of the pairing below.
    await waitFor(() => expect(backupsApi.restoreSystem).toHaveBeenCalledWith(ARCHIVE, expect.objectContaining({ apply: true })));
    expect(chooseAuditLogAction).not.toHaveBeenCalled();
  });

  it("carries the audit-log choice through when the archive includes one", async () => {
    vi.mocked(backupsApi.listSystem).mockResolvedValue({ rows: [{ ...ROW, includesAuditLog: true }] });
    const chooseAuditLogAction = vi.fn(async () => "adopt-backup" as const);
    await preview(RESTORE_PASSPHRASE, { chooseAuditLogAction });
    await waitFor(() => expect(screen.getByText("Apply Restore")).not.toBeDisabled());
    fireEvent.click(screen.getByText("Apply Restore"));
    await waitFor(() => expect(chooseAuditLogAction).toHaveBeenCalledWith({ backup: ARCHIVE }));
    await waitFor(() => expect(backupsApi.restoreSystem).toHaveBeenLastCalledWith(ARCHIVE, {
      passphrase: RESTORE_PASSPHRASE, apply: true, identityMode: "keep-current", auditLogMode: "adopt-backup"
    }));
  });

  it("cancels the whole restore if the audit-log choice is cancelled", async () => {
    vi.mocked(backupsApi.listSystem).mockResolvedValue({ rows: [{ ...ROW, includesAuditLog: true }] });
    const chooseAuditLogAction = vi.fn(async () => "cancel" as const);
    await preview(RESTORE_PASSPHRASE, { chooseAuditLogAction });
    await waitFor(() => expect(screen.getByText("Apply Restore")).not.toBeDisabled());
    fireEvent.click(screen.getByText("Apply Restore"));
    await waitFor(() => expect(chooseAuditLogAction).toHaveBeenCalled());
    expect(backupsApi.restoreSystem).not.toHaveBeenCalledWith(ARCHIVE, expect.objectContaining({ apply: true }));
  });

  it("does not apply when the confirmation is declined", async () => {
    renderPanel({ confirmAction: vi.fn(async () => false) });
    const field = await openRestore();
    fireEvent.change(field, { target: { value: RESTORE_PASSPHRASE } });
    fireEvent.click(await screen.findByText("Preview Restore"));
    await waitFor(() => expect(screen.getByText("Apply Restore")).not.toBeDisabled());
    fireEvent.click(screen.getByText("Apply Restore"));
    // The preview call is allowed; the destructive one must not happen.
    await waitFor(() => expect(screen.getByLabelText("Restore passphrase")).toBeTruthy());
    expect(vi.mocked(backupsApi.restoreSystem).mock.calls.every(([, body]) => body.apply === false)).toBe(true);
  });

  it("says the services are stopped and need starting once the restore succeeds", async () => {
    await preview();
    await waitFor(() => expect(screen.getByText("Apply Restore")).not.toBeDisabled());
    fireEvent.click(screen.getByText("Apply Restore"));
    // The database is restored but the running stack still holds the old
    // configuration -- saying so is the whole point of the card.
    await waitFor(() => expect(screen.getByText(/start them from Server Controls/i)).toBeTruthy());
  });

  it("clears the passphrase from the DOM once the restore finishes", async () => {
    await preview();
    await waitFor(() => expect(screen.getByText("Apply Restore")).not.toBeDisabled());
    fireEvent.click(screen.getByText("Apply Restore"));
    await waitFor(() => expect(screen.queryByLabelText("Restore passphrase")).toBeNull());
  });
});

describe("importing a system backup", () => {
  const ROW = {
    name: ARCHIVE, createdAt: "2026-08-30T12:00:00-04:00", origin: "manual",
    encryption: "aes-256-ocb-gpg-aead", serverTitle: "Kovalt", battlegroupId: "sh-abc-def",
    type: "Manual Backup", source: "Local", hasSidecar: true, includesAuditLog: false, sizeBytes: 2048, size: "2 KB"
  };
  let sent: { url: string; body: unknown; headers: Record<string, string>; withCredentials: boolean }[] = [];
  let responses: { status: number; body: unknown }[] = [];

  class FakeXhr {
    url = "";
    headers: Record<string, string> = {};
    withCredentials = false;
    status = 0;
    responseText = "";
    upload = { onprogress: null as ((event: unknown) => void) | null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    open(_method: string, url: string) { this.url = url; }
    setRequestHeader(name: string, value: string) { this.headers[name] = value; }
    send(body: unknown) {
      sent.push({ url: this.url, body, headers: this.headers, withCredentials: this.withCredentials });
      const next = responses.shift() || { status: 200, body: { ok: true, backup: ARCHIVE } };
      this.status = next.status;
      this.responseText = JSON.stringify(next.body);
      this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 });
      this.onload?.();
    }
  }

  beforeEach(() => {
    vi.clearAllMocks();
    sent = [];
    responses = [];
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    vi.mocked(backupsApi.list).mockResolvedValue({ stdout: "", currentBattlegroupId: "sh-1", rows: [] });
    vi.mocked(backupsApi.autoStatus).mockResolvedValue({ stdout: "", status: { enabled: false } });
    vi.mocked(backupsApi.listSystem).mockResolvedValue({ rows: [ROW] });
  });

  async function chooseFile(...names: string[]) {
    fireEvent.click(await screen.findByRole("button", { name: "Import Backup File" }));
    add(...(names.length ? names : ["dune-system-20260830-120000-4711-9931.tar.gz.enc.tar"]));
  }
  function add(...names: string[]) {
    const input = screen.getByLabelText("Backup Files");
    Object.defineProperty(input, "files", { value: names.map((name) => new File(["payload"], name)), configurable: true });
    fireEvent.change(input);
  }
  const importButton = () => within(screen.getByRole("dialog", { name: "Import Backup" })).getByRole("button", { name: "Import" });

  it("will not upload until a file is chosen", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Import Backup File" }));
    expect(importButton()).toBeDisabled();
    add("dune-system.tar");
    expect(importButton()).toBeEnabled();
  });

  it("imports a database backup only together with its metadata file", async () => {
    vi.mocked(backupsApi.importExternal).mockResolvedValue({ ok: true, rows: [] } as never);
    renderPanel();
    await chooseFile("world.backup");
    expect(importButton()).toBeDisabled();
    expect(screen.getByText(/matching .backup.yaml/)).toBeVisible();
    add("world.backup.yaml");
    fireEvent.click(importButton());
    await waitFor(() => expect(backupsApi.importExternal).toHaveBeenCalled());
    const form = vi.mocked(backupsApi.importExternal).mock.calls[0][0] as FormData;
    expect([(form.get("backup") as File).name, (form.get("metadata") as File).name]).toEqual(["world.backup", "world.backup.yaml"]);
    expect(sent).toHaveLength(0);
  });

  it("reports the import on the System tab and clears the chosen file", async () => {
    responses = [{ status: 200, body: { ok: true, backup: ARCHIVE, hadSidecar: true } }];
    renderPanel();
    await chooseFile();
    fireEvent.click(importButton());
    await waitFor(() => expect(system().getByText(/Stored as/)).toBeTruthy());
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Import Backup File" }));
    expect(importButton()).toBeDisabled();
  });

  it("uploads the file and reports where it was stored", async () => {
    responses = [{ status: 200, body: { ok: true, backup: ARCHIVE, hadSidecar: true } }];
    renderPanel();
    await chooseFile();
    fireEvent.click(importButton());
    await waitFor(() => expect(sent.length).toBe(1));
    expect(sent[0].url).toContain("filename=");
    await waitFor(() => expect(screen.getByText(/Stored as/)).toBeTruthy());
  });

  it("says so when no sidecar came with the archive", async () => {
    responses = [{ status: 200, body: { ok: true, backup: ARCHIVE, hadSidecar: false } }];
    renderPanel();
    await chooseFile();
    fireEvent.click(importButton());
    // Otherwise the Unknown columns look like a bug rather than a consequence.
    await waitFor(() => expect(screen.getByText(/read Unknown/)).toBeTruthy());
  });

  it("asks before overwriting, and resends the answer", async () => {
    responses = [
      { status: 409, body: { error: "exists", conflict: ARCHIVE } },
      { status: 200, body: { ok: true, backup: "dune-system-20260901-000000-1-2.tar.gz.enc", renamedFrom: ARCHIVE } }
    ];
    renderPanel();
    await chooseFile();
    fireEvent.click(importButton());
    await waitFor(() => expect(sent.length).toBe(2));
    // The server refuses to guess; the second request carries the operator's answer.
    expect(sent[0].url).not.toContain("onConflict");
    expect(sent[1].url).toContain("onConflict=rename");
    await waitFor(() => expect(screen.getByText(/to avoid overwriting/)).toBeTruthy());
  });

  it("sends nothing more when the conflict prompt is cancelled", async () => {
    responses = [{ status: 409, body: { error: "exists", conflict: ARCHIVE } }];
    renderPanel({ chooseImportConflict: vi.fn(async () => "cancel" as const) });
    await chooseFile();
    fireEvent.click(importButton());
    await waitFor(() => expect(sent.length).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent.length).toBe(1);
  });

  it("sends the CSRF header and cookies, like every other mutating request", async () => {
    // The first version built an XHR in this panel and sent neither, so the
    // server rejected the upload as an expired login. Going through the shared
    // client is what fixes it, and this is the assertion that would have caught
    // it without a live host.
    setCsrfToken("token-abc");
    responses = [{ status: 200, body: { ok: true, backup: ARCHIVE, hadSidecar: true } }];
    renderPanel();
    await chooseFile();
    fireEvent.click(importButton());
    await waitFor(() => expect(sent.length).toBe(1));
    assert_eq(sent[0].headers["x-csrf-token"], "token-abc");
    assert_eq(sent[0].withCredentials, true);
  });

  it("surfaces a rejection from the server", async () => {
    responses = [{ status: 400, body: { error: "That file is not an OpenPGP message." } }];
    renderPanel();
    await chooseFile("notes.zip");
    fireEvent.click(importButton());
    await waitFor(() => expect(screen.getByText(/not an OpenPGP message/)).toBeTruthy());
  });
});

it("keeps schedule edits while automatic backups are off and sends them with the switch", async () => {
  vi.mocked(backupsApi.list).mockResolvedValue({ rows: [] } as never);
  vi.mocked(backupsApi.autoStatus).mockResolvedValue({ status: { enabled: false, backupTime: "05:00", intervalHours: 24, retentionDays: 0 } } as never);
  vi.mocked(backupsApi.saveAuto).mockClear().mockResolvedValue({ task: { id: "t", status: "succeeded" } } as never);
  renderPanel({}, "funcom");
  const time = () => screen.getAllByLabelText("First Backup")[0] as HTMLInputElement;
  const toggle = () => screen.getByRole("switch", { name: "Automatic Backups" });
  await waitFor(() => expect(toggle()).toBeEnabled());
  fireEvent.change(time(), { target: { value: "03:00" } });
  fireEvent.blur(time());
  expect(backupsApi.saveAuto).not.toHaveBeenCalled();
  expect(time().value).toBe("03:00");
  fireEvent.click(toggle());
  await waitFor(() => expect(backupsApi.saveAuto).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, time: "03:00" })));
});

describe("automatic database backup safeguards", () => {
  const toggle = () => screen.getByRole("switch", { name: "Automatic Backups" });
  const status = { enabled: true, backupTime: "05:00", intervalHours: 24, retentionDays: 30 };
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(backupsApi.list).mockResolvedValue({ rows: [] } as never);
    vi.mocked(backupsApi.listSystem).mockResolvedValue({ rows: [] });
    vi.mocked(backupsApi.autoStatus).mockResolvedValue({ status } as never);
    vi.mocked(backupsApi.saveAuto).mockResolvedValue({ task: { id: "t", status: "succeeded" } } as never);
    vi.mocked(backupsApi.systemAutoStatus).mockResolvedValue({ status: { ok: true, enabled: false } });
  });

  it("rejects blank retention without turning it into no limit and still allows disable", async () => {
    renderPanel({}, "funcom");
    await waitFor(() => expect(toggle()).toBeChecked());
    fireEvent.change(screen.getByLabelText("Keep For"), { target: { value: "custom" } });
    const keep = screen.getByRole("spinbutton", { name: "Keep For" });
    fireEvent.change(keep, { target: { value: "" } });
    fireEvent.blur(keep);
    expect(await screen.findByText(/whole number from 0 to 3650/)).toBeVisible();
    expect(backupsApi.saveAuto).not.toHaveBeenCalled();
    fireEvent.click(toggle());
    await waitFor(() => expect(backupsApi.saveAuto).toHaveBeenCalledWith(expect.objectContaining({ enabled: false, retentionDays: 30 })));
  });

  it("asks before shortening retention and restores the previous policy on cancel", async () => {
    const confirmAction = vi.fn(async () => false);
    renderPanel({ confirmAction }, "funcom");
    await waitFor(() => expect(toggle()).toBeChecked());
    const keep = screen.getByLabelText("Keep For");
    fireEvent.change(keep, { target: { value: "3" } });
    expect(confirmAction).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ danger: true }));
    await waitFor(() => expect(keep).toHaveValue("30"));
    expect(backupsApi.saveAuto).not.toHaveBeenCalled();
  });

  it("refreshes untouched fields and preserves pending edits while off", async () => {
    vi.mocked(backupsApi.autoStatus).mockResolvedValue({ status: { ...status, enabled: false } } as never);
    renderPanel({}, "funcom");
    await waitFor(() => expect(toggle()).toBeEnabled());
    const time = screen.getAllByLabelText("First Backup")[0];
    fireEvent.change(time, { target: { value: "03:00" } });
    fireEvent.blur(time);
    vi.mocked(backupsApi.autoStatus).mockResolvedValue({ status: { ...status, enabled: false, intervalHours: 6 } } as never);
    fireEvent.click(await screen.findByRole("button", { name: "Refresh List" }));
    await waitFor(() => expect(screen.getAllByLabelText("Repeat")[0]).toHaveValue("6"));
    expect(time).toHaveValue("03:00");
    expect(backupsApi.saveAuto).not.toHaveBeenCalled();
  });

  it("requires confirmation for all-day and bulk removal and honors cancellation", async () => {
    const confirmAction = vi.fn(async () => false);
    vi.mocked(backupsApi.list).mockResolvedValue({ rows: [{ name: "weekly.backup", size: "2 MB", created: "Unknown" }] } as never);
    renderPanel({ confirmAction }, "funcom");
    await screen.findByText("weekly.backup");
    fireEvent.click(await more(/Delete All Database Backups/));
    expect(confirmAction).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ danger: true }));
    fireEvent.click(await screen.findByRole("button", { name: "Select Several", pressed: false }));
    fireEvent.click(screen.getByLabelText("Select backup weekly.backup"));
    fireEvent.click(screen.getByRole("button", { name: "Delete Selected" }));
    expect(confirmAction).toHaveBeenCalledTimes(2);
    expect(backupsApi.deleteSelected).not.toHaveBeenCalled();
    expect(backupsApi.deleteAll).not.toHaveBeenCalled();
  });
});
