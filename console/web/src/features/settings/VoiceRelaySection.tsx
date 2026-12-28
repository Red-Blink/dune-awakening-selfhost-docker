import { useEffect, useRef, useState } from "react";
import { Activity, Copy, Info, MessageSquare, MicOff, ScrollText, Settings2 } from "lucide-react";
import { voiceRelayApi, type VoiceRelayStatus } from "../../api/voiceRelay";
import { serverApi } from "../../api/server";
import { setupApi, type Task } from "../../api/setup";
import { StatusPill } from "../../components/common/DisplayPrimitives";
import { InlineActionResult, type InlineActionResultState } from "../../components/common/InlineActionResult";
import { PageTabBar, usePageTabs, type PageTab } from "../../components/common/PageTabs";
import { copyText } from "../../lib/clipboard";
import { runGatedRestart, serviceRestartTarget, type RestartGate } from "../server/restartQueueGuard";
import { VoiceBlocks } from "./VoiceBlocks";
import { VoiceNotices } from "./VoiceNotices";
import { VoiceRelayLogs } from "./VoiceRelayLogs";

type ConfirmAction = (
  message: string,
  options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }
) => Promise<boolean>;

type VoiceRelaySectionProps = {
  confirmAction: ConfirmAction;
  // Restarting the Director goes through the restart queue like every other restart.
  restartGate?: RestartGate;
};

const TABS: PageTab[] = [
  { id: "status", label: "Status", icon: Activity, widgets: ["status"] },
  { id: "settings", label: "Settings", icon: Settings2, widgets: ["settings"] },
  { id: "notices", label: "Player Notices", icon: MessageSquare, widgets: ["notices"] },
  { id: "blocks", label: "Voice Blocks", icon: MicOff, widgets: ["blocks"] },
  { id: "log", label: "Log", icon: ScrollText, widgets: ["log"] }
];
const PORT_LIMITS = [1024, 65535] as const;
const RANGE_LIMITS = [1000, 50000] as const;

function statusLabel(status: VoiceRelayStatus) {
  if (!status.available) return "Not Available";
  if (!status.enabled) return "Disabled";
  if (status.paused) return "Paused";
  if (!status.running) return "Stopped";
  if (status.health === "starting") return "Starting";
  if (status.health === "unhealthy") return "Unhealthy";
  return "Running";
}

function tokensLabel(status: VoiceRelayStatus) {
  if (!status.enabled) return "Off";
  if (status.paused) return "Paused";
  // Stopped with the battlegroup: nothing to restart yet; it issues tokens when it starts.
  if (!status.directorRunning) return "Director Stopped";
  if (status.restartNeeded || !status.signedTokens) return "Restart Needed";
  return "Signed";
}

// The feed that tells the relay who is online, kicked, banned or voice blocked.
function presenceLabel(status: VoiceRelayStatus) {
  if (!status.enabled) return "Off";
  if (status.paused) return "Paused";
  if (!status.running) return "Stopped";
  if (status.presence === "live") return "Live";
  return status.presence === "stale" ? "Stale" : "Starting";
}

function portForwardNote(port: number) {
  return `Forward UDP ${port} on your router to this host so players outside your network can connect.`;
}

function enableConfirmMessage() {
  return "Turn on the voice relay? Only players who install the gme-voice-shim client file and launch with BattlEye off can use it. The Director then needs a restart, which restarts Survival_1.";
}

function rotateConfirmMessage() {
  return "Replace the voice key? Every player's current voice login stops working until the Director restarts and issues new ones.";
}

function inRange(value: string, [lo, hi]: readonly [number, number]) {
  const n = Number(value);
  return /^\d+$/.test(value.trim()) && n >= lo && n <= hi ? n : null;
}

