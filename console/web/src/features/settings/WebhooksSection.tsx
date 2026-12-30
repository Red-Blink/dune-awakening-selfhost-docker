import { useEffect, useId, useRef, useState } from "react";
import { MessageCircle, Plus, Send, Trash2, Webhook as WebhookIcon } from "lucide-react";
import { friendlyApiError } from "../../api/client";
import {
  webhooksApi,
  type MapCategoryOption,
  type MentionMode,
  type RestartScope,
  type TriggerKind,
  type Webhook,
  type WebhookEvent,
  type WebhookSettings,
  type WebhookType
} from "../../api/webhooks";
import { SettingSwitch } from "../../components/common/SettingSwitch";
import { Dialog, Empty, Expand, openable, Segments, Setting, Skeleton, toast } from "../../spatial";
import { SaveBar, type PendingChange } from "./SaveBar";
import { SecretField } from "./SecretField";
import { InlineActionResult, type InlineActionResultState } from "../../components/common/InlineActionResult";
import { formatAbsoluteDateTime } from "../../lib/display";
import { browserTimezone, supportedTimezones } from "../../lib/timezones";

const ALL_SCOPES: RestartScope[] = ["battlegroup", "map", "service"];
const ALL_TRIGGERS: TriggerKind[] = ["manual", "automatic"];
const SCOPE_LABELS: Record<RestartScope, string> = { battlegroup: "Battlegroup", map: "Maps", service: "Services" };
const TRIGGER_LABELS: Record<TriggerKind, string> = { manual: "Manual", automatic: "Automatic" };
const MENTION_LABELS: Record<MentionMode, string> = { never: "Never", failures: "On Failures", always: "Always" };
const EVENT_ORDER: WebhookEvent[] = ["serverRestart", "mapStarted", "mapStopped", "gameUpdate", "consoleUpdate", "dailyReport"];
const EVENTS: Record<WebhookEvent, [string, string]> = {
  serverRestart: ["Server Restarts", "When a restart finishes, started by hand or automatically."],
  mapStarted: ["Map Started", "A dynamic map the autoscaler or an admin brings up."],
  mapStopped: ["Map Stopped", "A dynamic map goes to sleep or is stopped."],
  gameUpdate: ["Game Update Available", "Funcom has published a new build. Each version is announced once."],
  consoleUpdate: ["Console Update Available", "A new Dune Docker release is out. Each version is announced once."],
  dailyReport: ["Daily Report", "One summary a day: map starts, restarts, failures and the most started maps of the last 24 hours."]
};
// One list for all webhooks; as a constant, React skips it when the form changes.
const TIMEZONES = <datalist id="webhook-timezones">{supportedTimezones().map((timezone) => <option key={timezone} value={timezone} />)}</datalist>;
const TYPES = [{ id: "discord" as WebhookType, label: "Discord" }, { id: "generic" as WebhookType, label: "Generic JSON" }];
const INTERVALS: [number, string][] = [[15, "Every 15 Minutes"], [30, "Every 30 Minutes"], [60, "Every Hour"], [360, "Every 6 Hours"], [1440, "Once a Day"]];
// Shown until the server reports its own list.
const FALLBACK_MAP_CATEGORIES: MapCategoryOption[] = [
  { id: "landsraad", label: "Landsraad" }, { id: "dungeon", label: "Dungeon" }, { id: "story", label: "Story" },
  { id: "deepDesert", label: "Deep Desert" }, { id: "polarSink", label: "Polar Sink" },
  { id: "socialHub", label: "Social Hub" }, { id: "overland", label: "Overland" },
  { id: "event", label: "Event" }, { id: "other", label: "Other" }
];

// `url` and `signingSecret` are only what the user typed: stored values never
// reach the browser.
type Draft = Omit<Webhook, "id"> & { key: string; id?: string; url: string; signingSecret: string; removeSigningSecret: boolean };

let draftCounter = 0;
const nextKey = () => `draft-${++draftCounter}`;

function toDraft(hook: Webhook): Draft {
  return { ...hook, key: hook.id, url: "", signingSecret: "", removeSigningSecret: false };
}

