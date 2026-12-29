import { errorText } from "../../lib/display";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Download, Pause, Play, Plus, ShieldCheck, X } from "lucide-react";
import { ApiError } from "../../api/client";
import { instantBuybackApi, type InstantBuybackRow, type InstantBuybackView } from "../../api/instantBuyback";
import { marketBotApi, type MarketExchange } from "../../api/marketBot";
import type { MarketCatalogPickItem } from "../../api/marketBotItems";
import { ItemPickerDialog } from "./BotItemDialogs";
import { NumberField, Switch } from "./BotItemsTab";
import { PRICE_MAX, rowKey } from "./botItemDrafts";
import { exchangeDisplayLabel, exchangeName } from "./display";
import { formatCount, formatWhole, gradeLabel, timeSince } from "./format";
import { FloatingBar, Meter, Skeleton } from "../../spatial";
import { GamePicture } from "../../components/common/GamePicture";
import { itemPictureUrl } from "../players/researchRowPictures";
import { MarketEmpty, MarketItem, PriceStepper } from "./MarketTableParts";

const REFRESH_MS = 5_000;
const GRADES = [0, 1, 2, 3, 4, 5];
const LIMIT_MAX = 999_999_999_999;
const HOURLY_MAX = 10_000;
const EXPORT_DAYS = 30;
const COLUMNS = { "--sp-cols": "minmax(0, 1.4fr) 156px 90px 50px 32px" } as CSSProperties;
const HELP = "The bot buys whole listings at the asking price if the grade matches and the unit price is within your limit. Scheduled buyback skips these items. With Safety Backups on, enabling Instant Buyback creates one full database backup. Individual purchases never trigger backups.";

const PAUSE_TEXT = {
  operator: "Paused by an admin. Nothing is bought until you resume.",
  burst: "Paused automatically because the bot reached its hourly purchase limit. Check the prices and the purchases below before you resume.",
  mismatch: "Paused automatically because today's spending does not match the recorded purchases. Resuming continues with the higher amount.",
  restore: "Instant Buyback paused after a database restore. Review prices, spending limits and recorded purchases, then select Resume."
};

type Draft = Pick<InstantBuybackView, "enabled" | "exchangeId" | "dailyLimit" | "hourlyPurchases" | "items" | "revision">;

type Props = {
  onError: (text: string) => void;
  confirmAction: (message: string, options?: { title?: string; confirmLabel?: string; warning?: string }) => Promise<boolean>;
  canWrite: boolean;
  safetyBackups?: boolean;
  active: boolean;
  // Preselected while nothing is saved yet.
  defaultExchangeId?: string;
  onDirtyChange?: (dirty: boolean) => void;
};

const searchCatalog = ({ q }: { q: string }) => instantBuybackApi.catalog(q);

function listingCount(exchange: MarketExchange) {
  return `${formatCount(exchange.playerListings ?? 0)} Player Listing${exchange.playerListings === 1 ? "" : "s"}`;
}

function settingsOf({ enabled, exchangeId, dailyLimit, hourlyPurchases, items }: Omit<Draft, "revision">) {
  return { enabled, exchangeId, dailyLimit, hourlyPurchases, items: items.map(({ templateId, qualityLevel, price, enabled: on }) => ({ templateId, qualityLevel, price, enabled: on })) };
}

function PriceNote({ row }: { row: InstantBuybackRow }) {
  if (row.vendorOnly) return <small className="sp-bad">A vendor sells this only for Processed Ice or House Scrip, so it is never bought. You can allow it in the Market Bot settings.</small>;
  if (row.blocked) return <small className="sp-bad">This item cannot be traded on the Exchange, so it is never bought.</small>;
  if (row.vendorCap !== null && row.price > row.vendorCap) {
    return <small className="sp-bad">{`A vendor sells this for ${formatCount(row.vendorCap + 1)}. The bot pays ${formatCount(row.vendorCap)} at most.`}</small>;
  }
  if (row.botPrice !== null && row.price > row.botPrice) {
    return <small className="sp-bad">{`The bot sells this for ${formatCount(row.botPrice)}. Players could sell it back at a profit.`}</small>;
  }
  return null;
}

