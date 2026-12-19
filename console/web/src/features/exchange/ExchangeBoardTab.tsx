import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { exchangeApi, type ExchangeBoardResponse, type ExchangeBoardRow, type ExchangeBoardSort, type ExchangeBoardView } from "../../api/exchange";
import type { SortDirection } from "../../components/common/DataTable";
import { NamedInput } from "../../components/common/accessibility";
import { exchangeDisplayLabel, itemMeta } from "./display";
import { ExchangeItemDetails } from "./ExchangeItemDetails";
import { deltaInfo, errorText, formatCount, gradeLabel, timeSince } from "./format";
import { MARKET_DEFAULT_PAGE_SIZE, MarketEmpty, MarketItem, MarketPager, PinChip, SortHeader, type MarketJump, type MarketPin } from "./MarketTableParts";

const AUTO_REFRESH_MS = 5 * 60_000; // the market changes slowly
const SEARCH_DELAY_MS = 250;
const VIEWS: { value: ExchangeBoardView; label: string }[] = [
  { value: "all", label: "All Items" },
  { value: "player", label: "Sold by Players" },
  { value: "bot", label: "Sold by Bots" },
  { value: "below", label: "Players Below Bot Price" }
];

type BoardQuery = { q: string; view: ExchangeBoardView; category: string; tier: string; quality: string; sort: ExchangeBoardSort; direction: SortDirection; page: number; pageSize: number; pin: MarketPin | null };
const DEFAULT_QUERY: BoardQuery = { q: "", view: "all", category: "", tier: "", quality: "", sort: "display_name", direction: "asc", page: 0, pageSize: MARKET_DEFAULT_PAGE_SIZE, pin: null };

// Kept while the Console is open, so returning to the page shows the last board
// at once while it reloads.
let boardCache: { query: BoardQuery; board: ExchangeBoardResponse; loadedAt: string } | null = null;
export function _resetBoardCacheForTests() { boardCache = null; }

function boardItemName(row: ExchangeBoardRow) {
  return row.display_name ? exchangeDisplayLabel(row.display_name) : row.template_id;
}

// Shown when no grade is sold by both sides, so there is nothing to compare.
function sellersOf(row: ExchangeBoardRow) {
  if (!row.grades.some((grade) => grade.player_price !== null)) return "Bot only";
  return row.grades.some((grade) => grade.bot_price !== null) ? "No shared grade" : "Players only";
}

type Props = {
  active: boolean;
  refreshKey: number;
  jump: MarketJump;
  canEditBot: boolean;
  canConfigure: boolean;
  onError: (text: string) => void;
  confirmAction: (message: string, options?: { title?: string; confirmLabel?: string; warning?: string }) => Promise<boolean>;
  onEditBotItem: (item: MarketPin) => void;
  onShowTransactions: (item: MarketPin) => void;
  onSellersChanged: () => void;
};

