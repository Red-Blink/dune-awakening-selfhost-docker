import { useEffect, useState } from "react";
import type { MarketBotStatus, MarketBuybackSchedule, MarketSeedSchedule } from "../../api/marketBot";
import { runFailed, timeSince, timeUntil } from "./format";

function Schedule({ title, schedule, now }: { title: string; schedule: MarketBuybackSchedule | MarketSeedSchedule; now: number }) {
  const failed = runFailed(schedule.lastRunStatus);
  return <span title={schedule.lastRunDetail || (schedule.lastRunAt ? `Last run ${timeSince(schedule.lastRunAt, now)}` : "No runs yet")}><span className="muted">{title}</span> <span>{schedule.enabled ? timeUntil(schedule.nextRunAt, now) : "Paused"}</span>
    {failed && schedule.lastRunAt && <span className="sp-bad">{`Failed ${timeSince(schedule.lastRunAt, now)}`}</span>}</span>;
}

// Keeps the Market Bot's state in view on every tab of the page.
export function MarketBotStrip({ status }: { status: MarketBotStatus }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [status]);
  // Missing settings (older API) mean backups are on, matching the server default.
  const backups = status.settings?.safetyBackups !== false;
  return <section className="sp-ex-strip" aria-label="Market Bot Status">
    <span><span className={`sp-dot ${status.seed.enabled || status.buyback.enabled ? "ok" : "attention"}`} aria-hidden="true" /><strong>Market Bot</strong></span>
    <Schedule title="Next Reseed" schedule={status.seed} now={now} />
    <Schedule title="Next Buyback" schedule={status.buyback} now={now} />
    <span className={backups ? "" : "sp-warn"} title={backups ? "Before every reseed and buyback" : "No restore point is created"}><span className="muted">Safety Backups</span> <span>{backups ? "On" : "Off"}</span></span>
  </section>;
}
