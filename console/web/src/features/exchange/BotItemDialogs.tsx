import { errorText } from "../../lib/display";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronRight, X } from "lucide-react";
import { marketBotItemsApi, type MarketBotItemRow, type MarketCatalogPickItem } from "../../api/marketBotItems";
import { GamePicture } from "../../components/common/GamePicture";
import { NamedInput, dismissModal, modalFocus } from "../../components/common/accessibility";
import { PRICE_MAX, isRemoved, rowKey, valuesOf, type BotItemEdits, type ItemValues } from "./botItemDrafts";
import { exchangeDisplayLabel } from "./display";
import { formatCount, gradeLabel } from "./format";

function MarketDialog({ title, onClose, actions, children }: { title: string; onClose: () => void; actions: ReactNode; children: ReactNode }) {
  return <div onKeyDown={(event) => dismissModal(event, onClose)} ref={modalFocus} className="modal-overlay" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
    <div className="confirm-modal market-dialog" onClick={(event) => event.stopPropagation()}>
      <div className="confirm-modal-title">
        <h3>{title}</h3>
        <button type="button" className="exchange-config-close" aria-label="Close" onClick={onClose}><X size={16} /></button>
      </div>
      {children}
      <div className="confirm-modal-actions">{actions}</div>
    </div>
  </div>;
}

type PickerSearch = (params: { q: string; category: string }) => Promise<{ rows: MarketCatalogPickItem[] }>;

