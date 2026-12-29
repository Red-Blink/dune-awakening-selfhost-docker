import { useScheduleDraft, wholeNumber } from "./useScheduleDraft";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { backupIdentityDiffers, backupsApi, defaultBackupIdentityMode, formatSavedAt } from "../../api/backups";
import type { SystemImportConflict } from "../../api/backups";
import { apiUpload } from "../../api/client";
import { serverApi } from "../../api/server";
import type { SystemAutoStatus, SystemBackupRow } from "../../api/backups";
import type { Task } from "../../api/setup";
import { StatusPill, TechnicalDetails } from "../../components/common/DisplayPrimitives";
import { formatUiSentence } from "../../lib/display";
import { conciseTaskError, funcomTokenMismatchDetected } from "../../lib/taskDisplay";
import { gameAssetsMissingInText } from "../updates/updateUtils";
import { SystemBackupScheduleCard } from "./SystemBackupScheduleCard";
import { Archive, ArrowRight, CalendarDays, Clock, Database, Download, FileUp, History, Info, ListChecks, Lock, Plus, RefreshCw, Trash2, Truck } from "lucide-react";
import { SettingSwitch } from "../../components/common/SettingSwitch";
import { Actions, Dialog, Facts, FloatingBar, PageHead, Setting, toast } from "../../spatial";
import { PresetNumber } from "../../components/common/PresetNumber";
import { BackupList } from "./BackupList";
import { ImportButton, ImportDrop, NO_FILES, type ImportFiles } from "./BackupImport";
import { backupSource, momentLabel, type BackupEntry } from "./backupDays";
import { useSkinConfig } from "../../skins/useSkinConfig";
import "./spatial.css";
import { ServerTransferImport } from "./ServerTransferImport";
import { ServerTransferGuide } from "./ServerTransferGuide";
import { PageTabBar, type PageTab } from "../../components/common/PageTabs";
import { LayoutWidget, LayoutZone } from "../../skins/LayoutZone";

type BackupResult = { status: "running" | "succeeded" | "failed"; title: string; message?: string; details?: string; detailsOpen?: boolean; detailsTitle?: string; tone?: "danger" | "attention"; action?: { label: string; onClick: () => void } };
export type ConfirmAction = (message: string, options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean; details?: { label: string; value: string; tone?: "accent" | "success" | "danger" }[] }) => Promise<boolean>;
type BackupIdentityChoice = "adopt-backup" | "keep-current" | "cancel";
type AuditLogChoice = "adopt-backup" | "keep-current" | "cancel";
type CommandStatus = { status: string; reason?: string };

type BackupsPanelProps = {
  backupRestoreTask: Task | null;
  setBackupRestoreTask: (task: Task | null) => void;
  onError: (text: string) => void;
  confirmAction: ConfirmAction;
  chooseBackupIdentity: (meta: { backup: string; currentBattlegroupId: string; backupBattlegroupId: string }) => Promise<BackupIdentityChoice>;
  chooseAuditLogAction: (meta: { backup: string }) => Promise<AuditLogChoice>;
  onInstallGameFiles: () => void;
  chooseImportConflict: (existing: string) => Promise<SystemImportConflict | "cancel">;
  waitForTask: (task: Task) => Promise<Task>;
  waitForTaskWithUpdates: (task: Task, onUpdate: (task: Task) => void) => Promise<Task>;
  withTimeout: <T>(promise: Promise<T>, timeoutMs: number, message: string) => Promise<T>;
  toHourMinuteTime: (value: unknown) => string;
  sanitizeTimeInput: (value: string) => string;
  isValidHourMinuteTime: (value: string) => boolean;
  commandStatusSummary: (result: { stdout?: string; stderr?: string; exitCode?: number } | null) => CommandStatus;
  taskTechnicalDetails: (task: Task) => string;
  isTerminalTask: (status: string) => boolean;
};

type BackupsView = "funcom" | "system" | "transfer";
const BACKUPS_VIEWS: readonly BackupsView[] = ["funcom", "system", "transfer"];
const BACKUPS_VIEW_KEY = "dune-console.backups.view";
// The page tab design (components/common/PageTabs.tsx). The two groups are
// hidden, not unmounted, so they are switched here rather than by widget ids.
const BACKUPS_VIEW_TABS: PageTab[] = [
  { id: "funcom", label: "Database", icon: Database, widgets: [] },
  { id: "system", label: "System", icon: Lock, widgets: [] },
  { id: "transfer", label: "Server Transfer", icon: Truck, widgets: [] }
];

function asBackupsView(value: unknown): BackupsView {
  return BACKUPS_VIEWS.find((view) => view === value) ?? BACKUPS_VIEWS[0];
}

// A per-browser convenience only, so a blocked or empty storage just means
// starting on Database.
function readBackupsView(): BackupsView {
  try {
    return asBackupsView(localStorage.getItem(BACKUPS_VIEW_KEY));
  } catch {
    return "funcom";
  }
}

function storeBackupsView(view: BackupsView) {
  try {
    localStorage.setItem(BACKUPS_VIEW_KEY, view);
  } catch {
    // Not remembered; nothing else depends on it.
  }
}

function formatResultTitle(value: unknown, pending = false) {
  return formatUiSentence(value, pending);
}

function formatResultMessage(value: unknown) {
  return formatUiSentence(value, false);
}

