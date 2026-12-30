import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Braces, Code, Copy, Gift, History, Minus, Package, Plus, Save, Trash2, TriangleAlert, X } from "lucide-react";
import { playersApi } from "../../api/players";
import { carePackageApi, type CarePackageAutoGrantRule, type CarePackageConfig, type CarePackageEntry } from "../../api/carePackage";
import { friendlyApiError } from "../../api/client";
import { DataTable } from "../../components/common/DataTable";
import { TechnicalDetails } from "../../components/common/DisplayPrimitives";
import { PackageItemPreview, catalogItemName, grantItemDurability, loadFullCatalog, type CatalogItem } from "../../components/common/ItemCatalog";
import { ItemTiles } from "../../components/common/ItemTiles";
import { confirmLargeQuantities, parseGiveQuantity, quantityNeedsConfirm } from "../../components/common/itemGiveRules";
import { SettingSwitch } from "../../components/common/SettingSwitch";
import { formatUiSentence, plural } from "../../lib/display";
import { titleCaseWords } from "../players/playerAdminUtils";
import { CarePackageGrantHistory } from "./CarePackageGrantHistory";
import { Actions, Avatar, CheckDraw, Dialog, Empty, FloatingBar, PageHead, RunButton, Segments, Skeleton, SortableGrid, toast, type MenuItem, MenuButton } from "../../spatial";
import "./spatial.css";

type ConfirmAction = (message: string, options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean; details?: { label: string; value: string; tone?: "danger" | "success" | "accent" }[] }) => Promise<boolean>;
type Row = Record<string, unknown>;
type Items = CarePackageEntry["items"];

const formatResultMessage = (value: unknown) => formatUiSentence(value, false);
const EMPTY_CONFIG: CarePackageConfig = {
  enabled: false, version: "", activeKitId: "", autoGrantKitId: "", kits: [], items: [], xp: 0, allowRepeatGrants: false,
  autoGrantEnabled: false, autoGrantIntervalSeconds: 60, grantWhen: "first_online", autoGrantRules: []
};
const RETURN_DAYS = [30, 14, 7, 60, 90, 180, 365];
const kitName = (kit?: CarePackageEntry) => kit?.name || "Unnamed Package";
// What the Save bar is about. Rules, the switch and the chosen package are not drafts.
const draftOf = (config: CarePackageConfig) => JSON.stringify([config.kits, config.autoGrantIntervalSeconds]);
const newItem = (item: CatalogItem, quantity: number): Items[number] => ({ itemId: item.id, itemName: item.name, image: item.image, quantity, quality: 0, durability: grantItemDurability(), augments: [] });

