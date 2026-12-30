import { errorText } from "../../lib/display";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { RefreshCw, X } from "lucide-react";
import { exchangeApi, type ExchangeBoardResponse, type ExchangeBoardRow, type ExchangeBoardSort, type ExchangeBoardView } from "../../api/exchange";
import type { SortDirection } from "../../components/common/DataTable";
import { GamePicture } from "../../components/common/GamePicture";
import { SearchExpand, Segments, Skeleton, openable, toast, type MenuItem } from "../../spatial";
import { itemPictureUrl } from "../players/researchRowPictures";
import { exchangeDisplayLabel, itemMeta } from "./display";
import { ExchangeItemDetails } from "./ExchangeItemDetails";
import { formatCount, gradeLabel, timeSince } from "./format";
import { MARKET_DEFAULT_PAGE_SIZE, MarketEmpty, MarketItem, MarketPager, PinChip, PriceGap, SortHeader, Spark, useTabMenu, type MarketJump, type MarketPin, type TabMenu } from "./MarketTableParts";

const AUTO_REFRESH_MS = 5 * 60_000; // the market changes slowly
const SEARCH_DELAY_MS = 250;
const VIEWS: { id: ExchangeBoardView; label: string }[] = [
  { id: "all", label: "All Items" },
  { id: "below", label: "Below Bot Price" },
  { id: "player", label: "Sold by Players" },
  { id: "bot", label: "Sold by Bots" }
];
const SORTS: { id: ExchangeBoardSort; label: string }[] = [{ id: "display_name", label: "Item" }, { id: "lowest_price", label: "Price" }, { id: "delta", label: "Player vs. Bot" }, { id: "total_stock", label: "Stock" }, { id: "listing_count", label: "Listings" }];
const COLUMNS = { "--sp-cols": "minmax(150px, 1.5fr) clamp(78px, 8vw, 100px) clamp(78px, 8vw, 100px) minmax(142px, 1fr) clamp(80px, 8vw, 96px) clamp(58px, 6vw, 70px)" } as CSSProperties;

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
  if (!row.grades.some((grade) => grade.player_price !== null)) return "No player listing";
  return row.grades.some((grade) => grade.bot_price !== null) ? "No shared grade" : "Bot does not sell this";
}

// The compared grade when there is one, otherwise the cheapest price of each side.
function pricesOf(row: ExchangeBoardRow) {
  const compared = row.delta === null ? undefined : row.grades.find((grade) => grade.quality === row.delta_quality);
  const lowest = (side: "player_price" | "bot_price") => { const prices = row.grades.map((grade) => grade[side]).filter((price): price is number => price !== null); return prices.length ? Math.min(...prices) : null; };
  return { player: compared?.player_price ?? lowest("player_price"), bot: compared?.bot_price ?? lowest("bot_price") };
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
  menu?: TabMenu;
};