export function ExchangeBoardTab({ active, refreshKey, jump, canEditBot, canConfigure, onError, confirmAction, onEditBotItem, onShowTransactions, onSellersChanged }: Props) {
  const [query, setQuery] = useState<BoardQuery>(() => boardCache?.query ?? DEFAULT_QUERY);
  const [search, setSearch] = useState(query.q);
  const [board, setBoard] = useState<ExchangeBoardResponse | null>(() => boardCache?.board ?? null);
  const [loadedAt, setLoadedAt] = useState(() => boardCache?.loadedAt ?? "");
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<ExchangeBoardRow | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const requestId = useRef(0);
  const openedJump = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);

  const change = (patch: Partial<BoardQuery>) => setQuery((current) => ({ ...current, page: 0, ...patch }));

  const load = useCallback(async (silent = false) => {
    const id = ++requestId.current;
    setLoading(true);
    if (!silent) onError("");
    try {
      const { pin, sort, direction, ...filters } = query;
      const result = await exchangeApi.board({ ...filters, templateId: pin?.id, sortColumn: sort, sortDirection: direction });
      if (requestId.current !== id) return;
      const at = new Date().toISOString();
      setBoard(result);
      setLoadedAt(at);
      setNow(Date.now());
      boardCache = { query, board: result, loadedAt: at };
      // Listings can disappear between loads, so a later page may no longer exist.
      const lastPage = Math.max(0, Math.ceil(result.totalCount / query.pageSize) - 1);
      if (query.page > lastPage) setQuery((current) => ({ ...current, page: lastPage }));
    } catch (error) {
      if (requestId.current === id && !silent) onError(errorText(error));
    } finally {
      if (requestId.current === id) setLoading(false);
    }
  }, [query, onError]);

  useEffect(() => {
    if (search.trim() === query.q) return;
    const timer = window.setTimeout(() => change({ q: search.trim() }), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [search, query.q]);

  useEffect(() => {
    void load();
    return () => { requestId.current += 1; };
  }, [load, refreshKey]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => { if (document.visibilityState !== "hidden") void load(true); }, AUTO_REFRESH_MS);
    const clock = window.setInterval(() => setNow(Date.now()), 30_000);
    const catchUp = () => {
      if (document.visibilityState !== "hidden" && Date.now() - Date.parse(loadedAt) >= AUTO_REFRESH_MS) void load(true);
    };
    document.addEventListener("visibilitychange", catchUp);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(clock);
      document.removeEventListener("visibilitychange", catchUp);
    };
  }, [active, load, loadedAt]);

  useEffect(() => {
    if (!jump) return;
    setSearch("");
    setQuery((current) => ({ ...DEFAULT_QUERY, pageSize: current.pageSize, pin: jump.item }));
  }, [jump]);

  // Follow the selected item through a refresh; close its details once it is gone.
  useEffect(() => {
    if (!board) return;
    setSelected((current) => {
      const fresh = board.rows.find((row) => row.template_id === current?.template_id);
      return fresh ?? (current && board.totalCount > board.rows.length ? current : null);
    });
  }, [board]);

  // Open the requested item once its row has loaded, but not again on later
  // refreshes, when its details may have been closed on purpose.
  useEffect(() => {
    if (!jump || openedJump.current === jump.request || query.pin?.id !== jump.item.id) return;
    const row = board?.rows.find((entry) => entry.template_id === jump.item.id);
    if (!row) return;
    openedJump.current = jump.request;
    setSelected(row);
  }, [jump, board, query.pin]);

  function sortBy(column: ExchangeBoardSort) {
    if (column === query.sort) change({ direction: query.direction === "asc" ? "desc" : "asc" });
    else change({ sort: column, direction: column === "display_name" || column === "delta" ? "asc" : "desc" });
  }

  function clearFilters() {
    setSearch("");
    setQuery((current) => ({ ...DEFAULT_QUERY, sort: current.sort, direction: current.direction, pageSize: current.pageSize }));
  }

  function closeDetails() {
    const templateId = selected?.template_id;
    setSelected(null);
    listRef.current?.querySelector<HTMLButtonElement>(`tr[data-item="${CSS.escape(templateId || "")}"] .market-item-name`)?.focus();
  }

  function moveBetweenItems(event: React.KeyboardEvent) {
    if (event.key === "Escape" && selected) {
      event.preventDefault();
      closeDetails();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const names = [...listRef.current?.querySelectorAll<HTMLButtonElement>("button.market-item-name") ?? []];
    const index = names.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(names.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
    names[next].focus();
    if (selected && board) setSelected(board.rows[next]);
  }

  if (!board) {
    return loading
      ? <div className="loading-panel"><span className="spinner" aria-hidden="true" /><strong className="loading-dots">Loading Market Board</strong></div>
      : <MarketEmpty title="The Market Board Could Not Be Loaded" text="Check that the database is running, then try again." action={<button type="button" onClick={() => void load()}>Try Again</button>} />;
  }
  if (board.capabilities?.exchange === false) {
    return <p className="action-help-note">{board.reason || "The Market Board is unsupported by the detected database schema."}</p>;
  }

  const filtered = Boolean(search || query.category || query.tier || query.quality || query.pin || query.view !== "all");
  return <>
    <div className="market-tiles" role="group" aria-label="Listing Filter">
      {VIEWS.map((view) => <button type="button" key={view.value} className={`market-tile${query.view === view.value ? " active" : ""}`} aria-pressed={query.view === view.value} onClick={() => change({ view: view.value })}>
        <span>{view.label}</span><strong>{formatCount(board.counts[view.value])}</strong>
      </button>)}
    </div>
    <div className="market-toolbar">
      <NamedInput type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search Item, Category, or Template" />
      <select aria-label="Category" value={query.category} onChange={(event) => change({ category: event.target.value })}>
        <option value="">All Categories</option>
        {board.categories.map(({ value, count }) => <option key={value} value={value}>{`${exchangeDisplayLabel(value, true)} (${formatCount(count)})`}</option>)}
      </select>
      <select aria-label="Tier" value={query.tier} onChange={(event) => change({ tier: event.target.value })}>
        <option value="">All Tiers</option>
        {board.tiers.map(({ value, count }) => <option key={value} value={value}>{`${value ? `Tier ${value}` : "No Tier"} (${formatCount(count)})`}</option>)}
      </select>
      <select aria-label="Grade" value={query.quality} onChange={(event) => change({ quality: event.target.value })}>
        <option value="">All Grades</option>
        {board.qualities.map(({ value, count }) => <option key={value} value={value}>{`${gradeLabel(value)} (${formatCount(count)})`}</option>)}
      </select>
      {query.pin && <PinChip pin={query.pin} onRemove={() => change({ pin: null })} />}
      {filtered && <button type="button" onClick={clearFilters}>Clear Filters</button>}
      <span className="market-updated muted">{`Updated ${timeSince(loadedAt, now)}`}</span>
      <button type="button" onClick={() => void load()} disabled={loading}><RefreshCw size={16} aria-hidden="true" />Refresh</button>
    </div>
    {board.rows.length === 0
      ? filtered
        ? <MarketEmpty title="No Matching Items" text="No listings match these filters." action={<button type="button" onClick={clearFilters}>Clear Filters</button>} />
        : <MarketEmpty title="No Listings Yet" text="Nothing is for sale on this exchange. Listings appear here as soon as players or the Market Bot sell something." />
      : <div className={`market-split${selected ? " open" : ""}`} onKeyDown={moveBetweenItems}>
        <div className="market-list" ref={listRef}>
          <div className="table-wrap market-table-wrap">
            <table className="data-table market-table">
              <thead><tr>
                <SortHeader column="display_name" label="Item" sort={query.sort} direction={query.direction} onSort={sortBy} className="market-item-column" />
                <th scope="col" className="market-optional">Grades</th>
                <SortHeader column="lowest_price" label="Best Price" sort={query.sort} direction={query.direction} onSort={sortBy} className="market-number" />
                <SortHeader column="delta" label="Player vs. Bot" sort={query.sort} direction={query.direction} onSort={sortBy} />
                <SortHeader column="total_stock" label="Stock" sort={query.sort} direction={query.direction} onSort={sortBy} className="market-number market-optional" />
                <SortHeader column="listing_count" label="Listings" sort={query.sort} direction={query.direction} onSort={sortBy} className="market-number market-optional" />
              </tr></thead>
              <tbody>{board.rows.map((row) => {
                const name = boardItemName(row);
                const delta = row.delta === null ? null : deltaInfo(row.delta);
                const open = selected?.template_id === row.template_id;
                return <tr key={row.template_id} data-item={row.template_id} className={`market-row${open ? " selected" : ""}`} onClick={() => setSelected(row)}>
                  <td><MarketItem icon={row.icon} name={name} meta={itemMeta(row.category, row.tier)} onOpen={() => setSelected(row)} openLabel={`Show Details for ${name}`} expanded={open} /></td>
                  <td className="market-optional"><span className="market-grades">{row.grades.map((grade) => <span key={grade.quality} title={gradeLabel(grade.quality)}>{grade.quality || "Std"}</span>)}</span></td>
                  <td className="market-number market-price">{row.grades.length > 1 && <span className="market-from">from </span>}{formatCount(row.lowest_price)}</td>
                  <td>{delta
                    ? <><span className={`market-delta ${delta.tone}`}>{delta.text}</span>{row.grades.length > 1 && <span className="market-item-meta">{gradeLabel(row.delta_quality ?? 0)}</span>}</>
                    : <span className="muted">{sellersOf(row)}</span>}</td>
                  <td className="market-number market-optional">{formatCount(row.total_stock)}</td>
                  <td className="market-number market-optional">{formatCount(row.listing_count)}</td>
                </tr>;
              })}</tbody>
            </table>
          </div>
          <MarketPager page={query.page} pageSize={query.pageSize} total={board.totalCount} unit={["item", "items"]} onPage={(page) => change({ page })} onPageSize={(pageSize) => change({ pageSize })} />
        </div>
        {selected && <ExchangeItemDetails key={selected.template_id} item={selected} name={boardItemName(selected)} refreshKey={loadedAt} canEditBot={canEditBot} canConfigure={canConfigure} onClose={closeDetails}
          onEditBotItem={onEditBotItem} onShowTransactions={onShowTransactions} onError={onError} confirmAction={confirmAction} onSellersChanged={onSellersChanged} />}
      </div>}
  </>;
}
