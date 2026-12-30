import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChartNoAxesColumn, ChevronDown, ChevronUp, Clock, Map as MapIcon, Plus, RotateCw, Rocket, Send, Trash2 } from "lucide-react";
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
import { SecretInput } from "../../components/SecretInput";
import { InlineActionResult, type InlineActionResultState } from "../../components/common/InlineActionResult";
import { formatAbsoluteDateTime } from "../../lib/display";
import { browserTimezone, supportedTimezones } from "../../lib/timezones";

const ALL_SCOPES: RestartScope[] = ["battlegroup", "map", "service"];
const ALL_TRIGGERS: TriggerKind[] = ["manual", "automatic"];
const SCOPE_LABELS: Record<RestartScope, string> = { battlegroup: "Battlegroup", map: "Maps", service: "Services" };
const TRIGGER_LABELS: Record<TriggerKind, string> = { manual: "Manual", automatic: "Automatic" };
const MENTION_LABELS: Record<MentionMode, string> = { never: "Never", failures: "On failures", always: "Always" };
const EVENT_ORDER: WebhookEvent[] = ["serverRestart", "mapStarted", "mapStopped", "gameUpdate", "consoleUpdate", "dailyReport"];
// One list for all webhooks; as a constant, React skips it when the form changes.
const TIMEZONES = <datalist id="webhook-timezones">{supportedTimezones().map((timezone) => <option key={timezone} value={timezone} />)}</datalist>;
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
  return delivery.ok ? `Last message delivered ${when}.` : `Last message failed ${when}: ${delivery.error}`;
}

// Toggles one value in a list, keeping the order of `all`.
function toggled<T extends string>(list: T[], value: T, all: readonly T[]) {
  return list.includes(value) ? list.filter((entry) => entry !== value) : all.filter((entry) => entry === value || list.includes(entry));
}

function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean }) {
  return <label className={`wh-switch${checked ? " on" : ""}${disabled ? " disabled" : ""}`}>
    <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
    <span className="wh-switch-track" aria-hidden="true"><span className="wh-switch-thumb" /></span>
    <span className="wh-switch-label">{label}</span>
  </label>;
}

function ChipGroup<T extends string>({ label, options, selected, onToggle }: {
  label: string; options: { id: T; label: string }[]; selected: T[]; onToggle: (value: T) => void;
}) {
  return <div className="wh-chip-group" role="group" aria-label={label}>
    <span className="wh-chip-group-label">{label}</span>
    <div className="wh-chips">
      {options.map((option) => <button type="button" key={option.id} className="wh-chip" aria-pressed={selected.includes(option.id)}
        onClick={() => onToggle(option.id)}>{option.label}</button>)}
    </div>
  </div>;
}

function EventGroup({ icon, title, description, active, children }: { icon: ReactNode; title: string; description: string; active: boolean; children: ReactNode }) {
  return <section className={`wh-event-group${active ? " active" : ""}`} aria-label={title}>
    <header className="wh-event-group-head">
      <span className="wh-event-icon" aria-hidden="true">{icon}</span>
      <div><strong>{title}</strong><p className="muted">{description}</p></div>
    </header>
    <div className="wh-event-group-body">{children}</div>
  </section>;
}

