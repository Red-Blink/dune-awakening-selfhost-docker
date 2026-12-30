import { useEffect, type ReactNode, type RefObject } from "react";
import { ChevronLeft, ChevronRight, Minus, Plus, Search, SlidersHorizontal, X } from "lucide-react";
import { GamePicture } from "../../components/common/GamePicture";
import type { SortDirection } from "../../components/common/DataTable";
import { MenuButton, type MenuItem } from "../../spatial";
import { itemPictureUrl } from "../players/researchRowPictures";
import { formatCount } from "./format";

export const MARKET_PAGE_SIZES = [25, 50, 100, 200] as const;
export const MARKET_DEFAULT_PAGE_SIZE = 50;

/** A quiet column title that sorts on click. */
export function SortHeader<T extends string>({ column, label, sort, direction, onSort, className = "" }: {
  column: T; label: string; sort: T; direction: SortDirection; onSort: (column: T) => void; className?: string;
}) {
  const active = sort === column;
  return <button type="button" className={`sp-ex-sort ${className}`} onClick={() => onSort(column)}
    aria-label={`Sort by ${label}${active ? `, currently ${direction === "asc" ? "ascending" : "descending"}` : ""}`}>{label}<span aria-hidden="true">{active ? direction === "asc" ? " ↑" : " ↓" : ""}</span></button>;
}

export function MarketItem({ icon, templateId, name, meta, title, children }: { icon?: string | null; templateId: string; name: string; meta: ReactNode; title?: string; children?: ReactNode }) {
  return <div className="sp-cell sp-ex-item" title={title}><GamePicture src={icon || itemPictureUrl(templateId)} /><div><strong data-no-translate>{name}</strong><small>{meta}</small>{children}</div></div>;
}

export function MarketPager({ page, pageSize, total, unit, onPage, onPageSize }: {
  page: number; pageSize: number; total: number; unit: [singular: string, plural: string]; onPage: (page: number) => void; onPageSize: (size: number) => void;
}) {
  if (total <= MARKET_PAGE_SIZES[0] && page === 0) return null;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return <div className="sp-flex sp-ex-pager">
    <span className="muted sp-small">{`${formatCount(total ? page * pageSize + 1 : 0)}–${formatCount(Math.min(total, (page + 1) * pageSize))} of ${formatCount(total)} ${unit[total === 1 ? 0 : 1]}`}</span>
    <span className="sp-flex sp-push"><select aria-label="Rows per Page" value={String(pageSize)} onChange={(event) => onPageSize(Number(event.target.value))}>{MARKET_PAGE_SIZES.map((size) => <option key={size} value={size}>{size} rows</option>)}</select>
      <button type="button" className="sp-btn square sm" aria-label="Previous Page" disabled={page <= 0} onClick={() => onPage(page - 1)}><ChevronLeft size={16} aria-hidden="true" /></button>
      <span className="muted sp-small sp-num">{page + 1} / {pages}</span>
      <button type="button" className="sp-btn square sm" aria-label="Next Page" disabled={page + 1 >= pages} onClick={() => onPage(page + 1)}><ChevronRight size={16} aria-hidden="true" /></button></span>
  </div>;
}

// A filter that follows one exact item or party instead of a search text.
export type MarketPin = { id: string; label: string };
// `request` changes with every jump, so the same item can be requested twice.
export type MarketJump = { item: MarketPin; request: number } | null;

export function PinChip({ pin, onRemove }: { pin: MarketPin; onRemove: () => void }) {
  return <button type="button" className="sp-ex-chip" onClick={onRemove} aria-label={`Remove Filter: ${pin.label}`}><span data-no-translate>{pin.label}</span><X size={13} aria-hidden="true" /></button>;
}

export function MarketEmpty({ title, text, action }: { title: string; text: string; action?: ReactNode }) {
  return <div className="sp-empty"><Search size={28} aria-hidden="true" /><strong>{title}</strong><p>{text}</p>{action}</div>;
}

/** Player price against the bot price: left of the middle is cheaper, right is dearer. */
export function PriceGap({ delta, missing }: { delta: number | null; missing: string }) {
  if (delta === null) return <span className="sp-ex-none sp-small">{missing}</span>;
  const percent = Math.round(Math.abs(delta) * 100);
  return <span className="sp-ex-gap" title="Player price compared with the bot price"><span className="sp-ex-gap-bar" aria-hidden="true"><i className={delta < 0 ? "low" : "high"} style={{ width: `${Math.min(50, Math.abs(delta) * 200)}%` }} /></span>
    <span className={`sp-num sp-small ${percent && delta < 0 ? "sp-ok" : "muted"}`}>{percent ? `${percent}% ${delta < 0 ? "below" : "above"}` : "Same"}</span></span>;
}

/** Average price per day of the last days; a dash when fewer than two days have a sale. */
export function Spark({ points, days }: { points?: [number, number][]; days: number }) {
  if (!points || points.length < 2) return <span className="sp-ex-none" title="Not enough recorded sales">–</span>;
  const prices = points.map(([, price]) => price), high = Math.max(...prices), low = Math.min(...prices);
  const line = points.map(([day, price]) => `${(day / Math.max(1, days - 1) * 90).toFixed(1)} ${(high === low ? 14 : 25 - (price - low) / (high - low) * 22).toFixed(1)}`).join("L");
  return <svg className="sp-ex-spark" viewBox="0 0 90 28" role="img" aria-label={`Sold for ${formatCount(low)} to ${formatCount(high)} Solari`}><path d={`M${line}`} /></svg>;
}

/** Number field between two buttons that change the value by about five percent. */
export function PriceStepper({ name, value, max, disabled, onStep, children }: { name: string; value: number; max: number; disabled: boolean; onStep: (value: number) => void; children: ReactNode }) {
  const by = Math.max(1, Math.round(value * .05));
  return <div className="sp-ex-step"><button type="button" className="sp-btn ghost square sm" aria-label={`Lower Price of ${name}`} disabled={disabled || value <= 1} onClick={() => onStep(Math.max(1, value - by))}><Minus size={16} aria-hidden="true" /></button>
    {children}<button type="button" className="sp-btn ghost square sm" aria-label={`Raise Price of ${name}`} disabled={disabled || value >= max} onClick={() => onStep(Math.min(max, value + by))}><Plus size={16} aria-hidden="true" /></button></div>;
}

/** Rare filters and actions of a tab. With `target` the page shows them under More, otherwise a small button does. */
export type TabMenu = RefObject<MenuItem[]>;
export function useTabMenu(items: MenuItem[], target?: TabMenu): ReactNode {
  useEffect(() => { if (target) target.current = items; });
  return target ? null : <MenuButton className="ghost" icon={SlidersHorizontal} label="Filters and Actions" items={items} />;
}
