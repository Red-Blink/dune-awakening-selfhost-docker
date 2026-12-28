import { useCallback, useEffect, useState } from "react";
import { Bot, ReceiptText, Settings, Store, UserRoundX, Zap } from "lucide-react";
import { exchangeApi } from "../../api/exchange";
import { marketBotApi, type MarketBotStatus } from "../../api/marketBot";
import { PageTabBar, usePageTabs, type PageTab } from "../../components/common/PageTabs";
import { BotItemsTab } from "./BotItemsTab";
import { ExchangeBoardTab } from "./ExchangeBoardTab";
import { ExchangeConfigOverlay } from "./ExchangeConfigOverlay";
import { InstantBuybackTab } from "./InstantBuybackTab";
import { ExchangeTransactionsTab } from "./ExchangeTransactionsTab";
import { MarketBotOverlay } from "./MarketBotOverlay";
import { MarketBotStrip } from "./MarketBotStrip";
import { errorText, formatCount } from "./format";
import { confirmBuybackRun, confirmSeedRun, executeBuybackRun, executeSeedRun } from "./marketBotRuns";
import type { MarketJump, MarketPin } from "./MarketTableParts";

type ExchangePanelProps = {
  onError: (text: string) => void;
  // Guards the Market Bot's game-DB writes (seed/buyback runs). The board itself
  // is read-only.
  confirmAction: (message: string, options?: { title?: string; confirmLabel?: string; warning?: string; danger?: boolean; details?: { label: string; value: string; tone?: "accent" | "success" | "danger" }[] }) => Promise<boolean>;
  formatMutationResult: (result: unknown) => string;
};

const TABS: PageTab[] = [
  { id: "exchange", label: "Exchange", icon: Store, widgets: ["exchange.board"] },
  { id: "bot-items", label: "Bot Items", icon: Bot, widgets: ["exchange.botItems"] },
  { id: "instant-buyback", label: "Instant Buyback", icon: Zap, widgets: ["exchange.instantBuyback"] },
  { id: "transactions", label: "Transactions", icon: ReceiptText, widgets: ["exchange.transactions"] }
];
const STATUS_REFRESH_MS = 60_000;

