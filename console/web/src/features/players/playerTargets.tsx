import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { playersApi } from "../../api/players";
import { setupApi, type Task } from "../../api/setup";
import { catalogItemIsSchematic, grantItemDurability, itemGrade, type CatalogItem } from "../../components/common/ItemCatalog";
import { formatRelativeAge, parseDateValue } from "../../lib/display";
import { Avatar } from "../../spatial";
import { friendlyMapName } from "../maps/mapNames";
import { adminTaskFailureDetail, friendlyInlineError, playerAdmin_taskFailureMessage, playerAdmin_bulkItemFailure, playerAdmin_friendlyFailure } from "./playerAdminUtils";
import "./playerTargets.css";

/** One player an action can be sent to. Live commands take the action id, database writes the character's own id. */
export type PlayerTarget = { id: string; actionId: string; name: string; online: boolean; note: string };

export function playerTarget(row: Record<string, unknown>): PlayerTarget {
  const online = String(row.online_status || "").toLowerCase() === "online";
  const seen = parseDateValue(row.last_seen);
  return {
    id: String(row.actor_id || row.player_pawn_id || ""), actionId: String(row.action_player_id || ""), name: String(row.character_name || "").trim() || `Player ${String(row.actor_id || "")}`, online,
    note: online ? friendlyMapName(row.partitionMap || row.partition_map || row.map) || "Online" : seen ? `${formatRelativeAge(seen)} ago` : "Offline"
  };
}

// Mirrors planPlayerItemGrant in console/api/src/giveItemsSet.js.
export function itemUsesDatabaseGrant(item: { itemId?: string; id?: string; category?: string; source?: string; quality?: unknown; grade?: unknown; durability?: unknown; augments?: string[] }) {
  if (catalogItemIsSchematic(item)) return itemGrade(item) > 0;
  const id = String(item.itemId || item.id || "").trim();
  return itemGrade(item) > 0 || Boolean(item.augments?.length) || /augment/i.test(`${item.category || ""} ${item.source || ""}`) || /^T\d+_Augment_/i.test(id);
}

/** Gives one item to one player. Throws with a sentence that can be shown. */
export async function giveItemTo(target: PlayerTarget, item: CatalogItem, quantity: number, grade: number, history?: { historyScope: string; historyFriendly: string }) {
  const usesDatabase = itemUsesDatabaseGrant({ ...item, quality: grade }) || (!target.online && !catalogItemIsSchematic(item));
  if (!target.online && !usesDatabase) throw new Error(`${target.name} must be online to receive a Grade 0 schematic.`);
  const id = usesDatabase && target.id ? target.id : target.actionId;
  if (!id) throw new Error(`${target.name} has no ID that items can be sent to.`);
  let result;
  try {
    const items = [{ itemName: item.name, itemId: item.itemId || item.id, quantity, quality: grade, durability: grantItemDurability(), augments: [] }];
    result = await (history ? playersApi.giveItems(id, items, history) : playersApi.giveItems(id, items));
  } catch (error) {
    throw new Error(playerAdmin_friendlyFailure(error, "Give Items", target.name));
  }
  if (!result.ok) throw new Error(playerAdmin_bulkItemFailure(result.results));
}

/** Waits until a live command has really ended. Throws its reason when it failed. */
export async function settleTask(started: Task) {
  let task = started;
  for (let attempt = 0; attempt < 120 && !["succeeded", "failed", "cancelled"].includes(task.status); attempt += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, 500));
    task = (await setupApi.task(task.id)).task;
  }
  if (task.status !== "succeeded") throw new Error(adminTaskFailureDetail(task) || playerAdmin_taskFailureMessage(task));
}

/** Runs one action per player, one after another, and collects the reasons of those that failed. */
export async function forEachTarget(targets: PlayerTarget[], run: (target: PlayerTarget) => Promise<unknown>, onProgress?: (done: number) => void) {
  const failed: { target: PlayerTarget; reason: string }[] = [];
  for (const [index, target] of targets.entries()) {
    onProgress?.(index);
    try { await run(target); } catch (error) { failed.push({ target, reason: friendlyInlineError(error) }); }
  }
  return failed;
}

export const targetNames = (targets: PlayerTarget[]) => targets.length === 1 ? targets[0].name : `${targets.length} players`;
export const targetSummary = (targets: PlayerTarget[]) => targets.slice(0, 3).map(({ name }) => name).join(", ") + (targets.length > 3 ? ` and ${targets.length - 3} more` : "");

const SHOWN = 24;

/** Tiles of the players seen last, with a search over everybody. */
export function PlayerTiles({ selected, onChange, disabled, hint }: { selected: PlayerTarget[]; onChange: (next: PlayerTarget[]) => void; disabled?: boolean; hint: string }) {
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<{ query: string; players: PlayerTarget[]; total: number; error?: string } | null>(null);
  const [everyone, setEveryone] = useState<PlayerTarget[] | null>(null);
  const [busy, setBusy] = useState(false);
  const query = search.trim();
  const first = useRef(true);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await playersApi.list({ ...(query ? { q: query } : {}), status: "all", pageSize: SHOWN, sortColumn: "last_seen", sortDirection: "desc" }, { signal: controller.signal });
        if (!controller.signal.aborted) setFound({ query, players: response.rows.map(playerTarget).filter(({ id }) => id), total: Number(response.totalCount) || 0 });
      } catch (error) {
        if (!controller.signal.aborted) setFound({ query, players: [], total: 0, error: friendlyInlineError(error) });
      }
    }, first.current ? 0 : 200);
    first.current = false;
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query]);
  const current = found?.query === query ? found : null;
  const has = (target: PlayerTarget) => selected.some(({ id }) => id === target.id);
  // Whoever was chosen stays in view while the search shows somebody else.
  const shown = [...selected.filter((target) => !found?.players.some(({ id }) => id === target.id)), ...(found?.players || [])];
  const allChosen = Boolean(everyone?.length) && everyone!.length === selected.length && everyone!.every(has);
  async function chooseOnline() {
    if (allChosen) { onChange([]); return; }
    setBusy(true);
    try {
      const online = (await playersApi.online()).rows.map(playerTarget).filter(({ id }) => id);
      setEveryone(online);
      onChange(online);
    } catch (error) {
      setFound((state) => ({ query, players: state?.players || [], total: state?.total || 0, error: friendlyInlineError(error) }));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <div className="sp-flex between"><p className="muted sp-small">{hint}</p><button type="button" className="sp-btn sm" disabled={disabled || busy} onClick={() => void chooseOnline()}>{allChosen ? "Clear" : "Everyone Online"}</button></div>
    {((found?.total || 0) > SHOWN || query) && <input type="search" value={search} disabled={disabled} placeholder="Search Player" aria-label="Search Player" autoComplete="off" onChange={(event) => setSearch(event.target.value)} />}
    {current?.error && <p className="sp-note bad" role="alert">{current.error}</p>}
    <div className="sp-targets" aria-busy={!current}>{shown.map((target) => <button type="button" key={target.id} aria-pressed={has(target)} disabled={disabled} onClick={() => onChange(has(target) ? selected.filter(({ id }) => id !== target.id) : [...selected, target])}>
      <Avatar name={target.name} /><span><strong data-no-translate>{target.name}</strong><small className={target.online ? "sp-ok" : ""}>{target.note}</small></span><Check size={16} aria-hidden="true" /></button>)}</div>
    {!found ? <p className="muted loading-dots" role="status">Loading Players</p> : current && !current.error && !current.players.length && <p className="muted" role="status">{query ? "No player has this name." : "No players yet."}</p>}
  </>;
}
