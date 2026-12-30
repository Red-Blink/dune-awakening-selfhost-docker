import { errorText } from "../../lib/display";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowLeftRight, ChevronDown, Clock, Plus, RefreshCw, RotateCcw, SlidersHorizontal, Trash2 } from "lucide-react";
import { ApiError } from "../../api/client";
import type { MarketContentPack } from "../../api/marketBot";
import { marketBotItemsApi, type MarketBotItemRow, type MarketCatalogPickItem } from "../../api/marketBotItems";
import { useFloatingFrame } from "../../skins/frame";
import type { SortDirection } from "../../components/common/DataTable";
import { FloatingBar, MenuButton, SearchExpand, Segments, Skeleton, type MenuItem } from "../../spatial";
import { AdjustPricesDialog, ItemPickerDialog, ReviewChangesDialog } from "./BotItemDialogs";
import { LISTINGS_MAX, NO_EDITS, PRICE_MAX, applyDraft, buildSavePayload, differsFromPlan, draftsMatchRows, dropEdits, editCount, inGamePrice, isEdited, isRemoved, planValues, rowKey, valuesOf, type BotItemEdits, type ItemDraft } from "./botItemDrafts";
import { exchangeDisplayLabel } from "./display";
import { formatCompact, formatCount, gradeLabel, runFailed, timeUntil } from "./format";
import { MARKET_DEFAULT_PAGE_SIZE, MarketEmpty, MarketItem, MarketPager, PinChip, PriceGap, PriceStepper, SortHeader, useTabMenu, type MarketJump, type MarketPin, type TabMenu } from "./MarketTableParts";

type SortColumn = "name" | "price" | "listings" | "enabled";
type Status = "all" | "on" | "off" | "custom" | "vendor";
const STATUSES: { id: Status; label: string }[] = [
  { id: "all", label: "All" },
  { id: "on", label: "On Sale" },
  { id: "off", label: "Off" },
  { id: "custom", label: "Custom Price" },
  { id: "vendor", label: "Vendor-Only" }
];

type Filters = { q: string; category: string; quality: string; content: string; pin: MarketPin | null };
const FLOATING_COLUMNS = { "--sp-cols": "minmax(180px, 1.5fr) 156px 120px minmax(150px, 1fr) 60px 40px" } as CSSProperties;
const COLUMNS = { "--sp-cols": "minmax(180px, 1.5fr) 164px 120px minmax(150px, 1fr) 60px 100px" } as CSSProperties;
const HELP = "Switched-on items are listed by future reseeds, and buyback uses their prices. Switching an item off does not remove its current bot listings; they go on the next reseed or when bot listings are cleared. Changes take effect only after you save them.";
const NO_FILTERS: Filters = { q: "", category: "", quality: "", content: "", pin: null };

type Props = {
  // False while another tab of the page is shown; this one stays mounted.
  active?: boolean;
  onError: (text: string) => void;
  canWrite?: boolean;
  onDirtyChange?: (count: number) => void;
  // Changing it reloads the rows; unsaved edits are kept.
  refreshKey?: number;
  jump?: MarketJump;
  // Saved edits reach the market with the next reseed.
  reseed?: { enabled: boolean; nextRunAt: string; lastRunAt: string; lastRunStatus: string } | null;
  onReseed?: () => void;
  menu?: TabMenu;
};

