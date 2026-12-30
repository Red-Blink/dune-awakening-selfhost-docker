import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CircleAlert, CircleCheck, Plus, RefreshCw, Save, TriangleAlert, X } from "lucide-react";
import { SettingSwitch } from "../../components/common/SettingSwitch";
import { FloatingBar } from "../../spatial";
import { PresetNumber } from "../../components/common/PresetNumber";
import { updatesApi } from "../../api/updates";
import type { Task } from "../../api/setup";
import {
  AUTO_GAME_DEFAULTS,
  countAutoGameChanges,
  editableAutoGameFields,
  effectiveAutoGameSettings,
  isOn,
  MAX_WARNING_TIMES,
  normalizeWarningTimes,
  parseWholeNumber,
  readAutoGameSettings,
  readAutoGameTimer,
  type AutoGameSettings
} from "./autoGameSettings";

type CommandResult = { stdout?: string; stderr?: string; exitCode?: number };
type SaveResult = { status: "running" | "succeeded" | "failed"; title: string; details?: string };

type AutoGameUpdatesProps = {
  waitForTask: (task: Task) => Promise<Task>;
  parseKeyValueText: (text: string) => Record<string, string>;
  formatTimerStatus: (value: string) => string;
  commandStatusSummary: (result: any) => { status: string; reason: string };
  taskTechnicalDetails: (task: Task) => string;
  formatResultTitle: (value: unknown, pending?: boolean) => string;
};