export function BackupsPanel({ backupRestoreTask, setBackupRestoreTask, onError, confirmAction, chooseBackupIdentity, chooseAuditLogAction, onInstallGameFiles, chooseImportConflict, waitForTask, waitForTaskWithUpdates, withTimeout, toHourMinuteTime, sanitizeTimeInput, isValidHourMinuteTime, commandStatusSummary, taskTechnicalDetails, isTerminalTask }: BackupsPanelProps) {
  const [backupsView, setBackupsView] = useState<BackupsView>(readBackupsView);
  function chooseBackupsView(view: BackupsView) {
    setBackupsView(view);
    storeBackupsView(view);
  }
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [selectedBackups, setSelectedBackups] = useState<Set<string>>(new Set());
  const [currentBattlegroupId, setCurrentBattlegroupId] = useState("Unknown");
  const [backupsLoading, setBackupsLoading] = useState(true);
  const [autoBackup, setAutoBackup] = useState<{ stdout?: string; stderr?: string; exitCode?: number; status?: Record<string, unknown> } | null>(null);
  const [backupResult, setBackupResult] = useState<BackupResult | null>(null);
  const [autoResult, setAutoResult] = useState<BackupResult | null>(null);
  const [skin, layoutEditMode] = useSkinConfig();
  const [embedded, setEmbedded] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const [selecting, setSelecting] = useState(false);
  const [everyDay, setEveryDay] = useState(false);
  const [createKind, setCreateKind] = useState<"database" | "system">("database");
  const [importOpen, setImportOpen] = useState(false);
  const [importFiles, setImportFiles] = useState<ImportFiles>(NO_FILES);
  const [importResult, setImportResult] = useState<BackupResult | null>(null);
  const [systemRows, setSystemRows] = useState<SystemBackupRow[]>([]);
  const [systemResult, setSystemResult] = useState<BackupResult | null>(null);
  // Seconds left before the Console reloads itself after a restore, or null
  // when no reload is pending. The restored .env is only read at startup, so
  // without this the operator is looking at a console running the old
  // configuration with no indication of it.
  const [consoleReloadIn, setConsoleReloadIn] = useState<number | null>(null);
  const [consoleReloading, setConsoleReloading] = useState(false);
  const systemResultRef = useRef<HTMLElement | null>(null);
  const [systemPassphrase, setSystemPassphrase] = useState("");
  const [systemPassphraseConfirm, setSystemPassphraseConfirm] = useState("");
  const [systemSchedule, setSystemSchedule] = useState<SystemAutoStatus>({});
  const [useSavedPassphrase, setUseSavedPassphrase] = useState(true);
  const [includeDiagnosticLogs, setIncludeDiagnosticLogs] = useState(false);
  const [selectedSystemBackups, setSelectedSystemBackups] = useState<Set<string>>(new Set());
  // The restore passphrase has to survive from preview to apply, so it stays in
  // state between the two calls -- cleared as soon as either finishes, and
  // invalidated the moment it is edited so an apply can never run under a
  // passphrase the preview did not prove.
  const [createOpen, setCreateOpen] = useState(false);
  const [systemImportResult, setSystemImportResult] = useState<BackupResult | null>(null);
  const [importProgress, setImportProgress] = useState(-1);
  const [restoreTarget, setRestoreTarget] = useState<SystemBackupRow | null>(null);
  const [restorePassphrase, setRestorePassphrase] = useState("");
  const [restorePreviewed, setRestorePreviewed] = useState(false);
  const backupsRefreshRef = useRef<Promise<void> | null>(null);
  const completedRestoreTaskIdsRef = useRef(new Set<string>());
  const [busyAction, setBusyAction] = useState("");
  const autoStatus = autoBackup?.status || {};
  const autoEnabled = autoStatus.enabled === true;
  const stored = {
    time: toHourMinuteTime(autoStatus.backupTime || "05:00"),
    intervalHours: String(autoStatus.intervalHours || 24),
    retentionDays: String(autoStatus.retentionDays ?? 0)
  };
  const schedule = useScheduleDraft(stored);
  const { time: autoTime, intervalHours: autoIntervalHours, retentionDays: autoRetentionDays } = schedule.fields;
  const autoTimerValue = String(autoStatus.timer || "");
  const autoTimerActive = autoEnabled && /^(active|enabled)$/i.test(autoTimerValue);
  const autoProblem = commandStatusSummary(autoBackup).reason;
  const autoTimerLabel = autoProblem ? "Unavailable" : autoTimerActive ? "Active" : "Inactive";
  async function run(action: () => Promise<unknown>) {
    onError("");
    try { await action(); } catch (error) { onError(error instanceof Error ? error.message : String(error)); }
  }
  async function refreshAutoBackup() {
    const result = await backupsApi.autoStatus();
    setAutoBackup(result);
  }
  async function refresh() {
    if (backupsRefreshRef.current) return backupsRefreshRef.current;
    setBackupsLoading(true);
    backupsRefreshRef.current = (async () => {
      const result = await withTimeout(backupsApi.list(), 60000, "Loading backups timed out.");
      const nextRows = result.rows?.length ? result.rows : parseBackupRows(result.stdout || "");
      setRows(nextRows);
      const available = new Set(nextRows.map((row) => String(row.name || row.backupName || "")).filter(Boolean));
      setSelectedBackups((current) => new Set([...current].filter((name) => available.has(name))));
      setCurrentBattlegroupId(String(result.currentBattlegroupId || "Unknown"));
      try {
        await withTimeout(refreshAutoBackup(), 60000, "Loading automatic backup status timed out.");
      } catch (error) {
        setAutoBackup({ exitCode: 1, stderr: error instanceof Error ? error.message : String(error) });
      }
    })().finally(() => {
      backupsRefreshRef.current = null;
      setBackupsLoading(false);
    });
    return backupsRefreshRef.current;
  }
  async function refreshSystemBackups() {
    const result = await backupsApi.listSystem();
    setSystemRows(result.rows || []);
  }

  async function createSystemBackup() {
    if (useSavedPassphrase && systemSchedule.passphraseSaved) {
      setBusyAction("createSystem");
      setSystemResult({ status: "running", title: "Creating System Backup" });
      try {
        const final = await waitForTask((await backupsApi.createSystemWithSavedPassphrase(includeDiagnosticLogs)).task);
        setSystemResult(summarizeBackupTask(final, "System Backup Created", "System Backup Failed"));
        if (final.status === "succeeded") {
          setCreateOpen(false);
          await refreshSystemBackups();
        }
      } catch (error) {
        setSystemResult({ status: "failed", title: "System Backup Failed", message: error instanceof Error ? error.message : String(error) });
      } finally {
        setBusyAction("");
      }
      return;
    }
    // Double entry mirrors the CLI prompt: a mistyped passphrase produces an
    // archive nobody can ever decrypt, and the archive is the only copy.
    if (systemPassphrase.length < 12) {
      setSystemResult({ status: "failed", title: "System Backup Failed", message: "The passphrase must be at least 12 characters." });
      return;
    }
    // Mirrors the server's floor so this fails before a round trip.
    if (new Set(systemPassphrase).size < 5) {
      setSystemResult({ status: "failed", title: "System Backup Failed", message: "The passphrase must use at least 5 different characters." });
      return;
    }
    if (systemPassphrase !== systemPassphraseConfirm) {
      setSystemResult({ status: "failed", title: "System Backup Failed", message: "The two passphrases do not match." });
      return;
    }
    setBusyAction("createSystem");
    setSystemResult({ status: "running", title: "Creating System Backup" });
    try {
      const response = await backupsApi.createSystem(systemPassphrase, includeDiagnosticLogs);
      const final = await waitForTask(response.task);
      setSystemResult(summarizeBackupTask(final, "System Backup Created", "System Backup Failed"));
      if (final.status === "succeeded") {
        setCreateOpen(false);
        await refreshSystemBackups();
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      setSystemResult({ status: "failed", title: "System Backup Failed", message: reason });
    } finally {
      // Cleared on failure too -- never leave a passphrase sitting in the DOM.
      setSystemPassphrase("");
      setSystemPassphraseConfirm("");
      setBusyAction("");
    }
  }

  function toggleSystemBackup(name: string, checked: boolean) {
    setSelectedSystemBackups((current) => {
      const next = new Set(current);
      if (checked) next.add(name); else next.delete(name);
      return next;
    });
  }

  function openCreate(kind: "database" | "system" = backupsView === "system" ? "system" : "database") {
    setCreateKind(kind);
    setCreateOpen(true);
    setIncludeDiagnosticLogs(false);
    setSystemPassphrase("");
    setSystemPassphraseConfirm("");
    setRestoreTarget(null);
    setSystemResult(null);
  }

  function closeSystemCreate() {
    setCreateOpen(false);
    setSystemPassphrase("");
    setSystemPassphraseConfirm("");
  }

  // Upload goes through the shared client so it carries the CSRF header and
  // cookies every other mutating request does. Building an XHR here instead is
  // what made the first version fail with "login session expired".
  function uploadSystemBackup(file: File, onConflict?: SystemImportConflict) {
    return apiUpload(backupsApi.importSystemUrl(file.name, onConflict), file, { onProgress: setImportProgress });
  }

  async function importSystemBackup(importFile: File) {
    setBusyAction("importSystem");
    setImportProgress(0);
    setSystemImportResult({ status: "running", title: "Uploading System Backup" });
    try {
      let result = await uploadSystemBackup(importFile);
      // 409 is the server refusing to guess. Ask, then send the answer back --
      // overwriting destroys the only copy of the credentials already stored.
      if (result.status === 409) {
        const existing = String(result.body.conflict || importFile.name);
        const choice = await chooseImportConflict(existing);
        if (choice === "cancel") {
          setSystemImportResult(null);
          return false;
        }
        setImportProgress(0);
        result = await uploadSystemBackup(importFile, choice);
      }
      if (result.status !== 200) {
        setSystemImportResult({ status: "failed", title: "Import Failed", message: String(result.body.error || `Upload failed (${result.status}).`) });
        return false;
      }
      const stored = String(result.body.backup || "");
      const renamedFrom = String(result.body.renamedFrom || "");
      const noSidecar = result.body.hadSidecar === false;
      const notes = [
        renamedFrom ? `Stored as ${stored} to avoid overwriting ${renamedFrom}.` : `Stored as ${stored}.`,
        noSidecar ? "No .yaml sidecar was included, so Created, Server Title and Battlegroup ID read Unknown." : "",
        "Nothing has been applied. Restore it when you are ready."
      ].filter(Boolean);
      setSystemImportResult({ status: "succeeded", title: "System Backup Imported", message: notes.join(" ") });
      setImportFiles(NO_FILES);
      setImportOpen(false);
      chooseBackupsView("system");
      await refreshSystemBackups();
      return true;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      setSystemImportResult({ status: "failed", title: "Import Failed", message: reason });
      return false;
    } finally {
      setImportProgress(-1);
      setBusyAction("");
    }
  }

  function openSystemRestore(row: SystemBackupRow) {
    setCreateOpen(false);
    setRestoreTarget(row);
    setRestorePassphrase("");
    setRestorePreviewed(false);
    setSystemResult(null);
  }

  function closeSystemRestore() {
    setRestoreTarget(null);
    setRestorePassphrase("");
    setRestorePreviewed(false);
  }

  // Restore gets its own runner. summarizeBackupTask is shaped around "a backup
  // file was written", and runSystemBackupTask stamps success with the delete
  // card's tone; neither describes a preview or a restore that leaves the stack
  // running the previous configuration.
  async function runSystemRestoreTask(action: string, taskFactory: () => Promise<{ task: Task }>, runningTitle: string, failureTitle: string, onSuccess: (details: string) => BackupResult) {
    setBusyAction(action);
    setSystemResult({ status: "running", title: runningTitle });
    try {
      const response = await taskFactory();
      const final = await waitForTask(response.task);
      const details = final.logLines.map((line) => line.line).join("\n");
      if (final.status === "succeeded") setSystemResult(onSuccess(details));
      else setSystemResult({
        status: "failed",
        title: failureTitle,
        message: final.errorMessage || conciseTaskError(final),
        details,
        // The restore cannot proceed without the game images, and the operator
        // should not have to go find the page that installs them.
        action: gameAssetsMissingInText(details) ? { label: "Install Game Files", onClick: onInstallGameFiles } : undefined
      });
      return final;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      setSystemResult({ status: "failed", title: failureTitle, message: reason });
      onError(reason);
      return null;
    } finally {
      setBusyAction("");
    }
  }

  async function previewSystemRestore() {
    if (!restoreTarget) return;
    const final = await runSystemRestoreTask(
      "restoreSystemPreview",
      () => backupsApi.restoreSystem(restoreTarget.name, { passphrase: restorePassphrase, apply: false }),
      "Checking System Backup...",
      "Restore Preview Failed",
      (details) => ({
        status: "succeeded",
        title: "Preview Only - Nothing Changed",
        message: "The passphrase opened the archive. Review what it would replace below, then apply.",
        details,
        detailsOpen: true,
        detailsTitle: "What this would replace"
      })
    );
    // Only a successful decrypt unlocks apply, so a wrong passphrase cannot
    // reach the destructive call at all.
    setRestorePreviewed(final?.status === "succeeded");
  }

  async function applySystemRestore() {
    if (!restoreTarget || !restorePreviewed) return false;
    const backup = restoreTarget.name;
    const backupBattlegroupId = String(restoreTarget.battlegroupId || "Unknown");
    // Unlike the database restore, this always confirms before asking about
    // identity: the archive replaces credentials and configuration too, so the
    // identity question alone is not an informed confirmation of it.
    if (!(await confirmAction("This replaces this server's configuration, credentials and database with the contents of the archive.", {
      title: "Restore System Backup",
      confirmLabel: "Restore",
      danger: true,
      details: [
        { label: "Backup", value: backup, tone: "accent" },
        { label: "Replaces", value: ".env, runtime/generated, runtime/secrets and the entire database", tone: "danger" },
        { label: "After", value: "A stack restart is required; the admin password may change", tone: "danger" }
      ]
    }))) return false;
    let identityMode: BackupIdentityChoice = defaultBackupIdentityMode(currentBattlegroupId, backupBattlegroupId);
    if (backupIdentityDiffers(currentBattlegroupId, backupBattlegroupId)) {
      identityMode = await chooseBackupIdentity({ backup, currentBattlegroupId, backupBattlegroupId });
      if (identityMode === "cancel") return false;
    }
    // Only ever asked when the sidecar says the archive carries one: restore_system()
    // auto-adopts if only the archive has one, and does nothing if neither does, so
    // there is no real choice to surface in either of those cases.
    let auditLogMode: AuditLogChoice = "keep-current";
    if (restoreTarget.includesAuditLog) {
      auditLogMode = await chooseAuditLogAction({ backup });
      if (auditLogMode === "cancel") return false;
    }
    const final = await runSystemRestoreTask(
      "restoreSystemApply",
      () => backupsApi.restoreSystem(backup, { passphrase: restorePassphrase, apply: true, identityMode, auditLogMode }),
      "Restoring System Backup...",
      "System Backup Restore Failed",
      (details) => ({
        status: "succeeded",
        title: "System Backup Restored",
        // "attention", not plain success: the restore is only half-applied from
        // the operator's point of view until the stack is restarted.
        tone: "attention",
        message: "Configuration, credentials and the database were replaced. Dune services are stopped - start them from Server Controls to bring the restored configuration up. The admin password and database credentials may now differ from the ones this session is using.",
        details
      })
    );
    // Only after a restore that actually applied: the Console is still running
    // the pre-restore .env until its container is recreated.
    if (final?.status === "succeeded") setConsoleReloadIn(5);
    if (final?.status === "succeeded") await refreshSystemBackups();
    return true;
  }

  // The system section keeps its own result card and busy labels so a delete
  // here never overwrites the database backup card beside it.
  async function runSystemBackupTask(action: string, taskFactory: () => Promise<{ task: Task }>, runningTitle: string, successTitle: string, failureTitle: string) {
    setBusyAction(action);
    setSystemResult({ status: "running", title: runningTitle });
    try {
      const response = await taskFactory();
      const final = await waitForTask(response.task);
      const result = summarizeBackupTask(final, successTitle, failureTitle);
      setSystemResult(final.status === "succeeded" ? { ...result, tone: "danger" } : result);
      if (final.status === "succeeded") {
        setSelectedSystemBackups(new Set());
        await refreshSystemBackups();
      }
      return final;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      setSystemResult({ status: "failed", title: failureTitle, message: reason });
      onError(reason);
      return null;
    } finally {
      setBusyAction("");
    }
  }

  async function runBackupTask(action: "create" | "delete" | "deleteSelected" | "deleteAll" | "restore" | "auto", taskFactory: () => Promise<{ task: Task }>, successTitle: string, failureTitle: string) {
    setBusyAction(action);
    const setter = action === "auto" ? setAutoResult : setBackupResult;
    setter({ status: "running", title: action === "restore" ? "Restoring Backup..." : action === "delete" || action === "deleteSelected" || action === "deleteAll" ? "Deleting Backup..." : action === "auto" ? "Saving Automatic Backup Settings..." : "Creating Backup..." });
    let restoreImportCompleted = false;
    try {
      const response = await taskFactory();
      const final = action === "restore" ? await waitForTaskWithUpdates(response.task, (task) => {
        if (restoreImportCompleted) return;
        if (backupRestoreHasCompletedImport(task)) {
          restoreImportCompleted = true;
          setBackupRestoreTask(null);
          if (!completedRestoreTaskIdsRef.current.has(task.id)) {
            completedRestoreTaskIdsRef.current.add(task.id);
            setter(backupRestoreCompletedResult(task));
          }
          return;
        }
        setBackupRestoreTask(task);
      }) : await waitForTask(response.task);
      const result = action === "restore" ? backupRestoreTaskResult(final) : summarizeBackupTask(final, successTitle, failureTitle);
      if (action === "restore" && isTerminalTask(final.status)) setBackupRestoreTask(null);
      if (!(action === "restore" && restoreImportCompleted)) {
        setter((final.status === "succeeded" && (action === "delete" || action === "deleteSelected" || action === "deleteAll")) ? { ...result, tone: "danger" } : result);
      }
      if (final.status === "succeeded") await refresh();
      return final;
    } catch (error) {
      if (action === "restore" && restoreImportCompleted) return null;
      const reason = error instanceof Error ? error.message : String(error);
      setter({ status: "failed", title: failureTitle, message: reason });
      onError(reason);
      return null;
    } finally {
      setBusyAction("");
    }
  }
  async function saveAutomaticBackups(change: Partial<typeof stored & { enabled: boolean }> = {}) {
    if (scheduleLocked) return;
    const next = { enabled: autoEnabled, ...schedule.fields, ...change };
    const switching = next.enabled !== autoEnabled;
    if (!switching && (!autoEnabled || (next.time === stored.time && next.intervalHours === stored.intervalHours && next.retentionDays === stored.retentionDays))) return;
    // Disable never applies a partially edited schedule. The host ignores the
    // other fields on disable and the staged edits remain available locally.
    const values = next.enabled ? next : stored;
    const problem = (message: string) => setAutoResult({ status: "failed", title: "Automatic Backup Settings Failed", message });
    const time = toHourMinuteTime(values.time);
    const intervalHours = wholeNumber(values.intervalHours, 1, 168);
    const retentionDays = wholeNumber(values.retentionDays, 0, 3650);
    if (next.enabled && !isValidHourMinuteTime(time)) return problem("Daily backup time must be a valid 24-hour time, for example 05:00 or 23:30.");
    if (next.enabled && intervalHours === null) return problem("Backup interval must be a whole number from 1 to 168 hours.");
    if (next.enabled && retentionDays === null) return problem("Keep must be a whole number from 0 to 3650 days.");
    const previousDays = Number(stored.retentionDays);
    if (next.enabled && retentionDays && (!previousDays || retentionDays < previousDays)) {
      const accepted = await confirmAction("A shorter retention period can remove older database backups on the next scheduled run.", {
        title: "Change Backup Retention", confirmLabel: "Save Schedule", cancelLabel: "Cancel", danger: true,
        details: [{ label: "Keep For", value: `${retentionDays} Days`, tone: "danger" }]
      });
      if (!accepted) {
        schedule.edit("retentionDays", stored.retentionDays);
        return;
      }
    }
    const final = await runBackupTask("auto", () => backupsApi.saveAuto({
      enabled: next.enabled, time, retentionDays: retentionDays ?? 0, intervalHours: intervalHours ?? 24
    }), "Automatic Backup Settings Saved", "Automatic Backup Settings Failed");
    if (final?.status === "succeeded") {
      if (next.enabled) schedule.clear();
      // Once retention has run, an old toast cannot reverse a deletion.
      toast(!switching ? "Backup Schedule Saved" : next.enabled ? "Automatic Backups Turned On" : "Automatic Backups Turned Off");
    }
  }
  async function importExternalBackup(backup: File, metadata: File) {
    setBusyAction("import");
    setImportResult({ status: "running", title: "Importing Backup" });
    try {
      const form = new FormData();
      form.append("backup", backup);
      form.append("metadata", metadata);
      const result = await backupsApi.importExternal(form);
      if (result.rows) setRows(result.rows);
      else await refresh();
      setImportResult({ status: "succeeded", title: "Backup Imported Successfully" });
      setImportFiles(NO_FILES);
      setImportOpen(false);
      chooseBackupsView("funcom");
      return true;
    } catch (error) {
      setImportResult({ status: "failed", title: "Import Failed", message: error instanceof Error ? error.message : String(error) });
      return false;
    } finally {
      setBusyAction("");
    }
  }
  const importChosen = async () => importFiles.system ? importSystemBackup(importFiles.system) : importFiles.backup && importFiles.metadata ? importExternalBackup(importFiles.backup, importFiles.metadata) : false;
  useEffect(() => { setEmbedded(Boolean(rootRef.current?.closest(".skin-embedded-source"))); }, []);
  useEffect(() => {
    refreshSystemBackups().catch(() => setSystemRows([]));
  }, []);
  useEffect(() => {
    refresh().catch((error) => {
      setBackupResult({
        status: "failed",
        title: "Backup List Unavailable",
        message: error instanceof Error ? error.message : String(error)
      });
    });
  }, []);
  useEffect(() => {
    if (!backupRestoreTask || !backupRestoreHasCompletedImport(backupRestoreTask)) return;
    if (completedRestoreTaskIdsRef.current.has(backupRestoreTask.id)) return;
    completedRestoreTaskIdsRef.current.add(backupRestoreTask.id);
    setBackupResult(backupRestoreCompletedResult(backupRestoreTask));
    setBackupRestoreTask(null);
  }, [backupRestoreTask?.id, backupRestoreTask?.logLines.length]);
  useEffect(() => {
    if (!backupResult || backupResult.status === "running" || backupResult.tone === "attention") return;
    const id = window.setTimeout(() => setBackupResult(null), 5400);
    return () => window.clearTimeout(id);
  }, [backupResult?.status, backupResult?.title]);
  useEffect(() => {
    if (!autoResult || autoResult.status === "running") return;
    const id = window.setTimeout(() => setAutoResult(null), 5400);
    return () => window.clearTimeout(id);
  }, [autoResult?.status, autoResult?.title]);
  useEffect(() => {
    if (!importResult || importResult.status === "running") return;
    const id = window.setTimeout(() => setImportResult(null), 5400);
    return () => window.clearTimeout(id);
  }, [importResult?.status, importResult?.title]);
  // Bring a system-backup result into view when it lands. The restore preview
  // in particular renders the list of what would be replaced, and the buttons
  // that produce it sit above a table tall enough to push that card off screen
  // -- an operator told to "review what it would replace below" should not have
  // to go looking for it.
  //
  // Fires on the status/title change rather than on the object, so a task's
  // polling updates do not re-scroll on every tick. block:"nearest" leaves an
  // already-visible card alone. No behavior:"smooth" -- it is compositor-driven
  // and does not settle reliably in a backgrounded tab (same reasoning as
  // BasesPanel's expanded-row scroll).
  //
  // Focus moves only once the result is terminal: while it still reads
  // "Checking System Backup..." there is nothing to read yet, and taking focus
  // off the button the operator just used would be premature.
  useEffect(() => {
    const card = systemResultRef.current;
    if (!systemResult || !card) return;
    if (systemResult.status !== "running") card.focus?.({ preventScroll: true });
    card.scrollIntoView?.({ block: "nearest" });
  }, [systemResult?.status, systemResult?.title]);
  // Ticks the post-restore reload down and then fires it. Separate from the
  // request itself so a cancel is possible right up to the last second, and so
  // an already-running reload cannot be started twice.
  useEffect(() => {
    if (consoleReloadIn === null || consoleReloading) return;
    if (consoleReloadIn > 0) {
      const id = window.setTimeout(() => setConsoleReloadIn((current) => (current === null ? null : current - 1)), 1000);
      return () => window.clearTimeout(id);
    }
    setConsoleReloading(true);
    void (async () => {
      try {
        await serverApi.reloadConsole();
      } catch (error) {
        // The container can be gone before the response arrives, which is a
        // successful reload rather than a failure. Only report something that
        // is clearly not that.
        const reason = error instanceof Error ? error.message : String(error);
        if (!/fetch|network|load failed|aborted/i.test(reason)) onError(reason);
      }
      // Wait for the Console to answer again, then reload the page so the
      // restored configuration is what the browser is talking to. The session
      // may be invalid on the other side if the archive carried a different
      // admin password -- landing on the login screen is the correct outcome.
      const deadline = Date.now() + 120000;
      const settle = async () => {
        if (Date.now() > deadline) { window.location.reload(); return; }
        try {
          const response = await fetch("/api/health", { cache: "no-store" });
          if (response.ok) { window.location.reload(); return; }
        } catch {
          // Still down; that is expected while the container is recreated.
        }
        window.setTimeout(settle, 1000);
      };
      window.setTimeout(settle, 2000);
    })();
  }, [consoleReloadIn, consoleReloading]);

  function toggleBackup(name: string, checked: boolean) {
    setSelectedBackups((current) => {
      const next = new Set(current);
      if (checked) next.add(name); else next.delete(name);
      return next;
    });
  }
  async function restoreDatabase(entry: BackupEntry, close: () => void) {
    const { row } = entry;
    const backup = String(row.backupName || row.name || "Selected backup");
    const backupBattlegroupId = String(row.battlegroupId || "Unknown");
    const identityMismatch = backupIdentityDiffers(currentBattlegroupId, backupBattlegroupId);
    let identityMode: BackupIdentityChoice = defaultBackupIdentityMode(currentBattlegroupId, backupBattlegroupId);
    if (identityMismatch) {
      identityMode = await chooseBackupIdentity({ backup, currentBattlegroupId, backupBattlegroupId });
      if (identityMode === "cancel") return;
    }
    if (!(await confirmAction("Restoring replaces the current Battlegroup database. If it contains tables, a safety backup must succeed first.", {
      title: "Restore Backup",
      confirmLabel: "Restore",
      danger: true,
      details: [
        { label: "Backup", value: backup, tone: "accent" },
        { label: "Battlegroup", value: backupBattlegroupId === "Unknown" ? "Identity unavailable; current ID will be kept" : backupBattlegroupId, tone: backupBattlegroupId === "Unknown" ? "danger" : "success" }
      ]
    }))) return;
    close();
    await runBackupTask("restore", () => backupsApi.restore(entry.name, identityMode), "Restore Completed", "Backup Restore Failed");
  }
  async function deleteSystem(name: string) {
    if (!(await confirmAction(`Delete system backup ${name}? It is the only copy of the credentials it contains, and this cannot be undone.`, { title: "Delete System Backup", confirmLabel: "Delete", danger: true }))) return;
    await runSystemBackupTask("deleteSystem", () => backupsApi.deleteSystem(name), "Deleting System Backup...", "System Backup Deleted", "System Backup Delete Failed");
  }
  async function deleteSelected() {
    if (backupsView === "system") {
      const names = [...selectedSystemBackups];
      if (!(await confirmAction(`Delete ${names.length} selected system backup${names.length === 1 ? "" : "s"}? Each one is the only copy of the credentials it contains, and this cannot be undone.`, { title: "Delete System Backups", confirmLabel: "Delete", danger: true }))) return;
      const final = await runSystemBackupTask("deleteSystemSelected", () => backupsApi.deleteSystemSelected(names), "Deleting System Backups...", "System Backups Deleted", "System Backup Delete Failed");
      if (final?.status === "succeeded") setSelecting(false);
      return;
    }
    const names = [...selectedBackups];
    if (!names.length || !(await confirmAction("Delete the selected database backups? This cannot be undone.", {
      title: "Delete Selected", confirmLabel: "Delete", cancelLabel: "Cancel", danger: true,
      details: [{ label: "Selected Backups", value: names.join(", "), tone: "danger" }]
    }))) return;
    const final = await runBackupTask("deleteSelected", () => backupsApi.deleteSelected(names), "Selected Backups Deleted", "Backup Delete Failed");
    if (final?.status === "succeeded") { setSelectedBackups(new Set()); setSelecting(false); }
  }
  async function deleteAll() {
    if (backupsView !== "system") {
      if (!(await confirmAction("This removes all database backups, including backups outside the selected day. This cannot be undone.", {
        title: "Delete All Database Backups", confirmLabel: "Delete All", cancelLabel: "Cancel", danger: true
      }))) return;
      await runBackupTask("deleteAll", backupsApi.deleteAll, "Backup Deleted", "Backup Delete Failed");
      return;
    }
    if (!(await confirmAction("Delete every system backup? These archives are the only copy of the credentials they contain, and this cannot be undone.", { title: "Delete All System Backups", confirmLabel: "Delete All", danger: true }))) return;
    await runSystemBackupTask("deleteSystemAll", backupsApi.deleteSystemAll, "Deleting System Backups...", "System Backups Deleted", "System Backup Delete Failed");
  }

  const busy = Boolean(busyAction), system = backupsView === "system", transfer = backupsView === "transfer";
  const databaseEntries = rows.map((row): BackupEntry => ({ name: String(row.name || row.backupName || ""), created: String(row.created || ""), source: backupSource(row.type), size: String(row.size || ""), row })).filter((entry) => entry.name);
  const systemEntries = systemRows.map((row): BackupEntry => ({ name: row.name, created: row.createdAt || "", source: backupSource(row.type), size: row.size || "", row: row as unknown as Record<string, unknown> }));
  const picked = system ? selectedSystemBackups : selectedBackups;
  const savedPassphrase = Boolean(systemSchedule.passphraseSaved && useSavedPassphrase);
  const lastSize = (entries: BackupEntry[]) => entries[0]?.size && <small>Last one: <span className="sp-num">{entries[0].size}</span></small>;
  const createBackup = async () => {
    if (createKind === "system") { await run(createSystemBackup); return; }
    const final = await runBackupTask("create", backupsApi.create, "Backup Created Successfully", "Backup failed");
    if (final?.status !== "succeeded") return;
    setCreateOpen(false);
    chooseBackupsView("funcom");
    toast("Backup Created");
  };
  const createButton = <button type="button" className="sp-btn primary" disabled={busy} onClick={() => openCreate()}><Plus size={16} aria-hidden="true" />Create Backup</button>;
  const actions = <Actions primary={createButton} more={[
    { icon: FileUp, label: "Import Backup File", disabled: busy, run: () => setImportOpen(true) },
    { icon: RefreshCw, label: "Refresh List", disabled: busy, run: () => { void run(system ? refreshSystemBackups : refresh); } },
    ...(transfer ? [] : [
      ...(system ? [] : [{ icon: CalendarDays, label: "Show All Days", checked: everyDay, run: () => setEveryDay(!everyDay) }]),
      { icon: ListChecks, label: "Select Several", checked: selecting, run: () => setSelecting(!selecting) },
      "-" as const,
      { icon: Trash2, label: system ? "Delete All System Backups" : "Delete All Database Backups", note: `${(system ? systemRows : rows).length} files, this cannot be undone.`, danger: true, disabled: busy || !(system ? systemRows : rows).length, run: () => { void run(deleteAll); } }
    ])
  ]} />;
  const importBody = <><ImportDrop files={importFiles} disabled={busy} progress={importProgress} onFiles={setImportFiles} />
    {importResult?.status === "failed" && <p className="sp-note bad" role="alert"><strong>{formatResultTitle(importResult.title)}</strong> <span>{importResult.message}</span></p>}
    {systemImportResult?.status === "failed" && <p className="sp-note bad" role="alert"><strong>{formatResultTitle(systemImportResult.title)}</strong> <span>{systemImportResult.message}</span></p>}</>;
  const importButton = <ImportButton files={importFiles} disabled={busy} onImport={importChosen} />;
  // Skins and other dashboards place every widget themselves; the default page puts them in the designed columns.
  const plain = skin.id === "default" && !layoutEditMode && !embedded;
  const scheduleLocked = busy || backupsLoading || !autoBackup?.status || autoStatus.ok === false || Boolean(autoProblem);
  const autoInputs = <div className="sp-stack" onBlurCapture={(event) => {
    // Clicking Off should send a single disable, even from a custom input.
    if (event.relatedTarget?.id === "database-backup-switch") event.stopPropagation();
  }}>
    <label className="sp-field"><span>First Backup</span><input type="time" step="60" pattern="[0-2][0-9]:[0-5][0-9]" value={autoTime} disabled={scheduleLocked} onChange={(event) => schedule.edit("time", sanitizeTimeInput(event.target.value))} onBlur={() => { void run(() => saveAutomaticBackups()); }} placeholder="05:00" /></label>
    <div className="sp-field"><span>Repeat</span><PresetNumber label="Repeat" unit="Hours" value={autoIntervalHours} presets={[6, 12, 24]} min={1} max={168} disabled={scheduleLocked} format={(hours) => hours === 24 ? "Every Day" : `Every ${hours} Hours`} onChange={(value) => schedule.edit("intervalHours", value)} onCommit={(intervalHours) => { void run(() => saveAutomaticBackups({ intervalHours })); }} /></div>
    <div className="sp-field"><span>Keep For</span><PresetNumber label="Keep For" unit="Days" value={autoRetentionDays} presets={[3, 7, 30, 0]} min={0} max={3650} disabled={scheduleLocked} format={(days) => days ? `${days} Days` : "No Limit"} onChange={(value) => schedule.edit("retentionDays", value)} onCommit={(retentionDays) => { void run(() => saveAutomaticBackups({ retentionDays })); }} /></div>
  </div>;
  const nextRun = String(autoStatus.nextRun || "").replace(/^(-|unknown)$/i, "");

  const databaseSchedule = <LayoutWidget id="backups.schedule" widgetTitle="Automatic Backup Schedule"><section className="sp-card sp-stack sp-backups-schedule" aria-labelledby="backups-auto-title">
    <div className="sp-card-head"><Clock size={18} aria-hidden="true" /><h2 id="backups-auto-title">Automatic Backups</h2><span className="sp-push"><SettingSwitch labelledBy="backups-auto-title" inputId="database-backup-switch" disabled={scheduleLocked} checked={autoEnabled} onChange={(enabled) => { void run(() => saveAutomaticBackups({ enabled })); }} /></span></div>
    {autoProblem && <p className="sp-note bad" role="alert">{autoProblem}</p>}
    {autoResult?.status === "failed" && <p className="sp-note bad" role="alert"><strong>{formatResultTitle(autoResult.title)}</strong> <span>{autoResult.message}</span></p>}
    {autoResult?.status === "running" ? <p className="muted"><span className="loading-dots">Saving Automatic Backup Settings</span></p>
      : autoEnabled ? <p className="muted">{autoTimerActive || !autoBackup ? nextRun ? <>Next backup: <span className="sp-num">{momentLabel(nextRun)}</span></> : "The first backup runs at the time below." : "Turned on, but the host timer is not running. Turn it off and on again."}</p>
      : <p className="muted">Turned off. New backups are only made when you create them.</p>}
    {!autoEnabled && schedule.dirty && <p className="sp-note" role="status">Changes apply when you turn on automatic backups.</p>}
    {autoEnabled && autoInputs}
    <details className="sp-more"><summary>{autoEnabled ? "Last Run and Timer" : "Schedule"}</summary>{!autoEnabled && autoInputs}<Facts items={[
      ["First Backup", stored.time],
      ["Interval", `Every ${stored.intervalHours} hours`],
      ["Retention", String(autoStatus.retentionLabel || "No Retention Limit")],
      ["Timer", autoTimerLabel],
      ["Last Run", String(autoStatus.lastRun || "")]
    ]} /></details>
  </section></LayoutWidget>;
  const databaseList = <LayoutWidget id="backups.main" widgetTitle="Backup Archives & Restore"><div className="sp-stack sp-backups-main">
    {embedded && actions}
    <BackupList kind="database" week aside={plain && databaseSchedule} everything={everyDay} entries={databaseEntries} loading={backupsLoading} busy={busy} selecting={selecting} selected={selectedBackups} onSelect={toggleBackup} onSelectAll={(names) => setSelectedBackups(new Set(names))}
      downloadUrl={backupsApi.downloadUrl} holdDelete onDelete={(entry) => { void run(() => runBackupTask("delete", () => backupsApi.delete(entry.name), "Backup Deleted", "Backup Delete Failed")); }}>{(entry, close) => <>
      <Facts items={[["File", <span data-no-translate>{entry.name}</span>], ["Size", entry.size], ["Source", entry.source], ["Battlegroup", <span data-no-translate>{String(entry.row.battlegroupId || "Unknown")}</span>], ["Contains", "Game Database"]]} />
      <div className="sp-backups-swap"><div className="sp-inset"><small>Now</small><strong>Current World</strong><span data-no-translate>{currentBattlegroupId}</span></div><ArrowRight size={18} aria-hidden="true" /><div className="sp-inset to"><small>After the Restore</small><strong>World of {momentLabel(entry.created) || "This Backup"}</strong><span data-no-translate>{String(entry.row.battlegroupId || "Unknown")}</span></div></div>
      <div className="sp-note"><Info size={18} aria-hidden="true" /><span>Restoring replaces the current Battlegroup database. Progress made since then is lost. If the database contains tables, a safety backup must succeed first.</span></div>
      <div className="sp-flex between"><a className="sp-btn" href={backupsApi.downloadUrl(entry.name)}><Download size={16} aria-hidden="true" />Download</a>
        <button type="button" className="sp-btn danger" disabled={busy} onClick={() => { void run(() => restoreDatabase(entry, close)); }}><History size={16} aria-hidden="true" />Restore</button></div>
    </>}</BackupList></div></LayoutWidget>;
  const columns = (left: ReactNode, right: ReactNode) => <div className="sp-cols" style={{ "--sp-a": "2.1fr", "--sp-b": "1fr" } as CSSProperties}>{left}{right}</div>;

  const systemMessages = <>
    {consoleReloadIn !== null && <div className="result-panel backup-result result-persistent result-attention">
      <div className="panel-title backup-result-title">
        <div className="backup-result-copy">
          <h4>{consoleReloading ? "Restarting The Console" : `Restarting The Console In ${consoleReloadIn}s`}</h4>
          <p>
            The Console is still running the configuration from before the restore. Restarting it loads the
            restored one. If the archive carried a different admin password you will be asked to sign in again.
          </p>
        </div>
        {!consoleReloading && <button aria-label="Cancel the console restart" onClick={() => setConsoleReloadIn(null)}>Cancel</button>}
      </div>
    </div>}
    {systemResult && <BackupResultCard result={systemResult} cardRef={systemResultRef} />}
  </>;

  return <>
    <PageHead title="Backups" intro="Go back to an earlier world, or bring players over from another server.">{actions}</PageHead>
    <section className="sp-backups" ref={rootRef}>
      <PageTabBar tabs={BACKUPS_VIEW_TABS} active={backupsView} onSelect={(view) => chooseBackupsView(asBackupsView(view))}
        label="Backup type" idPrefix="backups-tab" />
      {backupRestoreTask ? <BackupResultCard result={backupRestoreTaskResult(backupRestoreTask)} /> : backupResult && <BackupResultCard result={backupResult} />}
      {importResult?.status === "succeeded" && <p className="sp-note ok" role="status">{formatResultTitle(importResult.title)}</p>}
      {/* Hidden, not unmounted, so half-typed edits on the other tab survive a switch. */}
      <div className="backups-tab-group" hidden={backupsView !== "funcom"}>
        <LayoutZone page="Backups" className="backups-widget-zone">
          {plain ? databaseList : <>{databaseList}{databaseSchedule}
            <LayoutWidget id="backups.import" widgetTitle="Import External Backup"><section className="sp-card sp-stack"><div className="sp-card-head"><h2>Import Backup</h2></div>{importBody}<div className="sp-flex">{importButton}</div></section></LayoutWidget></>}
        </LayoutZone>
        <p className="muted sp-backups-foot">A database backup holds characters, bases, vehicles, inventories and world state. It has no settings and no credentials.</p>
      </div>
      <div className="backups-tab-group" hidden={!system}>
        {!restoreTarget && !createOpen && systemMessages}
        {systemImportResult?.status === "succeeded" && <BackupResultCard result={systemImportResult} />}
        {columns(<div className="sp-stack sp-backups-main">
          <BackupList kind="system" entries={systemEntries} loading={false} busy={busy} selecting={selecting} selected={selectedSystemBackups} onSelect={toggleSystemBackup} onSelectAll={(names) => setSelectedSystemBackups(new Set(names))}
            downloadUrl={backupsApi.systemDownloadUrl} onDelete={(entry) => { void run(() => deleteSystem(entry.name)); }} onOpen={(entry) => openSystemRestore(entry.row as unknown as SystemBackupRow)} onClose={closeSystemRestore}>{(entry, close) => {
            const row = entry.row as unknown as SystemBackupRow;
            return <>
              <Facts items={[["File", <span data-no-translate>{row.name}</span>], ["Size", row.size], ["Source", entry.source], ["Server Title", <span data-no-translate>{row.serverTitle}</span>], ["Battlegroup", <span data-no-translate>{row.battlegroupId}</span>], ["Encryption", row.encryption], ["Contains", "Database, Settings and Credentials"]]} />
              <p className="sp-note"><Info size={18} aria-hidden="true" /><span>Restoring replaces this server's <code>.env</code>, <code>runtime/generated</code>, <code>runtime/secrets</code> and <strong>the entire database</strong>. What is replaced is copied to <code>runtime/backups/</code> first. <strong>Nothing changes until you apply.</strong></span></p>
              <label className="sp-field"><span>Passphrase</span><input type="password" autoComplete="off" aria-label="Restore passphrase" value={restorePassphrase} onChange={(event) => { setRestorePassphrase(event.target.value); setRestorePreviewed(false); }} />
                {row.passphraseSource === "saved" && <small>This archive was encrypted with the saved scheduled-backup passphrase.{row.passphraseSavedAt && <> <span>Saved</span> <span data-no-translate>{formatSavedAt(row.passphraseSavedAt)}</span></>}</small>}</label>
              {systemMessages}
              <div className="sp-flex between"><a className="sp-btn" title="Download archive and metadata (.tar)" aria-label={`Download system backup ${row.name}`} href={backupsApi.systemDownloadUrl(row.name)}><Download size={16} aria-hidden="true" />Download</a>
                <div className="sp-flex"><button type="button" className={`sp-btn ${restorePreviewed ? "" : "primary"}`} disabled={busy || restorePassphrase.length < 12} onClick={() => run(previewSystemRestore)}>Preview Restore</button>
                  <button type="button" className="sp-btn danger" disabled={busy || !restorePreviewed} onClick={() => run(async () => { if (await applySystemRestore()) close(); })}>Apply Restore</button></div></div>
            </>;
          }}</BackupList></div>, <SystemBackupScheduleCard
          disabled={busy && busyAction !== "systemSchedule"}
          setBusy={(next) => setBusyAction(next ? "systemSchedule" : "")}
          waitForTask={waitForTask}
          toHourMinuteTime={toHourMinuteTime}
          sanitizeTimeInput={sanitizeTimeInput}
          isValidHourMinuteTime={isValidHourMinuteTime}
          refreshToken={systemRows}
          onStatus={setSystemSchedule}
          confirmAction={confirmAction}
        />)}
        <p className="muted sp-backups-foot">A system backup holds the database, all settings and credentials. It is encrypted, and there is no way to recover it without the passphrase. Keep the passphrase somewhere durable and separate from the archive.</p>
      </div>
      <div className="backups-tab-group" hidden={!transfer}>
        <ServerTransferImport confirmAction={confirmAction} disabled={busy} />
        <ServerTransferGuide />
      </div>
      {selecting && !transfer && <FloatingBar><div className="sp-backups-bar"><div role="region" aria-label="Selected Backups"><strong><span className="sp-num">{picked.size}</span> Selected</strong>
        <button type="button" className="sp-btn ghost" disabled={busy} onClick={() => { setSelecting(false); setSelectedBackups(new Set()); setSelectedSystemBackups(new Set()); }}>Cancel</button>
        <button type="button" className="sp-btn danger" disabled={busy || !picked.size} onClick={() => { void run(deleteSelected); }}><Trash2 size={16} aria-hidden="true" />Delete Selected</button>
      </div></div></FloatingBar>}
    </section>
    {createOpen && <Dialog title="Create Backup" onClose={closeSystemCreate} dismissable={!busy} footer={<><button type="button" className="sp-btn ghost" disabled={busy} onClick={closeSystemCreate}>Cancel</button>
      <button type="button" className="sp-btn primary" aria-label={createKind === "system" ? "Create the system backup" : undefined} aria-busy={busy || undefined} disabled={busy || (createKind === "system" && !savedPassphrase && (!systemPassphrase || !systemPassphraseConfirm))} onClick={() => { void createBackup(); }}>{busy ? <><span className="sp-spinner" aria-hidden="true" />Creating…</> : <><Archive size={16} aria-hidden="true" />Create Backup</>}</button></>}>
      <div className="sp-backups-kinds" role="group" aria-label="Backup Type">
        <button type="button" aria-pressed={createKind === "database"} disabled={busy} onClick={() => setCreateKind("database")}><Database size={24} aria-hidden="true" /><strong>Database</strong><span>Characters, bases and world state</span>{lastSize(databaseEntries)}</button>
        <button type="button" aria-pressed={createKind === "system"} disabled={busy} onClick={() => setCreateKind("system")}><Lock size={24} aria-hidden="true" /><strong>Whole System</strong><span>Also settings and credentials, encrypted</span>{lastSize(systemEntries)}</button>
      </div>
      {createKind === "database" ? <><p className="muted">Players can keep playing while the backup is made.</p>{backupResult?.status === "failed" && <p className="sp-note bad" role="alert"><strong>{formatResultTitle(backupResult.title)}</strong> <span>{backupResult.message}</span></p>}</> : <>
        {systemSchedule.passphraseSaved && <Setting id="backup-use-saved" title="Use Saved Passphrase" note="The archive is encrypted with the passphrase saved under Automatic Backups. You need that passphrase to restore it." checked={useSavedPassphrase} disabled={busy} onChange={setUseSavedPassphrase} />}
        {!savedPassphrase && <>
          <p className="sp-note"><Info size={18} aria-hidden="true" /><span>Set a passphrase for the new archive. It is entered twice because a typo produces an archive <strong>nobody can ever decrypt</strong>, and this is the only copy of what is inside it.</span></p>
          <label className="sp-field"><span>Passphrase</span><input type="password" autoComplete="new-password" value={systemPassphrase} onChange={(event) => setSystemPassphrase(event.target.value)} /></label>
          <label className="sp-field"><span>Confirm Passphrase</span><input type="password" autoComplete="new-password" value={systemPassphraseConfirm} onChange={(event) => setSystemPassphraseConfirm(event.target.value)} /></label></>}
        <Setting id="backup-include-logs" title="Include Diagnostic Logs" note="Makes backups much larger." checked={includeDiagnosticLogs} disabled={busy} onChange={setIncludeDiagnosticLogs} />
        {systemMessages}
      </>}
    </Dialog>}
    {importOpen && <Dialog title="Import Backup" onClose={() => setImportOpen(false)} dismissable={!busy} footer={<><button type="button" className="sp-btn ghost" disabled={busy} onClick={() => setImportOpen(false)}>Cancel</button>{importButton}</>}>{importBody}</Dialog>}
  </>;
}

function BackupResultCard({ result, cardRef }: { result: BackupResult; cardRef?: React.Ref<HTMLElement> }) {
  const danger = result.tone === "danger";
  const attention = result.tone === "attention";
  // result-ok/result-fail/result-danger fade themselves out after 5s. Fine for
  // "Backup Created"; not for a failure, or for a card whose own message sends
  // the operator to output rendered inside it.
  const persistent = result.status === "failed" || result.detailsOpen;
  // A failure's message is the exit line ("... failed with exit 1"); the reason
  // it failed is in the log below it. Leaving that behind the debug gate showed
  // an operator that a restore failed while hiding "dune-postgres is not
  // running" and the fact that nothing had been changed.
  const failed = result.status === "failed";
  const showDetails = Boolean(result.detailsOpen) || failed;
  // tabIndex -1 so the panel can take focus programmatically when a result
  // lands, without joining the tab order.
  return <section ref={cardRef} tabIndex={cardRef ? -1 : undefined} className={`result-panel backup-result ${persistent ? "result-persistent " : ""}${attention ? "warning-panel result-attention" : danger ? "result-danger" : result.status === "failed" ? "warning-panel result-fail" : result.status === "succeeded" ? "result-ok" : "result-running"}`}>
    <div className="panel-title backup-result-title">
      <div className="backup-result-copy">
        <h4 className={result.status === "running" ? "loading-dots" : ""}>{formatResultTitle(result.title, result.status === "running")}</h4>
        {result.message && <p>{formatResultMessage(result.message)}</p>}
        {result.action && <div className="action-line"><button className="update-action" onClick={result.action.onClick}>{result.action.label}</button></div>}
      </div>
      <StatusPill value={attention ? "Action Required" : danger ? "Deleted" : result.status === "failed" ? "Failed" : result.status === "running" ? "Running" : "Succeeded"} />
    </div>
    {/* .technical-details is display:none outside body.debug -- it is a debug
        disclosure. A card that tells the operator to read something inside it
        needs backup-result-details, which overrides that. */}
    {result.details && <TechnicalDetails
      title={result.detailsTitle || (failed ? "What went wrong" : "Technical details")}
      text={result.details}
      open={showDetails}
      className={showDetails ? "backup-result-details" : ""}
    />}
  </section>;
}

function backupRestoreTaskResult(task: Task): BackupResult {
  const details = task.logLines.map((line) => line.line).join("\n");
  if (funcomTokenMismatchDetected(details) || funcomTokenMismatchDetected(task.errorMessage || "")) {
    return {
      status: "failed",
      title: "Attention Required",
      message: "Funcom token mismatch detected. Please update your token to match the one used with the previous Battlegroup ID from the Server Controls.",
      details,
      tone: "attention"
    };
  }
  if (task.status === "succeeded") {
    return { status: "succeeded", title: "Restore Completed", message: "Database restore finished and the Dune console restart completed.", details };
  }
  if (task.status === "failed") {
    return { status: "failed", title: "Backup Restore Failed", message: task.errorMessage || conciseTaskError(task), details };
  }
  if (backupRestoreHasCompletedImport(task)) return backupRestoreCompletedResult(task);
  return { status: "running", title: backupRestoreStageTitle(task), message: backupRestoreStageMessage(task), details };
}

function backupRestoreCompletedResult(task: Task): BackupResult {
  const details = task.logLines.map((line) => line.line).join("\n");
  return {
    status: "succeeded",
    title: "Restore Successful",
    message: "Database restore completed successfully. Dune services are restarting.",
    details
  };
}

function backupRestoreHasCompletedImport(task: Task) {
  const lines = task.logLines.map((row) => row.line).join("\n");
  return /Database import finished|Starting Dune stack|Restarting Dune stack|Starting services/i.test(lines);
}

function backupRestoreStageTitle(task: Task) {
  const lines = task.logLines.map((row) => row.line).join("\n");
  if (/Database import finished|Starting Dune stack|Restarting Dune stack|Starting services/i.test(lines)) return "Restarting Dune Services";
  return "Restoring Backup...";
}

function backupRestoreStageMessage(task: Task) {
  const lines = task.logLines.map((row) => row.line).join("\n");
  if (/Starting Dune stack|Restarting Dune stack|Starting services/i.test(lines)) return "Database restore completed successfully. Dune services are restarting.";
  if (/Database import finished/i.test(lines)) return "Database restore completed successfully. Restarting Dune services.";
  if (/Automatic account relink/i.test(lines)) return "Relinking restored characters to current Docker player identities.";
  if (/Adopt backup battlegroup:/i.test(lines)) return "Changing Docker to use the backup battlegroup ID.";
  if (/Battlegroup remap:/i.test(lines)) return "Adapting imported backup to this Docker battlegroup.";
  if (/Restoring database/i.test(lines)) return "Restoring database contents from the selected backup.";
  if (/Recreating dune database/i.test(lines)) return "Recreating the Dune database before import.";
  if (/Stopping services that depend on the database/i.test(lines)) return "Stopping Dune services before the database restore.";
  if (/Creating database backup/i.test(lines)) return "Creating a pre-restore safety backup.";
  return task.progressMessage || "Preparing database restore.";
}

function summarizeBackupTask(task: Task, successTitle: string, failureTitle: string): BackupResult {
  const details = task.logLines.map((line) => line.line).join("\n");
  if (task.status === "succeeded") {
    const backupName = extractBackupName(details);
    const created = backupName ? formatBackupTimestamp(backupName.match(/(\d{8}-\d{6})/)?.[1] || "") : "";
    const schedulerNote = /cannot install systemd units|systemctl was not found/i.test(details) ? "Preference saved. Timer installation requires host systemd/root permissions." : "";
    return {
      status: "succeeded",
      title: successTitle,
      message: [backupName, created && created !== "Unknown" ? `Created ${created}` : "", schedulerNote].filter(Boolean).join(" · "),
      details
    };
  }
  return {
    status: "failed",
    title: failureTitle,
    message: conciseTaskError(task),
    details
  };
}

function extractBackupName(text: string) {
  const matches = [...String(text || "").matchAll(/([A-Za-z0-9_.-]+(?:\.backup|\.dump|\.sql))/g)];
  return matches.length ? matches[matches.length - 1][1] : "";
}

function parseBackupRows(text: string) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const name = line.match(/([A-Za-z0-9_.-]+(?:\.backup|\.dump|\.sql))/)?.[1];
    if (!name) return null;
    const listTimestamp = line.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?\b/);
    const timestamp = name.match(/(\d{8}-\d{6})/)?.[1] || "";
    const created = listTimestamp ? `${listTimestamp[1]} ${listTimestamp[2]}:${listTimestamp[3] || "00"}` : formatBackupTimestamp(timestamp);
    const createdSort = listTimestamp ? backupDisplayTimestampSort(created) : backupTimestampSort(timestamp);
    const type = friendlyBackupType(name, line);
    const source = /import/i.test(name) ? "External" : name.includes("__") ? name.split("__")[0].replace(/^dune-db-/, "") : "Local";
    const size = formatBackupListSize(line);
    return { name, backupName: name, battlegroupId: "Unknown", created, createdSort, size, type, source };
  }).filter(Boolean).sort((a, b) => Number((b as Record<string, unknown>).createdSort || 0) - Number((a as Record<string, unknown>).createdSort || 0)) as Record<string, unknown>[];
}

