import { browserTimezone, lastResultLabel, supportedTimezones } from "../../lib/mapSchedules";
import { useEffect, useRef, useState, useMemo } from "react";
import { Calendar, LogIn, LogOut, Megaphone, MessageCircle, Scroll, Trash2, TriangleAlert, type LucideIcon } from "lucide-react";
import { adminApi, type MessageOfTheDaySettings, type PlayerAnnouncementSettings, type ScheduledMapMessage, type ScheduledMapMessageDraft } from "../../api/admin";
import { friendlyApiError } from "../../api/client";
import { SettingSwitch } from "../../components/common/SettingSwitch";
import { Dialog, Empty, Expand, openable, PulseButton, RunButton, Segments, toast } from "../../spatial";
import { chatRegion, splitContext, type ChatChannel, type SentMessage } from "./chatChannels";
import { TEMPLATES } from "./ChatConversation";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const cols = (value: string) => ({ "--sp-cols": value }) as React.CSSProperties;

/** How players see it: a banner across the screen, or a line in the map chat. */
function InGame({ style, title, text, where }: { style: "broadcast" | "chat"; title?: string; text: string; where: string }) {
  return <div className="sp-chat-game" aria-hidden="true">{style === "chat"
    ? <div className="line"><span>[{where}]</span> <strong>Server:</strong> {text || "Your message"}</div>
    : <div className="cast"><strong>{title || "Title"}</strong><p>{text || "Your message"}</p></div>}</div>;
}
const Problem = ({ text }: { text: string }) => text ? <div className="sp-note bad" role="alert"><TriangleAlert size={17} aria-hidden="true" /><span>{text}</span></div> : null;