export function ItemPickerDialog({ onClose, onPick, taken, title = "Add Bot Item", note = "Pick from the item catalog. Buildings, contracts, emotes, and unsafe items are not selectable.", search }: {
  onClose: () => void;
  onPick: (item: MarketCatalogPickItem) => void;
  taken: Set<string>;
  title?: string;
  note?: string;
  // Lists the categories first instead of a category choice. Must keep its identity between renders.
  search?: PickerSearch;
}) {
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [categories, setCategories] = useState<string[]>([]);
  const [rows, setRows] = useState<MarketCatalogPickItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // The search the rows belong to, so typing never flashes the whole catalog.
  const [shownQuery, setShownQuery] = useState("");
  const [openCategory, setOpenCategory] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      (search ?? marketBotItemsApi.catalog)({ q, category })
        .then((result) => {
          if (cancelled) return;
          const next = result.rows || [];
          setRows(next);
          setShownQuery(q.trim());
          setError("");
          // A chosen category narrows the result; keep the other choices.
          if (!category) setCategories([...new Set(next.map((row) => row.category).filter(Boolean))].sort());
        })
        .catch((reason) => { if (!cancelled) setError(errorText(reason)); })
        .finally(() => { if (!cancelled) setLoading(false); });
    }, 200);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [q, category, search]);

  const groups = useMemo(() => {
    if (!search || shownQuery) return null;
    const byCategory = new Map<string, MarketCatalogPickItem[]>();
    for (const item of rows) {
      const items = byCategory.get(item.category);
      if (items) items.push(item); else byCategory.set(item.category, [item]);
    }
    return [...byCategory].map(([name, items]) => ({ name, label: exchangeDisplayLabel(name, true) || "Other", items: items.sort((a, b) => a.name.localeCompare(b.name)) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [rows, search, shownQuery]);

  const itemRow = (item: MarketCatalogPickItem) => {
    const added = taken.has(item.itemId);
    return <li key={item.itemId}>
      <GamePicture src={item.image} />
      <span className="market-item-text"><span className="market-item-name" data-no-translate>{item.name}</span><span className="market-item-meta">{exchangeDisplayLabel(item.category, true)}</span></span>
      <button type="button" disabled={added} onClick={() => onPick(item)} aria-label={`${added ? "Added" : "Add"} ${item.name}`}>{added ? "Added" : "Add"}</button>
    </li>;
  };

  return <MarketDialog title={title} onClose={onClose} actions={<button type="button" onClick={onClose}>Close</button>}>
    <p>{note}</p>
    <div className="market-toolbar">
      <NamedInput type="search" value={q} onChange={(event) => setQ(event.target.value)} placeholder="Search Item Name" />
      {!search && <select aria-label="Category" value={category} onChange={(event) => setCategory(event.target.value)}>
        <option value="">All Categories</option>
        {categories.map((name) => <option key={name} value={name}>{exchangeDisplayLabel(name, true)}</option>)}
      </select>}
    </div>
    {error && <p className="action-help-note error-text">{error}</p>}
    {loading && !rows.length ? <p className="muted loading-dots" role="status">Loading</p> : <ul key={shownQuery} className="market-picker">
      {rows.length === 0 && <li className="muted">No matching items.</li>}
      {groups ? groups.map(({ name, label, items }) => {
        const open = openCategory === name;
        return <li key={name} className="market-picker-group">
          <button type="button" className="market-picker-category" aria-expanded={open} onClick={() => setOpenCategory(open ? null : name)}>
            <ChevronRight size={16} aria-hidden="true" /><span>{label}</span><span className="muted">{formatCount(items.length)}</span>
          </button>
          {open && <ul>{items.map(itemRow)}</ul>}
        </li>;
      }) : rows.map(itemRow)}
    </ul>}
  </MarketDialog>;
}

type PriceChange = "decrease" | "increase" | "set";

function changedPrice(price: number, change: PriceChange, amount: number) {
  const next = change === "set" ? amount : price * (change === "increase" ? 1 + amount / 100 : 1 - Math.min(amount, 99) / 100);
  return Math.min(PRICE_MAX, Math.max(1, Math.round(next)));
}

export function AdjustPricesDialog({ rows, edits, onClose, onApply }: {
  rows: MarketBotItemRow[];
  edits: BotItemEdits;
  onClose: () => void;
  onApply: (priceOf: (row: MarketBotItemRow) => number) => void;
}) {
  const [change, setChange] = useState<PriceChange>("decrease");
  const [amount, setAmount] = useState("10");
  const value = Number(amount);
  const valid = amount.trim() !== "" && Number.isFinite(value) && value > 0 && (change !== "set" || Number.isInteger(value) && value <= PRICE_MAX) && (change !== "decrease" || value < 100);
  const priceOf = (row: MarketBotItemRow) => changedPrice(valuesOf(row, edits).price, change, value);
  return <MarketDialog title="Adjust Plan Prices" onClose={onClose} actions={<>
    <button type="button" onClick={onClose}>Cancel</button>
    <button type="button" className="primary" disabled={!valid} onClick={() => onApply(priceOf)}>{`Apply to ${formatCount(rows.length)} Item${rows.length === 1 ? "" : "s"}`}</button>
  </>}>
    <div className="market-dialog-fields">
      <label>Change
        <select value={change} onChange={(event) => setChange(event.target.value as PriceChange)}>
          <option value="decrease">Decrease by Percent</option>
          <option value="increase">Increase by Percent</option>
          <option value="set">Set to a Fixed Price</option>
        </select>
      </label>
      <label>Value
        <input type="number" min={1} max={change === "set" ? PRICE_MAX : undefined} value={amount} onChange={(event) => setAmount(event.target.value)} />
      </label>
    </div>
    <p className="muted">{`Changes ${formatCount(rows.length)} price${rows.length === 1 ? "" : "s"}. Plan prices can be at most ${formatCount(PRICE_MAX)}.`}</p>
    {valid && <table className="market-listings"><tbody>
      {rows.slice(0, 5).map((row) => <tr key={rowKey(row)}>
        <td><span data-no-translate>{row.displayName}</span> <span className="muted">{gradeLabel(row.qualityLevel)}</span></td>
        <td className="market-number"><s>{formatCount(valuesOf(row, edits).price)}</s> → <strong>{formatCount(priceOf(row))}</strong></td>
      </tr>)}
      {rows.length > 5 && <tr><td colSpan={2} className="muted">{`And ${formatCount(rows.length - 5)} more`}</td></tr>}
    </tbody></table>}
  </MarketDialog>;
}

const FIELD_LABELS: Record<keyof ItemValues, string> = { price: "Plan Price", listings: "Listings", enabled: "Sell" };
const REVIEW_LIMIT = 200;

function fieldText(value: number | boolean) {
  return typeof value === "boolean" ? value ? "On" : "Off" : formatCount(value);
}

export function ReviewChangesDialog({ rows, edits, saving, saveDisabled = false, onClose, onUndo, onSave }: {
  rows: MarketBotItemRow[];
  edits: BotItemEdits;
  saving: boolean;
  saveDisabled?: boolean;
  onClose: () => void;
  onUndo: (row: MarketBotItemRow) => void;
  onSave: () => void;
}) {
  const shown = useMemo(() => rows.slice(0, REVIEW_LIMIT), [rows]);
  return <MarketDialog title="Review Changes" onClose={onClose} actions={<>
    <button type="button" onClick={onClose}>Back</button>
    <button type="button" className="primary" disabled={saveDisabled || saving || !rows.length} onClick={onSave}>{saving ? "Saving…" : "Save Changes"}</button>
  </>}>
    <div className="market-review"><table className="market-listings"><tbody>
      {shown.map((row) => {
        const removed = isRemoved(row, edits);
        const added = edits.added.includes(row);
        const draft = edits.drafts[rowKey(row)] ?? {};
        return <tr key={rowKey(row)}>
          <td><span data-no-translate>{row.displayName}</span><span className="market-item-meta">{gradeLabel(row.qualityLevel)}</span></td>
          <td>{removed ? <span className="bot-item-badge bot-item-badge-unsafe">Removed</span> : <>
            {added && <span className="bot-item-badge bot-item-badge-new">New</span>}
            {(Object.keys(draft) as (keyof ItemValues)[]).map((field) => <div key={field}>{FIELD_LABELS[field]}: <s>{fieldText(row[field])}</s> → <strong>{fieldText(draft[field]!)}</strong></div>)}
          </>}</td>
          <td className="market-number"><button type="button" onClick={() => onUndo(row)} aria-label={`Undo Changes to ${row.displayName}`}>Undo</button></td>
        </tr>;
      })}
      {rows.length > REVIEW_LIMIT && <tr><td colSpan={3} className="muted">{`And ${formatCount(rows.length - REVIEW_LIMIT)} more`}</td></tr>}
    </tbody></table></div>
  </MarketDialog>;
}
