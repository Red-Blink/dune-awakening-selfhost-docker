import { errorText } from "../../lib/display";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Download, History, RefreshCw } from "lucide-react";
import { exchangeApi, type ExchangeHistoryBucket, type ExchangeTransaction, type ExchangeTransactionFilters, type ExchangeTransactionInterval, type ExchangeTransactionOverview, type ExchangeTransactionParty, type ExchangeTransactionsResponse } from "../../api/exchange";
import { GamePicture } from "../../components/common/GamePicture";
import { itemPictureUrl } from "../players/researchRowPictures";
import { Expand, Facts, Meter, SearchExpand, Segments, Skeleton, Stat, openable, type MenuItem } from "../../spatial";
import { exchangeDisplayLabel } from "./display";
import { downloadBlob } from "./downloadBlob";
import { csvCell, formatCount, formatWhole, gradeLabel, timeSince } from "./format";
import { MARKET_DEFAULT_PAGE_SIZE, MarketEmpty, MarketItem, MarketPager, PinChip, useTabMenu, type MarketJump, type MarketPin, type TabMenu } from "./MarketTableParts";
import { SALES_PARTIES, SalesChart, bucketLabel, type SalesMetric } from "./SalesChart";

type Period = "24" | "168" | "720" | "2160" | "0";
const PERIODS: { id: Period; label: string }[] = [{ id: "24", label: "24 Hours" }, { id: "168", label: "7 Days" }, { id: "720", label: "30 Days" }];
const LONG_PERIODS: { id: Period; label: string }[] = [{ id: "2160", label: "90 Days" }, { id: "0", label: "All Time" }];
const PARTIES: { id: ExchangeTransactionParty; label: string }[] = [{ id: "all", label: "All" }, { id: "player", label: "Players" }, { id: "bot", label: "Bots" }, { id: "npc", label: "Broker" }];
const COLUMNS = { "--sp-cols": "minmax(0, 1.5fr) minmax(0, 1.2fr) 100px 104px" } as CSSProperties;
const SEARCH_DELAY_MS = 250;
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

function timeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return "UTC"; }
}