export function InstantBuybackTab({ onError, confirmAction, canWrite, safetyBackups = true, active, defaultExchangeId = "", onDirtyChange }: Props) {
  const [view, setView] = useState<InstantBuybackView | null>(null);
  // Null while nothing is being edited, so a refresh shows the saved settings.
  // It keeps the revision the edit started from, so a change made elsewhere in
  // the meantime is refused instead of overwritten.
  const [draft, setDraft] = useState<Draft | null>(null);
  const [exchanges, setExchanges] = useState<MarketExchange[]>([]);
  const [failed, setFailed] = useState(false);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  // A refresh that started before a save must not bring the old settings back.
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    try {
      const next = await instantBuybackApi.get();
      if (id !== request.current) return;
      setView(next);
      setFailed(false);
    } catch {
      if (id === request.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState !== "hidden") void load(); }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [active, load]);
  // The game adds an exchange when a player first uses it, so look again when one turns up.
  const elsewhereId = view?.elsewhere?.exchangeId ?? "";
  useEffect(() => { if (active) void marketBotApi.exchanges().then((result) => setExchanges(result.rows || [])).catch(() => undefined); }, [active, elsewhereId]);

  // Units per item bought since midnight UTC, the day the spending limit follows. Null until known.
  const [boughtToday, setBoughtToday] = useState<Map<string, bigint> | null>(null);
  const purchasesToday = view?.today?.purchases;
  useEffect(() => {
    if (!active || purchasesToday === undefined) return;
    if (!purchasesToday) { setBoughtToday(new Map()); return; }
    let current = true;
    void Promise.resolve(instantBuybackApi.purchases(1)).then((result) => {
      if (!current || !result) return;
      const today = new Date().toISOString().slice(0, 10), units = new Map<string, bigint>();
      for (const entry of result.rows) if (new Date(entry.at).toISOString().startsWith(today)) units.set(rowKey(entry), (units.get(rowKey(entry)) || 0n) + BigInt(entry.units));
      setBoughtToday(result.truncated ? null : units);
    }).catch(() => { if (current) setBoughtToday(null); });
    return () => { current = false; };
  }, [active, purchasesToday]);

  const dirty = Boolean(view && draft && JSON.stringify(settingsOf(draft)) !== JSON.stringify(settingsOf(view)));
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  if (!view) {
    return failed
      ? <MarketEmpty title="Instant Buyback Could Not Be Loaded" text="Your account may not have access to the Market Bot, or the server did not answer." action={<button type="button" onClick={() => void load()}>Try Again</button>} />
      : <Skeleton kinds={["rows"]} label="Loading Instant Buyback" />;
  }

  const current: Draft = draft && dirty ? draft : view;
  const exchangeId = current.exchangeId || defaultExchangeId;
  const restorePending = view.ledger === "restore-pending";
  const locked = !canWrite || saving;
  const savedPrices = new Map(view.items.map((row) => [rowKey(row), row.price]));
  const savedActive = new Map(view.items.filter((row) => row.enabled).map((row) => [rowKey(row), row.price]));

  function edit(patch: Partial<Draft>) {
    setDraft({ ...current, ...patch });
  }
  const editRow = (row: InstantBuybackRow, patch: Partial<InstantBuybackRow>) => edit({ items: current.items.map((item) => item === row ? { ...item, ...patch } : item) });
  const gradesOf = (templateId: string) => new Set(current.items.filter((item) => item.templateId === templateId).map((item) => item.qualityLevel));

  function add(item: MarketCatalogPickItem) {
    const used = gradesOf(item.itemId);
    const qualityLevel = GRADES.find((grade) => !used.has(grade));
    if (qualityLevel === undefined) return;
    edit({ items: [...current.items, { templateId: item.itemId, displayName: item.name, category: item.category, icon: item.image, qualityLevel, price: 1, enabled: true, blocked: false, vendorOnly: false, vendorCap: null, botPrice: null }] });
  }

  async function save() {
    const next = settingsOf({ ...current, exchangeId });
    if (next.enabled && !view!.enabled && !await confirmAction("The bot checks for eligible listings every second, including those already on the market. It records each purchase and respects your daily Solari limit and hourly purchase limit.", {
      title: "Turn On Instant Buyback",
      confirmLabel: "Turn On",
      warning: safetyBackups
        ? "With Safety Backups on, the Console takes one full database backup when you turn on Instant Buyback. Individual purchases never trigger backups. Schedule regular database backups to protect your progress."
        : "Safety Backups are off. Turning on Instant Buyback will not create a database backup. Individual purchases never trigger backups. Schedule regular database backups to protect your progress."
    })) return;
    // The usual way to buy by accident is a price typed too high while the bot runs.
    if (next.enabled && view!.enabled) {
      const raised = current.items.filter((row) => row.enabled && row.price > (savedActive.get(rowKey(row)) ?? 0)).length;
      if (raised && !await confirmAction("The bot will use the new prices within about a second, also for listings that are already on the market.", {
        title: "Raise Instant Buyback Prices",
        confirmLabel: "Save Prices",
        warning: `${formatCount(raised)} new or higher maximum price${raised === 1 ? "" : "s"}.`
      })) return;
    }
    setSaving(true);
    onError("");
    request.current += 1;
    try {
      const saved = await instantBuybackApi.save({ revision: current.revision, ...next });
      request.current += 1;
      setView(saved);
      setDraft(null);
    } catch (error) {
      onError(errorText(error));
      if (error instanceof ApiError && error.status === 409) void load();
    } finally {
      setSaving(false);
    }
  }

  // Pause and Resume leave the settings and an unsaved draft alone.
  async function toggle(run: () => Promise<InstantBuybackView>) {
    setSaving(true);
    onError("");
    request.current += 1;
    try {
      const next = await run();
      request.current += 1;
      setView(next);
    } catch (error) {
      onError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function exportPurchases() {
    onError("");
    try {
      const { rows, truncated } = await instantBuybackApi.purchases(EXPORT_DAYS);
      const lines = [["Bought At (UTC)", "Order ID", "Exchange ID", "Seller Actor ID", "Item ID", "Grade", "Units", "Price per Unit", "Maximum Price per Unit", "Total"],
        ...rows.map((entry) => [entry.at, entry.orderId, entry.exchangeId, entry.sellerActorId, entry.templateId, entry.qualityLevel, entry.units, entry.unitPrice, entry.maxUnitPrice, entry.total])];
      const url = URL.createObjectURL(new Blob([lines.map((line) => line.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "instant-buyback-purchases.csv";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (truncated) onError("The export holds the newest 10,000 purchases only.");
    } catch (error) {
      onError(errorText(error));
    }
  }

  const selectedExchange = exchanges.find((exchange) => exchange.exchangeId === exchangeId);
  const limitReached = view.enabled && view.today !== null && Number(view.today.spent) >= view.dailyLimit;
  const limitMissing = current.enabled && !current.dailyLimit;

  return <fieldset className="market-fieldset sp-ex" disabled={saving}>
    {!canWrite && <p className="action-help-note">You have read-only access to Instant Buyback.</p>}
    {failed && <p className="action-help-note">The current state could not be refreshed. <button type="button" onClick={() => void load()}>Retry</button></p>}
    {view.lastError && <p className="sp-note bad" role="alert">{`Last problem, ${timeSince(view.lastErrorAt, Date.now())}: ${view.lastError}`}</p>}
    {restorePending && <p className="sp-note bad" role="alert">Instant Buyback is blocked until the database restore finishes successfully. If it failed, correct the error and retry the restore.</p>}
    {view.enabled && view.ledger === "missing" && <p className="sp-note bad" role="alert">The spending record is missing, so nothing is bought. Set Instant Buyback to Off and select Save Changes. Then set it to On and save again to start a new record.</p>}
    {view.enabled && view.ledger === "unavailable" && <p className="sp-note bad" role="alert">The spending record cannot be read right now, so nothing is bought.</p>}
    {view.enabled && view.ledger === "ready" && view.paused && <p className="sp-note bad" role="alert">{PAUSE_TEXT[view.paused.reason] ?? PAUSE_TEXT.operator}</p>}
    {view.enabled && view.elsewhere && <p className="sp-note bad" role="alert">{`${formatCount(view.elsewhere.listings)} matching listing${view.elsewhere.listings === 1 ? " is" : "s are"} on ${exchangeName(exchanges.find((exchange) => exchange.exchangeId === view.elsewhere!.exchangeId) ?? { exchangeId: view.elsewhere.exchangeId })}. The bot buys only on the exchange selected here.`}</p>}
    <div className="sp-cols" style={{ "--sp-a": "1.7fr" } as CSSProperties}>
      <section className="sp-card flush"><div className="sp-card-head"><ShieldCheck size={18} aria-hidden="true" /><h2>Items to Buy</h2>{canWrite && <span className="sp-push"><button type="button" className="sp-btn sm" disabled={saving} onClick={() => setPicking(true)}><Plus size={16} aria-hidden="true" />Add Item</button></span>}</div>
        {current.items.length === 0 ? <MarketEmpty title="Nothing on the List" text="Add an item the bot should buy and set the most it pays for one unit." />
          : <div className="sp-rows"><div className="sp-rows-head" style={COLUMNS}><span>Item</span><span>Highest Price</span><span className="right">Bought Today</span><span>Buy</span><span /></div>
            {current.items.map((row, index) => {
              const used = gradesOf(row.templateId);
              const name = `${row.displayName} ${gradeLabel(row.qualityLevel)}`;
              return <div key={index} style={COLUMNS} className={`sp-row sp-ex-bot sp-ex-buy ${row.enabled && !row.blocked && current.enabled ? "" : "is-off"}`}>
                <MarketItem icon={row.icon} templateId={row.templateId} name={row.displayName} title={exchangeDisplayLabel(row.category, true)} meta={<><select className="sp-ex-quiet" aria-label={`Grade of ${row.displayName}`} value={row.qualityLevel} disabled={locked} onChange={(event) => editRow(row, { qualityLevel: Number(event.target.value), vendorCap: null, botPrice: null })}>
                  {GRADES.map((grade) => <option key={grade} value={grade} disabled={grade !== row.qualityLevel && used.has(grade)}>{gradeLabel(grade)}</option>)}
                </select>{row.botPrice !== null && ` · bot sells for ${formatCount(row.botPrice)}`}</>}><PriceNote row={row} /></MarketItem>
                <PriceStepper name={name} value={row.price} max={PRICE_MAX} disabled={locked} onStep={(price) => editRow(row, { price })}><NumberField label={`${name} Maximum Price`} value={row.price} max={PRICE_MAX} changed={savedPrices.get(rowKey(row)) !== row.price} disabled={locked} onCommit={(price) => editRow(row, { price })} /></PriceStepper>
                <span className="sp-num right muted hide-s">{boughtToday ? (boughtToday.get(rowKey(row)) || 0n).toLocaleString() : "–"}</span>
                <Switch label={`Buy ${name}`} state={row.enabled} disabled={locked || row.blocked && !row.enabled} onToggle={() => editRow(row, { enabled: !row.enabled })} />
                {canWrite ? <button type="button" disabled={saving} className="sp-btn ghost square sm" aria-label={`Remove ${name}`} title={`Remove ${name}`} onClick={() => edit({ items: current.items.filter((item) => item !== row) })}><X size={16} aria-hidden="true" /></button> : <span />}
              </div>;
            })}</div>}
      </section>
      <div className="sp-stack">
        <section className="sp-card sp-stack" aria-label="Instant Buyback Settings">
          <div className="sp-flex between sp-ex-nowrap"><div title={HELP}><h2>Instant Buyback</h2><p className="muted sp-small">Buys fair player offers seconds after they appear.</p></div><Switch label="Instant Buyback" state={current.enabled} disabled={locked || restorePending && !current.enabled} onToggle={() => edit({ enabled: !current.enabled })} /></div>
          <div className="sp-stack-s"><div className="sp-flex between"><span className="muted" title="Counts from midnight UTC">Spent Today</span><strong className={`sp-num ${limitReached ? "sp-bad" : ""}`}><span>{view.today ? formatWhole(view.today.spent) : "Unknown"}</span>{view.dailyLimit > 0 && ` of ${formatCount(view.dailyLimit)}`}</strong></div>
            {view.today && view.dailyLimit > 0 && <Meter value={Number(view.today.spent) / view.dailyLimit * 100} tone={limitReached ? "bad" : ""} label="Spent Today (UTC)" />}
            {view.today && (limitReached ? <small className="sp-bad">Daily limit reached</small> : view.today.purchases > 0 && <small className="muted">{`${formatCount(view.today.purchases)} purchase${view.today.purchases === 1 ? "" : "s"}, ${formatCount(view.today.lastHour)} in the last hour`}</small>)}</div>
          <label className="sp-field"><span>Daily Solari Limit</span><NumberField label="Daily Solari Limit" value={current.dailyLimit} max={LIMIT_MAX} changed={current.dailyLimit !== view.dailyLimit} disabled={locked} onCommit={(dailyLimit) => edit({ dailyLimit })} />{limitMissing && <small className="sp-bad">Required to turn on</small>}</label>
          <label className="sp-field"><span>Pause After Purchases per Hour</span><NumberField label="Pause After Purchases per Hour" value={current.hourlyPurchases} max={HOURLY_MAX} changed={current.hourlyPurchases !== view.hourlyPurchases} disabled={locked} onCommit={(hourlyPurchases) => edit({ hourlyPurchases })} /><small>Protects against sudden floods of offers.</small></label>
          <label className="sp-field"><span>Exchange</span><select value={exchangeId} disabled={locked} onChange={(event) => edit({ exchangeId: event.target.value })}>
            {!exchangeId && <option value="">Select an Exchange</option>}
            {exchangeId && !selectedExchange && <option value={exchangeId}>{exchangeName({ exchangeId })}</option>}
            {exchanges.map((exchange) => {
              const label = `${exchangeName(exchange)}: ${listingCount(exchange)}`;
              return <option key={exchange.exchangeId} value={exchange.exchangeId} aria-label={label}>{exchange === selectedExchange ? exchangeName(exchange) : label}</option>;
            })}
          </select>{selectedExchange && <small>{listingCount(selectedExchange)}</small>}</label>
          {canWrite && view.enabled && view.ledger === "ready" && (view.paused
            ? <button type="button" className="sp-btn" disabled={saving} onClick={() => void toggle(instantBuybackApi.resume)}><Play size={16} aria-hidden="true" />Resume</button>
            : <button type="button" className="sp-btn" disabled={saving} onClick={() => void toggle(instantBuybackApi.pause)}><Pause size={16} aria-hidden="true" />Pause Now</button>)}
        </section>
        <section className="sp-card sp-stack" aria-label="Recent Instant Purchases"><div className="sp-flex between"><h2>Recent Purchases</h2>{view.recent.length > 0 && <button type="button" className="sp-btn ghost square sm" aria-label="Export 30 Days" title="Export 30 Days as CSV" onClick={() => void exportPurchases()}><Download size={16} aria-hidden="true" /></button>}</div>
          {view.recent.length ? <div className="sp-stack sp-ex-recent">{view.recent.map((entry) => <div className="sp-cell" key={entry.orderId} title={`${formatWhole(entry.unitPrice)} each, ${new Date(entry.at).toLocaleString()}`}><GamePicture src={itemPictureUrl(entry.templateId)} /><div><strong>{formatWhole(entry.units)} × <span data-no-translate>{entry.displayName}</span></strong><small>{entry.qualityLevel > 0 && `${gradeLabel(entry.qualityLevel)} · `}{timeSince(entry.at, Date.now())}</small></div><span className="sp-push sp-ex-sol">{formatWhole(entry.total)}</span></div>)}</div>
            : <p className="muted">Nothing was bought yet.</p>}</section>
      </div>
    </div>
    {dirty && active && <FloatingBar className="market-board sp-ex"><div className="bot-items-unsaved-bar" role="status" aria-live="polite">
      <div className="bot-items-unsaved-copy"><strong>Unsaved Changes</strong><span>The bot keeps using the saved settings until you save.</span></div>
      <div className="database-pagination-controls">
        <button type="button" className="sp-btn ghost" disabled={saving} onClick={() => { setDraft(null); void load(); }}>Discard Changes</button>
        <button type="button" className="sp-btn primary" disabled={saving || current.enabled && (!exchangeId || restorePending) || limitMissing} onClick={() => void save()}>{saving ? "Saving…" : "Save Changes"}</button>
      </div>
    </div></FloatingBar>}
    {picking && <ItemPickerDialog title="Add Instant Buyback Item" note="Pick an item players can sell to the bot. Items the game keeps off the Exchange are not selectable." search={searchCatalog}
      onClose={() => setPicking(false)} onPick={add} taken={new Set(current.items.map((row) => row.templateId).filter((id) => gradesOf(id).size === GRADES.length))} />}
  </fieldset>;
}
