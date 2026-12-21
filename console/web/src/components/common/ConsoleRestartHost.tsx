import { useEffect, useState, useSyncExternalStore } from "react";
import { restartConsoleAndReload } from "../../lib/consoleRestart";
import {
  RESTART_COUNTDOWN_SECONDS, currentRestartOffer, currentRestartPending, registerRestartHost,
  setRestartPending, settleRestartOffer, subscribeRestartWindow,
} from "../../lib/consoleRestartWindow";
import { modalFocus } from "./accessibility";

type Me = { allowedActions?: string[]; consoleRestartPending?: { since: string; reason: string } | null };
const POLL_MS = 30_000;
const DISMISSED_KEY = "console-restart-banner-dismissed";
const NOTE_MS = 10_000;
// The reason comes from the server (or the panel that asked) as English text. The sentences
// below are whole literals so the translation catalog sees them; an unknown reason is shown as sent.
function reasonText(reason: string): string {
  switch (reason) {
    case "Discord sign in was disabled": return "Discord sign in was disabled.";
    case "Discord sign in was enabled": return "Discord sign in was enabled.";
    case "The Discord connection was removed": return "The Discord connection was removed.";
    case "Discord sign in setup was finished": return "Discord sign in setup was finished.";
    default: return /[.!?]$/.test(reason) ? reason : `${reason}.`;
  }
}
const readDismissed = () => { try { return window.sessionStorage.getItem(DISMISSED_KEY); } catch { return null; } };

// The one restart window and the restart-pending banner (#1786). Mounted once,
// beside the app. The banner shows what the server remembers (every signed-in
// administrator sees it, and it survives a reload) or what this page was just
// told, until the Console has restarted.
export function ConsoleRestartHost() {
  const offer = useSyncExternalStore(subscribeRestartWindow, currentRestartOffer);
  const pending = useSyncExternalStore(subscribeRestartWindow, currentRestartPending);
  // null until the first answer: the banner does not claim a restart is impossible before it knows.
  const [canRestart, setCanRestart] = useState<boolean | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState("");
  const [seconds, setSeconds] = useState(RESTART_COUNTDOWN_SECONDS);
  // The banner can be put away for the rest of this browser session, so a restart that
  // cannot be started from here (the helper is not set up) does not nag forever.
  const [dismissedSince, setDismissedSince] = useState<string | null>(readDismissed);
  const [note, setNote] = useState(false);

  useEffect(() => registerRestartHost(), []);

  useEffect(() => {
    let cancelled = false;
    async function read() {
      try {
        const response = await fetch("/api/auth/me", { cache: "no-store", credentials: "include" });
        if (!response.ok || cancelled) return;
        const me = await response.json() as Me;
        if (cancelled) return;
        setCanRestart(Boolean(me.allowedActions?.includes("settings:write")));
        const known = currentRestartPending();
        if (me.consoleRestartPending) {
          // This page may have shown (and had dismissed) the change under its own clock before the
          // server's record arrived: carry the dismissal over to the server's timestamp.
          if (known && known.reason === me.consoleRestartPending.reason && known.since !== me.consoleRestartPending.since && readDismissed() === known.since) {
            try { window.sessionStorage.setItem(DISMISSED_KEY, me.consoleRestartPending.since); } catch { /* ignore */ }
            setDismissedSince(me.consoleRestartPending.since);
          }
          setRestartPending({ ...me.consoleRestartPending, restartToken: known?.restartToken });
        }
        else if (known && !currentRestartOffer()) setRestartPending(null);
      } catch { /* signed out or reconnecting: keep what this page already knows */ }
    }
    void read();
    const timer = window.setInterval(() => { void read(); }, POLL_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (!offer) return undefined;
    setSeconds(RESTART_COUNTDOWN_SECONDS);
    const timer = window.setInterval(() => setSeconds((left) => Math.max(left - 1, 0)), 1000);
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") settleRestartOffer("later"); };
    window.addEventListener("keydown", onKey);
    return () => { window.clearInterval(timer); window.removeEventListener("keydown", onKey); };
  }, [offer]);

  useEffect(() => {
    if (offer && seconds <= 0) settleRestartOffer("now");
  }, [offer, seconds]);

  useEffect(() => {
    if (!note) return undefined;
    const timer = window.setTimeout(() => setNote(false), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);

  function dismissBanner() {
    if (!pending) return;
    try { window.sessionStorage.setItem(DISMISSED_KEY, pending.since); } catch { /* private mode: dismissed for this page only */ }
    setDismissedSince(pending.since);
    setError("");
    setNote(true);
  }

  async function restartFromBanner() {
    setRestarting(true); setError("");
    try {
      await restartConsoleAndReload(() => true, { restartToken: pending?.restartToken, onTimeout: setError });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not restart the Console.");
    } finally { setRestarting(false); }
  }

  return <>
    {pending && !offer && dismissedSince !== pending.since && <div className="console-restart-banner" role="status">
      <span><strong>Console restart pending.</strong> {reasonText(pending.reason)} Restart the Console to apply it. The Console is unavailable while it restarts, usually about a minute, longer if it has to rebuild; game servers are not affected.</span>
      {!canRestart && !pending.restartToken && canRestart !== null && <span>This session cannot restart the Console. Run dune console restart on the server.</span>}
      {(canRestart || pending.restartToken) && <button type="button" disabled={restarting} onClick={() => { void restartFromBanner(); }}>{restarting ? "Restarting..." : "Restart now"}</button>}
      <button type="button" disabled={restarting} onClick={dismissBanner}>Dismiss</button>
      {error && <span className="error" role="alert">{error}</span>}
    </div>}
    {pending && !offer && dismissedSince === pending.since && note && <div className="console-restart-banner" role="status">
      <span>The restart banner is hidden. The change applies the next time the Console restarts; if it cannot be restarted from here, run dune console restart on the server.</span>
    </div>}
    {offer && <div ref={modalFocus} className="modal-overlay" role="presentation" onMouseDown={() => settleRestartOffer("later")}>
      <section className="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="console-restart-title" aria-describedby="console-restart-message" onMouseDown={(event) => event.stopPropagation()}>
        <div className="confirm-modal-title"><h3 id="console-restart-title">Console restart needed</h3></div>
        <p id="console-restart-message">{reasonText(offer.reason)} The Console must restart to apply it. The Console is unavailable while it restarts, usually about a minute, longer if it has to rebuild; game servers are not affected.</p>
        <p aria-live="polite">{`Restarting in ${seconds} s`}</p>
        <div className="confirm-modal-actions">
          <button type="button" onClick={() => settleRestartOffer("later")}>Later</button>
          <button type="button" className="success" onClick={() => settleRestartOffer("now")}>Restart now</button>
        </div>
      </section>
    </div>}
  </>;
}
