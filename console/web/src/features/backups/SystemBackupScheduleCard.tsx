import { useScheduleDraft, wholeNumber } from "./useScheduleDraft";
import type { ConfirmAction } from "./BackupsPanel";
import { useEffect, useRef, useState } from "react";
import { backupsApi, formatSavedAt, scheduledPruneCount } from "../../api/backups";
import type { SystemAutoStatus } from "../../api/backups";
import type { Task } from "../../api/setup";
import { PresetNumber } from "../../components/common/PresetNumber";
import { SettingSwitch } from "../../components/common/SettingSwitch";
import { Dialog, Facts, HoldButton, Setting } from "../../spatial";
import { momentLabel } from "./backupDays";
import { Clock, Info } from "lucide-react";
import { conciseTaskError } from "../../lib/taskDisplay";

type InlineResult = { status: "running" | "succeeded" | "failed"; title: string; message?: string };

type SystemBackupScheduleCardProps = {
  disabled: boolean;
  setBusy: (busy: boolean) => void;
  waitForTask: (task: Task) => Promise<Task>;
  toHourMinuteTime: (value: unknown) => string;
  sanitizeTimeInput: (value: string) => string;
  isValidHourMinuteTime: (value: string) => boolean;
  // Bumped by the panel whenever the archive list changes, so the stored count
  // behind the keep preview stays current.
  refreshToken: unknown;
  confirmAction: ConfirmAction;
  onStatus: (status: SystemAutoStatus) => void;
};