export function ExchangeBoardTab({ active, refreshKey, jump, canEditBot, canConfigure, onError, confirmAction, onEditBotItem, onShowTransactions, onSellersChanged, menu }: Props) {
  const [query, setQuery] = useState<BoardQuery>(() => boardCache?.query ?? DEFAULT_QUERY);
  const [search, setSearch] = useState(query.q);
  const [board, setBoard] = useState<ExchangeBoardResponse | null>(() => boardCache?.board ?? null);
  const [loadedAt, setLoadedAt] = useState(() => boardCache?.loadedAt ?? "");
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<ExchangeBoardRow | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [trends, setTrends] = useState<{ days: number; trends: Record<string, [number, number][]> }>({ days: 30, trends: {} });
  const requestId = useRef(0);
  const openedJump = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const [origin, setOrigin] = useState<HTMLElement | null>(null);

  const change = (patch: Partial<BoardQuery>) => setQuery((current) => ({ ...current, page: 0, ...patch }));

  const load = useCallback(async (silent = false) => {
    const id = ++requestId.current;
    setLoading(true);
    if (!silent) onError("");
    try {
      const { pin, sort, direction, ...filters } = query;
      const result = await exchangeApi.board({ ...filters, templateId: pin?.id, sortColumn: sort, sortDirection: direction });
      if (requestId.current !== id) return true;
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
      return false;
    } finally {
      if (requestId.current === id) setLoading(false);
    }
    return true;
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

  // An extra: without recorded sales the column shows a dash.
  useEffect(() => {
    let current = true;
    exchangeApi.priceTrends().then((result) => { if (current) setTrends({ days: result.days, trends: result.trends || {} }); }).catch(() => undefined);
    return () => { current = false; };
  }, [refreshKey]);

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
    setOrigin(null);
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

  const returnFocus = useRef("");
  function closeDetails() {
    returnFocus.current = selected?.template_id || "";
    setSelected(null);
  }
  // The row is hidden until the details are gone, and a hidden button takes no focus.
  useEffect(() => {
    if (selected || !returnFocus.current) return;
    listRef.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(returnFocus.current)}"]`)?.focus({ preventScroll: true });
    returnFocus.current = "";
  }, [selected]);

  function openItem(row: ExchangeBoardRow, from: HTMLElement) {
    setOrigin(from);
    setSelected(row);
  }

  function moveBetweenItems(event: React.KeyboardEvent) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const names = [...listRef.current?.querySelectorAll<HTMLElement>("[data-item]") ?? []];
    const index = names.indexOf(event.target as HTMLElement);
    if (index < 0) return;
    event.preventDefault();
    names[Math.max(0, Math.min(names.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))].focus();
  }

  const choice = (label: string, checked: boolean, patch: Partial<BoardQuery>): MenuItem => ({ label, checked, run: () => change(patch) });
  const menuButton = useTabMenu(board ? [
    { label: "Refresh Prices", note: `Updated ${timeSince(loadedAt, now)}`, icon: RefreshCw, run: () => void load().then((ok) => { if (ok) toast("Prices Refreshed"); }) },
    "-", { heading: "Sort by" }, ...SORTS.map(({ id, label }): MenuItem => ({ label: `${label}${query.sort === id ? query.direction === "asc" ? " ↑" : " ↓" : ""}`, checked: query.sort === id, run: () => sortBy(id) })),
    ...(board.tiers.length > 1 || query.tier ? ["-" as const, { heading: "Tier" }, choice("All Tiers", !query.tier, { tier: "" }), ...board.tiers.map(({ value, count }) => choice(`${value ? `Tier ${value}` : "No Tier"} (${formatCount(count)})`, query.tier === String(value), { tier: String(value) }))] : []),
    ...(board.qualities.length > 1 || query.quality ? ["-" as const, { heading: "Grade" }, choice("All Grades", !query.quality, { quality: "" }), ...board.qualities.map(({ value, count }) => choice(`${gradeLabel(value)} (${formatCount(count)})`, query.quality === String(value), { quality: String(value) }))] : [])
  ] : [], menu);

  if (!board) {
    return loading
      ? <Skeleton kinds={["cards", "rows"]} label="Loading Market Board" />
      : <div className="sp-card"><MarketEmpty title="The Market Board Could Not Be Loaded" text="Check that the database is running, then try again." action={<button type="button" className="sp-btn" onClick={() => void load()}>Try Again</button>} /></div>;
  }
  if (board.capabilities?.exchange === false) {
    return <p className="action-help-note">{board.reason || "The Market Board is unsupported by the detected database schema."}</p>;
  }

  const hidden = [query.tier && (query.tier === "0" ? "No Tier" : `Tier ${query.tier}`), query.quality && gradeLabel(Number(query.quality))].filter(Boolean).join(", ");
  const filtered = Boolean(search || query.category || query.tier || query.quality || query.pin || query.view !== "all");
  const position = selected ? board.rows.findIndex((row) => row.template_id === selected.template_id) : -1;
  return <>
    {!query.pin && board.counts.below > 0 && <BestOffers refreshKey={loadedAt} onOpen={openItem} />}
    <section className="sp-card flush">
      <div className="sp-ex-tools"><Segments items={VIEWS} value={query.view} onChange={(view) => change({ view })} label="Listing Filter" />
        {query.pin && <PinChip pin={query.pin} onRemove={() => change({ pin: null })} />}
        {hidden && <button type="button" className="sp-ex-chip" onClick={() => change({ tier: "", quality: "" })} aria-label={`Remove Filter: ${hidden}`}>{hidden}<X size={13} aria-hidden="true" /></button>}
        <div className="sp-flex sp-push"><select aria-label="Category" value={query.category} onChange={(event) => change({ category: event.target.value })}>
          <option value="">All Categories</option>
          {board.categories.map(({ value, count }) => <option key={value} value={value}>{`${exchangeDisplayLabel(value, true)} (${formatCount(count)})`}</option>)}
        </select><SearchExpand value={search} onChange={setSearch} label="Search Items" />{menuButton}</div></div>
      {board.rows.length === 0
        ? filtered
          ? <MarketEmpty title="No Matching Items" text="Change the filter or search for something else." action={<button type="button" className="sp-btn sm" onClick={clearFilters}>Clear Filters</button>} />
          : <MarketEmpty title="No Listings Yet" text="Nothing is for sale on this exchange. Listings appear here as soon as players or the Market Bot sell something." />
        : <div className="sp-rows" ref={listRef} onKeyDown={moveBetweenItems}>
          <div className="sp-rows-head" style={COLUMNS}><SortHeader column="display_name" label="Item" sort={query.sort} direction={query.direction} onSort={sortBy} /><SortHeader column="lowest_price" label="Player Price" sort={query.sort} direction={query.direction} onSort={sortBy} className="right" /><span className="right">Bot Price</span>
            <SortHeader column="delta" label="Player vs. Bot" sort={query.sort} direction={query.direction} onSort={sortBy} /><span>{trends.days} Days</span><SortHeader column="total_stock" label="Stock" sort={query.sort} direction={query.direction} onSort={sortBy} className="right" /></div>
          {board.rows.map((row) => {
            const name = boardItemName(row), price = pricesOf(row), graded = row.grades.length > 1;
            return <div className="sp-row" style={COLUMNS} key={row.template_id} data-item={row.template_id} {...openable((from) => openItem(row, from), `Show Details for ${name}`)}>
              <MarketItem icon={row.icon} templateId={row.template_id} name={name} meta={[itemMeta(row.category, row.tier), graded && (row.delta === null ? `${row.grades.length} grades` : gradeLabel(row.delta_quality ?? 0))].filter(Boolean).join(" · ")} />
              <span className="right">{price.player === null ? <span className="sp-ex-none">None</span> : <span className="sp-ex-sol">{formatCount(price.player)}</span>}</span>
              <span className="right hide-s">{price.bot === null ? <span className="sp-ex-none">Off</span> : <span className="sp-ex-sol">{formatCount(price.bot)}</span>}</span>
              <div className="hide-s"><PriceGap delta={row.delta} missing={sellersOf(row)} /></div>
              <span className="hide-s"><Spark points={trends.trends[row.template_id]} days={trends.days} /></span>
              <span className="sp-num right hide-s muted" title={`${formatCount(row.listing_count)} listings`}>{formatCount(row.total_stock)}</span></div>;
          })}
          <MarketPager page={query.page} pageSize={query.pageSize} total={board.totalCount} unit={["item", "items"]} onPage={(page) => change({ page })} onPageSize={(pageSize) => change({ pageSize })} />
        </div>}
    </section>
    {selected && <ExchangeItemDetails key={selected.template_id} origin={origin} item={selected} name={boardItemName(selected)} refreshKey={loadedAt} canEditBot={canEditBot} canConfigure={canConfigure} onClose={closeDetails}
      onPrevious={position > 0 ? () => setSelected(board.rows[position - 1]) : undefined} onNext={position >= 0 && position + 1 < board.rows.length ? () => setSelected(board.rows[position + 1]) : undefined}
      onEditBotItem={onEditBotItem} onShowTransactions={onShowTransactions} onError={onError} confirmAction={confirmAction} onSellersChanged={onSellersChanged} />}
  </>;
}

