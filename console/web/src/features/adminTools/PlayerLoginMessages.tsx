import { useCallback, useEffect, useRef, useState } from "react";
import { Mail } from "lucide-react";
import { ApiError } from "../../api/client";
import { adminApi, type PlayerLoginMessage } from "../../api/admin";
import { PlayerTiles, targetNames, targetSummary, type PlayerTarget } from "../players/playerTargets";
import { friendlyInlineError } from "../players/playerAdminUtils";
import { TaskFlow } from "./TaskFlow";

/** The queue of private messages that wait for a login. `available` turns false when the session may not read it. */
export function useLoginMessages() {
  const [messages, setMessages] = useState<PlayerLoginMessage[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [error, setError] = useState("");
  const revision = useRef(0);
  const load = useCallback(async () => {
    const started = revision.current;
    try {
      const response = await adminApi.playerLoginMessages();
      // A list that was requested before a change must not bring the old queue back.
      if (started !== revision.current) return;
      setMessages(response.messages);
      setError("");
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 403) setAvailable(false);
      else setError(friendlyInlineError(failure));
    }
  }, []);
  useEffect(() => {
    if (!available) return undefined;
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 10_000);
    return () => window.clearInterval(timer);
  }, [available, load]);
  async function change(request: () => Promise<{ messages: PlayerLoginMessage[] }>) {
    revision.current += 1;
    const response = await request();
    revision.current += 1;
    setMessages(response.messages);
  }
  return {
    messages, available, error,
    queue: (playerIds: string[], message: string) => change(() => adminApi.queuePlayerLoginMessage(playerIds, message)),
    cancel: (id: string) => change(() => adminApi.cancelPlayerLoginMessage(id))
  };
}

const MAX_LENGTH = 500;

export function LoginMessageFlow({ origin, onClose, onQueue }: { origin: HTMLElement | null; onClose: () => void; onQueue: (playerIds: string[], message: string) => Promise<void> }) {
  const [message, setMessage] = useState("");
  const [targets, setTargets] = useState<PlayerTarget[]>([]);
  return <TaskFlow icon={Mail} title="Login Message" text="Leave a private note that waits for the next login." origin={origin} onClose={onClose} onReset={() => { setMessage(""); setTargets([]); }} action="Queue Message" busyLabel="Queueing..."
    run={async () => { await onQueue(targets.map(({ id }) => id), message); return { title: "Message Queued", text: `Waiting for ${targetNames(targets)}.` }; }} steps={[
      { title: "What Do You Want to Say?", ok: Boolean(message.trim()), summary: message, body: <label className="sp-field"><span>Private Message</span><textarea rows={4} maxLength={MAX_LENGTH} value={message} placeholder="Write a private message" onChange={(event) => setMessage(event.target.value)} /></label> },
      { title: "Who Is It For?", ok: targets.length > 0, summary: targetSummary(targets), body: <PlayerTiles selected={targets} onChange={setTargets} hint="Offline players are fine, the message waits for them." /> },
      { title: "Check and Queue", ok: true, summary: "", body: <><div className="sp-inset" dir="auto" data-no-translate>{message}</div><p className="muted">Each player sees it once, on the next login.</p></> }
    ]} />;
}
