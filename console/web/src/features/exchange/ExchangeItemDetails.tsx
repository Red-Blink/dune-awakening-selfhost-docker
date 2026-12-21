import { useEffect, useState } from "react";
import { Bot, EyeOff, ReceiptText, X } from "lucide-react";
import { exchangeApi, type ExchangeBoardRow, type ExchangeListing, type ExchangeTransaction } from "../../api/exchange";
import { GamePicture } from "../../components/common/GamePicture";
import { exchangeDisplayLabel, itemMeta } from "./display";
import { errorText, formatCompact, formatCount, gradeLabel } from "./format";
import { PriceTrend } from "./PriceTrend";
import type { MarketPin } from "./MarketTableParts";

const TREND_HOURS = 720;
const TREND_LIMIT = 200;

type Loaded = { key: string; listings?: ExchangeListing[]; sales?: ExchangeTransaction[]; failed?: boolean };

export function ExchangeItemDetails({ item, name, refreshKey, canEditBot, canConfigure, onClose, onEditBotItem, onShowTransactions, onError, confirmAction, onSellersChanged }: {
  item: ExchangeBoardRow;
  name: string;
  refreshKey: string;
  canEditBot: boolean;
  canConfigure: boolean;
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
    exchangeApi.transactions({ templateId: item.template_id, quality: grade.quality, hours: TREND_HOURS, pageSize: TREND_LIMIT }).then((result) => keep({ sales: result.rows || [] })).catch(() => keep({ sales: [] }));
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

  return <aside className="market-details" aria-label="Item Details">
    <header>
      <GamePicture src={item.icon} />
      <div><h3 data-no-translate>{name}</h3><span className="market-item-meta">{itemMeta(item.category, item.tier)}</span></div>
      <button type="button" className="icon-action" aria-label="Close Details" onClick={onClose}><X size={18} /></button>
    </header>
    <div className="market-details-actions">
      {canEditBot && <button type="button" onClick={() => onEditBotItem(pin)}><Bot size={16} aria-hidden="true" />Edit Bot Price</button>}
      <button type="button" onClick={() => onShowTransactions(pin)}><ReceiptText size={16} aria-hidden="true" />View Transactions</button>
    </div>
    {item.grades.length > 1 && <div className="market-grade-tabs" role="group" aria-label="Grade">
      {item.grades.map((entry) => <button type="button" key={entry.quality} className={entry.quality === grade.quality ? "active" : ""} aria-pressed={entry.quality === grade.quality} onClick={() => setQuality(entry.quality)}>
        <span>{gradeLabel(entry.quality)}</span><small>{formatCompact(entry.lowest_price)}</small>
      </button>)}
    </div>}
    <dl className="market-details-prices">
      <div><dt>Best Player Price</dt><dd>{grade.player_price === null ? "—" : formatCount(grade.player_price)}</dd></div>
      <div><dt>Bot Price</dt><dd>{grade.bot_price === null ? "—" : formatCount(grade.bot_price)}</dd></div>
    </dl>
    <h4>Recorded Sales, Last 30 Days</h4>
    {current?.sales ? <PriceTrend sales={current.sales} hours={TREND_HOURS} limited={current.sales.length >= TREND_LIMIT} /> : <p className="muted">Loading sales…</p>}
    <h4>Listings</h4>
    {current?.failed ? <p className="muted">The listings could not be loaded. Use Refresh to try again.</p>
      : !current?.listings ? <p className="muted">Loading listings…</p>
        : current.listings.length === 0 ? <p className="muted">No active listings for this grade.</p>
          : <ul className="market-seller-list" aria-label="Listings">
            {current.listings.map((listing) => <li key={listing.order_id}>
              <div className="market-seller-heading">
                <span className="market-seller-name"><strong data-no-translate>{listing.owner_name}</strong> <span className={`exchange-owner-badge exchange-owner-${listing.owner_type}`}>{exchangeDisplayLabel(listing.owner_type)}</span></span>
                {canConfigure && listing.owner_type === "player" && listing.owner_id && <button type="button" className="market-icon-button" title="Hide Seller" aria-label={`Hide Seller ${listing.owner_name}`} onClick={() => void hideSeller(listing)}><EyeOff size={16} /></button>}
              </div>
              <dl className="market-seller-values">
                <div><dt>Price</dt><dd className="market-price">{formatCount(listing.price)}</dd></div>
                <div><dt>Quantity</dt><dd>{formatCount(listing.stock)}</dd></div>
              </dl>
            </li>)}
          </ul>}
    <p className="market-template"><span className="muted">Template ID</span> <code data-no-translate>{item.template_id}</code></p>
  </aside>;
}
