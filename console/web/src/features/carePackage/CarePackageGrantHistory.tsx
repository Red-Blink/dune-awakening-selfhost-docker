import { useState, type CSSProperties } from "react";
import { CircleCheck, CircleX, History, RotateCw, TriangleAlert } from "lucide-react";
import { PackageItemPreview, catalogItemName } from "../../components/common/ItemCatalog";
import { formatAbsoluteDateTime } from "../../lib/display";
import { Avatar, Empty, Expand, Facts, Segments, openable } from "../../spatial";

type Grant = Record<string, unknown>;
type Props = {
  rows: Grant[];
  describeAction: (action: Grant) => string;
  actionError: (action: Grant) => string;
  onRetry: (row: Grant) => void;
};
type GrantItem = { itemId?: string; itemName?: string; image?: string; quantity?: unknown };

const COLUMNS = { "--sp-cols": "minmax(0, 1.3fr) minmax(0, 1fr) 90px 150px 120px" } as CSSProperties;
const SHOWN = 10;

function actions(row: Grant): Grant[] {
  return Array.isArray(row.results) ? row.results.filter((value): value is Grant => Boolean(value) && typeof value === "object") : [];
}
const itemOf = (action: Grant) => action.item && typeof action.item === "object" ? action.item as GrantItem : null;
const statusOf = (row: Grant) => String(row.status || "").toLowerCase().replace(/[\s_]/g, "");

/** Recorded actions decide; the stored status only counts for grants from before they were recorded. */
function outcome(row: Grant): { text: string; tone: "ok" | "bad" | "" } {
  const results = actions(row), failed = results.filter((action) => action.ok === false).length, succeeded = results.filter((action) => action.ok === true).length;
  if (failed) return { text: succeeded ? `${failed} of ${failed + succeeded} Failed` : "Failed", tone: "bad" };
  if (succeeded) return { text: "Delivered", tone: "ok" };
  const status = statusOf(row);
  if (status === "partialfailed") return { text: "Partly Failed", tone: "bad" };
  return status === "granted" || status === "succeeded" ? { text: "Delivered", tone: "ok" } : status === "failed" ? { text: "Failed", tone: "bad" } : { text: "Unknown", tone: "" };
}
function Outcome({ row }: { row: Grant }) { const { text, tone } = outcome(row); return <span className={`sp-badge ${tone}`}>{text}</span>; }

const playerName = (row: Grant) => String(row.character_name || row.playerName || "Unknown");
const packageName = (row: Grant) => String(row.kitName || row.packageName || row.version || "Unknown");
const completed = (row: Grant) => formatAbsoluteDateTime(row.finishedAt || row.timestamp || row.startedAt, "Unknown");

export function CarePackageGrantHistory({ rows, describeAction, actionError, onRetry }: Props) {
  const [filter, setFilter] = useState<"all" | "failed">("all");
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<{ row: Grant; origin: HTMLElement } | null>(null);
  const failed = rows.filter((row) => outcome(row).tone === "bad");
  const list = filter === "failed" ? failed : rows;
  return <section className="sp-card flush sp-cp-history">
    <div className="sp-card-head"><History size={18} aria-hidden="true" /><h2>Grant History</h2><span className="sp-push"><Segments items={[{ id: "all", label: "All", count: rows.length }, { id: "failed", label: "Failed", count: failed.length }]} value={filter} onChange={setFilter} label="Grant Filter" /></span></div>
    {list.length ? <div className="sp-rows"><div className="sp-rows-head" style={COLUMNS}><span>Player</span><span>Items</span><span>Sent</span><span>Time</span><span className="right">Result</span></div>
      {list.slice(0, all ? undefined : SHOWN).map((row, index) => { const items = actions(row).map(itemOf).filter((item): item is GrantItem => Boolean(item)); return <div className="sp-row" style={COLUMNS} key={String(row.id || index)} {...openable((origin) => setOpen({ row, origin }), `${packageName(row)} for ${playerName(row)}`)}>
        <div className="sp-cell"><Avatar name={playerName(row)} /><div><strong data-no-translate>{playerName(row)}</strong><small>{packageName(row)}<span className="sp-cp-only-m"> · {completed(row)}</span></small></div></div>
        <span className="hide-s sp-cp-thumbs">{items.slice(0, 4).map((item, at) => <PackageItemPreview item={item} key={at} />)}{items.length > 4 && <small>+{items.length - 4}</small>}</span>
        <span className="muted hide-s">{String(row.source || "").replace(/ Grant$/i, "") || "–"}</span><span className="muted hide-s">{completed(row)}</span><span className="right"><Outcome row={row} /></span></div>; })}
      {list.length > SHOWN && <button type="button" className="sp-btn ghost sm sp-cp-all" onClick={() => setAll(!all)}>{all ? "Show Less" : `Show All ${list.length}`}</button>}</div>
      : rows.length ? <Empty icon={CircleCheck} title="Everything Was Delivered">Failed grants appear here and can be sent again.</Empty> : <Empty icon={History} title="Nothing Sent Yet">Every package that is sent appears here.</Empty>}
    {open && <Expand inline origin={open.origin} label={`${packageName(open.row)} for ${playerName(open.row)}`} width={620} height={560} className="sp-cp" onClose={() => setOpen(null)}
      header={<div className="sp-flex between"><div className="sp-cell sp-cp-grant-head"><Avatar name={playerName(open.row)} /><div><strong data-no-translate>{playerName(open.row)}</strong><small>{packageName(open.row)}</small></div></div><Outcome row={open.row} /></div>}>
      {(close) => <GrantDetails row={open.row} describeAction={describeAction} actionError={actionError} onRetry={(row) => { close(); onRetry(row); }} />}
    </Expand>}
  </section>;
}

function GrantDetails({ row, describeAction, actionError, onRetry }: Omit<Props, "rows"> & { row: Grant }) {
  const results = actions(row);
  return <>
    {!results.length && Boolean(row.reason) && <p className="sp-note bad"><TriangleAlert size={18} aria-hidden="true" />{String(row.reason)}</p>}
    <Facts items={[["Package", packageName(row)], ["Sent", String(row.source || "")], ["Time", completed(row)], ["ID", row.id ? String(row.id) : ""]]} />
    {results.length > 0 && <div className="sp-cp-list">{results.map((action, index) => { const item = itemOf(action), problem = actionError(action), bad = action.ok === false; return <div className="sp-cell" key={index}>
      {item && <PackageItemPreview item={item} />}<div><strong>{item ? catalogItemName(item) : describeAction(action)}</strong>{item && <small>{Number(item.quantity || 1).toLocaleString()}</small>}{problem && <small className={bad ? "sp-bad" : "sp-warn"}>{problem}</small>}</div>
      <span className={`sp-push ${bad ? "sp-bad" : "sp-ok"}`}>{bad ? <CircleX size={18} aria-label="Failed" /> : <CircleCheck size={18} aria-label="Delivered" />}</span></div>; })}</div>}
    {statusOf(row) === "failed" && <div><button type="button" className="sp-btn primary" onClick={() => onRetry(row)}><RotateCw size={16} aria-hidden="true" />Send Again</button></div>}
  </>;
}