export function CarePackagePanel({ onError, confirmAction }: { onError: (text: string) => void; confirmAction: ConfirmAction }) {
  const [config, setConfig] = useState<CarePackageConfig>(EMPTY_CONFIG);
  const [saved, setSaved] = useState<CarePackageConfig>(EMPTY_CONFIG);
  // The latest configuration, for work that finishes after an await (a confirmation, a catalog fetch): it must
  // apply to what is on screen now, not to what was on screen when it started.
  const configRef = useRef(config);
  configRef.current = config;
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const [loaded, setLoaded] = useState(false);
  const [players, setPlayers] = useState<Row[]>([]);
  const [history, setHistory] = useState<Row[]>([]);
  const [saveError, setSaveError] = useState("");
  const [retryResult, setRetryResult] = useState<Row | null>(null);
  const [dialog, setDialog] = useState<"" | "new" | "copy" | "add" | "text" | "send" | "raw">("");
  const [eligibleRule, setEligibleRule] = useState<CarePackageAutoGrantRule | null>(null);

  async function run(action: () => Promise<unknown>) {
    onError("");
    try { await action(); } catch (error) { onError(friendlyApiError(error)); }
  }
  async function load() {
    const normalized = normalizeCarePackageConfig(await carePackageApi.config());
    const last = normalized.kits.at(-1);
    const shown = last ? showKit(normalized, last) : normalized;
    setConfig(shown);
    setSaved(shown);
    setLoaded(true);
    await loadHistory();
    setPlayers((await playersApi.listAll()).rows || []);
  }
  async function loadHistory() { setHistory((await carePackageApi.history()).rows || []); }
  useEffect(() => { void run(load); }, []);

  const activeKit = carePackageActiveKit(config);
  const dirty = loaded && draftOf(config) !== draftOf(saved);

  // Sends a whole configuration and takes over what the server stored. Throws with a readable reason.
  // With activeId only the draft is stored: unsaved edits of other packages stay on screen, still unsaved.
  async function store(draft: CarePackageConfig, activeId?: string) {
    const kit = carePackageActiveKit(draft);
    try {
      const next = normalizeCarePackageConfig(await carePackageApi.saveConfig({ ...draft, allowRepeatGrants: false, items: kit.items, xp: kit.xp }, "SAVE CARE PACKAGE"));
      const before = savedRef.current;
      setConfig((current) => activeId === undefined ? next : keepEdits(next, before, current, activeId));
      setSaved(next);
      return next;
    } catch (error) {
      throw new Error(formatCarePackageError(error instanceof Error ? error.message : String(error)));
    }
  }
  // Returns whether the server accepted the package, so the button only draws a check for a real save.
  async function savePackage() {
    onError("");
    setSaveError("");
    try {
      await store(config);
      toast("Package Saved", { text: kitName(activeKit) });
      return true;
    } catch (error) {
      setSaveError(`Package Save Failed. ${error instanceof Error ? error.message : ""}`);
      return false;
    }
  }
  function discard() {
    setSaveError("");
    const kit = saved.kits.find((entry) => entry.id === config.activeKitId) || saved.kits.at(-1);
    setConfig({ ...(kit ? showKit(saved, kit) : saved), enabled: config.enabled });
  }

  function chooseKit(id: string) {
    const kit = config.kits.find((entry) => entry.id === id);
    if (kit) setConfig(showKit(config, kit));
  }
  function updateActiveKit(patch: Partial<CarePackageEntry>) { changeKit(activeKit.id, (kit) => ({ ...kit, ...patch })); }
  // The package is found again by its id in the latest configuration, so a package chosen or an edit made meanwhile
  // is neither switched back nor overwritten. Returns false when the package is gone or `change` declines (null).
  function changeKit(id: string, change: (kit: CarePackageEntry) => CarePackageEntry | null) {
    const latest = configRef.current;
    const kit = latest.kits.find((entry) => entry.id === id);
    const nextKit = kit && change(kit);
    if (!nextKit) return false;
    const next = { ...latest, kits: latest.kits.map((entry) => entry.id === id ? nextKit : entry) };
    configRef.current = latest.activeKitId === id ? showKit(next, nextKit) : next;
    setConfig(configRef.current);
    return true;
  }
  const setItems = (items: Items) => updateActiveKit({ items });

  // Resolves to whether the quantity was taken over. Asks first when it goes above one stack.
  async function setQuantity(current: Items[number], quantity: number, typed: boolean) {
    const kitId = activeKit.id;
    if (quantity > current.quantity) {
      // An entry may be stored by id, by name only, or both: look it up by whichever it has.
      const wanted = catalogItemName(current).trim().toLowerCase();
      const catalog = await loadFullCatalog().catch(() => [] as CatalogItem[]);
      const row = (current.itemId ? catalog.find((item) => item.id === current.itemId) : undefined) ?? (wanted ? catalog.find((item) => item.name.trim().toLowerCase() === wanted || item.id.trim().toLowerCase() === wanted) : undefined);
      // Stepping further inside an amount that was already confirmed does not ask on every click.
      if ((typed || !quantityNeedsConfirm(row, current.quantity)) && !(await confirmLargeQuantities(confirmAction, [{ name: catalogItemName(current), quantity, stackSize: row?.stackSize }], "Save"))) return false;
    }
    return changeKit(kitId, (kit) => {
      const at = kit.items.indexOf(current);
      // The entry changed or was removed while the question was open: nothing is overwritten.
      if (at < 0) return null;
      return { ...kit, items: kit.items.map((item, index) => index === at ? { ...item, quantity, quality: 0, durability: grantItemDurability(), augments: [] } : item) };
    });
  }
  function toggleItem(item: CatalogItem) {
    const has = (entry: Items[number]) => sameItem(entry, item);
    setItems(activeKit.items.some(has) ? activeKit.items.filter((entry) => !has(entry)) : [...activeKit.items, newItem(item, 1)]);
  }

  async function createPackage(name: string, from?: CarePackageEntry) {
    const id = uniqueCarePackageId(config.kits, name);
    const kit: CarePackageEntry = { id, name, items: from ? from.items.map((item) => ({ ...item })) : [], xp: from?.xp || 0, sendMessage: from?.sendMessage || "" };
    await store({ ...saved, kits: [...saved.kits, kit], activeKitId: id, version: id }, id);
    setDialog("");
    toast("Package Created", { text: name });
  }
  function deletePackage() {
    if (config.autoGrantRules.some((rule) => rule.kitId === activeKit.id)) {
      toast("Package Not Deleted", { text: "Delete the rules that use it first.", tone: "danger" });
      return;
    }
    const kits = saved.kits.filter((kit) => kit.id !== activeKit.id);
    const next = kits.at(-1);
    void run(async () => {
      await store({ ...saved, kits, activeKitId: next?.id || "", version: next?.id || "", autoGrantKitId: kits.some((kit) => kit.id === saved.autoGrantKitId) ? saved.autoGrantKitId : next?.id || "" }, next?.id || "");
      toast("Package Deleted", { text: kitName(activeKit), tone: "danger" });
    });
  }

  // Rules are stored at once; every message offers the way back.
  function storeRules(change: (rules: CarePackageAutoGrantRule[]) => CarePackageAutoGrantRule[], title: string, text: string, undo?: (rules: CarePackageAutoGrantRule[]) => CarePackageAutoGrantRule[]) {
    return run(async () => {
      const latest = savedRef.current;
      const autoGrantRules = change(latest.autoGrantRules);
      await store({ ...latest, autoGrantRules, autoGrantEnabled: autoGrantRules.some((rule) => rule.enabled) }, configRef.current.activeKitId);
      toast(title, { text, undo: undo && (() => storeRules(undo, "Change Undone", text)) });
    });
  }
  const sameCondition = (a: CarePackageAutoGrantRule, b: CarePackageAutoGrantRule) => a.grantWhen === b.grantWhen && (a.grantWhen !== "last_seen" || (a.lastSeenDays || 30) === (b.lastSeenDays || 30));
  // Only one rule may exist for the same moment.
  function duplicate(rule: CarePackageAutoGrantRule) {
    if (!config.autoGrantRules.some((other) => other.id !== rule.id && sameCondition(other, rule))) return false;
    toast("Rule Already Exists", { text: rule.grantWhen === "last_seen" ? `Another rule already covers players who come back after ${rule.lastSeenDays} days.` : "Another rule already covers players who join for the first time.", tone: "danger" });
    return true;
  }
  function addRule(kit: CarePackageEntry) {
    const base = { id: uniquePackageRuleId(config.autoGrantRules, `auto-rule-${config.autoGrantRules.length + 1}`), enabled: false, kitId: kit.id };
    const choices: CarePackageAutoGrantRule[] = [{ ...base, grantWhen: "first_online", lastSeenDays: 30 }, ...RETURN_DAYS.map((lastSeenDays) => ({ ...base, grantWhen: "last_seen" as const, lastSeenDays }))];
    const rule = choices.find((choice) => !config.autoGrantRules.some((other) => sameCondition(other, choice)));
    if (!rule) { duplicate(choices[0]); return; }
    void storeRules((rules) => [...rules, rule], "Rule Added", `${kitName(kit)}. Switch it on when it is ready.`, (rules) => rules.filter((entry) => entry.id !== rule.id));
  }
  function updateRule(rule: CarePackageAutoGrantRule, patch: Partial<CarePackageAutoGrantRule>) {
    const next = { ...rule, ...patch };
    if (patch.enabled === undefined && patch.kitId === undefined && duplicate(next)) return;
    const placeRule = (value: CarePackageAutoGrantRule) => (rules: CarePackageAutoGrantRule[]) => rules.map((entry) => entry.id === rule.id ? value : entry);
    void storeRules(placeRule(next), patch.enabled === undefined ? "Rule Saved" : patch.enabled ? "Rule On" : "Rule Paused", carePackageRuleName(next, config.kits), placeRule(rule));
  }
  function deleteRule(rule: CarePackageAutoGrantRule) {
    const at = config.autoGrantRules.indexOf(rule);
    void storeRules((rules) => rules.filter((entry) => entry.id !== rule.id), "Rule Deleted", carePackageRuleName(rule, config.kits), (rules) => [...rules.slice(0, at), rule, ...rules.slice(at)]);
  }
  const switchEnabled = () => run(async () => {
    const enable = !config.enabled;
    const result = await carePackageApi[enable ? "enable" : "disable"](enable ? "ENABLE CARE PACKAGE" : "DISABLE CARE PACKAGE");
    setConfig((current) => ({ ...current, enabled: result.enabled }));
    setSaved((current) => ({ ...current, enabled: result.enabled }));
    toast(enable ? "Automatic Sending On" : "Automatic Sending Paused");
  });

  async function retry(row: Row) {
    if (!(await confirmAction("Retry this failed grant?", {
      title: "Retry Grant", confirmLabel: "Retry",
      details: [{ label: "Package", value: carePackageHistoryPackageName(row), tone: "accent" }, { label: "Player", value: carePackageHistoryPlayerName(row), tone: "success" }]
    }))) return;
    await run(async () => {
      const result = await carePackageApi.retry(String(row.id), "RETRY CARE PACKAGE");
      if (grantWorked(result)) toast("Package Delivered", { text: carePackageHistoryPlayerName(row) }); else setRetryResult(result);
      await loadHistory();
    });
  }

  const historyRows = carePackageHistoryRows(history).filter((row) => String((row as Row).status || "").toLowerCase() !== "skipped") as Row[];
  // The same item can be in a package twice, so its place among equals is part of the key.
  const seen = new Map<string, number>();
  const cards = activeKit.items.map((item, index) => {
    const name = String(item.itemId || item.itemName || "item");
    const count = seen.get(name) || 0;
    seen.set(name, count + 1);
    return { id: `${name}#${count}`, item, index };
  });
  const hasKits = config.kits.length > 0;
  const more: (MenuItem | false)[] = [
    hasKits && { label: "Duplicate Package", note: kitName(activeKit), icon: Copy, run: () => setDialog("copy") },
    hasKits && { label: "Edit as Text", icon: Code, run: () => setDialog("text") },
    { label: "Show Raw Configuration", icon: Braces, run: () => setDialog("raw") },
    "-",
    { label: "Clear Grant History", icon: History, danger: true, hold: true, disabled: !historyRows.length, run: () => void run(async () => { await carePackageApi.clearHistory(); setHistory([]); toast("Grant History Cleared"); }) },
    hasKits && { label: "Delete Package", note: kitName(activeKit), icon: Trash2, danger: true, hold: true, run: deletePackage }
  ];

  return <section className="sp-stack sp-cp">
    <PageHead title="Care Package" intro="Build item packages and decide who receives them.">
      <Actions secondary={<button type="button" className="sp-btn" disabled={!loaded} onClick={() => setDialog("new")}><Plus size={16} aria-hidden="true" />New Package</button>}
        primary={<button type="button" className="sp-btn primary" disabled={!hasKits} onClick={() => setDialog("send")}><Gift size={16} aria-hidden="true" />Send Now</button>} more={more} />
    </PageHead>
    {!loaded ? <Skeleton kinds={["split", "rows"]} label="Loading Packages" /> : <>
      <div className="sp-cols" style={{ "--sp-a": "1.9fr" } as CSSProperties}>
        <section className="sp-card sp-stack">{!hasKits ? <Empty icon={Package} title="No Packages Yet">Create one to choose its items and message.</Empty> : <>
          <div className="sp-cp-tabs"><Segments items={config.kits.map((kit) => ({ id: kit.id, label: kitName(kit), count: kit.items.length }))} value={activeKit.id} onChange={chooseKit} label="Packages" /></div>
          <div className="sp-cp-form"><label className="sp-field"><span>Package Name</span><input value={activeKit.name} onChange={(event) => updateActiveKit({ name: event.target.value })} /></label>
            <label className="sp-field"><span>Private Message</span><input value={activeKit.sendMessage || ""} placeholder="Optional, sent with the package" onChange={(event) => updateActiveKit({ sendMessage: event.target.value })} /></label></div>
          <p className="muted sp-small">{activeKit.items.length ? `${plural(activeKit.items.length, "item")}, delivered in this order` : "This package is empty."}{activeKit.xp > 0 && ` · plus ${activeKit.xp.toLocaleString()} XP`}</p>
          <div className="sp-cp-items">
            {cards.length > 0 && <SortableGrid className="sp-cp-grid" items={cards} handleLabel={({ item }) => `Move ${catalogItemName(item)}`} onOrder={(ids) => {
              const next = ids.flatMap((id) => cards.filter((card) => card.id === id).map((card) => card.item));
              if (next.some((item, index) => item !== activeKit.items[index])) setItems(next);
            }} render={({ item }, handle) => { const name = catalogItemName(item); return <article className="sp-cp-item">
              <div className="sp-cp-top">{handle}<button type="button" className="sp-btn ghost square sm" aria-label={`Remove ${name}`} title={`Remove ${name}`} onClick={() => setItems(activeKit.items.filter((entry) => entry !== item))}><X size={16} aria-hidden="true" /></button></div>
              <PackageItemPreview item={item} /><strong title={item.itemId || "Found by name when it is sent"}>{name}</strong>
              <Stepper key={activeKit.id} name={name} value={item.quantity} onChange={(quantity, typed) => setQuantity(item, quantity, typed)} />
            </article>; }} />}
            <button type="button" className="sp-cp-add" onClick={() => setDialog("add")}><Plus size={18} aria-hidden="true" /><span>{cards.length ? "Add Item" : "Add the First Item"}</span></button>
          </div></>}
        </section>

        <section className="sp-card sp-stack">
          <div className="sp-flex between sp-cp-auto"><div><h2 id="care-package-enabled">Send Automatically</h2><p className="muted sp-small">{config.enabled ? `Checks for new matches every ${config.autoGrantIntervalSeconds} seconds.` : "Paused. Packages are only sent by hand."}</p></div>
            <SettingSwitch labelledBy="care-package-enabled" checked={config.enabled} onChange={() => void switchEnabled()} /></div>
          <div className="sp-cp-rules">{config.autoGrantRules.length ? config.autoGrantRules.map((rule) => <RuleSentence key={rule.id} rule={rule} kits={config.kits} active={config.enabled} onChange={(patch) => updateRule(rule, patch)} onDelete={() => deleteRule(rule)} onShowEligible={() => setEligibleRule(rule)} />)
            : <p className="muted">No rules yet. Packages are only sent by hand.</p>}</div>
          <MenuButton icon={Plus} text="Add Rule" label="Choose a Package" className="sp-cp-rule-add" disabled={!hasKits} items={config.kits.map((kit) => ({ label: kitName(kit), icon: Gift, note: plural(kit.items.length, "item"), run: () => addRule(kit) }))} />
          <details className="sp-more"><summary>Advanced</summary><div className="sp-stack-s">
            <label className="sp-field"><span>Check Every Seconds</span><input type="number" min="60" max="3600" value={String(config.autoGrantIntervalSeconds)} onChange={(event) => setConfig({ ...config, autoGrantIntervalSeconds: Number(event.target.value) })} /></label>
            {hasKits && <label className="sp-field"><span>XP With {kitName(activeKit)}</span><input type="number" min="0" value={String(activeKit.xp)} onChange={(event) => updateActiveKit({ xp: Number(event.target.value) })} /></label>}
          </div></details>
        </section>
      </div>
      <CarePackageGrantHistory rows={historyRows} describeAction={describeCarePackageAction} actionError={carePackageActionError} onRetry={(row) => void retry(row)} />
    </>}
    {dirty && <FloatingBar><div className="sp-cp-save" role="region" aria-label="Unsaved Changes">{saveError ? <span className="sp-bad" role="alert"><TriangleAlert size={16} aria-hidden="true" />{saveError}</span> : <strong>Unsaved Changes</strong>}
      <button type="button" className="sp-btn ghost" onClick={discard}>Discard</button><RunButton className="sp-btn primary" run={savePackage} busyLabel="Saving Package..." doneLabel="Saved"><Save size={16} aria-hidden="true" />Save Package</RunButton></div></FloatingBar>}

    {(dialog === "new" || dialog === "copy") && <NameDialog from={dialog === "copy" ? activeKit : undefined} onClose={() => setDialog("")} onCreate={(name) => createPackage(name, dialog === "copy" ? activeKit : undefined)} />}
    {dialog === "add" && <Dialog title={`Add to ${kitName(activeKit)}`} width={600} onClose={() => setDialog("")} footer={<><span className="muted sp-small sp-cp-left">Select as many as you like.</span><button type="button" className="sp-btn primary" onClick={() => setDialog("")}>Done</button></>}>
      <ItemTiles picked={(item) => activeKit.items.some((entry) => sameItem(entry, item))} onPick={toggleItem} />
    </Dialog>}
    {dialog === "text" && <TextDialog kit={activeKit} onClose={() => setDialog("")} onApply={(items) => { setItems(items); setDialog(""); }} confirmAction={confirmAction} />}
    {dialog === "raw" && <Dialog title="Raw Configuration" width={640} onClose={() => setDialog("")}><pre className="mini-output">{JSON.stringify(displayCarePackageConfig(config), null, 2)}</pre></Dialog>}
    {dialog === "send" && <SendDialog kits={saved.kits} initialId={config.activeKitId} unsaved={dirty} players={players} confirmAction={confirmAction} onClose={() => setDialog("")} onSent={() => run(loadHistory)} />}
    {eligibleRule && <EligibleDialog rule={eligibleRule} title={kitName(config.kits.find((kit) => kit.id === eligibleRule.kitId))} onClose={() => setEligibleRule(null)} />}
    {retryResult && <Dialog title="Retry Result" onClose={() => setRetryResult(null)}><CarePackageResult result={retryResult} /></Dialog>}
  </section>;
}

