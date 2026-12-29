import { useRef, useState, type ReactNode } from "react";
import { Coins, Compass, Droplet, Minus, Package, Plus, Send, TrendingUp, X } from "lucide-react";
import { adminApi } from "../../api/admin";
import { playersApi } from "../../api/players";
import { ItemGradeSelect, catalogItemMinimumGrade, type CatalogItem } from "../../components/common/ItemCatalog";
import { ItemTiles } from "../../components/common/ItemTiles";
import { confirmLargeQuantities, parseGiveQuantity, type GiveConfirm } from "../../components/common/itemGiveRules";
import { Dialog, Segments, Setting, toast } from "../../spatial";
import { friendlyInlineError } from "./playerAdminUtils";
import { PlayerTiles, forEachTarget, giveItemTo, settleTask, targetNames, type PlayerTarget } from "./playerTargets";

type Kind = "items" | "money" | "xp" | "water" | "intel";
const KINDS = [{ id: "items", label: "Items", icon: Package }, { id: "money", label: "Currency", icon: Coins }, { id: "xp", label: "XP", icon: TrendingUp }, { id: "water", label: "Water", icon: Droplet }, { id: "intel", label: "Intel", icon: Compass }] as const;
const CURRENCIES = [["0", "Solari Credit"], ["1", "Scrip"], ["ice", "Processed Ice"]] as const;
const TRACKS = ["Combat", "Crafting", "Gathering", "Exploration", "Sabotage"];
const CHARACTER_LEVEL = "Character Level";
const DEFAULTS: Record<Kind, string> = { items: "1", money: "5000", xp: "2500", water: "1", intel: "100" };
const ICE_STACK = 5000;

export function AmountStepper({ label, value, by = 1, min = 1, disabled, onChange }: { label: string; value: string; by?: number; min?: number; disabled?: boolean; onChange: (value: string) => void }) {
  const step = (direction: number) => onChange(String(Math.max(min, (Number(value) || 0) + direction * by)));
  return <div className="sp-pl-step"><button type="button" className="sp-btn ghost square" aria-label={`Less ${label}`} disabled={disabled} onClick={() => step(-1)}><Minus size={16} aria-hidden="true" /></button>
    <input className="sp-num" type="number" min={min} step="1" aria-label={label} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} /><button type="button" className="sp-btn ghost square" aria-label={`More ${label}`} disabled={disabled} onClick={() => step(1)}><Plus size={16} aria-hidden="true" /></button></div>;
}

function need(online: boolean, target: PlayerTarget) {
  if (target.online !== online) throw new Error(online ? "The player must be online." : "The player must be offline.");
  if (!(online ? target.actionId : target.id)) throw new Error("This player has no ID that can be used.");
}

