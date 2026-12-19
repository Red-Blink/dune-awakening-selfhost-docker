import type { ReactNode } from "react";
import { GamePicture } from "../../components/common/GamePicture";
import type { SortDirection } from "../../components/common/DataTable";
import { formatCount } from "./format";

export const MARKET_PAGE_SIZES = [25, 50, 100, 200] as const;
export const MARKET_DEFAULT_PAGE_SIZE = 50;

export function SortHeader<T extends string>({ column, label, sort, direction, onSort, className }: {
  column: T;
  label: string;
  sort: T;
  direction: SortDirection;
  onSort: (column: T) => void;
  className?: string;
}) {
  const active = sort === column;
  return <th scope="col" className={className} aria-label={label} aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : undefined}>
    <button type="button" className="market-sort" onClick={() => onSort(column)}
      aria-label={`Sort by ${label}${active ? `, currently ${direction === "asc" ? "ascending" : "descending"}` : ""}`}>
      <span>{label}</span><span className="market-sort-arrow" aria-hidden="true">{active ? (direction === "asc" ? "↑" : "↓") : ""}</span>
    </button>
  </th>;
}

export function MarketItem({ icon, name, meta, onOpen, openLabel, expanded, children }: {
  icon?: string | null;
  name: string;
  meta: ReactNode;
  onOpen?: () => void;
  openLabel?: string;
  expanded?: boolean;
  children?: ReactNode;
}) {
  return <div className="market-item">
    <GamePicture src={icon} />
    <span className="market-item-text">
      {onOpen
        ? <button type="button" className="market-item-name" onClick={(event) => { event.stopPropagation(); onOpen(); }} aria-label={openLabel} aria-expanded={expanded}><span data-no-translate>{name}</span></button>
        : <span className="market-item-name" data-no-translate>{name}</span>}
      <span className="market-item-meta">{meta}</span>
      {children}
    </span>
  </div>;
}

export function MarketPager({ page, pageSize, total, unit, onPage, onPageSize }: {
  page: number;
  pageSize: number;
  total: number;
  unit: [singular: string, plural: string];
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const start = total ? page * pageSize + 1 : 0;
  return <div className="market-pager">
    <span className="muted">{`${formatCount(start)}–${formatCount(Math.min(total, (page + 1) * pageSize))} of ${formatCount(total)} ${unit[total === 1 ? 0 : 1]}`}</span>
    <div className="database-pagination-controls">
      <label className="compact-select">Rows
        <select value={String(pageSize)} onChange={(event) => onPageSize(Number(event.target.value))}>
          {MARKET_PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
        </select>
      </label>
      <button type="button" disabled={page <= 0} onClick={() => onPage(page - 1)}>Previous</button>
      <span className="muted database-page-indicator">Page {page + 1} of {pages}</span>
      <button type="button" disabled={page + 1 >= pages} onClick={() => onPage(page + 1)}>Next</button>
    </div>
  </div>;
}

// A filter that follows one exact item or party instead of a search text.
export type MarketPin = { id: string; label: string };
// `request` changes with every jump, so the same item can be requested twice.
export type MarketJump = { item: MarketPin; request: number } | null;

export function PinChip({ pin, onRemove }: { pin: MarketPin; onRemove: () => void }) {
  return <button type="button" className="market-chip active" onClick={onRemove} aria-label={`Remove Filter: ${pin.label}`}><span data-no-translate>{pin.label}</span><span aria-hidden="true">×</span></button>;
}

export function MarketEmpty({ title, text, action }: { title: string; text: string; action?: ReactNode }) {
  return <div className="market-empty"><strong>{title}</strong><p className="muted">{text}</p>{action}</div>;
}