const showKit = (config: CarePackageConfig, kit: CarePackageEntry): CarePackageConfig => ({ ...config, activeKitId: kit.id, version: kit.id, items: kit.items, xp: kit.xp });
/** What the server stored, with the packages that were edited but not saved laid over it. */
function keepEdits(next: CarePackageConfig, before: CarePackageConfig, current: CarePackageConfig, activeId: string): CarePackageConfig {
  const kits = next.kits.map((kit) => {
    const mine = current.kits.find((entry) => entry.id === kit.id), was = before.kits.find((entry) => entry.id === kit.id);
    return mine && was && JSON.stringify(mine) !== JSON.stringify(was) ? mine : kit;
  });
  const interval = current.autoGrantIntervalSeconds !== before.autoGrantIntervalSeconds ? current.autoGrantIntervalSeconds : next.autoGrantIntervalSeconds;
  const merged = { ...next, kits, autoGrantIntervalSeconds: interval }, active = kits.find((kit) => kit.id === activeId) || kits.at(-1);
  return active ? showKit(merged, active) : merged;
}
const sameItem = (entry: Items[number], item: CatalogItem) => entry.itemId ? entry.itemId === item.id : catalogItemName(entry).toLowerCase() === item.name.toLowerCase();
// A grant whose items failed comes back with ok: false and a success-class HTTP status; a skipped one wrote nothing.
const grantWorked = (result: Row) => result.ok !== false && result.status !== "skipped";

