import { useState } from "react";
import type { ExchangeTransaction } from "../../api/exchange";
import { formatCount } from "./format";

const WIDTH = 760;
const HEIGHT = 190;
const DAY = 86_400_000;

// Average unit price per day of one item and grade against the bot price. Prices that exceed a safe integer only
// lose precision in their position on the chart.
export function PriceTrend({ sales, days, botPrice, limited = false }: { sales: ExchangeTransaction[]; days: number; botPrice: number | null; limited?: boolean }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const now = Date.now();
  const byDay = new Map<number, { units: number; value: number }>();
  for (const sale of sales) {
    const day = days - 1 - Math.floor((now - Date.parse(sale.capturedAt)) / DAY), units = Number(sale.units), price = Number(sale.unitPrice);
    if (!(day >= 0) || !(units > 0) || !Number.isFinite(price)) continue;
    const entry = byDay.get(Math.min(days - 1, day)) || { units: 0, value: 0 };
    byDay.set(Math.min(days - 1, day), { units: entry.units + units, value: entry.value + units * price });
  }
  const points = [...byDay].map(([day, { units, value }]) => ({ day, price: value / units })).sort((a, b) => a.day - b.day);
  if (points.length < 2) return <p className="muted sp-ex-chart-empty">{sales.length ? "A price trend appears once sales were recorded on two days." : "No sales of this grade were recorded in the last 30 days."}</p>;
  const all = [...points.map((point) => point.price), ...(botPrice === null ? [] : [botPrice])], high = Math.max(...all) * 1.04, low = Math.min(...all) * .96;
  const x = (day: number) => day / (days - 1) * WIDTH, y = (price: number) => 10 + (high - price) / (high - low || 1) * (HEIGHT - 20);
  const line = points.map((point) => `${x(point.day).toFixed(1)} ${y(point.price).toFixed(1)}`).join("L");
  const active = hovered === null ? null : points[hovered];
  return <figure className="sp-ex-chart"><div className="sp-ex-legend"><span><i />Average Sale</span>{botPrice !== null && <span><i className="dash" />Bot Price</span>}{limited && <span className="muted">Newest {formatCount(sales.length)} sales only</span>}
    <output className="sp-push sp-num">{active && `${active.day === days - 1 ? "Today" : `${days - 1 - active.day} d ago`}: ${formatCount(Math.round(active.price))} Solari`}</output></div>
    <div className="sp-ex-plot"><div className="sp-ex-y sp-num">{[high, (high + low) / 2, low].map((value, index) => <span key={index}>{formatCount(Math.round(value))}</span>)}</div>
      <div className="sp-ex-area" onPointerLeave={() => setHovered(null)} onPointerMove={(event) => { const box = event.currentTarget.getBoundingClientRect(), day = (event.clientX - box.left) / box.width * (days - 1); setHovered(points.reduce((best, point, index) => Math.abs(point.day - day) < Math.abs(points[best].day - day) ? index : best, 0)); }}>
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={`Average sale price per day, ${formatCount(Math.round(points[0].price))} to ${formatCount(Math.round(points.at(-1)!.price))} Solari`}>
          <path className="grid" d={`M0 ${HEIGHT / 2}H${WIDTH}M0 10H${WIDTH}M0 ${HEIGHT - 10}H${WIDTH}`} /><path className="fill" d={`M${line}L${x(points.at(-1)!.day)} ${HEIGHT}L${x(points[0].day)} ${HEIGHT}Z`} />
          {botPrice !== null && <path className="bot" d={`M0 ${y(botPrice)}H${WIDTH}`} />}<path className="line" d={`M${line}`} /></svg>
        {active && <b style={{ left: `${active.day / (days - 1) * 100}%` }} />}</div></div>
    <div className="sp-ex-x"><span>{days} days ago</span><span>{Math.round(days / 2)} days ago</span><span>Today</span></div></figure>;
}
