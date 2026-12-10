import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { backupsApi } from "../../api/backups";
import { BackupsPanel } from "./BackupsPanel";
import { setConsoleAccess } from "../../lib/consoleAccess";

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


function renderPanel() {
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
  />);
}

// The import writes players and bases into the live database, so its routes are
// owner-only. A role without the action must not be shown a form that can only
// answer 403.
describe("server transfer import gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(backupsApi.list).mockResolvedValue({ stdout: "", currentBattlegroupId: "sh-1", rows: [] });
    vi.mocked(backupsApi.autoStatus).mockResolvedValue({ stdout: "", status: { enabled: false } });
    vi.mocked(backupsApi.listSystem).mockResolvedValue({ rows: [] });
    vi.mocked(backupsApi.systemAutoStatus).mockResolvedValue({ status: { ok: true, enabled: false, passphraseSaved: false, automaticCount: 0, automaticBytes: 0 } });
  });

  it("does not render the import form for a role that lacks backups:import-transfer", async () => {
    setConsoleAccess("ready", { username: "admin", displayName: "Admin", tier: "admin" }, ["backups:read", "backups:create"]);
    renderPanel();
    await screen.findByText("System Backups (Encrypted)");
    expect(screen.queryByRole("heading", { name: "Server Transfer Import", hidden: true })).toBeNull();
    expect(screen.queryByRole("button", { name: "Analyze Source Server", hidden: true })).toBeNull();
  });

  it("renders the import form for a role that holds backups:import-transfer", async () => {
    setConsoleAccess("ready", { username: "owner", displayName: "Owner", tier: "owner" }, ["backups:read", "backups:import-transfer"]);
    renderPanel();
    expect(await screen.findByRole("heading", { name: "Server Transfer Import", hidden: true })).toBeTruthy();
  });
});
