import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useFloatingFrame } from "../../skins/frame";
import { openable, type MenuItem, useContextMenu } from "../../spatial";

type Row = Record<string, unknown>;
export const shownValue = (value: unknown) => value === null || value === undefined ? "NULL" : typeof value === "object" ? JSON.stringify(value) : String(value);

function Cell({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <span className="sp-database-null">NULL</span>;
  if (typeof value === "boolean") return <span className={value ? "sp-ok" : "sp-database-null"}>{String(value)}</span>;
  if (typeof value === "object") return <span className="sp-mono sp-database-null">{JSON.stringify(value)}</span>;
  return <span className={/^-?\d+(\.\d+)?$/.test(String(value)) ? "sp-num" : ""}>{String(value)}</span>;
}
/** Wide enough for what the loaded rows hold, so long texts get room and ids stay narrow. */
function track(column: string, rows: Row[]) {
  const longest = rows.slice(0, 50).reduce((most, row) => Math.max(most, shownValue(row[column]).length), column.length);
  const least = Math.min(260, Math.max(76, longest * 8 + 14));
  return { min: least, track: `minmax(${least}px, ${Math.max(1, Math.min(4, least / 70)).toFixed(1)}fr)` };
}

/** Keep aligned columns when they fit, otherwise label each field in its row. */
export function DataGrid({ columns, rows, types = {}, label, sort, onOpen, items }: {
  columns: string[]; rows: Row[]; types?: Record<string, string>; label: string;
  sort: { sortColumn?: string; sortDirection?: string; onSort: (column: string) => void };
  onOpen?: (row: Row, origin: HTMLElement) => void; items?: (row: Row, origin: HTMLElement) => MenuItem[];
}) {
  const menu = useContextMenu();
  const region = useRef<HTMLDivElement>(null);
  // Columns can arrive as a new array with the same names; measuring depends on the names and the rows.
  const names = columns.join("\n");
  const tracks = useMemo(() => columns.map((column) => track(column, rows)), [names, rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const minimum = tracks.reduce((sum, item) => sum + item.min + 16, 40);
  const [narrow, setCompact] = useState(false);
  // The floating frame scrolls sideways and never folds a row.
  const compact = !useFloatingFrame() && narrow;
  useLayoutEffect(() => {
    const node = region.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    // Only crossing the limit renders again, not every pixel of a resize.
    const resize = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width > 0 && entry.contentRect.width < minimum));
    resize.observe(node);
    return () => resize.disconnect();
  }, [minimum]);
  const style = { "--sp-cols": tracks.map((item) => item.track).join(" ") } as CSSProperties;
  return <div ref={region} className="sp-database-scroll" tabIndex={0} role="region" aria-label={label}><div className={compact ? "sp-rows sp-database-grid compact" : "sp-rows sp-database-grid"} style={style}>
    <div className="sp-rows-head">{columns.map((column) => <button type="button" key={column} title={types[column]} aria-label={`Sort by ${column}`} onClick={() => sort.onSort(column)} data-no-translate>{column}{sort.sortColumn === column && (sort.sortDirection === "desc" ? <ArrowDown size={12} aria-hidden="true" /> : <ArrowUp size={12} aria-hidden="true" />)}</button>)}</div>
    {rows.map((row, index) => <div className="sp-row" key={String(row.__rowid ?? index)} data-no-translate {...(onOpen ? openable((origin) => onOpen(row, origin), `Edit Row ${shownValue(row[columns[0]])}`) : {})}
      onContextMenu={items ? (event) => menu.open(items(row, event.currentTarget as HTMLElement))(event) : undefined}>{columns.map((column) => <span className="sp-database-cell" title={shownValue(row[column]).slice(0, 300)} key={column}>{compact && <span className="sp-database-label">{column}</span>}<Cell value={row[column]} /></span>)}</div>)}
  </div>{menu.element}</div>;
}

/** Splits SQL so its keywords can be coloured below the transparent text field. */
const KEYWORDS = /\b(select|from|where|order by|group by|having|limit|offset|desc|asc|count|as|and|or|not|in|is|null|update|set|delete|insert into|values|join|left|on|with|returning|call)\b/gi;
export function SqlText({ sql }: { sql: string }) {
  return <>{sql.split(KEYWORDS).map((part, index) => index % 2 ? <b key={index}>{part}</b> : part)}{"\n"}</>;
}
/** The server decides for itself; this only chooses the button and the sentence beside it. */
export function sqlWrites(sql: string) {
  const text = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ").replace(/'(?:[^']|'')*'/g, "''").trim();
  return Boolean(text) && (!/^\(*\s*(select|with|show|explain|values|table)\b/i.test(text) || /\b(insert\s+into|update\s+\S+\s+set|delete\s+from|drop|truncate|alter|create|grant|revoke)\b/i.test(text));
}
export function useSqlTimer() {
  const [took, setTook] = useState<number | null>(null);
  return { took, async time<T>(work: () => Promise<T>) { const start = performance.now(); try { return await work(); } finally { setTook(Math.max(1, Math.round(performance.now() - start))); } } };
}
