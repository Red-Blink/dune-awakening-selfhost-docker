import { Fragment, useEffect, useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { exchangeApi, type ExchangeHistoryBucket, type ExchangeTransaction, type ExchangeTransactionFilters, type ExchangeTransactionInterval, type ExchangeTransactionOverview, type ExchangeTransactionParty, type ExchangeTransactionsResponse } from "../../api/exchange";
import { GamePicture } from "../../components/common/GamePicture";
import { SegmentedControl } from "../../components/common/SegmentedControl";
import { NamedInput } from "../../components/common/accessibility";
import { exchangeDisplayLabel } from "./display";
import { downloadBlob } from "./downloadBlob";
import { csvCell, errorText, formatCompact, formatCount, formatWhole, gradeLabel } from "./format";
import { MARKET_DEFAULT_PAGE_SIZE, MarketEmpty, MarketItem, MarketPager, PinChip, type MarketJump, type MarketPin } from "./MarketTableParts";
import { SALES_PARTIES, SalesChart, bucketLabel } from "./SalesChart";

type Period = "24" | "168" | "720" | "2160" | "0";
const PERIODS: { value: Period; label: string; ariaLabel: string }[] = [
  { value: "24", label: "24 Hours", ariaLabel: "Last 24 Hours" },
  { value: "168", label: "7 Days", ariaLabel: "Last 7 Days" },
  { value: "720", label: "30 Days", ariaLabel: "Last 30 Days" },
  { value: "2160", label: "90 Days", ariaLabel: "Last 90 Days" },
  { value: "0", label: "All Time", ariaLabel: "All Recorded Time" }
];
const PARTIES: { id: ExchangeTransactionParty; label: string }[] = [{ id: "all", label: "All Parties" }, ...SALES_PARTIES];
const SEARCH_DELAY_MS = 250;
const EXPORT_PAGE_SIZE = 200;
const EXPORT_LIMIT = 10_000;

type Query = { q: string; period: Period; party: ExchangeTransactionParty; exchangeId: string; item: MarketPin | null; owner: MarketPin | null; bucket: ExchangeHistoryBucket | null; page: number; pageSize: number };
const DEFAULT_QUERY: Query = { q: "", period: "168", party: "all", exchangeId: "", item: null, owner: null, bucket: null, page: 0, pageSize: MARKET_DEFAULT_PAGE_SIZE };

function transactionTotal(row: ExchangeTransaction) {
  try { return (BigInt(row.units || "0") * BigInt(row.unitPrice || "0")).toString(); } catch { return "0"; }
}

function partyName(row: ExchangeTransaction) {
  if (row.ownerName) return row.ownerName;
  if (row.ownerId) return `Owner ${row.ownerId}`;
  return row.partyType === "npc" ? "NPC Broker" : "Unknown";
}

function average(total: string, events: number) {
  try { return events > 0 ? (BigInt(total) / BigInt(events)).toString() : "0"; } catch { return "0"; }
}

function difference(current: string, previous: string) {
  const before = Number(previous);
  if (!before) return "";
  const percent = Math.round((Number(current) / before - 1) * 100);
  return `${percent > 0 ? "+" : percent < 0 ? "−" : ""}${Math.abs(percent).toLocaleString()}%`;
}

function dayLabel(at: Date) {
  return at.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

function timeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return "UTC"; }
}