function Stepper({ name, value, onChange }: { name: string; value: number; onChange: (quantity: number, typed: boolean) => Promise<boolean> }) {
  const [text, setText] = useState(String(value));
  // Taken over while rendering: an effect can run late and overwrite what was typed meanwhile.
  const [known, setKnown] = useState(value);
  if (known !== value) { setKnown(value); setText(String(value)); }
  const busy = useRef(false);
  const parsed = parseGiveQuantity(text);
  async function apply(quantity: number, typed: boolean) {
    if (quantity === value || busy.current) return;
    busy.current = true;
    setText(String(quantity));
    if (!(await onChange(quantity, typed))) setText(String(value));
    busy.current = false;
  }
  const by = value >= 100 ? 50 : value >= 20 ? 10 : 1;
  return <><div className="sp-cp-step"><button type="button" className="sp-btn ghost square sm" aria-label={`Fewer ${name}`} disabled={value <= 1} onClick={() => void apply(Math.max(1, value - by), false)}><Minus size={16} aria-hidden="true" /></button>
    <input className="sp-num" inputMode="numeric" aria-label={`${name} Quantity`} aria-invalid={!parsed.ok} value={text} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} onBlur={() => { if (parsed.ok) void apply(parsed.value, true); }} />
    <button type="button" className="sp-btn ghost square sm" aria-label={`More ${name}`} onClick={() => void apply(value + by, false)}><Plus size={16} aria-hidden="true" /></button></div>
  {!parsed.ok && <small className="sp-bad" role="alert">{parsed.message}</small>}</>;
}

