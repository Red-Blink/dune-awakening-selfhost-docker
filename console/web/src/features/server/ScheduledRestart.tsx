import { errorText, parseKeyValueText } from "../../lib/display";
import { useEffect, useRef, useState } from "react";
import { Clock, MoonStar } from "lucide-react";
import { serverApi } from "../../api/server";
import { SettingSwitch } from "../../components/common/SettingSwitch";
import { Empty, Segments, Setting, toast } from "../../spatial";
import { finishedTask } from "../../lib/tasks";
import { nextDailyAt } from "./homeTimelineData";
import { LoadingStatus } from "../../spatial/LoadingStatus";

const number = (value: string | undefined, fallback: number) => Number(value?.match(/\d+/)?.[0] ?? fallback);
const NOTICES = [5, 15, 30, 60];

/** The daily restart and the restart after an address change: the same two schedules as in Admin Tools. */
export function ScheduledRestart({ disabled, onBusy }: { disabled: boolean; onBusy: (busy: boolean) => void }) {
  const [daily, setDaily] = useState<{ on: boolean; time: string; notice: number } | null>(null);
  const [address, setAddress] = useState<{ on: boolean; interval: number; notice: number } | null>(null);
  const [offset, setOffset] = useState(() => -new Date().getTimezoneOffset());
  const [time, setTime] = useState("");
  const [saving, setSaving] = useState<"" | "daily" | "address">("");
  const [error, setError] = useState("");
  const mounted = useRef(true);

  async function readDaily() {
    const read = parseKeyValueText((await serverApi.restartSchedule()).stdout || "");
    const time = read.restart_time?.match(/^\d{1,2}:\d{2}/)?.[0].padStart(5, "0") || "05:00";
    const next = { on: /^true$/i.test(read.scheduled_restart_enabled || "") && /^active$/i.test(read.systemd_timer || ""), time, notice: number(read.notify_players_before, 15) };
    if (mounted.current) { setDaily(next); setTime(next.time); }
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
  const saveDaily = (next: { on: boolean; time: string; notice: number }) => change("daily", async () => {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(next.time)) return "Restart time must be a valid 24-hour time, for example 05:00 or 23:30.";
    setDaily(next);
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
  const commit = () => { if (daily && time && time !== daily.time) void saveDaily({ ...daily, time }); };

  return <section className="sp-card sp-stack sp-server-schedule" aria-labelledby="scheduled-restart-title">
    <div className="sp-card-head"><Clock size={18} aria-hidden="true" /><h2 id="scheduled-restart-title">Scheduled Restart</h2><span className="sp-push"><SettingSwitch labelledBy="scheduled-restart-title" checked={Boolean(daily?.on)} disabled={locked} onChange={(on) => { if (daily) void saveDaily({ ...daily, time: time || daily.time, on }); }} /></span></div>
    {error && <p className="sp-note bad" role="alert">{error}</p>}
    {!daily ? !error && <LoadingStatus label="Loading Restart Schedule" /> : daily.on ? <>
      <div><strong className="sp-server-big">{next ? new Date(next).toLocaleString(undefined, { weekday: "long", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : daily.time}</strong><p className="muted">{saving === "daily" ? <span className="loading-dots">Saving Schedule</span> : <>Players are warned {daily.notice} minutes before.</>}</p></div>
      <div className="sp-form">
        <div className="sp-field"><span>Repeat</span><Segments items={[{ id: "daily", label: "Daily" }]} value="daily" onChange={() => undefined} label="Repeat" /></div>
        <label className="sp-field"><span>Time</span><input type="time" step="60" value={time} disabled={locked} onChange={(event) => setTime(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === "Enter") commit(); }} /></label>
        <label className="sp-field"><span>Warn Players</span><select value={daily.notice} disabled={locked} onChange={(event) => { void saveDaily({ ...daily, notice: Number(event.target.value) }); }}>{[...new Set([...NOTICES, daily.notice])].sort((a, b) => a - b).map((minutes) => <option key={minutes} value={minutes}>{minutes} Minutes</option>)}</select></label>
      </div></> : <Empty icon={MoonStar} title="No Restart Scheduled">Turn the schedule on to restart the Battlegroup at a quiet hour.</Empty>}
    {address && <Setting id="ip-change-restart" title="Restart When the Public IP Changes" note={<>For servers on a dynamic address. Checked every {address.interval} minutes.</>} checked={address.on} disabled={disabled || Boolean(saving)} onChange={(on) => { void saveAddress(on); }} />}
  </section>;
}
