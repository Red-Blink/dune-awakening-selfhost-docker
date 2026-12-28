import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { bigintParam } from "../db.js";
import { rankFromSkillPoints } from "../duneDb.js";
import { researchDisplayName, xpToLevel } from "../duneDb/presentation.js";

const CURRENCIES = new Map([["Solaris", "Solari Credit"], ["HouseCredit", "House Credit"], ["1", "Scrip"]]);
const LIMITS = { inventory: 500, wallet: 32, research: 2000, skills: 500 };
const text = (value) => typeof value === "string" ? value.slice(0, 120) : "";
const array = (value) => Array.isArray(value) ? value : [];

// Same persisted fields for Console import receipts and observed game arrivals.
// Never emit the original stats object, which can include unrelated state.
export function arrivalAugments(stats, truncated = new Set()) {
  const data = stats?.FAugmentedItemStats?.[1];
  if (!data) return null;
  const applied = array(data.AppliedAugments);
  const grades = array(data.AppliedAugmentQualities);
  const rolls = array(data.AppliedAugmentRollData);
  if (applied.length > 24) truncated.add("inventory");
  return applied.slice(0, 24).map((augment, i) => {
    const raw = rolls[i]?.StatRolls;
    const values = array(raw);
    if (values.length > 24) truncated.add("inventory");
    return {
      name: text(typeof augment === "string" ? augment : augment?.Name),
      grade: Number.isFinite(grades[i]) ? grades[i] : null,
      rolls: values.slice(0, 24).map((value) => Number.isFinite(value) ? value : null),
      review: (raw != null && !Array.isArray(raw)) || values.some((value) => !Number.isFinite(value))
    };
  });
}

function loadCatalog(file) {
  try {
    const root = process.env.DUNE_DOCKER_DIR || process.env.RUNTIME_DIR || process.cwd();
    const rows = JSON.parse(readFileSync(resolve(root, "runtime/data", file), "utf8"));
    return new Map(rows.map((entry) => [entry.id, entry]));
  } catch {
    // The stored game keys still identify entries in a headless installation.
    return new Map();
  }
}
let items, modules;

function skillLabel({ key, points }) {
  const known = modules.get(key);
  const label = known?.name || key.replace(/^Skills\.[^.]+\./, "");
  const rank = rankFromSkillPoints(points, known);
  return text(known?.pointLadder?.length ? `${label} · Rank ${rank}` : `${label} · ${points} SP`);
}

function take(rows, section, truncated) {
  if (rows.length > LIMITS[section]) truncated.add(section);
  return rows.slice(0, LIMITS[section]);
}

