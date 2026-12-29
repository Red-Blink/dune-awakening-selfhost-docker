import { browserTimezone, lastResultLabel, supportedTimezones } from "../../lib/mapSchedules";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Calendar, Pencil, Send, Trash2 } from "lucide-react";
import { adminApi, type PlayerLoginMessage, type ScheduledMapMessage, type ScheduledMapMessageDraft } from "../../api/admin";
import { SettingSwitch } from "../../components/common/SettingSwitch";
import { Empty, MenuButton, toast } from "../../spatial";
import { friendlyMapName } from "../maps/mapNames";
import { friendlyInlineError } from "../players/playerAdminUtils";
import { Banner, TaskFlow } from "./TaskFlow";

type MapOption = { key: string; label: string; chatRegion: string; dimension: number };

// Monday first, with the day numbers the server uses.
const WEEKDAYS = [["Mon", 1], ["Tue", 2], ["Wed", 3], ["Thu", 4], ["Fri", 5], ["Sat", 6], ["Sun", 0]] as const;
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const ALL_MAPS: MapOption = { key: "AllMaps|0", label: "All Maps", chatRegion: "AllMaps", dimension: 0 };

/** The recurring map messages. Changes run one at a time and win over a list that was requested before them. */
export function useMapSchedules() {
  const [schedules, setSchedules] = useState<ScheduledMapMessage[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const revision = useRef(0);
  const load = useCallback(async (silent = false) => {
    const started = revision.current;
    try {
      const response = await adminApi.mapChatSchedules();
      if (started === revision.current) { setSchedules(response.schedules || []); setError(""); }
    } catch (failure) {
      if (!silent) setError(friendlyInlineError(failure));
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (!document.hidden && !running.current) void load(true); }, 30_000);
    return () => window.clearInterval(timer);
  }, [load]);
  async function change(request: () => Promise<{ schedules: ScheduledMapMessage[] }>) {
    if (running.current) throw new Error("Another change is still being saved.");
    running.current = true;
    revision.current += 1;
    setBusy(true);
    try {
      setSchedules((await request()).schedules || []);
      setError("");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return {
    schedules, error, busy,
    save: (draft: ScheduledMapMessageDraft) => change(() => adminApi.saveMapChatSchedule(draft)),
    remove: (id: string) => change(() => adminApi.deleteMapChatSchedule(id)),
    send: (id: string) => change(() => adminApi.runMapChatSchedule(id))
  };
}

export function ScheduleFlow({ schedule, mapOptions, origin, onSave, onClose }: { schedule?: ScheduledMapMessage; mapOptions: MapOption[]; origin: HTMLElement | null; onSave: (draft: ScheduledMapMessageDraft) => Promise<void>; onClose: () => void }) {
  const [draft, setDraft] = useState<ScheduledMapMessageDraft>(() => schedule ? draftOf(schedule) : emptyDraft());
  const timezones = useMemo(supportedTimezones, []);
  const options = [ALL_MAPS, ...mapOptions], target = mapKey(draft.mapName, draft.dimension);
  // A schedule for a map that is offline right now keeps its target.
  if (!options.some(({ key }) => key === target)) options.push({ key: target, label: `${draft.mapName} (${draft.dimension})`, chatRegion: draft.mapName, dimension: draft.dimension });
  const update = (next: Partial<ScheduledMapMessageDraft>) => setDraft((current) => ({ ...current, ...next }));
  const toggleDay = (day: number) => update({ daysOfWeek: draft.daysOfWeek.includes(day) ? draft.daysOfWeek.filter((value) => value !== day) : [...draft.daysOfWeek, day].sort() });
  const when = `${mapLabel(draft, options)}, ${dayText(draft.daysOfWeek).toLowerCase() === "daily" ? "every day" : dayText(draft.daysOfWeek)} at ${draft.time}`;
  return <TaskFlow icon={Calendar} title="Scheduled Message" text="Repeat a map message every day or week." origin={origin} onClose={onClose} onReset={() => setDraft(emptyDraft())} action={schedule ? "Save Schedule" : "Start Schedule"} busyLabel="Saving..."
    run={async () => {
      await onSave({ ...draft, frequency: draft.daysOfWeek.length === ALL_DAYS.length ? "daily" : "weekly" });
      return draft.enabled ? { title: "Schedule Running", text: `${draft.name} is sent at ${draft.time}.` } : { title: "Schedule Saved", text: `${draft.name} stays paused.` };
    }} steps={[
      { title: "What Should It Say?", ok: Boolean(draft.message.trim() && draft.name.trim()), summary: draft.name, body: <><label className="sp-field"><span>Schedule Name</span><input maxLength={80} value={draft.name} placeholder="Evening Reminder" onChange={(event) => update({ name: event.target.value })} /></label>
        <label className="sp-field"><span>Message</span><textarea rows={4} maxLength={500} value={draft.message} placeholder="Your message here" onChange={(event) => update({ message: event.target.value })} /></label></> },
      { title: "Where and When?", ok: draft.daysOfWeek.length > 0 && Boolean(draft.time && draft.timezone.trim()), summary: when, body: <><div className="sp-field" role="group" aria-label="Send On"><span>Send On</span><div className="sp-at-days">{WEEKDAYS.map(([label, day]) => <button type="button" key={label} aria-pressed={draft.daysOfWeek.includes(day)} onClick={() => toggleDay(day)}>{label}</button>)}</div></div>
        <div className="sp-form"><label className="sp-field"><span>Map</span><select value={target} onChange={(event) => { const option = options.find(({ key }) => key === event.target.value); if (option) update({ mapName: option.chatRegion, dimension: option.dimension }); }}>{options.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}</select></label>
          <label className="sp-field"><span>Time</span><input type="time" step="60" value={draft.time} onChange={(event) => update({ time: event.target.value })} /></label>
          <label className="sp-field"><span>Timezone</span><input list="map-message-timezones" value={draft.timezone} placeholder="UTC" onChange={(event) => update({ timezone: event.target.value })} /><datalist id="map-message-timezones">{timezones.map((timezone) => <option key={timezone} value={timezone} />)}</datalist></label></div></> },
      { title: schedule ? "Check and Save" : "Check and Start", ok: true, summary: "", body: <><Banner title={draft.name} body={draft.message} /><p className="muted">{when} ({draft.timezone}). Players read the message in the map chat.</p></> }
    ]} />;
}

const LOGIN_STATUS: Record<PlayerLoginMessage["status"], string> = { pending: "on next login", sending: "sending now", sent: "sent", failed: "failed", cancelled: "cancelled" };

/** Everything that is going to be sent: recurring map messages and private notes for the next login. */
export function PlannedMessages({ schedules, scheduleError, busy, login, loginError, mapOptions, showFinished, onSave, onRemove, onSend, onEdit, onCancelLogin }: {
  schedules: ScheduledMapMessage[] | null; scheduleError: string; busy: boolean; login: PlayerLoginMessage[]; loginError: string; mapOptions: MapOption[]; showFinished: boolean;
  onSave: (draft: ScheduledMapMessageDraft) => Promise<void>; onRemove: (id: string) => Promise<void>; onSend: (id: string) => Promise<void>; onEdit: (schedule: ScheduledMapMessage) => void; onCancelLogin: (id: string) => Promise<void>;
}) {
  const options = [ALL_MAPS, ...mapOptions];
  async function act(run: () => Promise<void>, title: string, text: string, undo?: () => Promise<void>) {
    try { await run(); toast(title, { text, undo: undo && (() => act(undo, "Change Undone", text)) }); } catch (failure) { toast("That Did Not Work", { text: friendlyInlineError(failure), tone: "danger" }); }
  }
  const notes = login.filter(({ status }) => showFinished || status === "pending" || status === "sending" || status === "failed");
  return <div className="sp-at-queue">
    {[scheduleError, loginError].filter(Boolean).map((error) => <p className="sp-note bad" role="alert" key={error}>{error}</p>)}
    {!schedules && !scheduleError ? <p className="muted loading-dots" role="status">Loading Messages</p> : !schedules?.length && !notes.length ? <Empty icon={Calendar} title="Nothing Planned">Scheduled and login messages appear here.</Empty> : <>
      {schedules?.map((schedule) => { const { id: _id, ...copy } = draftOf(schedule); void _id; return <div className={`sp-at-q ${schedule.enabled ? "" : "off"}`} key={schedule.id}><div><strong id={`schedule-${schedule.id}`} data-no-translate>{schedule.name || "Map Message"}</strong><p className="sp-small" dir="auto" data-no-translate>{schedule.message}</p>
        <small title={`${dayText(schedule.frequency === "daily" ? ALL_DAYS : schedule.daysOfWeek)} at ${schedule.time} · ${schedule.timezone}`}>{mapLabel(schedule, options)} · {schedule.enabled ? formatScheduleDate(schedule.nextRunAt, schedule.timezone) : "Paused"}</small>{schedule.lastError && <small className="sp-bad">{schedule.lastError}</small>}</div>
        <SettingSwitch labelledBy={`schedule-${schedule.id}`} checked={schedule.enabled} disabled={busy} onChange={(enabled) => void act(() => onSave({ ...draftOf(schedule), enabled }), enabled ? "Schedule Running" : "Schedule Paused", schedule.name, () => onSave({ ...draftOf(schedule), enabled: !enabled }))} />
        <MenuButton className="ghost sm" text="Actions" label={`Actions for ${schedule.name}`} disabled={busy} items={[{ label: "Send Now", icon: Send, run: () => void act(() => onSend(schedule.id), "Message Sent", schedule.name) }, { label: "Edit", icon: Pencil, note: lastResultLabel(schedule), run: () => onEdit(schedule) },
          { label: "Delete", icon: Trash2, danger: true, run: () => void act(() => onRemove(schedule.id), "Schedule Deleted", schedule.name, () => onSave(copy)) }]} /></div>; })}
      {notes.map((note) => <div className={`sp-at-q ${note.status === "pending" || note.status === "sending" ? "" : "off"}`} key={note.id}><div><strong>Private Message</strong>{note.message && <p className="sp-small" dir="auto" data-no-translate>{note.message}</p>}<small title={new Date(note.finishedAt || note.createdAt).toLocaleString()}>For <span data-no-translate>{note.recipientName}</span>, {LOGIN_STATUS[note.status]}</small>{note.error && <small className="sp-bad">{note.error}</small>}</div>
        {note.status === "pending" && <MenuButton className="ghost sm" text="Actions" label={`Actions for the message to ${note.recipientName}`} items={[{ label: "Cancel Message", icon: Trash2, danger: true, run: () => void act(() => onCancelLogin(note.id), "Message Canceled", note.recipientName) }]} />}</div>)}</>}
  </div>;
}

function draftOf(schedule: ScheduledMapMessage): ScheduledMapMessageDraft {
  return { id: schedule.id, name: schedule.name, enabled: schedule.enabled, mapName: schedule.mapName, dimension: schedule.dimension, message: schedule.message, frequency: schedule.frequency, daysOfWeek: schedule.frequency === "daily" ? ALL_DAYS : [...schedule.daysOfWeek], time: schedule.time, timezone: schedule.timezone };
}

function emptyDraft(): ScheduledMapMessageDraft {
  return { name: "", enabled: true, mapName: ALL_MAPS.chatRegion, dimension: ALL_MAPS.dimension, message: "", frequency: "daily", daysOfWeek: ALL_DAYS, time: "20:00", timezone: browserTimezone() };
}

const mapKey = (mapName: string, dimension: number) => `${mapName}|${dimension}`;
const mapLabel = ({ mapName, dimension }: { mapName: string; dimension: number }, options: MapOption[]) => options.find((option) => option.key === mapKey(mapName, dimension))?.label.replace(/ \([^()]*\)$/, "") || `${friendlyMapName(mapName)}${dimension ? ` (${dimension})` : ""}`;
const dayText = (days: number[]) => days.length === ALL_DAYS.length ? "Daily" : WEEKDAYS.filter(([, day]) => days.includes(day)).map(([label]) => label).join(", ");

function formatScheduleDate(value: string, timezone: string) {
  const date = new Date(value);
  if (!value || !Number.isFinite(date.getTime())) return "Not scheduled";
  return new Intl.DateTimeFormat(undefined, { timeZone: timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(date);
}
