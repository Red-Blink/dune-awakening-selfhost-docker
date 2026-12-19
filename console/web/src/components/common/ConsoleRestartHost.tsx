import { useEffect, useState, useSyncExternalStore } from "react";
import { restartConsoleAndReload } from "../../lib/consoleRestart";
import {
  RESTART_COUNTDOWN_SECONDS, currentRestartOffer, currentRestartPending, registerRestartHost,
  setRestartPending, settleRestartOffer, subscribeRestartWindow,
} from "../../lib/consoleRestartWindow";
import { modalFocus } from "./accessibility";

type Me = { allowedActions?: string[]; consoleRestartPending?: { since: string; reason: string } | null };
const POLL_MS = 30_000;

// The one restart window and the restart-pending banner (#1786). Mounted once,
// beside the app. The banner shows what the server remembers (every signed-in
// administrator sees it, and it survives a reload) or what this page was just
// told, until the Console has restarted.
export function ConsoleRestartHost() {
  const offer = useSyncExternalStore(subscribeRestartWindow, currentRestartOffer);
  const pending = useSyncExternalStore(subscribeRestartWindow, currentRestartPending);
  const [canRestart, setCanRestart] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState("");
  const [seconds, setSeconds] = useState(RESTART_COUNTDOWN_SECONDS);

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
        if (me.consoleRestartPending) setRestartPending({ ...me.consoleRestartPending, restartToken: known?.restartToken });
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
    const timer = window.setInterval(() => setSeconds((left) => left - 1), 1000);
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") settleRestartOffer("later"); };
    window.addEventListener("keydown", onKey);
    return () => { window.clearInterval(timer); window.removeEventListener("keydown", onKey); };
  }, [offer]);

  useEffect(() => {
    if (offer && seconds <= 0) settleRestartOffer("now");
  }, [offer, seconds]);

  async function restartFromBanner() {
    setRestarting(true); setError("");
    try {
      await restartConsoleAndReload(() => true, { restartToken: pending?.restartToken, onTimeout: setError });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not restart the Console.");
    } finally { setRestarting(false); }
  }

  return <>
    {pending && !offer && <div className="console-restart-banner" role="status">
      <span><strong>Console restart pending.</strong> {pending.reason}. Restart the Console to apply it. Everyone is signed out for about a minute; game servers are not affected.</span>
      {(canRestart || pending.restartToken) && <button type="button" disabled={restarting} onClick={() => { void restartFromBanner(); }}>{restarting ? "Restarting..." : "Restart now"}</button>}
      {error && <span className="error" role="alert">{error}</span>}
    </div>}
    {offer && <div ref={modalFocus} className="modal-overlay" role="presentation" onMouseDown={() => settleRestartOffer("later")}>
      <section className="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="console-restart-title" aria-describedby="console-restart-message" onMouseDown={(event) => event.stopPropagation()}>
        <div className="confirm-modal-title"><h3 id="console-restart-title">Console restart needed</h3></div>
        <p id="console-restart-message">{offer.reason}. The Console must restart to apply it. Everyone is signed out for about a minute; game servers are not affected.</p>
        <p aria-live="polite">{`Restarting in ${Math.max(seconds, 0)} s`}</p>
        <div className="confirm-modal-actions">
          <button type="button" onClick={() => settleRestartOffer("later")}>Later</button>
          <button type="button" className="success" onClick={() => settleRestartOffer("now")}>Restart now</button>
        </div>
      </section>
    </div>}
  </>;
}
