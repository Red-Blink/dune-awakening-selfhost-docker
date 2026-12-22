import { useEffect, useState } from "react";
import { RefreshCw, ShoppingCart } from "lucide-react";
import type { MarketBotStatus, MarketBuybackSchedule, MarketSeedSchedule } from "../../api/marketBot";
import { runFailed, timeSince, timeUntil } from "./format";

function ScheduleCell({ title, schedule, now }: { title: string; schedule: MarketBuybackSchedule | MarketSeedSchedule; now: number }) {
  const failed = runFailed(schedule.lastRunStatus);
  return <div className="market-strip-cell">
    <span>{title}</span>
    <strong>{schedule.enabled ? timeUntil(schedule.nextRunAt, now) : "Off"}</strong>
    <span className={failed ? "market-strip-failed" : ""} title={schedule.lastRunDetail || undefined}>
      {schedule.lastRunAt ? `${failed ? "Failed" : "Last run"} ${timeSince(schedule.lastRunAt, now)}` : "No runs yet"}
    </span>
  </div>;
}

// Keeps the Market Bot's state in view on every tab of the Market Board.
export function MarketBotStrip({ status, busy, canWrite, onRunBuyback, onRunSeed }: {
  status: MarketBotStatus;
  busy: string;
  canWrite: boolean;
  onRunBuyback: () => void;
  onRunSeed: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [status]);
  // Missing settings (older API) mean backups are on, matching the server default.
  const backups = status.settings?.safetyBackups !== false;
  return <section className="market-strip" aria-label="Market Bot Status">
    <ScheduleCell title="Next Reseed" schedule={status.seed} now={now} />
    <ScheduleCell title="Next Buyback" schedule={status.buyback} now={now} />
    <div className="market-strip-cell">
      <span>Safety Backups</span>
      <strong className={backups ? "market-strip-ok" : "market-strip-failed"}>{backups ? "On" : "Off"}</strong>
      <span>{backups ? "Before reseed and buyback" : "No restore point"}</span>
    </div>
    {canWrite && <div className="market-strip-actions">
      <button type="button" onClick={onRunBuyback} disabled={Boolean(busy) || !status.buyback.exchangeId}><ShoppingCart size={16} aria-hidden="true" />{busy === "buyback" ? "Running…" : "Run Buyback"}</button>
      <button type="button" onClick={onRunSeed} disabled={Boolean(busy) || !status.seed.exchangeId}><RefreshCw size={16} aria-hidden="true" />{busy === "seed" ? "Running…" : "Reseed Now"}</button>
    </div>}
  </section>;
}