export function WebhooksSection() {
  const [settings, setSettings] = useState<WebhookSettings | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [interval, setIntervalValue] = useState("60");
  const [dirty, setDirty] = useState(false);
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
    setDirty(false);
  }

  useEffect(() => {
    mounted.current = true;
    webhooksApi.settings()
      .then((next) => {
        if (!mounted.current) return;
        apply(next);
        // A single webhook opens on its own; several start collapsed.
        if (next.webhooks.length === 1) setExpanded({ [next.webhooks[0].id]: true });
      })
      .catch((error) => { if (mounted.current) setLoadError(friendlyApiError(error)); });
    return () => { mounted.current = false; };
  }, []);

  function markDirty() {
    setDirty(true);
    setResult(null);
  }

  function changeDrafts(change: (current: Draft[]) => Draft[]) {
    setDrafts(change);
    markDirty();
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

  function addWebhook() {
    const draft = newDraft(settings?.mapCategories?.length ? settings.mapCategories : FALLBACK_MAP_CATEGORIES);
    changeDrafts((current) => [...current, draft]);
    setExpanded((current) => ({ ...current, [draft.key]: true }));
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
      // Keep the cards that were open; new cards map to their saved ids by position.
      setExpanded((current) => Object.fromEntries(next.webhooks
        .filter((hook, index) => current[hook.id] || current[drafts[index]?.key])
        .map((hook) => [hook.id, true])));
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
    ? <p className="attention-text" role="alert">Could not load webhook settings: {loadError}</p>
    : <p className="muted"><span className="loading-dots">Loading Webhooks</span></p>;

  const limits = settings.limits;
  const categories = settings.mapCategories?.length ? settings.mapCategories : FALLBACK_MAP_CATEGORIES;
  const scopeOptions = ALL_SCOPES.map((id) => ({ id, label: SCOPE_LABELS[id] }));
  const triggerOptions = ALL_TRIGGERS.map((id) => ({ id, label: TRIGGER_LABELS[id] }));

  return <div className="wh">
    {TIMEZONES}
    <p className="muted wh-intro">
      Post a message to Discord or any HTTPS endpoint when the server restarts, a map instance starts or stops, or a game or Console update is available. Each webhook has its own events and filters.
    </p>

    {drafts.length === 0 && <div className="wh-empty">
      <strong>No webhooks configured yet.</strong>
      <span className="muted">Add one to get notified in Discord or in your own tools.</span>
    </div>}

    {drafts.map((draft, index) => {
      const open = Boolean(expanded[draft.key]);
      const status = draft.lastDelivery ? (draft.lastDelivery.ok ? "ok" : "fail") : "none";
      const mapOn = draft.events.includes("mapStarted") || draft.events.includes("mapStopped");
      const restartOn = draft.events.includes("serverRestart");
      const dailyOn = draft.events.includes("dailyReport");
      const updatesOn = draft.events.includes("gameUpdate") || draft.events.includes("consoleUpdate");
      return <article className={`wh-card${open ? " open" : ""}${draft.enabled ? "" : " paused"}`} key={draft.key} aria-label={`Webhook ${index + 1}`}>
        <header className="wh-card-head">
          <button type="button" className="wh-card-toggle" aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} webhook ${index + 1}`}
            onClick={() => setExpanded((current) => ({ ...current, [draft.key]: !open }))}>
            <span className={`wh-status wh-status-${status}`} aria-hidden="true" />
            <span className="wh-card-title">
              <strong>{draft.name || "Webhook"}</strong>
              <span className="muted">{draft.events.length} {draft.events.length === 1 ? "event" : "events"}{draft.hasUrl ? ` · ${draft.urlHint}` : ""}</span>
            </span>
            <span className={`wh-badge wh-badge-${draft.type}`}>{draft.type === "discord" ? "Discord" : "Generic JSON"}</span>
            {open ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
          </button>
          <Switch label="Enabled" checked={draft.enabled} onChange={(checked) => update(draft.key, { enabled: checked })} />
        </header>

        {open && <div className="wh-card-body">
          <section className="wh-block" aria-label="Connection">
            <h4 className="wh-block-title">Connection</h4>
            <div className="wh-fields">
              <label>Name
                <input value={draft.name} maxLength={60} onChange={(event) => update(draft.key, { name: event.target.value })} />
              </label>
              <div className="wh-field">
                <span className="wh-field-label" id={`type-${draft.key}`}>Type</span>
                <div className="wh-segmented" role="radiogroup" aria-labelledby={`type-${draft.key}`}>
                  {(["discord", "generic"] as WebhookType[]).map((type) => <button type="button" key={type} role="radio" aria-checked={draft.type === type}
                    onClick={() => update(draft.key, { type })}>{type === "discord" ? "Discord" : "Generic JSON"}</button>)}
                </div>
              </div>
              <label className="wh-wide">Webhook URL
                <SecretInput value={draft.url}
                  placeholder={draft.hasUrl ? `Saved (${draft.urlHint}). Leave empty to keep it.` : draft.type === "discord" ? "https://discord.com/api/webhooks/..." : "https://..."}
                  onChange={(event) => update(draft.key, { url: event.target.value })} />
              </label>
              {draft.type === "generic" && <label className="wh-wide" title="Adds an X-DuneDocker-Signature header so the receiver can verify each message.">Signing secret (optional)
                <SecretInput value={draft.signingSecret} disabled={draft.removeSigningSecret}
                  placeholder={draft.hasSigningSecret ? "Saved. Leave empty to keep it." : "At least 16 characters"}
                  onChange={(event) => update(draft.key, { signingSecret: event.target.value })} />
              </label>}
              {draft.type === "generic" && draft.hasSigningSecret && <div className="wh-wide">
                <Switch label="Remove signing secret" checked={draft.removeSigningSecret}
                  onChange={(checked) => update(draft.key, { removeSigningSecret: checked, signingSecret: "" })} />
              </div>}
              {draft.type === "discord" && <>
                <label title="Discord: Server Settings → Roles → right-click the role → Copy Role ID (Developer Mode must be on).">Mention role (ID, optional)
                  <input value={draft.discordMentionRoleId} inputMode="numeric" placeholder="123456789012345678"
                    onChange={(event) => update(draft.key, { discordMentionRoleId: event.target.value.replace(/\D/g, "").slice(0, 25) })} />
                </label>
                <div className="wh-field">
                  <span className="wh-field-label" id={`mention-${draft.key}`}>Mention the role</span>
                  <div className="wh-segmented" role="radiogroup" aria-labelledby={`mention-${draft.key}`}>
                    {(["never", "failures", "always"] as MentionMode[]).map((mode) => <button type="button" key={mode} role="radio"
                      aria-checked={draft.discordMentionOn === mode} disabled={!draft.discordMentionRoleId}
                      onClick={() => update(draft.key, { discordMentionOn: mode })}>{MENTION_LABELS[mode]}</button>)}
                  </div>
                </div>
              </>}
            </div>
          </section>

          <section className="wh-block" aria-label="Events">
            <h4 className="wh-block-title">Events</h4>
            <div className="wh-event-groups">
              <EventGroup icon={<RotateCw size={18} />} title="Server restarts" description="When a restart finishes, started manually or automatically." active={restartOn}>
                <Switch label="Server restart" checked={restartOn} onChange={() => toggleEvent(draft, "serverRestart")} />
                {restartOn && <>
                  <ChipGroup label="Scope" options={scopeOptions} selected={draft.restartScopes}
                    onToggle={(scope) => update(draft.key, { restartScopes: toggled(draft.restartScopes, scope, ALL_SCOPES) })} />
                  <ChipGroup label="Trigger" options={triggerOptions} selected={draft.restartTriggers}
                    onToggle={(trigger) => update(draft.key, { restartTriggers: toggled(draft.restartTriggers, trigger, ALL_TRIGGERS) })} />
                  <Switch label="Only failed restarts" checked={draft.restartFailuresOnly} onChange={(checked) => update(draft.key, { restartFailuresOnly: checked })} />
                  {(!draft.restartScopes.length || !draft.restartTriggers.length) && <p className="attention-text wh-hint">Pick at least one scope and one trigger, or no restart is sent.</p>}
                </>}
              </EventGroup>

              <EventGroup icon={<MapIcon size={18} />} title="Map instances" description="Dynamic maps the autoscaler or an admin starts and stops: Landsraad, dungeons, story, Deep Desert and more." active={mapOn}>
                <div className="wh-switch-row">
                  <Switch label="Map started" checked={draft.events.includes("mapStarted")} onChange={() => toggleEvent(draft, "mapStarted")} />
                  <Switch label="Map stopped" checked={draft.events.includes("mapStopped")} onChange={() => toggleEvent(draft, "mapStopped")} />
                </div>
                {mapOn && <>
                  <ChipGroup label="Map types" options={categories} selected={draft.mapCategories}
                    onToggle={(category) => update(draft.key, { mapCategories: toggled(draft.mapCategories, category, categories.map((entry) => entry.id)) })} />
                  <ChipGroup label="Trigger" options={triggerOptions} selected={draft.mapTriggers}
                    onToggle={(trigger) => update(draft.key, { mapTriggers: toggled(draft.mapTriggers, trigger, ALL_TRIGGERS) })} />
                  {(!draft.mapCategories.length || !draft.mapTriggers.length) && <p className="attention-text wh-hint">Pick at least one map type and one trigger, or no map message is sent.</p>}
                </>}
              </EventGroup>

              <EventGroup icon={<Rocket size={18} />} title="Updates" description="When the update check finds a new version. Each version is announced once." active={updatesOn}>
                <div className="wh-switch-row">
                  <Switch label="Game update available" checked={draft.events.includes("gameUpdate")} onChange={() => toggleEvent(draft, "gameUpdate")} />
                  <Switch label="Console update available" checked={draft.events.includes("consoleUpdate")} onChange={() => toggleEvent(draft, "consoleUpdate")} />
                </div>
              </EventGroup>

              <EventGroup icon={<ChartNoAxesColumn size={18} />} title="Daily Report" description="One summary a day: map starts, restarts, failures and the most started maps of the last 24 hours." active={dailyOn}>
                <Switch label="Daily Report" checked={dailyOn} onChange={() => toggleEvent(draft, "dailyReport")} />
                {dailyOn && <div className="wh-report-time">
                  <label>Time
                    <input type="time" step="60" required value={draft.dailyReportTime} onChange={(event) => update(draft.key, { dailyReportTime: event.target.value })} />
                  </label>
                  <label>Timezone
                    <input list="webhook-timezones" required value={draft.dailyReportTimezone} placeholder="UTC" onChange={(event) => update(draft.key, { dailyReportTimezone: event.target.value })} />
                  </label>
                </div>}
              </EventGroup>
            </div>
          </section>

          <footer className="wh-card-foot">
            {draft.lastDelivery
              ? <p className={draft.lastDelivery.ok ? "muted" : "attention-text"}>{deliveryText(draft.lastDelivery)}</p>
              : <p className="muted">{draft.id ? "No message sent since the Console started." : "Save this webhook to send a test."}</p>}
            <div className="action-row">
              <button type="button" disabled={busy || !draft.id || dirty} title={dirty ? "Save your changes first." : undefined}
                onClick={() => { void sendTest(draft); }}><Send size={15} aria-hidden="true" /> Send Test</button>
              <button type="button" className="danger" disabled={busy}
                onClick={() => changeDrafts((current) => current.filter((entry) => entry.key !== draft.key))}><Trash2 size={15} aria-hidden="true" /> Remove</button>
              <InlineActionResult result={result} resultKey={`test-${draft.key}`} />
            </div>
          </footer>
        </div>}
      </article>;
    })}

    <button type="button" className="wh-add" disabled={busy || drafts.length >= limits.maxWebhooks} onClick={addWebhook}>
      <Plus size={16} aria-hidden="true" /> Add Webhook
    </button>

    <div className="wh-save-bar">
      <label className="wh-interval"><span className="wh-interval-label"><Clock size={15} aria-hidden="true" /> Update check interval (minutes)</span>
        <input type="number" min={limits.updateCheckMinutes.min} max={limits.updateCheckMinutes.max} value={interval}
          onChange={(event) => { setIntervalValue(event.target.value); markDirty(); }} />
      </label>
      <div className="action-row">
        {dirty && <span className="muted wh-unsaved">Unsaved changes</span>}
        <button type="button" disabled={busy || !dirty} onClick={() => { void save(); }}>{saving ? "Saving..." : "Save Webhooks"}</button>
        <InlineActionResult result={result} resultKey="save" />
      </div>
    </div>
  </div>;
}
