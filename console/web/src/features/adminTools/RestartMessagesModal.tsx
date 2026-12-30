import { useRef, useState } from "react";
import { RotateCcw, RotateCw } from "lucide-react";
import type { RestartMessageTemplate, RestartMessages } from "../../api/server";
import { Amount } from "./AdminTasks";
import { Banner, TaskFlow } from "./TaskFlow";

type MessageKind = "battlegroup" | "map";
const KINDS: { id: MessageKind; label: string; note: string; tokens: string[] }[] = [
  { id: "battlegroup", label: "Battlegroup Restart", note: "All maps go offline together.", tokens: ["{minutes}"] },
  { id: "map", label: "Map Restart", note: "Only one map restarts.", tokens: ["{minutes}", "{mapLabel}"] }
];
const PREVIEW_VARS: Record<string, string> = { minutes: "15 minutes", mapLabel: "Hagga Basin" };
const MAX_TITLE_LENGTH = 80;
const MAX_BODY_LENGTH = 500;
const MAX_DURATION_SEC = 3600;

// Mirrors restartQueue.js's renderTemplate exactly (a `{token}` not present in
// vars is left as-is) so the preview matches what will actually be broadcast.
const preview = (template: string) => template.replace(/\{(\w+)\}/g, (match, key: string) => PREVIEW_VARS[key] ?? match);

function templateError(template: RestartMessageTemplate) {
  if (!template.title.trim()) return "Enter a title.";
  return template.body.trim() ? "" : "Enter a message.";
}

/** Edits the words players read before a restart. Both kinds share one display time. */
export function RestartMessagesFlow({ messages, defaults, durationSec, defaultDurationSec, origin, onSave, onClose }: {
  messages: RestartMessages; defaults: RestartMessages; durationSec: number; defaultDurationSec: number; origin: HTMLElement | null;
  onSave: (next: { messages: RestartMessages; broadcastDurationSec: number }) => Promise<void>; onClose: () => void;
}) {
  const [kind, setKind] = useState<MessageKind>("battlegroup");
  const [draft, setDraft] = useState(messages);
  const [seconds, setSeconds] = useState(String(Math.round(durationSec)));
  const body = useRef<HTMLTextAreaElement>(null);
  const info = KINDS.find(({ id }) => id === kind)!, template = draft[kind] || { title: "", body: "" };
  const duration = Number(seconds), validDuration = Number.isInteger(duration) && duration >= 1 && duration <= MAX_DURATION_SEC;
  const change = (patch: Partial<RestartMessageTemplate>) => setDraft((current) => ({ ...current, [kind]: { ...template, ...patch } }));
  function insert(token: string) {
    const field = body.current, start = field?.selectionStart ?? template.body.length, end = field?.selectionEnd ?? start;
    change({ body: (template.body.slice(0, start) + token + template.body.slice(end)).slice(0, MAX_BODY_LENGTH) });
    field?.focus();
  }
  const problem = templateError(template);
  return <TaskFlow icon={RotateCw} title="Restart Messages" text="Choose the words players read before a restart." origin={origin} onClose={onClose} onReset={() => setKind("battlegroup")} action="Save Messages" busyLabel="Saving..."
    run={async () => { await onSave({ messages: draft, broadcastDurationSec: duration }); return { title: "Messages Saved", text: "Used from the next restart on." }; }} steps={[
      { title: "Which Restart?", ok: true, summary: info.label, body: <div className="sp-at-where two">{KINDS.map(({ id, label, note }) => <button type="button" key={id} aria-pressed={kind === id} onClick={() => setKind(id)}><strong>{label}</strong><small>{note}</small></button>)}</div> },
      { title: "What Should It Say?", ok: !problem && validDuration, summary: template.title, body: <>
        <label className="sp-field"><span>Title</span><input value={template.title} maxLength={MAX_TITLE_LENGTH} onChange={(event) => change({ title: event.target.value })} /></label>
        <label className="sp-field"><span>Message</span><textarea ref={body} rows={3} value={template.body} maxLength={MAX_BODY_LENGTH} onChange={(event) => change({ body: event.target.value })} /><small>{"{minutes}"} becomes the time that is left.</small></label>
        {problem && <p className="sp-note bad" role="alert">{problem}</p>}
        <div className="sp-flex"><span className="muted sp-small">Insert</span>{info.tokens.map((token) => <button type="button" className="sp-btn sm sp-mono" key={token} onClick={() => insert(token)}>{token}</button>)}
          <button type="button" className="sp-btn ghost sm sp-push" disabled={!defaults[kind]} onClick={() => { setDraft((current) => ({ ...current, [kind]: { ...defaults[kind] } })); setSeconds(String(Math.round(defaultDurationSec))); }}><RotateCcw size={16} aria-hidden="true" />Reset to Default</button></div>
        <div className="sp-field"><span>Visible for Seconds</span><Amount label="Seconds" value={seconds} max={MAX_DURATION_SEC} onChange={setSeconds} /><small className={validDuration ? "" : "sp-bad"}>{validDuration ? "Applies to both kinds of restart." : `Choose 1 to ${MAX_DURATION_SEC} seconds.`}</small></div></> },
      { title: "Check and Save", ok: true, summary: "", body: <><Banner title={preview(template.title)} body={preview(template.body)} /><p className="muted">Example with 15 minutes left. Visible for {duration} seconds.</p></> }
    ]} />;
}
