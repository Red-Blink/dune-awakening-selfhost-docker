import { errorText, parseKeyValueText } from "../../lib/display";
import { useEffect, useRef, useState } from "react";
import { Clock, MoonStar, Save } from "lucide-react";
import { serverApi } from "../../api/server";
import { SettingSwitch } from "../../components/common/SettingSwitch";
import { Empty, Setting, toast } from "../../spatial";
import { finishedTask } from "../../lib/tasks";
import { nextDailyAt } from "./homeTimelineData";
import { LoadingStatus } from "../../spatial/LoadingStatus";

const number = (value: string | undefined, fallback: number) => Number(value?.match(/\d+/)?.[0] ?? fallback);
const NOTICES = [5, 15, 30, 60];
const CLOCK = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
type Daily = { on: boolean; time: string; notice: number };

/** The daily restart and the restart after an address change: the same two schedules as in Admin Tools. */
export function ScheduledRestart({ disabled, onBusy }: { disabled: boolean; onBusy: (busy: boolean) => void }) {
  const [daily, setDaily] = useState<Daily | null>(null);
  // What the fields show. Nothing runs before it is saved.
  const [draft, setDraft] = useState<Daily | null>(null);
  const [address, setAddress] = useState<{ on: boolean; interval: number; notice: number } | null>(null);
  const [offset, setOffset] = useState(() => -new Date().getTimezoneOffset());
  const [saving, setSaving] = useState<"" | "daily" | "address">("");
  const [error, setError] = useState("");
  const mounted = useRef(true);

  async function readDaily() {
    const read = parseKeyValueText((await serverApi.restartSchedule()).stdout || "");
    const time = read.restart_time?.match(/^\d{1,2}:\d{2}/)?.[0].padStart(5, "0") || "05:00";
    const next = { on: /^true$/i.test(read.scheduled_restart_enabled || "") && /^active$/i.test(read.systemd_timer || ""), time, notice: number(read.notify_players_before, 15) };
    if (mounted.current) { setDaily(next); setDraft(next); }
    return next;
  }
  async function readAddress() {
    const read = parseKeyValueText((await serverApi.ipChangeRestart()).stdout || "");
    const next = { on: /^true$/i.test(read.public_ip_change_restart_enabled || "") && /^active$/i.test(read.systemd_timer || ""), interval: number(read.check_interval, 5), notice: number(read.in_game_notice, 1) };
    if (mounted.current) setAddress(next);
    return next;
  }
  useEffect(() => {
    mounted.current = true;
    void readDaily().catch((reason) => { if (mounted.current) setError(errorText(reason)); });
    void readAddress().catch(() => undefined);
    void Promise.resolve().then(() => serverApi.performanceHistory()).then((result) => { if (mounted.current && Number.isFinite(result?.utcOffsetMinutes)) setOffset(result.utcOffsetMinutes); }).catch(() => undefined);
    return () => { mounted.current = false; };
  }, []);

  async function change(kind: "daily" | "address", work: () => Promise<string>) {
    setSaving(kind); onBusy(true); setError("");
    try {
      const problem = await work();
      if (problem) throw new Error(problem);
      toast("Schedule Saved Successfully");
    } catch (reason) {
      await (kind === "daily" ? readDaily() : readAddress()).catch(() => undefined);
      if (mounted.current) setError(errorText(reason));
    } finally {
      onBusy(false);
      if (mounted.current) setSaving("");
    }
  }
  const saveDaily = (next: Daily) => change("daily", async () => {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(next.time)) return "Restart time must be a valid 24-hour time, for example 05:00 or 23:30.";
    const final = await finishedTask((await serverApi.saveRestartSchedule({ enabled: next.on, time: next.time, notifyMinutes: next.notice })).task);
    const stored = await readDaily();
    // The timer on the host does the work: a saved schedule without it would never run.
    return final.status !== "succeeded" ? final.errorMessage || "The schedule was not saved." : stored.on !== next.on ? "The host timer could not be changed. Check the server's systemd service." : "";
  });
  const saveAddress = (on: boolean) => change("address", async () => {
    if (!address) return "";
    setAddress({ ...address, on });
    const final = await finishedTask((await serverApi.saveIpChangeRestart({ enabled: on, intervalMinutes: address.interval, notifyMinutes: address.notice })).task);
    const stored = await readAddress();
    return final.status !== "succeeded" ? final.errorMessage || "The schedule was not saved." : stored.on !== on ? "The host timer could not be changed. Check the server's systemd service." : "";
  });
  const locked = disabled || Boolean(saving) || !daily;
  const next = daily?.on ? nextDailyAt(daily.time, offset, Date.now()) : null;
  const elsewhere = next !== null && -new Date(next).getTimezoneOffset() !== offset;
  const changed = Boolean(daily && draft && (daily.on !== draft.on || daily.time !== draft.time || daily.notice !== draft.notice));
  const edit = (part: Partial<Daily>) => setDraft((current) => current && { ...current, ...part });
  // Switching on only opens the fields. Switching off ends a running schedule at once.
  const toggle = (on: boolean) => { if (!daily) return; if (on || !daily.on) setDraft({ ...daily, on }); else void saveDaily({ ...daily, on: false }); };
  const open = Boolean(draft?.on);

  return <section className="sp-card sp-stack sp-server-schedule" aria-labelledby="scheduled-restart-title">
    <div className="sp-card-head"><Clock size={18} aria-hidden="true" /><h2 id="scheduled-restart-title">Scheduled Restart</h2><span className="sp-push"><SettingSwitch labelledBy="scheduled-restart-title" checked={open} disabled={locked} onChange={toggle} /></span></div>
    {error && <p className="sp-note bad" role="alert">{error}</p>}
    {!draft ? !error && <LoadingStatus label="Loading Restart Schedule" /> : <div className="sp-schedule-states">
      {/* Both states keep their place, so the card has the same height in either of them. */}
      <form className="sp-stack" hidden={!open} onSubmit={(event) => { event.preventDefault(); if (changed) void saveDaily(draft); }}>
        <div>{next ? <strong className="sp-server-big">{new Date(next + offset * 60000).toLocaleString(undefined, { weekday: "long", day: "numeric", month: "short", ...CLOCK, timeZone: "UTC" })}</strong> : <strong className="sp-server-big">Not Scheduled Yet</strong>}
          <p className="muted">{saving === "daily" ? <span className="loading-dots">Saving Schedule</span> : !next ? "Choose a time and save to start the schedule." : <>Repeats every day, server time.{elsewhere && <> For you that is <span className="sp-num" data-no-translate>{new Date(next).toLocaleTimeString(undefined, CLOCK)}</span>.</>}</>}</p></div>
        <div className="sp-form">
          <label className="sp-field"><span>Time</span><input type="time" step="60" value={draft.time} disabled={locked} onChange={(event) => edit({ time: event.target.value })} /></label>
          <label className="sp-field"><span>Warn Players</span><select value={draft.notice} disabled={locked} onChange={(event) => edit({ notice: Number(event.target.value) })}>{[...new Set([...NOTICES, draft.notice])].sort((a, b) => a - b).map((minutes) => <option key={minutes} value={minutes}>{minutes} Minutes</option>)}</select></label>
        </div>
        <button type="submit" className="sp-btn" disabled={locked || !changed}><Save size={16} aria-hidden="true" />Save Schedule</button>
      </form>
      <div hidden={open}><Empty icon={MoonStar} title="No Restart Scheduled">Turn the schedule on to restart the Battlegroup at a quiet hour.</Empty></div>
    </div>}
    {address && <Setting id="ip-change-restart" title="Restart When the Public IP Changes" note={<>For servers on a dynamic address. Checked every {address.interval} minutes.</>} checked={address.on} disabled={disabled || Boolean(saving)} onChange={(on) => { void saveAddress(on); }} />}
  </section>;
}
