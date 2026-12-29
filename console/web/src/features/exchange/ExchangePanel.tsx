import { errorText } from "../../lib/display";
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { EyeOff, History, Package, RefreshCw, Settings, ShoppingCart, Store, Zap } from "lucide-react";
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
import { formatCount } from "./format";
import { confirmBuybackRun, confirmSeedRun, executeBuybackRun, executeSeedRun } from "./marketBotRuns";
import type { MarketJump, MarketPin, TabMenu } from "./MarketTableParts";
import { Actions, MenuButton, PageHead, PulseButton, toast, type MenuItem } from "../../spatial";
import { useFloatingFrame } from "../../skins/frame";
import "./spatial.css";

type ExchangePanelProps = {
  onError: (text: string) => void;
  // Guards the Market Bot's game-DB writes (seed/buyback runs). The board itself
  // is read-only.
  confirmAction: (message: string, options?: { title?: string; confirmLabel?: string; warning?: string; danger?: boolean; details?: { label: string; value: string; tone?: "accent" | "success" | "danger" }[] }) => Promise<boolean>;
  formatMutationResult: (result: unknown) => string;
};

const TABS: PageTab[] = [
  { id: "exchange", label: "Market Board", icon: Store, widgets: ["exchange.board"] },
  { id: "bot-items", label: "Bot Items", icon: Package, widgets: ["exchange.botItems"] },
  { id: "instant-buyback", label: "Instant Buyback", icon: Zap, widgets: ["exchange.instantBuyback"] },
  { id: "transactions", label: "Transactions", icon: History, widgets: ["exchange.transactions"] }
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

  // Without a restore point, or with drafts the run would leave out, the question is asked in full.
  const backups = botStatus?.settings?.safetyBackups !== false;
  const quickReseed = backups && !unsaved;

  async function runBot(kind: "buyback" | "seed", asked = false) {
    const confirmed = asked || (kind === "buyback"
      ? await confirmBuybackRun(confirmAction, backups)
      : await confirmSeedRun(confirmAction, backups, unsaved ? "Unsaved changes under Bot Items are not included." : undefined));
    if (!confirmed) return;
    setBusy(kind);
    onError("");
    try {
      const text = await (kind === "buyback" ? executeBuybackRun() : executeSeedRun());
      toast(kind === "buyback" ? "Buyback Finished" : "Market Reseeded", { text, ms: 12_000 });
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
  const canReseed = canManageBot && Boolean(botStatus?.seed.exchangeId);
  const menus = { board: useRef<MenuItem[]>([]), items: useRef<MenuItem[]>([]), sales: useRef<MenuItem[]>([]) };
  const tabMenu = tabs.shows("exchange.board") ? menus.board : tabs.shows("exchange.botItems") ? menus.items : tabs.shows("exchange.transactions") ? menus.sales : null;
  const floating = useFloatingFrame();
  const commands: (MenuItem | false | null)[] = [
    botStatus && { label: "Seller Filters", icon: EyeOff, run: () => setConfigOpen(true) },
    canManageBot && { label: busy === "buyback" ? "Buyback Running…" : "Run Buyback Now", icon: ShoppingCart, disabled: Boolean(busy) || !botStatus?.buyback.exchangeId, run: () => void runBot("buyback") }
  ];
  const reseedLabel = <><RefreshCw size={16} aria-hidden="true" />{busy === "seed" ? "Reseeding…" : "Reseed Market"}</>;
  const tabList = TABS.map((tab) => tab.id === "bot-items" && unsaved ? { ...tab, badge: `${formatCount(unsaved)} Unsaved` } : tab.id === "instant-buyback" && instantUnsaved ? { ...tab, badge: "Unsaved" } : tab);
  // Opened tabs stay mounted, so filters and unsaved Bot Items survive a switch.
  const pane = (id: string, widget: string, content: React.ReactNode) => (visited.has(id) || tabs.layoutEditMode) &&
    <div key={id} id={`exchange-panel-${id}`} role="tabpanel" aria-labelledby={`exchange-tab-${id}`} className="sp-stack" hidden={!tabs.shows(widget)}>{content}</div>;

  return (
    <section className="sp-stack market-board sp-ex">
      <PageHead title="Exchange" intro="What players trade, what the bot sells and how prices move.">
        <HeaderActions more={() => !floating ? commands : [...commands, botStatus && tabMenu?.current.length ? "-" : null,
          // The tab fills its part once it has loaded; the menu is read again when it opens.
          ...(tabMenu ? tabMenu.current.length ? tabMenu.current : [{ label: "Loading", busy: true, disabled: true }] : [])]}
          secondary={<>{!floating && tabMenu && <TabActions key={tabs.active} menu={tabMenu} />}{canReseed && (quickReseed
          ? <PulseButton ask="Reseed Now?" disabled={Boolean(busy)} title="Takes a safety backup, then replaces the bot's own listings. Player listings are never touched." onConfirm={() => void runBot("seed", true)}>{reseedLabel}</PulseButton>
          : <button type="button" className="sp-btn" disabled={Boolean(busy)} onClick={() => void runBot("seed")}>{reseedLabel}</button>)}</>}
          primary={botStatus ? <button type="button" className="sp-btn primary" onClick={() => setMarketBotOpen(true)}><Settings size={16} aria-hidden="true" />Bot Settings</button>
            : <button type="button" className="sp-btn" onClick={() => setConfigOpen(true)}><EyeOff size={16} aria-hidden="true" />Seller Filters</button>} />
      </PageHead>
      {!tabs.layoutEditMode && <div className="sp-flex between"><PageTabBar tabs={tabList} active={tabs.active} onSelect={selectTab} label="Market Board Sections" idPrefix="exchange-tab" panelId={`exchange-panel-${tabs.active}`} />
        {botStatus?.capabilities?.exchangeMarket && <MarketBotStrip status={botStatus} />}</div>}
      {pane("exchange", "exchange.board", <ExchangeBoardTab menu={menus.board} active={tabs.shows("exchange.board")} refreshKey={marketVersion} jump={boardJump} canEditBot={canEditBot} canConfigure={canConfigure} onError={onError} confirmAction={confirmAction}
        onEditBotItem={(item) => jumpTo("bot-items", setBotJump, item)} onShowTransactions={(item) => jumpTo("transactions", setSalesJump, item)} onSellersChanged={marketChanged} />)}
      {pane("bot-items", "exchange.botItems", <BotItemsTab active={tabs.shows("exchange.botItems")} menu={menus.items} onError={onError} canWrite={canEditBot} refreshKey={marketVersion} jump={botJump} onDirtyChange={setUnsaved}
        reseed={botStatus?.seed} onReseed={canEditBot && botStatus?.seed?.exchangeId ? () => void runBot("seed") : undefined} />)}
      {pane("instant-buyback", "exchange.instantBuyback", <InstantBuybackTab onError={onError} confirmAction={confirmAction} canWrite={canEditBot} active={tabs.shows("exchange.instantBuyback")}
        safetyBackups={botStatus?.settings?.safetyBackups !== false} defaultExchangeId={botStatus?.buyback?.exchangeId || botStatus?.seed?.exchangeId || ""} onDirtyChange={setInstantUnsaved} />)}
      {pane("transactions", "exchange.transactions", <ExchangeTransactionsTab menu={menus.sales} onError={onError} active={tabs.shows("exchange.transactions")} refreshKey={marketVersion} jump={salesJump} onOpenItem={(item) => jumpTo("exchange", setBoardJump, item)} />)}
      {configOpen && <ExchangeConfigOverlay canWrite={canConfigure} onClose={() => setConfigOpen(false)} onError={onError} onSaved={marketChanged} />}
      {marketBotOpen && botStatus && <MarketBotOverlay canWrite={canManageBot} onClose={() => { setMarketBotOpen(false); marketChanged(); void loadStatus(); }} onError={onError} confirmAction={confirmAction} />}
    </section>
  );
}

// In the floating frame the rare actions of the open tab share the page menu, so they are read when it opens.
function HeaderActions({ primary, secondary, more }: { primary: ReactNode; secondary: ReactNode; more: () => (MenuItem | false | null)[] }) {
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  const actions = <Actions primary={primary} secondary={secondary} more={more()} />;
  return useFloatingFrame() ? <div className="sp-ex-actions" onClickCapture={refresh}>{actions}</div> : actions;
}

// Read the current tab's controls when opening the menu, after its data and filters have loaded.
function TabActions({ menu }: { menu: TabMenu }) {
  const [items, setItems] = useState<MenuItem[]>([]);
  return <div className="sp-ex-actions" onClickCapture={() => setItems(menu.current)}>
    <MenuButton text="Sort and Filter" items={items.length ? items : [{ label: "Loading", busy: true, disabled: true }]} />
  </div>;
}
