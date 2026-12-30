import { errorText } from "../../lib/display";
import { useEffect, useRef, useState } from "react";
import { Download, Search, Upload } from "lucide-react";
import {
  MARKET_BOT_DISABLE_BACKUPS_PHRASE,
  marketBotApi,
  type MarketAugmentPricing,
  type MarketBotStatus,
  type MarketBuybackLogBatch,
  type MarketCategoryMultipliers,
  type CommodityStackGroup,
  type CommodityStackItem,
  type MarketExchange,
  type MarketPriceBasis,
  type MarketProbeResult,
  type MarketContentPack,
  type MarketSeedPlanInfo
} from "../../api/marketBot";
import { InfoTooltip } from "../../components/common/DisplayPrimitives";
import { invalidSeedPlanCsvMessage } from "./seedPlanCsvGuard";
import { Dialog, Facts, Segments, Setting } from "../../spatial";
import { downloadBlob } from "./downloadBlob";
import { exchangeName } from "./display";
import { confirmBuybackRun, confirmSeedRun, executeBuybackRun, executeSeedRun, skippedSuffix } from "./marketBotRuns";
// Console-managed NPC market bot (EDA Exchange Bot engine, first-class):
// seed the CHOAM exchange with NPC sell listings from the active named seed
// plan, and buy back player listings priced at or below a percentage of a
// reference price. Schedules run inside the console API process (no page needs
// to stay open). Instant Buyback has its own activation-only backup policy.

type MarketBotOverlayProps = {
  canWrite?: boolean;
  onClose: () => void;
  onError: (text: string) => void;
  confirmAction: (message: string, options?: { title?: string; confirmLabel?: string; warning?: string; danger?: boolean }) => Promise<boolean>;
};

// Per-category price multipliers (1-5x) layered on top of the base price
// multiplier. Rendered identically in the buyback and reseed sections; the
// aria labels are prefixed with the section so both stay addressable.
const CATEGORY_MULTIPLIER_FIELDS: Array<{ key: keyof MarketCategoryMultipliers; label: string }> = [
  { key: "augmentMultiplier", label: "Augment Multiplier" },
  { key: "rankedArmorMultiplier", label: "Ranked Armor Multiplier" },
  { key: "rankedWeaponMultiplier", label: "Ranked Weapon Multiplier" }
];

function defaultCategoryMultipliers(): MarketCategoryMultipliers {
  return { augmentMultiplier: 1, rankedArmorMultiplier: 1, rankedWeaponMultiplier: 1 };
}

function categoryMultipliersFrom(schedule: Partial<MarketCategoryMultipliers>): MarketCategoryMultipliers {
  return {
    augmentMultiplier: schedule.augmentMultiplier ?? 1,
    rankedArmorMultiplier: schedule.rankedArmorMultiplier ?? 1,
    rankedWeaponMultiplier: schedule.rankedWeaponMultiplier ?? 1
  };
}

const COMMODITY_STACK_MIN = 1;
const COMMODITY_STACK_MAX = 20;
const COMMODITY_STACK_DEFAULT = 2;

function commodityStacksFrom(saved: Record<string, number> | undefined, catalog: CommodityStackItem[]): Record<string, number> {
  const next: Record<string, number> = {};
  for (const item of catalog) {
    const value = saved?.[item.templateId];
    next[item.templateId] = Number.isInteger(value) ? Number(value) : COMMODITY_STACK_DEFAULT;
  }
  return next;
}

function catalogGroups(catalog: CommodityStackItem[], groups: CommodityStackGroup[]): CommodityStackGroup[] {
  if (groups.length) {
    return groups.filter((group) => catalog.some((item) => item.group === group.id));
  }
  const seen = new Set<string>();
  const derived: CommodityStackGroup[] = [];
  for (const item of catalog) {
    if (seen.has(item.group)) continue;
    seen.add(item.group);
    derived.push({ id: item.group, label: item.group });
  }
  return derived;
}

type CommodityStackInputsProps = {
  catalog: CommodityStackItem[];
  groups: CommodityStackGroup[];
  values: Record<string, number>;
  onChange: (next: Record<string, number>) => void;
};

