import { useEffect, useState } from "react";
import { ApiError } from "../../api/client";
import { adminApi, type PlayerLoginMessage } from "../../api/admin";
import { StatusPill } from "../../components/common/DisplayPrimitives";
import { PermissionGate } from "../../lib/consoleAccess";
import { useFormSubmission } from "../../lib/formSubmission";
import { friendlyInlineError } from "../players/playerAdminUtils";
import { LoginMessageRecipients, type LoginMessageRecipient } from "./LoginMessageRecipients";

const STATUS_LABELS = { pending: "Pending", sending: "Sending", sent: "Sent", failed: "Failed", cancelled: "Cancelled" };
export function PlayerLoginMessages({ active = true, onAccessDenied }: { active?: boolean; onAccessDenied?: () => void }) {
  const [messages, setMessages] = useState<PlayerLoginMessage[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [recipients, setRecipients] = useState<LoginMessageRecipient[]>([]);
  const [message, setMessage] = useState("");
  const { pending: busy, run: submit } = useFormSubmission();
  const [queueOpen, setQueueOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    if (busy || !available || !active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await adminApi.playerLoginMessages();
        if (cancelled) return;
        setMessages(response.messages);
        setLoadError("");
      } catch (error) {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 403) {
          setAvailable(false);
          onAccessDenied?.();
          return;
        }
        setLoadError(friendlyInlineError(error));
      }
      if (!cancelled) timer = setTimeout(refresh, 10_000);
    }
    void refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [active, available, busy, onAccessDenied]);

  function changeQueue(cancelId?: string) {
    if (busy || (!cancelId && (!recipients.length || !message.trim()))) return;
    return submit(async () => {
      setError("");
      setNotice("");
      try {
        const response = cancelId ? await adminApi.cancelPlayerLoginMessage(cancelId) : await adminApi.queuePlayerLoginMessage(recipients.map(({ id }) => id), message);
        setMessages(response.messages);
        setQueueOpen(true);
        if (!cancelId) {
          setMessage("");
          setRecipients([]);
        }
        setNotice(cancelId ? "Message cancelled." : "Message queued for the selected recipients.");
      } catch (error) {
        setError(friendlyInlineError(error));
      }
    });
  }

  if (!available) return null;

  return <section className="login-message-panel" aria-labelledby="login-message-title">
    <h4 id="login-message-title">Message on Next Login</h4>
    <p className="muted">Send the same private message to each selected player on their next login.</p>
    <PermissionGate action="admin:player-login-messages:write">
    <LoginMessageRecipients selected={recipients} onChange={setRecipients} disabled={busy || !messages} active={active} />
    <label className="broadcast-message">Message
      <textarea rows={3} maxLength={500} value={message} disabled={busy} onChange={(event) => setMessage(event.target.value)} placeholder="Write a private message" />
    </label>
    <div className="broadcast-controls-row">
      <button type="button" disabled={busy || !recipients.length || !message.trim()} onClick={() => void changeQueue()}>Queue Message</button>
      {notice && <span className="inline-action-result success" role="status">{notice}</span>}
    </div>
    </PermissionGate>
    {error && <p className="danger-note" role="alert">{error}</p>}
    {loadError && <p className="danger-note" role="status">{loadError}</p>}
    <details className="technical-details login-message-queue" open={queueOpen} onToggle={(event) => setQueueOpen(event.currentTarget.open)}>
      <summary>Message Queue</summary>
      {messages?.length ? <ul className="login-message-list">
        {messages.map((entry) => <li key={entry.id}>
          <div className="panel-title">
            <strong data-no-translate>{entry.recipientName}</strong>
            <StatusPill value={STATUS_LABELS[entry.status]} />
          </div>
          {entry.message && <p dir="auto" data-no-translate>{entry.message}</p>}
          {entry.error && <p className="danger-note">{entry.error}</p>}
          <div className="action-line">
            <time className="muted" dateTime={entry.finishedAt || entry.createdAt} data-no-translate>
              {new Date(entry.finishedAt || entry.createdAt).toLocaleString()}
            </time>
            {entry.status === "pending" && <PermissionGate action="admin:player-login-messages:write"><button type="button" disabled={busy} onClick={() => void changeQueue(entry.id)}>Cancel Message</button></PermissionGate>}
          </div>
        </li>)}
      </ul> : <p className="muted">{messages ? "No player messages yet." : "Loading Messages…"}</p>}
    </details>
  </section>;
}