const KEEP_MIN = 1;
const KEEP_MAX = 365;

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) bytes = 0;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${(bytes > 0 ? Math.max(0.1, bytes / 1024 ** 2) : 0).toFixed(1)} MB`;
}

export function SystemBackupScheduleCard({ disabled, setBusy, waitForTask, toHourMinuteTime, sanitizeTimeInput, isValidHourMinuteTime, refreshToken, onStatus, confirmAction }: SystemBackupScheduleCardProps) {
  const [status, setStatus] = useState<SystemAutoStatus>({});
  const [loadError, setLoadError] = useState("");
  const enabled = status.enabled === true;
  const stored = {
    time: toHourMinuteTime(status.backupTime || "04:30"),
    intervalHours: String(status.intervalHours || 24),
    keep: String(status.keep || 7),
    includeDiagnosticLogs: status.includeDiagnosticLogs === true
  };
  const schedule = useScheduleDraft(stored);
  const { time, intervalHours, keep, includeDiagnosticLogs } = schedule.fields;
  const [passphrase, setPassphrase] = useState("");
  const [passphraseConfirm, setPassphraseConfirm] = useState("");
  const [passphraseResult, setPassphraseResult] = useState<InlineResult | null>(null);
  const [scheduleResult, setScheduleResult] = useState<InlineResult | null>(null);
  const [passphraseOpen, setPassphraseOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const busy = disabled || working;
  const saved = Boolean(status.passphraseSaved);

  const request = useRef(0);
  async function refresh() {
    const id = ++request.current;
    try {
      const result = await backupsApi.systemAutoStatus();
      if (id !== request.current) return;
      const next = result.status;
      if (!next || next.ok === false || result.exitCode) {
        setLoadError(next?.reason || "Scheduled system backup status is unavailable.");
        return;
      }
      setStatus(next);
      setLoadError("");
      onStatus(next);
    } catch (error) {
      if (id === request.current) setLoadError(error instanceof Error ? error.message : String(error));
    }
  }

  useEffect(() => {
    void refresh();
    return () => { ++request.current; };
    // Refresh when the archive list changes. The draft stays local.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  async function withWork(action: () => Promise<void>) {
    setWorking(true);
    setBusy(true);
    try {
      await action();
    } finally {
      setWorking(false);
      setBusy(false);
    }
  }

  async function savePassphrase() {
    // Mirrors the server's floor so this fails before a round trip.
    let problem = "";
    if (passphrase.length < 12) problem = "The passphrase must be at least 12 characters.";
    else if (new Set(passphrase).size < 5) problem = "The passphrase must use at least 5 different characters.";
    else if (passphrase !== passphraseConfirm) problem = "The two passphrases do not match.";
    if (problem) {
      setPassphraseResult({ status: "failed", title: "Passphrase Not Saved", message: problem });
      return;
    }
    await withWork(async () => {
      setPassphraseResult({ status: "running", title: "Saving Passphrase" });
      try {
        await backupsApi.saveSystemPassphrase(passphrase, passphraseConfirm);
        setPassphraseResult({ status: "succeeded", title: "Passphrase Saved" });
        setPassphraseOpen(false);
        await refresh();
      } catch (error) {
        setPassphraseResult({ status: "failed", title: "Passphrase Not Saved", message: error instanceof Error ? error.message : String(error) });
      } finally {
        // Cleared on failure too -- never leave a passphrase sitting in the DOM.
        setPassphrase("");
        setPassphraseConfirm("");
      }
    });
  }

  async function removePassphrase() {
    await withWork(async () => {
      setPassphraseResult({ status: "running", title: "Removing Passphrase" });
      try {
        await backupsApi.removeSystemPassphrase();
        setPassphraseResult({ status: "succeeded", title: "Passphrase Removed" });
        setPassphrase("");
        setPassphraseConfirm("");
        setPassphraseOpen(false);
        await refresh();
      } catch (error) {
        setPassphraseResult({ status: "failed", title: "Passphrase Not Removed", message: error instanceof Error ? error.message : String(error) });
      }
    });
  }

  async function saveSchedule(nextEnabled: boolean, change: Partial<typeof stored> = {}) {
    if (locked) return;
    const next = { ...schedule.fields, ...change };
    const switching = enabled !== nextEnabled;
    if (!switching && (!enabled || (next.time === stored.time && next.intervalHours === stored.intervalHours && next.keep === stored.keep && next.includeDiagnosticLogs === stored.includeDiagnosticLogs))) return;
    const sanitizedTime = toHourMinuteTime(next.time);
    const hours = wholeNumber(next.intervalHours, 1, 168);
    const keepCount = wholeNumber(next.keep, KEEP_MIN, KEEP_MAX);
    const problem = (message: string) => setScheduleResult({ status: "failed", title: "Schedule Not Saved", message });
    if (nextEnabled && !saved) return problem("Save a passphrase before turning on scheduled system backups.");
    if (nextEnabled && !isValidHourMinuteTime(sanitizedTime)) return problem("Backup time must be a valid 24-hour time, for example 04:30 or 23:15.");
    if (nextEnabled && hours === null) return problem("Backup interval must be a whole number from 1 to 168 hours.");
    if (nextEnabled && keepCount === null) return problem("Keep must be a whole number from 1 to 365.");
    if (nextEnabled && keepCount !== null && keepCount < Number(stored.keep)) {
      const accepted = await confirmAction("A lower limit can remove older automatic system backups on the next scheduled run.", {
        title: "Change Backup Retention", confirmLabel: "Save Schedule", cancelLabel: "Cancel", danger: true,
        details: [{ label: "Keep Newest", value: `${keepCount} Backups`, tone: "danger" }]
      });
      if (!accepted) {
        schedule.edit("keep", stored.keep);
        return;
      }
    }
    await withWork(async () => {
      setScheduleResult({ status: "running", title: nextEnabled ? "Saving Schedule" : "Turning Off Schedule" });
      try {
        const response = await backupsApi.saveSystemAuto(!nextEnabled || hours === null || keepCount === null
          ? { enabled: false }
          : { enabled: nextEnabled, time: sanitizedTime, intervalHours: hours, keep: keepCount, includeDiagnosticLogs: next.includeDiagnosticLogs });
        const final = await waitForTask(response.task);
        if (final.status === "succeeded") {
          if (nextEnabled) schedule.clear();
          setScheduleResult({ status: "succeeded", title: "Schedule Saved" });
        } else {
          setScheduleResult({ status: "failed", title: "Schedule Not Saved", message: conciseTaskError(final) });
        }
      } catch (error) {
        setScheduleResult({ status: "failed", title: "Schedule Not Saved", message: error instanceof Error ? error.message : String(error) });
      }
      await refresh();
    });
  }

  const count = Number(status.automaticCount || 0);
  const keepCount = wholeNumber(keep, KEEP_MIN, KEEP_MAX);
  const total = keepCount === null ? 0 : scheduledPruneCount(count, keepCount);
  const remaining = keepCount === null ? 0 : Math.min(count + 1, keepCount);
  const averageBytes = count > 0 ? Number(status.automaticBytes || 0) / count : 0;
  const lastResult = status.lastResult || "";
  // Same vocabulary as the database Automatic Backups grid above it.
  const timerLabel = loadError ? "Unavailable" : enabled && /^(active|enabled)$/i.test(status.timer || "") ? "Active" : "Inactive";

  const locked = busy || Boolean(loadError) || (!enabled && !saved);
  const fields = <div className="sp-stack" onBlurCapture={(event) => {
    if (event.relatedTarget?.id === "system-backup-switch") event.stopPropagation();
  }}>
    <label className="sp-field"><span>First Backup</span><input type="time" step="60" pattern="[0-2][0-9]:[0-5][0-9]" value={time} disabled={locked} onChange={(event) => schedule.edit("time", sanitizeTimeInput(event.target.value))} onBlur={() => void saveSchedule(enabled)} placeholder="04:30" /></label>
    <div className="sp-field"><span>Repeat</span><PresetNumber label="Repeat" unit="Hours" value={intervalHours} presets={[6, 12, 24]} min={1} max={168} disabled={locked} format={(hours) => hours === 24 ? "Every Day" : `Every ${hours} Hours`} onChange={(value) => schedule.edit("intervalHours", value)} onCommit={(value) => void saveSchedule(enabled, { intervalHours: value })} /></div>
    <div className="sp-field"><span>Keep Newest</span><PresetNumber label="Keep Newest" unit="Backups" value={keep} presets={[3, 7, 14]} min={KEEP_MIN} max={KEEP_MAX} disabled={locked} format={(count) => `${count} Backups`} onChange={(value) => schedule.edit("keep", value)} onCommit={(value) => void saveSchedule(enabled, { keep: value })} />
      {keepCount === null && <small className="sp-backups-problem">Keep must be a whole number from 1 to 365.</small>}</div>
    <Setting id="system-backup-logs" title="Include Diagnostic Logs" note="Makes backups much larger." checked={includeDiagnosticLogs} disabled={locked} onChange={(checked) => { schedule.edit("includeDiagnosticLogs", checked); void saveSchedule(enabled, { includeDiagnosticLogs: checked }); }} />
  </div>;
  const nextRun = (status.nextRun || "").replace(/^(-|unknown)$/i, "");
  return <section className="sp-card sp-stack sp-backups-schedule" aria-labelledby="system-backup-auto-title">
    <div className="sp-card-head"><Clock size={18} aria-hidden="true" /><h2 id="system-backup-auto-title">Automatic Backups</h2><span className="sp-push" title={!enabled && !saved ? "Save a passphrase first" : undefined}><SettingSwitch labelledBy="system-backup-auto-title" inputId="system-backup-switch" disabled={locked} checked={enabled} onChange={(checked) => void saveSchedule(checked)} /></span></div>
    {loadError && <p className="sp-note bad" role="alert">{loadError}</p>}
    {scheduleResult && <p className={scheduleResult.status === "failed" ? "sp-note bad" : "muted"} role={scheduleResult.status === "failed" ? "alert" : "status"}><strong className={scheduleResult.status === "running" ? "loading-dots" : ""}>{scheduleResult.title}</strong>{scheduleResult.message && <span> {scheduleResult.message}</span>}</p>}
    <p className="muted">{enabled ? timerLabel !== "Active" ? "Turned on, but the host timer is not running. Turn it off and on again." : nextRun ? <>Next backup: <span className="sp-num">{momentLabel(nextRun)}</span></> : "The first backup runs at the time below." : "Turned off. New backups are only made when you create them."}</p>
    {!enabled && schedule.dirty && <p className="sp-note" role="status">Changes apply when you turn on automatic backups.</p>}
    {enabled && fields}
    <Setting id="system-backup-passphrase" title="Passphrase" note={saved ? <>{status.passphraseSavedAt && <><span>Saved</span> <span data-no-translate title={formatSavedAt(status.passphraseSavedAt)}>{new Date(status.passphraseSavedAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>. </>}<span>Older archives keep theirs.</span></> : "Needed before backups can run."}>
      <button type="button" className="sp-btn sm" disabled={busy || Boolean(loadError)} onClick={() => { setPassphraseResult(null); setPassphraseOpen(true); }}>{saved ? "Replace" : "Set"}</button></Setting>
    {passphraseResult?.status === "succeeded" && <p className="muted" role="status"><strong>{passphraseResult.title}</strong></p>}
    <details className="sp-more"><summary>{enabled ? "Last Run and Storage" : "Schedule"}</summary>{!enabled && fields}
      <Facts items={[
        ["First Backup Time (Local Server Time)", stored.time],
        ["Interval", `Every ${stored.intervalHours} hours`],
        ["Keep", `Newest ${stored.keep}`],
        ["Timer", timerLabel],
        ["Last Run", status.lastRunAt ? `${formatSavedAt(status.lastRunAt)} · ${lastResult || "unknown"}` : "Never"],
        ["Last Message", status.lastMessage || ""]
      ]} />
      {keepCount !== null && <p className="muted backup-keep-preview" aria-live="polite">
        <span>{`Automatic archives stored: ${count}. The next run removes ${total} and keeps ${remaining}`}</span>
        {averageBytes > 0 && <span data-no-translate>{` (${formatBytes(averageBytes * remaining)})`}</span>}.{" "}
        <span>Only automatic archives count. Manual and imported archives are never removed by this setting. Saving deletes nothing now; the next scheduled run prunes.</span>
      </p>}</details>
    {passphraseOpen && <Dialog title={saved ? "Replace Passphrase" : "Set Passphrase"} dismissable={!busy} onClose={() => { setPassphraseOpen(false); setPassphrase(""); setPassphraseConfirm(""); }} footer={<>
      {saved && <HoldButton disabled={busy || enabled} title={enabled ? "Turn off automatic system backups first" : undefined} onConfirm={() => void removePassphrase()}>Remove Passphrase</HoldButton>}
      <button type="button" className="sp-btn primary" disabled={busy || !passphrase || !passphraseConfirm} onClick={() => void savePassphrase()}>{passphraseResult?.status === "running" ? <span className="loading-dots">{passphraseResult.title}</span> : "Save Passphrase"}</button></>}>
      <p className="muted">Automatic backups can't ask for a passphrase, so they use the one saved here. It is stored on this host with owner-only permissions, is never placed inside an archive, and cannot be read back. Only the Owner role can save, replace or remove it.</p>
      <label className="sp-field"><span>{saved ? "New Automatic Backup Passphrase" : "Automatic Backup Passphrase"}</span><input type="password" autoComplete="new-password" value={passphrase} disabled={busy} onChange={(event) => setPassphrase(event.target.value)} /></label>
      <label className="sp-field"><span>Confirm Automatic Backup Passphrase</span><input type="password" autoComplete="new-password" value={passphraseConfirm} disabled={busy} onChange={(event) => setPassphraseConfirm(event.target.value)} /></label>
      {saved && <p className="sp-note"><Info size={18} aria-hidden="true" /><span>Replacing it does not re-encrypt older archives. They still need the passphrase they were made with.</span></p>}
      {passphraseResult?.status === "failed" && <p className="sp-note bad" role="alert"><strong>{passphraseResult.title}</strong> <span>{passphraseResult.message}</span></p>}
    </Dialog>}
  </section>;
}