function formatBackupListSize(line: string) {
  const match = line.match(/\b(\d+(?:\.\d+)?)\s*(B|KB|KiB|MB|MiB|GB|GiB|TB|TiB)\b/i);
  if (!match) return "Unknown";
  const unit = match[2].replace(/iB$/i, "B").toUpperCase();
  return `${match[1]} ${unit}`;
}

function formatBackupTimestamp(value: string) {
  const match = value.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/);
  if (!match) return "Unknown";
  return `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}:${match[6]}`;
}

function backupTimestampSort(value: string) {
  const match = value.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/);
  if (!match) return 0;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]));
}

function backupDisplayTimestampSort(value: string) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/);
  if (!match) return 0;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6])).getTime();
}

function friendlyBackupType(name: string, line: string) {
  // Keep in sync with statusParsers.js: market-bot names must not fall
  // through to the substring-based classifiers below.
  if (/market[-_ ]?bot|instant-buyback/i.test(name) || /market[-_ ]?bot|instant-buyback/i.test(line)) return "Market Bot Backup";
  if (/auto|scheduled/i.test(name) || /auto|scheduled/i.test(line)) return "Automatic Backup";
  if (/restore[-_ ]?safety|land[-_ ]?claim[-_ ]?editor/i.test(name) || /restore[-_ ]?safety|land[-_ ]?claim[-_ ]?editor/i.test(line)) return "Restore Safety Backup";
  if (/vehicle[-_ ]?delete/i.test(name) || /vehicle[-_ ]?delete/i.test(line)) return "Vehicle Delete Safety Backup";
  if (/pre[-_ ]?update/i.test(name) || /pre[-_ ]?update/i.test(line)) return "Pre-update Backup";
  if (/destructive[-_ ]?sql|sql[-_ ]?safety|base[-_ ]?delete|admin[-_ ]?tools|addon-/i.test(name) || /destructive[-_ ]?sql|sql[-_ ]?safety|base[-_ ]?delete|admin[-_ ]?tools|addon-/i.test(line)) return "SQL Safety Backup";
  if (/import/i.test(name) || /import/i.test(line)) return "Imported Backup";
  if (name.endsWith(".backup") || name.endsWith(".dump") || name.endsWith(".sql")) return "Manual Backup";
  return "Unknown";
}