// With `interval`, shows the recorded orders around one wallet alert (Server
// Activity). Without it, the full Transactions tab.
export function ExchangeTransactionsTab({ onError, interval, jump = null, refreshKey = 0, active = true, onOpenItem, menu }: {
  onError: (text: string) => void;
  interval?: ExchangeTransactionInterval;
  active?: boolean;
  jump?: MarketJump;
  refreshKey?: number;
  onOpenItem?: (item: MarketPin) => void;
  menu?: TabMenu;
}) {
  const [query, setQuery] = useState<Query>(DEFAULT_QUERY);
  const [search, setSearch] = useState("");
  const [loadedResult, setResult] = useState<{ key: string; data: ExchangeTransactionsResponse } | null>(null);
  const [loadedOverview, setOverview] = useState<{ key: string; data: ExchangeTransactionOverview } | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshToken, setRefreshToken] = useState(0);
  const [open, setOpen] = useState<{ row: ExchangeTransaction; origin: HTMLElement } | null>(null);
  const [metric, setMetric] = useState<SalesMetric>("solari");
  const [exporting, setExporting] = useState(false);
  const requestId = useRef(0);
  const overviewId = useRef(0);

  const change = (patch: Partial<Query>) => setQuery((current) => ({ ...current, page: 0, ...patch }));
  const filters: ExchangeTransactionFilters = {
    q: query.q, hours: Number(query.period), party: query.party, exchangeId: query.exchangeId,
    templateId: query.item?.id, ownerId: query.owner?.id, since: query.bucket?.from, until: query.bucket?.to
  };
  const filterKey = JSON.stringify([filters, interval]);
  const result = loadedResult?.key === filterKey ? loadedResult.data : null;
  const overview = loadedOverview?.key === filterKey ? loadedOverview.data : null;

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
    if (!active) return;
    const id = ++requestId.current;
    setLoading(true);
    onError("");
    exchangeApi.transactions({ ...filters, page: query.page, pageSize: query.pageSize, interval })
      .then((response) => { if (requestId.current === id) setResult({ key: filterKey, data: response }); })
      .catch((error) => { if (requestId.current === id) onError(errorText(error)); })
      .finally(() => { if (requestId.current === id) setLoading(false); });
    return () => { requestId.current += 1; };
  }, [active, filterKey, query.page, query.pageSize, refreshToken, refreshKey, onError]);

  useEffect(() => {
    if (interval || !active) return;
    const id = ++overviewId.current;
    exchangeApi.transactionOverview({ ...filters, timeZone: timeZone() })
      .then((response) => { if (overviewId.current === id) setOverview({ key: filterKey, data: response }); })
      // The table carries the same sales, so a missing chart is not an error.
      .catch(() => { if (overviewId.current === id) setOverview(null); });
    return () => { overviewId.current += 1; };
  }, [active, filterKey, refreshToken, refreshKey]);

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
      const exported = await exchangeApi.transactions({ ...filters, until, exportMode: true });
      const rows = exported.rows;
      const lines = [["time", "item", "template_id", "grade", "units", "unit_price", "total", "party", "party_type", "exchange_id", "order_id"],
        ...rows.map((row) => [new Date(row.capturedAt).toISOString(), row.displayName, row.templateId, row.qualityLevel, row.units, row.unitPrice, transactionTotal(row), partyName(row), row.partyType, row.exchangeId ?? "", row.orderId])];
      downloadBlob("exchange-transactions.csv", new Blob([lines.map((line) => line.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
      if (exported.totalCount > EXPORT_LIMIT) onError(`The export holds the newest ${formatCount(EXPORT_LIMIT)} transactions. Choose a shorter period to export the rest.`);
    } catch (error) {
      onError(errorText(error));
    } finally {
      setExporting(false);
    }
  }

  const rows = result?.rows ?? [];
  const exchangeIds = [...new Set([...loadedOverview?.data.exchangeIds ?? [], ...query.exchangeId ? [query.exchangeId] : []])];
  const menuButton = useTabMenu([
    { label: loading ? "Refreshing…" : "Refresh Sales", icon: RefreshCw, disabled: loading, run: () => setRefreshToken((value) => value + 1) },
    ...(interval ? [] : [
      { label: exporting ? "Exporting…" : "Export Transactions", note: "CSV, with the filters shown", icon: Download, disabled: exporting || !rows.length, run: () => void exportCsv() },
      "-" as const, { heading: "Period" }, ...LONG_PERIODS.map(({ id, label }): MenuItem => ({ label, checked: query.period === id, run: () => change({ period: id, bucket: null }) })),
      "-" as const, { heading: "Chart Values" }, { label: "Value in Solari", checked: metric === "solari", run: () => setMetric("solari") }, { label: "Number of Sales", checked: metric === "events", run: () => setMetric("events") }]),
    ...(exchangeIds.length > 1 ? ["-" as const, { heading: "Exchange" }, ...["", ...exchangeIds].map((id): MenuItem => ({ label: id ? `Exchange ${id}` : "All Exchanges", checked: query.exchangeId === id, run: () => change({ exchangeId: id, bucket: null }) }))] : [])
  ], menu);

  if (result && result.capabilities?.exchangeHistory === false) {
    return <p className="sp-note">{result.reason || "Transaction recording is unsupported by the detected database schema."}</p>;
  }

  const summary = result?.summary ?? { events: 0, units: "0", solari: "0", firstCapturedAt: null };
  // List and overview load separately. Compare them only for the same filters.
  const previous = !query.bucket && loadedOverview?.key === loadedResult?.key && overview?.previous || null;
  const averageSale = average(summary.solari, summary.events);
  const compared = (text: string) => previous && text && <span>{`${text} vs. the period before`}</span>;
  const filtered = Boolean(search || query.exchangeId || query.item || query.owner || query.bucket || query.party !== "all");
  const periods = [...PERIODS, ...LONG_PERIODS.filter(({ id }) => id === query.period)];
  const chips = <>{query.item && <PinChip pin={query.item} onRemove={() => change({ item: null, bucket: null })} />}{query.owner && <PinChip pin={query.owner} onRemove={() => change({ owner: null, bucket: null })} />}
    {query.exchangeId && <PinChip pin={{ id: query.exchangeId, label: `Exchange ${query.exchangeId}` }} onRemove={() => change({ exchangeId: "", bucket: null })} />}{query.bucket && overview && <PinChip pin={{ id: query.bucket.from, label: bucketLabel(query.bucket, overview.unit) }} onRemove={() => change({ bucket: null })} />}</>;
  const only = (patch: Partial<Query>) => { setOpen(null); change({ ...patch, bucket: null }); };
  const partyTabs = <Segments items={PARTIES.map((party) => ({ ...party, count: undefined }))} value={query.party} onChange={(party) => change({ party, bucket: null })} label="Transaction Party" />;
  const best = Number(overview?.topItems[0]?.solari) || 1;

  const list = <section className="sp-card flush"><div className="sp-card-head"><History size={18} aria-hidden="true" /><h2>Recorded Sales</h2><div className="sp-flex sp-push">{interval && partyTabs}{chips}<SearchExpand value={search} onChange={setSearch} label="Search Item or Owner" width={220} />{menuButton}</div></div>
    {!result ? loading ? <Skeleton kinds={["rows"]} label="Loading Transactions" />
      : <MarketEmpty title="Transactions Could Not Be Loaded" text="Check that the database is running, then refresh." action={<button type="button" className="sp-btn sm" onClick={() => setRefreshToken((value) => value + 1)}>Try Again</button>} />
      : rows.length === 0 ? <MarketEmpty title="No Recorded Sales" text={filtered ? "No recorded sales match these filters." : "No completed orders were recorded in this period."} action={filtered ? <button type="button" className="sp-btn sm" onClick={clearFilters}>Clear Filters</button> : undefined} />
        : <div className="sp-rows"><div className="sp-rows-head" style={COLUMNS}><span>Item</span><span>Trade</span><span className="right">Total</span><span className="right">Time</span></div>
          {rows.map((row) => {
            const at = new Date(row.capturedAt), name = exchangeDisplayLabel(row.displayName), known = !Number.isNaN(+at);
            return <div className="sp-row" style={COLUMNS} key={row.id} {...openable((origin) => setOpen({ row, origin }), `Show Details for ${name}`)}>
              <div className="sp-cell sp-ex-item"><GamePicture src={row.icon || itemPictureUrl(row.templateId)} /><div><strong>{formatWhole(row.units)} × <span data-no-translate>{name}</span></strong><small>{formatWhole(row.unitPrice)} each{row.qualityLevel > 0 && ` · ${gradeLabel(row.qualityLevel)}`}</small></div></div>
              <div className="hide-s sp-small sp-ex-cut"><span data-no-translate>{partyName(row)}</span> <span className="sp-ex-none">{exchangeDisplayLabel(row.partyType)}</span></div>
              <span className="right sp-ex-sol">{formatWhole(transactionTotal(row))}</span><span className="right sp-small muted hide-s" title={known ? at.toLocaleString() : undefined}>{known ? timeSince(row.capturedAt, Date.now()) : "Unknown"}</span></div>;
          })}
          <MarketPager page={query.page} pageSize={query.pageSize} total={result.totalCount} unit={["sale", "sales"]} onPage={(page) => change({ page })} onPageSize={(pageSize) => change({ pageSize })} /></div>}
  </section>;

  return <div className="sp-ex sp-stack">
    {interval ? <><p className="sp-note">Recorded order values can differ from wallet proceeds.</p>{list}</> : <>
      <section className="sp-card sp-stack"><div className="sp-flex between"><Segments items={periods} value={query.period} onChange={(period) => change({ period, bucket: null })} label="Transaction Period" />{partyTabs}</div>
        <div className="sp-ex-sales"><div className="sp-ex-sums" role="group" aria-label="Transaction Summary">
          <Stat label="Recorded Value" value={formatWhole(summary.solari)} note={compared(difference(summary.solari, previous?.solari ?? "0")) || "Solari"} />
          <Stat label="Sales" value={formatCount(summary.events)} note={compared(difference(String(summary.events), String(previous?.events ?? 0))) || `${formatWhole(summary.units)} units`} />
          <Stat label="Average Sale" value={formatWhole(averageSale)} note={compared(difference(averageSale, average(previous?.solari ?? "0", previous?.events ?? 0))) || "Solari"} /></div>
          {overview && overview.buckets.length > 0 ? <SalesChart buckets={overview.buckets} unit={overview.unit} selected={query.bucket?.from ?? ""} metric={metric} party={query.party} onSelect={(bucket) => change({ bucket })} /> : <p className="muted sp-ex-chart-empty">{overview ? "No sales in this period." : loading ? <span className="loading-dots">Loading Sales</span> : "The chart is not available right now."}</p>}</div></section>
      <div className="sp-cols" style={{ "--sp-a": "1.8fr" } as CSSProperties}>{list}
        <section className="sp-card sp-stack" aria-label="Top Items"><h2>Top Items by Value</h2>{overview?.topItems.length ? overview.topItems.map((item) => {
          const name = exchangeDisplayLabel(item.displayName);
          return <button type="button" className="sp-ex-top" key={item.templateId} onClick={() => change({ item: { id: item.templateId, label: name }, bucket: null })} aria-label={`Show Only ${name}`}><GamePicture src={item.icon || itemPictureUrl(item.templateId)} /><span><span className="sp-flex between"><strong data-no-translate>{name}</strong><span className="sp-ex-sol">{formatWhole(item.solari)}</span></span><Meter value={Number(item.solari) / best * 100} label={`Share of the best item, ${name}`} /></span></button>;
        }) : <p className="muted">No sales in this period.</p>}
          <details className="sp-more"><summary>What Is Recorded</summary><p className="muted sp-small">Recording starts with the first Console version that has this tab. Older sales are not included.
            {(result?.retentionDays ?? 0) > 0 ? ` Records older than ${formatCount(result!.retentionDays)} days are removed automatically.` : " Records are kept until the database is restored or cleaned up manually."}</p></details></section></div>
    </>}
    {open && <Transaction row={open.row} origin={open.origin} onClose={() => setOpen(null)} actions={!interval && <>
      {onOpenItem && open.row.templateId && <button type="button" className="sp-btn" onClick={() => { setOpen(null); onOpenItem({ id: open.row.templateId, label: exchangeDisplayLabel(open.row.displayName) }); }}>Open in Market Board</button>}
      {open.row.templateId && <button type="button" className="sp-btn" onClick={() => only({ item: { id: open.row.templateId, label: exchangeDisplayLabel(open.row.displayName) } })}>Show Only This Item</button>}
      {open.row.ownerId && <button type="button" className="sp-btn" onClick={() => only({ owner: { id: open.row.ownerId!, label: partyName(open.row) } })}>Show Only This Party</button>}</>} />}
  </div>;
}

function Transaction({ row, origin, actions, onClose }: { row: ExchangeTransaction; origin: HTMLElement; actions: React.ReactNode; onClose: () => void }) {
  const at = new Date(row.capturedAt), name = exchangeDisplayLabel(row.displayName);
  return <Expand inline origin={origin} label="Sale Details" width={560} height={620} className="sp-ex sp-ex-detail" onClose={onClose} header={<div className="sp-cell"><GamePicture src={row.icon || itemPictureUrl(row.templateId)} /><div><h2 data-no-translate>{name}</h2><small>{gradeLabel(row.qualityLevel)}</small></div></div>}>
    <Facts items={[["Party", `${partyName(row)} (${exchangeDisplayLabel(row.partyType)})`], ["Units", formatWhole(row.units)], ["Unit Price", `${formatWhole(row.unitPrice)} Solari`], ["Total", `${formatWhole(transactionTotal(row))} Solari`], ["Time", Number.isNaN(+at) ? "Unknown" : at.toLocaleString()], ["Order ID", row.orderId],
      ["Source Order", row.sourceOrderId], ["Original Order", row.originalOrderId], ["Recorded As", row.eventKind === "insert" ? "First Fill" : "Additional Units"], ["Units Filled So Far", formatWhole(row.cumulativeUnits)], ["Completion Type", String(row.completionType)], ["Owner ID", row.ownerId], ["Exchange", row.exchangeId], ["Template ID", <span className="sp-mono" data-no-translate key="id">{row.templateId || "—"}</span>]]} />
    {actions && <div className="sp-flex">{actions}</div>}
  </Expand>;
}