function newDraft(categories: MapCategoryOption[]): Draft {
  return {
    key: nextKey(), name: "Discord", type: "discord", url: "", enabled: true,
    events: ["serverRestart", "gameUpdate", "consoleUpdate"],
    restartScopes: ["battlegroup"], restartTriggers: [...ALL_TRIGGERS], restartFailuresOnly: false,
    mapCategories: categories.map((category) => category.id), mapTriggers: [...ALL_TRIGGERS],
    dailyReportTime: "09:00", dailyReportTimezone: browserTimezone(),
    discordMentionRoleId: "", discordMentionOn: "never",
    hasUrl: false, urlHint: "", hasSigningSecret: false, lastDelivery: null, signingSecret: "", removeSigningSecret: false
  };
}

function deliveryText(delivery: NonNullable<Webhook["lastDelivery"]>) {
  const when = formatAbsoluteDateTime(delivery.at);
  return delivery.ok ? `Delivered ${when}` : `Failed ${when}: ${delivery.error}`;
}

// Toggles one value in a list, keeping the order of `all`.
function toggled<T extends string>(list: T[], value: T, all: readonly T[]) {
  return list.includes(value) ? list.filter((entry) => entry !== value) : all.filter((entry) => entry === value || list.includes(entry));
}

function ChipGroup<T extends string>({ label, options, selected, onToggle }: {
  label: string; options: { id: T; label: string }[]; selected: T[]; onToggle: (value: T) => void;
}) {
  return <div className="sp-set-chip-group" role="group" aria-label={label}>
    <span>{label}</span>
    <div className="sp-set-chips">
      {options.map((option) => <button type="button" key={option.id} className="sp-set-chip" aria-pressed={selected.includes(option.id)}
        onClick={() => onToggle(option.id)}>{option.label}</button>)}
    </div>
  </div>;
}

// Everything about a webhook that Save would send. The last delivery is not part of it.
const comparable = ({ lastDelivery: _lastDelivery, ...draft }: Draft) => JSON.stringify(draft);