/** Everything that can be given to players, one after another through the endpoint of each player. */
export function GiveDialog({ players, confirmAction, onDone, onClose }: { players: PlayerTarget[]; confirmAction: GiveConfirm; onDone: () => void; onClose: () => void }) {
  const [targets, setTargets] = useState(players);
  const [adding, setAdding] = useState(!players.length);
  const [kind, setKind] = useState<Kind>("items");
  const [item, setItem] = useState<CatalogItem | null>(null);
  const [amount, setAmount] = useState(DEFAULTS.items);
  const [grade, setGrade] = useState("0");
  const [currency, setCurrency] = useState<string>("0");
  const [track, setTrack] = useState(CHARACTER_LEVEL);
  const [containers, setContainers] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  // Who got the water packs while the containers still have to be filled.
  const watered = useRef(new Set<string>());
  const quantity = parseGiveQuantity(amount);
  const busy = progress !== null;
  const count = quantity.ok ? quantity.value : 0;
  const currencyName = CURRENCIES.find(([id]) => id === currency)![1];
  // Values typed for one kind or item never reach the next one.
  function changeKind(next: Kind) { setKind(next); setAmount(DEFAULTS[next]); setError(""); }
  function chooseItem(next: CatalogItem) { setItem(next); setAmount("1"); setGrade(String(catalogItemMinimumGrade(next))); }

  async function giveTo(target: PlayerTarget) {
    if (kind === "items") return giveItemTo(target, item!, count, Number(grade));
    if (kind === "money" && currency !== "ice") {
      if (!target.id) throw new Error("This player has no ID that can be used.");
      const response = await playersApi.addCurrency(target.id, { currencyId: Number(currency), amount: count, confirmation: "ADD CURRENCY" });
      if (response.supported === false) throw new Error(response.reason || "Currency is not available on this server.");
      return undefined;
    }
    if (kind === "money") { need(true, target); return settleTask((await playersApi.giveItemId(target.actionId, { itemId: "ProcessedIce", quantity: count })).task); }
    if (kind === "xp" && track === CHARACTER_LEVEL) { need(true, target); return settleTask((await playersApi.addXp(target.actionId, count)).task); }
    if (kind === "water") {
      need(true, target);
      if (!watered.current.has(target.id)) await settleTask((await playersApi.giveItemId(target.actionId, { itemId: "WaterPack_Consumable", quantity: 10, durability: 1 })).task);
      watered.current.add(target.id);
      if (containers) await settleTask((await playersApi.refillWater(target.actionId)).task);
      watered.current.delete(target.id);
      return undefined;
    }
    need(false, target);
    const response = kind === "xp"
      ? await playersApi.addSpecializationXp(target.id, { trackType: track, amount: count, confirmation: "ADD SPECIALIZATION XP" })
      : await playersApi.addIntel(target.id, { amount: count, confirmation: "ADD INTEL" });
    if (response.supported === false) throw new Error(response.reason || "This is not available on this server.");
    return undefined;
  }

  async function submit() {
    setError("");
    const large = kind === "items" ? { name: item!.name, quantity: count, stackSize: item!.stackSize } : kind === "money" && currency === "ice" ? { name: "Processed Ice", quantity: count, stackSize: ICE_STACK } : null;
    if (large && !(await confirmLargeQuantities(confirmAction, [large]))) return;
    setProgress(0);
    const failed = await forEachTarget(targets, giveTo, setProgress);
    setProgress(null);
    onDone();
    const reached = targets.length - failed.length, shown = count.toLocaleString();
    if (failed.length) {
      // Whoever was reached leaves the list, so trying again never delivers twice.
      setTargets(failed.map(({ target }) => target));
      setError(`${reached ? `Delivered to ${reached} player${reached === 1 ? "" : "s"}. ` : ""}${failed.map(({ target, reason }) => `${target.name}: ${reason}`).join(" ")}`);
      return;
    }
    const relog = kind === "money" && currency !== "ice" || kind === "intel" || kind === "xp" && track !== CHARACTER_LEVEL;
    toast({ items: `${shown} × ${item?.name} Given`, money: `${shown} ${currencyName} Given`, xp: `${shown} XP Given`, water: "Water Given", intel: `${shown} Intel Given` }[kind], { text: `Delivered to ${targetNames(targets)}.${relog ? " Visible after the next login." : ""}` });
    onClose();
  }

  const Icon = KINDS.find(({ id }) => id === kind)!.icon;
  const chips = (values: number[]) => <div className="sp-flex">{values.map((value) => <button type="button" className="sp-btn sm" key={value} disabled={busy} onClick={() => setAmount(String(value))}>{value.toLocaleString()}</button>)}</div>;
  const number = (label: string, by: number, note?: ReactNode) => <div className="sp-field"><span>{label}</span><AmountStepper label={label} value={amount} by={by} disabled={busy} onChange={setAmount} />{quantity.ok ? note && <small>{note}</small> : <small className="sp-bad" role="alert">{quantity.message}</small>}</div>;
  const ready = targets.length > 0 && (kind === "water" || (quantity.ok && (kind !== "items" || item !== null)));
  return <Dialog title="Give…" width={620} className="sp-pl" dismissable={!busy} onClose={onClose} footer={<>
    <button type="button" className="sp-btn ghost" disabled={busy} onClick={onClose}>Cancel</button>
    <button type="button" className="sp-btn primary" disabled={busy || !ready} onClick={() => void submit()}>{busy ? <><span className="sp-spinner" aria-hidden="true" />Giving...{targets.length > 1 && ` ${progress! + 1} of ${targets.length}`}</> : <><Icon size={16} aria-hidden="true" />{targets.length ? `Give to ${targets.length === 1 ? targets[0].name : `${targets.length} Players`}` : "Choose a Player"}</>}</button></>}>
    <div className="sp-field"><span>To</span><div className="sp-flex sp-pl-to">{targets.map((target) => <button type="button" className="sp-pl-chip" key={target.id} aria-label={`Remove ${target.name}`} disabled={busy} onClick={() => setTargets(targets.filter(({ id }) => id !== target.id))}><span data-no-translate>{target.name}</span><X size={13} aria-hidden="true" /></button>)}
      <button type="button" className="sp-btn sm" aria-expanded={adding} disabled={busy} onClick={() => setAdding(!adding)}><Plus size={15} aria-hidden="true" />Add Player</button></div></div>
    {adding && <div className="sp-inset sp-stack sp-pl-add"><PlayerTiles selected={targets} disabled={busy} onChange={setTargets} hint="Online players are reached right away." /></div>}
    <Segments items={KINDS} value={kind} onChange={(next) => { if (!busy) changeKind(next); }} label="What to Give" />
    <div className="sp-stack">
      {kind === "items" && <><div className="sp-field"><span>Item</span><ItemTiles picked={(entry) => entry.id === item?.id} disabled={busy} onPick={chooseItem} /></div>{number("Quantity", 5)}
        <details className="sp-more"><summary>Grade</summary><label className="sp-field"><span>Grade</span><ItemGradeSelect value={grade} minGrade={catalogItemMinimumGrade(item)} disabled={busy || !item || item.takesGrade === false} onChange={setGrade} /><small>Only for weapons, armor and tools.</small></label></details></>}
      {kind === "money" && <><label className="sp-field"><span>Currency</span><select value={currency} disabled={busy} onChange={(event) => { setCurrency(event.target.value); setAmount(DEFAULTS.money); }}>{CURRENCIES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>{number("Amount", 1000, currency === "ice" ? "Given as an item. The player must be online." : "Visible after the next login.")}{chips([1000, 5000, 25000, 100000])}</>}
      {kind === "xp" && <><label className="sp-field"><span>Goes To</span><select value={track} disabled={busy} onChange={(event) => setTrack(event.target.value)}>{[CHARACTER_LEVEL, ...TRACKS].map((name) => <option key={name}>{name}</option>)}</select></label>{number("XP", 500, track === CHARACTER_LEVEL ? "The player must be online." : "The player must be offline. Visible after the next login.")}{chips([1000, 2500, 10000])}</>}
      {kind === "water" && <><p className="sp-note"><Droplet size={17} aria-hidden="true" /><span>Gives 10 water packs. The player must be online.</span></p><Setting id="give-containers" title="Fill Water Containers" note="Fills the container the character carries." checked={containers} disabled={busy} onChange={setContainers} /></>}
      {kind === "intel" && <>{number("Intel Points", 50, "Used to unlock research, up to the limit of the game. The player must be offline.")}{chips([50, 100, 500])}</>}
    </div>
    {error && <p className="sp-note bad" role="alert">{error}</p>}
  </Dialog>;
}

const MAX_MESSAGE = 500;

/** A private message. The server delivers it on the next login. */
export function MessageDialog({ players, onClose }: { players: PlayerTarget[]; onClose: () => void }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function send() {
    setBusy(true);
    setError("");
    try {
      await adminApi.queuePlayerLoginMessage(players.map(({ id }) => id), message);
      toast("Message Queued", { text: `Waiting for the next login of ${targetNames(players)}.` });
      onClose();
    } catch (failure) {
      setError(friendlyInlineError(failure));
      setBusy(false);
    }
  }
  return <Dialog title={`Message ${players.length === 1 ? players[0].name : `${players.length} Players`}`} className="sp-pl" dismissable={!busy} onClose={onClose} footer={<><button type="button" className="sp-btn ghost" disabled={busy} onClick={onClose}>Cancel</button><button type="button" className="sp-btn primary" disabled={busy || !message.trim()} onClick={() => void send()}><Send size={16} aria-hidden="true" />{busy ? "Sending..." : "Send Message"}</button></>}>
    <label className="sp-field"><span>Message</span><textarea rows={4} maxLength={MAX_MESSAGE} disabled={busy} value={message} placeholder="Write a private message" onChange={(event) => setMessage(event.target.value)} /><small>Players receive it on their next login.</small></label>{error && <p className="sp-note bad" role="alert">{error}</p>}
  </Dialog>;
}
