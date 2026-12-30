import { useEffect, useState } from "react";
import { api, post } from "../../api/client";
import "./WelcomeBackRecovery.css";

type Package = {
  tier: number;
  types: number;
  units: number;
  items: { name: string; quantity: number }[];
};
type Recovery = {
  state: "none" | "review" | "approved" | "partial" | "stopped" | "complete";
  id?: string;
  tier?: number;
  suggested?: number;
  options?: Package[];
  reason?: string;
  total?: number;
  remaining?: number;
  failedAt?: string;
};
type Props = {
  playerId: string;
  playerName: string;
  offline: boolean;
  confirm: (message: string, options: { title: string; warning: string; confirmLabel: string }) => Promise<boolean>;
};

export function WelcomeBackRecovery({ playerId, playerName, offline, confirm }: Props) {
  const path = `/api/players/${encodeURIComponent(playerId)}/welcome-back`;
  const [entry, setEntry] = useState<Recovery>();
  const [selection, setSelection] = useState<{ id: string; tier: number }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let closed = false;
    async function read() {
      try {
        const latest = await api<Recovery>(path, { cache: "no-store" });
        if (!closed) setEntry(latest);
      } catch {
        if (!closed) setEntry(undefined);
      }
    }
    if (busy) return;
    void read();
    const timer = window.setInterval(() => { if (!document.hidden) void read(); }, 30000);
    return () => { closed = true; window.clearInterval(timer); };
  }, [path, busy, refresh]);

  // Keep the ordinary repair panel unchanged until the game reports a failure.
  if (!entry || entry.state === "none" || !entry.id) return null;
  const id = entry.id;
  const selected = selection?.id === id ? selection.tier : entry.suggested;
  const pack = entry.options?.find(p => p.tier === selected);
  const review = entry.state === "review";
  const total = entry.total ?? 0;
  const delivered = total - (entry.remaining ?? total);
  const status = { review: "Needs review", approved: "Queued", partial: "Partially delivered",
    complete: "Delivered", stopped: "Stopped" }[entry.state];

  async function approve() {
    if (!pack || !offline || busy) return;
    setBusy(true);
    setError("");
    try {
      if (!await confirm(`Has ${playerName} checked that Rewards is empty and confirmed they received no items?`, {
        title: `Recover Welcome Back · Tier ${pack.tier}`,
        warning: "A late Funcom delivery could duplicate these items. Recovery starts automatically while the player is offline and cannot be undone.",
        confirmLabel: "Confirm and Queue"
      })) return;
      const response = await post<{ result: Recovery }>(path, {
        id, tier: pack.tier, emptyConfirmed: true, confirmation: "RECOVER WELCOME BACK"
      });
      setEntry(response.result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to queue this reward. Refresh and check the player.");
    } finally {
      setBusy(false);
      setRefresh(value => value + 1);
    }
  }

  return <div className="welcomeBackRepair">
    <div className="sp-setting"><div>
      <strong>Welcome Back</strong>
      <small>{status}{entry.tier ? ` · Tier ${entry.tier}` : ""}</small>
    </div>
    {review && <button type="button" className="sp-btn sm" disabled={!offline || busy || !pack} onClick={() => void approve()}>
      {busy ? "Checking…" : "Recover Package"}
    </button>}</div>
    <div className="welcomeBackContent">
      {review ? <>
        <span>Funcom couldn’t confirm the claim. Ask the player to check Rewards and their backpack first.</span>
        {entry.failedAt && <time dateTime={entry.failedAt}>{new Date(entry.failedAt).toLocaleString()}</time>}
        <label>Research tier
          <select value={selected || ""} disabled={busy} onChange={e => setSelection({ id, tier: Number(e.target.value) })}>
            <option value="" disabled>Choose a tier</option>
            {entry.options?.map(p => <option key={p.tier} value={p.tier}>Tier {p.tier}{p.tier === entry.suggested ? " (suggested)" : ""}</option>)}
          </select>
        </label>
        {pack && <details>
          <summary>{pack.types} item types · {pack.units.toLocaleString()} units</summary>
          <ul>{pack.items.map((item, index) => <li key={index}><span>{item.name}</span><span>×{item.quantity.toLocaleString()}</span></li>)}</ul>
        </details>}
        <span>{offline ? "Only what fits is delivered. Remaining items resume on later logouts." : "The player must log out before recovery."}</span>
      </> : <>
        <span role="status">{delivered.toLocaleString()} of {total.toLocaleString()} units delivered</span>
        {entry.reason && <span>{entry.reason}</span>}
      </>}
      {error && <span role="alert">{error}</span>}
    </div>
  </div>;
}