// Keeps what is being typed, reports every valid value, and settles on a valid
// one when the field is left.
export function NumberField({ label, value, max, changed, disabled, onCommit }: { label: string; value: number; max: number; changed: boolean; disabled: boolean; onCommit: (value: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  return <input type="number" min={1} max={max} step={1} aria-label={label} disabled={disabled} className={changed ? "bot-item-field-dirty" : undefined}
    value={text ?? String(value)}
    onChange={(event) => {
      setText(event.target.value);
      const next = Number(event.target.value);
      if (event.target.value.trim() && Number.isInteger(next) && next >= 1 && next <= max) onCommit(next);
    }}
    onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
    onBlur={() => {
      const next = Number(text);
      if (text?.trim() && Number.isFinite(next)) onCommit(Math.min(max, Math.max(1, Math.trunc(next))));
      setText(null);
    }} />;
}

export function Switch({ label, state, disabled, onToggle }: { label: string; state: boolean | "mixed"; disabled?: boolean; onToggle: () => void }) {
  return <button type="button" className="market-switch" role="checkbox" aria-checked={state} aria-label={label} disabled={disabled} onClick={(event) => { event.stopPropagation(); onToggle(); }} />;
}

function SelectBox({ label, checked, partial = false, disabled, onChange }: { label: string; checked: boolean; partial?: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = partial; }, [partial]);
  return <input ref={ref} type="checkbox" aria-label={label} checked={checked} disabled={disabled} onClick={(event) => event.stopPropagation()} onChange={(event) => onChange(event.target.checked)} />;
}

function range(values: number[]) {
  const low = Math.min(...values);
  const high = Math.max(...values);
  return low === high ? formatCount(low) : `${formatCompact(low)} – ${formatCompact(high)}`;
}

export function BotItemsTab({ active = true, onError, canWrite = true, onDirtyChange, refreshKey = 0, jump = null, reseed = null, onReseed, menu }: Props) {
  const [rows, setRows] = useState<MarketBotItemRow[]>([]);
  const [contentPacks, setContentPacks] = useState<MarketContentPack[]>([]);
  const [unsupported, setUnsupported] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [status, setStatus] = useState<Status>("all");
  const [grouped, setGrouped] = useState(true);
  const floating = useFloatingFrame();
  const columns = floating ? FLOATING_COLUMNS : COLUMNS;
  const [sort, setSort] = useState<{ column: SortColumn; direction: SortDirection }>({ column: "name", direction: "asc" });
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<number>(MARKET_DEFAULT_PAGE_SIZE);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  // Checkboxes appear only while several items are being picked.
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [edits, setEdits] = useState<BotItemEdits>(NO_EDITS);
  const [dialog, setDialog] = useState<"" | "add" | "prices" | "review">("");
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState("");
  const requestId = useRef(0);
  const revision = useRef<string | undefined>(undefined);
  const latestEdits = useRef(edits);
  latestEdits.current = edits;
  const [stale, setStale] = useState(false);

  async function load(discardDraft = false) {
    const id = ++requestId.current;
    setLoading(true);
    try {
      const result = await marketBotItemsApi.list();
      if (requestId.current !== id) return;
      const incoming = result.rows || [];
      const draft = latestEdits.current;
      if (!discardDraft && editCount(draft) &&
        (revision.current !== result.revision || !draftsMatchRows(incoming, draft) || result.capabilities?.exchangeMarket === false)) {
        // Keep the original row snapshot so the operator can review every edit.
        setStale(true);
        setLoadFailed(false);
        return;
      }
      revision.current = result.revision;
      setStale(false);
      setRows(incoming);
      setContentPacks(result.contentPacks || []);
      setUnsupported(result.capabilities?.exchangeMarket === false ? result.reason || "The Market Bot is unsupported by the detected database schema." : "");
      setLoadFailed(false);
    } catch (error) {
      if (requestId.current !== id) return;
      setLoadFailed(true);
      onError(errorText(error));
    } finally {
      if (requestId.current === id) setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    return () => { requestId.current += 1; };
  }, [refreshKey]);

  useEffect(() => {
    if (!jump) return;
    setFilters({ ...NO_FILTERS, pin: jump.item });
    setStatus("all");
    setPage(0);
    setExpanded((current) => new Set(current).add(jump.item.id));
  }, [jump]);

  const dirty = editCount(edits);
  const editable = canWrite && !stale && !loadFailed && !loading;
  const saveDisabled = !editable || !dirty || saving;
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const allRows = useMemo(() => {
    const known = new Set(rows.map((row) => row.templateId));
    return [...rows, ...edits.added.filter((row) => !known.has(row.templateId))];
  }, [rows, edits.added]);
  const gradesByItem = useMemo(() => {
    const map = new Map<string, MarketBotItemRow[]>();
    for (const row of allRows) map.set(row.templateId, [...map.get(row.templateId) ?? [], row]);
    for (const grades of map.values()) grades.sort((a, b) => a.qualityLevel - b.qualityLevel);
    return map;
  }, [allRows]);
  // Choices come from every row, so a filter never removes its own options.
  const categories = useMemo(() => [...new Set(allRows.map((row) => row.category).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [allRows]);
  const qualities = useMemo(() => [...new Set(allRows.map((row) => row.qualityLevel))].sort((a, b) => a - b), [allRows]);

  const byStatus = useMemo(() => {
    const term = filters.q.trim().toLowerCase();
    const matching = allRows.filter((row) => (!filters.pin || row.templateId === filters.pin.id)
      && (!filters.category || row.category === filters.category)
      && (filters.quality === "" || row.qualityLevel === Number(filters.quality))
      && (!filters.content || (filters.content === "base" ? !row.content : row.content === filters.content))
      && (!term || `${row.displayName}\n${row.templateId}\n${row.category}`.toLowerCase().includes(term)));
    const custom = (row: MarketBotItemRow) => row.isNew || isEdited(row, edits) || (row.planPrice === undefined ? row.overridden : differsFromPlan(row, valuesOf(row, edits)));
    return {
      all: matching,
      on: matching.filter((row) => valuesOf(row, edits).enabled),
      off: matching.filter((row) => !valuesOf(row, edits).enabled),
      custom: matching.filter(custom),
      vendor: matching.filter((row) => row.vendorOnly)
    } satisfies Record<Status, MarketBotItemRow[]>;
  }, [allRows, filters, edits]);
  const visible = byStatus[status];

  const groups = useMemo(() => {
    const map = new Map<string, MarketBotItemRow[]>();
    for (const row of visible) {
      const key = grouped ? row.templateId : rowKey(row);
      map.set(key, [...map.get(key) ?? [], row]);
    }
    const sortValue = (group: MarketBotItemRow[]) => {
      if (sort.column === "name") return group[0].displayName.toLowerCase();
      // Saved values, so a row stays in place while its price is being typed.
      if (sort.column === "price") return Math.min(...group.map((row) => row.price));
      if (sort.column === "listings") return group.reduce((sum, row) => sum + row.listings, 0);
      return group.filter((row) => row.enabled).length / group.length;
    };
    const factor = sort.direction === "asc" ? 1 : -1;
    return [...map.values()].map((group) => ({ group: [...group].sort((a, b) => a.qualityLevel - b.qualityLevel), value: sortValue(group) }))
      .sort((a, b) => (typeof a.value === "string" ? a.value.localeCompare(String(b.value), undefined, { numeric: true }) : a.value - Number(b.value)) * factor
        || a.group[0].displayName.localeCompare(b.group[0].displayName, undefined, { numeric: true }) || a.group[0].qualityLevel - b.group[0].qualityLevel)
      .map((entry) => entry.group);
  }, [visible, grouped, sort]);

  const safePage = Math.min(page, Math.max(0, Math.ceil(groups.length / pageSize) - 1));
  const pageGroups = groups.slice(safePage * pageSize, (safePage + 1) * pageSize);
  const selectable = (row: MarketBotItemRow) => editable && !row.unsafe && !isRemoved(row, edits);
  // Bulk actions only reach rows that match the current filters, even when an
  // earlier selection included others.
  const selectableRows = visible.filter(selectable);
  const selectedRows = selectableRows.filter((row) => selection.has(rowKey(row)));
  const filtered = Boolean(filters.q || filters.category || filters.quality || filters.content || filters.pin || status !== "all");
  const applied = Boolean(reseed) && !runFailed(reseed!.lastRunStatus) && Date.parse(reseed!.lastRunAt) >= Date.parse(savedAt);
  const waiting = Boolean(savedAt) && !applied;

  function filterBy(patch: Partial<Filters>) {
    setFilters((current) => ({ ...current, ...patch }));
    setPage(0);
  }
  function clearFilters() {
    setFilters(NO_FILTERS);
    setStatus("all");
    setPage(0);
  }
  function sortBy(column: SortColumn) {
    setSort((current) => current.column === column ? { column, direction: current.direction === "asc" ? "desc" : "asc" } : { column, direction: "asc" });
    setPage(0);
  }
  function select(target: MarketBotItemRow[], checked: boolean) {
    setSelection((current) => {
      const next = new Set(current);
      for (const row of target) if (checked) next.add(rowKey(row)); else next.delete(rowKey(row));
      return next;
    });
  }
  const edit = (target: MarketBotItemRow[], patchOf: (row: MarketBotItemRow) => ItemDraft) => { if (editable) setEdits((current) => applyDraft(current, target, patchOf)); };
  const toggleExpanded = (templateId: string) => setExpanded((current) => {
    const next = new Set(current);
    if (!next.delete(templateId)) next.add(templateId);
    return next;
  });

  function pick(item: MarketCatalogPickItem) {
    if (!editable) return;
    setEdits((current) => ({ ...current, added: [...current.added, {
      templateId: item.itemId, displayName: item.name, category: item.category, icon: item.image, qualityLevel: 0,
      price: 100, listings: 1, enabled: true, overridden: false, isNew: true, unsafe: false
    }] }));
  }

  function remove(row: MarketBotItemRow) {
    if (!editable) return;
    setEdits((current) => {
      const next = dropEdits(current, row);
      return current.added.includes(row) ? next : { ...next, removed: [...next.removed, row.templateId] };
    });
  }

  function discardChanges() {
    latestEdits.current = NO_EDITS;
    setEdits(NO_EDITS);
    setSelection(new Set());
    if (stale || loadFailed) void load(true);
  }

  async function save() {
    if (saveDisabled) return;
    setSaving(true);
    onError("");
    try {
      await marketBotItemsApi.save(buildSavePayload(rows, edits, revision.current));
      latestEdits.current = NO_EDITS;
      setEdits(NO_EDITS);
      setSelection(new Set());
      setDialog("");
      setSavedAt(new Date().toISOString());
      await load(true);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) setStale(true);
      setDialog("");
      onError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  function stopSelecting() { setSelecting(false); setSelection(new Set()); }
  const choice = (label: string, checked: boolean, patch: Partial<Filters>): MenuItem => ({ label, checked, run: () => filterBy(patch) });
  const menuButton = useTabMenu([
    { label: selecting ? "Stop Selecting" : "Select Several", disabled: !editable, run: () => selecting ? stopSelecting() : setSelecting(true) },
    { label: "Group Grades", checked: grouped, run: () => { setGrouped(!grouped); setPage(0); } },
    "-", { heading: "Sort by" }, ...([["name", "Item"], ["price", "Plan Price"], ["listings", "Listings"], ["enabled", "Sell"]] as [SortColumn, string][]).map(([column, label]): MenuItem => ({ label: `${label}${sort.column === column ? sort.direction === "asc" ? " ↑" : " ↓" : ""}`, checked: sort.column === column, run: () => sortBy(column) })),
    ...(qualities.length > 1 ? ["-" as const, { heading: "Grade" }, choice("All Grades", !filters.quality, { quality: "" }), ...qualities.map((level) => choice(gradeLabel(level), filters.quality === String(level), { quality: String(level) }))] : []),
    ...(contentPacks.length ? ["-" as const, { heading: "Content" }, choice("All Content", !filters.content, { content: "" }), choice("Base Game", filters.content === "base", { content: "base" }), ...contentPacks.map((pack) => choice(pack.label, filters.content === pack.id, { content: pack.id }))] : [])
  ], menu);

  if (loading && !rows.length) {
    return <Skeleton kinds={["rows"]} label="Loading Bot Items" />;
  }
  if (unsupported) return <p className="action-help-note">{unsupported}</p>;
  if (loadFailed && !rows.length) {
    return <MarketEmpty title="Bot Items Could Not Be Loaded" text="Your account may not have access to the Market Bot, or the server did not answer." action={<button type="button" onClick={() => void load()}>Try Again</button>} />;
  }

  function badges(row: MarketBotItemRow) {
    const pack = contentPacks.find((entry) => entry.id === row.content);
    if (!row.unsafe && !row.isNew && !row.vendorOnly && !pack) return null;
    return <span className="bot-item-badges">
      {row.unsafe && <span className="bot-item-badge bot-item-badge-unsafe">Unsafe — Excluded</span>}
      {row.isNew && <span className="bot-item-badge bot-item-badge-new">New</span>}
      {row.vendorOnly && <span className="bot-item-badge bot-item-badge-off" title="The game's vendor sells this only for Processed Ice or House Scrip. It starts off; switch it on to list it for Solari. Buyback skips it unless Market Bot settings allow it.">Vendor-Only</span>}
      {pack && <span className={`bot-item-badge ${pack.enabled ? "bot-item-badge-new" : "bot-item-badge-off"}`}>{pack.enabled ? pack.label : `${pack.label} — Off`}</span>}
    </span>;
  }
  const notSold = (row: MarketBotItemRow) => row.unsafe || contentPacks.some((pack) => pack.id === row.content && !pack.enabled);

  // Price and count follow the edit, so a mistake can be taken back right where it was made.
  function undoNote(row: MarketBotItemRow, field: "price" | "listings") {
    if (valuesOf(row, edits)[field] === row[field]) return null;
    return <small className="sp-ex-was">{`Was ${formatCount(row[field])}`} <button type="button" disabled={!editable} onClick={() => edit([row], () => ({ [field]: row[field] }))} aria-label={`Undo ${field === "price" ? "Price" : "Listings"} Change for ${row.displayName}`}>Undo</button></small>;
  }

  function planNote(row: MarketBotItemRow, price: number) {
    if (row.planPrice === undefined) return "Your own item";
    if (row.planPrice === price) return `Plan price ${formatCount(row.planPrice)}`;
    const percent = Math.round((price / row.planPrice - 1) * 100);
    return <><span className="sp-warn">{percent ? `${percent > 0 ? "+" : "−"}${Math.abs(percent).toLocaleString()}%` : "Changed"}</span>{` of plan price ${formatCount(row.planPrice)}`}</>;
  }

  function renderRow(row: MarketBotItemRow, child: boolean) {
    const key = rowKey(row);
    const values = valuesOf(row, edits);
    const removed = isRemoved(row, edits);
    const locked = !editable || row.unsafe || removed;
    const name = row.qualityLevel > 0 || child ? `${row.displayName} ${gradeLabel(row.qualityLevel)}` : row.displayName;
    const sold = !notSold(row), price = sold ? inGamePrice(row, values.price) : null;
    const meta = <>{child || row.qualityLevel > 0 ? `${gradeLabel(row.qualityLevel)} · ` : ""}{planNote(row, values.price)}{!sold ? <> · <span>Not Sold</span></> : price === null ? <> · <span>In-game price after saving</span></> : price !== values.price && <> · <span title="Price in the game, after the multipliers in Bot Settings">sells for <span className="sp-num">{formatCount(price)}</span></span></>}</>;
    // The player's price, converted back to the plan's scale.
    const match = row.playerPrice && row.priceFactor ? Math.min(PRICE_MAX, Math.max(1, Math.round(row.playerPrice / row.priceFactor))) : null;
    return <div key={key} style={columns} className={["sp-row sp-ex-bot", child ? "child" : "", isEdited(row, edits) ? "changed" : "", values.enabled && !removed ? "" : "is-off"].filter(Boolean).join(" ")}>
      <div className="sp-cell">{selecting && <SelectBox label={`Select ${name}`} checked={selection.has(key) && !locked} disabled={locked} onChange={(checked) => select([row], checked)} />}
        <MarketItem icon={row.icon} templateId={row.templateId} name={child ? name : row.displayName} title={exchangeDisplayLabel(row.category, true)} meta={meta}>
          {!child && badges(row)}
          {row.isNew && removed && <small className="sp-ex-was">Removed when you save <button type="button" onClick={() => setEdits((current) => dropEdits(current, row))}>Undo</button></small>}
        </MarketItem></div>
      <div><PriceStepper name={name} value={values.price} max={PRICE_MAX} disabled={locked} onStep={(next) => edit([row], () => ({ price: next }))}><NumberField label={`${name} Price`} value={values.price} max={PRICE_MAX} changed={values.price !== row.price} disabled={locked} onCommit={(next) => edit([row], () => ({ price: next }))} /></PriceStepper>{undoNote(row, "price")}</div>
      <div className="hide-s"><span className="sp-ex-count"><NumberField label={`${name} Listings`} value={values.listings} max={LISTINGS_MAX} changed={values.listings !== row.listings} disabled={locked} onCommit={(next) => edit([row], () => ({ listings: next }))} /><small title={(row.stackSize || 1) > 1 ? `${formatCount(row.stackSize || 1)} units each` : undefined}>{(row.stackSize || 1) > 1 ? `× ${formatCount(row.stackSize || 1)}` : values.listings === 1 ? "listing" : "listings"}</small></span>{undoNote(row, "listings")}</div>
      <div className="hide-s"><PriceGap delta={row.playerPrice && price ? row.playerPrice / price - 1 : null} missing={row.playerPrice ? "Bot does not sell this" : "No player listing"} /></div>
      <Switch label={`Sell ${name}`} state={values.enabled} disabled={locked} onToggle={() => edit([row], () => ({ enabled: !values.enabled }))} />
      <span className={floating ? "hide-s" : "sp-ex-row-actions"}>{canWrite && <MenuButton className="ghost sm" text="Actions" label={`Actions for ${name}`} items={[
        { label: "Reset to Plan", icon: RotateCcw, note: row.planPrice === undefined ? "Not part of the plan" : `${formatCount(row.planPrice)} Solari`, disabled: locked || !differsFromPlan(row, values), run: () => edit([row], planValues) },
        match !== null && { label: "Match Best Player Price", icon: ArrowLeftRight, note: `${formatCount(row.playerPrice!)} Solari in the game`, disabled: locked, run: () => edit([row], () => ({ price: match })) },
        row.isNew && { label: "Remove Item", icon: Trash2, danger: true, disabled: !editable || removed, run: () => remove(row) }]} />}</span>
    </div>;
  }

  function renderGroup(group: MarketBotItemRow[]) {
    const row = group[0];
    // The item's switch and count always cover all of its grades, also while a
    // filter shows only some of them.
    const everyGrade = gradesByItem.get(row.templateId) ?? group;
    if (!grouped || everyGrade.length === 1) return renderRow(row, false);
    const open = expanded.has(row.templateId);
    const switchable = everyGrade.filter((grade) => !grade.unsafe);
    const on = switchable.filter((grade) => valuesOf(grade, edits).enabled).length;
    const usable = group.filter(selectable);
    const chosen = usable.filter((grade) => selection.has(rowKey(grade))).length;
    const changed = group.filter((grade) => isEdited(grade, edits)).length;
    const count = group.length < everyGrade.length ? `${group.length} of ${everyGrade.length} grades` : `${everyGrade.length} grades`;
    return [
      <div key={row.templateId} style={columns} className={`sp-row sp-ex-bot group${changed ? " changed" : ""}${on ? "" : " is-off"}`} onClick={(event) => { if (!(event.target as Element).closest("button, input")) toggleExpanded(row.templateId); }}>
        <div className="sp-cell">{selecting && <SelectBox label={`Select All Grades of ${row.displayName}`} checked={chosen > 0 && chosen === usable.length} partial={chosen > 0 && chosen < usable.length} disabled={!usable.length} onChange={(checked) => select(usable, checked)} />}
          <MarketItem icon={row.icon} templateId={row.templateId} name={row.displayName} title={exchangeDisplayLabel(row.category, true)} meta={<>{count}{changed ? ` · ${changed} changed` : ""}</>}>{badges(row)}</MarketItem></div>
        <button type="button" className="sp-btn ghost sm sp-ex-grades" aria-expanded={open} aria-label={`Show Grades of ${row.displayName}`} onClick={() => toggleExpanded(row.templateId)}><span>{range(group.map((grade) => valuesOf(grade, edits).price))}</span><ChevronDown size={16} aria-hidden="true" className={open ? "open" : ""} /></button>
        <span className="muted hide-s">{formatCount(group.reduce((sum, grade) => sum + valuesOf(grade, edits).listings, 0))} listings</span>
        <span className="hide-s sp-ex-none sp-small">Compared per grade</span>
        <Switch label={`Sell All Grades of ${row.displayName}`} state={on === 0 ? false : on === switchable.length ? true : "mixed"} disabled={!editable || !switchable.length} onToggle={() => edit(switchable, () => ({ enabled: on < switchable.length }))} />
        <span className="hide-s" />
      </div>,
      ...(open ? group.map((grade) => renderRow(grade, true)) : [])
    ];
  }

  const adjustRows = selecting && selectedRows.length ? selectedRows : selectableRows;
  const hidden = [filters.quality && gradeLabel(Number(filters.quality)), filters.content && (filters.content === "base" ? "Base Game" : contentPacks.find((pack) => pack.id === filters.content)?.label)].filter(Boolean).join(", ");

  // Saving replaces every draft, so nothing may change while it runs.
  return <fieldset className="market-fieldset sp-ex" disabled={saving}>
    {!canWrite && <p className="action-help-note">You have read-only access to Bot Items.</p>}
    {stale && <div className="sp-note bad sp-ex-waiting" role="alert">
      <p>The market plan or saved items changed. Your unsaved changes are still available to review. Discard them and reload the current plan before editing or saving again.</p>
      {!dirty && <button type="button" className="sp-btn sm" onClick={discardChanges}>Reload Current Plan</button>}
    </div>}
    {loadFailed && rows.length > 0 && <p className="action-help-note">The items could not be refreshed. <button type="button" onClick={() => void load()}>Retry</button></p>}
    {waiting && <div className="sp-note sp-ex-waiting" role="status"><Clock size={18} aria-hidden="true" />
      <span>{reseed?.enabled ? `Saved changes are waiting for the next reseed. ${timeUntil(reseed.nextRunAt, Date.now())}.` : "Saved changes are waiting. Automatic reseeds are off, so run one to apply them."}</span>
      {onReseed && <button type="button" className="sp-btn sm" onClick={onReseed}><RefreshCw size={16} aria-hidden="true" />Reseed Now</button>}
    </div>}
    <section className="sp-card flush">
      <div className="sp-ex-tools"><Segments items={STATUSES.filter((entry) => entry.id !== "vendor" || status === "vendor" || byStatus.vendor.length)} value={status} onChange={(next) => { setStatus(next); setPage(0); }} label="Status" />
        {filters.pin && <PinChip pin={filters.pin} onRemove={() => filterBy({ pin: null })} />}
        {hidden && <PinChip pin={{ id: "hidden", label: hidden }} onRemove={() => filterBy({ quality: "", content: "" })} />}
        <div className="sp-flex sp-push"><select aria-label="Category" value={filters.category} onChange={(event) => filterBy({ category: event.target.value })}>
          <option value="">All Categories</option>
          {categories.map((name) => <option key={name} value={name}>{exchangeDisplayLabel(name, true)}</option>)}
        </select><SearchExpand value={filters.q} onChange={(q) => filterBy({ q })} label="Search Bot Items" />{menuButton}</div></div>
      {canWrite && <div className="sp-ex-sub">{selecting ? <div className="sp-flex" role="group" aria-label="Selected Items"><strong>{`${formatCount(selectedRows.length)} Selected`}</strong>
          <button type="button" className="sp-btn sm" disabled={selectedRows.length === selectableRows.length} onClick={() => select(selectableRows, true)}>{`Select All ${formatCount(selectableRows.length)} Matching`}</button>
          <button type="button" className="sp-btn sm" disabled={!selectedRows.length} onClick={() => edit(selectedRows, () => ({ enabled: true }))}>Turn On</button>
          <button type="button" className="sp-btn sm" disabled={!selectedRows.length} onClick={() => edit(selectedRows, () => ({ enabled: false }))}>Turn Off</button>
          <button type="button" className="sp-btn sm" disabled={!selectedRows.length} onClick={() => setDialog("prices")}>Adjust Prices</button>
          <button type="button" className="sp-btn sm" disabled={!selectedRows.length} onClick={() => edit(selectedRows, planValues)}>Reset to Plan</button>
          <button type="button" className="sp-btn ghost sm" onClick={stopSelecting}>Done</button></div>
        : <><button type="button" className="sp-btn sm" disabled={!editable || !selectableRows.length} title="Changes every item that matches the filters above" onClick={() => setDialog("prices")}><SlidersHorizontal size={16} aria-hidden="true" />Adjust Prices</button>
          <button type="button" className="sp-btn sm" disabled={!editable} onClick={() => setDialog("add")}><Plus size={16} aria-hidden="true" />Add Item</button></>}</div>}
      {groups.length === 0
        ? <MarketEmpty title="No Items Here" text={filtered ? status === "custom" ? "All prices follow the seed plan." : "Change the filter or search for something else." : "The active seed plan has no items. Add one, or choose another plan in Bot Settings."} action={filtered ? <button type="button" className="sp-btn sm" onClick={clearFilters}>Clear Filters</button> : undefined} />
        : <div className={floating ? "sp-rows" : "sp-rows sp-ex-bot-rows"}><div className="sp-rows-head" style={columns}><SortHeader column="name" label="Item" sort={sort.column} direction={sort.direction} onSort={sortBy} /><SortHeader column="price" label="Price in Solari" sort={sort.column} direction={sort.direction} onSort={sortBy} /><SortHeader column="listings" label="Listings" sort={sort.column} direction={sort.direction} onSort={sortBy} /><span>Player vs. Bot</span><span title={HELP}><SortHeader column="enabled" label="Sell" sort={sort.column} direction={sort.direction} onSort={sortBy} /></span><span /></div>
          {pageGroups.map(renderGroup)}
          <MarketPager page={safePage} pageSize={pageSize} total={groups.length} unit={grouped ? ["item", "items"] : ["row", "rows"]} onPage={setPage} onPageSize={(size) => { setPageSize(size); setPage(0); }} /></div>}
    </section>
    {dirty > 0 && active && <FloatingBar className="market-board sp-ex"><div className="bot-items-unsaved-bar" role="status" aria-live="polite">
      <div className="bot-items-unsaved-copy">
        <strong>{`${formatCount(dirty)} Unsaved Change${dirty === 1 ? "" : "s"}`}</strong>
        <span>Saved changes reach the market with the next reseed.</span>
      </div>
      <div className="database-pagination-controls">
        <button type="button" className="sp-btn ghost" onClick={discardChanges} disabled={saving}>{stale ? "Discard Changes and Reload" : "Discard Changes"}</button>
        <button type="button" className="sp-btn" onClick={() => setDialog("review")} disabled={saving}>Review Changes</button>
        <button type="button" className="sp-btn primary" onClick={() => void save()} disabled={saveDisabled}>{saving ? "Saving…" : "Save Changes"}</button>
      </div>
    </div></FloatingBar>}
    {dialog === "add" && <ItemPickerDialog onClose={() => setDialog("")} onPick={pick} taken={new Set(allRows.map((row) => row.templateId))} />}
    {dialog === "prices" && <AdjustPricesDialog rows={adjustRows} edits={edits} onClose={() => setDialog("")} onApply={(priceOf) => { edit(adjustRows, (row) => ({ price: priceOf(row) })); setDialog(""); }} />}
    {dialog === "review" && <ReviewChangesDialog rows={allRows.filter((row) => isEdited(row, edits))} edits={edits} saving={saving} saveDisabled={saveDisabled} onClose={() => setDialog("")} onSave={() => void save()}
      onUndo={(row) => { const next = dropEdits(edits, row); setEdits(next); if (!editCount(next)) setDialog(""); }} />}
  </fieldset>;
}