export function VoiceRelaySection({ confirmAction, restartGate }: VoiceRelaySectionProps) {
  const [status, setStatus] = useState<VoiceRelayStatus | null>(null);
  const [busy, setBusy] = useState<"" | "toggle" | "save" | "rotate" | "restart">("");
  const [changingTo, setChangingTo] = useState(false);
  const [port, setPort] = useState("");
  const [range, setRange] = useState("");
  const [copied, setCopied] = useState(false);
  const [statusError, setStatusError] = useState("");
  const [result, setResult] = useState<InlineActionResultState | null>(null);
  // A Director restart already sent or queued: the button stays off until the notice clears.
  const [restartSent, setRestartSent] = useState<"" | "queued" | "dispatched">("");
  const [blockCount, setBlockCount] = useState(0);
  const { active: tab, select: selectTab, layoutEditMode, shows } = usePageTabs("arrakis.voiceRelayTab", TABS);
  const mounted = useRef(false);
  const busyRef = useRef(false);
  const revision = useRef(0);
  const edited = useRef(false);
  const queuedEntry = useRef("");

  function applyStatus(next: VoiceRelayStatus) {
    setStatus(next);
    if (!edited.current) {
      setPort(String(next.port));
      setRange(String(next.maxRange));
    }
    if (!next.restartNeeded) clearRestart();
  }

  function clearRestart(failure?: string) {
    queuedEntry.current = "";
    setRestartSent("");
    setResult((current) => failure ? { key: "restart", tone: "danger", text: failure }
      : current?.key === "restart" ? null : current);
  }

  // A queued restart that left the queue was run or cancelled: the button comes back, and the
  // notice goes away on its own if the restart ran.
  async function checkQueuedRestart() {
    const id = queuedEntry.current;
    if (!id) return;
    const entries = await serverApi.restartQueue().then((queue) => queue.state?.entries, () => undefined);
    if (mounted.current && queuedEntry.current === id && entries && !entries.some((entry) => entry.id === id)) clearRestart();
  }

  async function followRestart(task: Task) {
    let current = task;
    for (let i = 0; i < 900 && !["succeeded", "failed", "cancelled"].includes(current.status); i += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 1000));
      if (!mounted.current) return;
      current = await setupApi.task(current.id).then((response) => response.task, () => current);
    }
    if (!mounted.current) return;
    if (current.status !== "succeeded") {
      clearRestart("The Director restart failed. Check it in Server Control, then try again.");
      return;
    }
    // Read again before offering another restart: the last status may predate this one.
    const requestedRevision = revision.current;
    const next = await voiceRelayApi.status().catch(() => null);
    if (!mounted.current) return;
    if (next && requestedRevision === revision.current && !busyRef.current) applyStatus(next);
    clearRestart();
  }

  useEffect(() => {
    let active = true;
    let timer: number;
    mounted.current = true;
    async function refresh() {
      const requestedRevision = revision.current;
      try {
        if (!busyRef.current) {
          const next = await voiceRelayApi.status();
          if (active && requestedRevision === revision.current && !busyRef.current) {
            applyStatus(next);
            setStatusError("");
          }
          if (active) await checkQueuedRestart();
        }
      } catch (error) {
        if (active && requestedRevision === revision.current && !busyRef.current) {
          setStatusError(error instanceof Error ? error.message : String(error));
        }
      } finally {
        // Scheduled after completion so slow requests never overlap; keeps following changes
        // made from the command line too.
        if (active) timer = window.setTimeout(() => { void refresh(); }, 5000);
      }
    }
    void refresh();
    return () => {
      active = false;
      mounted.current = false;
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function act(kind: "toggle" | "save" | "rotate", call: () => Promise<VoiceRelayStatus>, done?: string) {
    busyRef.current = true;
    revision.current += 1;
    setBusy(kind);
    setStatusError("");
    setResult(null);
    // Toggle results show beside the switch; the others under the fields.
    const key = kind === "toggle" ? "toggle" : "action";
    try {
      const next = await call();
      if (!mounted.current) return;
      // Toggle and Save send the fields; Rotate Key doesn't, so unsaved edits stay.
      if (kind !== "rotate") edited.current = false;
      applyStatus(next);
      if (done) setResult({ key, tone: "success", text: done });
    } catch (error) {
      if (!mounted.current) return;
      setResult({ key, tone: "danger", text: error instanceof Error ? error.message : String(error) });
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy("");
    }
  }

  function fields() {
    const p = inRange(port, PORT_LIMITS);
    const r = inRange(range, RANGE_LIMITS);
    // The switch sits above every tab; show the field that stops it.
    if (p === null || r === null) selectTab("settings");
    if (p === null) {
      setResult({ key: "action", tone: "danger", text: "Enter a UDP port from 1024 to 65535." });
      return null;
    }
    if (r === null) {
      setResult({ key: "action", tone: "danger", text: "Enter a voice range from 1000 to 50000 cm." });
      return null;
    }
    return { port: p, maxRange: r };
  }

  async function toggle(enabled: boolean) {
    if (enabled) {
      const values = fields();
      if (!values) return;
      if (!await confirmAction(enableConfirmMessage(), { title: "Turn On Voice Relay", confirmLabel: "Turn On" })) return;
      setChangingTo(true);
      await act("toggle", () => voiceRelayApi.configure({ enabled: true, ...values }));
      return;
    }
    if (!await confirmAction("Turn off the voice relay? Players lose voice chat until it is turned back on.", { title: "Turn Off Voice Relay", confirmLabel: "Turn Off", danger: true })) return;
    setChangingTo(false);
    await act("toggle", () => voiceRelayApi.configure({ enabled: false }));
  }

  async function save() {
    const values = fields();
    if (!values || !status) return;
    if (!status.enabled) {
      // Nothing is stored while the relay is off: the values are sent when it is turned on.
      setResult({ key: "action", tone: "neutral", text: "Not saved yet: these values are used when you turn the relay on." });
      return;
    }
    await act("save", () => voiceRelayApi.configure({ enabled: true, ...values }), "Voice relay settings saved.");
  }

  async function rotate() {
    if (!await confirmAction(rotateConfirmMessage(), { title: "Rotate Voice Key", confirmLabel: "Rotate Key", danger: true })) return;
    await act("rotate", () => voiceRelayApi.rotateKey(), "New voice key in place. Restart the Director to apply it.");
  }

  async function restartDirector() {
    if (!restartGate) return;
    setResult(null);
    setBusy("restart");
    try {
      const gated = await runGatedRestart({
        restartGate,
        label: "Director",
        target: serviceRestartTarget("director"),
        note: "This also restarts Survival_1.",
        dispatch: async (opts) => {
          const response = await serverApi.restartService("director", opts);
          queuedEntry.current = response.queued ? response.entryId ?? "" : "";
          return response;
        }
      });
      if (!mounted.current) return;
      if (gated.outcome === "queued") {
        setRestartSent("queued");
        setResult({ key: "restart", tone: "success", text: "Restart queued. See the Restart Queue panel in Admin Tools." });
      }
      if (gated.outcome === "dispatched") {
        setRestartSent("dispatched");
        setResult({ key: "restart", tone: "success", text: "Restarting the Director. This notice clears once it is back." });
        if (gated.task) void followRestart(gated.task);
      }
    } catch (error) {
      if (mounted.current) setResult({ key: "restart", tone: "danger", text: error instanceof Error ? error.message : String(error) });
    } finally {
      if (mounted.current) setBusy("");
    }
  }

  async function copyFingerprint(value: string) {
    try {
      await copyText(value);
      if (mounted.current) setCopied(true);
    } catch {
      if (!mounted.current) return;
      setCopied(false);
      setResult({ key: "action", tone: "danger", text: "Could not copy automatically. Select the value and copy it manually." });
    }
  }

  if (status === null) return statusError
    ? <p className="attention-text" role="alert">Could not load voice relay status: {statusError} Retrying automatically.</p>
    : <p className="muted">Loading Voice Relay...</p>;

  const toggling = busy === "toggle";
  const enabled = toggling ? changingTo : status.enabled;
  const label = toggling ? changingTo ? "Starting" : "Stopping" : statusLabel(status);
  const needsAttention = enabled && !busy && !status.paused && (!status.running || status.health === "unhealthy");
  const locked = Boolean(busy) || Boolean(status.busy);
  // BattlEye on: turning the relay on is refused (the server says so too); turning it off stays possible.
  const battleyeBlocks = status.battleye && !status.enabled;

  const tabs = TABS.map((item) => item.id === "blocks" && blockCount > 0 ? { ...item, badge: String(blockCount) } : item);
  const clientNote = <div className="voice-relay-requirements" role="note" aria-label="Client requirement">
    <strong><Info size={16} aria-hidden="true" />Players need a client file</strong>
    <p>Each player installs the gme-voice-shim client file in their game folder and launches with BattlEye off (-nobattleye).</p>
    <p>It must never be used on official servers. Players without it can still play; they just won't hear or be heard.</p>
  </div>;

  return <div className="encrypted-api-section voice-relay-section">
    <div className="encrypted-api-intro">
      <p className="encrypted-api-description">
        Adds in-game proximity voice chat to this server. Dune's built-in voice service only works on official servers, so the relay carries voice between players instead. Players hear each other from their characters, within the voice range chosen under Settings.
      </p>
      <div className="encrypted-api-controls">
        {status.available ? <label className={`switch-checkbox encrypted-api-switch ${enabled ? "enabled" : "disabled"} ${toggling || label === "Starting" ? "is-pending" : needsAttention ? "needs-attention" : ""}`}
          title={toggling && changingTo ? "The first start builds the relay and can take a few minutes." : undefined}>
          <input type="checkbox" aria-label="Enable Voice Relay" disabled={locked || battleyeBlocks} checked={enabled}
            onChange={(event) => { void toggle(event.target.checked); }} />
          <span className="switch-label">Voice Relay</span>
          <strong className="switch-state" role="status" aria-label="Voice Relay Status">{label}</strong>
        </label> : <StatusPill value={label} />}
      </div>
    </div>
    {result?.key === "toggle" && <div role={result.tone === "danger" ? "alert" : "status"}><InlineActionResult result={result} resultKey="toggle" /></div>}

    {!status.available && <>
      {clientNote}
      <p className="attention-text">This installation does not include the voice relay. Update Dune Docker to get it.</p>
    </>}

    {status.available && <>
      {status.battleye && <div className="voice-relay-battleye" role="alert" aria-label="BattlEye warning">
        <strong>BattlEye is not compatible with the Voice Relay.</strong>
        <span>{status.enabled
          ? "BattlEye is on. The relay stops at the next battlegroup restart, when BattlEye takes effect. Disable BattlEye in User Settings > Server Security to keep voice chat."
          : "The Voice Relay needs BattlEye to be disabled. Disable BattlEye in User Settings > Server Security, then restart the battlegroup, to turn the relay on."}</span>
      </div>}
      {status.stoppedReason === "battleye" && !status.enabled && <p className="attention-text" role="status">
        The Voice Relay was stopped because BattlEye was turned on.
      </p>}
      {statusError && <p className="attention-text" role="alert">Could not refresh voice relay status: {statusError} Retrying automatically.</p>}
      {status.running && status.presence === "stale" && <p className="attention-text" role="status">
        The relay isn't getting player updates, so new kicks and voice blocks may not reach it. Check that the battlegroup's database is running, then run dune voice-relay reconcile.
      </p>}
      {status.restartNeeded && <div className="voice-relay-restart" role="status">
        <span>Restart the Director to apply the change. This restarts Survival_1.</span>
        {restartGate
          ? <button type="button" disabled={locked || Boolean(restartSent)} onClick={() => { void restartDirector(); }}>
            {busy === "restart" || restartSent === "dispatched" ? "Restarting..." : restartSent === "queued" ? "Restart Queued" : "Restart Director"}
          </button>
          : <span className="muted">Restart it from Server Control.</span>}
      </div>}
      {result?.key === "restart" && <div role={result.tone === "danger" ? "alert" : "status"}><InlineActionResult result={result} resultKey="restart" /></div>}

      {!layoutEditMode && <PageTabBar tabs={tabs} active={tab} onSelect={selectTab} label="Voice Relay sections" idPrefix="voice-relay-tab" panelId="voice-relay-panel" />}
      {/* Hidden rather than unmounted, so unsaved edits survive a look at another tab. */}
      <div id="voice-relay-panel" className="voice-relay-panel" role="tabpanel" aria-labelledby={layoutEditMode ? undefined : `voice-relay-tab-${tab}`}>
        <div className="voice-relay-pane" hidden={!shows("status")}>
          <dl className="voice-relay-tiles">
            <div><dt>Status</dt><dd>{label}</dd></div>
            <div><dt>UDP Port</dt><dd>{status.port}</dd></div>
            <div><dt>Voice Range</dt><dd>{Math.round(status.maxRange / 100)} m</dd></div>
            <div><dt>Voice Tokens</dt><dd className={tokensLabel(status) === "Restart Needed" ? "voice-relay-warn" : undefined}>{tokensLabel(status)}</dd></div>
            <div><dt>Presence</dt><dd className={presenceLabel(status) === "Stale" ? "voice-relay-warn" : undefined}>{presenceLabel(status)}</dd></div>
          </dl>
          {clientNote}
          <p className="muted voice-relay-note">The relay starts and stops with the battlegroup, so it shows Stopped while the battlegroup is stopped.</p>
        </div>

        <div className="voice-relay-pane" hidden={!shows("settings")}>
          <div className="encrypted-api-field">
            <span className="encrypted-api-field-label">Connection</span>
            <div className="voice-relay-fields">
              <label>
                <span>UDP Port</span>
                <input type="number" min={PORT_LIMITS[0]} max={PORT_LIMITS[1]} step={1} value={port} disabled={locked}
                  onChange={(event) => { edited.current = true; setPort(event.target.value); }} />
              </label>
              <label>
                <span>Voice Range (cm)</span>
                <input type="number" min={RANGE_LIMITS[0]} max={RANGE_LIMITS[1]} step={100} value={range} disabled={locked}
                  onChange={(event) => { edited.current = true; setRange(event.target.value); }} />
              </label>
              <button type="button" disabled={locked} onClick={() => { void save(); }}>{busy === "save" ? "Saving..." : "Save"}</button>
            </div>
            <p className="muted">Range 1000-50000 cm (10-500 m). 10000 is the game's own default.</p>
            <p className="muted">{portForwardNote(status.port)}</p>
          </div>
          {result?.key === "action" && <div role={result.tone === "danger" ? "alert" : "status"}><InlineActionResult result={result} resultKey="action" /></div>}

          <div className="encrypted-api-field">
            <div className="encrypted-api-field-heading">
              <span className="encrypted-api-field-label">Relay Identity</span>
              {status.fingerprint && <button type="button" aria-label={copied ? "Relay identity copied" : "Copy relay identity"} onClick={() => { void copyFingerprint(status.fingerprint); }}>
                <Copy size={16} aria-hidden="true" />{copied ? "Copied" : "Copy"}
              </button>}
            </div>
            {status.fingerprint ? <>
              <code className="encrypted-api-value">{status.fingerprint}</code>
              <p className="muted">The client file remembers this the first time it connects. Players can also set relay_pin to this value in gmeshim.ini to lock their client to this relay.</p>
            </> : <p className="muted">Shown while the relay is running.</p>}
          </div>

          <div className="encrypted-api-field">
            <div className="encrypted-api-field-heading">
              <span className="encrypted-api-field-label">Voice Key</span>
              <button type="button" className="danger" disabled={locked || !status.enabled} onClick={() => { void rotate(); }}>{busy === "rotate" ? "Rotating..." : "Rotate Key"}</button>
            </div>
            <p className="muted">Replace the voice key. Every player's current voice login stops working until the Director restarts.</p>
          </div>
        </div>

        <div className="voice-relay-pane" hidden={!shows("notices")}><VoiceNotices confirmAction={confirmAction} active={shows("notices")} /></div>
        <div className="voice-relay-pane" hidden={!shows("blocks")}><VoiceBlocks confirmAction={confirmAction} onCount={setBlockCount} /></div>
        <div className="voice-relay-pane" hidden={!shows("log")}>{status.enabled
          ? <VoiceRelayLogs active={shows("log")} />
          : <p className="muted">The relay is off. Turn it on to see its log here.</p>}</div>
      </div>
    </>}
  </div>;
}
