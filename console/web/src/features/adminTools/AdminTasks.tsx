import { useState } from "react";
import { Gift, Megaphone, Minus, Plus } from "lucide-react";
import { adminApi } from "../../api/admin";
import { CatalogItemThumb, ItemGradeSelect, catalogItemMinimumGrade, type CatalogItem } from "../../components/common/ItemCatalog";
import { ItemTiles } from "../../components/common/ItemTiles";
import { confirmLargeQuantities, parseGiveQuantity, type GiveConfirm } from "../../components/common/itemGiveRules";
import { PlayerTiles, forEachTarget, giveItemTo, targetNames, targetSummary, type PlayerTarget } from "../players/playerTargets";
import { Banner, TaskFlow } from "./TaskFlow";

export type MapChatOption = { key: string; label: string; chatRegion: string; dimension: number; status: string; players: number };
type FlowProps = { origin: HTMLElement | null; onClose: () => void; onDone: () => Promise<unknown> | void };
const count = (value: number, word: string) => `${value.toLocaleString()} ${word}${value === 1 ? "" : "s"}`;

export function Amount({ label, value, by = 1, min = 1, max, onChange }: { label: string; value: string; by?: number; min?: number; max?: number; onChange: (value: string) => void }) {
  const step = (direction: number) => onChange(String(Math.min(max ?? Infinity, Math.max(min, (Number(value) || 0) + direction * by))));
  return <div className="sp-at-num"><button type="button" className="sp-btn ghost square" aria-label={`Less ${label}`} onClick={() => step(-1)}><Minus size={16} aria-hidden="true" /></button>
    <input className="sp-num" type="number" min={min} max={max} aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} /><button type="button" className="sp-btn ghost square" aria-label={`More ${label}`} onClick={() => step(1)}><Plus size={16} aria-hidden="true" /></button></div>;
}

export function GiveFlow({ origin, onClose, onDone, confirmAction }: FlowProps & { confirmAction: GiveConfirm }) {
  const [item, setItem] = useState<CatalogItem | null>(null);
  const [amount, setAmount] = useState("1");
  const [grade, setGrade] = useState("0");
  const [targets, setTargets] = useState<PlayerTarget[]>([]);
  const quantity = parseGiveQuantity(amount);
  // Values typed for one item never reach the next one.
  function choose(next: CatalogItem | null) { setItem(next); setAmount("1"); setGrade(String(catalogItemMinimumGrade(next))); }
  const what = item && quantity.ok ? `${quantity.value.toLocaleString()} × ${item.name}${Number(grade) ? `, Grade ${grade}` : ""}` : "";
  async function run() {
    if (!item || !quantity.ok || !targets.length) return null;
    if (!(await confirmLargeQuantities(confirmAction, [{ name: item.name, quantity: quantity.value, stackSize: item.stackSize }]))) return null;
    const failed = await forEachTarget(targets, (target) => giveItemTo(target, item, quantity.value, Number(grade), { historyScope: "admin-tools", historyFriendly: "Give Items" }));
    await onDone();
    if (failed.length) {
      // Whoever got the items leaves the selection, so trying again never delivers twice.
      setTargets(failed.map(({ target }) => target));
      throw new Error(`${failed.length < targets.length ? `Delivered to ${count(targets.length - failed.length, "player")}. ` : ""}${failed.map(({ target, reason }) => `${target.name}: ${reason}`).join(" ")}`);
    }
    return { title: "Items Delivered", text: `${what} for ${targetNames(targets)}.` };
  }
  return <TaskFlow icon={Gift} title="Give Items" text="Send items to one player, a few or everyone online." origin={origin} onClose={onClose} onReset={() => { choose(null); setTargets([]); }} busyLabel="Giving..." run={run}
    action={`Give to ${targets.length === 1 ? targets[0].name : count(targets.length, "Player")}`} steps={[
      { title: "What Should They Get?", ok: Boolean(item) && quantity.ok, summary: what, body: <><ItemTiles picked={(entry) => entry.id === item?.id} onPick={choose} />
        <div className="sp-form"><div className="sp-field"><span>Quantity</span><Amount label="Quantity" value={amount} onChange={setAmount} />{!quantity.ok && <small className="sp-bad" role="alert">{quantity.message}</small>}</div>
          <label className="sp-field"><span>Grade</span><ItemGradeSelect value={grade} minGrade={catalogItemMinimumGrade(item)} disabled={!item || item.takesGrade === false} onChange={setGrade} /><small>Only for weapons, armor and tools.</small></label></div></> },
      { title: "Who Gets It?", ok: targets.length > 0, summary: targetSummary(targets), body: <PlayerTiles selected={targets} onChange={setTargets} hint="Offline players find the items in their inventory on the next login." /> },
      { title: "Check and Send", ok: true, summary: "", body: item && <div className="sp-at-check"><CatalogItemThumb item={item} /><div><strong>{what}</strong><p className="muted">for {targetNames(targets)}{targets.length > 1 && quantity.ok && `, ${(quantity.value * targets.length).toLocaleString()} in total`}</p></div></div> }
    ]} />;
}

