import { useEffect, useRef, useState } from "react";
import type { ExchangeHistoryBucket, ExchangeTransactionOverview } from "../../api/exchange";
import { SegmentedControl } from "../../components/common/SegmentedControl";
import { formatCompact, formatCount, formatWhole } from "./format";

export type SalesMetric = "solari" | "events";
export const SALES_PARTIES = [
  { id: "player", label: "Players" },
  { id: "bot", label: "Market Bots" },
  { id: "npc", label: "NPC Broker" }
] as const;
const HEIGHT = 190;
const LEFT = 52;
const BOTTOM = 22;
const TOP = 8;

export function bucketLabel(bucket: ExchangeHistoryBucket, unit: ExchangeTransactionOverview["unit"]) {
  const from = new Date(bucket.from);
  if (unit === "hour") return from.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (unit === "month") return from.toLocaleDateString(undefined, { month: "short", year: "numeric" });
  const day = (date: Date) => date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return unit === "week" ? `${day(from)} – ${day(new Date(Date.parse(bucket.to) - 1))}` : day(from);
}

function axisMaximum(value: number) {
  const power = 10 ** Math.floor(Math.log10(Math.max(1, value)));
  return ([1, 2, 5, 10].find((step) => step * power >= value) ?? 10) * power;
}

// Stacked columns, one per period. The exact amounts are in the tooltip and in
// each column's accessible name; Number() only affects the drawn height.
export function SalesChart({ buckets, unit, selected, onSelect }: {
  buckets: ExchangeHistoryBucket[];
  unit: ExchangeTransactionOverview["unit"];
  selected: string;
  onSelect: (bucket: ExchangeHistoryBucket | null) => void;
}) {
  const [metric, setMetric] = useState<SalesMetric>("solari");
  const [width, setWidth] = useState(720);
  const [hovered, setHovered] = useState(-1);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(Math.max(280, element.clientWidth)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const amount = (bucket: ExchangeHistoryBucket, party: typeof SALES_PARTIES[number]["id"]) => Number(bucket[party][metric]);
  const total = (bucket: ExchangeHistoryBucket) => SALES_PARTIES.reduce((sum, party) => sum + amount(bucket, party.id), 0);
  const exact = (bucket: ExchangeHistoryBucket, party: typeof SALES_PARTIES[number]["id"]) => metric === "events" ? formatCount(bucket[party].events) : formatWhole(bucket[party].solari);
  const exactTotal = (bucket: ExchangeHistoryBucket) => formatWhole(SALES_PARTIES.reduce((sum, party) => sum + BigInt(bucket[party.id][metric]), 0n).toString());
  const maximum = axisMaximum(Math.max(0, ...buckets.map(total)));
  const step = (width - LEFT) / Math.max(1, buckets.length);
  const bar = Math.min(24, step * .68);
  const y = (value: number) => TOP + (HEIGHT - BOTTOM - TOP) * (1 - value / maximum);
  const every = Math.ceil(buckets.length / Math.max(2, Math.floor((width - LEFT) / (unit === "week" ? 110 : 64))));
  const active = buckets[hovered];
  const center = LEFT + (hovered + .5) * step;

  return <section className="market-card" aria-label="Sales Over Time">
    <header>
      <h3>{metric === "solari" ? "Sales Value in Solari" : "Number of Sales"}</h3>
      <span className="market-legend">{SALES_PARTIES.map((party) => <span key={party.id}><i className={`market-party-${party.id}`} />{party.label}</span>)}</span>
      <SegmentedControl name="exchange-sales-metric" ariaLabel="Chart Values" value={metric} onChange={setMetric} options={[{ value: "solari", label: "Value" }, { value: "events", label: "Sales" }]} />
    </header>
    <div className="market-chart" ref={ref} onMouseLeave={() => setHovered(-1)}>
      <svg viewBox={`0 0 ${width} ${HEIGHT}`} role="group" aria-label="Select a period to show only its sales">
        {[0, .5, 1].map((part) => <g key={part}><path className="market-chart-grid" d={`M${LEFT} ${y(maximum * part)}H${width}`} /><text x={LEFT - 8} y={y(maximum * part) + 4} textAnchor="end">{formatCompact(maximum * part)}</text></g>)}
        {buckets.map((bucket, index) => {
          const x = LEFT + index * step + (step - bar) / 2;
          let base = 0;
          const label = bucketLabel(bucket, unit);
          const isSelected = selected === bucket.from;
          const toggle = () => onSelect(isSelected ? null : bucket);
          return <g key={bucket.from}>
            {SALES_PARTIES.map((party) => {
              const value = amount(bucket, party.id);
              if (!value) return null;
              const bottom = y(base) - (base ? 2 : 0);
              base += value;
              return <rect key={party.id} className={`market-party-${party.id}`} x={x} y={y(base)} width={bar} height={Math.max(1, bottom - y(base))} rx={Math.min(2, bar / 4)} />;
            })}
            <rect className={`market-chart-hit${isSelected ? " selected" : ""}`} x={LEFT + index * step} y={TOP - 4} width={step} height={HEIGHT - BOTTOM - TOP + 4} role="button" tabIndex={0}
              aria-pressed={isSelected} aria-label={`${label}: ${exactTotal(bucket)} ${metric === "solari" ? "Solari" : "sales"}`}
              onMouseEnter={() => setHovered(index)} onFocus={() => setHovered(index)} onBlur={() => setHovered(-1)} onClick={toggle}
              onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(); } }} />
            {index % every === 0 && <text x={Math.min(width - 24, x + bar / 2)} y={HEIGHT - 5} textAnchor="middle">{unit === "week" ? label.split(" – ")[0] : label}</text>}
          </g>;
        })}
      </svg>
      {active && <div className="market-chart-tip" style={center > width / 2 ? { right: width - center + 14 } : { left: center + 14 }} aria-hidden="true">
        <strong>{bucketLabel(active, unit)}</strong>
        {SALES_PARTIES.map((party) => <span key={party.id}><span><i className={`market-party-${party.id}`} />{party.label}</span><b>{exact(active, party.id)}</b></span>)}
        <span><span>Total</span><b>{exactTotal(active)}</b></span>
      </div>}
    </div>
  </section>;
}
