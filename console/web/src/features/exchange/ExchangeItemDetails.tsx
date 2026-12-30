import { errorText } from "../../lib/display";
import { useEffect, useState, type CSSProperties } from "react";
import { ChevronLeft, ChevronRight, EyeOff, History, Pencil } from "lucide-react";
import { exchangeApi, type ExchangeBoardRow, type ExchangeListing, type ExchangeTransaction, type ExchangeTransactionsResponse } from "../../api/exchange";
import { GamePicture } from "../../components/common/GamePicture";
import { exchangeDisplayLabel, itemMeta } from "./display";
import { formatCompact, formatCount, formatWhole, gradeLabel } from "./format";
import { PriceTrend } from "./PriceTrend";
import { itemPictureUrl } from "../players/researchRowPictures";
import { Expand, Facts, Segments, Stat } from "../../spatial";
import { PriceGap, type MarketPin } from "./MarketTableParts";

const TREND_HOURS = 720;
const TREND_LIMIT = 200;

type Loaded = { key: string; listings?: ExchangeListing[]; sales?: ExchangeTransaction[]; summary?: ExchangeTransactionsResponse["summary"]; failed?: boolean };

export function ExchangeItemDetails({ item, name, refreshKey, canEditBot, canConfigure, origin, onPrevious, onNext, onClose, onEditBotItem, onShowTransactions, onError, confirmAction, onSellersChanged }: {
  item: ExchangeBoardRow;
  name: string;
  refreshKey: string;
  canEditBot: boolean;
  canConfigure: boolean;
  origin: HTMLElement | null;
  onPrevious?: () => void;
  onNext?: () => void;
  onClose: () => void;
  onEditBotItem: (item: MarketPin) => void;
  onShowTransactions: (item: MarketPin) => void;
  onError: (text: string) => void;
  confirmAction: (message: string, options?: { title?: string; confirmLabel?: string; warning?: string }) => Promise<boolean>;
  onSellersChanged: () => void;
}) {
  const cheapest = item.grades.reduce((best, grade) => grade.lowest_price < best.lowest_price ? grade : best, item.grades[0]);
  const [quality, setQuality] = useState(cheapest.quality);
  const grade = item.grades.find((entry) => entry.quality === quality) ?? cheapest;
  const key = `${item.template_id}:${grade.quality}`;
  const [loaded, setLoaded] = useState<Loaded>({ key: "" });
  const current = loaded.key === key ? loaded : null;
  const pin = { id: item.template_id, label: name };

  useEffect(() => {
    let cancelled = false;
    const keep = (patch: Partial<Loaded>) => { if (!cancelled) setLoaded((state) => ({ ...(state.key === key ? state : { key }), ...patch, key })); };
    exchangeApi.listings(item.template_id, grade.quality, "all").then((result) => keep({ listings: result.rows || [], failed: false })).catch(() => keep({ failed: true }));
    // Sales history is an extra; the listings stay usable without it.
    exchangeApi.transactions({ templateId: item.template_id, quality: grade.quality, hours: TREND_HOURS, pageSize: TREND_LIMIT }).then((result) => keep({ sales: result.rows || [], summary: result.summary })).catch(() => keep({ sales: [] }));
    return () => { cancelled = true; };
  }, [key, item.template_id, grade.quality, refreshKey]);

  async function hideSeller(listing: ExchangeListing) {
    const ownerId = listing.owner_id;
    if (!canConfigure || !ownerId) return;
    const confirmed = await confirmAction(`Hide every listing from ${listing.owner_name} on the Market Board? Only this Console is affected. No game data is changed, and you can undo it under Seller Filters.`, { title: "Hide Seller", confirmLabel: "Hide Seller" });
    if (!confirmed) return;
    try {
      const config = await exchangeApi.getConfig();
      await exchangeApi.saveConfig({ includeNpcBroker: config.includeNpcBroker, botOwnerIds: config.botOwnerIds, blacklistedOwnerIds: [...new Set([...config.blacklistedOwnerIds, ownerId])] });
      onSellersChanged();
    } catch (error) {
      onError(errorText(error));
    }
  }

  const sellers = current?.listings?.filter((listing) => listing.owner_type === "player").length;
  const delta = grade.player_price !== null && grade.bot_price ? grade.player_price / grade.bot_price - 1 : null;
  const botListings = current?.listings?.filter((listing) => listing.owner_type === "bot") || [];
  return <Expand inline origin={origin} label="Item Details" width={860} height={760} className="sp-ex sp-ex-detail" onClose={onClose} header={<div className="sp-cell"><GamePicture src={item.icon || itemPictureUrl(item.template_id)} /><div><h2 data-no-translate>{name}</h2><small>{itemMeta(item.category, item.tier)}</small></div></div>}>{(close) => <>
    {item.grades.length > 1 && <Segments items={item.grades.map((entry) => ({ id: String(entry.quality), label: gradeLabel(entry.quality), count: formatCompact(entry.lowest_price) }))} value={String(grade.quality)} onChange={(value) => setQuality(Number(value))} label="Grade" />}
    <div className="sp-ex-prices"><Stat label="Best Player Price" value={grade.player_price === null ? "None" : formatCount(grade.player_price)} note={grade.player_price === null ? "Nobody sells this" : sellers === undefined ? "…" : `${formatCount(sellers)} listing${sellers === 1 ? "" : "s"}`} />
      <div className="sp-stat"><span>Bot Price</span><strong>{grade.bot_price === null ? "Off" : formatCount(grade.bot_price)}</strong>{canEditBot && <button type="button" className="sp-btn sm" onClick={() => { close(); onEditBotItem(pin); }}><Pencil size={14} aria-hidden="true" />Edit Bot Price</button>}</div>
      <div className="sp-stat"><span>Player vs. Bot</span><div className="sp-ex-stat-gap"><PriceGap delta={delta} missing={grade.player_price === null ? "No player listing" : "Bot does not sell this"} /></div></div></div>
    {current?.sales ? <PriceTrend sales={current.sales} days={30} botPrice={grade.bot_price} limited={current.sales.length >= TREND_LIMIT} /> : <p className="muted sp-ex-chart-empty loading-dots" role="status">Loading Sales</p>}
    <div className="sp-ex-two"><section className="sp-stack-s"><h3>Listings</h3>
      {current?.failed ? <p className="muted">The listings could not be loaded. Refresh the prices to try again.</p> : !current?.listings ? <p className="muted loading-dots" role="status">Loading Listings</p> : !current.listings.length ? <p className="muted">No active listings.</p>
        : <div className="sp-rows">{current.listings.map((listing) => <div className="sp-row sp-ex-slim" style={LISTING_COLUMNS} key={listing.order_id}><span className="sp-ex-cut"><span data-no-translate>{listing.owner_name}</span>{listing.owner_type !== "player" && <small> {exchangeDisplayLabel(listing.owner_type)}</small>}</span><span className="sp-num muted right">{formatCount(listing.stock)} ×</span><span className="right sp-ex-sol">{formatCount(listing.price)}</span>
          {canConfigure && listing.owner_type === "player" && listing.owner_id ? <button type="button" className="sp-btn ghost square sm" title="Hide Seller" aria-label={`Hide Seller ${listing.owner_name}`} onClick={() => void hideSeller(listing)}><EyeOff size={16} aria-hidden="true" /></button> : <span />}</div>)}</div>}</section>
      <section className="sp-stack-s"><h3>Last 30 Days</h3><Facts items={[["Units Sold", current?.summary ? formatWhole(current.summary.units) : "…"], ["Recorded Value", current?.summary ? formatWhole(current.summary.solari) : "…"], ["Bot Listings", current?.listings ? botListings.length ? `${formatCount(botListings.length)}, ${formatCount(botListings.reduce((sum, listing) => sum + listing.stock, 0))} units` : "None" : "…"], ["Template ID", <span className="sp-mono" data-no-translate key="id">{item.template_id}</span>]]} />
        <button type="button" className="sp-btn" onClick={() => { close(); onShowTransactions(pin); }}><History size={16} aria-hidden="true" />View Transactions</button></section></div>
    {(onPrevious || onNext) && <div className="sp-flex between"><button type="button" className="sp-btn ghost sm" aria-label="Previous" disabled={!onPrevious} onClick={onPrevious}><ChevronLeft size={16} aria-hidden="true" />Previous Item</button><button type="button" className="sp-btn ghost sm" aria-label="Next" disabled={!onNext} onClick={onNext}>Next Item<ChevronRight size={16} aria-hidden="true" /></button></div>}
  </>}</Expand>;
}

const LISTING_COLUMNS = { "--sp-cols": "minmax(0, 1fr) 70px 80px 32px" } as CSSProperties;