function CommodityStackInputs({ catalog, groups, values, onChange }: CommodityStackInputsProps) {
  if (!catalog.length) return null;
  return (
    <div className="market-bot-commodity-stacks">
      {catalogGroups(catalog, groups).map((group) => (
        <div key={group.id} className="market-bot-commodity-group">
          <strong>{group.label}</strong>
          <div className="market-bot-commodity-grid">
            {catalog.filter((item) => item.group === group.id).map((item) => {
              const stacks = values[item.templateId] ?? COMMODITY_STACK_DEFAULT;
              const units = stacks * item.stackSize;
              return (
                <label key={item.templateId}>{item.label}
                  <input
                    aria-label={`${item.label} Stacks`}
                    type="number"
                    min={COMMODITY_STACK_MIN}
                    max={COMMODITY_STACK_MAX}
                    value={stacks}
                    onChange={(event) => onChange({ ...values, [item.templateId]: Number(event.target.value) })}
                  />
                  <span className="stack-hint">{stacks} × {item.stackSize.toLocaleString()} = {units.toLocaleString()} units</span>
                </label>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

type CategoryMultiplierInputsProps = {
  section: "Buyback" | "Seed";
  values: MarketCategoryMultipliers;
  onChange: (next: MarketCategoryMultipliers) => void;
};

function CategoryMultiplierInputs({ section, values, onChange }: CategoryMultiplierInputsProps) {
  return (
    <>
      {CATEGORY_MULTIPLIER_FIELDS.map(({ key, label }) => (
        <label key={key}>{label}
          <input
            aria-label={`${section} ${label}`}
            type="number"
            min={1}
            max={5}
            step={0.5}
            value={values[key]}
            onChange={(event) => onChange({ ...values, [key]: Number(event.target.value) })}
          />
        </label>
      ))}
    </>
  );
}

function exchangeLabel(exchange: MarketExchange) {
  const parts = [
    exchangeName(exchange),
    `${exchange.accessPoints} Access Point${exchange.accessPoints === 1 ? "" : "s"}`,
    `${exchange.botOrders} Bot / ${exchange.playerOrders} Player Orders`
  ];
  return parts.join(" — ");
}

function runSummary(schedule: { lastRunAt: string; lastRunStatus: string; lastRunDetail: string; nextRunAt: string; enabled: boolean }) {
  const parts: string[] = [];
  if (schedule.enabled && schedule.nextRunAt) parts.push(`Next run ${new Date(schedule.nextRunAt).toLocaleString()}`);
  if (schedule.lastRunAt) parts.push(`Last run ${new Date(schedule.lastRunAt).toLocaleString()}${schedule.lastRunStatus ? ` (${schedule.lastRunStatus})` : ""}${schedule.lastRunDetail ? `: ${schedule.lastRunDetail}` : ""}`);
  return parts.length ? parts.join(" | ") : "No runs yet.";
}

function planOptionLabel(plan: MarketSeedPlanInfo) {
  const count = plan.rows ? ` · ${plan.rows.toLocaleString()} rows` : "";
  return `${plan.name}${plan.active ? " (active)" : ""}${count}`;
}

function buybackOverrides(exchangeId: string, priceMultiplier: number, category: MarketCategoryMultipliers, buybackPercent: number, buybackPriceBasis: MarketPriceBasis, maxBuys: number) {
  return {
    ...(exchangeId ? { exchangeId } : {}),
    priceMultiplier,
    ...category,
    buybackPercent,
    buybackPriceBasis,
    maxBuys
  };
}

function logExchangeLabel(batch: MarketBuybackLogBatch) {
  return batch.exchangeId ? `Exchange ${batch.exchangeId}` : "Exchange unknown";
}

function formatLogTime(value: string) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString() : value;
}

function BuybackSweepLog({
  batches,
  busy,
  canWrite,
  onRefresh,
  onClear
}: {
  batches: MarketBuybackLogBatch[];
  busy: string;
  canWrite: boolean;
  onRefresh: () => void;
  onClear: () => void;
}) {
  const latest = batches[0];
  return (
    <details className="sp-more market-bot-log-section" open={batches.length > 0 && busy === "refresh-log" || undefined}><summary>Sweep Log{batches.length > 0 && ` (${batches.length})`}</summary><div className="sp-stack">
      <div className="sp-flex"><strong>Buyback Sweep Log</strong><InfoTooltip portal id="market-bot-log-help" label="About Buyback Sweep Log">{"Write sweeps record purchases and eligible leftovers. Dry-run refreshes classify listings without buying anything or taking a backup. Results are capped at 1,000 rows, with up to 20 batches retained for five days. Codes: 0x0 bought or eligible; 0x1 price too high; 0x2 no reference price; 0x3 invalid price; 0x4 invalid stack; 0x5 sweep limit; 0x6 listing was locked by another sweep."}</InfoTooltip></div>
      <div className="sp-flex">
        <button type="button" className="sp-btn sm" onClick={onRefresh} disabled={!canWrite || Boolean(busy)}>{busy === "refresh-log" ? "Refreshing…" : "Refresh Log (Dry-Run)"}</button>
        <button type="button" className="sp-btn sm" onClick={onClear} disabled={!canWrite || Boolean(busy) || !batches.length}>{busy === "clear-log" ? "Clearing…" : "Clear Log"}</button>
      </div>
      <p className="muted" role="status">
        {batches.length
          ? `${batches.length} log batch(es) stored. Latest: ${latest.source} on ${logExchangeLabel(latest)} at ${formatLogTime(latest.at)} — ${latest.summary || `${latest.entries?.length || 0} listings`}.`
          : "No buyback sweep attempts logged yet."}
      </p>
      <div className="market-bot-log" aria-label="Buyback Sweep Log">
        {!batches.length && <p className="muted market-bot-log-empty">Run a buyback sweep or Refresh log (dry-run) to classify player sell listings.</p>}
        {batches.map((batch, index) => (
          <div className="market-bot-log-batch" key={`${batch.at}-${batch.exchangeId}-${index}`}>
            <h4>{batch.source} <span className="badge">{logExchangeLabel(batch)}</span> <span className="muted">{formatLogTime(batch.at)}</span></h4>
            <p className="muted">{batch.summary}{batch.note ? ` — ${batch.note}` : ""}</p>
            <table>
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Result</th>
                  <th>Item</th>
                  <th>Grade</th>
                  <th>Ask / Unit</th>
                  <th>Stack</th>
                  <th>Cap</th>
                  <th>Order</th>
                  <th>Info</th>
                </tr>
              </thead>
              <tbody>
                {(batch.entries || []).length ? batch.entries.map((entry) => (
                  <tr key={`${entry.orderId}-${entry.resultHex}`} className={entry.resultCode === 0 ? "ok" : "skip"}>
                    <td><code>{entry.resultHex}</code></td>
                    <td>{entry.resultLabel}</td>
                    <td>{entry.displayName || entry.templateId}</td>
                    <td>{entry.qualityLevel}</td>
                    <td>{entry.itemPrice}</td>
                    <td>{entry.stackSize}</td>
                    <td>{entry.maxUnitPrice || "—"}</td>
                    <td>{entry.orderId}</td>
                    <td><details className="market-bot-row-info"><summary aria-label={`Details for Order ${entry.orderId}`}>i</summary><span>{entry.detail || "No additional detail was recorded."}</span></details></td>
                  </tr>
                )) : (
                  <tr><td colSpan={9} className="muted">No player sell listings on this exchange.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </div></details>
  );
}

export function MarketBotOverlay({ onClose, onError, confirmAction, canWrite = true }: MarketBotOverlayProps) {
  const [activeTab, setActiveTab] = useState<"schedule" | "pricing" | "buyback" | "content">("schedule");
  const [status, setStatus] = useState<MarketBotStatus | null>(null);
  const [exchanges, setExchanges] = useState<MarketExchange[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [probeResult, setProbeResult] = useState<MarketProbeResult | null>(null);
  const [logBatches, setLogBatches] = useState<MarketBuybackLogBatch[]>([]);

  const [exchangeId, setExchangeId] = useState("");
  const [buybackEnabled, setBuybackEnabled] = useState(false);
  const [buybackInterval, setBuybackInterval] = useState(30);
  const [buybackMultiplier, setBuybackMultiplier] = useState(5);
  const [buybackCategoryMultipliers, setBuybackCategoryMultipliers] = useState(defaultCategoryMultipliers);
  const [buybackPercent, setBuybackPercent] = useState(60);
  const [buybackBasis, setBuybackBasis] = useState<MarketPriceBasis>("seeded");
  const [maxBuys, setMaxBuys] = useState(500);
  const [seedEnabled, setSeedEnabled] = useState(false);
  const [seedInterval, setSeedInterval] = useState(15);
  const [seedMultiplier, setSeedMultiplier] = useState(5);
  const [seedCategoryMultipliers, setSeedCategoryMultipliers] = useState(defaultCategoryMultipliers);
  const [augmentPricing, setAugmentPricing] = useState<MarketAugmentPricing>("discounted");
  const [commodityCatalog, setCommodityCatalog] = useState<CommodityStackItem[]>([]);
  const [commodityGroups, setCommodityGroups] = useState<CommodityStackGroup[]>([]);
  const [commodityStacks, setCommodityStacks] = useState<Record<string, number>>({});
  const [selectedPlanId, setSelectedPlanId] = useState("bundled");
  const [planNameDraft, setPlanNameDraft] = useState("");
  const csvInputRef = useRef<HTMLInputElement>(null);
  // What the server holds, to know which schedule has to be saved.
  const buybackForm = JSON.stringify([exchangeId, buybackEnabled, buybackInterval, buybackMultiplier, buybackCategoryMultipliers, buybackPercent, buybackBasis, maxBuys]);
  const seedForm = JSON.stringify([exchangeId, seedEnabled, seedInterval, seedMultiplier, seedCategoryMultipliers, augmentPricing, commodityStacks]);
  const [savedForms, setSavedForms] = useState({ buyback: "", seed: "" });
  useEffect(() => { if (!loading) setSavedForms({ buyback: buybackForm, seed: seedForm }); }, [loading]);
  const buybackDirty = !loading && savedForms.buyback !== "" && savedForms.buyback !== buybackForm;
  const seedDirty = !loading && savedForms.seed !== "" && savedForms.seed !== seedForm;

  function applyStatus(next: MarketBotStatus, options: { populateForm?: boolean } = {}) {
    setStatus(next);
    const catalog = next.commodityStackCatalog || [];
    const groups = next.commodityStackGroups || [];
    setCommodityCatalog(catalog);
    setCommodityGroups(groups);
    if (options.populateForm) {
      setBuybackEnabled(Boolean(next.buyback.enabled));
      setBuybackInterval(next.buyback.intervalMinutes);
      setBuybackMultiplier(next.buyback.priceMultiplier);
      setBuybackCategoryMultipliers(categoryMultipliersFrom(next.buyback));
      setBuybackPercent(next.buyback.buybackPercent);
      setBuybackBasis(next.buyback.buybackPriceBasis || "seeded");
      setMaxBuys(next.buyback.maxBuys);
      setSeedEnabled(Boolean(next.seed.enabled));
      setSeedInterval(next.seed.intervalMinutes);
      setSeedMultiplier(next.seed.priceMultiplier);
      setSeedCategoryMultipliers(categoryMultipliersFrom(next.seed));
      setAugmentPricing(next.seed.augmentPricing === "original" ? "original" : "discounted");
      setCommodityStacks(commodityStacksFrom(next.seed.commodityStacks, catalog));
      setExchangeId((current) => current || next.buyback.exchangeId || next.seed.exchangeId || "");
      const activeId = next.plans?.activePlanId || next.plan.id || "bundled";
      setSelectedPlanId(activeId);
      const activePlan = next.plans?.items?.find((plan) => plan.id === activeId);
      setPlanNameDraft(activePlan?.source === "custom" ? activePlan.name : "");
    } else {
      const plans = next.plans?.items || [];
      setSelectedPlanId((current) => (current && plans.some((plan) => plan.id === current) ? current : (next.plans?.activePlanId || next.plan.id || "bundled")));
    }
  }

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      marketBotApi.status(),
      marketBotApi.exchanges(),
      marketBotApi.buybackLog().catch(() => ({ batches: [] as MarketBuybackLogBatch[] }))
    ])
      .then(([nextStatus, exchangeList, log]) => {
        if (cancelled) return;
        applyStatus(nextStatus, { populateForm: true });
        setExchanges(exchangeList.rows || []);
        setExchangeId((current) => current || exchangeList.rows?.[0]?.exchangeId || "");
        setLogBatches(log.batches || []);
        setLoading(false);
      })
      .catch((error) => {
        if (cancelled) return;
        onError(errorText(error));
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [onError]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setInterval(() => {
      void marketBotApi.buybackLog()
        .then((log) => {
          if (!cancelled) setLogBatches(log.batches || []);
        })
        .catch(() => { /* keep the last successful log view */ });
    }, 15000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  async function refreshStatus() {
    try {
      applyStatus(await marketBotApi.status());
    } catch {
      // Non-fatal: the action that triggered the refresh already reported.
    }
  }

  async function refreshLog() {
    try {
      setLogBatches((await marketBotApi.buybackLog()).batches || []);
    } catch {
      // Non-fatal: the action that triggered the refresh already reported.
    }
  }

  async function refreshExchanges() {
    try {
      setExchanges((await marketBotApi.exchanges()).rows || []);
    } catch {
      // Non-fatal: the action that triggered the refresh already reported.
    }
  }

  async function run(label: string, action: () => Promise<string>) {
    setBusy(label);
    setNotice("");
    onError("");
    try {
      setNotice(await action());
      await Promise.all([refreshStatus(), refreshLog(), refreshExchanges()]);
    } catch (error) {
      onError(errorText(error));
    } finally {
      setBusy("");
    }
  }

  // A schedule that was never saved can be stored as it is, which binds it to the chosen exchange.
  const saveBuyback = buybackDirty || !seedDirty && !status?.buyback.exchangeId;
  const saveSeed = seedDirty || !buybackDirty && !status?.seed.exchangeId;

  function save() {
    return run("save", async () => {
      const messages: string[] = [];
      if (saveBuyback) {
        const saved = await marketBotApi.saveBuybackSchedule({
          enabled: buybackEnabled,
          intervalMinutes: buybackInterval,
          priceMultiplier: buybackMultiplier,
          ...buybackCategoryMultipliers,
          buybackPercent,
          buybackPriceBasis: buybackBasis,
          maxBuys,
          ...(exchangeId ? { exchangeId } : {})
        });
        setSavedForms((current) => ({ ...current, buyback: buybackForm }));
        messages.push(saved.enabled
          ? `Buyback schedule saved: every ${saved.intervalMinutes} min on exchange ${saved.exchangeId}. First run fires one full interval after enabling.`
          : "Buyback schedule saved (disabled).");
      }
      if (saveSeed) {
        const saved = await marketBotApi.saveSeedSchedule({
          enabled: seedEnabled,
          intervalMinutes: seedInterval,
          priceMultiplier: seedMultiplier,
          ...seedCategoryMultipliers,
          augmentPricing,
          commodityStacks,
          ...(exchangeId ? { exchangeId } : {})
        });
        setSavedForms((current) => ({ ...current, seed: seedForm }));
        messages.push(saved.enabled
          ? `Reseed schedule saved: every ${saved.intervalMinutes} min on exchange ${saved.exchangeId}. Each run replaces the bot listings with fresh stock.`
          : "Reseed schedule saved (disabled).");
      }
      return messages.join(" ");
    });
  }

  function probe() {
    return run("probe", async () => {
      const result = await marketBotApi.probeBuyback(buybackOverrides(exchangeId, buybackMultiplier, buybackCategoryMultipliers, buybackPercent, buybackBasis, maxBuys));
      setProbeResult(result);
      return `${result.eligible.toLocaleString()} eligible player listing(s) on exchange ${result.exchangeId} at ${result.buybackPercent}% (read-only; no backup taken).`;
    });
  }

  // Missing settings (older API) mean backups are on, matching the server default.
  const safetyBackups = status?.settings?.safetyBackups !== false;

  async function setSafetyBackups(enabled: boolean) {
    if (!enabled) {
      const confirmed = await confirmAction(
        "Turn off Market Bot safety backups? Manual and scheduled sweeps, reseeds and NPC listing removals will run without a backup. Turning on Instant Buyback will also skip its initial backup. Existing backups are kept.",
        { title: "Disable Safety Backups", confirmLabel: "Disable Backups", danger: true }
      );
      if (!confirmed) return;
    }
    await run("safety-backups", async () => {
      await marketBotApi.saveSettings(enabled ? { safetyBackups: true } : { safetyBackups: false, confirmation: MARKET_BOT_DISABLE_BACKUPS_PHRASE });
      return enabled ? "Safety backups are on." : "Safety backups are off.";
    });
  }

  const contentPacks = status?.contentPacks || [];
  const vendorOnlyBuyback = status?.settings?.vendorOnlyBuyback === true;

  async function setVendorOnlyBuyback(enabled: boolean) {
    if (enabled) {
      const confirmed = await confirmAction(
        "Let buyback pay Solari for Polar Cap schematics the game's vendor sells only for Processed Ice or House Scrip? Players could use this to turn Scrip or Ice into Solari. Buyback still takes only the grades you switch on under Bot Items.",
        { title: "Allow Vendor-Only Buyback", confirmLabel: "Allow Buyback" }
      );
      if (!confirmed) return;
    }
    await run("vendor-only-buyback", async () => {
      await marketBotApi.saveSettings({ vendorOnlyBuyback: enabled });
      return enabled ? "Buyback includes vendor-only schematics you switch on." : "Buyback skips vendor-only schematics.";
    });
  }

  async function setContentPack(pack: MarketContentPack, enabled: boolean) {
    if (enabled) {
      const confirmed = await confirmAction(
        `Include ${pack.label} items in the Market Bot? Reseeds will list ${pack.items.toLocaleString()} more items and buyback will accept them. Turn this on only after your server runs that game version.`,
        { title: "Include Optional Content", confirmLabel: "Include Items" }
      );
      if (!confirmed) return;
    }
    await run(`content-${pack.id}`, async () => {
      const ids = contentPacks.filter((entry) => entry.id !== pack.id && entry.enabled).map((entry) => entry.id);
      await marketBotApi.saveSettings({ contentPacks: enabled ? [...ids, pack.id] : ids });
      return enabled
        ? `${pack.label} items are included from the next reseed.`
        : `${pack.label} items are excluded. Existing listings stay until the next reseed or until NPC listings are removed.`;
    });
  }

  async function runBuybackNow() {
    if (!await confirmBuybackRun(confirmAction, safetyBackups)) return;
    await run("run-buyback", executeBuybackRun);
  }

  function refreshLogDryRun() {
    return run("refresh-log", async () => {
      const result = await marketBotApi.refreshBuybackLog(buybackOverrides(exchangeId, buybackMultiplier, buybackCategoryMultipliers, buybackPercent, buybackBasis, maxBuys));
      setLogBatches(result.batches || []);
      const count = result.entries?.length ?? result.batches?.[0]?.entries?.length ?? 0;
      return `Buyback log refreshed: ${count.toLocaleString()} player sell listing(s) classified on exchange ${result.exchangeId || exchangeId} (dry-run).`;
    });
  }

  function clearLog() {
    return run("clear-log", async () => {
      setLogBatches((await marketBotApi.clearBuybackLog()).batches || []);
      return "Buyback sweep log cleared.";
    });
  }

  async function runSeedNow() {
    if (!await confirmSeedRun(confirmAction, safetyBackups)) return;
    await run("run-seed", executeSeedRun);
  }

  async function runUnseedNow() {
    const confirmed = await confirmAction(
      `Remove all of the Market Bot's NPC sell listings from the selected exchange? The console checks read-only first${safetyBackups ? " and takes a database backup only when there is something to remove." : ". Safety backups are off, so no backup is taken."} Player listings and pending seller payments are never touched.`,
      {
        title: "Remove NPC Listings",
        confirmLabel: "Remove Listings",
        danger: true,
        warning: seedEnabled ? "The reseed schedule is enabled: the next scheduled run will repopulate this market. Disable the schedule to keep it unseeded." : undefined
      }
    );
    if (!confirmed) return;
    await run("unseed", async () => {
      const result = await marketBotApi.unseed(exchangeId ? { exchangeId } : {});
      if (result.status === "empty") return result.detail || "No NPC listings to remove; no backup was taken.";
      return `Unseed finished: removed ${result.removedListings ?? "0"} NPC listing(s) from exchange ${result.exchangeId ?? "?"}.${skippedSuffix(result)}`;
    });
  }

  function selectPlan(planId: string) {
    setSelectedPlanId(planId);
    const plan = status?.plans?.items?.find((item) => item.id === planId);
    setPlanNameDraft(plan?.source === "custom" ? plan.name : "");
  }

  function setActivePlan() {
    return run("set-active-plan", async () => {
      const plans = await marketBotApi.setActivePlan({ planId: selectedPlanId });
      const active = plans.items.find((item) => item.id === plans.activePlanId);
      return `Active seed plan is now ${active?.name || selectedPlanId}.`;
    });
  }

  function savePlanName() {
    return run("rename-plan", async () => {
      const plans = await marketBotApi.renamePlan({ planId: selectedPlanId, name: planNameDraft });
      const renamed = plans.items.find((item) => item.id === selectedPlanId);
      return `Seed plan renamed to ${renamed?.name || planNameDraft}.`;
    });
  }

  function savePlanAs() {
    return run("save-plan-as", async () => {
      const result = await marketBotApi.savePlanAs({ planId: selectedPlanId, name: planNameDraft.trim() });
      setSelectedPlanId(result.id);
      setPlanNameDraft(result.name);
      return `Saved ${result.rows.toLocaleString()} row(s) as "${result.name}". Set it as the active plan to seed from it.`;
    });
  }

  function downloadPlanCsv() {
    return run("download-csv", async () => {
      const response = await marketBotApi.downloadPlanCsv(selectedPlanId);
      const blob = await response.blob();
      const header = response.headers.get("content-disposition") || "";
      const filename = header.match(/filename="([^"]+)"/)?.[1] || "market-seed-plan.csv";
      downloadBlob(filename, blob);
      return `Downloaded ${filename}.`;
    });
  }

  async function uploadPlanCsv(file: File | null) {
    if (!file) return;
    if (selectedIsReadOnly && !planNameDraft.trim()) {
      onError("Enter a friendly name for the imported seed plan.");
      if (csvInputRef.current) csvInputRef.current.value = "";
      return;
    }
    try {
      const text = await file.text();
      const invalid = invalidSeedPlanCsvMessage(file.name || "", text);
      if (invalid) {
        onError(invalid);
        if (csvInputRef.current) csvInputRef.current.value = "";
        return;
      }
    } catch {
      onError("The selected file could not be read as CSV.");
      if (csvInputRef.current) csvInputRef.current.value = "";
      return;
    }
    await run("upload-csv", async () => {
      const form = new FormData();
      form.append("file", file);
      if (planNameDraft.trim()) form.append("name", planNameDraft.trim());
      if (selectedPlanId) form.append("planId", selectedPlanId);
      const result = await marketBotApi.uploadPlanCsv(form);
      setSelectedPlanId(result.id);
      setPlanNameDraft(result.name);
      const imported = `Imported ${result.rows.toLocaleString()} row(s) as "${result.name}" and set it as the active seed plan.`;
      return result.warnings?.length ? `${imported} ${result.warnings.join(" ")}` : imported;
    });
    if (csvInputRef.current) csvInputRef.current.value = "";
  }

  const supported = status?.capabilities.exchangeMarket !== false;
  const planCatalog = status?.plans?.items?.length
    ? status.plans.items
    : (status?.plan?.available ? [{
      id: status.plan.id || "bundled",
      name: status.plan.name || "Bundled",
      source: (status.plan.source === "custom" || status.plan.source === "addon" || status.plan.source === "bundled") ? status.plan.source : "bundled",
      readOnly: status.plan.source !== "custom",
      rows: status.plan.rows,
      panelVersion: status.plan.panelVersion,
      generatedAt: status.plan.generatedAt,
      active: true
    } satisfies MarketSeedPlanInfo] : []);
  const selectedPlan = planCatalog.find((plan) => plan.id === selectedPlanId) || planCatalog.find((plan) => plan.active) || planCatalog[0];
  const selectedIsReadOnly = selectedPlan?.readOnly !== false && selectedPlan?.source !== "custom";
  const selectedIsActive = Boolean(selectedPlan?.active || selectedPlan?.id === status?.plans?.activePlanId);
  const planReady = status?.plan.available === true;
  const showBot = Boolean(!loading && supported && (planReady || planCatalog.length));
  const savedBuybackExchange = status?.buyback.exchangeId || "";
  const savedSeedExchange = status?.seed.exchangeId || "";

  const locked = !canWrite || Boolean(busy);
  const dirty = buybackDirty || seedDirty;
  return <Dialog title="Market Bot Settings" width={600} className="sp-ex sp-ex-settings" onClose={onClose} footer={<>
    <span className="muted sp-small sp-ex-left">{!canWrite ? "You have read-only access to these settings." : dirty ? "Unsaved Changes" : "Switches under Content apply right away."}</span>
    <button type="button" className="sp-btn" onClick={onClose} disabled={Boolean(busy)}>Close</button>
    {showBot && canWrite && <button type="button" className="sp-btn primary" onClick={() => void save()} disabled={locked || !saveBuyback && !saveSeed}>{busy === "save" ? "Saving…" : "Save Changes"}</button>}</>}>
    {loading && <p className="muted loading-dots" role="status">Loading</p>}
    {!loading && !supported && <p className="muted">{status?.reason || "The Market Bot is unsupported by the detected database schema."}</p>}
    {!loading && supported && !planReady && !planCatalog.length && <p className="muted">The bundled market seed plan is missing. Repair or reinstall the console release.</p>}
    {!loading && supported && !planReady && planCatalog.length > 0 && <p className="sp-note bad">The active seed plan could not be read. Choose another plan under Pricing or upload a CSV.</p>}
    {showBot && status && <>
      <Segments items={[{ id: "schedule", label: "Schedule" }, { id: "pricing", label: "Pricing" }, { id: "buyback", label: "Buyback" }, { id: "content", label: "Content" }]} value={activeTab} onChange={setActiveTab} label="Market Bot Sections" />
      {notice && <p className="sp-note ok" role="status">{notice}</p>}
      {!safetyBackups && <p className="sp-note bad" role="note">Market Bot writes run without a restore point. Scheduled and manual runs are affected.</p>}
      <div className="sp-stack sp-ex-set" role="tabpanel">
        {activeTab === "schedule" && <>
          <Setting id="market-bot-reseed" title="Reseed on a Schedule" note="Replaces the bot's listings with fresh stock. Player listings are never touched." checked={seedEnabled} disabled={!canWrite} onChange={setSeedEnabled} />
          <label className="sp-field"><span>Reseed Every (Minutes)</span><input aria-label="Seed Interval Minutes" disabled={!canWrite} type="number" min={10} max={1440} value={seedInterval} onChange={(event) => setSeedInterval(Number(event.target.value))} /><small>{runSummary(status.seed)}</small></label>
          <Setting id="market-bot-buyback" title="Buyback on a Schedule" note="Buys fair player offers from the market." checked={buybackEnabled} disabled={!canWrite} onChange={setBuybackEnabled} />
          <label className="sp-field"><span>Buy Back Every (Minutes)</span><input aria-label="Buyback Interval Minutes" disabled={!canWrite} type="number" min={10} max={1440} value={buybackInterval} onChange={(event) => setBuybackInterval(Number(event.target.value))} /><small>{runSummary(status.buyback)}</small></label>
          <label className="sp-field"><span>Exchange</span><select aria-label="Exchange" value={exchangeId} onChange={(event) => setExchangeId(event.target.value)}>
            {!exchanges.length && <option value="">No Exchanges Found</option>}
            {exchanges.map((exchange) => <option key={exchange.exchangeId} value={exchange.exchangeId}>{exchangeLabel(exchange)}</option>)}
          </select><small>Exchanges players can reach in the game come first. Saving binds both schedules to this one.</small></label>
          <details className="sp-more"><summary>Run Now or Remove Listings</summary><div className="sp-flex">
            <button type="button" className="sp-btn sm" onClick={() => void runSeedNow()} disabled={locked || !savedSeedExchange}>{busy === "run-seed" ? "Running…" : "Run Reseed Now"}</button>
            <button type="button" className="sp-btn sm" onClick={() => void runBuybackNow()} disabled={locked || !savedBuybackExchange}>{busy === "run-buyback" ? "Running…" : "Run Sweep Now"}</button>
            <button type="button" className="sp-btn danger sm" onClick={() => void runUnseedNow()} disabled={locked || !exchangeId}>{busy === "unseed" ? "Removing…" : "Remove NPC Listings"}</button></div></details>
        </>}
        {activeTab === "pricing" && <>
          <label className="sp-field"><span>Seed Plan</span><select aria-label="Seed Plan" value={selectedPlan?.id || ""} onChange={(event) => selectPlan(event.target.value)}>
            {!planCatalog.length && <option value="">No Seed Plans</option>}
            {planCatalog.map((plan) => <option key={plan.id} value={plan.id}>{planOptionLabel(plan)}</option>)}
          </select><small>{selectedPlan ? `${selectedPlan.rows.toLocaleString()} rows${selectedPlan.panelVersion ? ` · v${selectedPlan.panelVersion}` : ""}${selectedIsActive ? " · active seeding list" : ""}` : "No seed plan selected."}{status.plan.available === false ? " The bot cannot seed until an available plan is active." : ""}</small></label>
          <button type="button" className="sp-btn" hidden={selectedIsActive} onClick={() => void setActivePlan()} disabled={locked || !selectedPlan || selectedIsActive}>{busy === "set-active-plan" ? "Setting…" : "Set as Active Plan"}</button>
          <div className="sp-form"><label className="sp-field"><span>Price Multiplier</span><input aria-label="Seed Price Multiplier" disabled={!canWrite} type="number" min={1} max={100} value={seedMultiplier} onChange={(event) => setSeedMultiplier(Number(event.target.value))} /><small>1 keeps the plan prices.</small></label>
            <label className="sp-field"><span>Augments</span><select aria-label="Augment Pricing" disabled={!canWrite} value={augmentPricing} onChange={(event) => setAugmentPricing(event.target.value as MarketAugmentPricing)}><option value="discounted">Cheaper Than Patterns</option><option value="original">Original Plan Prices</option></select></label></div>
          <details className="sp-more"><summary>Weapon and Armor Multipliers</summary><fieldset className="market-fieldset market-bot-grid" disabled={!canWrite}><CategoryMultiplierInputs section="Seed" values={seedCategoryMultipliers} onChange={setSeedCategoryMultipliers} /></fieldset></details>
          {commodityCatalog.length > 0 && <details className="sp-more"><summary>Commodity Stack Quantities</summary><fieldset className="market-fieldset" disabled={!canWrite}><CommodityStackInputs catalog={commodityCatalog} groups={commodityGroups} values={commodityStacks} onChange={setCommodityStacks} /></fieldset></details>}
          <details className="sp-more"><summary>Manage Plans and CSV</summary><div className="sp-stack">
            <label className="sp-field"><span>Plan Name</span><input aria-label="Seed Plan Name" disabled={!canWrite} value={planNameDraft} onChange={(event) => setPlanNameDraft(event.target.value)} maxLength={80} placeholder={selectedIsReadOnly ? "Name for a new plan" : "Friendly name"} /><small>The CSV holds names and numbers only. Downloads include your changes under Bot Items; the bundled plan itself stays read-only.</small></label>
            <div className="sp-flex"><button type="button" className="sp-btn sm" onClick={() => void savePlanName()} disabled={locked || selectedIsReadOnly || !planNameDraft.trim()}>{busy === "rename-plan" ? "Saving…" : "Save Plan Name"}</button>
              <button type="button" className="sp-btn sm" onClick={() => void savePlanAs()} disabled={locked || !selectedPlan || !planNameDraft.trim()}>{busy === "save-plan-as" ? "Saving…" : "Save as New Plan"}</button>
              <button type="button" className="sp-btn sm" onClick={() => void downloadPlanCsv()} disabled={Boolean(busy) || !selectedPlan}><Download size={16} aria-hidden="true" />{busy === "download-csv" ? "Downloading…" : "Download CSV"}</button>
              <label className="sp-btn sm"><Upload size={16} aria-hidden="true" />{busy === "upload-csv" ? "Uploading…" : "Upload CSV"}<input ref={csvInputRef} className="hidden-file-input" type="file" accept=".csv,text/csv" aria-label="Upload CSV" disabled={locked} onChange={(event) => void uploadPlanCsv(event.target.files?.[0] || null)} /></label></div></div></details>
        </>}
        {activeTab === "buyback" && <>
          <div className="sp-form"><label className="sp-field"><span>Price Basis</span><select aria-label="Buyback Price Basis" disabled={!canWrite} value={buybackBasis} onChange={(event) => setBuybackBasis(event.target.value as MarketPriceBasis)}><option value="seeded">Seeded NPC Price</option><option value="average">Live Market Average</option><option value="lowest">Live Market Lowest</option></select></label>
            <label className="sp-field"><span>Pays Up To (Percent)</span><input aria-label="Buyback Percent" disabled={!canWrite} type="number" min={1} max={500} value={buybackPercent} onChange={(event) => setBuybackPercent(Number(event.target.value))} /></label></div>
          <div className="sp-form"><label className="sp-field"><span>Purchases per Run</span><input aria-label="Max Buys Per Sweep" disabled={!canWrite} type="number" min={1} max={5000} value={maxBuys} onChange={(event) => setMaxBuys(Number(event.target.value))} /></label>
            <label className="sp-field"><span>Price Multiplier</span><input aria-label="Buyback Price Multiplier" disabled={!canWrite} type="number" min={1} max={100} value={buybackMultiplier} onChange={(event) => setBuybackMultiplier(Number(event.target.value))} /></label></div>
          {contentPacks.length > 0 && <Setting id="market-bot-vendor" title="Buy Back Vendor-Only Schematics" note="The game's vendor sells these for Processed Ice or House Scrip." checked={vendorOnlyBuyback} disabled={locked} onChange={(enabled) => void setVendorOnlyBuyback(enabled)} />}
          <div className="sp-inset sp-stack-s" aria-label="Buyback Diagnostics" role="group"><div className="sp-flex between"><strong>{probeResult ? "Why Listings Were Not Bought" : "What Would Be Bought?"}</strong><button type="button" className="sp-btn sm" onClick={() => void probe()} disabled={Boolean(busy)}><Search size={16} aria-hidden="true" />{busy === "probe" ? "Probing…" : "Probe Eligibility"}</button></div>
            {probeResult ? <Facts items={[["Player Listings Checked", probeResult.playerListings.toLocaleString()], ["Recognized in Seed Plan", probeResult.knownListings.toLocaleString()], ["Eligible to Buy", probeResult.eligible.toLocaleString()], ["Waiting Beyond Sweep Limit", Math.max(0, probeResult.eligible - probeResult.maxBuys).toLocaleString()], ["Above Price Threshold", probeResult.aboveThreshold.toLocaleString()], ["Unknown Template", probeResult.unknownTemplate.toLocaleString()], ["Invalid Price or Empty Stack", probeResult.invalidPriceOrStack.toLocaleString()]]} />
              : <p className="muted sp-small">Checks the player listings with the values above. Nothing is bought and no backup is taken.</p>}</div>
          <details className="sp-more"><summary>Category Price Tuning</summary><fieldset className="market-fieldset market-bot-grid" disabled={!canWrite}><CategoryMultiplierInputs section="Buyback" values={buybackCategoryMultipliers} onChange={setBuybackCategoryMultipliers} /></fieldset></details>
          <BuybackSweepLog batches={logBatches} busy={busy} canWrite={canWrite} onRefresh={() => void refreshLogDryRun()} onClear={() => void clearLog()} />
        </>}
        {activeTab === "content" && <div>
          {contentPacks.map((pack) => <Setting key={pack.id} id={`market-bot-pack-${pack.id}`} title={`${pack.label} Items`} note={`${pack.items.toLocaleString()} items of a game update. Turn this on only after your server runs that version.`} checked={pack.enabled} disabled={locked} onChange={(enabled) => void setContentPack(pack, enabled)} />)}
          <Setting id="market-bot-backups" title="Safety Backups" note="Creates a restore point before the bot writes to the market. Instant Buyback takes one full database backup only when you enable it. The Console keeps the latest five Market Bot backups by default. Schedule regular database backups." checked={safetyBackups} disabled={locked} onChange={(enabled) => void setSafetyBackups(enabled)} />
        </div>}
      </div>
    </>}
  </Dialog>;
}