const OFFER_COUNT = 4;

// The largest gaps on the whole board, not only on the page shown below.
function BestOffers({ refreshKey, onOpen }: { refreshKey: string; onOpen: (row: ExchangeBoardRow, from: HTMLElement) => void }) {
  const [offers, setOffers] = useState<ExchangeBoardRow[]>([]);
  useEffect(() => {
    let current = true;
    // An extra: the board below stays complete without it.
    exchangeApi.board({ q: "", view: "below", category: "", tier: "", quality: "", sortColumn: "delta", sortDirection: "asc", page: 0, pageSize: OFFER_COUNT })
      .then((result) => { if (current) setOffers((result.rows || []).filter((row) => row.delta !== null && row.delta < 0).slice(0, OFFER_COUNT)); }).catch(() => undefined);
    return () => { current = false; };
  }, [refreshKey]);
  if (!offers.length) return null;
  return <section className="sp-stack-s" aria-label="Best Offers Below Bot Price"><h2 className="sp-ex-title">Best Offers Below Bot Price</h2>
    <div className="sp-ex-deals">{offers.map((row) => <button type="button" className="sp-ex-deal" key={row.template_id} onClick={(event) => onOpen(row, event.currentTarget)}>
      <GamePicture src={row.icon || itemPictureUrl(row.template_id)} /><span><strong data-no-translate>{boardItemName(row)}</strong><small className="sp-num">{formatCount(pricesOf(row).player ?? row.lowest_price)} Solari</small></span><b className="sp-ok sp-num">{Math.round(-row.delta! * 100)}% below</b></button>)}</div>
  </section>;
}