const ALL = "all";
/** Throws the server's reason when a message was accepted but not sent. */
function checkSent(result: { supported?: boolean; ok?: boolean; reason?: string; stderr?: string }) {
  if (result.supported === false || result.ok === false) throw new Error(result.reason || result.stderr || "The message could not be sent.");
}

export function BroadcastFlow({ origin, onClose, onDone, maps }: FlowProps & { maps: MapChatOption[] }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [seconds, setSeconds] = useState("30");
  const [where, setWhere] = useState(ALL);
  const map = maps.find((option) => option.key === where);
  const duration = Number(seconds), validDuration = Number.isInteger(duration) && duration >= 1 && duration <= 3600;
  const name = map ? map.label.replace(/ \([^()]*\)$/, "") : "All Maps";
  async function run() {
    checkSent(await (map ? adminApi.mapChat(map.chatRegion, map.dimension, body) : adminApi.broadcast(title, body, duration)));
    await onDone();
    return map ? { title: "Message Sent", text: `It is in the map chat of ${name}.` } : { title: "Broadcast Sent", text: "Everyone online sees it now." };
  }
  return <TaskFlow icon={Megaphone} title="Broadcast" text="Show a banner in the game right now." origin={origin} onClose={onClose} onReset={() => { setTitle(""); setBody(""); setSeconds("30"); setWhere(ALL); }} busyLabel="Sending..." action={map ? "Send to Map Chat" : "Send Broadcast"} run={run} steps={[
    { title: "What Do You Want to Say?", ok: Boolean(body.trim()), summary: title || body, body: <><label className="sp-field"><span>Title</span><input value={title} placeholder="Sandstorm Tonight" onChange={(event) => setTitle(event.target.value)} /></label>
      <label className="sp-field"><span>Message</span><textarea rows={4} value={body} placeholder="Message shown to online players" onChange={(event) => setBody(event.target.value)} /></label></> },
    { title: "Who Sees It?", ok: Boolean(map) || validDuration, summary: name, body: <><div className="sp-at-where">{[{ key: ALL, label: "All Maps", note: "Banner on the screen" }, ...maps.map((option) => ({ key: option.key, label: option.label.replace(/ \([^()]*\)$/, ""), note: `Map chat · ${count(option.players, "player")}` }))].map((option) => <button type="button" key={option.key} aria-pressed={where === option.key} onClick={() => setWhere(option.key)}><strong data-no-translate>{option.label}</strong><small>{option.note}</small></button>)}</div>
      {map ? <p className="muted">A single map gets the message in its chat, without the title.</p> : <div className="sp-field"><span>Visible for Seconds</span><Amount label="Seconds" value={seconds} by={5} max={3600} onChange={setSeconds} />{!validDuration && <small className="sp-bad" role="alert">Choose 1 to 3600 seconds.</small>}</div>}</> },
    { title: "Check and Send", ok: true, summary: "", body: <><Banner title={map ? "" : title} body={body} /><p className="muted">{map ? `Sent to the map chat of ${name}.` : `Visible for ${count(duration, "second")} in all maps.`}</p></> }
  ]} />;
}
