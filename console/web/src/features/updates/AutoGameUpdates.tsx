import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Check, CircleAlert, CircleCheck, Minus, Plus, Save, TriangleAlert, X } from "lucide-react";
import { formatSecondsDuration } from "../maps/settingDuration";
import { SettingSwitch } from "../../components/common/SettingSwitch";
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
  const steps: { title: string; detail: ReactNode; on: boolean }[] = [
    { title: "Check Steam", on: true, detail: !draft.enabled ? "Skipped" : intervalMinutes ? `Every ${formatSecondsDuration(String(intervalMinutes * 60))}` : "Interval missing" },
    { title: "Warn Players", on: editable.times, detail: !editable.times ? "Skipped" : next.times.length ? <>{next.times.join(", ")} min before</> : "No times set" },
    { title: "Wait for Empty Server", on: editable.maxWait, detail: !editable.maxWait ? "Skipped" : maxWaitMinutes === null ? "Limit missing" : maxWaitMinutes ? `Up to ${formatSecondsDuration(String(maxWaitMinutes * 60))}` : "No time limit" },
    { title: "Install and Restart", on: draft.apply, detail: draft.enabled && draft.apply ? "Game servers restart" : "You install it yourself" },
    { title: "Update Console", on: editable.updateConsole && draft.updateConsole, detail: editable.updateConsole && draft.updateConsole ? "If a newer release exists" : "Skipped" }
  ];
  const summary = loadError ? "Could not load this section."
    : !status ? "Checking the current settings."
    : !draft.enabled ? "Off. Your server is not checked or updated on its own."
    : timerMissing || timerStalled ? "On, but not running."
    : draft.apply ? "On. New game builds are installed automatically."
    : "On. New builds are detected, and you install them yourself.";

  const row = (key: string, title: string, help: string, control: ReactNode, options: { enabled?: boolean; sub?: boolean; labelFor?: string; error?: string } = {}) =>
    <div className={`updates-setting ${options.sub ? "sub" : ""} ${options.enabled === false ? "is-disabled" : ""}`}>
      <div>
        {options.labelFor ? <label htmlFor={options.labelFor}>{title}</label> : <strong id={`${id}-${key}`}>{title}</strong>}
        <p>{help}</p>
      </div>
      {control}
      {options.error && <p className="updates-setting-error" id={`${id}-${key}-error`} role="alert">{options.error}</p>}
    </div>;
  const toggle = (key: "apply" | "notify" | "waitEmpty" | "updateConsole", title: string, help: string) =>
    row(key, title, help, <SettingSwitch labelledBy={`${id}-${key}`} checked={draft[key]} disabled={locked || !editable[key]} onChange={(checked) => update({ [key]: checked })} />, { enabled: editable[key] });
  const minutesRow = (key: "interval" | "maxWait", title: string, help: string, min: number, max: number, error: string, sub = false) =>
    row(key, title, help, <span className="updates-minutes">
      <input id={`${id}-${key}-input`} type="number" min={min} max={max} step="1" disabled={locked || !editable[key]} value={draft[key]} aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-${key}-error` : undefined} onChange={(event) => update({ [key]: event.target.value })} />
      <em>min</em>
    </span>, { enabled: editable[key], sub, labelFor: `${id}-${key}-input`, error });

  return <section className="updates-auto" aria-labelledby={`${id}-title`}>
    <div className="updates-auto-heading">
      <div><h3 id={`${id}-title`}>Automatic Game Updates</h3><p>{summary}</p></div>
      <SettingSwitch labelledBy={`${id}-title`} checked={draft.enabled} disabled={locked} onChange={(enabled) => update({ enabled })} />
    </div>
    {loadError && <div className="updates-notice" role="alert">
      {loadError !== summary && <p>{loadError}</p>}
      <button onClick={() => { setLoadError(""); setCheckAttempt((attempt) => attempt + 1); }}>Retry Status Check</button>
    </div>}
    {(timerMissing || timerUnhealthy) && <div className="updates-notice" role="status">
      <TriangleAlert size={18} aria-hidden="true" />
      {timerMissing
        ? <p><strong>The update timer is not running, so no checks happen.</strong> <span>Timer status: {values.systemd_timer ? formatTimerStatus(values.systemd_timer) : "Not Installed"}</span></p>
        : <p><strong>The update timer needs a repair.</strong> {timer.warnings.map((warning) => <span key={warning}>{warning} </span>)}</p>}
      {changes === 0 && <button disabled={locked || invalid} onClick={() => void save()}>{timerMissing ? "Install Timer" : "Repair Timer"}</button>}
    </div>}
    <ol className="updates-flow" aria-label="What Happens When an Update Is Found">
      {steps.map((step) => {
        const active = running && step.on;
        return <li key={step.title} className={active ? "active" : ""}>
          <div className="updates-flow-marker"><i>{active ? <Check size={16} strokeWidth={3} aria-hidden="true" /> : <Minus size={16} aria-hidden="true" />}</i><em>{active ? "Active" : "Off"}</em></div>
          <strong>{step.title}</strong><span>{step.detail}</span>
        </li>;
      })}
    </ol>
    <div className="updates-settings">
      {minutesRow("interval", "Check for Updates Every", "From 5 to 1440 minutes.", 5, 1440, intervalError)}
      {toggle("apply", "Apply Update When Found", "When off, updates are only detected. You install them yourself above.")}
      {toggle("notify", "Warn Players Before Restart", "Sends an in-game message at each warning time. Skipped when nobody is online.")}
      {row("times", "Warning Times", "Minutes before the restart, up to 12.",
        <div className="updates-times" role="group" aria-labelledby={`${id}-times`}>
          {draft.times.map((minutes) => <span className="updates-time" key={minutes}>{minutes} min<button type="button" aria-label={`Remove ${minutes} min`} disabled={locked || !editable.times} onClick={() => { update({ times: draft.times.filter((entry) => entry !== minutes) }); newTimeRef.current?.focus(); }}><X size={15} aria-hidden="true" /></button></span>)}
          {draft.times.length < MAX_WARNING_TIMES && <form onSubmit={addTime} noValidate>
            <input ref={newTimeRef} type="number" min="1" max="1440" step="1" placeholder="Min" aria-label="New Warning Time in Minutes" disabled={locked || !editable.times} value={newTime} aria-invalid={Boolean(timeError)} aria-describedby={timesError ? `${id}-times-error` : undefined} onChange={(event) => { setNewTime(event.target.value); setTimeError(""); }} />
            <button type="submit" disabled={locked || !editable.times}><Plus size={15} aria-hidden="true" />Add</button>
          </form>}
        </div>,
        { enabled: editable.times, sub: true, error: timesError })}
      {toggle("waitEmpty", "Wait Until Server Is Empty", "Holds the update back while players are online.")}
      {minutesRow("maxWait", "Maximum Wait", "The update is applied after this time even if players are online. Use 0 to wait without a limit.", 0, 10080, maxWaitError, true)}
      {toggle("updateConsole", "Update the Console After a Game Update", "Installs a newer Dune Docker release once the game files are updated. When off, the Console is never updated automatically.")}
      <div className="updates-setting"><div>
        <strong>Regis Tanks</strong>
        <p>When Regis Tanks are enabled, compatible updates keep them enabled. Other updates pause before the Battlegroup stops.</p>
        {values.regis_tanks_restore && <p className="danger-note">Regis Tanks restore: {values.regis_tanks_restore}</p>}
      </div></div>
    </div>
    {(changes > 0 || saving || saveFailed) && <div className="modifier-save-bar updates-save-bar" role="region" aria-label="Unsaved Auto Update Changes">
      <strong className={saving ? "loading-dots" : ""}>{saving ? formatResultTitle("Saving Auto Updates", true) : changes === 0 ? "The Last Save Failed" : `${changes} Unsaved Change${changes === 1 ? "" : "s"}`}</strong>
      <button className="secondary" disabled={saving} onClick={() => { setDraft(saved); setNewTime(""); setTimeError(""); setResult(null); }}>Discard Changes</button>
      <button className="updates-primary" disabled={locked || invalid} onClick={() => void save()}><Save size={16} aria-hidden="true" />Save Auto Updates</button>
    </div>}
    {result && !saving && <div className={`updates-save-result ${result.status === "failed" ? "failed" : ""}`} role={result.status === "failed" ? "alert" : "status"}>
      {result.status === "failed" ? <CircleAlert size={17} aria-hidden="true" /> : <CircleCheck size={17} aria-hidden="true" />}
      <div><strong>{formatResultTitle(result.title)}</strong>{result.details && <p>{result.details}</p>}</div>
    </div>}
  </section>;
}