export function ExchangePanel({ onError, confirmAction }: ExchangePanelProps) {
  const tabs = usePageTabs("arrakis.exchangeTab", TABS);
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set([tabs.active]));
  const [configOpen, setConfigOpen] = useState(false);
  const [canConfigure, setCanConfigure] = useState(false);
  const [marketBotOpen, setMarketBotOpen] = useState(false);
  // Null until the status endpoint answers, so viewers without the
  // exchange:market action never see a control they cannot use. A later failed
  // request keeps the last known status.
  const [botStatus, setBotStatus] = useState<MarketBotStatus | null>(null);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [unsaved, setUnsaved] = useState(0);
  const [instantUnsaved, setInstantUnsaved] = useState(false);
  const [marketVersion, setMarketVersion] = useState(0);
  const [boardJump, setBoardJump] = useState<MarketJump>(null);
  const [botJump, setBotJump] = useState<MarketJump>(null);
  const [salesJump, setSalesJump] = useState<MarketJump>(null);

  const loadStatus = useCallback(() => {
    void exchangeApi.getConfig().then((config) => setCanConfigure(config.canConfigure === true)).catch(() => undefined);
    return marketBotApi.status().then(setBotStatus).catch(() => undefined);
  }, []);
  useEffect(() => {
    void loadStatus();
    const timer = window.setInterval(() => { if (document.visibilityState !== "hidden") void loadStatus(); }, STATUS_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [loadStatus]);

  function selectTab(id: string) {
    setVisited((current) => new Set(current).add(id));
    tabs.select(id);
  }
  function jumpTo(tab: string, set: typeof setBoardJump, item: MarketPin) {
    set((current) => ({ item, request: (current?.request ?? 0) + 1 }));
    selectTab(tab);
  }
  const marketChanged = () => setMarketVersion((version) => version + 1);

  async function runBot(kind: "buyback" | "seed") {
    const backups = botStatus?.settings?.safetyBackups !== false;
    const confirmed = kind === "buyback"
      ? await confirmBuybackRun(confirmAction, backups)
      : await confirmSeedRun(confirmAction, backups, unsaved ? "Unsaved changes under Bot Items are not included." : undefined);
    if (!confirmed) return;
    setBusy(kind);
    setNotice("");
    onError("");
    try {
      setNotice(await (kind === "buyback" ? executeBuybackRun() : executeSeedRun()));
      marketChanged();
    } catch (error) {
      onError(errorText(error));
    } finally {
      setBusy("");
      void loadStatus();
    }
  }

  const canManageBot = botStatus?.canWrite === true;
  const canEditBot = canManageBot && botStatus?.capabilities.exchangeMarket === true;
  const tabList = TABS.map((tab) => tab.id === "bot-items" && unsaved ? { ...tab, badge: `${formatCount(unsaved)} Unsaved` } : tab.id === "instant-buyback" && instantUnsaved ? { ...tab, badge: "Unsaved" } : tab);
  // Opened tabs stay mounted, so filters and unsaved Bot Items survive a switch.
  const pane = (id: string, widget: string, content: React.ReactNode) => (visited.has(id) || tabs.layoutEditMode) &&
    <div key={id} id={`exchange-panel-${id}`} role="tabpanel" aria-labelledby={`exchange-tab-${id}`} hidden={!tabs.shows(widget)}>{content}</div>;

  return (
    <section className="panel market-board">
      <div className="panel-title">
        <h2>Market Board</h2>
        <div className="action-row">
          <button type="button" onClick={() => setConfigOpen(true)}><UserRoundX size={16} aria-hidden="true" />Seller Filters</button>
          {botStatus && <button type="button" onClick={() => setMarketBotOpen(true)}><Settings size={16} aria-hidden="true" />Market Bot Settings</button>}
        </div>
      </div>
      {botStatus?.capabilities?.exchangeMarket && <MarketBotStrip status={botStatus} busy={busy} canWrite={canManageBot} onRunBuyback={() => void runBot("buyback")} onRunSeed={() => void runBot("seed")} />}
      {notice && <p className="market-bot-notice" role="status">{notice}</p>}
      {!tabs.layoutEditMode && <PageTabBar tabs={tabList} active={tabs.active} onSelect={selectTab} label="Market Board Sections" idPrefix="exchange-tab" panelId={`exchange-panel-${tabs.active}`} />}
      {pane("exchange", "exchange.board", <ExchangeBoardTab active={tabs.shows("exchange.board")} refreshKey={marketVersion} jump={boardJump} canEditBot={canEditBot} canConfigure={canConfigure} onError={onError} confirmAction={confirmAction}
        onEditBotItem={(item) => jumpTo("bot-items", setBotJump, item)} onShowTransactions={(item) => jumpTo("transactions", setSalesJump, item)} onSellersChanged={marketChanged} />)}
      {pane("bot-items", "exchange.botItems", <BotItemsTab onError={onError} canWrite={canEditBot} refreshKey={marketVersion} jump={botJump} onDirtyChange={setUnsaved}
        reseed={botStatus?.seed} onReseed={canEditBot && botStatus?.seed?.exchangeId ? () => void runBot("seed") : undefined} />)}
      {pane("instant-buyback", "exchange.instantBuyback", <InstantBuybackTab onError={onError} confirmAction={confirmAction} canWrite={canEditBot} active={tabs.shows("exchange.instantBuyback")}
        safetyBackups={botStatus?.settings?.safetyBackups !== false} defaultExchangeId={botStatus?.buyback?.exchangeId || botStatus?.seed?.exchangeId || ""} onDirtyChange={setInstantUnsaved} />)}
      {pane("transactions", "exchange.transactions", <ExchangeTransactionsTab onError={onError} active={tabs.shows("exchange.transactions")} refreshKey={marketVersion} jump={salesJump} onOpenItem={(item) => jumpTo("exchange", setBoardJump, item)} />)}
      {configOpen && <ExchangeConfigOverlay canWrite={canConfigure} onClose={() => setConfigOpen(false)} onError={onError} onSaved={marketChanged} />}
      {marketBotOpen && botStatus && <MarketBotOverlay canWrite={canManageBot} onClose={() => { setMarketBotOpen(false); marketChanged(); void loadStatus(); }} onError={onError} confirmAction={confirmAction} />}
    </section>
  );
}