export function AutoGameUpdates({ waitForTask, parseKeyValueText, formatTimerStatus, commandStatusSummary, taskTechnicalDetails, formatResultTitle }: AutoGameUpdatesProps) {
  const id = useId();
  const [status, setStatus] = useState<CommandResult | null>(null);
  const [loadError, setLoadError] = useState("");
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [saved, setSaved] = useState<AutoGameSettings>(AUTO_GAME_DEFAULTS);
  const [draft, setDraft] = useState<AutoGameSettings>(AUTO_GAME_DEFAULTS);
  const [result, setResult] = useState<SaveResult | null>(null);
  const [newTime, setNewTime] = useState("");
  const [timeError, setTimeError] = useState("");
  const newTimeRef = useRef<HTMLInputElement>(null);

  const values = parseKeyValueText(status?.stdout || "");
  const saving = result?.status === "running";
  const locked = !status || saving;
  const editable = editableAutoGameFields(draft);
  const next = effectiveAutoGameSettings(draft, saved);
  const changes = countAutoGameChanges(next, saved);
  const timer = readAutoGameTimer(values, status?.stdout);
  // A timer that is missing because auto updates were off is expected.
  const timerMissing = Boolean(status) && saved.enabled && draft.enabled && !timer.ready && !saving;
  // Saving again rewrites the timer, so an open draft says nothing about it yet.
  const timerUnhealthy = !timerMissing && !saving && draft.enabled === saved.enabled && timer.warnings.length > 0;
  const timerStalled = timerUnhealthy && timer.stalled;
  const saveFailed = result?.status === "failed";
  const intervalMinutes = parseWholeNumber(next.interval, 5, 1440);
  const maxWaitMinutes = parseWholeNumber(next.maxWait, 0, 10080);
  const intervalError = intervalMinutes === null ? "Enter a whole number from 5 to 1440." : "";
  const maxWaitError = maxWaitMinutes === null ? "Enter a whole number from 0 to 10080." : "";
  const timesError = timeError || (next.times.length ? "" : "Add at least one warning time.");
  const invalid = Boolean(intervalError || maxWaitError || !next.times.length);

  const update = (patch: Partial<AutoGameSettings>) => {
    setTimeError("");
    setDraft((current) => ({ ...current, ...patch }));
  };

  function applyStatus(nextStatus: CommandResult) {
    const fields = parseKeyValueText(nextStatus.stdout || "");
    // A failed command can still return HTTP 200. Never offer the default
    // policy for editing when the host could not read its saved preferences.
    if (nextStatus.exitCode || !fields.auto_updates_enabled && !fields.enabled) {
      throw new Error(commandStatusSummary(nextStatus).reason || "Could not load this section.");
    }
    const settings = readAutoGameSettings(fields);
    setStatus(nextStatus);
    setSaved(settings);
    return { settings, fields };
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await updatesApi.autoGameStatus();
        if (!cancelled) setDraft(applyStatus(response).settings);
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => { cancelled = true; };
  }, [checkAttempt]);

  useEffect(() => {
    if (result?.status !== "succeeded") return;
    const timeout = window.setTimeout(() => setResult(null), 10400);
    return () => window.clearTimeout(timeout);
  }, [result]);

  async function save() {
    if (locked || invalid || intervalMinutes === null || maxWaitMinutes === null) return;
    setResult({ status: "running", title: "Saving Auto Updates" });
    try {
      const final = await waitForTask((await updatesApi.saveAutoGame({
        enabled: next.enabled,
        intervalMinutes,
        applyEnabled: next.apply,
        notifyEnabled: next.notify,
        notifyMinutes: next.times.join(","),
        waitUntilEmpty: next.waitEmpty,
        maxWaitMinutes,
        updateConsole: next.updateConsole,
        manageTanks: isOn(values.manage_regis_tanks || ""),
        confirmation: "SAVE AUTO GAME UPDATES"
      })).task);
      const details = taskTechnicalDetails(final);
      const nextStatus = await updatesApi.autoGameStatus();
      const { settings, fields } = applyStatus(nextStatus);
      const verified = readAutoGameTimer(fields, nextStatus.stdout);
      const timerMatches = !verified.warnings.length && (next.enabled ? verified.ready : /^(inactive|disabled|not installed)$/i.test(fields.systemd_timer));
      const expected = { ...next, interval: String(intervalMinutes), maxWait: String(maxWaitMinutes) };
      if (final.status === "succeeded" && timerMatches && !countAutoGameChanges(expected, settings)) {
        setDraft(settings);
        setResult({ status: "succeeded", title: "Auto Updates Saved Successfully" });
      } else {
        // The draft stays, so nothing has to be entered again before a retry.
        setResult({ status: "failed", title: !timerMatches && next.enabled && final.status === "succeeded" ? "Timer Install Failed" : "Auto Updates Save Failed", details: details || nextStatus.stderr || "" });
      }
    } catch (error) {
      setResult({ status: "failed", title: "Auto Updates Save Failed", details: error instanceof Error ? error.message : String(error) });
    }
  }

  function addTime(event: FormEvent) {
    event.preventDefault();
    const minutes = parseWholeNumber(newTime, 1, 1440);
    if (minutes === null) setTimeError("Enter a whole number from 1 to 1440.");
    else if (draft.times.includes(minutes)) setTimeError("This warning time is already in the list.");
    else {
      update({ times: normalizeWarningTimes([...draft.times, minutes]) });
      setNewTime("");
    }
    newTimeRef.current?.focus();
  }

  const running = draft.enabled && !timerMissing && !timerStalled;
  // One step on the line: its switch, and below it the one setting that belongs to it.
  const step = (key: string, title: string, note: ReactNode, on: boolean, options: { field?: "apply" | "notify" | "waitEmpty" | "updateConsole"; control?: ReactNode; error?: string } = {}) => {
    const { field } = options;
    return <li key={key} className={`sp-updates-step ${running && on ? "" : "skipped"}`}><span className="sp-updates-dot" /><div>
      <div className="sp-updates-steptop"><div><strong id={`${id}-${key}`}>{title}</strong><small>{note}</small></div>{key !== "tanks" && <span className="sr-only">{running && on ? "Active" : "Off"}</span>}
        {field && <SettingSwitch labelledBy={`${id}-${key}`} checked={draft[field]} disabled={locked || !editable[field]} onChange={(checked) => update({ [field]: checked })} />}</div>
      {options.control}
      {options.error && <p className="sp-updates-error" id={`${id}-${key}-error`} role="alert">{options.error}</p>}
    </div></li>;
  };

  return <section className="sp-card sp-updates-auto" aria-labelledby={`${id}-title`}>
    <div className="sp-card-head"><RefreshCw size={18} aria-hidden="true" /><h2 id={`${id}-title`}>Automatic Game Updates</h2><span className="sp-push"><SettingSwitch labelledBy={`${id}-title`} checked={draft.enabled} disabled={locked} onChange={(enabled) => update({ enabled })} /></span></div>
    {loadError && <div className="sp-note bad sp-updates-notice" role="alert"><p>{loadError}</p><button type="button" className="sp-btn sm" onClick={() => { setLoadError(""); setCheckAttempt((attempt) => attempt + 1); }}>Retry Status Check</button></div>}
    {(timerMissing || timerUnhealthy) && <div className="sp-note sp-updates-notice" role="status">
      <TriangleAlert size={18} aria-hidden="true" />
      {timerMissing
        ? <p><strong>The update timer is not running, so no checks happen.</strong> <span>Timer status: {values.systemd_timer ? formatTimerStatus(values.systemd_timer) : "Not Installed"}</span></p>
        : <p><strong>The update timer needs a repair.</strong> {timer.warnings.map((warning) => <span key={warning}>{warning} </span>)}</p>}
      {changes === 0 && <button type="button" className="sp-btn sm" disabled={locked || invalid} onClick={() => void save()}>{timerMissing ? "Install Timer" : "Repair Timer"}</button>}
    </div>}
    <ol className={`sp-updates-line ${draft.enabled ? "" : "all-off"}`} aria-label="What Happens When an Update Is Found">
      {step("check", "Check Steam", "Looks for a new build.", true, { error: intervalError, control: <PresetNumber unit="Min" label="Check for Updates Every" value={draft.interval} presets={[15, 30, 60, 360]} min={5} max={1440} disabled={locked || !editable.interval} errorId={intervalError ? `${id}-check-error` : undefined} format={(minutes) => minutes === 60 ? "Every Hour" : `Every ${span(minutes)}`} onChange={(interval) => update({ interval })} /> })}
      {step("notify", "Warn Players", "Sends a chat message, in minutes before the restart.", editable.times, { field: "notify", error: editable.times ? timesError : "", control: draft.notify && <div className="sp-updates-chips" role="group" aria-label="Warning Times">
        {draft.times.map((minutes) => <button type="button" className="sp-updates-chip sp-num" key={minutes} aria-label={`Remove ${minutes} min`} disabled={locked || !editable.times} onClick={() => { update({ times: draft.times.filter((entry) => entry !== minutes) }); newTimeRef.current?.focus(); }}>{minutes} Min<X size={14} aria-hidden="true" /></button>)}
        {draft.times.length < MAX_WARNING_TIMES && <form onSubmit={addTime} noValidate>
          <input ref={newTimeRef} type="number" min="1" max="1440" step="1" placeholder="Min" aria-label="New Warning Time in Minutes" disabled={locked || !editable.times} value={newTime} aria-invalid={Boolean(timeError)} aria-describedby={timesError ? `${id}-notify-error` : undefined} onChange={(event) => { setNewTime(event.target.value); setTimeError(""); }} />
          <button type="submit" className="sp-btn square" aria-label="Add Warning Time" disabled={locked || !editable.times}><Plus size={16} aria-hidden="true" /></button>
        </form>}
      </div> })}
      {step("waitEmpty", "Wait for an Empty Server", "Holds the update back while players are online.", editable.maxWait, { field: "waitEmpty", error: maxWaitError, control: draft.waitEmpty && <PresetNumber unit="Min" label="Maximum Wait" value={draft.maxWait} presets={[30, 60, 240, 0]} min={0} max={10080} disabled={locked || !editable.maxWait} errorId={maxWaitError ? `${id}-waitEmpty-error` : undefined} format={(minutes) => minutes ? `Up to ${span(minutes)}` : "No Limit"} onChange={(maxWait) => update({ maxWait })} /> })}
      {step("apply", "Install and Restart", draft.apply ? "Takes a backup first, then installs." : "New builds are only detected. You install them yourself.", draft.apply, { field: "apply" })}
      {step("updateConsole", "Update the Console Too", "Installs a newer Console release once the game files are updated.", editable.updateConsole && draft.updateConsole, { field: "updateConsole" })}
      {step("tanks", "Keep Regis Tanks", "When Regis Tanks are enabled, compatible updates keep them enabled. Other updates pause before the Battlegroup stops.", draft.apply, { control: values.regis_tanks_restore && <p className="sp-note">Regis Tanks restore: {values.regis_tanks_restore}</p> })}
    </ol>
    {result && !saving && <div className={`sp-note sp-updates-notice ${result.status === "failed" ? "bad" : "ok"}`} role={result.status === "failed" ? "alert" : "status"}>
      {result.status === "failed" ? <CircleAlert size={17} aria-hidden="true" /> : <CircleCheck size={17} aria-hidden="true" />}
      <div><strong>{formatResultTitle(result.title)}</strong>{result.details && <p>{result.details}</p>}</div>
    </div>}
    {(changes > 0 || saving || saveFailed) && <FloatingBar><div className="sp-updates-bar"><div role="region" aria-label="Unsaved Auto Update Changes">
      <strong className={saving ? "loading-dots" : ""}>{saving ? formatResultTitle("Saving Auto Updates", true) : changes === 0 ? "The Last Save Failed" : `${changes} Unsaved Change${changes === 1 ? "" : "s"}`}</strong>
      <button type="button" className="sp-btn ghost" disabled={saving} onClick={() => { setDraft(saved); setNewTime(""); setTimeError(""); setResult(null); }}>Discard</button>
      <button type="button" className="sp-btn primary" disabled={locked || invalid} onClick={() => void save()}><Save size={16} aria-hidden="true" />Save</button>
    </div></div></FloatingBar>}
  </section>;
}

const span = (minutes: number) => minutes % 60 ? `${minutes} Minutes` : minutes === 60 ? "1 Hour" : `${minutes / 60} Hours`;
