import type { ExchangeTransaction } from "../../api/exchange";
import { formatCount } from "./format";

const WIDTH = 360;
const HEIGHT = 92;

// Unit prices of one item and grade over time. Prices that exceed a safe
// integer only lose precision in their position on the chart.
export function PriceTrend({ sales, hours, limited = false }: { sales: ExchangeTransaction[]; hours: number; limited?: boolean }) {
  if (sales.length < 3) {
    return <p className="muted">{sales.length === 0 ? "No sales of this grade were recorded." : "A price trend appears after three recorded sales."}</p>;
  }
  const points = [...sales].reverse().map((sale) => ({ id: sale.id, at: Date.parse(sale.capturedAt), price: Number(sale.unitPrice), units: sale.units }));
  const prices = points.map((point) => point.price).sort((a, b) => a - b);
  const low = prices[0];
  const high = prices[prices.length - 1];
  const middle = prices.length >> 1;
  const median = prices.length % 2 ? prices[middle] : Math.round((prices[middle - 1] + prices[middle]) / 2);
  const now = Date.now();
  const start = now - hours * 3_600_000;
  const x = (at: number) => 6 + Math.max(0, Math.min(1, (at - start) / (now - start))) * (WIDTH - 12);
  const y = (price: number) => 8 + (high === low ? .5 : (high - price) / (high - low)) * (HEIGHT - 34);
  return <figure className="market-trend">
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-hidden="true">
      <path className="market-chart-grid" d={`M6 ${HEIGHT - 18}H${WIDTH - 6}`} />
      <path className="market-trend-line" d={`M${points.map((point) => `${x(point.at).toFixed(1)} ${y(point.price).toFixed(1)}`).join("L")}`} />
      {points.length <= 40 && points.map((point) => <circle key={point.id} cx={x(point.at)} cy={y(point.price)} r="4"><title>{`${formatCount(point.price)} Solari · ${new Date(point.at).toLocaleString()}`}</title></circle>)}
    </svg>
    <div className="market-trend-axis muted" aria-hidden="true"><span>30 Days Ago</span><span>Today</span></div>
    <figcaption>{`Median ${formatCount(median)} · Low ${formatCount(low)} · High ${formatCount(high)}`}{limited && <span className="muted">{` · Newest ${formatCount(sales.length)} sales only`}</span>}</figcaption>
  </figure>;
}
