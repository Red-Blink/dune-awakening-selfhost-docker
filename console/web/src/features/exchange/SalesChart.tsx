import type { ExchangeHistoryBucket, ExchangeTransactionOverview } from "../../api/exchange";
import { formatCompact, formatCount, formatWhole } from "./format";

export type SalesMetric = "solari" | "events";
export const SALES_PARTIES = [
  { id: "player", label: "Players" },
  { id: "bot", label: "Market Bots" },
  { id: "npc", label: "NPC Broker" }
] as const;

export function bucketLabel(bucket: ExchangeHistoryBucket, unit: ExchangeTransactionOverview["unit"]) {
  const from = new Date(bucket.from);
  if (unit === "hour") return from.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (unit === "month") return from.toLocaleDateString(undefined, { month: "short", year: "numeric" });
  const day = (date: Date) => date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return unit === "week" ? `${day(from)} – ${day(new Date(Date.parse(bucket.to) - 1))}` : day(from);
}

// Stacked columns, one per period. The exact amounts are in the title and accessible name of each column; Number() only
// affects the drawn height.
export function SalesChart({ buckets, unit, selected, metric, party, onSelect }: {
  buckets: ExchangeHistoryBucket[];
  unit: ExchangeTransactionOverview["unit"];
  selected: string;
  metric: SalesMetric;
  party: string;
  onSelect: (bucket: ExchangeHistoryBucket | null) => void;
}) {
  const parties = SALES_PARTIES.filter(({ id }) => party === "all" || party === id);
  const total = (bucket: ExchangeHistoryBucket) => parties.reduce((sum, { id }) => sum + Number(bucket[id][metric]), 0);
  const exact = (bucket: ExchangeHistoryBucket, id: typeof SALES_PARTIES[number]["id"]) => metric === "events" ? formatCount(bucket[id].events) : formatWhole(bucket[id].solari);
  const exactTotal = (bucket: ExchangeHistoryBucket) => formatWhole(parties.reduce((sum, { id }) => sum + BigInt(bucket[id][metric]), 0n).toString());
  const maximum = Math.max(1, ...buckets.map(total));
  const every = Math.ceil(buckets.length / 14);
  return <section className="sp-ex-bars-box" aria-label="Sales Over Time">
    <div className={`sp-ex-bars ${buckets.length > 16 ? "many" : ""}`} role="group" aria-label="Select a period to show only its sales">{buckets.map((bucket, index) => {
      const label = bucketLabel(bucket, unit), value = total(bucket), chosen = selected === bucket.from;
      return <button type="button" className="sp-ex-bar" key={bucket.from} aria-pressed={chosen} aria-label={`${label}: ${exactTotal(bucket)} ${metric === "solari" ? "Solari" : "sales"}`} title={[label, ...parties.map(({ id, label: name }) => `${name}: ${exact(bucket, id)}`)].join("\n")} onClick={() => onSelect(chosen ? null : bucket)}>
        <span className="sp-num sp-small">{value ? formatCompact(value) : ""}</span>
        <span className="sp-ex-stack" style={{ height: `${value / maximum * 130}px` }}>{parties.map(({ id }) => Number(bucket[id][metric]) > 0 && <i key={id} className={`party-${id}`} style={{ flex: Number(bucket[id][metric]) / value }} />)}</span>
        <small className="sp-num">{(buckets.length - 1 - index) % every === 0 ? unit === "week" ? label.split(" – ")[0] : label : "\u00a0"}</small></button>;
    })}</div>
    <div className="sp-ex-legend">{parties.map(({ id, label }) => <span key={id}><i className={`party-${id}`} />{label}</span>)}<span className="muted">{metric === "solari" ? "Value in Solari" : "Number of Sales"}</span></div>
  </section>;
}