// Resolve only the exact active state ID. An account may have an archived
// character and a replacement, with a completely different pawn and inventory.
export async function captureArrivalProfile(tx, characterId) {
  const id = bigintParam(characterId, "character ID");
  const schema = await tx.query(`select table_name, column_name, data_type,
      to_regprocedure('dune.get_solaris_id()') is not null as solaris_fn
    from information_schema.columns where table_schema = 'dune' and table_name = any($1::text[])`,
  [["player_state", "actors", "actor_fgl_entities", "fgl_entities", "player_virtual_currency_balances", "inventories", "items"]]);
  const columns = new Set(schema.rows.map((row) => `${row.table_name}.${row.column_name}`));
  const has = (table, ...names) => names.every((name) => columns.has(`${table}.${name}`));
  if (!has("player_state", "id", "character_name", "player_pawn_id", "player_controller_id")) return null;

  const wallet = has("player_virtual_currency_balances", "currency_id", "balance", "player_controller_id");
  const numericWallet = wallet && schema.rows.some((c) => c.table_name === "player_virtual_currency_balances"
    && c.column_name === "currency_id" && c.data_type === "smallint" && c.solaris_fn);
  const progression = has("actor_fgl_entities", "actor_id", "entity_id", "slot_name")
    && has("fgl_entities", "entity_id", "components");
  const actor = has("actors", "id");
  const research = actor && has("actors", "properties");
  const typed = has("inventories", "inventory_type");
  const inventory = has("inventories", "actor_id", "id") && has("items", "inventory_id", "template_id", "stack_size");
  const itemStats = has("items", "stats");

  // A single data statement gives all sections the same PostgreSQL snapshot,
  // even on READ COMMITTED. Only schema-supported tables enter the query.
  const { rows: [row] } = await tx.query(`
    select p.character_name as name,
      ${numericWallet ? "dune.get_solaris_id()::text" : "null"} as solari_key,
      ${inventory ? `exists (select 1 from dune.inventories
        where actor_id = p.player_pawn_id ${typed ? "and inventory_type = 0" : ""})` : "null"} as backpack,
      ${wallet ? `(select jsonb_agg(w) from (
        select currency_id::text as currency, balance::text as balance
        from dune.player_virtual_currency_balances
        where player_controller_id = p.player_controller_id
        order by currency_id limit ${LIMITS.wallet + 1}
      ) w)` : "null"} as wallet,
      ${progression ? `(select jsonb_build_object(
          'xp', fe.components #>> '{FLevelComponent,1,TotalXPEarned}',
          'skills', fe.components #> '{FLevelComponent,1,ModuleData}')
        from dune.actor_fgl_entities afe join dune.fgl_entities fe on fe.entity_id = afe.entity_id
        where afe.actor_id = p.player_pawn_id and afe.slot_name = 'DuneCharacter'
        order by afe.entity_id limit 1)` : "null"} as progress,
      ${research ? "a.properties #> '{TechKnowledgePlayerComponent,m_TechKnowledge,m_TechKnowledgeData}'" : "null"} as research,
      ${inventory ? `(select jsonb_agg(it) from (
        select i.template_id as template, i.stack_size::text as quantity,
          ${typed ? "inv.inventory_type in (1,15)" : "null"} as equipped,
          ${itemStats ? "i.stats -> 'FAugmentedItemStats'" : "null"} as augments
        from dune.inventories inv join dune.items i on i.inventory_id = inv.id
        where inv.actor_id = p.player_pawn_id
          ${typed ? "and inv.inventory_type in (0,1,15,30)" : ""}
        order by equipped desc, i.template_id, inv.id${has("items", "id") ? ", i.id" : ""}
        limit ${LIMITS.inventory + 1}
      ) it)` : "null"} as inventory
    from dune.player_state p
    ${actor ? "join dune.actors a on a.id = p.player_pawn_id" : ""}
    where p.id = $1::bigint and p.player_pawn_id > 0 and p.player_controller_id > 0
      ${has("player_state", "character_state") ? "and p.character_state::text = 'Active'" : ""}`, [id]);
  if (!row?.name) return null;
  // A pawn placeholder can precede both the backpack and progression links.
  // Retry that case. Keep partial observations when either section is ready.
  if (row.backpack === false && progression && !row.progress && !row.inventory) return null;
  items ??= loadCatalog("admin-items.json");
  modules ??= loadCatalog("admin-skill-modules.json");

  const truncated = new Set();
  const xp = /^\d{1,20}$/.test(row.progress?.xp) ? row.progress.xp : null;
  const skills = row.progress?.skills;
  const learned = skills && typeof skills === "object" && !Array.isArray(skills)
    ? Object.entries(skills).flatMap(([tag, data]) => {
      const key = /^\(TagName="(Skills\.[^"]+)"\)$/.exec(tag)?.[1];
      const points = Number(data?.SkillPointsSpent);
      return key && Number.isSafeInteger(points) && points > 0 ? [skillLabel({ key, points })] : [];
    }).sort() : null;
  const purchased = Array.isArray(row.research)
    ? [...new Set(row.research.filter((entry) => entry?.UnlockedState === "Purchased" && text(entry.ItemKey))
      .map((entry) => entry.ItemKey))].sort() : null;

  const carried = array(row.inventory);
  if (!row.backpack && carried.length) truncated.add("inventory");
  let coins = 0n;
  const visible = take(carried, "inventory", truncated).map((item) => {
    if (item.template === "SolarisCoin") {
      if (typeof item.quantity === "string" && /^-?\d+$/.test(item.quantity)) coins += BigInt(item.quantity);
      else truncated.add("inventory");
    }
    const name = text(items.get(item.template)?.name);
    return {
      template: text(item.template), ...(name ? { name } : {}), quantity: item.quantity,
      equipped: item.equipped,
      augments: arrivalAugments({ FAugmentedItemStats: item.augments }, truncated) || []
    };
  });
  return {
    name: text(row.name), xp, level: xp === null ? null : xpToLevel(Number(xp)),
    wallet: wallet ? take(array(row.wallet), "wallet", truncated).map(({ currency, balance }) => ({
      currency: currency === row.solari_key ? "Solari Credit" : CURRENCIES.get(currency) || text(currency), balance
    })) : null,
    coins: row.backpack && !truncated.has("inventory") ? coins.toString() : null,
    inventory: row.backpack || visible.length ? visible : null,
    skills: learned && take(learned, "skills", truncated),
    research: purchased && take(purchased, "research", truncated)
      .map((key) => text(researchDisplayName(key, (itemId) => items.get(itemId)?.name) || key)),
    truncated: [...truncated]
  };
}
