import { Segments } from "../../spatial";
import { displayAmount } from "./ActivityDetails";
import { scale, type HourSlot } from "./hourlyValues";
import type { TimelineEntry } from "./ActivityTimeline";

export type ChartMetric = "online" | "solari";
const HEIGHT = 130;
const hourLabel = (at: number) => String(new Date(at).getHours()).padStart(2, "0");

/** 24 hours of recorded values with the events of each hour below. An hour is a button that filters the timeline. */
export function ActivityChart({ metric, onMetric, slots, values, headline, events, selected, onSelect, single }: {
  metric: ChartMetric; onMetric: (metric: ChartMetric) => void; slots: HourSlot[]; values: (number | null)[]; headline: number | bigint | null;
  events: { at: number; tone?: TimelineEntry["tone"] }[]; selected: number | null; onSelect: (hour: number) => void; single?: string;
}) {
  const { min, max } = scale(values, metric === "online");
  const y = (value: number) => HEIGHT - 3 - (value - min) / (max - min || 1) * (HEIGHT - 8);
  const known = values.filter((value): value is number => value !== null), peak = known.length ? Math.max(...known) : null;
  // Gaps stay gaps: every run of known hours is its own line.
  const runs: [number, number][][] = [];
  values.forEach((value, index) => { if (value === null) return; if (!index || values[index - 1] === null) runs.push([]); runs.at(-1)!.push([index / 23 * 400, y(value)]); });
  const text = (value: number) => metric === "online" ? `${value} ${value === 1 ? "player" : "players"}` : `${displayAmount(value)} Solari`;
  return <section className="sp-card sp-activity-chart" aria-label="Last 24 Hours">
    <div className="sp-flex between">
      <div className="sp-activity-big"><strong>{headline === null ? "—" : displayAmount(headline)}</strong><span>{metric === "solari" ? single ? "Solari in this wallet, sampled every hour" : "Solari in all wallets, sampled every hour" : <><span>players online now</span>{peak !== null && <span>, {peak} at the peak</span>}</>}</span></div>
      <Segments label="Chart" value={metric} onChange={onMetric} items={[{ id: "online", label: "Players Online" }, { id: "solari", label: "Solari" }]} />
    </div>
    <div className="sp-activity-plot">
      <svg viewBox={`0 0 400 ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">{runs.map((run, index) => {
        const line = run.map(([x, at]) => `${x.toFixed(1)} ${at.toFixed(1)}`).join("L");
        return <g key={index}><path d={`M${line}L${run.at(-1)![0].toFixed(1)} ${HEIGHT}L${run[0][0].toFixed(1)} ${HEIGHT}Z`} className="area" /><path d={run.length > 1 ? `M${line}` : `M${line}h.01`} className="line" /></g>;
      })}</svg>
      {!known.length && <p>{metric === "online" ? "Session history starts with the first successful sample." : "Wallet history starts with the first successful sample."}</p>}
      <div className="sp-activity-hours">{slots.map(({ from }, index) => {
        const here = events.filter((event) => event.at >= from && event.at < from + 3_600_000), value = values[index];
        const label = `${hourLabel(from)}:00`, count = `${here.length} ${here.length === 1 ? "event" : "events"}`;
        return <button type="button" key={from} aria-pressed={selected === index} aria-label={[label, value === null ? "Not Recorded" : text(value), count].join(", ")} onClick={() => onSelect(index)}>
          <span className="tip"><strong>{label}</strong>{value === null ? "Not Recorded" : text(value)}{here.length > 0 && <><br />{count}</>}</span>
          {value !== null && <i style={{ top: `calc(var(--plot-height) * ${y(value) / HEIGHT} - 5px)` }} />}
          <span className="marks">{here.slice(0, 3).map((event, at) => <span key={at} className={event.tone === "ok" ? "" : event.tone} />)}</span>
        </button>;
      })}</div>
      <div className="sp-activity-axis" aria-hidden="true">
        {slots.map(({ from }, index) => index % 3 === 0 && <span key={from}>{hourLabel(from)}</span>)}
      </div>
    </div>
  </section>;
}