function ruleLabel(schedule: Pick<ScheduledMapMessage, "frequency" | "daysOfWeek">) {
  return schedule.frequency === "daily" ? "Every Day" : schedule.daysOfWeek.map((day) => WEEKDAYS[day]).join(", ");
}
function nextRun(schedule: ScheduledMapMessage) {
  const at = new Date(schedule.nextRunAt);
  if (!schedule.enabled) return "Turned Off";
  if (!schedule.nextRunAt || !Number.isFinite(at.getTime())) return "Not Scheduled";
  return new Intl.DateTimeFormat(undefined, { timeZone: schedule.timezone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(at);
}
const draftOf = ({ id, name, enabled, mapName, dimension, message, frequency, daysOfWeek, time, timezone }: ScheduledMapMessage): ScheduledMapMessageDraft => ({ id, name, enabled, mapName, dimension, message, frequency, daysOfWeek: [...daysOfWeek], time, timezone });
function targetName(mapName: string, dimension: number, channels: ChatChannel[]) {
  return mapName === "AllMaps" ? "All Maps" : channels.find((channel) => channel.kind === "Map" && channel.context === `${chatRegion(mapName)}.${dimension}`)?.name || `${mapName} (${dimension})`;
}

function TargetSelect({ value, all, channels, onChange }: { value: string; all: boolean; channels: ChatChannel[]; onChange: (value: string) => void }) {
  const maps = channels.filter((channel) => channel.kind === "Map");
  return <label className="sp-field"><span>Map</span><select value={value} onChange={(event) => onChange(event.target.value)}>
    {all && <option value="AllMaps.0">All Maps</option>}
    {maps.map((channel) => <option key={channel.id} value={channel.context}>{channel.name}</option>)}
    {value !== "AllMaps.0" && !maps.some((channel) => channel.context === value) && <option value={value}>{targetName(splitContext(value).region, splitContext(value).dimension, channels)}</option>}
  </select></label>;
}

function RepeatFields({ draft, onChange }: { draft: ScheduledMapMessageDraft; onChange: (change: Partial<ScheduledMapMessageDraft>) => void }) {
  const timezones = useMemo(supportedTimezones, []);
  return <>
    <div className="sp-form">
      <label className="sp-field"><span>Days</span><select value={draft.frequency} onChange={(event) => onChange({ frequency: event.target.value as "daily" | "weekly" })}><option value="daily">Every Day</option><option value="weekly">Chosen Days</option></select></label>
      <label className="sp-field"><span>Time</span><input type="time" value={draft.time} onChange={(event) => onChange({ time: event.target.value })} /></label>
      <label className="sp-field"><span>Timezone</span><input list="chat-timezones" value={draft.timezone} onChange={(event) => onChange({ timezone: event.target.value })} /><datalist id="chat-timezones">{timezones.map((name) => <option key={name} value={name} />)}</datalist></label>
    </div>
    {draft.frequency === "weekly" && <div className="sp-chat-days" role="group" aria-label="Send On">{WEEKDAYS.map((label, day) => <button type="button" key={label} aria-pressed={draft.daysOfWeek.includes(day)} onClick={() => onChange({ daysOfWeek: draft.daysOfWeek.includes(day) ? draft.daysOfWeek.filter((value) => value !== day) : [...draft.daysOfWeek, day].sort() })}>{label}</button>)}</div>}
  </>;
}

export type ComposePreset = { style: "broadcast" | "chat"; title?: string; text?: string; target?: string };
export function ComposeDialog({ preset, channels, reach, onClose, onDone }: { preset?: ComposePreset; channels: ChatChannel[]; reach: (context: string | null) => number | null; onClose: () => void; onDone: () => Promise<void> | void }) {
  const [style, setStyle] = useState<"broadcast" | "chat">(preset?.style || "broadcast");
  const [when, setWhen] = useState<"now" | "repeat">("now");
  const [title, setTitle] = useState(preset?.title || "");
  const [text, setText] = useState(preset?.text || "");
  const [seconds, setSeconds] = useState("30");
  const [target, setTarget] = useState(preset?.target || channels.find((channel) => channel.kind === "Map")?.context || "HaggaBasin.0");
  const [repeat, setRepeat] = useState<ScheduledMapMessageDraft>(() => ({ name: "", enabled: true, mapName: "HaggaBasin", dimension: 0, message: "", frequency: "daily", daysOfWeek: [1, 3, 5], time: "19:45", timezone: browserTimezone() }));
  const [error, setError] = useState("");
  const { region, dimension } = splitContext(target);
  const where = targetName(region, dimension, channels), players = reach(style === "broadcast" || region === "AllMaps" ? null : target);
  const ready = Boolean(text.trim()) && (style === "chat" ? when === "now" || repeat.frequency === "daily" || repeat.daysOfWeek.length > 0 : Boolean(title.trim()));
  function changeStyle(next: "broadcast" | "chat") {
    setStyle(next);
    if (next === "broadcast") { setWhen("now"); if (region === "AllMaps") setTarget("HaggaBasin.0"); }
  }
  async function submit() {
    setError("");
    if (style === "chat" && when === "repeat") {
      const name = repeat.name.trim() || text.trim().split(/[.!?]/)[0].slice(0, 40);
      const saved = await adminApi.saveMapChatSchedule({ ...repeat, name, mapName: region, dimension, message: text.trim() });
      toast("Announcement Scheduled", { text: saved.schedule?.name || name });
    } else {
      const response = style === "chat" ? await adminApi.mapChat(region, dimension, text.trim()) : await adminApi.broadcast(title.trim(), text.trim(), Number(seconds));
      if (response.supported === false) throw new Error(response.reason || "The message could not be sent.");
      toast("Announcement Sent", { text: response.note });
    }
    await onDone();
    window.setTimeout(onClose, 500);
  }
  return <Dialog title="New Announcement" width={600} onClose={onClose} footer={<>
    <span className="sp-chat-reach">{when === "repeat" ? "" : players === null ? "" : `Reaches ${players} ${players === 1 ? "player" : "players"}`}</span>
    <button type="button" className="sp-btn ghost" onClick={onClose}>Cancel</button>
    <RunButton className="sp-btn primary" disabled={!ready} busyLabel={when === "now" ? "Sending…" : "Saving…"} doneLabel={when === "now" ? "Sent" : "Scheduled"} onError={setError} run={submit}>{when === "now" ? "Send Now" : "Schedule"}</RunButton></>}>
    <div className="sp-chat-templates">{TEMPLATES.map((template) => <button type="button" className="sp-btn sm" key={template.label} onClick={() => { setTitle(template.title); setText(template.text); }}>{template.label}</button>)}</div>
    <InGame style={style} title={title} text={text} where={where} />
    <div className="sp-flex between">
      <div className="sp-field"><span>Style</span><Segments label="Style" value={style} onChange={changeStyle} items={[{ id: "broadcast", label: "Broadcast", icon: Megaphone }, { id: "chat", label: "Map Chat", icon: MessageCircle }]} /></div>
      <div className="sp-field"><span>When</span><Segments label="When" value={when} onChange={(next) => { if (next === "repeat") setStyle("chat"); setWhen(next); }} items={[{ id: "now", label: "Now" }, { id: "repeat", label: "Repeat" }]} /></div>
    </div>
    {style === "broadcast" && <label className="sp-field"><span>Title</span><input value={title} maxLength={120} placeholder="Scheduled Restart" onChange={(event) => setTitle(event.target.value)} /></label>}
    <label className="sp-field"><span>Message</span><textarea rows={3} maxLength={500} value={text} onChange={(event) => setText(event.target.value)} /></label>
    {style === "broadcast"
      ? <div className="sp-form"><label className="sp-field"><span>Shown For</span><select value={seconds} onChange={(event) => setSeconds(event.target.value)}><option value="15">15 Seconds</option><option value="30">30 Seconds</option><option value="60">1 Minute</option></select></label></div>
      : <><div className="sp-form"><TargetSelect value={target} all={when === "repeat"} channels={channels} onChange={setTarget} />{when === "repeat" && <label className="sp-field"><span>Name</span><input value={repeat.name} maxLength={80} placeholder="Optional" onChange={(event) => setRepeat({ ...repeat, name: event.target.value })} /></label>}</div>
        {when === "repeat" && <RepeatFields draft={repeat} onChange={(change) => setRepeat({ ...repeat, ...change })} />}</>}
    <Problem text={error} />
  </Dialog>;
}

type Auto = { id: "motd" | "join" | "leave"; icon: LucideIcon; name: string; text: string; enabled: boolean };
type Opened = { kind: "plan" | "auto"; id: string; origin: HTMLElement } | null;

export function ChatAnnouncements({ channels, sent, version, onChanged, onAgain }: { channels: ChatChannel[]; sent: SentMessage[] | null; version: number; onChanged: () => Promise<void> | void; onAgain: (preset: ComposePreset) => void }) {
  const [plans, setPlans] = useState<ScheduledMapMessage[] | null>(null);
  const [motd, setMotd] = useState<MessageOfTheDaySettings | null>(null);
  const [notices, setNotices] = useState<PlayerAnnouncementSettings | null>(null);
  const [errors, setErrors] = useState<{ plans?: string; autos?: string }>({});
  const [busy, setBusy] = useState("");
  const [opened, setOpened] = useState<Opened>(null);
  const changing = useRef(false);

  useEffect(() => {
    let active = true;
    async function load() {
      if (document.hidden || changing.current) return;
      const [planned, daily, joins] = await Promise.allSettled([adminApi.mapChatSchedules(), adminApi.messageOfTheDay(), adminApi.playerAnnouncements()]);
      if (!active || changing.current) return;
      if (planned.status === "fulfilled") setPlans(planned.value.schedules || []);
      if (daily.status === "fulfilled") setMotd(daily.value.settings);
      if (joins.status === "fulfilled") setNotices(joins.value.settings);
      const failed = [daily, joins].find((entry) => entry.status === "rejected");
      setErrors({ plans: planned.status === "rejected" ? friendlyApiError(planned.reason) : undefined, autos: failed ? friendlyApiError((failed as PromiseRejectedResult).reason) : undefined });
    }
    void load();
    const timer = window.setInterval(() => { void load(); }, 30_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [version]);

  async function change<T>(id: string, work: () => Promise<T>) {
    changing.current = true;
    setBusy(id);
    try { return await work(); } finally { changing.current = false; setBusy(""); }
  }
  const savePlan = (draft: ScheduledMapMessageDraft) => change(draft.id || "new", async () => setPlans((await adminApi.saveMapChatSchedule(draft)).schedules || []));
  const saveMotd = (settings: MessageOfTheDaySettings) => change("motd", async () => setMotd((await adminApi.saveMessageOfTheDay(settings)).settings));
  const saveNotices = (id: string, settings: PlayerAnnouncementSettings) => change(id, async () => setNotices((await adminApi.savePlayerAnnouncements(settings)).settings));
  const report = (work: Promise<unknown>) => { work.catch((error) => toast("Save Failed", { text: friendlyApiError(error), tone: "danger" })); };
  async function removePlan(plan: ScheduledMapMessage) {
    try {
      await change(plan.id, async () => setPlans((await adminApi.deleteMapChatSchedule(plan.id)).schedules || []));
      setOpened(null);
      // Saving the same schedule again brings it back under a new id.
      toast("Announcement Removed", { text: plan.name, undo: () => savePlan({ ...draftOf(plan), id: undefined }) });
    } catch (error) { toast("Remove Failed", { text: friendlyApiError(error), tone: "danger" }); }
  }

  const autos: Auto[] = [
    ...(motd ? [{ id: "motd" as const, icon: Scroll, name: "Message of the Day", text: motd.message, enabled: motd.enabled }] : []),
    ...(notices ? [{ id: "join" as const, icon: LogIn, name: "Player Joins", text: notices.joinMessage, enabled: notices.joinEnabled }, { id: "leave" as const, icon: LogOut, name: "Player Leaves", text: notices.leaveMessage, enabled: notices.leaveEnabled }] : [])
  ];
  const toggleAuto = (auto: Auto, enabled: boolean) => report(auto.id === "motd" ? saveMotd({ ...motd!, enabled }) : saveNotices(auto.id, { ...notices!, [auto.id === "join" ? "joinEnabled" : "leaveEnabled"]: enabled }));
  const plan = opened?.kind === "plan" ? plans?.find((row) => row.id === opened.id) : undefined;
  const auto = opened?.kind === "auto" ? autos.find((row) => row.id === opened.id) : undefined;
  const today = (sent || []).filter((message) => new Date(message.at).toDateString() === new Date().toDateString());

  const planCells = (row: ScheduledMapMessage, id: string) => <>
    <div className="sp-cell"><span className={`sp-chat-tile ${row.enabled ? "" : "off"}`}><MessageCircle size={17} aria-hidden="true" /></span><div><strong id={id} data-no-translate>{row.name}</strong><small data-no-translate>{row.message}</small></div></div>
    <div className="hide-s sp-chat-next"><span>{nextRun(row)}</span><small><span>{ruleLabel(row)}</span>, <span data-no-translate>{targetName(row.mapName, row.dimension, channels)}</span></small></div></>;
  const autoCells = (row: Auto, id: string) => { const Icon = row.icon; return <div className="sp-cell"><span className={`sp-chat-tile ${row.enabled ? "" : "off"}`}><Icon size={17} aria-hidden="true" /></span><div><strong id={id}>{row.name}</strong><small data-no-translate>{row.text}</small></div></div>; };
  const PLAN_COLS = cols("minmax(0,1.7fr) minmax(0,1fr) 56px"), AUTO_COLS = cols("minmax(0,1fr) 56px");

  return <div className="sp-stack">
    <div className="sp-cols" style={{ "--sp-a": "1.45fr" } as React.CSSProperties}>
      <section className="sp-card flush"><div className="sp-card-head"><h2>Scheduled</h2><span className="sp-chat-hint">Each one keeps its own timezone</span></div>
        {errors.plans ? <Problem text={errors.plans} /> : plans?.length ? <div className="sp-rows" role="list" aria-label="Scheduled">{plans.map((row) => <div role="listitem" key={row.id}><div className="sp-row sp-chat-row" style={PLAN_COLS} {...openable((origin) => setOpened({ kind: "plan", id: row.id, origin }), row.name)}>
          {planCells(row, `plan-${row.id}`)}<SettingSwitch labelledBy={`plan-${row.id}`} checked={row.enabled} disabled={busy === row.id} onChange={(enabled) => report(savePlan({ ...draftOf(row), enabled }))} /></div></div>)}</div>
          : <Empty icon={Calendar} title={plans ? "Nothing Scheduled" : <span className="loading-dots">Loading Scheduled Messages</span>}>{plans ? "Create an announcement and choose Repeat." : undefined}</Empty>}
      </section>
      <section className="sp-card flush"><div className="sp-card-head"><h2>Automatic Messages</h2></div>
        {errors.autos && <Problem text={errors.autos} />}
        <div className="sp-rows" role="list" aria-label="Automatic Messages">{autos.map((row) => <div role="listitem" key={row.id}><div className="sp-row sp-chat-row" style={AUTO_COLS} {...openable((origin) => setOpened({ kind: "auto", id: row.id, origin }), row.name)}>
          {autoCells(row, `auto-${row.id}`)}<SettingSwitch labelledBy={`auto-${row.id}`} checked={row.enabled} disabled={busy === row.id} onChange={(enabled) => toggleAuto(row, enabled)} /></div></div>)}</div>
      </section>
    </div>
    <section className="sp-card flush"><div className="sp-card-head"><h2>Sent Today</h2></div>
      {today.length ? <div className="sp-rows" role="list" aria-label="Sent Today">{today.map((message) => { const context = message.dimension === null ? "" : `${message.region}.${message.dimension}`; return <div className="sp-row sp-chat-sent" role="listitem" key={message.id} style={cols("64px minmax(0,3fr) minmax(0,1fr) auto")}>
        <time className="hide-s" dateTime={message.at} data-no-translate>{new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(new Date(message.at))}</time>
        <div><span data-no-translate>{message.text}</span><small>{message.kind}{!message.delivered && <span className="sp-bad"> · Not Delivered</span>}</small></div>
        <span className="hide-s">{context ? targetName(message.region, message.dimension || 0, channels) : "All Maps"}</span>
        <button type="button" className="sp-btn sm" onClick={() => onAgain({ style: message.kind === "Broadcast" ? "broadcast" : "chat", title: message.kind === "Broadcast" ? message.name : "", text: message.text, target: context || undefined })}>Send Again</button>
      </div>; })}</div> : <Empty icon={Megaphone} title={sent ? "Nothing Sent Today" : "Not available with your permissions."} />}
    </section>

    {opened && plan && <Expand key={plan.id} origin={opened.origin} label={plan.name} width={720} height={plan.frequency === "weekly" ? 670 : 630} onClose={() => setOpened(null)} header={<div className="sp-row sp-chat-row" style={PLAN_COLS}>{planCells(plan, "plan-open")}<SettingSwitch labelledBy="plan-open" checked={plan.enabled} disabled={busy === plan.id} onChange={(enabled) => report(savePlan({ ...draftOf(plan), enabled }))} /></div>}>
      {(close) => <PlanForm plan={plan} channels={channels} onSave={async (draft) => { await savePlan(draft); window.setTimeout(close, 600); }} onSend={() => change(plan.id, async () => { setPlans((await adminApi.runMapChatSchedule(plan.id)).schedules || []); await onChanged(); })} onRemove={() => { void removePlan(plan); }} />}
    </Expand>}
    {opened && auto && <Expand key={auto.id} origin={opened.origin} label={auto.name} width={640} height={auto.id === "motd" ? 590 : 510} onClose={() => setOpened(null)} header={<div className="sp-row sp-chat-row" style={AUTO_COLS}>{autoCells(auto, "auto-open")}<SettingSwitch labelledBy="auto-open" checked={auto.enabled} disabled={busy === auto.id} onChange={(enabled) => toggleAuto(auto, enabled)} /></div>}>
      {(close) => <AutoForm auto={auto} delivery={motd?.deliveryMode || "login"}
        onSave={async (message, deliveryMode) => { await (auto.id === "motd" ? saveMotd({ ...motd!, message, deliveryMode }) : saveNotices(auto.id, { ...notices!, [auto.id === "join" ? "joinMessage" : "leaveMessage"]: message })); window.setTimeout(close, 600); }}
        onRestore={async () => { await change(auto.id, async () => { if (auto.id === "motd") setMotd((await adminApi.restoreMessageOfTheDay()).settings); else setNotices((await adminApi.restorePlayerAnnouncements()).settings); }); close(); }} />}
    </Expand>}
  </div>;
}

function PlanForm({ plan, channels, onSave, onSend, onRemove }: { plan: ScheduledMapMessage; channels: ChatChannel[]; onSave: (draft: ScheduledMapMessageDraft) => Promise<void>; onSend: () => Promise<unknown>; onRemove: () => void }) {
  const [draft, setDraft] = useState(() => draftOf(plan));
  const [error, setError] = useState("");
  const edit = (change: Partial<ScheduledMapMessageDraft>) => setDraft((current) => ({ ...current, ...change }));
  const dirty = JSON.stringify({ ...draft, enabled: plan.enabled }) !== JSON.stringify(draftOf(plan));
  return <>
    <InGame style="chat" text={draft.message} where={targetName(draft.mapName, draft.dimension, channels)} />
    <div className="sp-form">
      <label className="sp-field"><span>Name</span><input value={draft.name} maxLength={80} onChange={(event) => edit({ name: event.target.value })} /></label>
      <TargetSelect all value={`${draft.mapName}.${draft.dimension}`} channels={channels} onChange={(value) => { const { region, dimension } = splitContext(value); edit({ mapName: region, dimension }); }} />
    </div>
    <label className="sp-field"><span>Message</span><textarea rows={2} maxLength={500} value={draft.message} onChange={(event) => edit({ message: event.target.value })} /></label>
    <RepeatFields draft={draft} onChange={edit} />
    <small className="sp-chat-hint"><span>Last Result</span>: {lastResultLabel(plan)}{plan.lastError && <span className="sp-bad" data-no-translate> {plan.lastError}</span>}</small>
    <Problem text={error} />
    <div className="sp-flex">
      <RunButton className="sp-btn primary" disabled={!dirty || !draft.message.trim() || (draft.frequency === "weekly" && !draft.daysOfWeek.length)} busyLabel="Saving…" doneLabel="Saved" onError={setError} run={() => { setError(""); return onSave({ ...draft, enabled: plan.enabled }); }}>Save Changes</RunButton>
      <RunButton busyLabel="Sending…" doneLabel="Sent" disabled={dirty} title={dirty ? "Save your changes first." : undefined} onError={setError} run={() => { setError(""); return onSend(); }}>Send Now</RunButton>
      <button type="button" className="sp-btn ghost sp-push" onClick={onRemove}><Trash2 size={16} aria-hidden="true" />Remove</button>
    </div>
  </>;
}

function AutoForm({ auto, delivery, onSave, onRestore }: { auto: Auto; delivery: MessageOfTheDaySettings["deliveryMode"]; onSave: (text: string, delivery: MessageOfTheDaySettings["deliveryMode"]) => Promise<void>; onRestore: () => Promise<void> }) {
  const [text, setText] = useState(auto.text);
  const [mode, setMode] = useState(delivery);
  const [error, setError] = useState("");
  const daily = auto.id === "motd";
  const dirty = text !== auto.text || mode !== delivery;
  return <>
    <InGame style="chat" text={text} where={daily ? "Private" : "Map"} />
    <label className="sp-field"><span>Message</span><textarea rows={daily ? 4 : 2} value={text} onChange={(event) => setText(event.target.value)} /><small><code>{"{playerName}"}</code> <span>is replaced with the character name.</span></small></label>
    {daily && <label className="sp-field"><span>Shown</span><select value={mode} onChange={(event) => setMode(event.target.value as typeof mode)}><option value="login">Once Per Login</option><option value="daily">Once Per Day</option><option value="map">Every Map Transfer</option></select></label>}
    <Problem text={error} />
    <div className="sp-flex">
      <RunButton className="sp-btn primary" disabled={!dirty || !text.trim()} busyLabel="Saving…" doneLabel="Saved" onError={setError} run={() => { setError(""); return onSave(text, mode); }}>Save Changes</RunButton>
      <PulseButton className="sp-btn ghost sp-push" ask="Restore Now?" onConfirm={() => { onRestore().catch((failure) => setError(friendlyApiError(failure))); }} title={daily ? undefined : "Restores the join and the leave message."}>Restore Defaults</PulseButton>
    </div>
  </>;
}
