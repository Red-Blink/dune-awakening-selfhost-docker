import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { voiceNoticesApi, type JoinedMode, type VoiceNotices as Notices, type VoiceNoticeSettings } from "../../api/voiceRelay";
import { InlineActionResult, type InlineActionResultState } from "../../components/common/InlineActionResult";
import { SegmentedControl } from "../../components/common/SegmentedControl";

type ConfirmAction = (message: string, options?: { title?: string; confirmLabel?: string; danger?: boolean }) => Promise<boolean>;

const MODES: { value: JoinedMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "first", label: "First join and recoveries" },
  { value: "every", label: "Every login" }
];

const PLACEHOLDERS = ["playerName", "url", "range"].map((name) => `{${name}}`);

// What the server whispers players about voice chat. Collapsed by default and loaded when opened.
export function VoiceNotices({ confirmAction }: { confirmAction: ConfirmAction }) {
  const [open, setOpen] = useState(false);
  const [notices, setNotices] = useState<Notices | null>(null);
  const [draft, setDraft] = useState<VoiceNoticeSettings | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "reset">("");
  const [result, setResult] = useState<InlineActionResultState | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!open || notices) return;
    voiceNoticesApi.get().then((next) => {
      if (!mounted.current) return;
      setNotices(next);
      setDraft(next.settings);
      setError("");
    }, (err) => { if (mounted.current) setError(err instanceof Error ? err.message : String(err)); });
  }, [open, notices]);

  const dirty = Boolean(notices && draft && JSON.stringify(draft) !== JSON.stringify(notices.settings));

  async function run(kind: "save" | "reset", call: () => Promise<Notices>, done: string) {
    setBusy(kind);
    setResult(null);
    try {
      const next = await call();
      if (!mounted.current) return;
      setNotices(next);
      // Sending the tip again doesn't save what's being edited, so the edits stay.
      if (kind === "save") setDraft(next.settings);
      setResult({ key: "notices", tone: "success", text: done });
    } catch (err) {
      if (mounted.current) setResult({ key: "notices", tone: "danger", text: err instanceof Error ? err.message : String(err) });
    } finally {
      if (mounted.current) setBusy("");
    }
  }

  async function sendAgain() {
    if (!await confirmAction("Send the setup tip again to every player who already got it, at their next login?", { title: "Send Setup Tip Again", confirmLabel: "Send Again" })) return;
    await run("reset", () => voiceNoticesApi.resetTips(), "Everyone can get the setup tip again, at their next login.");
  }

  async function clearOptOuts() {
    if (!await confirmAction("Let the setup tip reach the players who asked to stop it, from their next login?", { title: "Clear Opt-Outs", confirmLabel: "Clear" })) return;
    await run("reset", () => voiceNoticesApi.clearOptOuts(), "Opt-outs cleared.");
  }

  function change(patch: Partial<VoiceNoticeSettings>) {
    setDraft((current) => current && { ...current, ...patch });
    setResult(null);
  }

  return <div className="voice-relay-logs">
    <button type="button" className="playerAdmin_toggleHeader voice-relay-logs-toggle" aria-expanded={open}
      aria-label={open ? "Collapse Player Notices" : "Expand Player Notices"} onClick={() => setOpen(!open)}>
      {open ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}<span>Player Notices</span>
    </button>
    {open && error && <p className="attention-text" role="alert">Could not load the player notices: {error}</p>}
    {open && !error && !draft && <p className="muted">Loading...</p>}
    {open && draft && notices && <div className="voice-notices-body">
      <div className="voice-notices-group">
        <strong>Joined notice</strong>
        <p className="muted">Whispers a player that the server sees them on the relay.</p>
        <SegmentedControl name="voice-joined-notice" value={draft.joined} options={MODES} disabled={Boolean(busy)} ariaLabel="Joined notice"
          groupClassName="segmented-control voice-notices-modes" onChange={(joined) => change({ joined })} />
      </div>
      <div className="voice-notices-group">
        <label className="voice-notices-switch">
          <input type="checkbox" checked={draft.tipEnabled} disabled={Boolean(busy)} onChange={(event) => change({ tipEnabled: event.target.checked })} />
          <strong>Send a setup tip</strong>
        </label>
        <p className="muted">Whispers players who have never joined the relay, three minutes after they log in. It tells them to install a modified game file, so check the text first.</p>
        <p className="muted">It's sent every login until the player replies voice off; the message says so. If replies can't be read, it's sent once per player.</p>
        <label>
          <span className="voice-block-label"><span>Message</span><span className="muted" data-no-translate>{draft.tipText.length}/{notices.maxTipLength}</span></span>
          <textarea rows={4} maxLength={notices.maxTipLength} value={draft.tipText} disabled={Boolean(busy)} onChange={(event) => change({ tipText: event.target.value })} />
        </label>
        <p className="muted">Placeholders: <span data-no-translate>{PLACEHOLDERS.join(" ")}</span></p>
        <label>
          <span>Setup address</span>
          <input type="url" value={draft.url} disabled={Boolean(busy)} onChange={(event) => change({ url: event.target.value })} />
        </label>
      </div>
      <div className="voice-notices-actions">
        <button type="button" className="primary" disabled={Boolean(busy) || !dirty} onClick={() => { void run("save", () => voiceNoticesApi.save(draft), "Player notices saved."); }}>{busy === "save" ? "Saving..." : "Save"}</button>
        <button type="button" disabled={Boolean(busy)} onClick={() => change({ tipText: notices.defaults.tipText, url: notices.defaults.url })}>Restore Default Text</button>
        {notices.optedOut > 0 && <button type="button" disabled={Boolean(busy)} onClick={() => { void clearOptOuts(); }}>Clear Opt-Outs</button>}
        {!notices.canReply && notices.tipsSent > 0 && <button type="button" disabled={Boolean(busy)} onClick={() => { void sendAgain(); }}>Send Tip Again</button>}
        <span className="muted">{notices.tipsSent === 1 ? "Sent to 1 player" : `Sent to ${notices.tipsSent} players`}{notices.optedOut > 0 && <>, {notices.optedOut === 1 ? "1 opted out" : `${notices.optedOut} opted out`}</>}</span>
      </div>
      {result && <div role={result.tone === "danger" ? "alert" : "status"}><InlineActionResult result={result} resultKey="notices" /></div>}
    </div>}
  </div>;
}
