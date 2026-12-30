import { useEffect, useState } from "react";
import { Power } from "lucide-react";
import { api, post } from "../../api/client";
import { playersApi } from "../../api/players";
import { setupApi, type Task } from "../../api/setup";
import { InfoTooltip } from "../../components/common/DisplayPrimitives";

type TankStatus = { enabled: boolean; supported: boolean; build: string; applying: boolean; error: string; queuedEntryId?: string | null; queuedEnabled?: boolean | null };
type Confirm = (message: string, options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }) => Promise<boolean>;

export function ExperimentalFeatures({ confirmAction }: { confirmAction: Confirm }) {
  const [status, setStatus] = useState<TankStatus | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [requestedEnabled, setRequestedEnabled] = useState<boolean | null>(null);
  const [queuedEntry, setQueuedEntry] = useState<string | null>(null);
  const busy = submitting || Boolean(queuedEntry) || status?.applying || task?.status === "queued" || task?.status === "running";
  const displayedEnabled = busy ? requestedEnabled ?? status?.queuedEnabled ?? status?.enabled : status?.enabled;
  useEffect(() => { if (!busy) setRequestedEnabled(null); }, [busy]);
  const errorMessage = error || status?.error || ((task?.status === "failed" || task?.status === "cancelled") ? task.errorMessage || "Tank settings could not be applied." : "");
  const refresh = () => api<TankStatus>("/api/settings/experimental-tanks").then((next) => {
    setStatus(next);
    setQueuedEntry(next.queuedEntryId || null);
  }).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  useEffect(() => { void refresh(); }, []);
  useEffect(() => {
    if (task) return;
    const timer = window.setInterval(() => { void refresh(); }, 2000);
    return () => window.clearInterval(timer);
  }, [status?.applying, task?.id]);
  useEffect(() => {
    if (!task || !busy) return;
    const timer = window.setInterval(() => {
      void setupApi.task(task.id).then(({ task: next }) => {
        setTask(next);
        if (next.status !== "running" && next.status !== "queued") void refresh();
      }).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    }, 2000);
    return () => window.clearInterval(timer);
  }, [task?.id, busy]);
  async function change(enabled: boolean) {
    if (!(await confirmAction(`${enabled ? "Enable" : "Disable"} Regis Tanks? Every running Hagga Sietch will restart and disconnect its players. Other maps will not restart.${enabled ? "" : " All Tanks in Hagga Basin will be deleted."}`, {
      title: `${enabled ? "Enable" : "Disable"} Regis Tanks`, confirmLabel: "Apply And Restart Hagga", danger: true
    }))) return;
    setError("");
    setTask(null);
    setRequestedEnabled(enabled);
    setSubmitting(true);
    try {
      const result = await post<{ task?: Task; queued?: boolean; entryId?: string }>("/api/settings/experimental-tanks", { enabled, confirmRestart: true });
      if (result.queued && result.entryId) setQueuedEntry(result.entryId);
      else if (result.task) setTask(result.task);
      else throw new Error("Tank settings could not be started. Refresh and try again.");
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setSubmitting(false); }
  }
  // Players the restart would disconnect. Unknown without permission to list them.
  const [online, setOnline] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    playersApi.online().then(({ rows }) => { if (active) setOnline(rows.filter((row) => /^(haggabasin|survival_1)$/i.test(String(row.map ?? ""))).length); }).catch(() => undefined);
    return () => { active = false; };
  }, [status?.enabled]);
  return <article className={`sp-card flush sp-feat ${!status ? "loading" : displayedEnabled ? "enabled" : "disabled"}`} aria-labelledby="regis-tanks-title" aria-busy={busy}>
    <img src="/images/features/regis-tank.jpg" alt="Regis Tanks in the desert" width={1672} height={941} />
    <div className="sp-feat-body">
      <div className="sp-flex between"><h2 id="regis-tanks-title">Regis Tanks</h2><span className="sp-flex"><InfoTooltip id="experimental-tanks-help" label="About Regis Tanks" portal>Game updates keep Tanks enabled when the new build is compatible. If compatibility cannot be verified, the update pauses before shutdown. Disabling Tanks restores the original Hagga image and can remove existing Tank vehicles.</InfoTooltip>
        <span className={`sp-badge ${busy ? "warn" : status?.enabled ? "ok" : ""}`} role="status">{queuedEntry ? "Restart Queued" : busy ? <span className="loading-dots">Applying Changes</span> : !status ? <span className="loading-dots">Loading</span> : status.enabled ? "Enabled" : "Disabled"}</span></span></div>
      <p className="muted">{status?.enabled ? "Tanks can be built and driven in Hagga Basin. Turning this off deletes every tank there." : status?.supported ? "Adds drivable tanks to Hagga Basin. Compatible with the current game build." : "Adds drivable tanks to Hagga Basin."}</p>
      {queuedEntry && <p className="sp-note">Hagga will restart after the countdown. See Restart Queue in Admin Tools.</p>}
      {status && !status.supported && <p className="sp-note bad">This game build is not supported. Tanks cannot be enabled until a compatible patch is available.</p>}
      {errorMessage && <p role="alert" className="sp-note bad">{errorMessage}</p>}
      <div className="sp-flex between"><button type="button" className={`sp-btn ${status?.enabled ? "danger" : "primary"}`} disabled={!status || busy || (!status.supported && !status.enabled)} onClick={() => { void change(!status?.enabled); }}><Power size={16} aria-hidden="true" />{busy ? displayedEnabled ? "Enabling..." : "Disabling..." : status?.enabled ? "Disable Regis Tanks" : "Enable Regis Tanks"}</button>
        <small>Restarts Hagga Basin{online !== null && `, ${online} ${online === 1 ? "player" : "players"} online`}</small></div>
      {task && <details className="sp-more technical-details"><summary>Operation Log</summary><pre>{task.logLines.map((line) => line.line).join("\n")}</pre></details>}
    </div>
  </article>;
}