function RuleSentence({ rule, kits, active, onChange, onDelete, onShowEligible }: { rule: CarePackageAutoGrantRule; kits: CarePackageEntry[]; active: boolean; onChange: (patch: Partial<CarePackageAutoGrantRule>) => void; onDelete: () => void; onShowEligible: () => void }) {
  const saved = String(rule.lastSeenDays || 30);
  const [days, setDays] = useState(saved);
  const [known, setKnown] = useState(saved);
  if (known !== saved) { setKnown(saved); setDays(saved); }
  function saveDays() {
    const value = Math.trunc(Number(days));
    if (!Number.isFinite(value) || value < 1 || value > 3650 || String(value) === saved) { setDays(saved); return; }
    onChange({ lastSeenDays: value });
  }
  const returning = rule.grantWhen === "last_seen";
  return <div className={`sp-cp-rule ${active && rule.enabled ? "" : "off"}`}>
    <p>Give <select className="sp-cp-word" aria-label="Package" value={rule.kitId} onChange={(event) => onChange({ kitId: event.target.value })}>{kits.map((kit) => <option key={kit.id} value={kit.id}>{kitName(kit)}</option>)}</select> when a player <select className="sp-cp-word" aria-label="Condition" value={rule.grantWhen} onChange={(event) => onChange({ grantWhen: event.target.value as CarePackageAutoGrantRule["grantWhen"] })}><option value="first_online">joins for the first time</option><option value="last_seen">comes back after a break</option></select>
      {returning && <> of at least <input className="sp-cp-word sp-num" inputMode="numeric" aria-label="Days" value={days} onChange={(event) => setDays(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} onBlur={saveDays} /> days</>}.</p>
    <div className="sp-flex">{returning ? <button type="button" className="sp-cp-who" onClick={onShowEligible}>Who matches now?</button> : <small>Once per player</small>}
      <span className="sr-only" id={`care-rule-${rule.id}`}>{carePackageRuleName(rule, kits)}</span><span className="sp-push"><SettingSwitch labelledBy={`care-rule-${rule.id}`} checked={rule.enabled} onChange={(enabled) => onChange({ enabled })} /></span>
      <button type="button" className="sp-btn ghost square sm" aria-label="Delete Rule" title="Delete Rule" onClick={onDelete}><Trash2 size={16} aria-hidden="true" /></button></div>
  </div>;
}

function EligibleDialog({ rule, title, onClose }: { rule: CarePackageAutoGrantRule; title: string; onClose: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { let current = true; carePackageApi.eligible(rule.id, true).then((result) => { if (current) setRows(result.rows || []); }, (failure) => { if (current) setError(friendlyApiError(failure)); }); return () => { current = false; }; }, [rule.id]);
  return <Dialog title={`Who Matches: ${title}`} width={680} onClose={onClose}>{error ? <p className="sp-note bad" role="alert">{error}</p> : !rows ? <p className="muted loading-dots" role="status">Loading Players</p> : rows.length ? <DataTable rows={carePackageEligibleRows(rows)} /> : <p className="muted">No eligible players were found for this rule.</p>}</Dialog>;
}

function NameDialog({ from, onClose, onCreate }: { from?: CarePackageEntry; onClose: () => void; onCreate: (name: string) => Promise<void> }) {
  const [name, setName] = useState(from ? `${kitName(from)} Copy` : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <Dialog title={from ? "Duplicate Package" : "New Package"} width={440} onClose={onClose} footer={<><button type="button" className="sp-btn ghost" onClick={onClose}>Cancel</button><button type="submit" form="care-package-new" className="sp-btn primary" disabled={busy || !name.trim()}><Plus size={16} aria-hidden="true" />{busy ? "Creating..." : "Create Package"}</button></>}>
    <form id="care-package-new" onSubmit={(event) => { event.preventDefault(); if (busy || !name.trim()) return; setBusy(true); setError(""); onCreate(name.trim()).catch((failure) => { setError(failure instanceof Error ? failure.message : String(failure)); setBusy(false); }); }}>
      <label className="sp-field"><span>Package Name</span><input autoFocus value={name} placeholder="Spice Hunter Kit" onChange={(event) => setName(event.target.value)} /></label></form>
    {error && <p className="sp-note bad" role="alert">{error}</p>}
  </Dialog>;
}

function TextDialog({ kit, onClose, onApply, confirmAction }: { kit: CarePackageEntry; onClose: () => void; onApply: (items: Items) => void; confirmAction: ConfirmAction }) {
  const [text, setText] = useState(() => kit.items.map(carePackageItemTextLine).join("\n"));
  const [error, setError] = useState("");
  async function apply() {
    setError("");
    const catalog = await loadFullCatalog().catch(() => [] as CatalogItem[]);
    const items: Items = [], large: { name: string; quantity: number; stackSize?: number }[] = [];
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      const [nameOrId, amount = "1"] = line.split(",").map((part) => part.trim());
      const quantity = parseGiveQuantity(amount);
      if (!nameOrId || !quantity.ok) { setError(`Line ${index + 1}: ${quantity.ok ? "Enter an item name or ID." : quantity.message}`); return; }
      const found = catalog.find((item) => item.id.toLowerCase() === nameOrId.toLowerCase() || item.name.toLowerCase() === nameOrId.toLowerCase());
      const kept = kit.items.find((item) => (item.itemId || item.itemName) === nameOrId);
      // An item the catalog does not know is kept as typed; the server resolves it when the package is sent.
      items.push(kept ? { ...kept, quantity: quantity.value } : found ? newItem(found, quantity.value) : { ...(/^[A-Za-z0-9_./:&-]{16,}$/.test(nameOrId) ? { itemId: nameOrId } : { itemName: nameOrId }), quantity: quantity.value, quality: 0, durability: grantItemDurability(), augments: [] });
      if (kept?.quantity !== quantity.value) large.push({ name: found?.name || nameOrId, quantity: quantity.value, stackSize: found?.stackSize });
    }
    if (await confirmLargeQuantities(confirmAction, large, "Save")) onApply(items);
  }
  return <Dialog title="Edit as Text" onClose={onClose} footer={<><button type="button" className="sp-btn ghost" onClick={onClose}>Cancel</button><button type="button" className="sp-btn primary" onClick={() => void apply()}>Apply</button></>}>
    <label className="sp-field"><span>One Item per Line</span><textarea className="sp-mono" rows={9} value={text} placeholder={"Plant Fiber, 10"} onChange={(event) => setText(event.target.value)} /><small>Item name or ID, then the quantity. Items are sent as Grade 0.</small></label>
    {error && <p className="sp-note bad" role="alert">{error}</p>}
  </Dialog>;
}

const rowId = (player: Row) => String(player.actor_id || player.player_pawn_id || "");
const isOnline = (player: Row) => String(player.online_status || "").toLowerCase() === "online";

function SendDialog({ kits, initialId, unsaved, players, confirmAction, onClose, onSent }: { kits: CarePackageEntry[]; initialId: string; unsaved: boolean; players: Row[]; confirmAction: ConfirmAction; onClose: () => void; onSent: () => Promise<void> }) {
  const [kitId, setKitId] = useState(initialId);
  const [chosen, setChosen] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [progress, setProgress] = useState("");
  const [results, setResults] = useState<{ name: string; result: Row }[]>([]);
  const [done, setDone] = useState<string[]>([]);
  const running = useRef(false);
  const kit = kits.find((entry) => entry.id === kitId) || kits.at(-1);
  const online = players.filter(isOnline);
  // A typed ID is looked up in the player list, so the page can name the character who will get the package.
  const typedId = typed.trim();
  const typedPlayer = typedId ? players.find((player) => [player.action_player_id, player.funcom_id, player.fls_id, player.account_id, player.actor_id, player.player_pawn_id].some((id) => String(id || "").toLowerCase() === typedId.toLowerCase())) : undefined;
  const targets = typedId ? [{ id: typedId, key: "", name: typedPlayer ? `${String(typedPlayer.character_name || "Unknown")} (typed Admin action ID ${typedId})` : `${typedId} (typed Admin action ID, not in the player list)` }]
    : online.filter((player) => chosen.includes(rowId(player)) && player.action_player_id).map((player) => ({ id: String(player.action_player_id), key: rowId(player), name: String(player.character_name || player.action_player_id) }));
  const who = targets.length === 1 ? targets[0].name : plural(targets.length, "player");
  async function send() {
    // One grant at a time, also while the confirmation is open.
    if (running.current || !kit || !targets.length) return;
    running.current = true;
    try {
      if (!(await confirmAction(targets.length === 1 ? "This package will be sent to the selected player." : "This package will be sent to the selected players, one after another.", {
        title: "Grant Package", confirmLabel: "Grant", details: [{ label: "Package", value: kitName(kit), tone: "accent" }, { label: targets.length === 1 ? "Player" : "Players", value: targets.map((target) => target.name).join(", "), tone: "success" }]
      }))) return;
      const outcome: { name: string; result: Row }[] = [], delivered: string[] = [], failed: string[] = [];
      for (const [index, target] of targets.entries()) {
        setProgress(targets.length === 1 ? "Sending..." : `Sending ${index + 1} of ${targets.length}...`);
        let result: Row;
        try { result = await carePackageApi.grant(target.id, "GRANT CARE PACKAGE", kit.id); } catch (error) { result = { ok: false, summary: formatCarePackageError(error instanceof Error ? error.message : String(error)) }; }
        if (grantWorked(result)) delivered.push(target.name); else failed.push(target.key);
        if (!grantWorked(result) || hasWarning(result)) outcome.push({ name: target.name, result });
      }
      setResults(outcome);
      setDone(delivered);
      // Whoever got the package leaves the selection; the others stay so they can be tried again.
      setChosen(failed.filter(Boolean));
      if (!failed.length) setTyped("");
      await onSent();
    } finally {
      running.current = false;
      setProgress("");
    }
  }
  const finished = done.length > 0 && !results.some(({ result }) => !grantWorked(result));
  if (finished) return <Dialog title="Send Package" width={620} className="sp-cp" onClose={onClose} footer={<button type="button" className="sp-btn primary" autoFocus onClick={onClose}>Finish</button>}>
    <div className="sp-cp-done"><CheckDraw big /><h3>{kitName(kit)} Delivered</h3><p className="muted">{done.length === 1 ? done[0] : plural(done.length, "player")} received the package.</p></div>
    {results.map(({ name, result }) => <CarePackageResult key={name} name={name} result={result} />)}
  </Dialog>;
  const missing = online.filter((player) => !player.action_player_id).length;
  return <Dialog title="Send Package" width={620} className="sp-cp" dismissable={!progress} onClose={onClose} footer={<><button type="button" className="sp-btn ghost" disabled={Boolean(progress)} onClick={onClose}>Cancel</button><button type="button" className="sp-btn primary" disabled={!targets.length || Boolean(progress)} onClick={() => void send()}><Gift size={16} aria-hidden="true" />{progress || (targets.length ? `Send to ${typedPlayer ? String(typedPlayer.character_name || typedId) : typedId || who}` : "Choose a Player")}</button></>}>
    <Segments items={kits.map((entry) => ({ id: entry.id, label: kitName(entry), disabled: Boolean(progress) }))} value={kit?.id || ""} onChange={setKitId} label="Package" />
    {unsaved && <p className="sp-note"><TriangleAlert size={16} aria-hidden="true" />Your unsaved changes are not part of this package yet.</p>}
    <div className="sp-cp-mini-list">{kit?.items.map((item, index) => <span className="sp-cp-mini" key={index} title={catalogItemName(item)}><PackageItemPreview item={item} /><span className="sp-num">{item.quantity.toLocaleString()}</span></span>)}{Boolean(kit?.xp) && <span className="sp-cp-mini xp">{kit?.xp.toLocaleString()} XP</span>}{kit && !kit.items.length && !kit.xp && <span className="muted">This package is empty.</span>}</div>
    <div className="sp-flex between"><strong>Who Gets It?</strong><button type="button" className="sp-btn sm" disabled={!online.length || Boolean(progress)} onClick={() => { setTyped(""); setChosen(online.filter((player) => player.action_player_id).map(rowId)); }}>Everyone Online</button></div>
    {online.length ? <div className="sp-cp-people">{online.map((player) => { const id = rowId(player), name = String(player.character_name || "Unknown"); return <button type="button" key={id} aria-pressed={chosen.includes(id)} disabled={!player.action_player_id || Boolean(progress)} onClick={() => { setTyped(""); setChosen(chosen.includes(id) ? chosen.filter((entry) => entry !== id) : [...chosen, id]); }}><Avatar name={name} /><span><strong data-no-translate>{name}</strong><small className="sp-ok">Online</small></span></button>; })}</div> : <p className="muted">Nobody is online right now.</p>}
    {missing > 0 && <p className="sp-note">{plural(missing, "player")} cannot be chosen because the game has not given them an Admin action ID yet.</p>}
    <details className="sp-more"><summary>Send to an Admin Action ID</summary><label className="sp-field"><span>Admin action ID</span><input value={typed} disabled={Boolean(progress)} placeholder="RedBlink#75570" onChange={(event) => { setTyped(event.target.value); if (event.target.value.trim()) setChosen([]); }} /></label></details>
    {done.length > 0 && <p className="sp-note ok">Delivered to {done.join(", ")}.</p>}
    {results.map(({ name, result }) => <CarePackageResult key={name} name={name} result={result} />)}
  </Dialog>;
}

const hasWarning = (result: Row) => Array.isArray(result.results) && (result.results as Row[]).some((action) => carePackageActionError(action));

function normalizeCarePackageConfig(config: CarePackageConfig): CarePackageConfig {
  const hasLegacyPackage = !Array.isArray(config.kits) && ((Array.isArray(config.items) && config.items.length > 0) || Number(config.xp) > 0);
  const fallbackKit: CarePackageEntry = { id: config.version || "care-package-v1", name: "Care Package", items: config.items || [], xp: Number(config.xp) || 0, sendMessage: "" };
  const rawKits = Array.isArray(config.kits) ? config.kits : hasLegacyPackage ? [fallbackKit] : [];
  const kits = rawKits.map((kit, index) => ({
    id: kit.id || `care-package-${index + 1}`,
    name: typeof kit.name === "string" ? kit.name : (index === 0 ? "Care Package" : `Care Package ${index + 1}`),
    items: kit.items || [],
    xp: Number(kit.xp) || 0,
    sendMessage: normalizeCarePackageSendMessage(kit.sendMessage)
  }));
  const activeKitId = kits.some((kit) => kit.id === config.activeKitId) ? config.activeKitId : kits[0]?.id || "";
  const autoGrantKitId = kits.some((kit) => kit.id === config.autoGrantKitId) ? config.autoGrantKitId : activeKitId;
  const activeKit = kits.find((kit) => kit.id === activeKitId) || kits[0] || { id: "", name: "", items: [], xp: 0, sendMessage: "" };
  const autoGrantRules = (kits.length && Array.isArray(config.autoGrantRules) ? config.autoGrantRules : []).map((rule, index) => ({
    id: rule.id || `auto-rule-${index + 1}`,
    enabled: rule.enabled === true,
    kitId: kits.some((kit) => kit.id === rule.kitId) ? rule.kitId : autoGrantKitId,
    grantWhen: rule.grantWhen === "last_seen" ? "last_seen" as const : "first_online" as const,
    lastSeenDays: Number(rule.lastSeenDays) || 30
  }));
  const grantWhen = config.grantWhen === "last_seen" ? "last_seen" : "first_online";
  return { ...config, version: activeKit.id, activeKitId, autoGrantKitId, kits, items: activeKit.items, xp: activeKit.xp, allowRepeatGrants: false, autoGrantEnabled: autoGrantRules.some((rule) => rule.enabled), grantWhen, autoGrantRules };
}

function normalizeCarePackageSendMessage(value: unknown) {
  const text = typeof value === "string" ? value : "";
  return text.trim() === "Welcome to the server" ? "" : text;
}

function displayCarePackageConfig(config: CarePackageConfig) {
  const { version, allowRepeatGrants, ...visible } = config;
  void version;
  void allowRepeatGrants;
  return visible;
}

function formatCarePackageError(value: string) {
  const text = friendlyApiError(value || "").trim()
    .replaceAll(" kit", " package")
    .replaceAll(" Kit", " Package");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "Care Package save failed.";
}

function carePackageActiveKit(config: CarePackageConfig) {
  return config.kits.find((kit) => kit.id === config.activeKitId) || config.kits[0] || { id: "", name: "", items: [], xp: 0 };
}

function carePackageItemTextLine(item: Record<string, unknown>) {
  const nameOrId = String(item.itemId || item.itemName || "").trim();
  const quantity = Number(item.quantity || 1);
  return `${nameOrId},${Number.isFinite(quantity) && quantity > 0 ? Math.trunc(quantity) : 1}`;
}

function carePackageRuleName(rule: CarePackageAutoGrantRule | undefined, kits: CarePackageEntry[]) {
  const kit = kits.find((entry) => entry.id === rule?.kitId);
  return kit?.name ? `${kit.name} rule` : "Auto Grant rule";
}

function uniqueCarePackageId(kits: CarePackageEntry[], base: string) {
  const normalized = base.toLowerCase().replace(/[^a-z0-9_.:-]+/g, "-").replace(/^-+|-+$/g, "") || "care-package";
  let id = normalized;
  let index = 2;
  while (kits.some((kit) => kit.id === id)) {
    id = `${normalized}-${index}`;
    index += 1;
  }
  return id;
}

function uniquePackageRuleId(rules: CarePackageAutoGrantRule[], base: string) {
  const normalized = base.toLowerCase().replace(/[^a-z0-9_.:-]+/g, "-").replace(/^-+|-+$/g, "") || "auto-rule";
  let id = normalized;
  let index = 2;
  while (rules.some((rule) => rule.id === id)) {
    id = `${normalized}-${index}`;
    index += 1;
  }
  return id;
}

function carePackageEligibleRows(rows: Record<string, unknown>[]) {
  return rows.map((row) => ({
    character_name: row.character_name || "Unknown",
    online_status: row.online_status || "",
    eligible: row.eligible ? "True" : "False",
    reason: row.reason || "",
    action_player_id: row.action_player_id || "",
    actor_id: row.actor_id || ""
  }));
}

function carePackageHistoryRows(rows: Record<string, unknown>[]) {
  return rows.map((row) => ({
    ...row,
    timestamp: String(row.local_timestamp || row.timestamp || ""),
    character_name: titleCaseWords(String(row.character_name || "Unknown")),
    source: titleCaseWords(String(row.source || "")),
    status: titleCaseWords(String(row.status || ""))
  }));
}

function carePackageHistoryPackageName(row: Record<string, unknown>) {
  return String(row.kitName || row.packageName || row.version || "Selected package");
}

function carePackageHistoryPlayerName(row: Record<string, unknown>) {
  return String(row.character_name || row.playerName || row.action_player_id || row.playerId || "Selected player");
}

function CarePackageResult({ result, name }: { result: Row; name?: string }) {
  const rows = formatCarePackageGrantResult(result).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return <div className="result-panel care-package-result">
    <strong>{name || "Care Package Result"}</strong>
    <ul className="result-list">
      {rows.map((line, index) => {
        const status = /^OK:/i.test(line) ? "ok" : /^FAIL:/i.test(line) || /failed/i.test(line) ? "fail" : "info";
        return <li className={`result-row result-${status} ${/relog required/i.test(line) ? "result-has-warning" : ""}`} key={`${line}-${index}`}>{formatCarePackageResultMessage(friendlyCarePackageResultLine(line))}</li>;
      })}
    </ul>
    <TechnicalDetails text={JSON.stringify(result, null, 2)} />
  </div>;
}

function formatCarePackageResultMessage(line: string) {
  const match = line.match(/^(.*?)(\s*Relog required before the item appears correctly\.?)$/i);
  if (!match) return formatResultMessage(line);
  return <>
    {formatResultMessage(match[1].trim())}
    <span className="care-package-relog-warning">{formatResultMessage(match[2].trim())}</span>
  </>;
}

function friendlyCarePackageResultLine(line: string) {
  return line
    .replace(/^OK:\s*/i, "Granted ")
    .replace(/^FAIL:\s*/i, "Failed ")
    .replace(/\s+granted$/i, "")
    .replace(/\s+failed:/i, ":")
    .replace(/\s+/g, " ")
    .trim();
}

function formatCarePackageGrantResult(result: Record<string, unknown>) {
  if (Array.isArray(result.results) && result.results.some((row) => row && typeof row === "object" && "status" in row)) {
    const rows = result.results as Record<string, unknown>[];
    const lines = [
      `Care Package bulk grant finished: ${result.granted || 0} granted, ${result.skipped || 0} skipped, ${result.failed || 0} failed.`
    ];
    rows.slice(0, 20).forEach((row) => {
      const name = row.character_name || row.action_player_id || row.playerId || "Unknown player";
      lines.push(`${String(row.status || "unknown").toUpperCase()}: ${name} - ${row.summary || row.reason || ""}`);
    });
    return lines.join("\n");
  }
  const status = String(result.status || (result.ok ? "granted" : "failed"));
  const lines: string[] = [];
  if (Array.isArray(result.results)) {
    for (const action of result.results as Record<string, unknown>[]) {
      if (action.ok) {
        const warning = carePackageActionError(action);
        lines.push(`OK: ${describeCarePackageAction(action)}${warning ? `. ${warning}` : ""}`);
      }
      else if (action.operation === "adminAddXp" || action.item) {
        const reason = carePackageActionError(action);
        lines.push(`FAIL: ${describeCarePackageAction(action)} could not be granted.${reason ? ` ${reason}` : ""}`);
      } else {
        const reason = carePackageActionError(action);
        lines.push(`FAIL: to grant ${describeCarePackageAction(action)}${reason ? `: ${reason}` : ""}`);
      }
    }
  }
  if (!lines.length) {
    if (status === "skipped") lines.push(`FAIL: ${result.reason || "grant was skipped"}`);
    else lines.push(`FAIL: ${result.summary || "grant failed"}`);
  }
  return lines.join("\n");
}

function carePackageActionError(action: Record<string, unknown>) {
  const error = action.error || action.warning || action.stderr || action.reason;
  return typeof error === "string" && error.trim() ? formatUiSentence(error.trim(), false) : "";
}

function describeCarePackageAction(action: Record<string, unknown>) {
  const item = action.item as Record<string, unknown> | undefined;
  if (item) return `${item.itemName || item.itemId || "Item"} x${item.quantity || 1}`;
  if (action.operation === "adminAddXp") return `${action.amount || 0} XP`;
  if (action.operation === "carePackageWelcomeWhisper") return "Whisper Message";
  return String(action.operation || "Care Package action");
}