export function WebhooksSection() {
  const [settings, setSettings] = useState<WebhookSettings | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [opened, setOpened] = useState<{ key: string; origin: HTMLElement } | null>(null);
  const [adding, setAdding] = useState(false);
  const [customInterval, setCustomInterval] = useState(false);
  const [interval, setIntervalValue] = useState("60");
  // Separate so the Save button never reads "Saving..." while a test runs.
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const busy = saving || testing;
  const [loadError, setLoadError] = useState("");
  const [result, setResult] = useState<InlineActionResultState | null>(null);
  const mounted = useRef(true);

  function apply(next: WebhookSettings) {
    setSettings(next);
    setDrafts(next.webhooks.map(toDraft));
    setIntervalValue(String(next.updateCheckMinutes));
    setCustomInterval(false);
  }

  useEffect(() => {
    mounted.current = true;
    webhooksApi.settings()
      .then((next) => {
        if (!mounted.current) return;
        apply(next);
      })
      .catch((error) => { if (mounted.current) setLoadError(friendlyApiError(error)); });
    return () => { mounted.current = false; };
  }, []);

  // The save bar leaves again after it has shown the success; errors stay.
  useEffect(() => {
    if (result?.key !== "save" || result.tone !== "success") return undefined;
    const timer = window.setTimeout(() => setResult((current) => current === result ? null : current), 4000);
    return () => window.clearTimeout(timer);
  }, [result]);

  function changeDrafts(change: (current: Draft[]) => Draft[]) {
    setDrafts(change);
    setResult(null);
  }

  function update(key: string, change: Partial<Draft>) {
    changeDrafts((current) => current.map((draft) => draft.key === key ? { ...draft, ...change } : draft));
  }

  function toggleEvent(draft: Draft, event: WebhookEvent) {
    const events = toggled(draft.events, event, EVENT_ORDER);
    if (event !== "dailyReport") return update(draft.key, { events });
    // Turning the report off must also discard unfinished edits in the hidden fields.
    const enabled = events.includes(event);
    const schedule = enabled ? draft : settings?.webhooks.find((hook) => hook.id === draft.id);
    update(draft.key, {
      events,
      dailyReportTime: schedule?.dailyReportTime || "09:00",
      dailyReportTimezone: enabled ? schedule?.dailyReportTimezone || browserTimezone() : schedule?.dailyReportTimezone ?? browserTimezone()
    });
  }

  function addWebhook(type: WebhookType, name: string, url: string) {
    const draft = { ...newDraft(settings?.mapCategories?.length ? settings.mapCategories : FALLBACK_MAP_CATEGORIES), type, name, url };
    changeDrafts((current) => [...current, draft]);
    setAdding(false);
  }

  function removeWebhook(draft: Draft) {
    const at = drafts.findIndex((entry) => entry.key === draft.key);
    changeDrafts((current) => current.filter((entry) => entry.key !== draft.key));
    toast("Webhook Removed", { text: "It is gone for good once you save.", undo: () => changeDrafts((current) => current.some((entry) => entry.key === draft.key) ? current : [...current.slice(0, at), draft, ...current.slice(at)]) });
  }

  function signingSecretChange(draft: Draft) {
    // Only generic webhooks sign; the field is hidden for Discord, so a value
    // typed before switching the type must not be sent (the server also
    // removes a stored secret when the type becomes Discord).
    if (draft.type !== "generic") return {};
    // Sent as typed: the server rejects surrounding spaces rather than
    // trimming, so the receiver's copy of the secret always matches.
    if (draft.signingSecret) return { signingSecret: draft.signingSecret };
    return draft.removeSigningSecret ? { signingSecret: "" } : {};
  }

  async function save() {
    setSaving(true);
    setResult(null);
    try {
      const next = await webhooksApi.save(Number(interval), drafts.map((draft) => ({
        id: draft.id,
        name: draft.name,
        type: draft.type,
        enabled: draft.enabled,
        events: draft.events,
        restartScopes: draft.restartScopes,
        restartTriggers: draft.restartTriggers,
        restartFailuresOnly: draft.restartFailuresOnly,
        mapCategories: draft.mapCategories,
        mapTriggers: draft.mapTriggers,
        dailyReportTime: draft.dailyReportTime,
        dailyReportTimezone: draft.dailyReportTimezone,
        discordMentionRoleId: draft.type === "discord" ? draft.discordMentionRoleId : "",
        discordMentionOn: draft.type === "discord" && draft.discordMentionRoleId ? draft.discordMentionOn : "never",
        ...(draft.url.trim() ? { url: draft.url.trim() } : {}),
        ...signingSecretChange(draft)
      })));
      if (!mounted.current) return;
      // The opened webhook stays open; a new one maps to its saved id by position.
      const at = drafts.findIndex((draft) => draft.key === opened?.key);
      setOpened((current) => current && next.webhooks[at] ? { ...current, key: next.webhooks[at].id } : null);
      apply(next);
      setResult({ key: "save", tone: "success", text: "Webhook settings saved." });
    } catch (error) {
      if (mounted.current) setResult({ key: "save", tone: "danger", text: friendlyApiError(error) });
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  async function sendTest(draft: Draft) {
    if (!draft.id) return;
    const key = `test-${draft.key}`;
    setTesting(true);
    setResult({ key, tone: "neutral", text: "Sending test message", pending: true });
    try {
      const outcome = await webhooksApi.test(draft.id);
      if (!mounted.current) return;
      setResult({ key, tone: outcome.ok ? "success" : "danger", text: outcome.ok ? "Test message sent." : outcome.error });
      // Only the delivery status is taken over: the form stays editable while
      // the test runs, and replacing the drafts would discard what was typed.
      const next = await webhooksApi.settings();
      if (!mounted.current) return;
      const deliveries = new Map(next.webhooks.map((hook) => [hook.id, hook.lastDelivery]));
      setDrafts((current) => current.map((entry) => entry.id && deliveries.has(entry.id) ? { ...entry, lastDelivery: deliveries.get(entry.id) ?? null } : entry));
    } catch (error) {
      if (mounted.current) setResult({ key, tone: "danger", text: friendlyApiError(error) });
    } finally {
      if (mounted.current) setTesting(false);
    }
  }

  if (!settings) return loadError
    ? <p className="sp-note bad" role="alert">Could not load webhook settings: {loadError}</p>
    : <Skeleton kinds={["rows"]} label="Loading Webhooks" />;

  const limits = settings.limits;
  const categories = settings.mapCategories?.length ? settings.mapCategories : FALLBACK_MAP_CATEGORIES;
  const scopeOptions = ALL_SCOPES.map((id) => ({ id, label: SCOPE_LABELS[id] }));
  const triggerOptions = ALL_TRIGGERS.map((id) => ({ id, label: TRIGGER_LABELS[id] }));

  const stored = settings.webhooks.map(toDraft);
  const changes: PendingChange[] = [
    ...drafts.flatMap((draft): PendingChange[] => {
      const was = stored.find((entry) => entry.key === draft.key);
      if (!was) return [{ label: `New Webhook: ${draft.name}`, revert: () => changeDrafts((current) => current.filter((entry) => entry.key !== draft.key)) }];
      return comparable(was) === comparable(draft) ? [] : [{ label: `Webhook: ${draft.name}`, revert: () => update(draft.key, { ...was, lastDelivery: draft.lastDelivery }) }];
    }),
    ...stored.flatMap((was, at): PendingChange[] => drafts.some((draft) => draft.key === was.key) ? [] : [{ label: `Removed Webhook: ${was.name}`, revert: () => changeDrafts((current) => [...current.slice(0, at), was, ...current.slice(at)]) }]),
    ...(interval !== String(settings.updateCheckMinutes) ? [{ label: "Update Check Interval", revert: () => { setIntervalValue(String(settings.updateCheckMinutes)); setCustomInterval(false); } }] : [])
  ];
  const dirty = changes.length > 0;
  const { min, max } = limits.updateCheckMinutes;
  const steps = INTERVALS.filter(([minutes]) => minutes >= min && minutes <= max);
  const listed = steps.some(([minutes]) => String(minutes) === interval);

  const rowOf = (draft: Draft, id: string) => {
    const Icon = draft.type === "discord" ? MessageCircle : WebhookIcon;
    return <>
      <div className="sp-cell"><span className={`sp-set-tile ${draft.enabled ? "" : "off"}`} aria-hidden="true"><Icon size={17} /></span><div><strong id={id} data-no-translate>{draft.name || "Webhook"}</strong><small data-no-translate>{draft.url.trim() ? hostOf(draft.url) : draft.urlHint}</small></div></div>
      <span className="hide-s sp-small">{draft.events.length} {draft.events.length === 1 ? "Event" : "Events"}</span>
      <span className="hide-s sp-small sp-set-last"><span className={`sp-dot ${draft.lastDelivery ? draft.lastDelivery.ok ? "ok" : "failed" : ""}`} aria-hidden="true" /><span className={draft.lastDelivery && !draft.lastDelivery.ok ? "sp-bad" : "muted"}>{draft.lastDelivery ? deliveryText(draft.lastDelivery) : draft.id ? "No message sent since the Console started." : "Not saved yet"}</span></span>
      <SettingSwitch labelledBy={id} checked={draft.enabled} onChange={(enabled) => update(draft.key, { enabled })} />
    </>;
  };
  const openDraft = drafts.find((draft) => draft.key === opened?.key);

  return <div className="sp-stack">
    {TIMEZONES}
    <section className="sp-card flush">
      <div className="sp-card-head"><h2>Webhooks</h2><span className="sp-set-hint">Post to Discord or any HTTPS endpoint when something happens on the server.</span>
        <button type="button" className="sp-btn primary sp-push" disabled={busy || drafts.length >= limits.maxWebhooks} title={drafts.length >= limits.maxWebhooks ? `At most ${limits.maxWebhooks} webhooks.` : undefined} onClick={() => setAdding(true)}><Plus size={16} aria-hidden="true" />Add Webhook</button></div>
      {drafts.length === 0 ? <Empty icon={WebhookIcon} title="No Webhooks Yet">Add one to hear about restarts and updates in Discord.</Empty>
        : <div className="sp-rows" role="list" aria-label="Webhooks">{drafts.map((draft) => <div role="listitem" key={draft.key}><div className="sp-row sp-set-hook" {...openable((origin) => setOpened({ key: draft.key, origin }), draft.name || "Webhook")}>{rowOf(draft, `hook-${draft.key}`)}</div></div>)}</div>}
    </section>
    <section className="sp-card"><div className="sp-flex between">
      <div><h3 id="update-check-interval">Update Check Interval</h3><p className="sp-set-hint">How often the Console looks for game and Console updates to report.</p></div>
      <div className="sp-set-interval">
        <select aria-labelledby="update-check-interval" value={customInterval ? "custom" : interval} onChange={(event) => { setResult(null); if (event.target.value === "custom") setCustomInterval(true); else { setCustomInterval(false); setIntervalValue(event.target.value); } }}>
          {!listed && !customInterval && <option value={interval}>{`Every ${interval} Minutes`}</option>}
          {steps.map(([minutes, label]) => <option key={minutes} value={minutes}>{label}</option>)}
          <option value="custom">Custom</option>
        </select>
        {customInterval && <label className="sp-field"><span>Minutes</span><input type="number" min={min} max={max} value={interval} onChange={(event) => { setIntervalValue(event.target.value); setResult(null); }} /></label>}
      </div></div>
    </section>

    {opened && openDraft && <Expand key={opened.key} origin={opened.origin} label={openDraft.name || "Webhook"} width={900} height={780} className="sp-set-open" onClose={() => setOpened(null)} header={<div className="sp-row sp-set-hook">{rowOf(openDraft, "hook-open")}</div>}>
      {(close) => { const draft = openDraft; return <>
        <div className="sp-cols" style={{ "--sp-a": "1fr", "--sp-b": "1.15fr" } as React.CSSProperties}>
          <section className="sp-stack" aria-label="Connection"><h3>Connection</h3>
            <div className="sp-field"><span>Type</span><Segments label="Type" value={draft.type} onChange={(type) => update(draft.key, { type })} items={TYPES} /></div>
            <label className="sp-field"><span>Name</span><input value={draft.name} maxLength={60} onChange={(event) => update(draft.key, { name: event.target.value })} /></label>
            <SecretField label="Webhook URL" value={draft.url} placeholder={draft.hasUrl ? "Saved. Leave empty to keep it." : draft.type === "discord" ? "https://discord.com/api/webhooks/..." : "https://..."} onChange={(event) => update(draft.key, { url: event.target.value })} />
            {draft.type === "discord" ? <>
              <label className="sp-field" title="Discord: Server Settings → Roles → right-click the role → Copy Role ID (Developer Mode must be on)."><span>Mention Role</span><input value={draft.discordMentionRoleId} inputMode="numeric" placeholder="Role ID, optional" onChange={(event) => update(draft.key, { discordMentionRoleId: event.target.value.replace(/\D/g, "").slice(0, 25) })} /></label>
              <div className="sp-field"><span id="hook-mention">Mention the Role</span><select aria-labelledby="hook-mention" value={draft.discordMentionOn} disabled={!draft.discordMentionRoleId} onChange={(event) => update(draft.key, { discordMentionOn: event.target.value as MentionMode })}>{(["never", "failures", "always"] as MentionMode[]).map((mode) => <option key={mode} value={mode}>{MENTION_LABELS[mode]}</option>)}</select></div>
            </> : <>
              <SecretField label="Signing Secret" note="Adds an X-DuneDocker-Signature header so the receiver can verify each message." value={draft.signingSecret} disabled={draft.removeSigningSecret} placeholder={draft.hasSigningSecret ? "Saved. Leave empty to keep it." : "Optional, at least 16 characters"} onChange={(event) => update(draft.key, { signingSecret: event.target.value })} />
              {draft.hasSigningSecret && <Setting id="hook-unsign" title="Remove Signing Secret" checked={draft.removeSigningSecret} onChange={(checked) => update(draft.key, { removeSigningSecret: checked, signingSecret: "" })} />}
            </>}
          </section>
          <section aria-label="Events"><h3>Events</h3>{EVENT_ORDER.map((event) => <div key={event}>
            <Setting id={`hook-event-${event}`} title={EVENTS[event][0]} note={EVENTS[event][1]} checked={draft.events.includes(event)} onChange={() => toggleEvent(draft, event)} />
            {event === "serverRestart" && draft.events.includes(event) && <div className="sp-set-sub" role="group" aria-label="Restart Filters">
              <ChipGroup label="Scope" options={scopeOptions} selected={draft.restartScopes} onToggle={(scope) => update(draft.key, { restartScopes: toggled(draft.restartScopes, scope, ALL_SCOPES) })} />
              <ChipGroup label="Trigger" options={triggerOptions} selected={draft.restartTriggers} onToggle={(trigger) => update(draft.key, { restartTriggers: toggled(draft.restartTriggers, trigger, ALL_TRIGGERS) })} />
              <Setting id="hook-failures" title="Only Failed Restarts" checked={draft.restartFailuresOnly} onChange={(checked) => update(draft.key, { restartFailuresOnly: checked })} />
              {(!draft.restartScopes.length || !draft.restartTriggers.length) && <p className="sp-set-warn">Pick at least one scope and one trigger, or no restart is sent.</p>}
            </div>}
            {event === "mapStopped" && (draft.events.includes("mapStarted") || draft.events.includes("mapStopped")) && <div className="sp-set-sub" role="group" aria-label="Map Filters">
              <ChipGroup label="Map Types" options={categories} selected={draft.mapCategories} onToggle={(category) => update(draft.key, { mapCategories: toggled(draft.mapCategories, category, categories.map((entry) => entry.id)) })} />
              <ChipGroup label="Trigger" options={triggerOptions} selected={draft.mapTriggers} onToggle={(trigger) => update(draft.key, { mapTriggers: toggled(draft.mapTriggers, trigger, ALL_TRIGGERS) })} />
              {(!draft.mapCategories.length || !draft.mapTriggers.length) && <p className="sp-set-warn">Pick at least one map type and one trigger, or no map message is sent.</p>}
            </div>}
            {event === "dailyReport" && draft.events.includes(event) && <div className="sp-set-sub" role="group" aria-label="Daily Report Schedule"><div className="sp-form">
              <label className="sp-field"><span>Time</span><input type="time" step="60" required value={draft.dailyReportTime} onChange={(change) => update(draft.key, { dailyReportTime: change.target.value })} /></label>
              <label className="sp-field"><span>Timezone</span><input list="webhook-timezones" required value={draft.dailyReportTimezone} placeholder="UTC" onChange={(change) => update(draft.key, { dailyReportTimezone: change.target.value })} /></label>
            </div></div>}
          </div>)}</section>
        </div>
        <div className="sp-flex between sp-set-barspace">
          <div className="sp-flex"><button type="button" className="sp-btn" disabled={busy || !draft.id || dirty} title={!draft.id ? "Save this webhook to send a test." : dirty ? "Save your changes first." : undefined} onClick={() => { void sendTest(draft); }}><Send size={16} aria-hidden="true" />Send Test Message</button>
            <InlineActionResult result={result} resultKey={`test-${draft.key}`} /></div>
          <button type="button" className="sp-btn ghost" disabled={busy} onClick={() => { close(); removeWebhook(draft); }}><Trash2 size={16} aria-hidden="true" />Remove Webhook</button>
        </div>
      </>; }}
    </Expand>}
    {adding && <AddWebhook onClose={() => setAdding(false)} onAdd={addWebhook} />}
    <SaveBar changes={changes} saving={saving} blocked={busy} saveLabel="Save Webhooks" status={result?.key === "save" ? <InlineActionResult result={result} resultKey="save" /> : undefined}
      onDiscard={() => { apply(settings); setResult(null); }} onSave={() => { void save(); }} />
  </div>;
}

function hostOf(url: string) {
  try { return `${new URL(url.trim()).host}/…`; } catch { return ""; }
}

function AddWebhook({ onClose, onAdd }: { onClose: () => void; onAdd: (type: WebhookType, name: string, url: string) => void }) {
  const [type, setType] = useState<WebhookType>("discord");
  const [name, setName] = useState("Discord");
  const [url, setUrl] = useState("");
  const form = useId();
  return <Dialog title="Add Webhook" width={480} onClose={onClose} footer={<><button type="button" className="sp-btn ghost" onClick={onClose}>Cancel</button><button type="submit" form={form} className="sp-btn primary" disabled={!/^https:\/\/\S+\.\S+/.test(url.trim()) || !name.trim()}>Add Webhook</button></>}>
    <form id={form} className="sp-stack" onSubmit={(event) => { event.preventDefault(); onAdd(type, name.trim(), url.trim()); }}>
      <div className="sp-field"><span>Type</span><Segments label="Type" value={type} onChange={(next) => { setType(next); if (/^(Discord|My Endpoint)$/.test(name)) setName(next === "discord" ? "Discord" : "My Endpoint"); }} items={TYPES} /></div>
      <label className="sp-field"><span>Name</span><input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} /></label>
      <label className="sp-field"><span>Webhook URL</span><input value={url} autoComplete="off" spellCheck={false} placeholder={type === "discord" ? "https://discord.com/api/webhooks/..." : "https://..."} onChange={(event) => setUrl(event.target.value)} /><small>Stored on the server. It is never shown again after saving.</small></label>
    </form>
  </Dialog>;
}