// With `interval`, shows the recorded orders around one wallet alert (Server
// Activity). Without it, the full Transactions tab.
export function ExchangeTransactionsTab({ onError, interval, jump = null, refreshKey = 0, onOpenItem }: {
  onError: (text: string) => void;
  interval?: ExchangeTransactionInterval;
  jump?: MarketJump;
  refreshKey?: number;
  onOpenItem?: (item: MarketPin) => void;
}) {
  const [query, setQuery] = useState<Query>(DEFAULT_QUERY);
  const [search, setSearch] = useState("");
  const [loadedResult, setResult] = useState<{ key: string; data: ExchangeTransactionsResponse } | null>(null);
  const result = loadedResult?.data ?? null;
  const [loadedOverview, setOverview] = useState<{ key: string; data: ExchangeTransactionOverview } | null>(null);
  const overview = loadedOverview?.data ?? null;
  const [loading, setLoading] = useState(true);
  const [refreshToken, setRefreshToken] = useState(0);
  const [openRow, setOpenRow] = useState("");
  const [exporting, setExporting] = useState(false);
  const requestId = useRef(0);
  const overviewId = useRef(0);

  const change = (patch: Partial<Query>) => setQuery((current) => ({ ...current, page: 0, ...patch }));
  const filters: ExchangeTransactionFilters = {
    q: query.q, hours: Number(query.period), party: query.party, exchangeId: query.exchangeId,
    templateId: query.item?.id, ownerId: query.owner?.id, since: query.bucket?.from, until: query.bucket?.to
  };
  const filterKey = JSON.stringify([filters, interval]);

  useEffect(() => {
    if (search.trim() === query.q) return;
    const timer = window.setTimeout(() => change({ q: search.trim(), bucket: null }), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [search, query.q]);

  useEffect(() => {
    if (!jump) return;
    setSearch("");
    setQuery((current) => ({ ...DEFAULT_QUERY, pageSize: current.pageSize, period: "720", item: jump.item }));
  }, [jump]);

  useEffect(() => {
    const id = ++requestId.current;
    setLoading(true);
    onError("");
    exchangeApi.transactions({ ...filters, page: query.page, pageSize: query.pageSize, interval })
      .then((response) => { if (requestId.current === id) setResult({ key: filterKey, data: response }); })
      .catch((error) => { if (requestId.current === id) onError(errorText(error)); })
      .finally(() => { if (requestId.current === id) setLoading(false); });
    return () => { requestId.current += 1; };
  }, [filterKey, query.page, query.pageSize, refreshToken, refreshKey, onError]);

  useEffect(() => {
    if (interval) return;
    const id = ++overviewId.current;
    exchangeApi.transactionOverview({ ...filters, timeZone: timeZone() })
      .then((response) => { if (overviewId.current === id) setOverview({ key: filterKey, data: response }); })
      // The table carries the same sales, so a missing chart is not an error.
      .catch(() => { if (overviewId.current === id) setOverview(null); });
    return () => { overviewId.current += 1; };
  }, [filterKey, refreshToken, refreshKey]);

  function clearFilters() {
    setSearch("");
    setQuery((current) => ({ ...DEFAULT_QUERY, period: current.period, pageSize: current.pageSize }));
  }

  async function exportCsv() {
    setExporting(true);
    onError("");
    try {
      // Pin the end of the period, so sales recorded meanwhile cannot shift the pages.
      const until = filters.until || new Date().toISOString();
      const rows = new Map<string, ExchangeTransaction>();
      for (let page = 0; page * EXPORT_PAGE_SIZE < EXPORT_LIMIT; page += 1) {
        const part = await exchangeApi.transactions({ ...filters, until, page, pageSize: EXPORT_PAGE_SIZE });
        for (const row of part.rows) rows.set(row.id, row);
        if (part.rows.length < EXPORT_PAGE_SIZE) break;
      }
      const lines = [["time", "item", "template_id", "grade", "units", "unit_price", "total", "party", "party_type", "exchange_id", "order_id"],
        ...[...rows.values()].map((row) => [new Date(row.capturedAt).toISOString(), row.displayName, row.templateId, row.qualityLevel, row.units, row.unitPrice, transactionTotal(row), partyName(row), row.partyType, row.exchangeId ?? "", row.orderId])];
      downloadBlob("exchange-transactions.csv", new Blob([lines.map((line) => line.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
      if (rows.size >= EXPORT_LIMIT) onError(`The export holds the newest ${formatCount(EXPORT_LIMIT)} transactions. Choose a shorter period to export the rest.`);
    } catch (error) {
      onError(errorText(error));
    } finally {
      setExporting(false);
    }
  }

  if (result && result.capabilities?.exchangeHistory === false) {
    return <p className="action-help-note">{result.reason || "Transaction recording is unsupported by the detected database schema."}</p>;
  }

  const rows = result?.rows ?? [];
  const summary = result?.summary ?? { events: 0, units: "0", solari: "0", firstCapturedAt: null };
  // List and overview load separately. Compare them only for the same filters.
  const previous = !query.bucket && loadedOverview?.key === loadedResult?.key && overview?.previous || null;
  const averageSale = average(summary.solari, summary.events);
  const tiles = [
    { label: "Recorded Sales", value: formatCount(summary.events), change: previous && difference(String(summary.events), String(previous.events)) },
    { label: "Units", value: formatWhole(summary.units), change: previous && difference(summary.units, previous.units) },
    { label: "Recorded Value in Solari", value: formatWhole(summary.solari), change: previous && difference(summary.solari, previous.solari) },
    { label: "Average Sale in Solari", value: formatWhole(averageSale), change: previous && difference(averageSale, average(previous.solari, previous.events)) }
  ];
  const exchangeIds = [...new Set([...overview?.exchangeIds ?? [], ...query.exchangeId ? [query.exchangeId] : []])];
  const filtered = Boolean(search || query.exchangeId || query.item || query.owner || query.bucket || query.party !== "all");
  let lastDay = "";

  return <div className="exchange-transactions">
    {interval && <p className="action-help-note">Recorded order values can differ from wallet proceeds.</p>}
    <div className="market-toolbar">
      {!interval && <SegmentedControl name="exchange-transaction-period" ariaLabel="Transaction Period" value={query.period} onChange={(period) => change({ period, bucket: null })} options={PERIODS} />}
      <NamedInput type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search Item or Owner" />
      {exchangeIds.length > 1 && <select aria-label="Exchange" value={query.exchangeId} onChange={(event) => change({ exchangeId: event.target.value, bucket: null })}>
        <option value="">All Exchanges</option>
        {exchangeIds.map((id) => <option key={id} value={id}>{`Exchange ${id}`}</option>)}
      </select>}
      {query.item && <PinChip pin={query.item} onRemove={() => change({ item: null, bucket: null })} />}
      {query.owner && <PinChip pin={query.owner} onRemove={() => change({ owner: null, bucket: null })} />}
      {filtered && <button type="button" onClick={clearFilters}>Clear Filters</button>}
      {!interval && <button type="button" className="market-toolbar-end" onClick={() => void exportCsv()} disabled={exporting || !rows.length}><Download size={16} aria-hidden="true" />{exporting ? "Exporting…" : "Export CSV"}</button>}
      <button type="button" onClick={() => setRefreshToken((value) => value + 1)} disabled={loading}><RefreshCw size={16} aria-hidden="true" />Refresh</button>
    </div>

    <div className="market-tiles" role="group" aria-label="Transaction Summary">
      {tiles.map((tile) => <div className="market-tile" key={tile.label}><span>{tile.label}</span><strong>{tile.value}</strong>{tile.change && <small>{`${tile.change} vs. the period before`}</small>}</div>)}
    </div>

    {!interval && overview && overview.buckets.length > 0 && <div className="market-charts">
      <SalesChart buckets={overview.buckets} unit={overview.unit} selected={query.bucket?.from ?? ""} onSelect={(bucket) => change({ bucket })} />
      <section className="market-card" aria-label="Top Items">
        <header><h3>Top Items by Value</h3></header>
        {overview.topItems.length === 0 ? <p className="muted">No sales in this period.</p> : <ol className="market-top">{overview.topItems.map((item) => {
          const name = exchangeDisplayLabel(item.displayName);
          return <li key={item.templateId}><button type="button" onClick={() => change({ item: { id: item.templateId, label: name }, bucket: null })} aria-label={`Show Only ${name}`}>
            <GamePicture src={item.icon} /><span data-no-translate>{name}</span><strong>{formatCompact(Number(item.solari))}</strong>
          </button></li>;
        })}</ol>}
      </section>
    </div>}

    <div className="market-chips">
      <div role="group" aria-label="Transaction Party">{PARTIES.map(({ id, label }) => <button type="button" key={id} className={`market-chip${query.party === id ? " active" : ""}`} aria-pressed={query.party === id} onClick={() => change({ party: id, bucket: null })}>
        {id !== "all" && !interval && <i className={`market-party-${id}`} aria-hidden="true" />}<span>{label}</span>{overview && <small>{formatCount(overview.parties[id])}</small>}
      </button>)}</div>
      {query.bucket && overview && <PinChip pin={{ id: query.bucket.from, label: bucketLabel(query.bucket, overview.unit) }} onRemove={() => change({ bucket: null })} />}
    </div>

    {!result ? loading
      ? <div className="loading-panel"><span className="spinner" aria-hidden="true" /><strong className="loading-dots">Loading Transactions</strong></div>
      : <MarketEmpty title="Transactions Could Not Be Loaded" text="Check that the database is running, then refresh." action={<button type="button" onClick={() => setRefreshToken((value) => value + 1)}>Try Again</button>} />
      : rows.length === 0
        ? <MarketEmpty title="No Recorded Transactions" text={filtered ? "No recorded transactions match these filters." : "No completed orders were recorded in this period."} action={filtered ? <button type="button" onClick={clearFilters}>Clear Filters</button> : undefined} />
        : <>
          <div className="table-wrap market-table-wrap">
            <table className="data-table market-table">
              <thead><tr><th scope="col" className="market-time">Time</th><th scope="col" className="market-item-column">Item</th><th scope="col" className="market-number">Units</th><th scope="col" className="market-number">Unit Price</th><th scope="col" className="market-number">Total</th><th scope="col" className="market-party">Party</th><th scope="col">Exchange</th></tr></thead>
              <tbody>{rows.map((row) => {
                const at = new Date(row.capturedAt);
                const day = Number.isNaN(+at) ? "Unknown" : dayLabel(at);
                const newDay = day !== lastDay;
                lastDay = day;
                const name = exchangeDisplayLabel(row.displayName);
                const open = openRow === row.id;
                const toggle = () => setOpenRow(open ? "" : row.id);
                return <Fragment key={row.id}>
                  {newDay && <tr className="market-day"><th scope="colgroup" colSpan={7}>{day}</th></tr>}
                  <tr className={`market-row${open ? " selected" : ""}`} onClick={toggle}>
                    <td className="exchange-transaction-time" title={Number.isNaN(+at) ? undefined : at.toLocaleString()}>{Number.isNaN(+at) ? "—" : at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</td>
                    <td><MarketItem icon={row.icon} name={name} meta={gradeLabel(row.qualityLevel)} onOpen={toggle} openLabel={`Show Details for ${name}`} expanded={open} /></td>
                    <td className="market-number">{formatWhole(row.units)}</td>
                    <td className="market-number">{formatWhole(row.unitPrice)}</td>
                    <td className="market-number market-price">{formatWhole(transactionTotal(row))}</td>
                    <td><span data-no-translate>{partyName(row)}</span> <span className={`exchange-owner-badge exchange-owner-${row.partyType}`}>{exchangeDisplayLabel(row.partyType)}</span></td>
                    <td>{row.exchangeId || "—"}</td>
                  </tr>
                  {open && <tr className="market-order"><td colSpan={7}>
                    <dl>
                      <div><dt>Order ID</dt><dd>{row.orderId}</dd></div>
                      <div><dt>Source Order</dt><dd>{row.sourceOrderId ?? "—"}</dd></div>
                      <div><dt>Original Order</dt><dd>{row.originalOrderId ?? "—"}</dd></div>
                      <div><dt>Recorded As</dt><dd>{row.eventKind === "insert" ? "First Fill" : "Additional Units"}</dd></div>
                      <div><dt>Units Filled So Far</dt><dd>{formatWhole(row.cumulativeUnits)}</dd></div>
                      <div><dt>Completion Type</dt><dd>{row.completionType}</dd></div>
                      <div><dt>Owner ID</dt><dd>{row.ownerId ?? "—"}</dd></div>
                      <div><dt>Template ID</dt><dd data-no-translate>{row.templateId || "—"}</dd></div>
                    </dl>
                    {!interval && <div className="market-order-actions">
                      {onOpenItem && row.templateId && <button type="button" onClick={() => onOpenItem({ id: row.templateId, label: name })}>Open in Exchange</button>}
                      {row.templateId && <button type="button" onClick={() => change({ item: { id: row.templateId, label: name }, bucket: null })}>Show Only This Item</button>}
                      {row.ownerId && <button type="button" onClick={() => change({ owner: { id: row.ownerId!, label: partyName(row) }, bucket: null })}>Show Only This Party</button>}
                    </div>}
                  </td></tr>}
                </Fragment>;
              })}</tbody>
            </table>
          </div>
          <MarketPager page={query.page} pageSize={query.pageSize} total={result.totalCount} unit={["transaction", "transactions"]} onPage={(page) => change({ page })} onPageSize={(pageSize) => change({ pageSize })} />
        </>}

    {!interval && <p className="action-help-note">
      Recording starts with the first Console version that has this tab. Older sales are not included.
      {(result?.retentionDays ?? 0) > 0 ? ` Records older than ${formatCount(result!.retentionDays)} days are removed automatically.` : " Records are kept until the database is restored or cleaned up manually."}
    </p>}
  </div>;
}
