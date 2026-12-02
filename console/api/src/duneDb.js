import { assertIdentifier, bigintParam, intParam, isReadOnlySql, quoteIdentifier, quoteQualified, rowsResult } from "./db.js";
import { getBridgeRequestSummary } from "./audit.js";
import { resolveMapCombatState } from "./services/mapCombatState.js";
import { resolvePorts } from "./config.js";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { redact } from "./redact.js";
import { itemImagePath, isDirectCustomizationUnlock } from "./adminCatalog.js";
import { clampInt, writeJsonAtomic } from "./jsonStore.js";
import { isFiefClaimPlaceable } from "./blueprintSafety.js";
import { journeyCards, planJourneyChange } from "./duneDb/journeyProgress.js";
import { withLiveMapSector } from "./liveMapSector.js";
import { POLAR_SINK_REGIONS } from "./polarSinkRegions.js";
import { renderPlayerMessageTemplate } from "./services/messageTemplate.js";
import { CARE_PACKAGE_SERVER_PERSONA, FUNCOM_GM_PERSONA, MESSAGE_OF_THE_DAY_PERSONA } from "./systemPersonas.js";
import {
  craftingRecipeCatalogRows,
  compareJourneyCatalogOrder,
  factionIdByName,
  factionProgressionRankLimit,
  factionProgressionRepairPlan,
  factionReputationEstimatedRank,
  factionTierBumps,
  factionDisplayName,
  journeyDepth,
  journeyDisplayName,
  journeyParentId,
  tagsForJourneyNodeSubtree,
  recipeCategory,
  recipeDisplayName,
  repairTarget,
  researchCategory,
  researchDisplayName,
  researchProductGroup,
  researchRecipeId,
  researchStackOf,
  researchTab,
  researchTabEntries,
  researchTabInfo,
  researchType,
  tutorialStatus,
  validateMapName,
  validateRecipeId,
  validateResearchKey,
  validateTemplateId,
  specializationXpToLevel,
  xpToLevel
} from "./duneDb/presentation.js";
import { researchStackMembers } from "./duneDb/researchWaterDisciplineTab.js";
import {
  findResearchLock,
  researchGroupMembers,
  researchKeysForUnlockId,
  researchLockError
} from "./duneDb/researchLock.js";

const MAX_INTEL_POINTS = 2779;
const VITALITY_HEALTH_TIERS = [
  { level: 6, bonus: 15 },
  { level: 26, bonus: 5 },
  { level: 56, bonus: 5 },
  { level: 77, bonus: 25 },
  { level: 91, bonus: 5 }
];
const BASE_MAX_HEALTH = 150;
const BASE_MAX_HYDRATION = 100;
const BASE_MAX_ADDICTION = 10;
// Sunstroke: the HeatExhaustion bar fills to HeatstrokeMax (100, DT_HydrationAttributes)
// and Sunstroke starts at HeatstrokeThreshold (100).
const BASE_MAX_HEAT_EXHAUSTION = 100;
// Cold (game 1.6.0): ColdLevelCurrent / ColdLevelMax is the Frostbite bar. The game data has
// no default for ColdLevelMax; 100 is inferred from the percentage-point effects, so it is
// only used when the save does not hold a maximum. DA_ColdDebuffSettings starts stage 1 at
// 33% and stage 2 at 70%; the Frostbite stage (health loss) is taken to start at a full bar.
const BASE_MAX_COLD_LEVEL = 100;
export const FROSTBITE_THRESHOLDS = Object.freeze([0.33, 0.7]);
const FROSTBITE_STAGE_NAMES = ["None", "Cold", "Deep Cold", "Frostbite"];
export function frostbiteStage(coldLevel, maxColdLevel) {
  if (coldLevel === null || !(maxColdLevel > 0)) return null;
  const ratio = coldLevel / maxColdLevel;
  if (ratio >= 1) return 3;
  if (ratio >= FROSTBITE_THRESHOLDS[1]) return 2;
  if (ratio >= FROSTBITE_THRESHOLDS[0]) return 1;
  return 0;
}
const journeyTechGroups = {
  DA_GRP_CrudeStillsuit: [
    "LeakyStillsuit_Top_Recipe",
    "LeakyStillsuit_Boots_Recipe",
    "LeakyStillsuit_Gloves_Recipe",
    "LeakyStillsuit_Mask_Recipe"
  ],
  DA_GRP_Treadwheel4: [
    "TreadwheelHull_4_Recipe",
    "TreadwheelChassis_4_Recipe",
    "TreadwheelGenerator_4_Recipe",
    "TreadwheelEngine_4_Recipe",
    "TreadwheelLocomotion_4_Recipe",
    "TreadwheelPassenger_1_Recipe",
    "TreadwheelScanner_2_Recipe",
    "TreadwheelBoost_4_Recipe",
    "TreadwheelInventory_2_Recipe"
  ],
};

function maxHealthForCombatLevel(combatLevel) {
  return VITALITY_HEALTH_TIERS.reduce((total, tier) => (combatLevel >= tier.level ? total + tier.bonus : total), BASE_MAX_HEALTH);
}
const MAX_TABLE_PREVIEW_ROWS = 10000;
const INVENTORY_EDITABLE_COLUMNS = new Set(["stack_size", "quality_level", "position_index", "current_durability"]);
let craftingRecipeCatalogCache = null;
let adminItemMetadataCache = null;
let mapRegionNamesCache = null;
let augmentCompatibilityCache = null;
const PLAYER_TARGET_CACHE_TTL_MS = 3000;
const playerTargetCache = new Map(); // id -> { promise, expiresAt }
const queueFileCache = new Map(); // path -> { stats, parsed }

function readCachedQueueJson(file) {
  let stats;
  try {
    stats = statSync(file, { bigint: true });
  } catch (error) {
    if (error && error.code === "ENOENT") {
      queueFileCache.delete(file);
      return null;
    }
    throw error;
  }
  const cached = queueFileCache.get(file);
  if (cached && ["dev", "ino", "mtimeNs", "ctimeNs", "size"].every(key => cached.stats[key] === stats[key])) {
    return cached.parsed;
  }
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  queueFileCache.set(file, { stats, parsed });
  return parsed;
}

export class UnsupportedCapabilityError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "UnsupportedCapabilityError";
    this.unsupported = true;
    this.details = details;
  }
}

export async function dbStatus(db) {
  const result = await db.query("select current_user, current_database(), version()");
  const tables = await db.query("select count(*)::int as count from information_schema.tables where table_schema = 'dune'");
  const host = String(db.config?.host || "");
  const loopbackOnly = ["127.0.0.1", "::1", "localhost"].includes(host.toLowerCase());
  return {
    connected: true,
    config: db.config,
    server: result.rows[0],
    duneTableCount: tables.rows[0]?.count ?? 0,
    usesDefaultPassword: process.env.DUNE_DB_PASSWORD ? process.env.DUNE_DB_PASSWORD === "dune" : true,
    sshTunnelAccess: {
      available: loopbackOnly && Number.isInteger(Number(db.config?.port)),
      loopbackOnly,
      host: loopbackOnly ? host : "",
      port: loopbackOnly ? Number(db.config.port) : null,
      database: String(db.config?.database || result.rows[0]?.current_database || "dune"),
      user: String(db.config?.user || result.rows[0]?.current_user || "dune")
    }
  };
}

export async function changeDunePassword(db, password) {
  const quoted = await db.query("select quote_literal($1::text) as password", [String(password)]);
  await db.query(`alter role dune with password ${quoted.rows[0].password}`);
  return { ok: true, user: "dune" };
}

export async function listSchemas(db) {
  const result = await db.query("select schema_name from information_schema.schemata order by schema_name");
  return result.rows.map((row) => row.schema_name);
}

export async function listRoutines(db, schema = "dune", search = "") {
  assertIdentifier(schema, "schema");
  const term = String(search || "").trim();
  if (term.length > 120) throw new Error("Routine search is too long");
  const result = await db.query(`
    select p.oid::bigint::text as oid,
           n.nspname as schema,
           p.proname as name,
           case p.prokind when 'p' then 'procedure' else 'function' end as kind,
           pg_get_function_identity_arguments(p.oid) as arguments,
           case when p.prokind = 'p' then null else pg_get_function_result(p.oid) end as result_type,
           l.lanname as language,
           pg_get_userbyid(p.proowner) as owner,
           coalesce(obj_description(p.oid, 'pg_proc'), '') as description
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_language l on l.oid = p.prolang
    where n.nspname = $1
      and p.prokind in ('f', 'p')
      and ($2 = '' or p.proname ilike '%' || $2 || '%' or pg_get_function_identity_arguments(p.oid) ilike '%' || $2 || '%')
    order by p.proname, pg_get_function_identity_arguments(p.oid)
    limit 500`, [schema, term]);
  return result.rows;
}

export async function routineDefinition(db, oid) {
  const safeOid = intParam(oid, "routine oid", 1, 4294967295);
  const result = await db.query(`
    select p.oid::bigint::text as oid,
           n.nspname as schema,
           p.proname as name,
           case p.prokind when 'p' then 'procedure' else 'function' end as kind,
           pg_get_function_identity_arguments(p.oid) as arguments,
           pg_get_functiondef(p.oid) as definition
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where p.oid = $1::oid and p.prokind in ('f', 'p')`, [safeOid]);
  if (!result.rows[0]) throw new Error("Routine not found");
  return result.rows[0];
}

export async function listTables(db, schema = "dune", options = {}) {
  assertIdentifier(schema, "schema");
  if (options?.approximate === true) {
    const approx = await db.query(`
      select t.table_schema as schema,
             t.table_name as name,
             greatest(coalesce(s.n_live_tup, c.reltuples::bigint, 0), 0)::bigint::text as row_count
      from information_schema.tables t
      left join pg_namespace n on n.nspname = t.table_schema
      left join pg_class c on c.relnamespace = n.oid and c.relname = t.table_name and c.relkind in ('r', 'p')
      left join pg_stat_user_tables s on s.relid = c.oid
      where t.table_type = 'BASE TABLE' and t.table_schema = $1
      order by t.table_name`, [schema]);
    return approx.rows.map((row) => ({
      schema: row.schema,
      name: row.name,
      row_count: String(row.row_count ?? "0")
    }));
  }
  const result = await db.query(`
    select t.table_schema as schema,
           t.table_name as name
    from information_schema.tables t
    where t.table_type = 'BASE TABLE' and t.table_schema = $1
    order by t.table_name`, [schema]);
  if (result.rows.length === 0) return [];
  if (result.rows.length === 1) {
    const row = result.rows[0];
    const safe = quoteQualified(row.schema, row.name);
    const count = await db.query(`select count(*)::bigint as row_count from ${safe}`);
    return [{ ...row, row_count: count.rows[0]?.row_count ?? "0" }];
  }
  const unionParts = result.rows.map((row, index) => {
    const safe = quoteQualified(row.schema, row.name);
    return `select ${index}::int as table_idx, (select count(*)::bigint from ${safe}) as row_count`;
  });
  const batched = await db.query(unionParts.join(" union all "));
  if (Array.isArray(batched?.rows) && batched.rows.some((r) => r && Object.prototype.hasOwnProperty.call(r, "table_idx"))) {
    const countsByIdx = new Map(batched.rows.map((r) => [Number(r.table_idx), r.row_count ?? "0"]));
    return result.rows.map((row, index) => ({
      ...row,
      row_count: String(countsByIdx.get(index) ?? "0")
    }));
  }
  const rows = [];
  for (const row of result.rows) {
    const safe = quoteQualified(row.schema, row.name);
    const count = await db.query(`select count(*)::bigint as row_count from ${safe}`);
    rows.push({ ...row, row_count: count.rows[0]?.row_count ?? "0" });
  }
  return rows;
}

export async function tableColumns(db, schema, table) {
  assertIdentifier(schema, "schema");
  assertIdentifier(table, "table");
  const result = await db.query(`
    select column_name as name, data_type, is_nullable, column_default
    from information_schema.columns
    where table_schema = $1 and table_name = $2
    order by ordinal_position`, [schema, table]);
  return result.rows;
}

async function tablePrimaryKeyColumns(db, schema, table) {
  assertIdentifier(schema, "schema");
  assertIdentifier(table, "table");
  const result = await db.query(`
    select a.attname as name
    from pg_index i
    join pg_class c on c.oid = i.indrelid
    join pg_namespace n on n.oid = c.relnamespace
    join unnest(i.indkey) with ordinality as k(attnum, ordinality) on true
    join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
    where n.nspname = $1 and c.relname = $2 and i.indisprimary
    order by k.ordinality`, [schema, table]);
  return result.rows.map((row) => row.name).filter(Boolean);
}

const MAX_FILTER_TERMS = 20;

function validateFilterTree(tree) {
  if (tree === null || tree === undefined) return null;
  if (!Array.isArray(tree) || !tree.length) throw new Error("Invalid filter");
  let totalTerms = 0;
  for (const group of tree) {
    if (!Array.isArray(group) || !group.length) throw new Error("Invalid filter");
    for (const term of group) {
      if (!term || (term.type !== "text" && term.type !== "column")) throw new Error("Invalid filter");
      if (term.type === "column" && !String(term.column || "")) throw new Error("Invalid filter");
      if (typeof term.value !== "string") throw new Error("Invalid filter");
      totalTerms += 1;
    }
  }
  if (totalTerms > MAX_FILTER_TERMS) throw new Error("Too many filter conditions");
  return tree;
}

function escapeLikeValue(value) {
  return String(value).replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

async function buildFilterWhereClause(db, schema, table, filterTree) {
  const validated = validateFilterTree(filterTree);
  if (!validated) return { sql: "", params: [] };
  const columnNames = (await tableColumns(db, schema, table)).map((column) => column.name);
  const params = [];
  const orGroups = validated.map((group) => {
    const andTerms = group.map((term) => {
      if (term.type === "column") {
        const matched = columnNames.find((name) => name.toLowerCase() === String(term.column).toLowerCase());
        if (!matched) return "false";
        params.push(term.value);
        return `lower(${quoteIdentifier(matched)}::text) = lower($${params.length})`;
      }
      const likeValue = `%${escapeLikeValue(term.value)}%`;
      const conditions = columnNames.map((name) => {
        params.push(likeValue);
        return `${quoteIdentifier(name)}::text ILIKE $${params.length}`;
      });
      return conditions.length ? `(${conditions.join(" or ")})` : "false";
    });
    return `(${andTerms.join(" and ")})`;
  });
  return { sql: ` where ${orGroups.join(" or ")}`, params };
}

export async function tableCount(db, schema, table, filterTree = null) {
  const safe = quoteQualified(schema, table);
  const { sql: whereSql, params } = await buildFilterWhereClause(db, schema, table, filterTree);
  const result = await db.query(`select count(*)::bigint as count from ${safe}${whereSql}`, params);
  return { schema, table, count: result.rows[0]?.count ?? "0" };
}

export async function tablePreview(db, schema, table, limit = 50, offset = 0, filterTree = null) {
  const safe = quoteQualified(schema, table);
  const maxLimit = intParam(limit, "limit", 1, MAX_TABLE_PREVIEW_ROWS);
  const safeOffset = intParam(offset, "offset", 0);
  const primaryKeys = await tablePrimaryKeyColumns(db, schema, table);
  const rowIdSql = primaryKeys.length
    ? `json_build_object('pk', json_build_object(${primaryKeys.map((key) => `'${key}', ${quoteIdentifier(key)}`).join(", ")}))::text`
    : "ctid::text";
  const orderSql = primaryKeys.length
    ? ` order by ${primaryKeys.map((key) => quoteIdentifier(key)).join(", ")}`
    : " order by ctid";
  const { sql: whereSql, params: whereParams } = await buildFilterWhereClause(db, schema, table, filterTree);
  const result = await db.query(`select ${rowIdSql} as __rowid, * from ${safe}${whereSql}${orderSql} limit $${whereParams.length + 1} offset $${whereParams.length + 2}`, [...whereParams, maxLimit, safeOffset]);
  return { schema, table, limit: maxLimit, offset: safeOffset, ...rowsResult(result) };
}

export async function updateTableRow(db, schema, table, rowId, values = {}) {
  assertIdentifier(schema, "schema");
  assertIdentifier(table, "table");
  const safe = quoteQualified(schema, table);
  const rowRef = await rowReference(db, schema, table, rowId);
  const columns = await tableColumns(db, schema, table);
  const editable = new Map(columns.map((column) => [column.name, column]));
  const entries = Object.entries(values || {}).filter(([key]) => key !== "__rowid" && editable.has(key));
  if (!entries.length) throw new Error("No editable column values were provided");
  if (entries.length > 100) throw new Error("Too many columns in one row update");

  if (schema === "dune" && table === "player_virtual_currency_balances" && Object.prototype.hasOwnProperty.call(values, "balance")) {
    return updateCurrencyBalanceViaGameFunction(db, safe, rowRef, values);
  }

  const itemEditMessage = schema === "dune" && table === "items" ? await manualItemEditMessage(db, safe, rowRef) : undefined;
  const assignments = entries.map(([key], index) => `${quoteIdentifier(key)} = $${index + 1}`);
  const params = entries.map(([key, value]) => normalizeEditableValue(value, editable.get(key)));
  const whereParams = rowRef.params.map((value) => normalizeEditableValue(value));
  const result = await withKnownLiveRefresh(db, () => db.query(`update ${safe} set ${assignments.join(", ")} where ${rowWhereSql(rowRef, params.length)}`, [...params, ...whereParams]), {
    features: liveRefreshFeaturesForTable(schema, table, entries.map(([key]) => key))
  });
  return { ok: true, updatedRows: result.rowCount || 0, schema, table, message: result.rowCount ? itemEditMessage : undefined };
}

export async function listSpicefieldTypes(db) {
  if (await tableExists(db, "spicefield_types")) {
    const result = await db.query(`
      select spicefield_type_id,
             map_name,
             field_type,
             dimension_index,
             max_globally_active,
             max_globally_primed,
             current_globally_active,
             current_globally_primed,
             is_spawning_active,
             global_spawn_weight
      from dune.spicefield_types
      order by map_name, dimension_index, field_type, spicefield_type_id`);
    return { capabilities: { spicefields: true, spicefieldTuning: true }, mode: "legacy", rows: result.rows, activeFields: [] };
  }
  if (!(await tableExists(db, "resourcefield_state"))) {
    return unsupported("spicefields", ["dune.resourcefield_state"]);
  }
  const columns = await columnsFor(db, "resourcefield_state");
  const spiceFilter = columns.has("field_kind_id") ? "field_kind_id = 1" : "value_remaining <> 60000";
  const result = await db.query(`
    select field_id::text as field_id,
           map as map_name,
           dimension_index,
           spawn_time,
           value_remaining,
           case
             when value_remaining > 150000 then 'Large'
             when value_remaining > 5000 then 'Medium'
             else 'Small'
           end as field_type
      from dune.resourcefield_state
     where ${spiceFilter}
     order by map, dimension_index, field_id`);
  return {
    capabilities: { spicefields: true, spicefieldTuning: false },
    mode: "resourcefields",
    rows: [],
    activeFields: result.rows.map((row) => ({
      ...row,
      dimension_index: Number(row.dimension_index),
      spawn_time: Number(row.spawn_time),
      value_remaining: Number(row.value_remaining)
    }))
  };
}

export async function updateSpicefieldType(db, typeId, values = {}) {
  if (!(await tableExists(db, "spicefield_types"))) return unsupported("spicefields", ["dune.spicefield_types"]);
  const id = intParam(typeId, "spicefield type id", 1);
  const entries = [];
  if (Object.prototype.hasOwnProperty.call(values, "max_globally_active")) {
    entries.push(["max_globally_active", intParam(values.max_globally_active, "max active", 0, 10000)]);
  }
  if (Object.prototype.hasOwnProperty.call(values, "max_globally_primed")) {
    entries.push(["max_globally_primed", intParam(values.max_globally_primed, "max primed", 0, 10000)]);
  }
  if (Object.prototype.hasOwnProperty.call(values, "is_spawning_active")) {
    entries.push(["is_spawning_active", normalizeBooleanInput(values.is_spawning_active, "spawning active")]);
  }
  if (Object.prototype.hasOwnProperty.call(values, "global_spawn_weight")) {
    entries.push(["global_spawn_weight", numberParam(values.global_spawn_weight, "spawn weight", 0, 100000)]);
  }
  if (!entries.length) {
    const error = new Error("No spice field values were provided.");
    error.statusCode = 400;
    throw error;
  }
  const assignments = entries.map(([key], index) => `${quoteIdentifier(key)} = $${index + 1}`);
  const params = entries.map(([, value]) => value);
  const result = await db.query(`
    update dune.spicefield_types
       set ${assignments.join(", ")}
     where spicefield_type_id = $${params.length + 1}
     returning spicefield_type_id,
               map_name,
               field_type,
               dimension_index,
               max_globally_active,
               max_globally_primed,
               current_globally_active,
               current_globally_primed,
               is_spawning_active,
               global_spawn_weight`, [...params, id]);
  if (!result.rowCount) {
    const error = new Error(`Spice field type ${id} was not found.`);
    error.statusCode = 404;
    throw error;
  }
  return { ok: true, updatedRows: result.rowCount || 0, row: result.rows[0] };
}

export async function landsraadOverview(db) {
  if (!(await tableExists(db, "landsraad_decree_term")) || !(await tableExists(db, "landsraad_tasks"))) {
    return unsupported("landsraad", ["dune.landsraad_decree_term", "dune.landsraad_tasks"]);
  }

  const hasDecrees = await tableExists(db, "landsraad_decrees");
  const hasRewards = await tableExists(db, "landsraad_task_rewards");
  const hasFactionContributions = await tableExists(db, "landsraad_task_faction_contributions");
  const termColumns = await columnsFor(db, "landsraad_decree_term");
  const taskColumns = await columnsFor(db, "landsraad_tasks");
  const termResult = await db.query(`
    select t.term_id,
           ${termColumns.has("start_time") ? "t.start_time::text" : "''"} as start_time,
           ${termColumns.has("end_time") ? "t.end_time::text" : "''"} as end_time,
           ${termColumns.has("test_term") ? "coalesce(t.test_term, false)" : "false"} as test_term,
           ${termColumns.has("reigning_faction_id") ? "coalesce(rf.name, '')" : "''"} as reigning_faction,
           ${termColumns.has("active_decree_id") ? "coalesce(ad.decree_name, '')" : "''"} as active_decree,
           ${termColumns.has("elected_decree_id") ? "coalesce(ed.decree_name, '')" : "''"} as elected_decree,
           ${termColumns.has("winning_faction_id") ? "coalesce(wf.name, '')" : "''"} as winning_faction
    from dune.landsraad_decree_term t
    ${termColumns.has("reigning_faction_id") ? "left join dune.factions rf on rf.id = t.reigning_faction_id" : ""}
    ${termColumns.has("active_decree_id") ? "left join dune.landsraad_decrees ad on ad.id = t.active_decree_id" : ""}
    ${termColumns.has("elected_decree_id") ? "left join dune.landsraad_decrees ed on ed.id = t.elected_decree_id" : ""}
    ${termColumns.has("winning_faction_id") ? "left join dune.factions wf on wf.id = t.winning_faction_id" : ""}
    order by t.term_id desc
    limit 1`);
  const term = termResult.rows[0] || null;

  const decrees = hasDecrees ? (await db.query(`
    select id,
           decree_name as name,
           coalesce(weight, 0) as weight,
           coalesce(disabled, false) as disabled
    from dune.landsraad_decrees
    order by id`)).rows : [];

  let tasks = [];
  let rewards = [];
  if (term) {
    const taskSelects = [
      "t.id::text as task_id",
      taskColumns.has("board_index") ? "coalesce(t.board_index, 0) as board_index" : "0 as board_index",
      taskColumns.has("house_name") ? "coalesce(t.house_name, '') as house_name" : "'' as house_name",
      taskColumns.has("house_name") ? "regexp_replace(coalesce(t.house_name, ''), '^DA_House', '') as display_name" : "'' as display_name",
      taskColumns.has("goal_amount") ? "coalesce(t.goal_amount, 0)::int as goal_amount" : "0 as goal_amount",
      taskColumns.has("completed") ? "coalesce(t.completed, false) as completed" : "false as completed",
      taskColumns.has("winning_faction_id") ? "coalesce(wf.name, '') as winning_faction" : "'' as winning_faction",
      taskColumns.has("sysselraad") ? "coalesce(t.sysselraad, false) as sysselraad" : "false as sysselraad",
      hasFactionContributions ? "coalesce(sum(fc.amount), 0)::real as faction_progress" : "0::real as faction_progress"
    ];
    const joins = [
      taskColumns.has("winning_faction_id") ? "left join dune.factions wf on wf.id = t.winning_faction_id" : "",
      hasFactionContributions ? "left join dune.landsraad_task_faction_contributions fc on fc.task_id = t.id" : ""
    ].filter(Boolean).join("\n");
    const groupBy = hasFactionContributions
      ? `group by ${taskSelects
        .filter((select) => !select.includes("sum("))
        .map((select) => select.split(/\s+as\s+/i)[0])
        .join(", ")}`
      : "";
    tasks = (await db.query(`
      select ${taskSelects.join(",\n             ")}
      from dune.landsraad_tasks t
      ${joins}
      where t.term_id = $1
      ${groupBy}
      order by ${taskColumns.has("board_index") ? "coalesce(t.board_index, 0)" : "t.id::text"}, t.id::text`, [term.term_id])).rows;

    if (hasRewards) {
      rewards = (await db.query(`
        select r.ctid::text as row_locator,
               r.task_id::text as task_id,
               r.threshold::int as threshold,
               coalesce(r.template_id, '') as template_id,
               coalesce(r.amount, 0)::int as amount
        from dune.landsraad_task_rewards r
        join dune.landsraad_tasks t on t.id = r.task_id
        where t.term_id = $1
        order by ${taskColumns.has("board_index") ? "coalesce(t.board_index, 0)" : "t.id"}, r.task_id, r.threshold`, [term.term_id])).rows;
    }
  }

  return {
    capabilities: {
      landsraad: true,
      decrees: hasDecrees,
      rewards: hasRewards,
      factionContributions: hasFactionContributions,
      playerContributions: await tableExists(db, "landsraad_task_player_contributions"),
      guildContributions: await tableExists(db, "landsraad_task_guild_contributions")
    },
    term,
    decrees,
    tasks,
    rewards
  };
}

export async function updateLandsraadTaskGoal(db, taskId, goalAmount) {
  await requireCapability(await tableExists(db, "landsraad_tasks"), "Landsraad task goals require dune.landsraad_tasks.");
  const id = intParam(taskId, "task id", 1);
  const goal = intParam(goalAmount, "goal amount", 0, 2147483647);
  const result = await db.query(`
    update dune.landsraad_tasks
       set goal_amount = $1
     where id = $2
     returning id::text as task_id, goal_amount::int`, [goal, id]);
  if (!result.rowCount) {
    const error = new Error(`Landsraad task ${id} was not found.`);
    error.statusCode = 404;
    throw error;
  }
  return { ok: true, updatedRows: result.rowCount || 0, row: result.rows[0] };
}

export async function updateLandsraadTermTaskGoals(db, termId, goalAmount) {
  await requireCapability(await tableExists(db, "landsraad_tasks"), "Landsraad task goals require dune.landsraad_tasks.");
  const id = intParam(termId, "term id", 1);
  const goal = intParam(goalAmount, "goal amount", 0, 2147483647);
  const result = await db.query(`
    update dune.landsraad_tasks
       set goal_amount = $1
     where term_id = $2`, [goal, id]);
  return { ok: true, updatedRows: result.rowCount || 0, termId: id, goalAmount: goal };
}

export async function applyLandsraadMilestonePreset(db, values = {}) {
  await requireCapability(await tableExists(db, "landsraad_tasks"), "Landsraad milestone presets require dune.landsraad_tasks.");
  await requireCapability(await tableExists(db, "landsraad_task_rewards"), "Landsraad milestone presets require dune.landsraad_task_rewards.");
  if (typeof db.transaction !== "function") throw new Error("Landsraad milestone presets require rollback-safe transaction support.");

  const goalAmount = intParam(values.goalAmount, "Landsraad goal amount", 0, 2147483647);
  const thresholds = normalizeLandsraadThresholds(values.thresholds);
  const termResult = await db.query(`
    select term_id::text as term_id
    from dune.landsraad_decree_term
    order by term_id desc
    limit 1`);
  const termId = termResult.rows[0]?.term_id;
  if (!termId) return { ok: true, applied: false, reason: "No current Landsraad term is available yet." };

  const readiness = await landsraadMilestoneReadiness(db, termId, thresholds.length);
  if (!readiness.ready) return { ok: true, applied: false, termId, ...readiness };

  return db.transaction(async (tx) => {
    const currentTerm = await tx.query(`
      select term_id::text as term_id
      from dune.landsraad_decree_term
      order by term_id desc
      limit 1
      for update`);
    if (currentTerm.rows[0]?.term_id !== termId) {
      return { ok: true, applied: false, termId: currentTerm.rows[0]?.term_id || null, reason: "The Landsraad term changed while the preset was being applied." };
    }

    const currentReadiness = await landsraadMilestoneReadiness(tx, termId, thresholds.length);
    if (!currentReadiness.ready) return { ok: true, applied: false, termId, ...currentReadiness };

    const maximumResult = await tx.query(`
      select coalesce(max(r.threshold), 0)::bigint as maximum
      from dune.landsraad_task_rewards r
      join dune.landsraad_tasks t on t.id = r.task_id
      where t.term_id = $1`, [termId]);
    const maximum = Math.max(Number(maximumResult.rows[0]?.maximum || 0), ...thresholds);
    const temporaryBase = maximum + 1;
    if (!Number.isSafeInteger(temporaryBase) || temporaryBase + thresholds.length > 2147483647) {
      throw new Error("Current Landsraad thresholds are too large to update safely.");
    }

    const goals = await tx.query(`
      update dune.landsraad_tasks
         set goal_amount = $1
       where term_id = $2`, [goalAmount, termId]);
    const staged = await tx.query(`
      with ranked as (
        select r.ctid as row_locator,
               row_number() over (partition by r.task_id order by r.threshold, r.ctid)::int as tier
        from dune.landsraad_task_rewards r
        join dune.landsraad_tasks t on t.id = r.task_id
        where t.term_id = $1
      )
      update dune.landsraad_task_rewards r
         set threshold = $2 + ranked.tier
        from ranked
       where r.ctid = ranked.row_locator`, [termId, temporaryBase]);

    let rewardsUpdated = 0;
    for (let index = 0; index < thresholds.length; index += 1) {
      const updated = await tx.query(`
        update dune.landsraad_task_rewards r
           set threshold = $1
          from dune.landsraad_tasks t
         where t.id = r.task_id
           and t.term_id = $2
           and r.threshold = $3`, [thresholds[index], termId, temporaryBase + index + 1]);
      rewardsUpdated += updated.rowCount || 0;
    }

    if ((staged.rowCount || 0) !== rewardsUpdated) {
      throw new Error("Not every Landsraad reward milestone could be updated safely.");
    }
    return {
      ok: true,
      applied: true,
      termId,
      goalAmount,
      thresholds,
      tasksUpdated: goals.rowCount || 0,
      rewardsUpdated
    };
  });
}

async function landsraadMilestoneReadiness(db, termId, expectedTierCount) {
  const result = await db.query(`
    select count(*)::int as task_count,
           coalesce(min(reward_count), 0)::int as minimum_tiers,
           coalesce(max(reward_count), 0)::int as maximum_tiers
    from (
      select t.id, count(r.*)::int as reward_count
      from dune.landsraad_tasks t
      left join dune.landsraad_task_rewards r on r.task_id = t.id
      where t.term_id = $1
      group by t.id
    ) current_tasks`, [termId]);
  const row = result.rows[0] || {};
  const taskCount = Number(row.task_count || 0);
  const minimumTiers = Number(row.minimum_tiers || 0);
  const maximumTiers = Number(row.maximum_tiers || 0);
  if (!taskCount) return { ready: false, taskCount, minimumTiers, maximumTiers, reason: "The current Landsraad term has no tasks yet." };
  if (minimumTiers !== expectedTierCount || maximumTiers !== expectedTierCount) {
    return {
      ready: false,
      taskCount,
      minimumTiers,
      maximumTiers,
      reason: `The current Landsraad term has ${minimumTiers === maximumTiers ? minimumTiers : `${minimumTiers}-${maximumTiers}`} reward tiers per house; this preset contains ${expectedTierCount}.`
    };
  }
  return { ready: true, taskCount, minimumTiers, maximumTiers };
}

function normalizeLandsraadThresholds(values) {
  if (!Array.isArray(values) || !values.length || values.length > 20) {
    throw new Error("Landsraad milestone presets require between 1 and 20 reward thresholds.");
  }
  const thresholds = values.map((value, index) => intParam(value, `Landsraad reward level ${index + 1} threshold`, 1, 2147483647));
  for (let index = 1; index < thresholds.length; index += 1) {
    if (thresholds[index] <= thresholds[index - 1]) throw new Error("Landsraad reward thresholds must increase from one level to the next.");
  }
  return thresholds;
}

export async function updateLandsraadRewardTier(db, values = {}) {
  await requireCapability(await tableExists(db, "landsraad_task_rewards"), "Landsraad rewards require dune.landsraad_task_rewards.");
  const { rowLocator, taskId, threshold, newThreshold, templateId, amount } = values;
  const safeRowLocator = String(rowLocator ?? "").trim();
  if (!/^\(\d+,\d+\)$/.test(safeRowLocator)) {
    const error = new Error("A valid Landsraad reward row locator is required. Reload the page and try again.");
    error.statusCode = 400;
    throw error;
  }
  const safeTaskId = intParam(taskId, "task id", 1);
  const oldThreshold = intParam(threshold, "reward threshold", 0, 2147483647);
  const nextThreshold = Object.prototype.hasOwnProperty.call(values, "newThreshold")
    ? intParam(newThreshold, "new reward threshold", 0, 2147483647)
    : oldThreshold;
  const nextTemplateId = String(templateId ?? "").trim();
  const nextAmount = intParam(amount, "reward amount", 0, 2147483647);
  if (!nextTemplateId || nextTemplateId.length > 256) {
    const error = new Error("Reward template id is required and must be shorter than 257 characters.");
    error.statusCode = 400;
    throw error;
  }
  const result = await db.query(`
    update dune.landsraad_task_rewards
       set threshold = $1,
           template_id = $2,
           amount = $3
     where ctid = $4::tid
       and task_id = $5
       and threshold = $6
     returning ctid::text as row_locator,
               task_id::text as task_id,
               threshold::int as threshold,
               template_id,
               amount::int`, [nextThreshold, nextTemplateId, nextAmount, safeRowLocator, safeTaskId, oldThreshold]);
  if (!result.rowCount) {
    const error = new Error(`Landsraad reward tier ${oldThreshold} for task ${safeTaskId} was not found.`);
    error.statusCode = 404;
    throw error;
  }
  return { ok: true, updatedRows: result.rowCount || 0, row: result.rows[0] };
}

export async function setLandsraadPlayerContribution(db, { playerId, taskId, amount } = {}) {
  await requireCapability(await tableExists(db, "landsraad_task_player_contributions"), "Landsraad player contributions require dune.landsraad_task_player_contributions.");
  await requireCapability(await tableExists(db, "landsraad_task_faction_contributions"), "Landsraad faction contribution totals require dune.landsraad_task_faction_contributions.");
  const safeTaskId = intParam(taskId, "task id", 1);
  const safeAmount = numberParam(amount, "contribution amount", 0, 1_000_000_000);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, playerId);
    const factionResult = await tx.query(`
      select faction_id
      from dune.player_faction
      where actor_id = $1
      order by faction_id
      limit 1`, [player.controllerId]);
    const factionId = factionResult.rows[0]?.faction_id;
    if (factionId === undefined || factionId === null) {
      const error = new Error("Player has no faction assignment, so Landsraad contribution totals cannot be calculated.");
      error.statusCode = 400;
      throw error;
    }
    await tx.query("delete from dune.landsraad_task_player_contributions where player_id = $1 and task_id = $2", [player.controllerId, safeTaskId]);
    await tx.query(`
      insert into dune.landsraad_task_player_contributions (player_id, faction_id, task_id, amount)
      values ($1, $2, $3, $4)`, [player.controllerId, factionId, safeTaskId, safeAmount]);
    await tx.query("delete from dune.landsraad_task_faction_contributions where task_id = $1", [safeTaskId]);
    await tx.query(`
      insert into dune.landsraad_task_faction_contributions (faction_id, task_id, amount)
      select faction_id, task_id, floor(sum(amount))::int
      from dune.landsraad_task_player_contributions
      where task_id = $1
      group by faction_id, task_id`, [safeTaskId]);
    if (await tableExists(tx, "landsraad_task_guild_contributions") && await tableExists(tx, "guild_members")) {
      await tx.query("delete from dune.landsraad_task_guild_contributions where task_id = $1", [safeTaskId]);
      await tx.query(`
        insert into dune.landsraad_task_guild_contributions (guild_id, faction_id, task_id, amount)
        select gm.guild_id, pc.faction_id, pc.task_id, floor(sum(pc.amount))::int
        from dune.landsraad_task_player_contributions pc
        join dune.guild_members gm on gm.player_id = pc.player_id
        where pc.task_id = $1
        group by gm.guild_id, pc.faction_id, pc.task_id`, [safeTaskId]);
    }
    return {
      ok: true,
      player,
      taskId: safeTaskId,
      factionId,
      amount: safeAmount,
      message: "Landsraad contribution updated and totals recalculated."
    };
  });
}

async function rowReference(db, schema, table, rowId) {
  const raw = String(rowId || "").trim();
  if (/^\(\d+,\d+\)$/.test(raw)) return { type: "ctid", params: [raw] };

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Invalid row identifier");
  }
  const pk = parsed?.pk;
  if (!pk || typeof pk !== "object" || Array.isArray(pk)) throw new Error("Invalid row identifier");

  const primaryKeys = await tablePrimaryKeyColumns(db, schema, table);
  if (!primaryKeys.length) throw new Error("This table does not expose a stable row identifier. Refresh the table and try again.");
  for (const key of primaryKeys) {
    if (!Object.prototype.hasOwnProperty.call(pk, key)) throw new Error("Row identifier is missing a primary key value");
  }
  return {
    type: "pk",
    columns: primaryKeys,
    params: primaryKeys.map((key) => pk[key])
  };
}

function rowWhereSql(rowRef, offset = 0, qualifier = "") {
  const prefix = qualifier ? `${quoteIdentifier(qualifier)}.` : "";
  if (rowRef.type === "ctid") return `${prefix}ctid = $${offset + 1}::tid`;
  return rowRef.columns.map((key, index) => `${prefix}${quoteIdentifier(key)} = $${offset + index + 1}`).join(" and ");
}

async function updateCurrencyBalanceViaGameFunction(db, safeTable, rowRef, values) {
  const current = await db.query(`select player_controller_id, currency_id, balance from ${safeTable} where ${rowWhereSql(rowRef)}`, rowRef.params);
  const row = current.rows[0];
  if (!row) return { ok: true, updatedRows: 0, schema: "dune", table: "player_virtual_currency_balances" };
  const controllerId = intParam(values.player_controller_id ?? row.player_controller_id, "player controller id", 1);
  const currencyMode = await currencyStorageMode(db);
  const requestedCurrency = values.currency_id ?? row.currency_id;
  const currencyId = currencyMode === "enum"
    ? String(requestedCurrency || "").trim()
    : intParam(requestedCurrency, "currency id", 0, 32767);
  if (String(controllerId) !== String(row.player_controller_id) || String(currencyId) !== String(row.currency_id)) {
    throw new Error("Currency row editing can change balance only. Edit player_controller_id or currency_id with explicit SQL if needed.");
  }
  const oldBalance = BigInt(String(row.balance ?? 0));
  const newBalance = BigInt(String(values.balance ?? 0));
  const delta = newBalance - oldBalance;
  if (delta !== 0n) {
    if (currencyMode === "enum") {
      await db.query("select dune.adjust_player_virtual_currency_balance($1::bigint, $2::dune.virtualwallettype, $3::bigint)", [controllerId, currencyId, delta.toString()]);
    } else {
      await db.query("select dune.adjust_player_virtual_currency_balance($1::bigint, $2::smallint, $3::bigint)", [controllerId, currencyId, delta.toString()]);
    }
  }
  const state = await db.query(`
    select coalesce(online_status::text, 'Offline') as online_status
    from dune.player_state
    where player_controller_id = $1
    limit 1`, [controllerId]);
  const onlineStatus = state.rows[0]?.online_status || "Offline";
  const online = String(onlineStatus).toLowerCase() === "online";
  const direction = delta < 0n ? "lowered" : delta > 0n ? "increased" : "saved";
  const message = online
    ? `Currency balance was ${direction} in the database and the known game balance function was called. This player is online, so the running server may keep showing the old value until the player relogs or the affected map/server is restarted.`
    : `Currency balance was ${direction} in the database and will be loaded when the player next joins.`;
  return { ok: true, updatedRows: 1, schema: "dune", table: "player_virtual_currency_balances", message };
}

async function manualItemEditMessage(db, safeTable, rowRef) {
  const result = await db.query(`
    select it.id,
           it.template_id,
           coalesce(ps.character_name, 'this player') as character_name,
           coalesce(ps.online_status::text, 'Offline') as online_status
    from ${safeTable} it
    left join dune.inventories inv on inv.id = it.inventory_id
    left join dune.actors a on a.id = inv.actor_id
    left join dune.player_state ps on ps.account_id = a.owner_account_id
    where ${rowWhereSql(rowRef, 0, "it")}
    limit 1`, rowRef.params);
  const row = result.rows[0];
  if (!row) return undefined;
  if (String(row.online_status || "").toLowerCase() === "online") {
    return `${row.template_id || "Item"} was saved in the database for ${row.character_name}, but this player is online. The running game inventory may keep showing the old stack until the player relogs, refreshes inventory, or the affected map/server is restarted.`;
  }
  return `${row.template_id || "Item"} was saved in the database and will be loaded when the player next joins.`;
}

function normalizeEditableValue(value, column = {}) {
  if (value === undefined) return null;
  if (Array.isArray(value) && column?.data_type === "ARRAY") return value;
  if (typeof value === "string" && column?.data_type === "ARRAY") {
    const trimmed = value.trim();
    if (/^\[.*\]$/s.test(trimmed)) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
      } catch {}
    }
  }
  if (typeof value === "object" && value !== null) return JSON.stringify(value);
  return value;
}

function normalizeBooleanInput(value, label) {
  if (typeof value === "boolean") return value;
  if (/^(true|1|yes|on)$/i.test(String(value))) return true;
  if (/^(false|0|no|off)$/i.test(String(value))) return false;
  const error = new Error(`Invalid ${label}`);
  error.statusCode = 400;
  throw error;
}

function numberParam(value, label, min = -Number.MAX_VALUE, max = Number.MAX_VALUE) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`Invalid ${label}`);
  return n;
}

export async function searchDatabase(db, q) {
  const term = String(q || "").trim();
  if (!term) throw new Error("Search query is required");
  const result = await db.query(`
    select table_schema as schema, table_name as table, column_name as column, data_type
    from information_schema.columns
    where table_schema not in ('pg_catalog', 'information_schema')
      and (table_name ilike $1 or column_name ilike $1)
    order by table_schema, table_name, column_name
    limit 300`, [`%${term}%`]);
  return result.rows;
}

// enforceReadOnly is for CALLER-SUPPLIED SQL only -- the console's Run Query
// route and the addon bridge. Internal callers build their own SQL and pass it
// with enforceReadOnly off, both because their statements are not attacker
// controlled and because their mocked `db` objects in tests have no usable
// transaction().
export async function runSql(db, query, allowDestructive = false, { enforceReadOnly = false } = {}) {
  const sql = String(query || "").trim();
  if (!sql) throw new Error("SQL query is required");
  const readOnly = isReadOnlySql(sql);
  if (!allowDestructive && !readOnly) throw new Error("Only read-only SQL is allowed without destructive confirmation");

  // POSTGRES refuses the write; isReadOnlySql is not trusted to have spotted it.
  //
  // The classifier only asks "starts with a read keyword and avoids a
  // blacklist". Every privileged mutation here is shaped `select dune.<fn>(...)`
  // -- disband_guild, delete_actors, adjust_player_virtual_currency_balance --
  // so the entire mutation surface passes, and the blacklist cannot be repaired
  // to catch it (\bdelete\b does not match delete_actors, across hundreds of
  // shipped functions). `SELECT ... INTO` and `select 1; select fn()` pass too.
  //
  // So every guard built on the classifier -- the database:execute permission,
  // the pre-write backup, the mutation rate limiter -- is decorative for
  // exactly the statements that matter most. Asking the database is the only
  // check that cannot be talked around.
  if (enforceReadOnly && !allowDestructive) {
    const result = await db.transaction(async (tx) => {
      // Must be first in the transaction. Covers every statement in `sql`,
      // including later ones in a multi-statement string.
      await tx.query("set transaction read only");
      return tx.query(sql);
    });
    return rowsResult(result);
  }

  const result = readOnly
    ? await db.query(sql)
    : await withKnownLiveRefresh(db, () => db.query(sql), { features: liveRefreshFeaturesForSql(sql) });
  return rowsResult(result);
}

function liveRefreshFeaturesForTable(schema, table, columns = []) {
  if (schema !== "dune") return [];
  const changed = new Set(columns);
  if (table === "player_virtual_currency_balances" && changed.has("balance")) return ["solaris"];
  if (table === "player_faction_reputation" && changed.has("reputation_amount")) return ["faction"];
  if (table === "tutorial_per_player" && changed.has("tutorial_state")) return ["tutorial"];
  if (table === "journey_story_node") return ["journey"];
  if (table === "player_tags") return ["tags"];
  if (table === "player_faction") return ["playerFaction"];
  if (table === "specialization_tracks") return ["specialization"];
  if (table === "purchased_specialization_keystones") return ["keystones"];
  if (table === "mnemonic_recall") return ["mnemonic"];
  return [];
}

function liveRefreshFeaturesForSql(sql) {
  const text = String(sql || "").toLowerCase();
  const features = [];
  if (/\bplayer_virtual_currency_balances\b/.test(text) && !/adjust_player_virtual_currency_balance/i.test(sql)) features.push("solaris");
  if (/\bplayer_faction_reputation\b/.test(text)) features.push("faction");
  if (/\btutorial_per_player\b/.test(text)) features.push("tutorial");
  if (/\bjourney_story_node\b/.test(text)) features.push("journey");
  if (/\bplayer_tags\b/.test(text)) features.push("tags");
  if (/\bplayer_faction\b/.test(text)) features.push("playerFaction");
  if (/\bspecialization_tracks\b/.test(text)) features.push("specialization");
  if (/\bpurchased_specialization_keystones\b/.test(text)) features.push("keystones");
  if (/\bmnemonic_recall\b/.test(text)) features.push("mnemonic");
  if (/\bdelete\s+from\s+(?:dune\.)?items\b/.test(text)) features.push("itemDelete");
  return features;
}

async function withKnownLiveRefresh(db, fn, { features = [] } = {}) {
  const selected = new Set(features);
  if (!selected.size) return await fn();
  const solarisSupported = selected.has("solaris") && await supportsSolarisLiveRefresh(db);
  const solarisBefore = solarisSupported ? await solarisBalanceSnapshot(db) : new Map();
  const factionSupported = selected.has("faction") && await supportsFactionMutation(db);
  const factionBefore = factionSupported ? await factionReputationSnapshot(db) : new Map();
  const tutorialSupported = selected.has("tutorial") && await supportsTutorialLiveRefresh(db);
  const tutorialBefore = tutorialSupported ? await tutorialSnapshot(db) : new Map();
  const journeySupported = selected.has("journey") && await supportsJourneyLiveRefresh(db);
  const journeyBefore = journeySupported ? await journeySnapshot(db) : new Map();
  const tagsSupported = selected.has("tags") && await supportsTagsLiveRefresh(db);
  const tagsBefore = tagsSupported ? await playerTagsSnapshot(db) : new Map();
  const itemDeleteSupported = selected.has("itemDelete") && await supportsItemDeleteLiveRefresh(db);
  const itemsBefore = itemDeleteSupported ? await itemSnapshot(db) : new Map();
  const playerFactionSupported = selected.has("playerFaction") && await supportsPlayerFactionLiveRefresh(db);
  const playerFactionBefore = playerFactionSupported ? await playerFactionSnapshot(db) : new Map();
  const specializationSupported = selected.has("specialization") && await supportsSpecializationLiveRefresh(db);
  const specializationBefore = specializationSupported ? await specializationSnapshot(db) : new Map();
  const keystonesSupported = selected.has("keystones") && await supportsKeystoneLiveRefresh(db);
  const keystonesBefore = keystonesSupported ? await keystoneSnapshot(db) : new Map();
  const mnemonicSupported = selected.has("mnemonic") && await supportsMnemonicLiveRefresh(db);
  const mnemonicBefore = mnemonicSupported ? await mnemonicSnapshot(db) : new Map();
  const result = await fn();
  if (solarisSupported) {
    const solarisAfter = await solarisBalanceSnapshot(db);
    await emitChangedSolarisBalances(db, solarisBefore, solarisAfter);
  }
  if (factionSupported) {
    const factionAfter = await factionReputationSnapshot(db);
    await syncChangedFactionReputation(db, factionBefore, factionAfter);
  }
  if (tutorialSupported) {
    const tutorialAfter = await tutorialSnapshot(db);
    await syncChangedTutorials(db, tutorialBefore, tutorialAfter);
  }
  if (journeySupported) {
    const journeyAfter = await journeySnapshot(db);
    await syncChangedJourneyNodes(db, journeyBefore, journeyAfter);
  }
  if (tagsSupported) {
    const tagsAfter = await playerTagsSnapshot(db);
    await syncChangedPlayerTags(db, tagsBefore, tagsAfter);
  }
  if (itemDeleteSupported) {
    const itemsAfter = await itemSnapshot(db);
    await logDeletedItems(db, itemsBefore, itemsAfter);
  }
  if (playerFactionSupported) {
    const playerFactionAfter = await playerFactionSnapshot(db);
    await syncChangedPlayerFaction(db, playerFactionBefore, playerFactionAfter);
  }
  if (specializationSupported) {
    const specializationAfter = await specializationSnapshot(db);
    await syncChangedSpecializations(db, specializationBefore, specializationAfter);
  }
  if (keystonesSupported) {
    const keystonesAfter = await keystoneSnapshot(db);
    await syncChangedKeystonePlayers(db, keystonesBefore, keystonesAfter);
  }
  if (mnemonicSupported) {
    const mnemonicAfter = await mnemonicSnapshot(db);
    await syncChangedMnemonicLessons(db, mnemonicBefore, mnemonicAfter);
  }
  return result;
}

async function supportsSolarisLiveRefresh(db) {
  try {
    const mode = await currencyStorageMode(db);
    return Boolean(mode) &&
      await functionExists(db, "dune.log_event_solaris(oid,dune.logmessagetype,bigint,bigint,bigint)") &&
      (mode === "enum" || await functionExists(db, "dune.get_solaris_id()"));
  } catch {
    return false;
  }
}

async function solarisBalanceSnapshot(db) {
  const mode = await currencyStorageMode(db);
  const result = await db.query(`
    select player_controller_id::text as player_controller_id, balance::text as balance
    from dune.player_virtual_currency_balances
    where currency_id = ${mode === "enum" ? "'Solaris'::dune.virtualwallettype" : "dune.get_solaris_id()"}
    order by player_controller_id`);
  return new Map(result.rows.map((row) => [String(row.player_controller_id), BigInt(row.balance || 0)]));
}

async function emitChangedSolarisBalances(db, before, after) {
  const mode = await currencyStorageMode(db);
  const adjustmentSignature = mode === "enum"
    ? "dune.adjust_player_virtual_currency_balance(bigint,dune.virtualwallettype,bigint)"
    : "dune.adjust_player_virtual_currency_balance(bigint,smallint,bigint)";
  for (const [controllerId, balance] of after) {
    const previous = before.get(controllerId);
    if (previous === undefined || previous === balance) continue;
    const delta = balance - previous;
    await db.query(`
      select dune.log_event_solaris(
        $4::regprocedure::oid,
        'update_solaris'::dune.logmessagetype,
        $1::bigint,
        $2::bigint,
        $3::bigint
      )`, [controllerId, balance.toString(), delta.toString(), adjustmentSignature]);
  }
}

async function factionReputationSnapshot(db) {
  const result = await db.query(`
    select actor_id::text as actor_id, faction_id::text as faction_id, reputation_amount::text as reputation_amount
    from dune.player_faction_reputation
    order by actor_id, faction_id`);
  return new Map(result.rows.map((row) => [`${row.actor_id}:${row.faction_id}`, {
    actorId: String(row.actor_id),
    factionId: Number(row.faction_id),
    reputation: Number(row.reputation_amount || 0)
  }]));
}

async function syncChangedFactionReputation(db, before, after) {
  const syncActorIds = new Set();
  for (const [key, next] of after) {
    const previous = before.get(key);
    if (previous && previous.reputation === next.reputation) continue;
    await db.query("select dune.set_player_faction_reputation($1::bigint, $2::smallint, $3::integer)", [next.actorId, next.factionId, next.reputation]);
    if (next.factionId === 1 || next.factionId === 2) syncActorIds.add(next.actorId);
  }
  for (const [key, previous] of before) {
    if (after.has(key)) continue;
    if (previous.factionId === 1 || previous.factionId === 2) syncActorIds.add(previous.actorId);
  }
  for (const actorId of syncActorIds) {
    await syncFactionComponent(db, actorId);
  }
}

async function supportsTutorialLiveRefresh(db) {
  try {
    return await tableExists(db, "tutorial_per_player") &&
      Boolean(await tutorialEntryStateType(db));
  } catch {
    return false;
  }
}

async function tutorialSnapshot(db) {
  const result = await db.query(`
    select player_id::text as player_id, tutorial_id::text as tutorial_id, tutorial_state::text as tutorial_state
    from dune.tutorial_per_player
    order by player_id, tutorial_id`);
  return new Map(result.rows.map((row) => [`${row.player_id}:${row.tutorial_id}`, {
    playerId: String(row.player_id),
    tutorialId: Number(row.tutorial_id),
    state: tutorialStateToLegacyNumber(row.tutorial_state) ?? 0
  }]));
}

async function syncChangedTutorials(db, before, after) {
  for (const [key, next] of after) {
    const previous = before.get(key);
    if (previous && previous.state === next.state) continue;
    await writeTutorialEntry(db, next.playerId, next.tutorialId, next.state);
  }
}

async function supportsJourneyLiveRefresh(db) {
  try {
    return Boolean(await journeyIdentitySchema(db)) &&
      await functionExists(db, "dune.save_journey_story_node(bigint,text,boolean,boolean,jsonb,jsonb,jsonb,jsonb,dune.journeystoryresetgroup)") &&
      await functionExists(db, "dune.delete_journey_story_node(bigint,text)");
  } catch {
    return false;
  }
}

async function journeySnapshot(db) {
  const schema = await journeyIdentitySchema(db);
  if (!schema) return new Map();
  const idColumn = quoteIdentifier(schema.journeyIdColumn);
  const result = await db.query(`
    select ${idColumn}::text as account_id,
           story_node_id,
           coalesce(override_reward_block, false) as override_reward_block,
           coalesce(has_pending_reward, false) as has_pending_reward,
           coalesce(complete_condition_state, '{}'::jsonb)::text as complete_condition_state,
           coalesce(reveal_condition_state, '{}'::jsonb)::text as reveal_condition_state,
           coalesce(fail_condition_state, '{}'::jsonb)::text as fail_condition_state,
           coalesce(metadata_state, '{}'::jsonb)::text as metadata_state,
           reset_group::text as reset_group
    from dune.journey_story_node
    order by ${idColumn}, story_node_id`);
  return new Map(result.rows.map((row) => [`${row.account_id}:${row.story_node_id}`, {
    accountId: String(row.account_id),
    storyNodeId: String(row.story_node_id),
    overrideRewardBlock: Boolean(row.override_reward_block),
    hasPendingReward: Boolean(row.has_pending_reward),
    completeConditionState: String(row.complete_condition_state || "{}"),
    revealConditionState: String(row.reveal_condition_state || "{}"),
    failConditionState: String(row.fail_condition_state || "{}"),
    metadataState: String(row.metadata_state || "{}"),
    resetGroup: String(row.reset_group || "Default")
  }]));
}

async function syncChangedJourneyNodes(db, before, after) {
  for (const [key, next] of after) {
    const previous = before.get(key);
    if (previous && JSON.stringify(previous) === JSON.stringify(next)) continue;
    await db.query(`
      select dune.save_journey_story_node(
        $1::bigint, $2::text, $3::boolean, $4::boolean,
        $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9::dune.JourneyStoryResetGroup
      )`, [
      next.accountId,
      next.storyNodeId,
      next.overrideRewardBlock,
      next.hasPendingReward,
      next.completeConditionState,
      next.revealConditionState,
      next.failConditionState,
      next.metadataState,
      next.resetGroup
    ]);
  }
  for (const [key, previous] of before) {
    if (after.has(key)) continue;
    await db.query("select dune.delete_journey_story_node($1::bigint, $2::text)", [previous.accountId, previous.storyNodeId]);
  }
}

async function supportsTagsLiveRefresh(db) {
  try {
    const schema = await journeyIdentitySchema(db);
    return Boolean(schema?.tagIdColumn) &&
      await functionExists(db, "dune.update_player_tags(bigint,text[],text[])");
  } catch {
    return false;
  }
}

async function playerTagsSnapshot(db) {
  const schema = await journeyIdentitySchema(db);
  if (!schema) return new Map();
  const idColumn = quoteIdentifier(schema.tagIdColumn);
  const result = await db.query(`
    select ${idColumn}::text as account_id, tag
    from dune.player_tags
    order by ${idColumn}, tag`);
  const out = new Map();
  for (const row of result.rows) {
    const accountId = String(row.account_id);
    if (!out.has(accountId)) out.set(accountId, new Set());
    out.get(accountId).add(String(row.tag));
  }
  return out;
}

async function syncChangedPlayerTags(db, before, after) {
  const accountIds = new Set([...before.keys(), ...after.keys()]);
  for (const accountId of accountIds) {
    const oldTags = before.get(accountId) || new Set();
    const newTags = after.get(accountId) || new Set();
    const added = [...newTags].filter((tag) => !oldTags.has(tag));
    const removed = [...oldTags].filter((tag) => !newTags.has(tag));
    if (!added.length && !removed.length) continue;
    await db.query("select dune.update_player_tags($1::bigint, $2::text[], $3::text[])", [accountId, added, removed]);
  }
}

async function supportsItemDeleteLiveRefresh(db) {
  try {
    return await tableExists(db, "items") &&
      await functionExists(db, "dune._add_item_delete_log(bigint,bigint,text)");
  } catch {
    return false;
  }
}

async function itemSnapshot(db) {
  const result = await db.query(`
    select id::text as id, inventory_id::text as inventory_id, template_id
    from dune.items
    order by id`);
  return new Map(result.rows.map((row) => [String(row.id), {
    id: String(row.id),
    inventoryId: String(row.inventory_id),
    templateId: String(row.template_id || "")
  }]));
}

async function logDeletedItems(db, before, after) {
  for (const [id, item] of before) {
    if (after.has(id)) continue;
    await db.query("select dune._add_item_delete_log($1::bigint, $2::bigint, $3::text)", [item.id, item.inventoryId, item.templateId]);
  }
}

async function supportsPlayerFactionLiveRefresh(db) {
  try {
    return await tableExists(db, "player_faction") &&
      await functionExists(db, "dune.change_player_faction(bigint,smallint,smallint,timestamp without time zone)");
  } catch {
    return false;
  }
}

async function playerFactionSnapshot(db) {
  const result = await db.query(`
    select actor_id::text as actor_id,
           faction_id::text as faction_id,
           coalesce(utc_time_faction_change, now())::text as utc_time_faction_change
    from dune.player_faction
    order by actor_id`);
  return new Map(result.rows.map((row) => [String(row.actor_id), {
    actorId: String(row.actor_id),
    factionId: Number(row.faction_id),
    changedAt: String(row.utc_time_faction_change || "")
  }]));
}

async function pledgeGuildAdminFactionIfNeeded(db, actorId, factionId) {
  if (Number(factionId) === 3) return;
  try {
    if (!(await tableExists(db, "guild_members")) ||
        !(await tableExists(db, "guilds")) ||
        !(await functionExists(db, "dune.pledge_guild_allegiance(bigint,bigint,smallint)"))) {
      return;
    }
    const result = await db.query(`
      select gm.guild_id::text as guild_id,
             coalesce(g.guild_faction, 3)::int as guild_faction
      from dune.guild_members gm
      join dune.guilds g on g.guild_id = gm.guild_id
      where gm.player_id = $1::bigint
        and gm.role_id = ${GUILD_LEADER_ROLE_ID}`, [actorId]);
    for (const row of result.rows) {
      if (Number(row.guild_faction) === Number(factionId)) continue;
      await db.query("select dune.pledge_guild_allegiance($1::bigint, $2::bigint, 3::smallint)", [row.guild_id, actorId]);
    }
  } catch {
    // Older schemas can still refresh faction membership without guild allegiance support.
  }
}

async function syncChangedPlayerFaction(db, before, after) {
  for (const [actorId, next] of after) {
    const previous = before.get(actorId);
    if (previous && previous.factionId === next.factionId && previous.changedAt === next.changedAt) continue;
    await db.query("select dune.change_player_faction($1::bigint, $2::smallint, 3::smallint, coalesce($3::timestamp, now()::timestamp))", [next.actorId, next.factionId, next.changedAt || null]);
    await pledgeGuildAdminFactionIfNeeded(db, next.actorId, next.factionId);
  }
  for (const [actorId, previous] of before) {
    if (after.has(actorId)) continue;
    await db.query("select dune.change_player_faction($1::bigint, 3::smallint, 3::smallint, now()::timestamp)", [previous.actorId]);
  }
}

async function supportsSpecializationLiveRefresh(db) {
  try {
    return await tableExists(db, "specialization_tracks") &&
      await functionExists(db, "dune.set_specialization_xp_and_level(bigint,dune.specializationtracktype,integer,real)");
  } catch {
    return false;
  }
}

async function specializationTrackTypes(db) {
  const valid = (track) => {
    const value = String(track || "").trim();
    return value && !/^(count|invalid|none|unknown)$/i.test(value);
  };
  try {
    const result = await db.query("select unnest(enum_range(null::dune.specializationtracktype))::text as track_type order by track_type");
    const rows = result.rows.map((row) => String(row.track_type || "").trim()).filter(valid);
    if (rows.length) return rows;
  } catch {
    // Fall through to the known public specialization tracks.
  }
  return ["Combat", "Crafting", "Exploration", "Gathering", "Sabotage"];
}

async function validateSpecializationTrack(db, value) {
  const requested = String(value || "").trim();
  if (!requested) throw new Error("Specialization track is required");
  const tracks = await specializationTrackTypes(db);
  const match = tracks.find((track) => track.toLowerCase() === requested.toLowerCase());
  if (!match) throw new Error(`Unknown specialization track: ${requested}`);
  return match;
}

async function specializationSnapshot(db) {
  const result = await db.query(`
    select player_id::text as player_id,
           track_type::text as track_type,
           xp_amount::text as xp_amount,
           level::text as level
    from dune.specialization_tracks
    order by player_id, track_type`);
  return new Map(result.rows.map((row) => [`${row.player_id}:${row.track_type}`, {
    playerId: String(row.player_id),
    trackType: String(row.track_type),
    xp: Number(row.xp_amount || 0),
    level: Number(row.level || 0)
  }]));
}

async function syncChangedSpecializations(db, before, after) {
  for (const [key, next] of after) {
    const previous = before.get(key);
    if (previous && previous.xp === next.xp && previous.level === next.level) continue;
    await db.query("select dune.set_specialization_xp_and_level($1::bigint, $2::dune.specializationtracktype, $3::integer, $4::real)", [next.playerId, next.trackType, next.xp, next.level]);
  }
}

async function supportsKeystoneLiveRefresh(db) {
  try {
    return await tableExists(db, "purchased_specialization_keystones") &&
      await tableExists(db, "specialization_keystones_map") &&
      await tableExists(db, "player_state") &&
      await tableExists(db, "actor_fgl_entities") &&
      await tableExists(db, "fgl_entities");
  } catch {
    return false;
  }
}

async function keystoneSnapshot(db) {
  const result = await db.query(`
    select player_id::text as player_id,
           coalesce(string_agg(keystone_id::text, ',' order by keystone_id), '') as keystones
    from dune.purchased_specialization_keystones
    group by player_id
    order by player_id`);
  return new Map(result.rows.map((row) => [String(row.player_id), String(row.keystones || "")]));
}

async function syncChangedKeystonePlayers(db, before, after) {
  const playerIds = new Set([...before.keys(), ...after.keys()]);
  for (const playerId of playerIds) {
    if ((before.get(playerId) || "") === (after.get(playerId) || "")) continue;
    await syncKeystoneSkillPoints(db, playerId);
  }
}

async function syncKeystoneSkillPoints(db, playerId) {
  const state = await db.query(`
    select (fe.components->'FLevelComponent'->1->>'TotalXPEarned')::bigint as xp,
           coalesce((
             select sum((value->>'SkillPointsSpent')::int)
             from jsonb_each(fe.components->'FLevelComponent'->1->'ModuleData')
             where key != format('(TagName="%s"', fe.components->'FLevelComponent'->1->'StarterSkillTreeTag'->>'TagName') || ')'
           ), 0)::bigint as spent_sp
    from dune.fgl_entities fe
    join dune.actor_fgl_entities afe on afe.entity_id = fe.entity_id
    where afe.slot_name = 'DuneCharacter'
      and afe.actor_id = (
        select player_pawn_id from dune.player_state
        where player_controller_id = $1::bigint
        limit 1
      )
    limit 1`, [playerId]);
  const row = state.rows[0];
  if (!row) return;
  const bonus = await db.query(`
    select coalesce(sum(case
      when m.name ~ '_SkillPoint_Super$' then 5
      when m.name ~ '_SkillPoint_Major$' then 3
      when m.name ~ '_SkillPoint[0-9]*$' then 1
      else 0
    end), 0)::bigint as bonus
    from dune.purchased_specialization_keystones p
    join dune.specialization_keystones_map m on m.id = p.keystone_id
    where p.player_id = $1::bigint`, [playerId]);
  const expectedTotal = xpToLevel(Number(row.xp || 0)) + Number(bonus.rows[0]?.bonus || 0);
  const expectedUnspent = Math.max(0, expectedTotal - Number(row.spent_sp || 0) - 1);
  await db.query(`
    update dune.fgl_entities fe
    set components = jsonb_set(jsonb_set(
      components,
      '{FLevelComponent,1,TotalSkillPoints}',
      to_jsonb($2::bigint)),
      '{FLevelComponent,1,UnspentSkillPoints}',
      to_jsonb($3::bigint))
    from dune.actor_fgl_entities afe
    where afe.entity_id = fe.entity_id
      and afe.slot_name = 'DuneCharacter'
      and afe.actor_id = (
        select player_pawn_id from dune.player_state
        where player_controller_id = $1::bigint
        limit 1
      )`, [playerId, expectedTotal, expectedUnspent]);
}

async function supportsMnemonicLiveRefresh(db) {
  try {
    return await tableExists(db, "mnemonic_recall") &&
      await functionExists(db, "dune.save_mnemonic_recall_lesson(bigint,text,bigint,integer,boolean)") &&
      await functionExists(db, "dune.delete_mnemonic_recall_lesson(bigint,text)");
  } catch {
    return false;
  }
}

async function mnemonicSnapshot(db) {
  const result = await db.query(`
    select account_id::text as account_id,
           lesson_id,
           lesson_state::text as lesson_state,
           lesson_progress::text as lesson_progress,
           coalesce(is_new, false) as is_new
    from dune.mnemonic_recall
    order by account_id, lesson_id`);
  return new Map(result.rows.map((row) => [`${row.account_id}:${row.lesson_id}`, {
    accountId: String(row.account_id),
    lessonId: String(row.lesson_id),
    state: String(row.lesson_state || "0"),
    progress: Number(row.lesson_progress || 0),
    isNew: Boolean(row.is_new)
  }]));
}

async function syncChangedMnemonicLessons(db, before, after) {
  for (const [key, next] of after) {
    const previous = before.get(key);
    if (previous && JSON.stringify(previous) === JSON.stringify(next)) continue;
    await db.query("select dune.save_mnemonic_recall_lesson($1::bigint, $2::text, $3::bigint, $4::integer, $5::boolean)", [next.accountId, next.lessonId, next.state, next.progress, next.isNew]);
  }
  for (const [key, previous] of before) {
    if (after.has(key)) continue;
    await db.query("select dune.delete_mnemonic_recall_lesson($1::bigint, $2::text)", [previous.accountId, previous.lessonId]);
  }
}

export async function tableExists(db, name, schema = "dune") {
  const load = async () => {
    const result = await db.query("select to_regclass($1) is not null as exists", [`${schema}.${name}`]);
    return Boolean(result.rows[0]?.exists);
  };
  if (!db?.schemaCache) return load();
  return db.schemaCache.get(`t:${schema}.${name}`, load, (exists) => !exists);
}

export async function columnsFor(db, table, schema = "dune") {
  const load = async () => {
    const result = await db.query(`
      select column_name
      from information_schema.columns
      where table_schema = $1 and table_name = $2`, [schema, table]);
    return new Set(result.rows.map((row) => row.column_name));
  };
  if (!db?.schemaCache) return load();
  const columns = await db.schemaCache.get(`c:${schema}.${table}`, load, (set) => set.size === 0);
  return new Set(columns);
}

const PLAYER_SORT_COLUMNS = {
  character_name: { order: ["lower(coalesce(character_name, ''))"] },
  fls_id: { order: ["lower(coalesce(fls_id, ''))"] },
  online_status: { order: ["online_status"] },
  map: { order: ["lower(coalesce(map, ''))"] },
  last_seen: { order: ["last_seen"] },
  total_playtime_seconds: { order: ["total_playtime_seconds"] },
  actor_id: { order: ["actor_id"] }
};

const playerPlaytimeMigrations = new WeakMap();

export async function migratePlayerPlaytimeSchema(db) {
  // A restore replaces the whole dune schema underneath the long-lived
  // Console process. A backup from another installation may not contain this
  // Console-owned table, so a previously resolved migration promise is not
  // proof that the table still exists. Recheck before reusing the process-local
  // cache and recreate it after a restore when necessary.
  if (await tableExists(db, "console_player_playtime")) return;

  const cached = playerPlaytimeMigrations.get(db);
  if (cached) {
    await cached;
    if (await tableExists(db, "console_player_playtime")) return;
    playerPlaytimeMigrations.delete(db);
  }

  const migrate = async (tx) => {
    await tx.query(`
      create table if not exists dune.console_player_playtime (
        account_id bigint primary key,
        total_seconds bigint not null default 0,
        session_started_at timestamp with time zone,
        session_login_at timestamp with time zone,
        last_observed_at timestamp with time zone,
        updated_at timestamp with time zone not null default current_timestamp,
        constraint console_player_playtime_total_nonnegative check (total_seconds >= 0)
      )`);
  };
  const promise = Promise.resolve(typeof db.transaction === "function" ? db.transaction(migrate) : migrate(db))
    .catch((error) => {
      playerPlaytimeMigrations.delete(db);
      throw error;
    });
  playerPlaytimeMigrations.set(db, promise);
  return promise;
}

// The game exposes current presence and the current session's login timestamp,
// but no lifetime counter. Keep completed seconds in a console-owned table and
// retain the active session separately so the UI can include time elapsed since
// the last poll. A session that ends while the console is down is capped at its
// last observation instead of inventing playtime during the outage.
export async function trackPlayerPlaytime(db) {
  if (!(await tableExists(db, "player_state"))) return { supported: false };
  const playerStateColumns = await columnsFor(db, "player_state");
  if (!["account_id", "online_status"].every((column) => playerStateColumns.has(column))) {
    return { supported: false };
  }
  await migratePlayerPlaytimeSchema(db);
  const sessionLoginSelect = playerStateColumns.has("last_login_time")
    ? "ps.last_login_time"
    : "null::timestamp with time zone";
  return db.query(`
    with currently_online as (
      select distinct on (ps.account_id)
             ps.account_id,
             ${sessionLoginSelect} as session_login_at
      from dune.player_state ps
      where ps.account_id is not null
        and ps.account_id <> 0
        and coalesce(ps.online_status::text, '') = 'Online'
      order by ps.account_id, ${sessionLoginSelect} desc nulls last
    ),
    closed_sessions as (
      update dune.console_player_playtime tracked
      set total_seconds = tracked.total_seconds + greatest(0, floor(extract(epoch from
            coalesce(tracked.last_observed_at, tracked.session_started_at) - tracked.session_started_at)))::bigint,
          session_started_at = null,
          session_login_at = null,
          updated_at = current_timestamp
      where tracked.session_started_at is not null
        and not exists (select 1 from currently_online online where online.account_id = tracked.account_id)
      returning tracked.account_id
    )
    insert into dune.console_player_playtime (
      account_id, total_seconds, session_started_at, session_login_at, last_observed_at, updated_at
    )
    select online.account_id,
           0,
           coalesce(online.session_login_at, current_timestamp),
           online.session_login_at,
           current_timestamp,
           current_timestamp
    from currently_online online
    on conflict (account_id) do update
    set total_seconds = dune.console_player_playtime.total_seconds +
          case
            when dune.console_player_playtime.session_started_at is not null
             and excluded.session_login_at is not null
             and dune.console_player_playtime.session_login_at is distinct from excluded.session_login_at
              then greatest(0, floor(extract(epoch from
                   coalesce(dune.console_player_playtime.last_observed_at, dune.console_player_playtime.session_started_at)
                   - dune.console_player_playtime.session_started_at)))::bigint
            else 0
          end,
        session_started_at = case
          when dune.console_player_playtime.session_started_at is not null
           and (excluded.session_login_at is null
             or dune.console_player_playtime.session_login_at is not distinct from excluded.session_login_at)
            then dune.console_player_playtime.session_started_at
          else excluded.session_started_at
        end,
        session_login_at = case
          when dune.console_player_playtime.session_started_at is not null
           and excluded.session_login_at is null
            then dune.console_player_playtime.session_login_at
          else excluded.session_login_at
        end,
        last_observed_at = current_timestamp,
        updated_at = current_timestamp`);
}

// Self-scoped playtime + last-seen summary for one linked player (meta#64
// "Chronicles of Kanly", mentat#364 -- powers /profile). Deliberately a
// narrow, single-purpose read distinct from listPlayers()'s admin-tier
// paginated query and playerProfile()'s admin-tier detail card -- neither
// exposes playtime/last-seen in a shape a self-scoped route can reuse
// directly. Mirrors listPlayers()'s own live-elapsed-time computation
// (completed console_player_playtime.total_seconds, plus time elapsed
// since session_started_at if still online) so the two never silently
// diverge on what "total playtime" means.
export async function playerPlaytimeSummary(db, playerControllerId) {
  if (!(await tableExists(db, "player_state"))) {
    return { ...unsupported("playtime", ["dune.player_state"]), totalPlaytimeSeconds: 0, lastSeenAt: null };
  }
  const playerStateColumns = await columnsFor(db, "player_state");
  const hasOnlineStatus = playerStateColumns.has("online_status");
  const hasPlayerPlaytime = await tableExists(db, "console_player_playtime");
  const lastSeenSelect = await playerLastSeenSelect(db);
  const result = await db.query(`
    select coalesce(ps.account_id, 0) as account_id,
           ${hasOnlineStatus ? "coalesce(ps.online_status::text, 'Offline')" : "'Offline'"} as online_status,
           ${lastSeenSelect} as last_seen_at
    from dune.player_state ps
    left join dune.actors a on a.id = ps.player_pawn_id
    left join dune.accounts ac on ac.id = ps.account_id
    where ps.player_controller_id::text = $1
    order by ps.id desc
    limit 1`, [String(playerControllerId)]);
  const row = result.rows[0];
  if (!row) return { capabilities: { playtime: hasPlayerPlaytime }, totalPlaytimeSeconds: 0, lastSeenAt: null };
  // node-pg returns bigint columns as strings, so the coalesced 0 of an unlinked player is the truthy string "0".
  if (!hasPlayerPlaytime || !Number(row.account_id)) {
    return { capabilities: { playtime: false }, totalPlaytimeSeconds: 0, lastSeenAt: row.last_seen_at || null };
  }
  const playtime = await db.query(`
    select total_seconds, session_started_at, last_observed_at
    from dune.console_player_playtime
    where account_id = $1`, [row.account_id]);
  const tracked = playtime.rows[0];
  let totalPlaytimeSeconds = Number(tracked?.total_seconds || 0);
  if (tracked?.session_started_at) {
    const startedAt = new Date(tracked.session_started_at).getTime();
    // Online: the session is still running. Offline with a session still open: player_state flipped before the
    // tracker's next tick closed it (#1208), so add what that tick will add (last observation minus start).
    const endedAt = row.online_status === "Online"
      ? Date.now()
      : new Date(tracked.last_observed_at || tracked.session_started_at).getTime();
    totalPlaytimeSeconds += Math.max(0, Math.floor((endedAt - startedAt) / 1000));
  }
  return {
    capabilities: { playtime: true },
    totalPlaytimeSeconds,
    lastSeenAt: row.last_seen_at || null
  };
}

// Funcom creates this reserved GM identity in some freshly initialized
// battlegroups. It is an internal service actor, not an administrable player.
const INTERNAL_GM_PLAYER_PAWN_ID = FUNCOM_GM_PERSONA.playerPawnId;

// Stable pawn ids of every reserved non-player identity (GM, Server, Message of
// the Day). Exclude by id, not display name -- persona names may be encrypted
// or absent in the legacy player_state view, and a real player could be named
// "Server".
const SYSTEM_PERSONA_PAWN_IDS = [FUNCOM_GM_PERSONA, CARE_PACKAGE_SERVER_PERSONA, MESSAGE_OF_THE_DAY_PERSONA].map((persona) => persona.playerPawnId);

export async function listPlayers(db, { status = "all", q = "", page = 0, pageSize = 50, sortColumn = "character_name", sortDirection = "asc", includeTotals = true, inactiveWeeks = null, bannedFlsIds = [], controllerIds } = {}) {
  if (!(await tableExists(db, "actors")) || !(await tableExists(db, "player_state"))) {
    return { ...unsupported("players", ["dune.actors", "dune.player_state"]), totalCount: 0, totalPlayers: 0 };
  }
  const safePageSize = intParam(pageSize, "pageSize", 1, 200);
  const safePage = intParam(page, "page", 0);
  const safeInactiveWeeks = inactiveWeeks === null || inactiveWeeks === undefined
    ? null
    : intParam(inactiveWeeks, "inactiveWeeks", 1, 8);
  const offset = safePage * safePageSize;
  const safeSortColumn = Object.hasOwn(PLAYER_SORT_COLUMNS, sortColumn) ? sortColumn : "character_name";
  const safeSortDirection = String(sortDirection).toLowerCase() === "desc" ? "desc" : "asc";
  const sortOrder = PLAYER_SORT_COLUMNS[safeSortColumn].order;
  // An online player is more recent than every stored last-seen timestamp,
  // even when the game leaves that timestamp at the start of their session.
  // Keep that presence rank outside the timestamp itself so the returned value
  // remains the game's real data while Last Online sorting matches the UI's
  // "Currently Active" state. Ascending uses the inverse rank naturally.
  const pagedOrder = safeSortColumn === "last_seen"
    ? [
        `case when actual_online_status = 'Online' then 0 else 1 end ${safeSortDirection === "desc" ? "asc" : "desc"}`,
        `last_seen ${safeSortDirection}`,
        `actor_id ${safeSortDirection}`
      ].join(", ")
    : [...sortOrder, ...(sortOrder.includes("actor_id") ? [] : ["actor_id"])]
        .map((column) => `${column} ${safeSortDirection}`).join(", ");
  const playerStateColumns = await columnsFor(db, "player_state");
  const hasWorldPartition = await tableExists(db, "world_partition");
  const encryptedAccountColumns = await tableExists(db, "encrypted_accounts")
    ? await columnsFor(db, "encrypted_accounts")
    : new Set();
  const canReadEncryptedAccounts = ["id", "user", "encrypted_funcom_id"]
    .every((column) => encryptedAccountColumns.has(column)) &&
    await functionExists(db, "dune.decrypt_user_data(bytea)");
  const encryptedAccountsJoin = canReadEncryptedAccounts
    ? `left join dune.encrypted_accounts ea on ea.id = a.owner_account_id
       left join lateral (
         select case
           when ea.encrypted_funcom_id is null or nullif(trim(coalesce(ac.funcom_id, '')), '') is not null then ''
           else coalesce(dune.decrypt_user_data(ea.encrypted_funcom_id), '')
         end as funcom_id
       ) decrypted_account on true`
    : "";
  const plainFlsId = "case when trim(coalesce(ac.\"user\", '')) ~ '^[A-Fa-f0-9]{15,64}$' then trim(ac.\"user\") else '' end";
  const encryptedFlsId = canReadEncryptedAccounts
    ? "case when trim(coalesce(ea.\"user\", '')) ~ '^[A-Fa-f0-9]{15,64}$' then trim(ea.\"user\") else '' end"
    : "''";
  const resolvedFlsId = canReadEncryptedAccounts
    ? `coalesce(nullif(${plainFlsId}, ''), nullif(${encryptedFlsId}, ''), '')`
    : plainFlsId;
  const decryptedFuncomId = canReadEncryptedAccounts
    ? "coalesce(decrypted_account.funcom_id, '')"
    : "''";
  const plainFuncomId = "case when char_length(trim(coalesce(ac.funcom_id, ''))) between 1 and 180 and trim(coalesce(ac.funcom_id, '')) !~ '[[:cntrl:]]' then trim(ac.funcom_id) else '' end";
  const validDecryptedFuncomId = `case when char_length(trim(${decryptedFuncomId})) between 1 and 180 and trim(${decryptedFuncomId}) !~ '[[:cntrl:]]' then trim(${decryptedFuncomId}) else '' end`;
  const resolvedFuncomId = canReadEncryptedAccounts
    ? `coalesce(nullif(${plainFuncomId}, ''), nullif(${validDecryptedFuncomId}, ''), '')`
    : plainFuncomId;
  const lastSeenSelect = await playerLastSeenSelect(db);
  const hasOnlineStatus = playerStateColumns.has("online_status");
  const hasPlayerPlaytime = await tableExists(db, "console_player_playtime");
  const playerPlaytimeJoin = hasPlayerPlaytime
    ? "left join dune.console_player_playtime player_playtime on player_playtime.account_id = a.owner_account_id"
    : "";
  const worldPartitionJoin = hasWorldPartition
    ? "left join dune.world_partition wp on wp.partition_id = a.partition_id"
    : "";
  const worldPartitionSelect = hasWorldPartition
    ? "coalesce(wp.map, '') as partition_map, coalesce(wp.dimension_index, 0) as dimension_index,"
    : "'' as partition_map, 0 as dimension_index,";
  const totalPlaytimeSelect = hasPlayerPlaytime
    ? `greatest(0, coalesce(player_playtime.total_seconds, 0) +
         case when player_playtime.session_started_at is not null
           then floor(extract(epoch from
             (case when ${hasOnlineStatus ? "coalesce(ps.online_status::text, '') = 'Online'" : "false"}
               then current_timestamp
               else coalesce(player_playtime.last_observed_at, player_playtime.session_started_at)
              end) - player_playtime.session_started_at))::bigint
           else 0 end)`
    : "0::bigint";
  const loginSessionSelect = playerStateColumns.has("last_login_time")
    ? "coalesce(ps.last_login_time::text, '')"
    : "''";
  const currentPawnFilter = playerStateColumns.has("player_pawn_id")
    ? " and (ps.player_pawn_id is null or ps.player_pawn_id = 0 or ps.player_pawn_id = a.id)"
    : "";
  const currentPawnPriority = playerStateColumns.has("player_pawn_id")
    ? "when ps.player_pawn_id = a.id then 0"
    : "when false then 0";
  const lastSeenWithOnlineFallback = `
    case
      when ${hasOnlineStatus ? "coalesce(ps.online_status::text, '') = 'Online'" : "false"}
        then coalesce(nullif(${lastSeenSelect}, ''), (current_timestamp at time zone 'UTC')::text)
      else ${lastSeenSelect}
    end
  `;
  let baseWhere = "a.class ilike '%PlayerCharacter%'";
  baseWhere += ` and a.id <> ${INTERNAL_GM_PLAYER_PAWN_ID}::bigint`;
  baseWhere += ` and ${resolvedFlsId} <> 'A5C0DE5E12A00001'`;
  baseWhere += ` and ${resolvedFlsId} <> 'A5C0DE5E12A00002'`;
  baseWhere += ` and ${resolvedFuncomId} <> 'Server#0001'`;
  baseWhere += ` and ${resolvedFuncomId} <> 'MessageOfTheDay#0001'`;
  baseWhere += " and coalesce(ps.character_name, '') <> 'Server'";
  baseWhere += " and coalesce(ps.character_name, '') <> 'Message of the Day'";
  if (hasOnlineStatus) {
    baseWhere += " and not (nullif(trim(coalesce(ps.character_name, '')), '') is null and coalesce(ps.online_status::text, '') <> 'Online')";
  }
  baseWhere += currentPawnFilter;

  const normalizedBannedFlsIds = [...new Set((Array.isArray(bannedFlsIds) ? bannedFlsIds : [])
    .map((value) => String(value || "").trim().toLowerCase())
    .filter((value) => /^[a-f0-9]{15,64}$/.test(value)))]
    .slice(0, 2000);
  const values = [normalizedBannedFlsIds];
  const bannedExpression = `lower(${resolvedFlsId}) = any($1::text[])`;
  let where = baseWhere;
  if (hasOnlineStatus) {
    if (status === "online") where += ` and not (${bannedExpression}) and coalesce(ps.online_status::text, '') = 'Online'`;
    if (status === "offline") where += ` and not (${bannedExpression}) and coalesce(ps.online_status::text, '') <> 'Online'`;
  }
  if (status === "banned") where += ` and (${bannedExpression})`;
  // Scoping fails closed: an array (even an empty one) means "restrict to
  // these controllers"; only `undefined` means unscoped (issue #1116).
  const scopedIds = Array.isArray(controllerIds)
    ? controllerIds.filter((id) => id !== null && id !== undefined && String(id) !== "").map(String)
    : null;
  const scopeClause = (paramIndex) => scopedIds === null ? ""
    : scopedIds.length > 0 ? ` and ps.player_controller_id::text = any($${paramIndex}::text[])` : " and false";
  if (scopedIds !== null && scopedIds.length > 0) values.push(scopedIds);
  where += scopeClause(values.length);
  // This is deliberately opt-in for the Players page instead of changing the
  // shared player API contract. Internal scanners, addon integrations and
  // administrative player pickers still receive every player unless their
  // caller explicitly requests the recent-player view. Online players always
  // remain visible. An offline row with no usable activity timestamp is
  // treated as inactive, which keeps abandoned character-creation records from
  // permanently occupying the Active Players table.
  if (safeInactiveWeeks !== null && status !== "banned") {
    values.push(safeInactiveWeeks);
    const inactiveWeeksParameter = values.length;
    where += ` and (${hasOnlineStatus ? "coalesce(ps.online_status::text, '') = 'Online' or " : ""}(
      nullif(trim(coalesce(${lastSeenSelect}, '')), '') is not null
      and nullif(trim(coalesce(${lastSeenSelect}, '')), '')::timestamp with time zone
          >= current_timestamp - ($${inactiveWeeksParameter}::int * interval '1 week')
    ))`;
  }
  if (q) {
    values.push(`%${q}%`);
    const fuzzySearchParameter = values.length;
    values.push(String(q));
    const exactIdParameter = values.length;
    where += ` and (ps.character_name ilike $${fuzzySearchParameter} or ${resolvedFlsId} ilike $${fuzzySearchParameter} or a.id::text = $${exactIdParameter} or a.owner_account_id::text = $${exactIdParameter})`;
  }
  values.push(safePageSize, offset);
  const limitParamIndex = values.length - 1;
  const offsetParamIndex = values.length;

  const result = await db.query(`
    with player_rows as (
      select a.id as actor_id,
             a.id as player_pawn_id,
             coalesce(a.owner_account_id, 0) as account_id,
             coalesce(ps.character_name, '') as character_name,
             coalesce(ps.player_controller_id, 0) as player_controller_id,
             ${resolvedFuncomId} as funcom_id,
             ${resolvedFlsId} as fls_id,
             case
               when nullif(${resolvedFlsId}, '') is not null then ${resolvedFlsId}
               when a.owner_account_id is not null and a.owner_account_id <> 0 then a.owner_account_id::text
               else ''
             end as action_player_id,
             a.class,
             coalesce(a.map, '') as map,
             coalesce(a.partition_id, 0) as partition_id,
             ${worldPartitionSelect}
             ${hasOnlineStatus ? "coalesce(ps.online_status::text, 'Offline')" : "'Offline'"} as actual_online_status,
             case when ${bannedExpression} then 'Banned'
                  else ${hasOnlineStatus ? "coalesce(ps.online_status::text, 'Offline')" : "'Offline'"}
             end as online_status,
             (${bannedExpression}) as is_banned,
             ${loginSessionSelect} as login_session,
             ${lastSeenWithOnlineFallback} as last_seen,
             ${totalPlaytimeSelect} as total_playtime_seconds,
             coalesce(nullif(ps.player_controller_id, 0), nullif(a.owner_account_id, 0), a.id) as dedupe_key,
             case
               ${currentPawnPriority}
               when coalesce(ps.character_name, '') <> '' then 1
               else 2
             end as row_priority,
             case when ${hasOnlineStatus ? "coalesce(ps.online_status::text, '') = 'Online'" : "false"} then 0 else 1 end as online_priority
      from dune.actors a
      left join dune.player_state ps on ps.account_id = a.owner_account_id
      left join dune.accounts ac on ac.id = a.owner_account_id
      ${playerPlaytimeJoin}
      ${encryptedAccountsJoin}
      ${worldPartitionJoin}
      where ${where}
    ),
    deduped_players as (
      select distinct on (dedupe_key)
             actor_id,
             player_pawn_id,
             account_id,
             character_name,
             player_controller_id,
             funcom_id,
             fls_id,
             action_player_id,
             class,
             map,
             partition_id,
             partition_map,
             dimension_index,
             actual_online_status,
             online_status,
             is_banned,
             login_session,
             last_seen,
             total_playtime_seconds
      from player_rows
      order by dedupe_key, row_priority, online_priority, actor_id desc
    ),
    totals as (
      select count(*)::int as total_count,
             count(*) filter (where online_status = 'Online')::int as online_count
      from deduped_players
    )
    select paged.*, totals.total_count, totals.online_count
    from totals
    left join lateral (
      select *
      from deduped_players
      order by ${pagedOrder}
      limit $${limitParamIndex} offset $${offsetParamIndex}
    ) paged on true
    order by ${pagedOrder}`, values);

  let totalsResult = null;
  if (includeTotals) {
    // The window total_count is the server-wide figure: never reuse it for a scoped (player) query.
    if (scopedIds === null && where === baseWhere && result.rows[0] && result.rows[0].actor_id !== null && result.rows[0].actor_id !== undefined) {
      totalsResult = { rows: [{ total_players: Number(result.rows[0].total_count || 0) }] };
    } else {
      totalsResult = await db.query(`
        with player_rows as (
          select coalesce(nullif(ps.player_controller_id, 0), nullif(a.owner_account_id, 0), a.id) as dedupe_key
          from dune.actors a
          left join dune.player_state ps on ps.account_id = a.owner_account_id
          left join dune.accounts ac on ac.id = a.owner_account_id
          ${encryptedAccountsJoin}
          where ${baseWhere}${scopeClause(1)}
        )
        select count(distinct dedupe_key)::int as total_players
        from player_rows`, scopedIds !== null && scopedIds.length > 0 ? [scopedIds] : []);
    }
  }

  return {
    capabilities: {
      players: true,
      status,
      statusFilterApplied: hasOnlineStatus,
      banFilterApplied: true,
      inactiveFilterApplied: safeInactiveWeeks !== null && status !== "banned",
      inactiveWeeks: safeInactiveWeeks
    },
    totalCount: result.rows[0] ? Number(result.rows[0].total_count) : 0,
    onlineCount: hasOnlineStatus && !q && (status === "all" || status === "online")
      ? Number(result.rows[0]?.online_count ?? 0)
      : undefined,
    totalPlayers: totalsResult ? (totalsResult.rows[0] ? Number(totalsResult.rows[0].total_players) : 0) : undefined,
    rows: result.rows
      .filter((row) => row.actor_id !== null && row.actor_id !== undefined)
      .map(({ total_count, online_count, partition_map, dimension_index, ...row }) => ({
        ...row,
        partition_id: Number(row.partition_id || 0),
        partitionMap: String(partition_map || ""),
        dimensionIndex: Number(dimension_index || 0)
      }))
  };
}

const LIST_ALL_PLAYERS_PAGE_SIZE = 200;

// Internal call sites (care package scans, message-of-the-day, announcements, leadership)
// need every matching player, not one UI page — loop pages instead of relying on a single
// listPlayers() call, since that now caps at LIST_ALL_PLAYERS_PAGE_SIZE per page.
export async function listAllPlayers(db, { status = "all", q = "" } = {}) {
  let page = 0;
  let rows = [];
  let first = null;
  for (;;) {
    const result = await listPlayers(db, { status, q, page, pageSize: LIST_ALL_PLAYERS_PAGE_SIZE, includeTotals: false });
    if (!first) first = result;
    if (!result?.capabilities?.players) return result;
    rows = rows.concat(result.rows || []);
    // If this page returned fewer rows than requested, we've reached the last page
    if ((result.rows || []).length < LIST_ALL_PLAYERS_PAGE_SIZE) break;
    page += 1;
  }
  return { ...first, rows };
}

// Battlegroup-wide count of real players currently online. The restart queue
// uses it to decide immediate-vs-countdown. dune.player_state is
// battlegroup-wide (one Postgres for every map), so a single aggregate covers
// the whole battlegroup. Excludes the game's own reserved identities (GM,
// Server, Message of the Day) by their stable pawn ids -- not by display name,
// which may be encrypted/absent and could collide with a real player -- so an
// idle server never looks occupied.
export async function countOnlinePlayers(db) {
  if (!(await tableExists(db, "player_state"))) return { supported: false, online: 0, total: 0 };
  const personaFilter = SYSTEM_PERSONA_PAWN_IDS.map((id) => `${id}::bigint`).join(", ");
  const result = await db.query(`
    select count(*) filter (where coalesce(online_status::text, '') = 'Online')::int as online,
           count(*)::int as total
    from dune.player_state
    where coalesce(player_pawn_id, 0) not in (${personaFilter})`);
  const r = result.rows?.[0] || {};
  return { supported: true, online: Number(r.online || 0), total: Number(r.total || 0) };
}

// Scoped online count for a single restart target (a map or sietch partition),
// so the restart queue can decide "immediate vs countdown" -- and tell the
// admin -- based on who is actually on that map, not the whole battlegroup.
// Resolves to one or more partition ids: a direct partitionId wins; otherwise
// `map` is looked up against dune.world_partition.map, which is the same
// namespace the restart machinery already uses for its targets (see
// partitionRestartTargets above) -- never dune.actors.map, which names the
// in-game region instead of the partition. Returns { supported: false } when
// neither resolves to a real partition, so callers fall back to the
// battlegroup-wide count rather than silently reporting zero.
export async function countOnlinePlayersForTarget(db, { partitionId, map } = {}) {
  if (!(await tableExists(db, "player_state")) || !(await tableExists(db, "actors"))) {
    return { supported: false, online: 0, total: 0 };
  }
  const partitionIds = await resolveRestartTargetPartitionIds(db, { partitionId, map });
  if (!partitionIds.length) return { supported: false, online: 0, total: 0 };
  const result = await db.query(`
    select count(*) filter (where coalesce(ps.online_status::text, '') = 'Online')::int as online,
           count(*)::int as total
    from dune.actors a
    join dune.player_state ps on ps.player_pawn_id = a.id
    where a.partition_id = any($1::int[])
      and a.id not in (${SYSTEM_PERSONA_PAWN_IDS.map((id) => `${id}::bigint`).join(", ")})`, [partitionIds]);
  const r = result.rows?.[0] || {};
  return { supported: true, online: Number(r.online || 0), total: Number(r.total || 0) };
}

async function resolveRestartTargetPartitionIds(db, { partitionId, map } = {}) {
  const direct = Number(partitionId);
  if (Number.isInteger(direct) && direct > 0) return [direct];
  const mapName = String(map || "").trim();
  if (!mapName || !(await tableExists(db, "world_partition"))) return [];
  const result = await db.query("select partition_id from dune.world_partition where map = $1", [mapName]);
  return result.rows
    .map((row) => Number(row.partition_id))
    .filter((id) => Number.isInteger(id) && id > 0);
}

export async function addonLeadershipPlayers(db) {
  const result = await listAllPlayers(db, {});
  if (!result?.capabilities?.players) return result;
  const rows = result.rows || [];
  const [levels, factions, guilds] = await Promise.all([
    leadershipLevels(db).catch(() => new Map()),
    leadershipFactions(db).catch(() => new Map()),
    leadershipGuilds(db).catch(() => new Map())
  ]);
  return {
    capabilities: { players: true, leadership: true },
    rows: rows.map((row) => {
      const controllerId = String(row.player_controller_id || "");
      const actorId = String(row.actor_id || "");
      const accountId = String(row.account_id || "");
      const flsId = String(row.fls_id || "");
      const funcomId = String(row.funcom_id || "");
      const actionPlayerId = String(row.action_player_id || flsId || funcomId || actorId);
      return {
        playerId: actionPlayerId,
        actionPlayerId,
        actorId,
        controllerId,
        accountId,
        flsId,
        funcomId,
        name: row.character_name || `Player ${actorId}`,
        level: levels.get(controllerId) || levels.get(actorId) || 0,
        faction: factions.get(controllerId) || factions.get(actorId) || "Unassigned",
        guild: guilds.get(controllerId) || guilds.get(actorId) || guilds.get(accountId) || "Unavailable",
        status: row.online_status || "Offline",
        map: row.map || "",
        lastSeen: row.last_seen || ""
      };
    })
  };
}

// Stable, typed progression surface for addons. Keep unsupported categories
// explicit instead of inviting third-party SQL to guess at a changing Funcom
// schema or treating Codex discovery as achievement/exploration progress.
export async function addonPlayerProgression(db, id, journeyTagsData = {}) {
  const resolvedPlayer = await resolvePlayerTargetCached(db, id);
  const actorId = resolvedPlayer.actorId;
  const safe = (promise, capability, reason) => promise.catch((error) => ({
    capabilities: { [capability]: false },
    reason: String(error?.message || reason)
  }));
  const [progression, factions, journey] = await Promise.all([
    safe(playerProgression(db, actorId), "progression", "Player progression is unavailable."),
    safe(playerFactions(db, actorId, journeyTagsData), "factions", "Faction progression is unavailable."),
    safe(playerJourney(db, actorId, journeyTagsData), "journey", "Story and side-quest progression is unavailable.")
  ]);
  const player = progression.player || factions.player || journey.player || resolvedPlayer;
  return {
    player,
    capabilities: {
      level: Boolean(progression.capabilities?.progression),
      faction: Boolean(factions.capabilities?.factions),
      story: Boolean(journey.capabilities?.journey),
      sideQuests: Boolean(journey.capabilities?.journey),
      exploration: false,
      achievements: false
    },
    level: progression.capabilities?.progression ? {
      level: Number(progression.level || 0),
      xp: Number(progression.xp || 0),
      totalSkillPoints: Number(progression.totalSkillPoints || 0),
      unspentSkillPoints: Number(progression.unspentSkillPoints || 0)
    } : null,
    faction: factions.capabilities?.factions ? factions.rows || [] : [],
    story: journey.capabilities?.journey ? journey.rows?.story || [] : [],
    sideQuests: journey.capabilities?.journey ? journey.rows?.contract || [] : [],
    unsupported: {
      exploration: "The current game database has no verified exploration-progress source.",
      achievements: "The current game database has no verified achievement-progress source."
    },
    reasons: {
      level: progression.reason || "",
      faction: factions.reason || "",
      story: journey.reason || ""
    }
  };
}

// Addons that correlate external player activity (for example chat events)
// need stable game and platform identities, but not the broader player REST
// API. Keep this response deliberately narrow and permission it through the
// addon bridge's existing players:read grant.
export async function addonPlayerIdentities(db) {
  const result = await listAllPlayers(db, {});
  if (!result?.capabilities?.players) return result;
  const rows = result.rows || [];
  const accountIds = [...new Set(rows
    .map((row) => String(row.account_id || ""))
    .filter((value) => /^[1-9][0-9]*$/.test(value)))];
  const platforms = new Map();

  if (accountIds.length && await tableExists(db, "accounts")) {
    const accountColumns = await columnsFor(db, "accounts");
    const platformIdSelect = accountColumns.has("platform_id")
      ? "coalesce(platform_id::text, '')"
      : "''";
    const platformNameSelect = accountColumns.has("platform_name")
      ? "coalesce(platform_name::text, '')"
      : "''";
    const platformResult = await db.query(`
      select id::text as account_id,
             ${platformIdSelect} as platform_id,
             ${platformNameSelect} as platform_name
      from dune.accounts
      where id = any($1::bigint[])`, [accountIds]);
    for (const row of platformResult.rows) {
      platforms.set(String(row.account_id), {
        platformId: String(row.platform_id || ""),
        platformName: String(row.platform_name || "")
      });
    }
  }

  return {
    capabilities: { players: true, identities: true },
    rows: rows.map((row) => {
      const actorId = String(row.actor_id || "");
      const accountId = String(row.account_id || "");
      const platform = platforms.get(accountId) || { platformId: "", platformName: "" };
      return {
        actorId,
        controllerId: String(row.player_controller_id || ""),
        accountId,
        name: row.character_name || `Player ${actorId}`,
        funcomId: String(row.funcom_id || ""),
        flsId: String(row.fls_id || ""),
        platformId: platform.platformId,
        platformName: platform.platformName,
        status: row.online_status || "Offline",
        map: row.map || ""
      };
    })
  };
}

async function leadershipLevels(db) {
  const levels = new Map();
  if (await tableExists(db, "player_state") && await tableExists(db, "actor_fgl_entities") && await tableExists(db, "fgl_entities")) {
    const result = await db.query(`
      select ps.player_controller_id::text as player_controller_id,
             ps.player_pawn_id::text as player_pawn_id,
             (fe.components->'FLevelComponent'->1->>'TotalXPEarned')::bigint as xp
      from dune.player_state ps
      join dune.actor_fgl_entities afe on afe.actor_id = ps.player_pawn_id
      join dune.fgl_entities fe on fe.entity_id = afe.entity_id
      where afe.slot_name = 'DuneCharacter'
        and fe.components ? 'FLevelComponent'`);
    for (const row of result.rows) {
      const level = xpToLevel(Number(row.xp || 0));
      if (row.player_controller_id) levels.set(String(row.player_controller_id), level);
      if (row.player_pawn_id) levels.set(String(row.player_pawn_id), level);
    }
    if (levels.size) return levels;
  }
  if (!(await tableExists(db, "specialization_tracks"))) return levels;
  const result = await db.query(`
    select player_id::text as player_id,
           coalesce(max(level), 0)::int as level
    from dune.specialization_tracks
    group by player_id`);
  for (const row of result.rows) levels.set(String(row.player_id), Number(row.level) || 0);
  return levels;
}

async function leadershipFactions(db) {
  const current = await leadershipCurrentFactions(db);
  const [guild, reputation] = await Promise.all([
    leadershipGuildFactions(db),
    leadershipReputationFactions(db)
  ]);
  const factions = new Map(current);
  for (const [actorId, faction] of guild) {
    if (!factions.has(actorId)) factions.set(actorId, faction);
  }
  for (const [actorId, faction] of reputation) {
    if (!factions.has(actorId)) factions.set(actorId, faction);
  }
  return factions;
}

async function leadershipCurrentFactions(db) {
  const factions = new Map();
  if (!(await tableExists(db, "player_faction"))) return factions;
  const hasFactions = await tableExists(db, "factions");
  const result = await db.query(`
    select pf.actor_id::text as actor_id,
           pf.faction_id::text as faction_id,
           ${hasFactions ? "coalesce(f.name, '')" : "''"} as faction_name
    from dune.player_faction pf
    ${hasFactions ? "left join dune.factions f on f.id = pf.faction_id" : ""}`);
  for (const row of result.rows) factions.set(String(row.actor_id), factionDisplayName(row));
  return factions;
}

async function leadershipReputationFactions(db) {
  const factions = new Map();
  if (!(await tableExists(db, "player_faction_reputation"))) return factions;
  const hasFactions = await tableExists(db, "factions");
  const result = await db.query(`
    select distinct on (pfr.actor_id)
           pfr.actor_id::text as actor_id,
           pfr.faction_id::text as faction_id,
           ${hasFactions ? "coalesce(f.name, '')" : "''"} as faction_name,
           coalesce(pfr.reputation_amount, 0) as reputation_amount
    from dune.player_faction_reputation pfr
    ${hasFactions ? "left join dune.factions f on f.id = pfr.faction_id" : ""}
    where coalesce(pfr.reputation_amount, 0) > 0
    order by pfr.actor_id, coalesce(pfr.reputation_amount, 0) desc, pfr.faction_id`);
  for (const row of result.rows) factions.set(String(row.actor_id), factionDisplayName(row));
  return factions;
}

async function leadershipGuildFactions(db) {
  const factions = new Map();
  if (!(await tableExists(db, "guild_members")) || !(await tableExists(db, "guilds"))) return factions;
  const memberColumns = await columnsFor(db, "guild_members");
  const guildColumns = await columnsFor(db, "guilds");
  const memberPlayerColumn = firstExistingColumn(memberColumns, ["player_id", "player_controller_id", "actor_id", "account_id", "player_pawn_id"]);
  const memberGuildColumn = firstExistingColumn(memberColumns, ["guild_id", "id"]);
  const guildIdColumn = firstExistingColumn(guildColumns, ["guild_id", "id"]);
  const guildFactionColumn = firstExistingColumn(guildColumns, ["guild_faction", "faction_id", "faction"]);
  if (!memberPlayerColumn || !memberGuildColumn || !guildIdColumn || !guildFactionColumn) return factions;
  const hasFactions = await tableExists(db, "factions");
  const result = await db.query(`
    select gm.${quoteIdentifier(memberPlayerColumn)}::text as player_id,
           g.${quoteIdentifier(guildFactionColumn)}::text as faction_id,
           ${hasFactions ? "coalesce(f.name, '')" : "''"} as faction_name
    from dune.guild_members gm
    join dune.guilds g on g.${quoteIdentifier(guildIdColumn)} = gm.${quoteIdentifier(memberGuildColumn)}
    ${hasFactions ? `left join dune.factions f on f.id = g.${quoteIdentifier(guildFactionColumn)}` : ""}
    where g.${quoteIdentifier(guildFactionColumn)} is not null
      and g.${quoteIdentifier(guildFactionColumn)} <> ${NEUTRAL_GUILD_FACTION_ID}`);
  for (const row of result.rows) {
    if (row.player_id) factions.set(String(row.player_id), factionDisplayName(row));
  }
  return factions;
}

async function leadershipGuilds(db) {
  const guilds = new Map();
  if (!(await tableExists(db, "guild_members")) || !(await tableExists(db, "guilds"))) return guilds;
  const memberColumns = await columnsFor(db, "guild_members");
  const guildColumns = await columnsFor(db, "guilds");
  const memberPlayerColumn = firstExistingColumn(memberColumns, ["player_id", "player_controller_id", "actor_id", "account_id", "player_pawn_id"]);
  const memberGuildColumn = firstExistingColumn(memberColumns, ["guild_id", "id"]);
  const guildIdColumn = firstExistingColumn(guildColumns, ["guild_id", "id"]);
  const guildNameColumn = firstExistingColumn(guildColumns, ["guild_name", "name", "display_name"]);
  if (!memberPlayerColumn || !memberGuildColumn || !guildIdColumn || !guildNameColumn) return guilds;
  const result = await db.query(`
    select gm.${quoteIdentifier(memberPlayerColumn)}::text as player_id,
           coalesce(g.${quoteIdentifier(guildNameColumn)}, '') as guild_name
    from dune.guild_members gm
    join dune.guilds g on g.${quoteIdentifier(guildIdColumn)} = gm.${quoteIdentifier(memberGuildColumn)}
    where nullif(g.${quoteIdentifier(guildNameColumn)}, '') is not null`);
  for (const row of result.rows) {
    if (row.player_id && row.guild_name) guilds.set(String(row.player_id), String(row.guild_name));
  }
  return guilds;
}

const NEUTRAL_GUILD_FACTION_ID = 3;

function guildFactionDisplayName(row) {
  const factionId = row.guild_faction;
  if (!factionId || Number(factionId) === NEUTRAL_GUILD_FACTION_ID) return "Neutral";
  return row.guild_faction_name || `Faction ${factionId}`;
}

const GUILD_SORT_COLUMNS = {
  guild_name: { order: ["lower(guild_name)"] },
  guild_faction: { order: ["lower(coalesce(guild_faction_name, guild_faction, ''))"] },
  member_count: { order: ["member_count"] },
  guild_id: { order: ["guild_id"] }
};

// Numeric-only, de-duplicated, non-zero ids as strings for a bigint[] parameter.
// Anything that is not a plain positive integer is dropped rather than cast, so a
// stray fls/funcom id string can neither throw nor widen a scope.
function memberBigintIds(ids) {
  return [...new Set((ids || []).map((id) => String(id ?? "").trim()).filter((id) => /^[1-9][0-9]{0,17}$/.test(id)))];
}

// Guild ids the given player controllers belong to. Resolves each controller to
// the id spaces guild_members may use (controller, character actor, account),
// exactly the trio portalGuild() has always matched, taken from the caller's OWN
// linked characters and never from a request parameter.
export async function guildIdsForPlayerControllers(db, controllerIds) {
  const controllers = memberBigintIds(controllerIds);
  if (controllers.length === 0) return [];
  if (!(await tableExists(db, "guild_members")) || !(await tableExists(db, "player_state"))) return [];
  const memberColumns = await columnsFor(db, "guild_members");
  const guildColumn = firstExistingColumn(memberColumns, ["guild_id", "id"]);
  const playerColumn = firstExistingColumn(memberColumns, ["player_id", "player_controller_id", "actor_id", "account_id", "player_pawn_id"]);
  if (!guildColumn || !playerColumn) return [];
  const result = await db.query(`
    with own as (
      select ps.player_controller_id::bigint as id from dune.player_state ps where ps.player_controller_id::text = any($1::text[])
      union select ps.player_pawn_id::bigint from dune.player_state ps where ps.player_controller_id::text = any($1::text[])
      union select ps.account_id::bigint from dune.player_state ps where ps.player_controller_id::text = any($1::text[])
    )
    select distinct gm.${quoteIdentifier(guildColumn)}::text as guild_id
    from dune.guild_members gm
    where gm.${quoteIdentifier(playerColumn)} = any (array(select id from own where id is not null and id <> 0))`, [controllers]);
  return result.rows.map((row) => String(row.guild_id));
}

export async function listGuilds(db, { q = "", page = 0, pageSize = 50, sortColumn = "guild_name", sortDirection = "asc", guildIds } = {}) {
  if (!(await tableExists(db, "guilds"))) {
    return { ...unsupported("guilds", ["dune.guilds"]), totalCount: 0, totalGuilds: 0 };
  }
  const guildColumns = await columnsFor(db, "guilds");
  const guildIdColumn = firstExistingColumn(guildColumns, ["guild_id", "id"]);
  const guildNameColumn = firstExistingColumn(guildColumns, ["guild_name", "name", "display_name"]);
  if (!guildIdColumn || !guildNameColumn) {
    return { ...unsupported("guilds", ["dune.guilds"]), totalCount: 0, totalGuilds: 0 };
  }
  const guildFactionColumn = firstExistingColumn(guildColumns, ["guild_faction", "faction_id", "faction"]);
  const guildDescriptionColumn = firstExistingColumn(guildColumns, ["guild_description", "description"]);
  const hasMembers = await tableExists(db, "guild_members");
  let memberGuildColumn = "";
  if (hasMembers) {
    const memberColumns = await columnsFor(db, "guild_members");
    memberGuildColumn = firstExistingColumn(memberColumns, ["guild_id", "id"]);
  }
  const hasFactions = guildFactionColumn && await tableExists(db, "factions");

  const safePageSize = intParam(pageSize, "pageSize", 1, 200);
  const safePage = intParam(page, "page", 0);
  const offset = safePage * safePageSize;
  const safeSortColumn = Object.hasOwn(GUILD_SORT_COLUMNS, sortColumn) ? sortColumn : "guild_name";
  const safeSortDirection = String(sortDirection).toLowerCase() === "desc" ? "desc" : "asc";
  const sortOrder = GUILD_SORT_COLUMNS[safeSortColumn].order;
  const pagedOrder = [...sortOrder, ...(sortOrder.includes("guild_id") ? [] : ["guild_id"])]
    .map((column) => `${column} ${safeSortDirection}`).join(", ");

  const values = [];
  let where = "1=1";
  // Fails closed, like listPlayers' controllerIds: an array (even empty) restricts
  // to those guild ids; only `undefined` means unscoped. Non-numeric entries are dropped.
  const guildScope = Array.isArray(guildIds) ? memberBigintIds(guildIds) : null;
  if (guildScope !== null) {
    if (guildScope.length > 0) {
      values.push(guildScope);
      where += ` and g.${quoteIdentifier(guildIdColumn)} = any($${values.length}::bigint[])`;
    } else {
      where += " and false";
    }
  }
  if (q) {
    values.push(`%${q}%`);
    where += ` and g.${quoteIdentifier(guildNameColumn)} ilike $${values.length}`;
  }
  values.push(safePageSize, offset);
  const limitParamIndex = values.length - 1;
  const offsetParamIndex = values.length;

  const memberCountSelect = hasMembers && memberGuildColumn
    ? `(select count(*) from dune.guild_members gm where gm.${quoteIdentifier(memberGuildColumn)} = g.${quoteIdentifier(guildIdColumn)})`
    : "0";

  const result = await db.query(`
    with matched as (
      select g.${quoteIdentifier(guildIdColumn)}::text as guild_id,
             coalesce(g.${quoteIdentifier(guildNameColumn)}, '') as guild_name,
             ${guildFactionColumn ? `coalesce(g.${quoteIdentifier(guildFactionColumn)}::text, '')` : "''"} as guild_faction,
             ${hasFactions ? "coalesce(f.name, '')" : "''"} as guild_faction_name,
             ${guildDescriptionColumn ? `coalesce(g.${quoteIdentifier(guildDescriptionColumn)}, '')` : "''"} as guild_description,
             ${memberCountSelect}::int as member_count
      from dune.guilds g
      ${hasFactions ? `left join dune.factions f on f.id = g.${quoteIdentifier(guildFactionColumn)}` : ""}
      where ${where}
    ),
    totals as (
      select count(*)::int as total_count
      from matched
    )
    select paged.*, totals.total_count
    from totals
    left join lateral (
      select *
      from matched
      order by ${pagedOrder}
      limit $${limitParamIndex} offset $${offsetParamIndex}
    ) paged on true
    order by ${pagedOrder}`, values);

  // Scoped like the page query, so a scoped caller does not learn the server-wide guild count.
  const totalsResult = guildScope === null
    ? await db.query("select count(*)::int as total_guilds from dune.guilds")
    : guildScope.length > 0
      ? await db.query(`select count(*)::int as total_guilds from dune.guilds g where g.${quoteIdentifier(guildIdColumn)} = any($1::bigint[])`, [guildScope])
      : { rows: [{ total_guilds: 0 }] };

  const rows = result.rows
    .filter((row) => row.guild_id !== null && row.guild_id !== undefined)
    .map(({ total_count, ...row }) => ({ ...row, guild_faction: guildFactionDisplayName(row) }));
  return {
    capabilities: { guilds: true, guildMembers: hasMembers },
    totalCount: result.rows[0] ? Number(result.rows[0].total_count) : 0,
    totalGuilds: totalsResult.rows[0] ? Number(totalsResult.rows[0].total_guilds) : 0,
    rows
  };
}

export async function guildMembers(db, guildId) {
  const id = intParam(guildId, "guild id", 1);
  if (!(await tableExists(db, "guild_members")) || !(await tableExists(db, "guilds"))) {
    return unsupported("guildMembers", ["dune.guild_members", "dune.guilds"]);
  }
  const memberColumns = await columnsFor(db, "guild_members");
  const guildColumns = await columnsFor(db, "guilds");
  const memberGuildColumn = firstExistingColumn(memberColumns, ["guild_id", "id"]);
  const memberPlayerColumn = firstExistingColumn(memberColumns, ["player_id", "player_controller_id", "actor_id", "account_id", "player_pawn_id"]);
  const memberRoleColumn = firstExistingColumn(memberColumns, ["role_id", "role"]);
  const guildIdColumn = firstExistingColumn(guildColumns, ["guild_id", "id"]);
  if (!memberGuildColumn || !memberPlayerColumn || !guildIdColumn) {
    return unsupported("guildMembers", ["dune.guild_members", "dune.guilds"]);
  }

  const hasPlayerState = await tableExists(db, "player_state");
  const hasActors = await tableExists(db, "actors");
  const memberPlayerRef = `gm.${quoteIdentifier(memberPlayerColumn)}`;
  const joins = [];
  if (hasPlayerState) joins.push(`left join dune.player_state ps_by_controller on ps_by_controller.player_controller_id = ${memberPlayerRef}`);
  if (hasActors) joins.push(`left join dune.actors a_by_actor_id on a_by_actor_id.id = ${memberPlayerRef}`);
  if (hasPlayerState) joins.push(`left join dune.player_state ps_by_account on ps_by_account.account_id = coalesce(${hasActors ? "a_by_actor_id.owner_account_id" : "null"}, ${memberPlayerRef})`);
  const characterNameSelect = hasPlayerState
    ? "coalesce(ps_by_controller.character_name, ps_by_account.character_name, '')"
    : "''";

  const result = await db.query(`
    select ${memberPlayerRef}::text as player_id,
           ${memberRoleColumn ? `gm.${quoteIdentifier(memberRoleColumn)}::text` : "''"} as role_id,
           ${characterNameSelect} as character_name
    from dune.guild_members gm
    join dune.guilds g on g.${quoteIdentifier(guildIdColumn)} = gm.${quoteIdentifier(memberGuildColumn)}
    ${joins.join("\n    ")}
    where gm.${quoteIdentifier(memberGuildColumn)} = $1
    order by ${memberRoleColumn ? `gm.${quoteIdentifier(memberRoleColumn)} asc, ` : ""}lower(${characterNameSelect})`, [id]);

  return { capabilities: { guildMembers: true }, rows: result.rows };
}

const GUILD_OFFICER_ROLE_ID = 50;
const GUILD_LEADER_ROLE_ID = 100;
const MAX_GUILD_COUNT_PER_PLAYER = 1; // real game invariant -- get_guild_for_player does a bare SELECT INTO with no LIMIT, implying one guild per player
const DEFAULT_MAX_MEMBERS_PER_GUILD = 32;
// Verified against dune.guild_handle_actor_delete in the shipped database: the game's own
// generic database-removal path publishes reason 0 through dune.remove_guild_members.
const GUILD_REMOVE_REASON_DATABASE_REMOVAL = 0;

// The four guild mutations below hardcode literal guild_id/player_id/role_id/guild_name column
// names in raw SQL, unlike guildMembers()'s defensive firstExistingColumn() resolution for reads
// -- because these column names are what dune.promote_guild_member/dune.add_guild_member/
// dune.remove_guild_members/dune.disband_guild's own PL/pgSQL bodies reference internally, so any
// schema where those functions exist must already have these exact names. This check still
// verifies it directly (rather than relying solely on functionExists) so a schema drift a future
// game patch introduces surfaces as a clean "unsupported" response instead of a raw SQL error.
async function guildIdentityColumnsExist(db, { members = [] } = {}) {
  const guildColumns = await columnsFor(db, "guilds");
  if (!guildColumns.has("guild_id") || !guildColumns.has("guild_name")) return false;
  if (!members.length) return true;
  const memberColumns = await columnsFor(db, "guild_members");
  return members.every((column) => memberColumns.has(column));
}

async function lockGuildOperations(db) {
  // Match the lock order used by every shipped guild mutation. Taking the game's advisory
  // transaction lock before row locks avoids deadlocking with an in-game mutation that already
  // owns the advisory lock and is waiting for the same guild row.
  await db.query("select dune.guilds_get_exclusive_operation_lock()");
}

async function supportsGuildPromotion(db) {
  return await tableExists(db, "guild_members") && await tableExists(db, "guilds") &&
    await functionExists(db, "dune.promote_guild_member(bigint,bigint,smallint)") &&
    await guildIdentityColumnsExist(db, { members: ["guild_id", "player_id", "role_id"] });
}

// dune.promote_guild_member(guild_id, player_id, new_role) only special-cases new_role = 100
// (it demotes whoever currently holds it); for any other target role it's a plain role_id
// update. This lets Promote graduate a Member straight to Officer with no leader side effect,
// and Officer to Leader (with the automatic leader demotion), using the one real stored
// procedure -- confirmed by reading its body in .claude/dune_backup.sql before relying on it.
export async function promoteGuildMember(db, guildId, playerId) {
  await requireCapability(await supportsGuildPromotion(db), "Guild leadership changes require dune.guild_members, dune.guilds, and dune.promote_guild_member(bigint,bigint,smallint).");
  const safeGuildId = intParam(guildId, "guild id", 1);
  const safePlayerId = intParam(playerId, "player id", 1);

  return db.transaction(async (tx) => {
    await lockGuildOperations(tx);
    // Lock the guilds row first -- guaranteed to exist if the guild is real, giving concurrent
    // promote requests for the same guild something to serialize against even before touching
    // guild_members. Same technique as the inventory-row lock in refillBaseGenerators.
    const guild = await tx.query("select guild_id, guild_name from dune.guilds where guild_id = $1 for update", [safeGuildId]);
    if (!guild.rowCount) throw new Error(`Guild ${safeGuildId} was not found.`);

    const member = await tx.query(
      "select role_id::text as role_id from dune.guild_members where guild_id = $1 and player_id = $2 for update",
      [safeGuildId, safePlayerId]
    );
    if (!member.rowCount) throw new Error(`Player ${safePlayerId} is not a member of guild ${safeGuildId}.`);
    const currentRole = Number(member.rows[0].role_id);
    if (currentRole >= GUILD_LEADER_ROLE_ID) {
      return { ok: true, alreadyLeader: true, guildId: safeGuildId, playerId: safePlayerId };
    }
    const nextRole = currentRole >= GUILD_OFFICER_ROLE_ID ? GUILD_LEADER_ROLE_ID : GUILD_OFFICER_ROLE_ID;

    let previousLeaderId = null;
    if (nextRole === GUILD_LEADER_ROLE_ID) {
      const previousLeader = await tx.query(
        "select player_id from dune.guild_members where guild_id = $1 and role_id = $2",
        [safeGuildId, GUILD_LEADER_ROLE_ID]
      );
      previousLeaderId = previousLeader.rows[0]?.player_id ? String(previousLeader.rows[0].player_id) : null;
    }

    await tx.query("select dune.promote_guild_member($1::bigint, $2::bigint, $3::smallint)", [safeGuildId, safePlayerId, nextRole]);

    return {
      ok: true,
      guildId: safeGuildId,
      guildName: guild.rows[0].guild_name,
      playerId: safePlayerId,
      newRoleId: nextRole,
      previousLeaderId,
      message: nextRole === GUILD_LEADER_ROLE_ID
        ? "Leadership was updated in the database. Online players may need to relog before the change appears in-game."
        : "Rank was updated in the database. Online players may need to relog before the change appears in-game."
    };
  });
}

async function supportsGuildDemotion(db) {
  return await tableExists(db, "guild_members") && await tableExists(db, "guilds") &&
    await functionExists(db, "dune.demote_guild_member(bigint,bigint,smallint)") &&
    await guildIdentityColumnsExist(db, { members: ["guild_id", "player_id", "role_id"] });
}

// dune.demote_guild_member(guild_id, player_id, new_role) already refuses to demote the guild
// leader itself (raises "Trying to demote admin. promote a member to admin instead."), and this
// feature only ever offers Demote on Officer rows (Leader and Member are excluded in the UI), so
// Demote always targets the plain Member role.
export async function demoteGuildMember(db, guildId, playerId) {
  await requireCapability(await supportsGuildDemotion(db), "Guild demotions require dune.guild_members, dune.guilds, and dune.demote_guild_member(bigint,bigint,smallint).");
  const safeGuildId = intParam(guildId, "guild id", 1);
  const safePlayerId = intParam(playerId, "player id", 1);

  return db.transaction(async (tx) => {
    await lockGuildOperations(tx);
    const guild = await tx.query("select guild_id from dune.guilds where guild_id = $1 for update", [safeGuildId]);
    if (!guild.rowCount) throw new Error(`Guild ${safeGuildId} was not found.`);

    const member = await tx.query(
      "select role_id::text as role_id from dune.guild_members where guild_id = $1 and player_id = $2 for update",
      [safeGuildId, safePlayerId]
    );
    if (!member.rowCount) throw new Error(`Player ${safePlayerId} is not a member of guild ${safeGuildId}.`);
    const currentRole = Number(member.rows[0].role_id);
    if (currentRole >= GUILD_LEADER_ROLE_ID) {
      throw new Error("This player is the guild leader. Promote another member to Leader before demoting them.");
    }
    if (currentRole < GUILD_OFFICER_ROLE_ID) {
      throw new Error(`Player ${safePlayerId} is already a Member and cannot be demoted further.`);
    }

    await tx.query("select dune.demote_guild_member($1::bigint, $2::bigint, $3::smallint)", [safeGuildId, safePlayerId, 1]);

    return { ok: true, guildId: safeGuildId, playerId: safePlayerId };
  });
}

async function supportsGuildAdd(db) {
  return await tableExists(db, "guild_members") && await tableExists(db, "guilds") &&
    await functionExists(db, "dune.add_guild_member(bigint,bigint,smallint,integer,integer,smallint)") &&
    await guildIdentityColumnsExist(db);
}

export async function addGuildMember(db, guildId, playerId, roleId = 1, maxMembersPerGuild = DEFAULT_MAX_MEMBERS_PER_GUILD) {
  await requireCapability(await supportsGuildAdd(db), "Adding guild members requires dune.guild_members, dune.guilds, and dune.add_guild_member(bigint,bigint,smallint,integer,integer,smallint).");
  const safeGuildId = intParam(guildId, "guild id", 1);
  const safeRole = intParam(roleId, "role id", 1, 99); // Add Member never creates a second Leader -- promote is a separate, explicit action
  const safeMaxMembers = intParam(maxMembersPerGuild, "maximum guild members", 1, 2147483647);

  return db.transaction(async (tx) => {
    await lockGuildOperations(tx);
    const guild = await tx.query("select guild_id, guild_name from dune.guilds where guild_id = $1 for update", [safeGuildId]);
    if (!guild.rowCount) throw new Error(`Guild ${safeGuildId} was not found.`);

    // add_guild_member uses this limit only to decide when invitations should be cleared; it
    // does not reject an over-capacity insert itself. Enforce the effective server limit while
    // holding the same guild-row lock that serializes concurrent Console additions.
    const memberCount = await tx.query("select count(*)::int as count from dune.guild_members where guild_id = $1", [safeGuildId]);
    const currentMembers = Number(memberCount.rows[0]?.count || 0);
    if (currentMembers >= safeMaxMembers) {
      throw new Error(`Guild ${safeGuildId} already has the configured maximum of ${safeMaxMembers} members.`);
    }

    const player = await resolvePlayerMutationTarget(tx, playerId);
    try {
      // dune.add_guild_member(in_player_id, in_guild_id, ...) -- player id comes first,
      // confirmed against the real function signature in .claude/dune_backup.sql and against
      // a live restore of it (an earlier version of this code had these two swapped).
      await tx.query(
        "select dune.add_guild_member($1::bigint, $2::bigint, $3::smallint, $4::integer, $5::integer, $6::smallint)",
        [player.controllerId, safeGuildId, safeRole, MAX_GUILD_COUNT_PER_PLAYER, safeMaxMembers, NEUTRAL_GUILD_FACTION_ID]
      );
    } catch (error) {
      if (/Cannot insert more than/.test(error.message)) throw new Error("This player is already in a guild. Remove them from their current guild first.");
      if (/non existing guild/.test(error.message)) throw new Error(`Guild ${safeGuildId} was not found.`);
      if (/non compatible/.test(error.message)) throw new Error("This player's faction is not compatible with this guild.");
      throw error;
    }

    return { ok: true, guildId: safeGuildId, guildName: guild.rows[0].guild_name, playerId: player.controllerId, roleId: safeRole };
  });
}

async function supportsGuildRemove(db) {
  return await tableExists(db, "guild_members") && await tableExists(db, "guilds") &&
    await functionExists(db, "dune.remove_guild_members(bigint[],bigint,smallint)") &&
    await guildIdentityColumnsExist(db, { members: ["guild_id", "player_id", "role_id"] });
}

export async function removeGuildMember(db, guildId, playerId) {
  await requireCapability(await supportsGuildRemove(db), "Removing guild members requires dune.guild_members, dune.guilds, and dune.remove_guild_members(bigint[],bigint,smallint).");
  const safeGuildId = intParam(guildId, "guild id", 1);
  const safePlayerId = intParam(playerId, "player id", 1);

  return db.transaction(async (tx) => {
    await lockGuildOperations(tx);
    const guild = await tx.query("select guild_id from dune.guilds where guild_id = $1 for update", [safeGuildId]);
    if (!guild.rowCount) throw new Error(`Guild ${safeGuildId} was not found.`);

    const member = await tx.query(
      "select role_id::text as role_id from dune.guild_members where guild_id = $1 and player_id = $2 for update",
      [safeGuildId, safePlayerId]
    );
    if (!member.rowCount) throw new Error(`Player ${safePlayerId} is not a member of guild ${safeGuildId}.`);
    if (Number(member.rows[0].role_id) >= GUILD_LEADER_ROLE_ID) {
      throw new Error("This player is the guild leader. Promote another member to Leader before removing them.");
    }

    // The leader check above happens inside this same locked transaction (guild row + member
    // row both FOR UPDATE), so there's no window for a concurrent promote to change leadership
    // between the check and the delete below.
    await tx.query("select dune.remove_guild_members($1::bigint[], $2::bigint, $3::smallint)", [[safePlayerId], safeGuildId, GUILD_REMOVE_REASON_DATABASE_REMOVAL]);

    return { ok: true, guildId: safeGuildId, playerId: safePlayerId };
  });
}

async function supportsGuildDisband(db) {
  return await tableExists(db, "guilds") && await tableExists(db, "guild_members") &&
    await functionExists(db, "dune.disband_guild(bigint)") &&
    await guildIdentityColumnsExist(db, { members: ["guild_id"] });
}

export async function disbandGuild(db, guildId) {
  await requireCapability(await supportsGuildDisband(db), "Disbanding a guild requires dune.guilds and dune.disband_guild(bigint).");
  const safeGuildId = intParam(guildId, "guild id", 1);

  return db.transaction(async (tx) => {
    await lockGuildOperations(tx);
    const guild = await tx.query("select guild_id, guild_name from dune.guilds where guild_id = $1 for update", [safeGuildId]);
    if (!guild.rowCount) throw new Error(`Guild ${safeGuildId} was not found.`);

    const memberCount = await tx.query("select count(*)::int as count from dune.guild_members where guild_id = $1", [safeGuildId]);

    // dune.disband_guild deletes the guilds row; guild_members rows for this guild go with it via
    // guild_members_guild_id_fkey (FOREIGN KEY ... REFERENCES dune.guilds ON DELETE CASCADE), so
    // there is nothing left for us to clean up here.
    await tx.query("select dune.disband_guild($1::bigint)", [safeGuildId]);

    return { ok: true, guildId: safeGuildId, guildName: guild.rows[0].guild_name, memberCount: memberCount.rows[0]?.count || 0 };
  });
}

function firstExistingColumn(columns, names) {
  return names.find((name) => columns.has(name)) || "";
}

async function journeyIdentitySchema(db) {
  if (!(await tableExists(db, "journey_story_node")) || !(await tableExists(db, "player_tags"))) return null;
  const journeyColumns = await columnsFor(db, "journey_story_node");
  const tagColumns = await columnsFor(db, "player_tags");
  const journeyIdColumn = firstExistingColumn(journeyColumns, ["character_id", "account_id"]);
  const tagIdColumn = firstExistingColumn(tagColumns, ["character_id", "account_id"]);
  if (!journeyIdColumn || !tagIdColumn || journeyIdColumn !== tagIdColumn) return null;
  return { journeyIdColumn, tagIdColumn };
}

function playerJourneyIdentity(player, columnName) {
  if (columnName === "character_id") return player.playerStateId;
  return player.accountId;
}

// A later game build replaced tutorial_per_player.tutorial_state's smallint
// column with a dune.tutorialstate enum (Active/Revealed/Completed/Canceled/
// None), and create_or_update_tutorial_entry's third parameter changed to
// match. Both generations are live across deployments, so every read and
// write goes through these two helpers instead of assuming one shape.
const TUTORIAL_STATE_ENUM_LABELS = { 0: "None", 1: "Revealed", 2: "Completed" };

function tutorialStateToLegacyNumber(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  const text = String(value);
  if (/^-?\d+$/.test(text)) return Number(text);
  if (text === "Completed") return 2;
  if (text === "Revealed" || text === "Active") return 1;
  return 0;
}

async function tutorialEntryStateType(db) {
  if (await functionExists(db, "dune.create_or_update_tutorial_entry(bigint,smallint,dune.tutorialstate)")) return "enum";
  if (await functionExists(db, "dune.create_or_update_tutorial_entry(bigint,smallint,smallint)")) return "smallint";
  return null;
}

async function writeTutorialEntry(db, playerId, tutorialId, legacyState) {
  if (await tutorialEntryStateType(db) === "enum") {
    const label = TUTORIAL_STATE_ENUM_LABELS[legacyState] || "None";
    await db.query("select dune.create_or_update_tutorial_entry($1::bigint, $2::smallint, $3::dune.tutorialstate)", [playerId, tutorialId, label]);
    return;
  }
  await db.query("select dune.create_or_update_tutorial_entry($1::bigint, $2::smallint, $3::smallint)", [playerId, tutorialId, legacyState]);
}

async function playerLastSeenSelect(db) {
  const candidates = [
    ["player_state", "ps", ["last_seen", "last_seen_at", "last_online", "last_online_at", "last_avatar_activity", "last_login", "last_login_at", "last_login_time", "last_activity", "last_activity_at", "updated_at"]],
    ["actors", "a", ["last_seen", "last_seen_at", "last_online", "last_online_at", "last_login", "last_login_at", "last_activity", "last_activity_at", "updated_at"]],
    ["accounts", "ac", ["last_seen", "last_seen_at", "last_online", "last_online_at", "last_login", "last_login_at", "last_activity", "last_activity_at", "updated_at"]]
  ];
  for (const [table, alias, names] of candidates) {
    if (!(await tableExists(db, table))) continue;
    const columns = await columnsFor(db, table);
    const found = names.find((name) => columns.has(name));
    if (found) return `${alias}.${quoteIdentifier(found)}::text`;
  }
  return "''";
}

export async function playerProfile(db, id) {
  const actorId = intParam(id, "player id", 1);
  const result = await db.query(`
    select a.id as actor_id,
           a.id as player_pawn_id,
           coalesce(nullif(ps.account_id, 0), nullif(a.owner_account_id, 0), 0) as account_id,
           coalesce(ps.character_name, '') as character_name,
           coalesce(ps.player_controller_id, 0) as player_controller_id,
           coalesce(ps.id, 0) as player_state_id,
           coalesce(ac.funcom_id, '') as funcom_id,
           coalesce(ac."user", '') as fls_id,
           coalesce(ac.platform_id, '') as platform_id,
           coalesce(ac.platform_name, '') as platform_name,
           case
             when nullif(ac."user", '') is not null then ac."user"
             when coalesce(nullif(ps.account_id, 0), nullif(a.owner_account_id, 0)) is not null
               then coalesce(nullif(ps.account_id, 0), nullif(a.owner_account_id, 0))::text
             else ''
           end as action_player_id,
           a.class,
           coalesce(a.map, '') as map,
           coalesce(ps.online_status::text, 'Offline') as online_status
    from dune.actors a
    join dune.player_state ps on ps.player_pawn_id = a.id
    left join dune.accounts ac on ac.id = coalesce(nullif(ps.account_id, 0), nullif(a.owner_account_id, 0))
    where a.id = $1
      and a.class ilike '%PlayerCharacter%'
    order by ps.id desc
    limit 1`, [actorId]);
  if (!result.rows[0]) throw playerNotFoundError();
  const row = result.rows[0];
  const [currentFactions, guilds] = await Promise.all([
    leadershipCurrentFactions(db).catch(() => new Map()),
    leadershipGuilds(db).catch(() => new Map())
  ]);
  const controllerId = String(row.player_controller_id || "");
  const actorIdKey = String(row.actor_id || "");
  const accountIdKey = String(row.account_id || "");
  const assignedFaction = currentFactions.get(controllerId) || "";
  row.faction = assignedFaction || "Neutral";
  row.faction_assigned = Boolean(assignedFaction);
  row.guild = guilds.get(controllerId) || guilds.get(actorIdKey) || guilds.get(accountIdKey) || "—";
  return {
    capabilities: await playerCapabilities(db),
    currencyOptions: await currencyOptions(db),
    player: row
  };
}

// Player-carried inventory containers keyed by dune.inventories.inventory_type.
// The console groups them into four tabs (labels applied client-side):
//   backpack           = 0
//   character          = 1  (worn armor/clothing)
//   loadout            = 15 (held weapons/tools)
//   unique schematics  = 30
// Emote/cosmetic containers (14, 27) are deliberately excluded: across every player
// in the reference data they hold nothing but Emote_* items, which are neither
// equipped gear nor schematics. (repairGear keeps its own wider set; emote items
// simply carry no durability to repair.)
const PLAYER_BACKPACK_INVENTORY_TYPE = 0;
const PLAYER_GEAR_INVENTORY_TYPES = [1, 15];
const PLAYER_SCHEMATIC_INVENTORY_TYPES = [30];
const PLAYER_INVENTORY_TYPES = [
  PLAYER_BACKPACK_INVENTORY_TYPE,
  ...PLAYER_GEAR_INVENTORY_TYPES,
  ...PLAYER_SCHEMATIC_INVENTORY_TYPES
];

// Shared shaping for inventory item rows: strips the raw stats blob and folds in
// admin catalog metadata + extracted augment ids. Used by both the backpack-only
// playerInventory and the all-containers playerInventoryAll.
function mapInventoryItemRows(rows) {
  const itemMetadata = adminItemMetadata();
  return rows.map(({ stats, ...row }) => {
    const metadata = itemMetadata.get(String(row.template_id || ""));
    return {
      ...row,
      item_name: metadata?.name || "",
      category: metadata?.category || "",
      source: metadata?.source || "",
      augments: extractAugmentIdsFromStats(stats)
    };
  });
}

const INVENTORY_ITEM_SELECT = `
    select i.id,
           i.template_id,
           i.stack_size,
           i.quality_level,
           i.position_index,
           i.inventory_id,
           inv2.inventory_type,
           coalesce((i.stats->'FItemStackAndDurabilityStats'->1->>'CurrentDurability'), null) as current_durability,
           coalesce(
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'MaxDurability')::numeric, 0),
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'DecayedMaxDurability')::numeric, 0),
             null
           ) as max_durability,
           i.stats
    from dune.items i
    join dune.inventories inv2 on i.inventory_id = inv2.id`;

async function backpackCapacity(db, playerId) {
  const inv = await db.query(`
    select max_item_count, max_item_volume
    from dune.inventories
    where actor_id = $1 and inventory_type = 0
    order by id limit 1`, [playerId]);
  return {
    maxSlots: Number(inv.rows[0]?.max_item_count) || 40,
    maxVolume: Number(inv.rows[0]?.max_item_volume) || 225
  };
}

export async function playerInventory(db, id) {
  if (!(await tableExists(db, "items")) || !(await tableExists(db, "inventories"))) return unsupported("inventory", ["dune.items", "dune.inventories"]);

  const inv = await db.query(`
    select id, max_item_count, max_item_volume
    from dune.inventories
    where actor_id = $1 and inventory_type = 0
    order by id limit 1`, [intParam(id, "player id", 1)]);

  const invId = inv.rows[0]?.id;
  const maxSlots = Number(inv.rows[0]?.max_item_count) || 40;
  const maxVolume = Number(inv.rows[0]?.max_item_volume) || 225;

  const result = await db.query(`
    select i.id,
           i.template_id,
           i.stack_size,
           i.quality_level,
           i.position_index,
           i.inventory_id,
           coalesce((i.stats->'FItemStackAndDurabilityStats'->1->>'CurrentDurability'), null) as current_durability,
           coalesce(
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'MaxDurability')::numeric, 0),
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'DecayedMaxDurability')::numeric, 0),
             null
           ) as max_durability,
           i.stats
    from dune.items i
    join dune.inventories inv2 on i.inventory_id = inv2.id
    where inv2.actor_id = $1 and inv2.inventory_type = 0
    order by i.template_id`, [intParam(id, "player id", 1)]);
  const rows = mapInventoryItemRows(result.rows);
  return { capabilities: { inventory: true }, maxSlots, maxVolume, rows };
}

// Like playerInventory but returns every player-carried container (backpack +
// equipped gear), tagging each row with inventory_type so the console can group
// them. maxSlots/maxVolume still describe the backpack for backward compatibility.
export async function playerInventoryAll(db, id) {
  if (!(await tableExists(db, "items")) || !(await tableExists(db, "inventories"))) return unsupported("inventory", ["dune.items", "dune.inventories"]);
  const playerId = intParam(id, "player id", 1);

  const { maxSlots, maxVolume } = await backpackCapacity(db, playerId);

  const result = await db.query(`${INVENTORY_ITEM_SELECT}
    where inv2.actor_id = $1 and inv2.inventory_type = any($2::int[])
    order by inv2.inventory_type, i.template_id`, [playerId, PLAYER_INVENTORY_TYPES]);
  const rows = mapInventoryItemRows(result.rows);
  return { capabilities: { inventory: true }, maxSlots, maxVolume, rows };
}

export async function playerCurrency(db, id) {
  if (!(await tableExists(db, "player_virtual_currency_balances"))) return unsupported("currency", ["dune.player_virtual_currency_balances"]);
  const actorId = intParam(id, "player id", 1);
  const mode = await currencyStorageMode(db);
  if (!mode) return unsupported("currency", ["dune.adjust_player_virtual_currency_balance"]);
  if (mode === "enum") {
    const result = await db.query(`
      select currency_id::text as currency_key, balance
      from dune.player_virtual_currency_balances
      where player_controller_id = $1
         or player_controller_id = (select coalesce(player_controller_id, 0) from dune.player_state where player_pawn_id = $1 limit 1)
      order by currency_id::text`, [actorId]);
    const options = await currencyOptions(db);
    const byKey = new Map(options.map((option) => [option.key, option]));
    const rows = result.rows.map((row) => {
      const option = byKey.get(String(row.currency_key));
      return {
        currency_id: option?.id ?? String(row.currency_key),
        balance: row.balance,
        label: option?.label ?? String(row.currency_key)
      };
    });
    for (const option of options) {
      if (!rows.some((row) => String(row.currency_id) === String(option.id))) {
        rows.push({ currency_id: option.id, balance: 0, label: option.label });
      }
    }
    rows.sort((a, b) => Number(a.currency_id) - Number(b.currency_id));
    return { capabilities: { currency: true }, rows };
  }

  const hasSolarisId = await functionExists(db, "dune.get_solaris_id()");
  const solarisId = hasSolarisId ? Number((await db.query("select dune.get_solaris_id() as id")).rows[0].id) : null;
  const result = await db.query(`
    select currency_id, balance,
           case
             ${hasSolarisId ? "when currency_id = dune.get_solaris_id() then 'Solari Credit'" : ""}
             when currency_id = 1 then 'Scrip'
             else 'Currency ' || currency_id
           end as label
    from dune.player_virtual_currency_balances
    where player_controller_id = $1
       or player_controller_id = (select coalesce(player_controller_id, 0) from dune.player_state where player_pawn_id = $1 limit 1)
    order by currency_id`, [actorId]);

  const rows = [...result.rows];
  const expectedCurrencies = [
    { currency_id: 1, label: "Scrip" },
    ...(solarisId !== null ? [{ currency_id: solarisId, label: "Solari Credit" }] : [])
  ];
  for (const expected of expectedCurrencies) {
    if (!rows.some((row) => row.currency_id === expected.currency_id)) {
      rows.push({ currency_id: expected.currency_id, balance: 0, label: expected.label });
    }
  }
  rows.sort((a, b) => a.currency_id - b.currency_id);
  return { capabilities: { currency: true }, rows };
}

// Some game currencies are not wallet rows but stacks of an item in the
// player's own inventories (Solari Coin, Processed Ice).
async function playerItemCurrencyTotal(db, id, templateId, capability) {
  if (!(await tableExists(db, "items")) || !(await tableExists(db, "inventories"))) {
    return { capabilities: { [capability]: false }, reason: "Unsupported by detected schema. Missing required table(s): dune.items, dune.inventories" };
  }
  const actorId = capability === "processedIce"
    ? (await resolvePlayerTargetCached(db, id)).actorId
    : intParam(id, "player id", 1);
  const result = await db.query(`
    select coalesce(sum(i.stack_size), 0)::bigint as total
    from dune.items i
    join dune.inventories inv on inv.id = i.inventory_id
    where inv.actor_id = $1
      and i.template_id = $2`, [actorId, templateId]);
  return { capabilities: { [capability]: true }, total: Number(result.rows[0]?.total || 0) };
}

export async function playerSolarisCoinTotal(db, id) {
  return playerItemCurrencyTotal(db, id, "SolarisCoin", "solarisCoin");
}

export async function playerProcessedIceTotal(db, id) {
  return playerItemCurrencyTotal(db, id, "ProcessedIce", "processedIce");
}

export async function playerFactions(db, id, journeyTagsData = {}) {
  if (!(await tableExists(db, "player_faction_reputation"))) return unsupported("factions", ["dune.player_faction_reputation"]);
  const hasFactions = await tableExists(db, "factions");
  const player = await resolvePlayerTargetCached(db, id);
  const componentResult = await db.query(`
    select properties->'FactionPlayerComponent'->'m_FactionDataArray' as faction_data
    from dune.actors
    where id = $1`, [player.controllerId]);
  const componentReputation = factionComponentReputationMap(componentResult.rows[0]?.faction_data);
  const result = hasFactions
    ? await db.query(`
        select f.id as faction_id,
               f.name as faction_name,
               coalesce(pfr.reputation_amount, 0) as reputation_amount
        from dune.factions f
        left join dune.player_faction_reputation pfr on pfr.faction_id = f.id and pfr.actor_id = $1
        where f.name <> 'None'
        order by f.id`, [player.controllerId])
    : await db.query(`
        select pfr.faction_id, '' as faction_name, pfr.reputation_amount
        from dune.player_faction_reputation pfr
        where pfr.actor_id = $1
        order by pfr.faction_id`, [player.controllerId]);
  let alignedFactionId = null;
  if (await tableExists(db, "player_faction")) {
    const alignment = await db.query("select faction_id from dune.player_faction where actor_id = $1", [player.controllerId]);
    alignedFactionId = alignment.rows[0] ? Number(alignment.rows[0].faction_id) : null;
  }
  const progressionSchema = await journeyIdentitySchema(db);
  const hasPlayerTags = Boolean(progressionSchema);
  let playerTags = [];
  let completedFactionNodes = [];
  if (progressionSchema) {
    const tagIdColumn = quoteIdentifier(progressionSchema.tagIdColumn);
    const journeyIdColumn = quoteIdentifier(progressionSchema.journeyIdColumn);
    const tagIdentityId = playerJourneyIdentity(player, progressionSchema.tagIdColumn);
    const journeyIdentityId = playerJourneyIdentity(player, progressionSchema.journeyIdColumn);
    const tags = await db.query(`
      select tag
      from dune.player_tags
      where ${tagIdColumn} = $1
        and tag like 'Faction.%'`, [tagIdentityId]);
    playerTags = tags.rows.map((row) => String(row.tag || ""));
    const nodes = await db.query(`
      select story_node_id
      from dune.journey_story_node
      where ${journeyIdColumn} = $1
        and complete_condition_state = 'true'::jsonb
        and story_node_id like 'DA_FQ_ClimbTheRanks.%'`, [journeyIdentityId]);
    completedFactionNodes = nodes.rows.map((row) => String(row.story_node_id || ""));
  }
  const rows = result.rows.map((row) => {
    const factionId = Number(row.faction_id);
    if (factionId !== 1 && factionId !== 2) return row;
    const reputation = Number(row.reputation_amount || 0);
    const componentValue = componentReputation.get(factionId);
    const reputationInSync = componentValue === reputation || (reputation === 0 && componentValue === undefined);
    const factionName = row.faction_name || (factionId === 1 ? "Atreides" : "Harkonnen");
    const estimatedRank = factionReputationEstimatedRank(row.reputation_amount);
    const progressionLimit = hasPlayerTags ? factionProgressionRankLimit(playerTags, factionName) : null;
    const rankLimited = progressionLimit !== null && estimatedRank > progressionLimit;
    const progressionRepair = hasPlayerTags && factionId === alignedFactionId
      ? factionProgressionRepairPlan(playerTags, factionName, completedFactionNodes, journeyTagsData)
      : { missingTags: [], earnedTier: 0 };
    return {
      ...row,
      component_reputation_amount: componentValue ?? null,
      reputation_in_sync: reputationInSync,
      estimated_rank: estimatedRank,
      current_rank_limit: rankLimited ? progressionLimit : null,
      rank_limited_by_progression: rankLimited,
      progression_repair_available: progressionRepair.missingTags.length > 0,
      progression_repair_target: progressionRepair.missingTags.length > 0 ? progressionRepair.earnedTier : null
    };
  });
  return { capabilities: { factions: true, factionNames: hasFactions, factionRanks: true }, player, rows };
}

export async function playerProgression(db, id) {
  if (!(await supportsPlayerProgression(db))) {
    return unsupported("progression", ["dune.player_state", "dune.actor_fgl_entities", "dune.fgl_entities"]);
  }
  const player = await resolvePlayerTargetCached(db, id);
  const result = await db.query(`
    select (fe.components->'FLevelComponent'->1->>'TotalXPEarned')::bigint as xp,
           (fe.components->'FLevelComponent'->1->>'TotalSkillPoints')::bigint as total_skill_points,
           (fe.components->'FLevelComponent'->1->>'UnspentSkillPoints')::bigint as unspent_skill_points
    from dune.fgl_entities fe
    join dune.actor_fgl_entities afe on afe.entity_id = fe.entity_id
    where afe.slot_name = 'DuneCharacter'
      and afe.actor_id = $1::bigint
    limit 1`, [player.actorId]);
  const row = result.rows[0];
  if (!row || row.xp === null) {
    return { capabilities: { progression: false }, player, reason: "No DuneCharacter FLevelComponent found for this player." };
  }
  const xp = Number(row.xp || 0);
  return {
    capabilities: { progression: true },
    player,
    xp,
    level: xpToLevel(xp),
    totalSkillPoints: Number(row.total_skill_points || 0),
    unspentSkillPoints: Number(row.unspent_skill_points || 0)
  };
}

export async function playerIntel(db, id) {
  if (!(await supportsIntelMutation(db))) {
    return unsupported("intel", ["dune.actors (properties column)"]);
  }
  const player = await resolvePlayerTargetCached(db, id);
  const result = await db.query(`
    select (properties->'TechKnowledgePlayerComponent'->>'m_TechKnowledgePoints')::bigint as intel
    from dune.actors
    where id = $1 and properties ? 'TechKnowledgePlayerComponent'`, [player.actorId]);
  const row = result.rows[0];
  if (!row || row.intel === null) {
    return { capabilities: { intel: false }, player, reason: "No TechKnowledgePlayerComponent found for this player." };
  }
  return {
    capabilities: { intel: true },
    player,
    intel: Number(row.intel || 0),
    maxIntel: MAX_INTEL_POINTS
  };
}

export async function playerVitals(db, id) {
  if (!(await supportsPlayerVitals(db))) {
    return unsupported("vitals", ["dune.actors (gas_attributes column)", "dune.player_state", "dune.actor_fgl_entities", "dune.fgl_entities"]);
  }
  const player = await resolvePlayerTargetCached(db, id);
  const hasSpecTracks = await tableExists(db, "specialization_tracks");
  const hasProperties = (await columnsFor(db, "actors")).has("properties");
  const [healthResult, gasResult, combatResult] = await Promise.all([
    db.query(`
      select (fe.components->'FHealthComponent'->1->>'m_CurrentHealth')::numeric as current_health
      from dune.fgl_entities fe
      join dune.actor_fgl_entities afe on afe.entity_id = fe.entity_id
      where afe.slot_name = 'DuneCharacter'
        and afe.actor_id = $1::bigint
      limit 1`, [player.actorId]),
    db.query(`
      select (gas_attributes->'DuneHydrationAttributeSet'->'CurrentHydration'->>'CurrentValue')::numeric as hydration,
             (gas_attributes->'DuneSpiceAddictionAttributeSet'->'SpiceAddictionLevel'->>'CurrentValue')::numeric as spice_addiction_level,
             (gas_attributes->'DuneHydrationAttributeSet'->'HeatExhaustion'->>'CurrentValue')::numeric as heat_exhaustion,
             ${hasProperties ? "(properties->'BP_DunePlayerCharacter_C'->>'m_bHeatstroke')" : "null::text"} as sunstroke,
             (gas_attributes->'DuneColdnessAttributeSet'->'ColdLevelCurrent'->>'CurrentValue')::numeric as cold_level,
             (gas_attributes->'DuneColdnessAttributeSet'->'ColdLevelMax'->>'CurrentValue')::numeric as cold_level_max
      from dune.actors
      where id = $1`, [player.actorId]),
    hasSpecTracks
      ? db.query(`select level from dune.specialization_tracks where player_id = $1 and track_type::text = 'Combat' limit 1`, [player.controllerId])
      : Promise.resolve({ rows: [] })
  ]);
  const health = healthResult.rows[0];
  const gas = gasResult.rows[0];
  const combatLevel = Number(combatResult.rows[0]?.level || 0);
  const toNum = (v) => (v === undefined || v === null || !Number.isFinite(Number(v)) ? null : Number(v));
  const coldLevel = toNum(gas?.cold_level);
  const storedColdMax = toNum(gas?.cold_level_max);
  const maxColdLevel = coldLevel === null ? null : storedColdMax !== null && storedColdMax > 0 ? storedColdMax : BASE_MAX_COLD_LEVEL;
  const stage = frostbiteStage(coldLevel, maxColdLevel);
  // The flag is read as text so a value the game writes in another shape cannot fail the query.
  const sunstrokeText = String(gas?.sunstroke ?? "").toLowerCase();
  const sunstroke = sunstrokeText === "true" ? true : sunstrokeText === "false" ? false : null;
  return {
    capabilities: { vitals: true },
    player,
    currentHealth: toNum(health?.current_health),
    maxHealth: maxHealthForCombatLevel(combatLevel),
    // The persisted FHealthComponent exposes current health but no maximum.
    // This value is derived from the known base health and Vitality tiers,
    // so callers must not present it as a value read directly from the game.
    maxHealthEstimated: true,
    hydration: toNum(gas?.hydration),
    maxHydration: BASE_MAX_HYDRATION,
    spiceAddictionLevel: toNum(gas?.spice_addiction_level),
    maxSpiceAddictionLevel: BASE_MAX_ADDICTION,
    heatExhaustion: toNum(gas?.heat_exhaustion),
    maxHeatExhaustion: BASE_MAX_HEAT_EXHAUSTION,
    sunstroke,
    // Null when the save holds no cold value (no character has been seen with one yet, so it is
    // not proven that the game saves the bar). The maximum and its estimate flag are null with it.
    coldLevel,
    maxColdLevel,
    maxColdLevelEstimated: coldLevel === null ? null : storedColdMax === null || storedColdMax <= 0,
    frostbiteStage: stage,
    frostbiteStageName: stage === null ? null : FROSTBITE_STAGE_NAMES[stage],
    frostbiteThresholds: FROSTBITE_THRESHOLDS
  };
}

const MAX_DUNGEON_RUNS = 500;

// dungeon_completion_players.player_id is the Player Controller actor id, and
// dungeon_completion has no timestamp, so completion_id is the only recency order.
export async function playerDungeons(db, id) {
  if (!(await supportsDungeonCompletions(db))) {
    return unsupported("dungeons", ["dune.dungeon_completion", "dune.dungeon_completion_players"]);
  }
  const player = await resolvePlayerTargetCached(db, id);
  // resolvePlayerTarget falls back to controller 0; never match rows keyed on it.
  if (!player.controllerId) return { capabilities: { dungeons: true }, player, totalRuns: 0, truncated: false, runs: [] };
  const [runsResult, totalResult] = await Promise.all([
    db.query(`
      select dc.completion_id, dc.dungeon_id, dc.difficulty, dc.duration_ms, dc.players_num,
             coalesce(party.members, '[]'::json) as party
      from dune.dungeon_completion_players me
      join dune.dungeon_completion dc on dc.completion_id = me.completion_id
      ${DUNGEON_PARTY_LATERAL}
      where me.player_id = $1::bigint
      order by dc.completion_id desc
      limit ${MAX_DUNGEON_RUNS}`, [player.controllerId]),
    db.query(`select count(*)::int as total from dune.dungeon_completion_players where player_id = $1::bigint`, [player.controllerId])
  ]);
  const runs = runsResult.rows.map(mapDungeonRun);
  const totalRuns = Number(totalResult.rows[0]?.total || 0);
  return { capabilities: { dungeons: true }, player, totalRuns, truncated: totalRuns > runs.length, runs };
}

const DUNGEON_PARTY_LATERAL = `
  left join lateral (
    select json_agg(json_build_object('controllerId', p.player_id, 'actorId', ps.player_pawn_id,
                                      'characterName', ps.character_name)
                    order by p.player_id) as members
    from dune.dungeon_completion_players p
    left join dune.player_state ps on ps.player_controller_id = p.player_id
    where p.completion_id = dc.completion_id
  ) party on true`;

function mapDungeonRun(row) {
  return {
    completionId: Number(row.completion_id),
    dungeonId: String(row.dungeon_id || ""),
    difficulty: Number(row.difficulty),
    durationMs: Number(row.duration_ms),
    playerCount: Number(row.players_num),
    party: (Array.isArray(row.party) ? row.party : []).map((member) => ({
      controllerId: Number(member.controllerId),
      actorId: member.actorId === null || member.actorId === undefined ? null : Number(member.actorId),
      characterName: member.characterName ?? null
    }))
  };
}

// Optional filters shared by the server-wide dungeon routes. playerId is a
// player (pawn) actor id, resolved to the controller id the completion rows use.
async function dungeonRunFilters(db, { dungeonId = "", difficulty = "", playerId = "" } = {}) {
  const values = [];
  const clauses = [];
  const trimmedDungeon = String(dungeonId || "").trim();
  if (trimmedDungeon) {
    values.push(trimmedDungeon);
    clauses.push(`dc.dungeon_id = $${values.length}`);
  }
  if (difficulty !== "" && difficulty !== null && difficulty !== undefined) {
    values.push(intParam(difficulty, "difficulty", 0, 1000));
    clauses.push(`dc.difficulty = $${values.length}`);
  }
  let player = null;
  if (playerId !== "" && playerId !== null && playerId !== undefined) {
    player = await resolvePlayerTargetCached(db, playerId);
    values.push(player.controllerId);
    clauses.push(`exists (select 1 from dune.dungeon_completion_players f where f.completion_id = dc.completion_id and f.player_id = $${values.length}::bigint)`);
  }
  return { values, where: clauses.length ? clauses.join(" and ") : "true", player };
}

export async function listDungeonRuns(db, { page = 0, pageSize = 50, ...filters } = {}) {
  if (!(await supportsDungeonCompletions(db))) {
    return { ...unsupported("dungeons", ["dune.dungeon_completion", "dune.dungeon_completion_players"]), runs: [], totalCount: 0, totalRuns: 0 };
  }
  const safePageSize = intParam(pageSize, "pageSize", 1, 500);
  const safePage = intParam(page, "page", 0);
  const { values, where, player } = await dungeonRunFilters(db, filters);
  if (player && !player.controllerId) {
    return { capabilities: { dungeons: true }, page: safePage, pageSize: safePageSize, totalCount: 0, totalRuns: await countAllDungeonRuns(db), runs: [] };
  }
  values.push(safePageSize, safePage * safePageSize);
  const [result, totalRuns] = await Promise.all([db.query(`
    with matched as (
      select dc.completion_id from dune.dungeon_completion dc where ${where}
    ),
    totals as (select count(*)::int as total_count from matched)
    select paged.*, totals.total_count
    from totals
    left join lateral (
      select dc.completion_id, dc.dungeon_id, dc.difficulty, dc.duration_ms, dc.players_num,
             coalesce(party.members, '[]'::json) as party
      from matched m
      join dune.dungeon_completion dc on dc.completion_id = m.completion_id
      ${DUNGEON_PARTY_LATERAL}
      order by dc.completion_id desc
      limit $${values.length - 1} offset $${values.length}
    ) paged on true
    order by paged.completion_id desc`, values), countAllDungeonRuns(db)]);
  return {
    capabilities: { dungeons: true },
    page: safePage,
    pageSize: safePageSize,
    totalCount: Number(result.rows[0]?.total_count || 0),
    totalRuns,
    runs: result.rows.filter((row) => row.completion_id !== null && row.completion_id !== undefined).map(mapDungeonRun)
  };
}

async function countAllDungeonRuns(db) {
  const result = await db.query("select count(*)::int as total_runs from dune.dungeon_completion");
  return Number(result.rows[0]?.total_runs || 0);
}

// Fastest run per dungeon and difficulty; ties go to the earlier run.
export async function dungeonLeaderboard(db, filters = {}) {
  if (!(await supportsDungeonCompletions(db))) {
    return { ...unsupported("dungeons", ["dune.dungeon_completion", "dune.dungeon_completion_players"]), entries: [] };
  }
  const { values, where, player } = await dungeonRunFilters(db, filters);
  if (player && !player.controllerId) return { capabilities: { dungeons: true }, entries: [] };
  const result = await db.query(`
    with ranked as (
      select distinct on (dc.dungeon_id, dc.difficulty)
             dc.completion_id, dc.dungeon_id, dc.difficulty, dc.duration_ms, dc.players_num,
             count(*) over (partition by dc.dungeon_id, dc.difficulty)::int as run_count
      from dune.dungeon_completion dc
      where ${where}
      order by dc.dungeon_id, dc.difficulty, dc.duration_ms asc, dc.completion_id asc
    )
    select dc.*, coalesce(party.members, '[]'::json) as party
    from ranked dc
    ${DUNGEON_PARTY_LATERAL}
    order by dc.dungeon_id, dc.difficulty`, values);
  return {
    capabilities: { dungeons: true },
    entries: result.rows.map((row) => ({ runCount: Number(row.run_count || 0), best: mapDungeonRun(row) }))
  };
}

// dune.specialization_keystones_map has no track column; the track is the name prefix
// (e.g. "Combat_CombatKeystone_SkillPoint4" belongs to the Combat track).
async function specializationKeystoneCounts(db, controllerId) {
  const result = await db.query(`
    select split_part(m.name, '_', 1) as track_type,
           count(*)::int as total,
           count(p.player_id)::int as owned
    from dune.specialization_keystones_map m
    left join dune.purchased_specialization_keystones p
      on p.keystone_id = m.id and p.player_id = $1
    group by 1`, [controllerId]).catch(() => ({ rows: [] }));
  return new Map((result.rows || []).map((row) => [String(row.track_type || ""), {
    owned: Number(row.owned) || 0,
    total: Number(row.total) || 0
  }]));
}

// playerCheaterTracking: read-only anti-cheat signal for a given player
// (meta#64 "Chronicles of Kanly", mentat#361 -- gates Swordmaster/Sietch
// Guard trust-role approval). dune.cheater_tracking is keyed by the
// player's stable dune.accounts.user ("FLS") id, not by actor/controller
// id, so this resolves accountId -> dune.accounts.user before querying --
// the same *starting point* (resolvePlayerMutationTarget -> accountId) as
// playerTeleportIdentity(), but NOT the same resolution: that function
// additionally inner-joins dune.player_state/dune.actors and fails closed
// (throws) when the account has no live pawn, since it needs a current
// position for a real teleport. This function queries dune.accounts alone
// and fails open (flsId: null, rows: []) when the account has no FLS id --
// deliberate, since "no data" is more useful to a staff reviewer than a
// hard error for a possibly-offline or pawn-less applicant. Do not treat
// these two functions as equivalent identity-resolution paths.
// Schema verified directly against a live instance, not assumed: fls_id
// (text), cheat_type (enum, cast to text same as other enum columns in
// this file e.g. specialization track_type), event_time (timestamptz).
// Both dune.cheater_tracking.fls_id and .event_time are indexed.
export async function playerCheaterTracking(db, id) {
  if (!(await tableExists(db, "cheater_tracking"))) return unsupported("cheaterTracking", ["dune.cheater_tracking"]);
  const player = await resolvePlayerMutationTarget(db, id);
  const identity = await db.query(`
    select coalesce(ac."user", '') as fls_id
    from dune.accounts ac
    where ac.id = $1
    limit 1`, [player.accountId]);
  const flsId = identity.rows[0]?.fls_id || null;
  if (!flsId) return { capabilities: { cheaterTracking: true }, player, flsId: null, rows: [] };
  const result = await db.query(`
    select fls_id, cheat_type::text as cheat_type, event_time
    from dune.cheater_tracking
    where fls_id = $1
    order by event_time desc`, [flsId]);
  return {
    capabilities: { cheaterTracking: true },
    player,
    flsId: String(flsId),
    rows: result.rows.map((row) => ({
      flsId: String(row.fls_id),
      cheatType: String(row.cheat_type || ""),
      eventTime: row.event_time
    }))
  };
}

// ensureItemAuditLogIndexes: dune.item_audit_log is a closed-source
// game-server-owned table (this fork does not create it, unlike e.g.
// dune.player_death_log in deathPoller.js), and had no index beyond its own
// primary key -- confirmed directly against a live instance (issue #936).
// Operator explicitly approved adding these two indexes (#936 comment,
// 2026-09-15) after Requirement 0's "could this desynchronize from
// something outside this codebase" question was raised: an index is
// transparent to the game server's own reads/writes, so this carries none
// of the command-auth-token incident's risk (that fix changed a *value*
// the game server independently validated; this only speeds up reads).
// CONCURRENTLY avoids locking writes from the live game server during
// index build -- unlike deathPoller.ensureTable()'s plain (non-concurrent)
// precedent, which is safe there only because that table is small and
// fork-owned. Each index is its own db.query() call, not combined into one
// multi-statement string the way deathPoller.ensureTableSQL() is --
// CREATE INDEX CONCURRENTLY must be the only statement in its own
// (implicit, autocommitted) transaction, and db.query() here is a bare
// pool.query() per call (see db.js), so this is safe as separate calls but
// would NOT be safe combined into one multi-statement string.
//
// DBA hat finding (Requirement 20 Layer 3, issue #935): tracked once
// in-process (moduleIndexesEnsured) so a successful ensure only re-runs the
// two CREATE INDEX statements once per server process, not on every single
// request -- IF NOT EXISTS made repeated attempts safe, but not free
// (catalog lookup + a moment of lock contention if many requests raced to
// build the same index simultaneously). A non-"already exists" pg error is
// now logged distinctly (console.warn) rather than silently swallowed by a
// bare catch, so a real failure (permissions, disk) is visible instead of
// looking identical to the benign "index already exists" case.
let itemAuditLogIndexesEnsured = false;
async function ensureItemAuditLogIndexes(db) {
  if (itemAuditLogIndexesEnsured) return;
  const statements = [
    { name: "idx_item_audit_log_logged_at", sql: `create index concurrently if not exists idx_item_audit_log_logged_at on dune.item_audit_log (logged_at)` },
    { name: "idx_item_audit_log_inventory_id", sql: `create index concurrently if not exists idx_item_audit_log_inventory_id on dune.item_audit_log (inventory_id)` }
  ];
  for (const { name, sql } of statements) {
    try {
      await db.query(sql);
    } catch (error) {
      // Postgres 23505/42P07-family "already exists"/"already building"
      // codes are the expected, benign outcome of a concurrent ensure --
      // anything else (permissions, disk, unexpected schema drift) is
      // logged so it isn't silently indistinguishable from that case.
      if (!["23505", "42P07"].includes(error?.code)) {
        console.warn(`ensureItemAuditLogIndexes: unexpected error creating ${name}: ${error?.message || "unknown error"}`);
      }
    }
  }
  itemAuditLogIndexesEnsured = true;
}

export function _resetItemAuditLogIndexesEnsuredForTests() {
  itemAuditLogIndexesEnsured = false;
}

// playerItemAuditLog: read-only item-movement history for a given player's
// inventories (meta#64 "Chronicles of Kanly", mentat#368 -- proactive
// stolen-goods cross-reference against new Exchange listings). Unbounded
// full-table scans are explicitly disallowed by issue #935's own scope --
// dune.item_audit_log grows without bound (2,341+ rows and counting), so
// every query is time-windowed (default 7 days, capped at 30) and row-capped
// (default 200, capped at 500). Schema verified directly against a live
// instance (issue #936): audit_id, logged_at, op (INSERT/DELETE/UPDATE),
// item_id, inventory_id, template_id, stack_size, position_index,
// quality_level, volume_override, is_new, stats (jsonb) -- this function
// only selects the columns issue #935 actually asked for. The table has no
// fls_id/actor_id column at all -- the only join path to a specific player
// is inventory_id -> dune.inventories.actor_id (already indexed on
// actor_id, confirmed live), NOT the FLS-id path playerCheaterTracking()
// uses (that table's disclosure question is a different one -- see that
// function's own comment for why the two identity paths aren't the same).
//
// No documented rollback/down-migration exists for the two indexes
// ensureItemAuditLogIndexes() creates -- they are created directly against
// the live, game-owned database, outside any migration system this fork
// has. If they ever need to be removed, an operator must run, by hand:
//   DROP INDEX CONCURRENTLY idx_item_audit_log_logged_at;
//   DROP INDEX CONCURRENTLY idx_item_audit_log_inventory_id;
export async function playerItemAuditLog(db, id, { windowHours, limit } = {}) {
  if (!(await tableExists(db, "item_audit_log"))) return unsupported("itemAuditLog", ["dune.item_audit_log"]);
  await ensureItemAuditLogIndexes(db);
  const player = await resolvePlayerMutationTarget(db, id);
  const cappedWindowHours = Math.min(Math.max(Number(windowHours) || 168, 1), 720);
  const cappedLimit = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const result = await db.query(`
    select a.audit_id, a.logged_at, a.op, a.item_id, a.template_id, a.stack_size, a.position_index
    from dune.item_audit_log a
    join dune.inventories inv on inv.id = a.inventory_id
    where inv.actor_id = $1
      and a.logged_at >= now() - ($2 || ' hours')::interval
    order by a.logged_at desc
    limit $3`, [player.actorId, cappedWindowHours, cappedLimit]);
  return {
    capabilities: { itemAuditLog: true },
    player,
    windowHours: cappedWindowHours,
    rows: result.rows.map((row) => ({
      auditId: String(row.audit_id),
      loggedAt: row.logged_at,
      op: String(row.op || ""),
      itemId: row.item_id != null ? String(row.item_id) : null,
      templateId: row.template_id || null,
      stackSize: row.stack_size != null ? Number(row.stack_size) : null,
      positionIndex: row.position_index != null ? Number(row.position_index) : null
    }))
  };
}

export async function playerSpecs(db, id) {
  if (!(await tableExists(db, "specialization_tracks"))) return unsupported("specs", ["dune.specialization_tracks"]);
  const player = await resolvePlayerMutationTarget(db, id);
  const tracks = await specializationTrackTypes(db);
  const result = await db.query(`
    select player_id, track_type::text, xp_amount, level
    from dune.specialization_tracks
    where player_id = $1
    order by track_type`, [player.controllerId]);
  const byTrack = new Map(result.rows.map((row) => [String(row.track_type), row]));
  const points = await db.query(`
    select coalesce((fe.components->'FLevelComponent'->1->>'UnspentSkillPoints')::int,0) unspent_points
    from dune.actor_fgl_entities afe join dune.fgl_entities fe on fe.entity_id=afe.entity_id
    where afe.slot_name='DuneCharacter' and afe.actor_id=$1 limit 1`, [player.actorId]).catch(() => ({ rows: [] }));
  const keystonesSupported = await tableExists(db, "purchased_specialization_keystones")
    && await tableExists(db, "specialization_keystones_map");
  const keystonesByTrack = keystonesSupported ? await specializationKeystoneCounts(db, player.controllerId) : new Map();
  return {
    capabilities: {
      specs: true,
      specializationMutation: await supportsSpecializationLiveRefresh(db),
      keystones: keystonesSupported
    },
    player,
    unspentPoints: Number(points.rows[0]?.unspent_points) || 0,
    skillModules: await playerSkillModules(db, player),
    rows: tracks.map((track) => {
      const row = byTrack.get(track);
      const keystones = keystonesByTrack.get(track) || { owned: 0, total: 0 };
      return {
        player_id: player.controllerId,
        track_type: track,
        xp_amount: row?.xp_amount ?? 0,
        level: row?.level ?? 0,
        keystone_count: keystones.owned,
        keystone_total: keystones.total,
        has_keystone: keystones.total > 0 && keystones.owned >= keystones.total
      };
    })
  };
}

// runtime/data/admin-skill-modules.json is the single source of truth for a
// module's rank count and its point ladder. Cached: the catalog only changes on
// deploy, and playerSkillModules() runs once per player per portal snapshot.
let skillModuleCatalogCache = null;
function skillModuleCatalog() {
  if (skillModuleCatalogCache) return skillModuleCatalogCache;
  // Mirrors loadConfig()'s repoRoot resolution; playerSpecs() is reached through a
  // generic (db, id) route dispatcher and has no config to thread through.
  const repoRoot = resolve(process.env.DUNE_DOCKER_DIR || process.env.RUNTIME_DIR || process.cwd());
  try {
    const rows = JSON.parse(readFileSync(resolve(repoRoot, "runtime/data/admin-skill-modules.json"), "utf8"));
    skillModuleCatalogCache = new Map(rows.map((row) => [String(row.id), row]));
  } catch (error) {
    // Degrading silently would look identical to a correct read while every rank
    // fell back to the raw point cost -- the exact bug the ladder exists to fix.
    console.warn(`admin-skill-modules.json could not be loaded from ${repoRoot} -- skill ranks fall back to a clamp for this process: ${error?.message || "unknown error"}`);
    skillModuleCatalogCache = new Map();
  }
  return skillModuleCatalogCache;
}

// `SkillPointsSpent` in ModuleData is the CUMULATIVE point cost, not the rank --
// a rank-2 Attribute stores 4, a rank-3 one stores 8. pointLadder holds the
// cumulative cost after buying each rank, so the rank is that array's index.
export function rankFromSkillPoints(points, { pointLadder, maxLevel } = {}) {
  const spent = Number(points) || 0;
  const cap = Math.max(0, Number(maxLevel) || 0);
  if (spent <= 0) return 0;
  const ladder = Array.isArray(pointLadder) ? pointLadder : null;
  // No ladder: we cannot invert a cost we do not have. Clamp against maxLevel when
  // we at least know that, and otherwise claim only what spending implies -- one
  // rank. Returning `spent` here would report a 9-point skill as rank 9.
  // Reachable for Skills.Attribute.Explorer6, which the game ships but the catalog
  // deliberately omits (see console/api/test/skillPointRank.test.js for why), and for
  // any module a future game update adds before the catalog is refreshed.
  if (!ladder || !ladder.length) return cap ? Math.min(spent, cap) : 1;
  let rank = 0;
  for (let index = 0; index < ladder.length; index += 1) {
    if (spent >= Number(ladder[index])) rank = index + 1;
  }
  return rank;
}

async function playerSkillModules(db, player) {
  if (!(await tableExists(db, "actor_fgl_entities")) || !(await tableExists(db, "fgl_entities"))) return [];
  const result = await db.query(`
    select regexp_replace(module.key, '^\\(TagName="(.+)"\\)$', '\\1') as module_id,
           case
             when module.value ? 'SkillPointsSpent'
              and module.value->>'SkillPointsSpent' ~ '^-?[0-9]+$'
             then (module.value->>'SkillPointsSpent')::int
             else 0
           end as skill_points_spent
    from dune.actor_fgl_entities afe
    join dune.fgl_entities fe on fe.entity_id = afe.entity_id
    cross join lateral jsonb_each(coalesce(fe.components->'FLevelComponent'->1->'ModuleData', '{}'::jsonb)) as module(key, value)
    where afe.slot_name = 'DuneCharacter'
      and afe.actor_id = $1
      and module.key like '(TagName="Skills.%")'
    order by module_id`, [player.actorId]);
  const catalog = skillModuleCatalog();
  return result.rows
    .map((row) => {
      const moduleId = String(row.module_id || "");
      const points = Number(row.skill_points_spent || 0);
      const known = catalog.get(moduleId) || {};
      return {
        module_id: moduleId,
        skill_points_spent: points,
        level: rankFromSkillPoints(points, known),
        max_level: Number(known.maxLevel || 0)
      };
    })
    .filter((row) => row.module_id && row.skill_points_spent > 0);
}

export async function addSpecializationXp(db, id, { trackType, amount }) {
  await requireCapability(await supportsSpecializationLiveRefresh(db), "Specialization XP requires dune.specialization_tracks plus dune.set_specialization_xp_and_level(bigint,dune.specializationtracktype,integer,real).");
  const track = await validateSpecializationTrack(db, trackType);
  const delta = intParam(amount, "specialization XP amount", -44182, 44182);
  if (delta === 0) throw new Error("Specialization XP amount cannot be zero");
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    requireOfflinePlayer(player, "Specialization changes");
    const current = await tx.query(`
      select xp_amount, level
      from dune.specialization_tracks
      where player_id = $1 and track_type::text = $2
      for update`, [player.controllerId, track]);
    const oldXp = Number(current.rows[0]?.xp_amount || 0);
    const oldLevel = Number(current.rows[0]?.level || 0);
    const nextXp = Math.max(0, Math.min(44182, oldXp + delta));
    const nextLevel = specializationXpToLevel(nextXp);
    await withKnownLiveRefresh(tx, () => tx.query(
      "select dune.set_specialization_xp_and_level($1::bigint, $2::dune.specializationtracktype, $3::integer, $4::real)",
      [player.controllerId, track, nextXp, nextLevel]
    ), { features: ["specialization"] });
    return {
      ok: true,
      player,
      trackType: track,
      oldXp,
      xp: nextXp,
      oldLevel,
      level: nextLevel,
      amount: delta,
      message: `${track} specialization XP was updated. The player must relog to see the change.`
    };
  });
}

export async function grantMaxSpecialization(db, id, { trackType }) {
  await requireCapability(await supportsSpecializationLiveRefresh(db), "Granting specialization requires dune.specialization_tracks plus dune.set_specialization_xp_and_level(bigint,dune.specializationtracktype,integer,real).");
  const track = await validateSpecializationTrack(db, trackType);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    requireOfflinePlayer(player, "Specialization changes");
    await withKnownLiveRefresh(tx, () => tx.query(
      "select dune.set_specialization_xp_and_level($1::bigint, $2::dune.specializationtracktype, $3::integer, $4::real)",
      [player.controllerId, track, 44182, 100]
    ), { features: ["specialization"] });
    return {
      ok: true,
      player,
      trackType: track,
      xp: 44182,
      level: 100,
      message: `${track} specialization was granted at max level. The player must relog to see the change.`
    };
  });
}

export async function resetSpecialization(db, id, { trackType }) {
  await requireCapability(await tableExists(db, "specialization_tracks"), "Resetting specialization requires dune.specialization_tracks.");
  const track = await validateSpecializationTrack(db, trackType);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    requireOfflinePlayer(player, "Specialization changes");
    await withKnownLiveRefresh(tx, () => tx.query(
      "delete from dune.specialization_tracks where player_id = $1 and track_type::text = $2",
      [player.controllerId, track]
    ), { features: ["specialization"] });
    return {
      ok: true,
      player,
      trackType: track,
      xp: 0,
      level: 0,
      message: `${track} specialization was reset. The player must relog to see the change.`
    };
  });
}

export async function grantAllSpecializationKeystones(db, id) {
  await requireCapability(await supportsKeystoneLiveRefresh(db), "Granting specialization keystones requires dune.purchased_specialization_keystones and dune.specialization_keystones_map.");
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    requireOfflinePlayer(player, "Specialization keystone changes");
    const result = await withKnownLiveRefresh(tx, () => tx.query(`
      insert into dune.purchased_specialization_keystones (player_id, keystone_id)
      select $1::bigint, id
      from dune.specialization_keystones_map
      on conflict do nothing`, [player.controllerId]), { features: ["keystones"] });
    return {
      ok: true,
      player,
      insertedRows: result.rowCount || 0,
      message: "All specialization keystones were granted. The player must relog to see the change."
    };
  });
}

export async function resetAllSpecializationKeystones(db, id) {
  await requireCapability(await tableExists(db, "purchased_specialization_keystones"), "Resetting specialization keystones requires dune.purchased_specialization_keystones.");
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    requireOfflinePlayer(player, "Specialization keystone changes");
    const result = await withKnownLiveRefresh(tx, () => tx.query(
      "delete from dune.purchased_specialization_keystones where player_id = $1",
      [player.controllerId]
    ), { features: ["keystones"] });
    return {
      ok: true,
      player,
      deletedRows: result.rowCount || 0,
      message: "All specialization keystones were reset. The player must relog to see the change."
    };
  });
}

export async function playerPosition(db, id) {
  const actorId = intParam(id, "player id", 1);
  try {
    const result = await db.query(`
      select id as actor_id,
             map,
             -- Bumped by the game's periodic row flush (~60s) even when the
             -- character has not moved, so it doubles as a freshness marker:
             -- once it advances, the row was rewritten with the live position.
             serial::text as serial,
             ((transform).location).x as x,
             ((transform).location).y as y,
             ((transform).location).z as z,
             -- Heading the character is facing. Was hardcoded to 0, so "use
             -- current position" never reflected real facing.
             --
             -- Full-quaternion yaw extraction, not the 2*atan2(z,w) shortcut:
             -- roughly 7% of real player pawns carry non-zero qx/qy (pitch or
             -- roll from slopes, vehicles or ragdoll), and the shortcut is only
             -- exact when both are zero.
             mod((degrees(atan2(
                    2 * (((transform).rotation).w * ((transform).rotation).z
                       + ((transform).rotation).x * ((transform).rotation).y),
                    1 - 2 * (((transform).rotation).y * ((transform).rotation).y
                           + ((transform).rotation).z * ((transform).rotation).z)
                  )))::numeric + 360, 360)::float8 as yaw,
             (transform).location::text as location,
             (transform).rotation::text as rotation
      from dune.actors
      where id = $1 and transform is not null`, [actorId]);
    return { capabilities: { position: true }, position: result.rows[0] || null };
  } catch (error) {
    return { capabilities: { position: false }, reason: "dune.actors transform composite columns were not available", error: error.message };
  }
}

export async function liveMapCapabilities(db) {
  const actors = await tableExists(db, "actors");
  const playerState = await tableExists(db, "player_state");
  const vehicles = await tableExists(db, "vehicles");
  const placeables = await tableExists(db, "placeables");
  const buildings = await tableExists(db, "buildings");
  const worldPartition = await tableExists(db, "world_partition");
  const farmState = await tableExists(db, "farm_state");
  return {
    players: actors && playerState,
    vehicles: actors && vehicles,
    storage: actors && placeables,
    bases: actors && buildings,
    services: worldPartition,
    farmState,
    coordinateTransform: "Uses raw dune.actors.transform world coordinates; calibrated image/world transform is not verified."
  };
}

const LIVE_MAP_CONFIGS = {
  HaggaBasin: {
    key: "HaggaBasin",
    label: "Hagga Basin",
    actorMap: "HaggaBasin",
    image: "/images/maps/hagga-basin.png",
    width: 4096,
    height: 4096,
    minX: -456752.21,
    maxX: 354547.46,
    minY: -450630.14,
    maxY: 353821.95,
    flipY: false,
    defaultPartitionId: 1
  },
  DeepDesert: {
    key: "DeepDesert",
    label: "The Deep Desert",
    actorMap: "DeepDesert",
    image: "/images/maps/deep-desert.png",
    width: 4096,
    height: 4096,
    // The rect is the in-game sector grid (see liveMapSector.js), squared up: the
    // grid is 3,897 uu shorter in Y, so Y carries half of that at each end. It is
    // about 90,000 uu larger each way than the 2,250,000 uu layout square.
    minX: -1268450,
    maxX: 1158400,
    minY: -1261434,
    maxY: 1165416,
    flipY: false,
    defaultPartitionId: 8
  },
  // Game update 1.6.0. From the 1.6.0 test client: the image is the inner 8x8
  // landscape HLOD colour bakes (T_LANDSCAPE_heightmap_x*_y*_LOD1_Packed_D,
  // 512 px each, hill-shaded from the landscape heightmaps), which cover exactly DA_PolarCap_1_FullscreenMapData's
  // Extents +/-203200 around (0,0); static markers land on the matching
  // roads and cave mouths. DT_MapsInfo
  // names the map "PolarCap_1", so actors are expected to carry that name; not
  // yet confirmed against a 1.6.0 server. requiresPartition hides the tab until
  // a PolarCap_1 partition exists.
  PolarCap: {
    key: "PolarCap",
    label: "Polar Sink",
    actorMap: "PolarCap_1",
    image: "/images/maps/polar-sink.webp",
    iceShelfImage: "/images/maps/polar-sink-ice-shelf.webp",
    regions: POLAR_SINK_REGIONS,
    width: 4096,
    height: 4096,
    minX: -203200,
    maxX: 203200,
    minY: -203200,
    maxY: 203200,
    flipY: false,
    defaultPartitionId: 0,
    requiresPartition: true
  }
};

export function liveMapConfigPayload(selected = "") {
  const key = LIVE_MAP_CONFIGS[selected] ? selected : "HaggaBasin";
  return {
    map: LIVE_MAP_CONFIGS[key],
    maps: LIVE_MAP_CONFIGS,
    defaultMap: "HaggaBasin"
  };
}

// Driven by world_partition, not actors -- a freshly spun-up partition
// (e.g. a second Hagga Basin instance nobody has spawned into yet) is a
// real, selectable partition the instant it's registered, even with zero
// actors placed in it. The old actors-inner-join version only ever
// listed a partition once something existed inside it, so a brand-new
// instance was invisible in the Partition dropdown (confirmed live: a
// second Hagga Basin partition with 0 actors never appeared at all).
export async function liveMapPartitions(db) {
  if (!(await tableExists(db, "world_partition"))) {
    if (!(await tableExists(db, "actors"))) return { rows: [] };
    const result = await db.query(`
      select coalesce(a.map, '') as map,
             coalesce(a.partition_id, 0) as partition_id,
             'Partition ' || coalesce(a.partition_id, 0)::text as name,
             count(*)::int as marker_count
      from dune.actors a
      where a.transform is not null and coalesce(a.partition_id, 0) > 0
      group by a.map, a.partition_id
      order by map, partition_id`);
    return { rows: result.rows.map((row) => ({ ...row, partition_id: Number(row.partition_id || 0), marker_count: Number(row.marker_count || 0), alive: null, ready: null })) };
  }
  const hasActors = await tableExists(db, "actors");
  const hasFarmState = await tableExists(db, "farm_state");
  const result = await db.query(`
    select
      -- wp.map is the internal instance name ("DeepDesert_1"/"Survival_1"),
      -- but the frontend's Partition dropdown filters by the friendly game
      -- map name actors report (see RESOURCE_FIELD_PARTITION_JOIN above for
      -- the same translation in the other direction) -- without this, a
      -- partition sourced from world_partition would never match either
      -- map tab.
      -- PolarCap_1 has no separate friendly name (DT_MapsInfo row = instance name).
      coalesce(case lower(wp.map) when 'deepdesert_1' then 'DeepDesert' when 'survival_1' then 'HaggaBasin' when 'polarcap_1' then 'PolarCap_1' else wp.map end, '') as map,
      wp.partition_id,
      coalesce(nullif(wp.label, ''), nullif(wp.map, ''), 'Partition ' || wp.partition_id::text) as name,
      ${hasActors ? "count(a.id) filter (where a.transform is not null)::int" : "0"} as marker_count,
      ${hasFarmState ? "coalesce(bool_or(fs.alive), false)" : "null::boolean"} as alive,
      ${hasFarmState ? "coalesce(bool_or(fs.ready), false)" : "null::boolean"} as ready
    from dune.world_partition wp
    ${hasActors ? "left join dune.actors a on a.partition_id = wp.partition_id" : ""}
    ${hasFarmState ? "left join dune.farm_state fs on fs.server_id = wp.server_id" : ""}
    -- Confirmed live: dungeon/ecolab/overmap sub-instances (CB_Dungeon_*,
    -- CB_Ecolab_*, CB_Overland_*, Overmap, ...) carry a real, non-null
    -- server_id too -- they are genuinely running server processes, just
    -- not ones the Live Map exposes a tab for. nullif(server_id, '') alone
    -- does not exclude them; only the instance names the map-name
    -- translation above actually understands are real Live Map partitions.
    where wp.partition_id > 0 and lower(wp.map) in ('deepdesert_1', 'survival_1', 'polarcap_1')
    group by wp.partition_id, wp.map, wp.label
    order by map, wp.partition_id`);
  return { rows: result.rows.map((row) => ({ ...row, partition_id: Number(row.partition_id || 0), marker_count: Number(row.marker_count || 0), alive: row.alive == null ? null : Boolean(row.alive), ready: row.ready == null ? null : Boolean(row.ready) })) };
}

export async function liveMapPartitionRuntimeState(db, partitionId) {
  const safePartitionId = intParam(partitionId, "partition id", 1);
  if (!(await tableExists(db, "world_partition")) || !(await tableExists(db, "farm_state"))) {
    return { known: false, exists: null, alive: null, ready: null };
  }
  const result = await db.query(`
    select wp.partition_id,
           coalesce(fs.alive, false) as alive,
           coalesce(fs.ready, false) as ready
    from dune.world_partition wp
    left join dune.farm_state fs on fs.server_id = wp.server_id
    where wp.partition_id = $1
    limit 1`, [safePartitionId]);
  if (!result.rows[0]) return { known: true, exists: false, alive: false, ready: false };
  return { known: true, exists: true, alive: Boolean(result.rows[0].alive), ready: Boolean(result.rows[0].ready) };
}

export async function liveMapPlayers(db, map = "") {
  if (!(await tableExists(db, "actors")) || !(await tableExists(db, "player_state"))) return unsupportedMap("players", ["dune.actors", "dune.player_state"]);
  const hasWorldPartition = await tableExists(db, "world_partition");
  const values = [];
  const where = mapFilterClause(map, values, "a");
  const partitionWhere = validActorPartitionClause(hasWorldPartition, "a");
  try {
    const result = await db.query(`
      select a.id,
             'player' as type,
             coalesce(nullif(ps.character_name, ''), 'Unknown') as name,
             coalesce(ps.online_status::text, '') as online_status,
             coalesce(ac."user", '') as fls_id,
             coalesce(ac."user", '') as action_player_id,
             coalesce(ac.funcom_id, '') as funcom_id,
             coalesce(a.owner_account_id, 0) as account_id,
             coalesce(a.map, '') as map,
             coalesce(a.partition_id, 0) as partition_id,
             coalesce(a.class, '') as class,
             ((a.transform).location).x as x,
             ((a.transform).location).y as y,
             ((a.transform).location).z as z
      from dune.actors a
      join dune.player_state ps on ps.player_pawn_id = a.id
      left join dune.accounts ac on ac.id = ps.account_id
      where a.transform is not null ${partitionWhere} ${where}
      order by coalesce(ps.online_status::text, '') desc, lower(coalesce(ps.character_name, ''))`, values);
    return { capabilities: { players: true }, rows: result.rows.map(normalizeMarker) };
  } catch (error) {
    return { capabilities: { players: false }, rows: [], reason: `Player marker transform query is unsupported by this schema: ${error.message}` };
  }
}

export async function teleportOfflinePlayerToCoords(db, playerId, { x, y, z, partitionId = 0 } = {}) {
  const flsId = validatePlayerIdForDb(playerId);
  const playerExists = await offlineTeleportPlayerExists(db, flsId);
  if (!playerExists) {
    const error = new Error("Player was not found in the game database.");
    error.statusCode = 404;
    throw error;
  }
  const resolvedPartition = await resolveTeleportPartition(db, flsId, partitionId);
  if (!resolvedPartition) {
    return { supported: false, reason: "Could not resolve a valid map partition for this offline player." };
  }
  const functionCheck = await db.query("select to_regprocedure('dune.admin_move_offline_player_to_partition(text,bigint,dune.vector)') as proc");
  if (!functionCheck.rows[0]?.proc) {
    return {
      supported: false,
      reason: "Offline drag teleport requires the database function dune.admin_move_offline_player_to_partition. Online players can still be teleported immediately."
    };
  }
  await db.query(`
    select dune.admin_move_offline_player_to_partition($1::text, $2::bigint, ROW($3::float8,$4::float8,$5::float8)::dune.Vector)`, [
    flsId,
    resolvedPartition,
    Number(x),
    Number(y),
    Number(z)
  ]);
  return {
    supported: true,
    result: { playerId: flsId, partitionId: resolvedPartition, x: Number(x), y: Number(y), z: Number(z) },
    message: "Offline player respawn location was saved. The player will land there the next time they log in."
  };
}

function finiteTeleportCoordinate(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < -100000000 || number > 100000000) {
    throw new Error(`${label} must be a finite coordinate between -100000000 and 100000000.`);
  }
  return number;
}

function teleportQuaternionYawDegrees(row) {
  const x = Number(row.rotation_x || 0);
  const y = Number(row.rotation_y || 0);
  const z = Number(row.rotation_z || 0);
  const w = Number(row.rotation_w || 1);
  return Math.atan2(2 * ((w * z) + (x * y)), 1 - (2 * ((y * y) + (z * z)))) * (180 / Math.PI);
}

function safeDestinationFromTransform(row, forwardOffset, heightOffset) {
  const storedYaw = row.yaw === null || row.yaw === undefined || row.yaw === "" ? Number.NaN : Number(row.yaw);
  const yaw = Number.isFinite(storedYaw) ? storedYaw : teleportQuaternionYawDegrees(row);
  const radians = yaw * (Math.PI / 180);
  return {
    x: Number(row.x) + (Math.cos(radians) * forwardOffset),
    y: Number(row.y) + (Math.sin(radians) * forwardOffset),
    z: Number(row.z) + heightOffset,
    yaw,
    map: String(row.map || ""),
    partitionId: Number(row.partition_id || 0)
  };
}

async function playerTeleportIdentity(db, actorId) {
  // Player pages address this action with the numeric pawn actor id, while
  // Live Map markers deliberately expose the stable FLS id so the same marker
  // can also be used by the offline-teleport path. Resolve either identity at
  // this boundary instead of making the browser translate between them.
  const rawId = String(actorId ?? "").trim();
  let resolvedActorId = rawId;
  if (!/^\d+$/.test(rawId)) {
    const flsId = validatePlayerIdForDb(rawId);
    const resolved = await db.query(`
      select a.id as actor_id
      from dune.accounts ac
      join dune.player_state ps on ps.account_id = ac.id
      join dune.actors a on a.id = ps.player_pawn_id
      where ac."user" = $1
        and a.class ilike '%PlayerCharacter%'
      limit 1`, [flsId]);
    if (!resolved.rows[0]?.actor_id) throw playerNotFoundError();
    resolvedActorId = resolved.rows[0].actor_id;
  }
  const player = await resolvePlayerMutationTarget(db, resolvedActorId);
  const result = await db.query(`
    select coalesce(ac."user", '') as fls_id,
           coalesce(ps.character_name, '') as character_name,
           coalesce(a.map, '') as map,
           coalesce(a.partition_id, 0)::int as partition_id
    from dune.accounts ac
    join dune.player_state ps on ps.account_id = ac.id
    join dune.actors a on a.id = ps.player_pawn_id
    where ac.id = $1
    limit 1`, [player.accountId]);
  const identity = result.rows[0];
  if (!identity?.fls_id) throw new Error("This player has no stable FLS account ID and cannot be teleported safely.");
  return { ...player, flsId: String(identity.fls_id), characterName: String(identity.character_name || "Player"), map: String(identity.map || ""), partitionId: Number(identity.partition_id || 0) };
}

async function teleportPlayerDestination(db, actorId) {
  const safeActorId = intParam(actorId, "destination player id", 1);
  const result = await db.query(`
    select a.id, coalesce(ps.character_name, 'Unknown') as name,
           coalesce(a.map, '') as map, coalesce(a.partition_id, 0) as partition_id,
           ((a.transform).location).x as x, ((a.transform).location).y as y,
           ((a.transform).location).z as z, ((a.transform).rotation).x as rotation_x,
           ((a.transform).rotation).y as rotation_y, ((a.transform).rotation).z as rotation_z,
           ((a.transform).rotation).w as rotation_w
    from dune.actors a
    join dune.player_state ps on ps.player_pawn_id = a.id
    where a.id = $1 and a.transform is not null
    limit 1`, [safeActorId]);
  if (!result.rows[0]) throw new Error("The destination player no longer has a saved world position.");
  return { ...safeDestinationFromTransform(result.rows[0], 250, 100), label: String(result.rows[0].name || "Player") };
}

async function teleportBaseDestination(db, totemId) {
  const safeTotemId = intParam(totemId, "destination base id", 1);
  const result = await db.query(`
    select t.id, ${BASE_NAME_SQL} as name,
           coalesce(owner.character_name, '') as owner_name,
           coalesce(a.map, '') as map, coalesce(a.partition_id, 0) as partition_id,
           ((a.transform).location).x as x, ((a.transform).location).y as y,
           ((a.transform).location).z as z, ((a.transform).rotation).x as rotation_x,
           ((a.transform).rotation).y as rotation_y, ((a.transform).rotation).z as rotation_z,
           ((a.transform).rotation).w as rotation_w,
           t.landclaim_original_global_yaw_rotation as yaw
    from dune.totems t
    join dune.actors a on a.id = t.id
    left join dune.permission_actor pa on pa.actor_id = a.id
    left join lateral (
      select ps.character_name
      from dune.permission_actor_rank par
      join dune.actors player_a on player_a.id = par.player_id
      join dune.player_state ps on ps.account_id = player_a.owner_account_id
      where par.permission_actor_id = a.id and par.rank = ${PERMISSION_OWNER_RANK}
      order by ps.character_name
      limit 1
    ) owner on true
    where t.id = $1 and a.transform is not null
    limit 1`, [safeTotemId]);
  if (!result.rows[0]) throw new Error("The selected base console no longer has a saved world position.");
  const row = result.rows[0];
  return { ...safeDestinationFromTransform(row, 350, 150), label: String(row.name || "Base"), ownerName: String(row.owner_name || "") };
}

export async function playerTeleportDestinations(db, id) {
  const source = await playerTeleportIdentity(db, id);
  const sourceOnline = playerOnline(source);
  const [players, bases, partitionResult] = await Promise.all([
    db.query(`
      select a.id::text as id, coalesce(ps.character_name, 'Unknown') as name,
             coalesce(ps.online_status::text, 'Offline') as online_status,
             coalesce(a.map, '') as map, coalesce(a.partition_id, 0)::int as partition_id
      from dune.actors a
      join dune.player_state ps on ps.player_pawn_id = a.id
      where a.id <> $1
        and a.partition_id = $2
        and a.id not in (${SYSTEM_PERSONA_PAWN_IDS.map((value) => `${value}::bigint`).join(", ")})
        and nullif(btrim(coalesce(ps.character_name, '')), '') is not null
        and a.transform is not null and a.class ilike '%PlayerCharacter%'
      order by lower(coalesce(ps.character_name, '')), a.id`, [source.actorId, source.partitionId]),
    db.query(`
      select t.id::text as id, ${BASE_NAME_SQL} as name,
             coalesce(owner.character_name, '') as owner_name,
             coalesce(a.map, '') as map, coalesce(a.partition_id, 0)::int as partition_id,
             exists (
               select 1
               from dune.permission_actor_rank own_rank
               join dune.actors own_player on own_player.id = own_rank.player_id
               where own_rank.permission_actor_id = a.id
                 and own_rank.rank = ${PERMISSION_OWNER_RANK}
                 and own_player.owner_account_id = $1
             ) as is_own
      from dune.totems t
      join dune.actors a on a.id = t.id
      left join dune.permission_actor pa on pa.actor_id = a.id
      left join lateral (
        select ps.character_name
        from dune.permission_actor_rank par
        join dune.actors player_a on player_a.id = par.player_id
        join dune.player_state ps on ps.account_id = player_a.owner_account_id
        where par.permission_actor_id = a.id and par.rank = ${PERMISSION_OWNER_RANK}
        order by ps.character_name
        limit 1
      ) owner on true
      where a.transform is not null and a.partition_id = $2
      order by is_own desc, lower(coalesce(owner.character_name, '')), lower(${BASE_NAME_SQL}), t.id`, [source.accountId, source.partitionId]),
    liveMapPartitions(db)
  ]);
  const partitions = [...(partitionResult.rows || [])];
  if (source.partitionId > 0 && !partitions.some((row) => Number(row.partition_id) === source.partitionId)) {
    partitions.push({
      map: source.map,
      partition_id: source.partitionId,
      name: "Current Partition",
      marker_count: 0,
      alive: null,
      ready: null
    });
  }
  return {
    source: {
      map: source.map,
      partition_id: source.partitionId,
      online_status: source.onlineStatus,
      online: sourceOnline
    },
    partitions: partitions.map((row) => ({
      ...row,
      current: Number(row.partition_id) === source.partitionId,
      selectable: sourceOnline
        ? Number(row.partition_id) === source.partitionId
        : ["haggabasin", "deepdesert"].includes(String(row.map || "").toLowerCase())
    })),
    players: players.rows,
    bases: bases.rows
  };
}

export async function teleportPlayer(db, id, body = {}, { allowOfflineCoordinates = false } = {}) {
  const source = await playerTeleportIdentity(db, id);
  const mode = String(body.mode || "coordinates");
  if (!playerOnline(source)) {
    if (mode !== "coordinates" || !allowOfflineCoordinates) {
      throw new Error("The player must be online to use live teleport.");
    }
    const requestedPartition = intParam(body.partitionId, "destination partition id", 1);
    const allowedPartitions = (await liveMapPartitions(db)).rows || [];
    if (!allowedPartitions.some((row) => Number(row.partition_id) === requestedPartition)) {
      throw new Error("Choose a valid Hagga Basin or Deep Desert destination partition.");
    }
    const result = await teleportOfflinePlayerToCoords(db, source.flsId, {
      x: finiteTeleportCoordinate(body.x, "X"),
      y: finiteTeleportCoordinate(body.y, "Y"),
      z: finiteTeleportCoordinate(body.z, "Z"),
      partitionId: requestedPartition
    });
    return { path: "offline", ...result };
  }
  let destination;
  if (mode === "player") {
    destination = await teleportPlayerDestination(db, body.destinationId);
    if (Number(body.destinationId) === source.actorId) throw new Error("Choose a different destination player.");
  } else if (mode === "base") {
    destination = await teleportBaseDestination(db, body.destinationId);
  } else if (mode === "coordinates") {
    const requestedPartition = body.partitionId === undefined || body.partitionId === null || Number(body.partitionId) === 0
      ? source.partitionId
      : intParam(body.partitionId, "destination partition id", 1);
    if (requestedPartition !== source.partitionId) {
      throw new Error("Live teleport can only move a player within their current Sietch or map. The destination partition must already contain that player.");
    }
    destination = {
      x: finiteTeleportCoordinate(body.x, "X"),
      y: finiteTeleportCoordinate(body.y, "Y"),
      z: finiteTeleportCoordinate(body.z, "Z"),
      partitionId: source.partitionId,
      map: source.map,
      label: "the selected coordinates"
    };
  } else {
    throw new Error("Unsupported teleport destination type.");
  }
  if (mode !== "coordinates" && destination.partitionId !== source.partitionId) {
    throw new Error("Live teleport can only move a player within their current Sietch or map. Choose a destination on the same map.");
  }
  return {
    playerId: source.flsId,
    x: destination.x,
    y: destination.y,
    z: destination.z,
    yaw: Number.isFinite(destination.yaw) ? destination.yaw : 0,
    partitionId: source.partitionId,
    message: `${source.characterName} will be teleported near ${destination.label}.`
  };
}

// dune.actors.class is a raw Unreal blueprint path (e.g.
// "/Game/.../BP_Sandbike_CHOAM.BP_Sandbike_CHOAM_C"), not a clean type
// name -- same detection LiveMapPanel.tsx's friendlyMarkerName() already
// does client-side for the marker's display title, reused here so the
// Layers legend can expand "Vehicle" into real per-type sub-filters the
// same way Ores & Metals/Scrap & Wrecks already do. Order matters: the
// Assault check must run before the generic Ornithopter one so it isn't
// swallowed by it.
const VEHICLE_CLASS_SUBTYPE_PATTERNS = [
  [/sandbike/i, "Sandbike"],
  [/buggy/i, "Buggy"],
  [/sandcrawler/i, "SandCrawler"],
  [/treadwheel/i, "TreadWheel"],
  [/container/i, "ContainerVehicle"],
  [/tank/i, "Tank"],
  [/assault.*ornithopter|ornithopter.*assault/i, "AssaultOrnithopter"],
  [/light.*ornithopter|ornithopter.*light/i, "LightOrnithopter"],
  [/medium.*ornithopter|ornithopter.*medium/i, "MediumOrnithopter"],
  [/transport.*ornithopter|ornithopter.*transport/i, "TransportOrnithopter"],
  [/ornithopter/i, "Ornithopter"]
];
export function vehicleSubtypeFromClass(rawClass) {
  const cls = String(rawClass || "");
  for (const [pattern, subtype] of VEHICLE_CLASS_SUBTYPE_PATTERNS) {
    if (pattern.test(cls)) return subtype;
  }
  return "Other";
}

async function vehicleLifecycleStateSql(db) {
  // Patch 1.5 moved lifecycle state onto actors. Older installations may
  // still use actor_state, or have no lifecycle information at all.
  if ((await columnsFor(db, "actors")).has("state")) return `coalesce(a.state::text, 'Default')`;
  if (await tableExists(db, "actor_state")) {
    return `coalesce((select ast.state::text from dune.actor_state ast where ast.actor_id=v.id limit 1), 'Default')`;
  }
  return `'Default'::text`;
}

export async function liveMapVehicles(db, map = "") {
  if (!(await tableExists(db, "actors")) || !(await tableExists(db, "vehicles"))) return unsupportedMap("vehicles", ["dune.actors", "dune.vehicles"]);
  const hasWorldPartition = await tableExists(db, "world_partition");
  const values = [];
  const where = mapFilterClause(map, values, "a");
  const partitionWhere = validActorPartitionClause(hasWorldPartition, "a");
  try {
    const lifecycleState = await vehicleLifecycleStateSql(db);
    const result = await db.query(`
      select a.id,
             'vehicle' as type,
             coalesce(a.class, '') as name,
             coalesce(a.map, '') as map,
             coalesce(a.partition_id, 0) as partition_id,
             coalesce(a.class, '') as class,
             coalesce(owner.character_name, '') as owner_name,
             ((a.transform).location).x as x,
             ((a.transform).location).y as y,
             ((a.transform).location).z as z
      from dune.vehicles v
      join dune.actors a on a.id = v.id
      -- A vehicle IS its own permission actor (see vehiclePermissionActor's
      -- comment above) -- no dune.permission_actor join needed, just rank 1
      -- off dune.permission_actor_rank directly. An unclaimed vehicle has no
      -- such row at all, so this stays a left join and owner_name coalesces
      -- to empty, same as a base with no owner.
      left join lateral (
        select ps.character_name
        from dune.permission_actor_rank par
        join dune.actors player_a on player_a.id = par.player_id
        join dune.player_state ps on ps.account_id = player_a.owner_account_id
        where par.permission_actor_id = a.id and par.rank = ${PERMISSION_OWNER_RANK}
        order by ps.character_name
        limit 1
      ) owner on true
      -- Stored and travelling vehicles can retain their last world transform.
      -- Lifecycle state, rather than those saved coordinates, controls visibility.
      where a.transform is not null ${partitionWhere} ${where}
        and ${lifecycleState} not in ('Travel', 'VehicleBackup', 'VehicleRecovery')
      order by a.map, a.partition_id, a.id`, values);
    return { capabilities: { vehicles: true }, rows: result.rows.map((row) => ({ ...normalizeMarker(row), subtype: vehicleSubtypeFromClass(row.class) })) };
  } catch (error) {
    return { capabilities: { vehicles: false }, rows: [], reason: `Vehicle marker transform query is unsupported by this schema: ${error.message}` };
  }
}

export async function liveMapStorage(db, map = "") {
  if (!(await tableExists(db, "actors")) || !(await tableExists(db, "placeables"))) return unsupportedMap("storage", ["dune.actors", "dune.placeables"]);
  const hasWorldPartition = await tableExists(db, "world_partition");
  // Picking up a base leaves every placeable and transform at its old location.
  // Link the storage actor back to its backup group, then require that group's
  // claim actor to still be unclaimed. The second signal keeps a stale backup
  // link from hiding storage after the player redeploys the base.
  const storedBaseTables = await Promise.all([
    "base_backup_linked_actors",
    "actor_fgl_entities",
    "building_instances",
    "permission_actor"
  ].map((table) => tableExists(db, table)));
  const storedBaseExclusion = storedBaseTables.every(Boolean) ? `
        and not exists (
          select 1
          from dune.base_backup_linked_actors storage_link
          where storage_link.actor_id = p.id
            and exists (
              select 1
              from dune.base_backup_linked_actors claim_link
              join dune.actor_fgl_entities claim_entity on claim_entity.actor_id = claim_link.actor_id
              join dune.building_instances claim_building on claim_building.owner_entity_id = claim_entity.entity_id
              left join dune.permission_actor claim_permission on claim_permission.actor_id = claim_link.actor_id
              where claim_link.id = storage_link.id
                and claim_permission.actor_id is null
            )
        )` : "";
  const values = [];
  const where = mapFilterClause(map, values, "a");
  // Pushed after the optional map value so the map filter keeps its placeholder.
  values.push(storageBuildingTypeKeys());
  const storageTypes = `$${values.length}::text[]`;
  const partitionWhere = validActorPartitionClause(hasWorldPartition, "a");
  try {
    const result = await db.query(`
      select p.id,
             'storage' as type,
             coalesce(max(case when pa.actor_name not like '##%' and pa.actor_name <> 'None' then pa.actor_name end), p.building_type) as name,
             coalesce(a.map, '') as map,
             coalesce(a.partition_id, 0) as partition_id,
             p.building_type as class,
             count(i.id)::int as item_count,
             ((a.transform).location).x as x,
             ((a.transform).location).y as y,
             ((a.transform).location).z as z
      from dune.placeables p
      join dune.actors a on a.id = p.id
      left join dune.permission_actor pa on pa.actor_id = p.id
      left join dune.inventories inv on inv.actor_id = p.id
      left join dune.items i on i.inventory_id = inv.id
      where lower(p.building_type) = any(${storageTypes})
        and a.transform is not null ${partitionWhere} ${where} ${storedBaseExclusion}
      group by p.id, p.building_type, a.map, a.partition_id, a.transform
      order by a.map, a.partition_id, p.id`, values);
    // A container nobody named is labelled with its class; show the readable type name instead.
    const rows = result.rows.map((row) => normalizeMarker(row.name === row.class ? { ...row, name: storageTypeLabel(row.class) } : row));
    return { capabilities: { storage: true }, rows };
  } catch (error) {
    return { capabilities: { storage: false }, rows: [], reason: `Storage marker transform query is unsupported by this schema: ${error.message}` };
  }
}

export async function liveMapBases(db, map = "") {
  if (!(await tableExists(db, "actors")) || !(await tableExists(db, "buildings"))) return unsupportedMap("bases", ["dune.actors", "dune.buildings"]);
  const hasWorldPartition = await tableExists(db, "world_partition");
  const hasBaseBackups = await tableExists(db, "base_backup_linked_actors");
  // Mirror listBases: neither an ownerless base nor an old backup link alone
  // is enough to hide a marker. Together they identify a currently stored base.
  const storedBaseExclusion = hasBaseBackups
    ? "and not (pa.actor_id is null and exists (select 1 from dune.base_backup_linked_actors backup_link where backup_link.actor_id = a.id))"
    : "";
  const values = [];
  const where = mapFilterClause(map, values, "a");
  const partitionWhere = validActorPartitionClause(hasWorldPartition, "a");
  try {
    const result = await db.query(`
      select min(b.id) as id,
             'base' as type,
             ${BASE_NAME_SQL} as name,
             ${BASE_TYPE_SQL} as base_type,
             coalesce(owner.character_name, '') as owner_name,
             coalesce(a.map, '') as map,
             coalesce(a.partition_id, 0) as partition_id,
             coalesce(a.class, '') as class,
             ((a.transform).location).x as x,
             ((a.transform).location).y as y,
             ((a.transform).location).z as z
      from dune.buildings b
      join dune.building_instances bi on bi.building_id = b.id
      join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
      join dune.actors a on a.id = afe.actor_id
      left join dune.permission_actor pa on pa.actor_id = a.id
      left join lateral (
        select ps.character_name
        from dune.permission_actor_rank par
        join dune.actors player_a on player_a.id = par.player_id
        join dune.player_state ps on ps.account_id = player_a.owner_account_id
        where par.permission_actor_id = a.id and par.rank = ${PERMISSION_OWNER_RANK}
        order by ps.character_name asc
        limit 1
      ) owner on true
      where a.transform is not null ${partitionWhere} ${where} ${storedBaseExclusion}
      group by pa.actor_name, owner.character_name, a.id, a.map, a.partition_id, a.class, a.transform
      order by a.map, a.partition_id, min(b.id)`, values);
    return { capabilities: { bases: true }, rows: result.rows.map(normalizeMarker) };
  } catch (error) {
    return { capabilities: { bases: false }, rows: [], reason: `Base marker transform query is unsupported by this schema: ${error.message}` };
  }
}

export async function liveMapServices(db, map = "") {
  if (!(await tableExists(db, "world_partition"))) return unsupportedMap("services", ["dune.world_partition"]);
  const hasFarm = await tableExists(db, "farm_state");
  const values = [];
  const where = mapFilterClause(map, values, "wp");
  const result = await db.query(`
    select wp.partition_id,
           'service' as type,
           coalesce(wp.label, wp.map || ' #' || wp.partition_id::text) as name,
           coalesce(wp.map, '') as map,
           coalesce(wp.dimension_index, 0) as dimension_index,
           coalesce(wp.server_id, '') as server_id,
           coalesce(wp.blocked, false) as blocked,
           ${hasFarm ? "coalesce(fs.alive, false)" : "false"} as alive,
           ${hasFarm ? "coalesce(fs.ready, false)" : "false"} as ready,
           ${hasFarm ? "coalesce(fs.connected_players, 0)" : "0"} as connected_players
    from dune.world_partition wp
    ${hasFarm ? "left join dune.farm_state fs on fs.server_id = wp.server_id" : ""}
    where 1=1 ${where}
    order by wp.map, wp.dimension_index, wp.partition_id`, values);
  return { capabilities: { services: true, farmState: hasFarm }, rows: result.rows };
}

// Partition topology rows for combat-state resolution. Returns
// `dune.world_partition` metadata (partition id, dimension index, database
// label) joined with `farm_state` runtime availability. These fields are
// descriptive metadata only — callers must resolve PvP/PvE combat state via
// `services/mapCombatState.js`, never by inferring it from the columns
// returned here.
export async function mapCombatPartitionRows(db, map) {
  if (!(await tableExists(db, "world_partition"))) return unsupportedMap("combatState", ["dune.world_partition"]);
  const hasFarm = await tableExists(db, "farm_state");
  const values = [];
  const where = mapFilterClause(map, values, "wp");
  const result = await db.query(`
    select wp.partition_id::text as partition_id,
           coalesce(wp.map, '') as map,
           coalesce(wp.dimension_index, 0) as dimension_index,
           coalesce(wp.label, '') as database_label,
           coalesce(wp.server_id, '') as server_id,
           coalesce(wp.blocked, false) as blocked,
           ${hasFarm ? "coalesce(fs.alive, false)" : "false"} as alive,
           ${hasFarm ? "coalesce(fs.ready, false)" : "false"} as ready
    from dune.world_partition wp
    ${hasFarm ? "left join dune.farm_state fs on fs.server_id = wp.server_id" : ""}
    where 1=1 ${where}
    order by wp.dimension_index, wp.partition_id`, values);
  return { capabilities: { combatState: true, farmState: hasFarm }, rows: result.rows };
}

// dune.resourcefield_state.map ("DeepDesert"/"HaggaBasin") and
// dune.world_partition.map ("DeepDesert_1"/"Survival_1") are different
// namespaces -- same mismatch documented at partitionRestartTargets below --
// so the join has to translate the friendly map name into world_partition's
// internal instance-name convention rather than comparing them directly.
const RESOURCE_FIELD_PARTITION_JOIN = `
    left join dune.world_partition wp
      on lower(wp.map) = case lower(rfs.map)
           when 'deepdesert' then 'deepdesert_1'
           when 'haggabasin' then 'survival_1'
           else lower(rfs.map)
         end
      and wp.dimension_index = rfs.dimension_index`;

// Currently-active spice fields of any size for the live map's "Active
// Spice Blows" layer. resourcefield_state.field_kind_id is gone on updated
// servers (dropped in the same game update that reshaped dune.markers --
// see issue #963) -- columnsFor probes for it so this still works
// unmodified against an older, not-yet-updated schema that still has it.
// Once it's gone, spice and flour sand are the only two kinds this table
// ever held, and flour sand's value_remaining never leaves its single fixed
// tier (60,000, see liveMapFlourSandFieldRows below), so "not exactly
// 60,000" is the correct complement rather than an inexact tier-membership
// list. value_remaining tiers are 5,000/150,000/2,500,000 for
// Small/Medium/Large -- `size` is computed by threshold (not exact match),
// so a field mid-harvest still classifies as its spawned tier until it
// drops below that tier's own floor (a known, accepted imprecision, same
// class of edge case the original Large-only threshold already had). Left
// join, not inner, since a dimension can still lack a world_partition row
// (confirmed live) -- partition_id stays null rather than a sentinel in
// that case.
export async function liveMapSpiceFieldRows(db, map = "") {
  if (!(await tableExists(db, "resourcefield_state")) || !(await tableExists(db, "world_partition"))) {
    return unsupportedMap("spiceActive", ["dune.resourcefield_state", "dune.world_partition"]);
  }
  const hasKindColumn = (await columnsFor(db, "resourcefield_state")).has("field_kind_id");
  const spiceFilter = hasKindColumn ? "rfs.field_kind_id = 1" : "rfs.value_remaining <> 60000";
  const values = [];
  const where = mapFilterClause(map, values, "rfs");
  const result = await db.query(`
    select rfs.field_id::text as field_id,
           rfs.map,
           wp.partition_id,
           rfs.value_remaining,
           case
             when rfs.value_remaining > 150000 then 'Large'
             when rfs.value_remaining > 5000 then 'Medium'
             else 'Small'
           end as size
    from dune.resourcefield_state rfs
    ${RESOURCE_FIELD_PARTITION_JOIN}
    where ${spiceFilter} ${where}
    order by rfs.field_id`, values);
  return {
    capabilities: { spiceActive: true },
    rows: result.rows.map((row) => ({ ...row, partition_id: row.partition_id == null ? null : Number(row.partition_id), value_remaining: Number(row.value_remaining) }))
  };
}

// Currently-active flour sand fields -- a single fixed tier (60,000), not
// size-classed like spice. See liveMapSpiceFieldRows above for why this is
// filtered by that fixed value once field_kind_id is gone.
export async function liveMapFlourSandFieldRows(db, map = "") {
  if (!(await tableExists(db, "resourcefield_state")) || !(await tableExists(db, "world_partition"))) {
    return unsupportedMap("flourSand", ["dune.resourcefield_state", "dune.world_partition"]);
  }
  const hasKindColumn = (await columnsFor(db, "resourcefield_state")).has("field_kind_id");
  const flourFilter = hasKindColumn ? "rfs.field_kind_id = 0" : "rfs.value_remaining = 60000";
  const values = [];
  const where = mapFilterClause(map, values, "rfs");
  const result = await db.query(`
    select rfs.field_id::text as field_id,
           rfs.map,
           wp.partition_id,
           rfs.value_remaining
    from dune.resourcefield_state rfs
    ${RESOURCE_FIELD_PARTITION_JOIN}
    where ${flourFilter} ${where}
    order by rfs.field_id`, values);
  return {
    capabilities: { flourSand: true },
    rows: result.rows.map((row) => ({ ...row, partition_id: row.partition_id == null ? null : Number(row.partition_id), value_remaining: Number(row.value_remaining) }))
  };
}

// dune.markers is the static-POI atlas (23,413+ entries on a full server --
// caves, ore veins, scrap wrecks, vendors, hazards, etc). marker_type is a
// flat text column and x/y/z live on the `position` composite (type
// dune.vector) -- confirmed live. One generic, parameterized query serves
// every category: add a pattern-table entry for a new category and it works
// with no new SQL.
// Suffix-only (no leading %) -- a substring match on "%ore%" was sweeping in
// HarkoRecustomization (an unrelated NPC/customization POI, confirmed live)
// because "HarkoRecustomization" contains "kore" -> "ore". All real resource
// marker_types follow a strict {Material}{Ore|Pickup|Rock} suffix, so
// matching the suffix instead both fixes that false positive and is what
// the live map's Ore/Pickup sub-grouping keys off of.
const POI_CATEGORY_PATTERNS = {
  // Polar Sink (1.6.0) resource nodes have no suffix; matched by exact name
  // (DT_PolarCap_FullscreenMapMarkers rows).
  ore: ["%Ore", "%Pickup", "%Rock", "GlacialIce", "SalvagedPlastic", "IrradiatedParts"],
  scrap: ["%scrap%", "%fuelcell%"],
  flora: ["%bush%", "%primrose%", "%saguaro%"],
  hazard: ["%hazard%"],
  // Split out of "poi" into its own category -- confirmed live these are
  // the only 3 marker_types that ever matched the old %camp%/%outpost%
  // patterns, so pulling them out doesn't leave any other POI uncovered.
  enemy: ["EnemyCamp", "EnemyLaborOutpost", "EnemyOutpost"],
  // Same split, for the same reason: Fortress/House Representative/Trainer
  // used to live inside "poi" as sub-grouped subtypes -- promoted to their
  // own top-level categories so each gets its own legend row/checkbox
  // instead of only being reachable by first expanding POI's.
  fortress: ["%fortress%"],
  house_representative: ["%houserepresentative%"],
  trainer: ["%trainer%"],
  poi: [
    "%cave%", "%ecolab%", "%sietch%",
    "%dojo%", "%vendor%", "%choam%", "%bank%", "%tradingpost%",
    "%taxi%", "%imperialconsulate%", "%shipwreck%",
    // Exact, so Overmap_Poi_Dungeon stays out. PolarCave already matches %cave%.
    "Dungeon"
  ]
};

export async function liveMapPoiMarkers(db, map, category) {
  const patterns = POI_CATEGORY_PATTERNS[category];
  if (!patterns) throw new Error(`Unknown POI category: ${category}`);
  if (!(await tableExists(db, "markers")) || !(await tableExists(db, "map_names"))) {
    return unsupportedMap(category, ["dune.markers", "dune.map_names"]);
  }
  const values = [patterns];
  let where = "";
  if (map) {
    const safe = validateMapName(map);
    if (safe) {
      values.push(safe);
      where = ` and mn.map_name = $${values.length}`;
    }
  }
  const result = await db.query(`
    select m.marker_hash_id::text as id,
           m.marker_type as marker_type,
           (m.position).x as x,
           (m.position).y as y,
           (m.position).z as z,
           coalesce(mn.map_name, '') as map
    from dune.markers m
    join dune.map_names mn on mn.map_name_id = m.map_name_id
    where m.marker_type ilike any($1) and m.marker_type not ilike 'NoIcon' ${where}
    order by m.marker_hash_id`, values);
  return {
    capabilities: { [category]: true },
    rows: result.rows.map((row) => ({ ...row, x: Number(row.x), y: Number(row.y), z: Number(row.z) }))
  };
}

const ALL_POI_PATTERNS = Object.freeze(Object.values(POI_CATEGORY_PATTERNS).flat());

export async function liveMapPoiAllMarkers(db, map = "") {
  const categories = Object.keys(POI_CATEGORY_PATTERNS);
  if (!(await tableExists(db, "markers")) || !(await tableExists(db, "map_names"))) {
    const capabilities = Object.fromEntries(categories.map((key) => [key, false]));
    return { capabilities, byCategory: Object.fromEntries(categories.map((key) => [key, []])) };
  }
  const values = [];
  const categoryValues = categories.map((category) => {
    values.push(POI_CATEGORY_PATTERNS[category]);
    return `('${category}', $${values.length}::text[])`;
  }).join(", ");
  values.push(ALL_POI_PATTERNS);
  const allPatternsParam = values.length;
  let where = "";
  if (map) {
    const safe = validateMapName(map);
    if (safe) {
      values.push(safe);
      where = ` and mn.map_name = $${values.length}`;
    }
  }
  const result = await db.query(`
    select m.marker_hash_id::text as id,
           m.marker_type as marker_type,
           c.category,
           (m.position).x as x,
           (m.position).y as y,
           (m.position).z as z,
           coalesce(mn.map_name, '') as map
    from dune.markers m
    join dune.map_names mn on mn.map_name_id = m.map_name_id
    join (values ${categoryValues}) as c(category, patterns)
      on m.marker_type ilike any(c.patterns)
    where m.marker_type ilike any($${allPatternsParam}) and m.marker_type not ilike 'NoIcon' ${where}
    order by m.marker_hash_id`, values);
  const capabilities = Object.fromEntries(categories.map((key) => [key, true]));
  const byCategory = Object.fromEntries(categories.map((key) => [key, []]));
  for (const row of result.rows || []) {
    const category = String(row.category || "");
    if (!byCategory[category]) continue;
    byCategory[category].push({
      id: row.id,
      marker_type: row.marker_type,
      map: row.map,
      x: Number(row.x),
      y: Number(row.y),
      z: Number(row.z)
    });
  }
  return { capabilities, byCategory };
}

export async function liveMapMarkers(db, map = "") {
  const [players, vehicles, bases, storage] = await Promise.all([
    liveMapPlayers(db, map),
    liveMapVehicles(db, map),
    liveMapBases(db, map),
    liveMapStorage(db, map)
  ]);
  return {
    capabilities: await liveMapCapabilities(db),
    overlays: {
      players: players.reason || "",
      vehicles: vehicles.reason || "",
      bases: bases.reason || "",
      storage: storage.reason || ""
    },
    rows: [
      ...(players.rows || []),
      ...(vehicles.rows || []),
      ...(bases.rows || []),
      ...(storage.rows || [])
    ]
  };
}

export async function unsupportedPlayerFeature(db, id, feature) {
  intParam(id, "player id", 1);
  return { capabilities: { [feature]: false }, rows: [], reason: `${feature} schema has not been detected in this database yet` };
}

const PERMISSION_RANK_LABELS = {
  1: "Owner",
  2: "Co-Owner",
  3: "Associate"
};

function permissionRankLabel(rank) {
  return PERMISSION_RANK_LABELS[rank] || `Rank ${rank}`;
}

const PERMISSION_OWNER_RANK = 1;
const PERMISSION_EDITABLE_RANKS = new Set([1, 2, 3]);
// Fallback only. The real cap comes from live server config via
// parseEffectivePermissionLimit -- matching the shipped DefaultGame.ini's
// m_MaxPermissionsPerActor=32 under [/Script/DuneSandbox.PermissionSettings].
const DEFAULT_MAX_PERMISSIONS_PER_ACTOR = 32;

// Base permission editing goes through the game's own stored procedures, never
// through direct DML on permission_actor_rank. They do three things a hand-
// written insert would skip: refresh the base marker, delete the player's marker
// on removal, and pg_notify('permission_notify_channel', ...) -- which the
// running map server LISTENs on and applies immediately. Verified in-game on a
// live server: a rank change written this way moved a player between sections in
// the owner's open Permissions panel with no relog and no restart. Writing the
// table directly would land the row and leave the running server unaware of it,
// which is the silently-reverted behaviour this avoids.
// Shared by bases and vehicles -- both are permission_actor_rank actors and
// the capability only depends on the shipped schema/procedures, not on which
// kind of actor is being edited. `knownTables` lets a caller that already
// probed some of these tables (e.g. listVehicles' requiredTables check) skip
// re-checking them.
async function permissionEditingSupported(db, { knownTables } = {}) {
  const known = knownTables || new Set();
  for (const table of ["permission_actor_rank", "permission_actor", "actors", "player_state", "map_names"]) {
    if (known.has(table)) continue;
    if (!(await tableExists(db, table))) return false;
  }
  return await functionExists(db, "dune.permission_set_player_rank(bigint,bigint,smallint,text)")
    && await functionExists(db, "dune.permission_remove_player_rank(bigint,bigint)");
}

async function supportsBasePermissionEditing(db) {
  return permissionEditingSupported(db);
}

export async function basePermissionsSupported(db) {
  return supportsBasePermissionEditing(db).catch(() => false);
}

export async function vehiclePermissionsSupported(db) {
  return permissionEditingSupported(db).catch(() => false);
}

// The base id the Bases table shows is min(buildings.id) for the claim, which is
// NOT the permission actor id -- on a live server the two differ for every base,
// by a varying offset. Resolving the actor here (rather than trusting anything
// client-supplied) is what keeps an edit from landing on a neighbouring base.
//
// map_name_id is resolved for the same call: permission_set_player_rank
// interpolates its map argument into the notify payload unquoted, so it must be
// the numeric dune.map_names id. Passing the text map name would emit malformed
// JSON to the game server.
export async function basePermissionActor(db, baseId) {
  const target = intParam(baseId, "base id", 1);
  const result = await db.query(`
    select a.id::text as actor_id,
           coalesce(a.map, '') as map,
           coalesce(mn.map_name_id, 0)::int as map_name_id,
           coalesce(a.partition_id, 0)::int as partition_id
    from dune.buildings b
    left join dune.building_instances bi on bi.building_id = b.id
    left join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
    left join dune.actors a on a.id = afe.actor_id
    left join dune.map_names mn on mn.map_name = a.map
    where b.id = $1
    -- A base commonly has several building_instances rows ("pieces"), and only
    -- this one column varies per piece. Without an explicit order, an orphaned
    -- piece (owner_entity_id null) could beat a sibling piece that resolves
    -- fine, since the left join no longer filters candidacy down to valid rows
    -- the way the old inner join did. Prefer a resolved row deterministically.
    order by (a.id is null) asc, bi.instance_id asc
    limit 1`, [target]);
  const row = result.rows[0];
  if (!row) throw new Error("That base was not found.");
  // building_instances.owner_entity_id is nullable (ON DELETE SET NULL against
  // fgl_entities), so the entity link can be broken even though the base row
  // itself still exists. Left-joining down to actors instead of inner-joining
  // lets that case surface as its own message rather than the same "not found"
  // an operator would see for a genuinely deleted base id.
  if (!row.actor_id) throw new Error("This base has no resolvable owner entity, so permission editing is unavailable for it.");
  return {
    baseId: target,
    actorId: String(row.actor_id),
    map: String(row.map || ""),
    mapNameId: Number(row.map_name_id || 0),
    partitionId: Number(row.partition_id || 0)
  };
}

// permission_actor_rank.permission_actor_id carries a foreign key against
// dune.permission_actor(actor_id), and basePermissionActor resolves its id from
// the buildings -> building_instances -> actor_fgl_entities -> actors chain,
// which says nothing about whether that actor is claimed. An unclaimed base has
// every structural row intact and no permission_actor row, so handing its actor
// id to permission_set_player_rank fails the FK inside the shipped procedure --
// surfacing as a raw "violates foreign key constraint
// permission_actor_rank_permission_actor_id_fkey" with no indication of what an
// operator did wrong.
//
// Checked here rather than by widening basePermissionActor's own query: that
// resolution is shared with the base-delete path, whose supportsBaseDelete
// probes buildings/building_instances/actor_fgl_entities/placeables/actors but
// not permission_actor. Joining the table into the shared query would break
// deletion on a schema that lacks it. Both callers of this helper already gate
// on supportsBasePermissionEditing, which does probe permission_actor.
async function permissionActorClaimed(db, actorId) {
  const result = await db.query(
    "select exists (select 1 from dune.permission_actor where actor_id = $1::bigint) as claimed",
    [actorId]);
  return Boolean(result.rows[0]?.claimed);
}

// Deliberately distinct from BASE_BACKED_UP_MESSAGE in server.js: that one names
// the base-backup tool, which is only one of the ways a base ends up unclaimed.
// This covers the general case, including a base whose permission_actor row went
// away without a base_backup_linked_actors entry to explain it.
const BASE_UNCLAIMED_MESSAGE = "This base is not claimed -- it has no dune.permission_actor row, so the game has nothing to attach permissions to. A player must claim or redeploy it first.";

// The base-backup tool ("pick up base") only deletes permission_actor/
// permission_actor_rank and registers the base's actor ids in
// base_backup_linked_actors -- see listBases' matching exclusion. That keeps
// a picked-up base out of the panel, but a caller hitting a route directly
// (or a stale bookmarked base id) would otherwise still be able to mutate
// it. Every mutation route checks this before writing, the same way each
// already checks the pending-delete lock.
// Thrown by deleteBaseCompletely when the base was picked up into a backup.
// Distinct from server.js's BASE_BACKED_UP_MESSAGE ("cannot be modified"):
// this one is also raised from the queued flush path, long after any request
// finished, so it has to read as a statement about the base rather than about
// the caller's request.
export const BASE_DELETE_BACKED_UP_MESSAGE =
  "This base was picked up into a backup and is no longer claimed. It cannot be deleted until the player redeploys it.";

// Deliberately an exact-message test, not a loose /backup/i match: it decides
// whether a queued entry keeps its retry budget, so a database error that
// merely mentions a backup table must never be mistaken for this state.
export function baseDeleteBlockedByBackup(message) {
  return String(message || "").includes(BASE_DELETE_BACKED_UP_MESSAGE);
}

// Thrown from inside the generator and water refill transactions. The routes
// already refuse a backed-up base, but a queued refill and the auto-refill
// scans reach the write later, after the base may have been picked up -- and a
// picked-up base resolves to partition 0, so the flush would apply it at once.
// Treated as "no longer applicable" by the flushes, so the entry is dropped
// rather than retried: a refill for a base that is now a backup is stale.
export const BASE_REFILL_BACKED_UP_MESSAGE =
  "This base was picked up into a backup, so the refill was not applied.";

export async function baseIsBackedUp(db, baseId) {
  const target = intParam(baseId, "base id", 1);
  if (!(await tableExists(db, "base_backup_linked_actors"))) return false;
  const result = await db.query(`
    select exists (
      select 1
      from dune.buildings b
      join dune.building_instances bi on bi.building_id = b.id
      join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
      join dune.actors a on a.id = afe.actor_id
      left join dune.permission_actor pa on pa.actor_id = a.id
      where b.id = $1
        and pa.actor_id is null
        and exists (select 1 from dune.base_backup_linked_actors bbla where bbla.actor_id = a.id)
    ) as backed_up`, [target]);
  return Boolean(result.rows[0]?.backed_up);
}

// permission_actor_rank.player_id is a player's player_controller_id, not just
// any actors row belonging to their account -- one account holds several. The
// shipped permission_actor_create_or_update_base_marker joins
// `player_state on player_controller_id = player_id`, and a live A/B confirmed
// it: a rank row written for a non-canonical actor id was accepted by the
// procedure and never appeared in game, while the same write against the
// player_controller_id appeared immediately.
//
// The fallback lookup exists so such a phantom row is still shown to the
// operator rather than silently vanishing from the roster. Account-based actor
// lookup is only a fallback: it cannot override the canonical controller name.
// The Bases table and permission editor share this identity resolution so a
// missing/stale actors row cannot rename the owner or promote a co-owner.
async function permissionRosterIdentitySql(db) {
  const encryptedPlayerStateColumns = await tableExists(db, "encrypted_player_state")
    ? await columnsFor(db, "encrypted_player_state")
    : new Set();
  const hasEncryptedController = encryptedPlayerStateColumns.has("player_controller_id");
  const canDecryptEncryptedName = hasEncryptedController
    && encryptedPlayerStateColumns.has("encrypted_character_name")
    && await functionExists(db, "dune.decrypt_user_data(bytea)");
  const encryptedJoin = hasEncryptedController
    ? `left join lateral (
      select eps.player_controller_id,
             ${canDecryptEncryptedName ? `case
               when eps.player_controller_id in (${CARE_PACKAGE_SERVER_PERSONA.playerControllerId}::bigint, ${FUNCOM_GM_PERSONA.playerControllerId}::bigint) then ''::text
               else dune.decrypt_user_data(eps.encrypted_character_name)
             end` : "''::text"} as character_name
      from dune.encrypted_player_state eps
      where eps.player_controller_id = par.player_id
      limit 1
    ) eps on true`
    : "";
  const encryptedName = hasEncryptedController ? "eps.character_name" : "null::text";
  const encryptedCanonical = hasEncryptedController ? "or eps.player_controller_id is not null" : "";
  return {
    name: `case
             when par.player_id = ${CARE_PACKAGE_SERVER_PERSONA.playerControllerId}::bigint then '${CARE_PACKAGE_SERVER_PERSONA.displayName}'
             when par.player_id = ${FUNCOM_GM_PERSONA.playerControllerId}::bigint then '${FUNCOM_GM_PERSONA.displayName}'
             else coalesce(ps.character_name, ${encryptedName}, fallback.character_name, '')
           end`,
    canonical: `(ps.player_controller_id is not null ${encryptedCanonical})`,
    joins: `left join dune.player_state ps on ps.player_controller_id = par.player_id
    ${encryptedJoin}
    left join lateral (
      select fps.character_name
      from dune.actors fa
      join dune.player_state fps on fps.account_id = fa.owner_account_id
      where fa.id = par.player_id
      limit 1
    ) fallback on true`
  };
}

// Shared by bases and vehicles -- the roster query only depends on the
// permission actor id, not on what kind of actor it is.
async function listPermissionRoster(db, actorId) {
  const identity = await permissionRosterIdentitySql(db);
  const result = await db.query(`
    select par.player_id::text as player_id,
           ${identity.name} as character_name,
           par.rank::int as rank,
           ${identity.canonical} as canonical
    from dune.permission_actor_rank par
    ${identity.joins}
    where par.permission_actor_id = $1::bigint
    order by par.rank asc, character_name asc, par.player_id asc`, [actorId]);
  return result.rows.map((row) => ({
    playerId: String(row.player_id),
    name: String(row.character_name || ""),
    rank: Number(row.rank),
    label: permissionRankLabel(Number(row.rank)),
    // False means this row names an actor that is not the account's
    // player_controller_id, so the game ignores it. Surfaced rather than
    // hidden: it is the one roster state the console can see and the game
    // client cannot.
    canonical: row.canonical === true
  }));
}

export async function listBasePermissions(db, baseId) {
  await requireCapability(await supportsBasePermissionEditing(db),
    "Base permission editing requires dune.permission_actor_rank, dune.map_names, and the dune.permission_set_player_rank/permission_remove_player_rank functions.");
  const { actorId, map, mapNameId } = await basePermissionActor(db, baseId);
  // Reading an unclaimed base still succeeds -- the roster is simply empty, and
  // seeing that is how an operator diagnoses the base in the first place. The
  // flag rides along so the editor can disable the writes that would fail
  // instead of offering controls that end in an FK error.
  const claimed = await permissionActorClaimed(db, actorId);
  const entries = await listPermissionRoster(db, actorId);
  const systemCustodian = await permissionSystemCustodian(db);
  return {
    baseId: intParam(baseId, "base id", 1),
    actorId,
    map,
    mapNameId,
    claimed,
    unclaimedReason: claimed ? "" : BASE_UNCLAIMED_MESSAGE,
    systemCustodian,
    entries
  };
}

function friendlyChildAccessName(row) {
  const raw = String(row.actor_name || row.building_type || "Base Object")
    .replace(/^##/, "")
    .replace(/_Placeable$/i, "")
    .replace(/^(?:BP_)?MTX_/i, "")
    .replace(/^Neut_/i, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return raw || "Base Object";
}

// Every relation the read and write paths name, including the ones only
// basePermissionActor walks on save (actor_fgl_entities, actors, map_names) --
// a missing one must read as unsupported, not surface as a raw SQL error.
async function baseChildAccessSupported(db) {
  for (const table of ["buildings", "building_instances", "placeables", "permission_actor", "actor_fgl_entities", "actors", "map_names"]) {
    if (!(await tableExists(db, table))) return false;
  }
  return functionExists(db, "dune.permission_set_access_level(bigint,smallint)");
}

// permission_actor.access_level is a distinct 5-tier scale from
// permission_actor_rank.rank (Owner/Co-Owner/Associate, 1-3): every top-level
// base actor and the overwhelming majority of child pieces carry exactly this
// value, so it is the game's "matches the base's own Sub-Fief roster" default.
// A child piece set to any other level was deliberately opened wider (Public,
// Guild) or narrowed further (Co-Owner, Owner) than that default.
const SUB_FIEF_ACCESS_LEVEL = 3;
const ACCESS_LEVEL_LABELS = { 1: "Owner", 2: "Co-Owner", 3: "Associate", 4: "Guild", 5: "Public" };

// Categorizes a child piece for the Base Permissions tab's Type filter.
// Deliberately its own map, not a reuse of BASE_INVENTORY_TYPES: that one
// drives baseInventory's SQL join against real dune.inventories rows, and
// most child pieces here (doors, generators, turbines, the totem) carry no
// inventory at all -- extending it would risk changing what the Inventory
// tab actually shows for a reason unrelated to this feature. Storage/
// Refining/Crafting still borrow that map's own curated building-type keys
// for consistent naming where the two features genuinely overlap;
// Generators, Water Storage, Pentashield, and Door are their own simple
// "anything with X in its name" substring rules. Order here is the filter's
// display order, not the matching order -- childAccessGroupFor checks Door
// before Water Storage.
const CHILD_ACCESS_GROUP_ORDER = ["subfief", "storage", "refining", "crafting", "generators", "water", "pentashield", "door", "other"];
const CHILD_ACCESS_GROUP_LABELS = {
  subfief: "Sub-Fief",
  storage: "Storage",
  refining: "Refining",
  crafting: "Crafting",
  generators: "Generators",
  water: "Water Storage",
  pentashield: "Pentashield",
  door: "Door",
  other: "Other"
};
// isChild is permission_actor.is_child straight from the row: the base's own
// root object (the totem, always exactly one per base -- Totem_Placeable or
// Totem_Small_Placeable) is the only is_child=false row this query returns,
// so that flag -- not a name guess -- is what marks it Sub-Fief.
function childAccessGroupFor(buildingType, isChild) {
  if (isChild === false) return "subfief";
  const key = String(buildingType || "").toLowerCase();
  for (const group of ["storage", "refining", "crafting"]) {
    if (Object.prototype.hasOwnProperty.call(BASE_INVENTORY_TYPES[group].buildingTypes, key)) return group;
  }
  // Wind turbines are generators too (WindTurbineDirectional_Placeable,
  // WindTurbineOmnidirectional_Placeable) -- "turbine", not "wind", so this
  // does not also pull in Windtrap_Placeable/LargeWindtrap_Placeable, which
  // are moisture collectors, not power generation.
  if (key.includes("generator") || key.includes("turbine")) return "generators";
  // Door before water: the Watershippers cosmetic doors
  // (MTX_Watershippers_Door_Placeable, ..._Garage_Door_Big_Placeable) contain
  // "water" and would otherwise be filed as Water Storage.
  if (key.includes("door")) return "door";
  if (key.includes("water")) return "water";
  if (key.includes("pentashield")) return "pentashield";
  return "other";
}

// Every object on the base with its own access level: every child piece
// (doors, devices) plus the base's own root object (the totem, is_child =
// false -- the "Sub-Fief" group), regardless of current access level, not
// just the ones that deviate from it. These actors normally match the
// base's own Sub-Fief access level but retain their own setting; ownership
// transfers must preserve intentional per-object choices, so this is a
// read-only list, not part of transferBaseToSystemCustodian.
export async function listBaseChildAccess(db, baseId) {
  const target = intParam(baseId, "base id", 1);
  if (!(await baseChildAccessSupported(db))) {
    return { supported: false, inspected: 0, rows: [], reason: "Child access auditing is unsupported by the detected game database." };
  }
  const children = await db.query(`
    with base_entities as (
      select distinct bi.owner_entity_id
      from dune.buildings b
      join dune.building_instances bi on bi.building_id = b.id
      where b.id = $1::bigint and bi.owner_entity_id is not null
    )
    select pa.actor_id::text as actor_id, coalesce(pa.actor_name, '') as actor_name,
           pa.access_level::int as access_level, coalesce(p.building_type, '') as building_type,
           pa.is_child as is_child
    from base_entities be
    join dune.placeables p on p.owner_entity_id = be.owner_entity_id
    join dune.permission_actor pa on pa.actor_id = p.id
    order by pa.actor_id`, [target]);
  const rows = children.rows.map((row) => ({
    actorId: String(row.actor_id),
    name: friendlyChildAccessName(row),
    buildingType: String(row.building_type || ""),
    group: childAccessGroupFor(row.building_type, row.is_child),
    currentAccess: Number(row.access_level),
    currentAccessLabel: ACCESS_LEVEL_LABELS[Number(row.access_level)] || String(row.access_level),
    isSubFief: Number(row.access_level) === SUB_FIEF_ACCESS_LEVEL
  }));
  return { supported: true, inspected: rows.length, rows };
}

// skipStale is for the queue flush path only: a request-time save must reject
// an actorId that no longer resolves (the operator is acting on a stale list),
// but an entry drained days later would be permanently failed by one demolished
// door in an otherwise-valid batch. The flush drops those ids and applies the
// rest, reporting what it skipped.
export async function setBaseChildAccessLevels(db, baseId, updates, { skipStale = false } = {}) {
  const target = intParam(baseId, "base id", 1);
  if (!Array.isArray(updates) || updates.length < 1 || updates.length > 100) {
    throw new Error("Choose between 1 and 100 pieces to update.");
  }
  const requested = new Map(updates.map((entry) => [
    String(intParam(entry.actorId, "child actor id", 1)),
    intParam(entry.accessLevel, "access level", 1, 5)
  ]));
  await requireCapability(await baseChildAccessSupported(db),
    "Setting child access requires the game permission_set_access_level function.");
  return db.transaction(async (tx) => {
    await tx.query("set local search_path to dune, public");
    const actor = await basePermissionActor(tx, target);
    const locked = await tx.query("select id from dune.actors where id = $1::bigint for update", [actor.actorId]);
    if (!locked.rowCount) throw new Error("That base was not found.");
    const audit = await listBaseChildAccess(tx, target);
    const current = new Map(audit.rows.map((row) => [row.actorId, row]));
    const all = [...requested.entries()].map(([actorId, accessLevel]) => ({ actorId, accessLevel, row: current.get(actorId) }));
    const skipped = all.filter((entry) => !entry.row).map((entry) => entry.actorId);
    if (skipped.length && !skipStale) {
      throw new Error("One or more selected objects are no longer children of this base. Reload and try again.");
    }
    const chosen = skipStale ? all.filter((entry) => entry.row) : all;
    if (!chosen.length) throw new Error("None of the queued pieces are still children of this base.");
    for (const entry of chosen) {
      await tx.query("select dune.permission_set_access_level($1::bigint, $2::smallint)", [entry.actorId, entry.accessLevel]);
    }
    return {
      ok: true,
      baseId: target,
      updated: chosen.length,
      skipped,
      objects: chosen.map((entry) => ({ actorId: entry.actorId, name: entry.row.name, accessLevel: entry.accessLevel })),
      message: `${chosen.length} piece${chosen.length === 1 ? "" : "s"} updated. The running map applies this at its next restart.`
    };
  });
}

// Pending base child-access queue. Unlike the refill and delete queues, this
// one does not exist to dodge an autosave race -- a permission_actor write is
// durable immediately. It exists because the game server never picks up an
// access_level change on a running map (relogging does not help, and a
// pg_notify carrying the same "Map" field permission_set_player_rank uses was
// live-tested and had no effect), so writing while the map is up leaves the
// console showing a value the game does not honor. Queuing defers the write
// to the window where the map is down, which is also the only window where it
// takes effect, so what the console shows and what the game enforces agree.
//
// Diverges from the refill/delete queues in one way: those entries are pure
// intent (which base), while this one carries a payload (which pieces, to
// which levels), so re-queuing merges per actorId instead of replacing the
// whole entry -- two saves touching different pieces must both survive.
const PENDING_BASE_CHILD_ACCESS_PATH = "runtime/generated/pending-base-child-access.json";
const MAX_PENDING_BASE_CHILD_ACCESS = 200;
const MAX_CHILD_ACCESS_QUEUED_UPDATES = 500;

function pendingBaseChildAccessFile(repoRoot) {
  return resolve(repoRoot || "", PENDING_BASE_CHILD_ACCESS_PATH);
}

function normalizeQueuedChildAccessUpdates(updates) {
  if (!Array.isArray(updates)) return [];
  const merged = new Map();
  for (const update of updates) {
    const actorId = Math.floor(Number(update?.actorId));
    const accessLevel = Math.floor(Number(update?.accessLevel));
    if (!Number.isInteger(actorId) || actorId < 1) continue;
    if (!Number.isInteger(accessLevel) || accessLevel < 1 || accessLevel > 5) continue;
    merged.set(String(actorId), accessLevel);
  }
  return [...merged.entries()]
    .slice(0, MAX_CHILD_ACCESS_QUEUED_UPDATES)
    .map(([actorId, accessLevel]) => ({ actorId, accessLevel }));
}

function normalizePendingChildAccess(entry) {
  const baseId = Math.floor(Number(entry?.baseId));
  if (!Number.isInteger(baseId) || baseId < 1) return null;
  const updates = normalizeQueuedChildAccessUpdates(entry?.updates);
  if (!updates.length) return null;
  const partitionId = Math.floor(Number(entry?.partitionId));
  return {
    baseId,
    map: String(entry?.map ?? "").slice(0, 120),
    partitionId: Number.isInteger(partitionId) && partitionId > 0 ? partitionId : 0,
    queuedAt: typeof entry?.queuedAt === "string" ? entry.queuedAt.slice(0, 40) : "",
    // Bumped every time a save merges into this entry. queuedAt deliberately
    // survives a merge (so re-saving cannot reset the age limit), which means
    // it cannot also serve as the "is this still the payload I flushed?"
    // check -- without a separate revision, a save landing mid-flush is
    // indistinguishable from the one being flushed and gets dropped
    // unapplied. The refill/delete queues have no payload, so they need no
    // equivalent.
    revision: clampInt(entry?.revision, 0, 0, Number.MAX_SAFE_INTEGER),
    attempts: clampInt(entry?.attempts, 0, 0, MAX_REFILL_FLUSH_ATTEMPTS),
    nextRetryAt: Number.isFinite(Number(entry?.nextRetryAt)) ? Number(entry.nextRetryAt) : 0,
    lastError: String(entry?.lastError ?? "").slice(0, 300),
    updates
  };
}

// A cheap "is anything waiting?" for the 5s flush tick.
//
// Unlike the refill and delete queues, whose entries are pure intent and stay
// tiny, this file carries a payload -- up to 200 bases x 500 pieces. A queue
// waiting for its map to go down can sit for days, and parsing megabytes on
// the event loop every 5 seconds just to read `.length` is real idle cost.
//
// Correct by construction rather than by a tuned byte count: writeJsonAtomic
// pretty-prints with a trailing newline, so an empty queue is three bytes
// and one real entry is hundreds. Anything comfortably above that floor must
// hold an entry and short-circuits; anything at or below it is parsed, which
// is trivial at that size and stays exact if the format ever changes.
const CHILD_ACCESS_QUEUE_NONEMPTY_BYTES = 64;

export function hasQueuedBaseChildAccess(repoRoot) {
  const file = pendingBaseChildAccessFile(repoRoot);
  let size = 0;
  try {
    size = statSync(file).size;
  } catch {
    return false;
  }
  if (size > CHILD_ACCESS_QUEUE_NONEMPTY_BYTES) return true;
  return listQueuedBaseChildAccess(repoRoot).length > 0;
}

export function listQueuedBaseChildAccess(repoRoot) {
  const file = pendingBaseChildAccessFile(repoRoot);
  try {
    const parsed = readCachedQueueJson(file);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    return parsed.map(normalizePendingChildAccess).filter((entry) => {
      if (!entry || seen.has(entry.baseId)) return false;
      seen.add(entry.baseId);
      return true;
    });
  } catch (error) {
    console.warn(`Ignoring unreadable pending base child access queue: ${redact(error?.message || "Unexpected error.")}`);
    return [];
  }
}

function writeQueuedBaseChildAccess(repoRoot, entries) {
  writeJsonAtomic(pendingBaseChildAccessFile(repoRoot), entries);
  return entries;
}

// Merges into an existing entry for the same base rather than replacing it,
// keeping the original queuedAt so a base cannot dodge the age limit by being
// re-saved. A later save wins per piece.
export function queueBaseChildAccess(repoRoot, { baseId, map = "", partitionId = 0, updates = [], now = () => new Date() } = {}) {
  const target = intParam(baseId, "base id", 1);
  // Same 1-100 cap the immediate path enforces. Without it one confirmed
  // "SET CHILD ACCESS" would accept five times as many pieces purely because
  // the base's map happened to be up, and the excess would vanish silently.
  if (!Array.isArray(updates) || updates.length < 1 || updates.length > 100) {
    throw new Error("Choose between 1 and 100 pieces to update.");
  }
  const incoming = normalizeQueuedChildAccessUpdates(updates);
  if (!incoming.length) throw new Error("Choose at least one piece to update.");
  const existing = listQueuedBaseChildAccess(repoRoot);
  const previous = existing.find((row) => row.baseId === target);
  const others = existing.filter((row) => row.baseId !== target);
  if (!previous && others.length >= MAX_PENDING_BASE_CHILD_ACCESS) {
    throw new Error(`The pending base permission queue already holds ${MAX_PENDING_BASE_CHILD_ACCESS} bases. Restart the affected maps to apply them first.`);
  }
  // Refuse rather than truncate: silently dropping the newest pieces from a
  // merge reports success for changes that will never be applied.
  const mergedCount = new Set([...(previous?.updates || []), ...incoming].map((update) => update.actorId)).size;
  if (mergedCount > MAX_CHILD_ACCESS_QUEUED_UPDATES) {
    throw new Error(`This base already has ${previous?.updates.length || 0} queued pieces; the limit is ${MAX_CHILD_ACCESS_QUEUED_UPDATES}. Restart its map to apply them first.`);
  }
  const entry = normalizePendingChildAccess({
    baseId: target,
    map,
    partitionId,
    queuedAt: previous?.queuedAt || now().toISOString(),
    revision: (previous?.revision || 0) + 1,
    updates: [...(previous?.updates || []), ...incoming]
  });
  if (!entry) throw new Error("Invalid base id");
  writeQueuedBaseChildAccess(repoRoot, [...others, entry]);
  return entry;
}

export function cancelQueuedBaseChildAccess(repoRoot, baseId) {
  const target = intParam(baseId, "base id", 1);
  const entries = listQueuedBaseChildAccess(repoRoot);
  const remaining = entries.filter((entry) => entry.baseId !== target);
  if (remaining.length === entries.length) throw new Error("That base has no queued permission changes.");
  writeQueuedBaseChildAccess(repoRoot, remaining);
  return { ok: true, baseId: target, pending: remaining.length };
}

function reconcileQueuedBaseChildAccess(repoRoot, outcomes) {
  const next = [];
  for (const entry of listQueuedBaseChildAccess(repoRoot)) {
    const outcome = outcomes.get(entry.baseId);
    // revision, not just queuedAt: a save that merged into this entry while it
    // was being flushed keeps the same queuedAt but bumps the revision, so it
    // must survive rather than be dropped as "already applied".
    if (!outcome || outcome.queuedAt !== entry.queuedAt || outcome.revision !== entry.revision) {
      next.push(entry);
      continue;
    }
    if (outcome.keep) next.push({ ...entry, attempts: outcome.attempts, nextRetryAt: outcome.nextRetryAt, lastError: outcome.lastError });
  }
  writeQueuedBaseChildAccess(repoRoot, next);
  return next;
}

// Applies every queued permission change whose map is currently down and
// leaves the rest queued. Same driver and reasoning as flushWaterRefills,
// except each entry's payload is applied in 100-update batches (the cap
// setBaseChildAccessLevels enforces) and stale pieces are skipped rather than
// failing the whole entry.
export async function flushBaseChildAccess(db, repoRoot, { now = Date.now, ignoreRetryBackoff = false, trustedDownPartitionIds } = {}) {
  const pending = listQueuedBaseChildAccess(repoRoot);
  if (!pending.length) return { flushed: [], pending: 0 };
  const observed = await observeRefillPartitions(db, { now });
  if (!observed) return { flushed: [], pending: pending.length, unsupported: true };

  const flushed = [];
  const outcomes = new Map();
  const timestamp = now();
  for (const entry of pending) {
    const stamp = { queuedAt: entry.queuedAt, revision: entry.revision };
    const queuedMs = Date.parse(entry.queuedAt);
    if (Number.isFinite(queuedMs) && timestamp - queuedMs >= pendingRefillMaxAgeMs()) {
      const message = `Queued for longer than the ${Math.round(pendingRefillMaxAgeMs() / 3600000)}h limit without being applied.`;
      outcomes.set(entry.baseId, { ...stamp, keep: false });
      flushed.push({ baseId: entry.baseId, map: entry.map, partitionId: entry.partitionId, ok: false, expired: true, dropped: true, error: message });
      continue;
    }
    if (!(await entryWriteSafe(db, observed, entry, now, trustedDownPartitionIds))) continue;
    if (retryBackoffBlocks(entry, timestamp, ignoreRetryBackoff)) continue;
    // Declared outside the try because each batch below is its own
    // transaction: when a later batch throws, batches 1..k are already
    // committed and the catch has to report them rather than claim zero.
    let updated = 0;
    const skipped = [];
    try {
      for (let i = 0; i < entry.updates.length; i += 100) {
        const result = await setBaseChildAccessLevels(db, entry.baseId, entry.updates.slice(i, i + 100), { skipStale: true });
        updated += result.updated;
        skipped.push(...result.skipped);
      }
      outcomes.set(entry.baseId, { ...stamp, keep: false });
      flushed.push({ baseId: entry.baseId, map: entry.map, partitionId: entry.partitionId, ok: true, updated, skipped });
    } catch (error) {
      const message = String(error?.message || "Unexpected error.").slice(0, 300);
      if (childAccessNoLongerApplicable(message)) {
        // Every piece in a committed batch is already counted in updated or
        // skipped, so only the ones this pass never reached are added here.
        for (const update of entry.updates.slice(updated + skipped.length)) skipped.push(update.actorId);
        outcomes.set(entry.baseId, { ...stamp, keep: false });
        flushed.push({ baseId: entry.baseId, map: entry.map, partitionId: entry.partitionId, ok: true, noLongerApplicable: true, updated, skipped });
        continue;
      }
      const attempts = isTransientFlushError(message) ? entry.attempts : entry.attempts + 1;
      const dropped = attempts >= MAX_REFILL_FLUSH_ATTEMPTS;
      const nextRetryAt = timestamp + pendingRefillRetryDelayMs();
      outcomes.set(entry.baseId, { ...stamp, keep: !dropped, attempts, nextRetryAt, lastError: message });
      flushed.push({ baseId: entry.baseId, map: entry.map, partitionId: entry.partitionId, ok: false, attempts, dropped, error: message });
    }
  }
  const remaining = outcomes.size ? reconcileQueuedBaseChildAccess(repoRoot, outcomes) : pending;
  return { flushed, pending: remaining.length };
}

// Mirrors supportsBaseDeleteQueue: without dune.world_partition there is no
// way to tell a running map from a stopped one, so changes stay immediate.
export async function supportsBaseChildAccessQueue(db, { baseChildAccess } = {}) {
  const supported = baseChildAccess !== undefined ? baseChildAccess : await baseChildAccessSupported(db);
  if (!supported) return false;
  return tableExists(db, "world_partition");
}

// System identities stay out of ordinary player search. Prefer the RedBlink
// Server persona when installed, then fall back to Funcom's reserved GM persona.
// Both are matched by their stable account/controller/state/pawn tuple rather
// than their display name: encrypted schemas do not expose a plain name, and a
// normal character can be named "Server". The legacy name lookup is retained
// last for installations that created Server before the reserved tuple existed.
// Shared by bases and vehicles: this resolves a server-wide identity, not a
// base-scoped one -- there is exactly one reserved Server/GM custodian per
// battlegroup, the same one Care Packages and MOTD use.
export async function permissionSystemCustodian(db) {
  const personas = [CARE_PACKAGE_SERVER_PERSONA, FUNCOM_GM_PERSONA];
  const sources = [];
  for (const table of ["player_state", "encrypted_player_state"]) {
    if (!(await tableExists(db, table))) continue;
    const columns = await columnsFor(db, table);
    if (!columns.has("account_id") || !columns.has("player_controller_id")) continue;
    sources.push({ table, columns });
  }

  for (const persona of personas) {
    for (const source of sources) {
      const predicates = ["account_id = $1::bigint", "player_controller_id = $2::bigint"];
      const values = [persona.accountId, persona.playerControllerId];
      if (source.columns.has("player_state_id")) {
        values.push(persona.playerStateId);
        predicates.push(`player_state_id = $${values.length}::bigint`);
      }
      if (source.columns.has("player_pawn_id")) {
        values.push(persona.playerPawnId);
        predicates.push(`player_pawn_id = $${values.length}::bigint`);
      }
      const exact = await db.query(`
        select player_controller_id::text as player_id
        from dune.${source.table}
        where ${predicates.join(" and ")}
        limit 2`, values);
      if (exact.rows.length > 1) {
        return { available: false, reason: `More than one canonical ${persona.displayName} system identity was found; refusing an ambiguous transfer.` };
      }
      if (exact.rows.length === 1) {
        return {
          available: true,
          playerId: persona.playerControllerId,
          name: persona.displayName
        };
      }
    }
  }

  // Compatibility for an older, manually-created Server persona whose ids do
  // not use the now-reserved 9000002xx tuple.
  const playerStateColumns = await columnsFor(db, "player_state");
  const internalGmPawnFilter = playerStateColumns.has("player_pawn_id")
    ? `and coalesce(ps.player_pawn_id, 0) <> ${INTERNAL_GM_PLAYER_PAWN_ID}::bigint`
    : "";
  const result = await db.query(`
    select distinct ps.player_controller_id::text as player_id,
           btrim(ps.character_name) as character_name
    from dune.player_state ps
    where coalesce(ps.player_controller_id, 0) > 0
      and ps.player_controller_id <> ${INTERNAL_GM_PLAYER_PAWN_ID}::bigint
      ${internalGmPawnFilter}
      and lower(btrim(coalesce(ps.character_name, ''))) = 'server'
    order by player_id
    limit 2`);
  if (result.rows.length === 0) {
    return {
      available: false,
      canCreate: true,
      playerId: CARE_PACKAGE_SERVER_PERSONA.playerControllerId,
      name: CARE_PACKAGE_SERVER_PERSONA.displayName,
      reason: "The reserved Server identity will be created when ownership is transferred."
    };
  }
  if (result.rows.length > 1) {
    return { available: false, reason: "More than one canonical Server system identity was found; refusing an ambiguous transfer." };
  }
  return {
    available: true,
    playerId: String(result.rows[0].player_id),
    name: String(result.rows[0].character_name || "Server")
  };
}

// Candidates for the roster picker. Deliberately keyed on player_controller_id
// rather than reusing listPlayers' actor_id: listPlayers is row-per-pawn, and
// handing a pawn id to permission_set_player_rank writes a row the game ignores.
// Shared by bases and vehicles -- deliberately keyed on player_controller_id
// rather than reusing listPlayers' actor_id: listPlayers is row-per-pawn, and
// handing a pawn id to permission_set_player_rank writes a row the game ignores.
async function permissionCandidatesQuery(db, { q = "", limit = 25 } = {}) {
  const safeLimit = intParam(limit, "limit", 1, 100);
  const playerStateColumns = await columnsFor(db, "player_state");
  const internalGmPawnFilter = playerStateColumns.has("player_pawn_id")
    ? `and coalesce(ps.player_pawn_id, 0) <> ${INTERNAL_GM_PLAYER_PAWN_ID}::bigint`
    : "";
  const values = [];
  let filter = "";
  if (q) {
    values.push(`%${q}%`);
    const likeParam = values.length;
    values.push(q);
    const idParam = values.length;
    filter = `and (ps.character_name ilike $${likeParam} or ps.player_controller_id::text = $${idParam})`;
  }
  values.push(safeLimit);
  const result = await db.query(`
    select distinct ps.player_controller_id::text as player_id,
           coalesce(ps.character_name, '') as character_name
    from dune.player_state ps
    where coalesce(ps.player_controller_id, 0) > 0
      and ps.player_controller_id <> ${INTERNAL_GM_PLAYER_PAWN_ID}::bigint
      ${internalGmPawnFilter}
      and nullif(btrim(coalesce(ps.character_name, '')), '') is not null
      and ps.character_name not in ('Server', 'Message of the Day')
      ${filter}
    order by character_name asc
    limit $${values.length}`, values);
  return result.rows.map((row) => ({ playerId: String(row.player_id), name: String(row.character_name || "") }));
}

export async function basePermissionCandidates(db, opts = {}) {
  await requireCapability(await supportsBasePermissionEditing(db),
    "Base permission editing requires dune.permission_actor_rank, dune.map_names, and the dune.permission_set_player_rank/permission_remove_player_rank functions.");
  return permissionCandidatesQuery(db, opts);
}

export async function vehiclePermissionCandidates(db, opts = {}) {
  await requireCapability(await vehiclePermissionsSupported(db),
    "Vehicle permission editing requires dune.permission_actor_rank, dune.map_names, and the dune.permission_set_player_rank/permission_remove_player_rank functions.");
  return permissionCandidatesQuery(db, opts);
}

function normalizeDesiredPermissions(entries, subject = "base") {
  if (!Array.isArray(entries)) throw new Error("Permissions must be a list of players and ranks.");
  const seen = new Set();
  const desired = entries.map((entry) => {
    const playerId = String(intParam(entry?.playerId, "player id", 1));
    const rank = Number(entry?.rank);
    if (!PERMISSION_EDITABLE_RANKS.has(rank)) {
      throw new Error(`Rank ${entry?.rank} is not a valid ${subject} permission rank.`);
    }
    if (seen.has(playerId)) throw new Error("The same player was listed twice.");
    seen.add(playerId);
    return { playerId, rank };
  });
  const owners = desired.filter((entry) => entry.rank === PERMISSION_OWNER_RANK);
  if (owners.length !== 1) {
    throw new Error(owners.length === 0
      ? `A ${subject} must have exactly one Owner. Promote a player to Owner before saving.`
      : `A ${subject} can only have one Owner; ${owners.length} were selected.`);
  }
  return desired;
}

// Applies a whole roster in one transaction, built entirely from the shipped
// procedures. Two invariants the procedures do NOT enforce are enforced here:
//
//   - One Owner. permission_set_player_rank is a plain upsert, so setting rank 1
//     for a second player would simply leave the base with two owners.
//   - The cap. The procedure never counts rows; the limit comes from live server
//     config (see parseEffectivePermissionLimit), not a constant.
//
// Write order matters even though NOTIFY is only delivered at commit: the marker
// refresh inside permission_set_player_rank looks up the rank-1 holder with a
// LIMIT 1, so a moment with two rank-1 rows could stamp the wrong owner onto the
// base marker. Removals run first, then non-owner ranks, then the Owner last --
// so at most one rank-1 row exists when the owner write lands.
// Applies a whole roster in one transaction, built entirely from the shipped
// procedures. Shared by bases and vehicles via the resolveActor/subject/
// idKey/idValue parameterization -- everything below is actor-kind-agnostic.
// Two invariants the procedures do NOT enforce are enforced here:
//
//   - One Owner. permission_set_player_rank is a plain upsert, so setting rank 1
//     for a second player would simply leave the actor with two owners.
//   - The cap. The procedure never counts rows; the limit comes from live server
//     config (see parseEffectivePermissionLimit), not a constant.
//
// Write order matters even though NOTIFY is only delivered at commit: the marker
// refresh inside permission_set_player_rank looks up the rank-1 holder with a
// LIMIT 1, so a moment with two rank-1 rows could stamp the wrong owner onto the
// actor's marker. Removals run first, then non-owner ranks, then the Owner last --
// so at most one rank-1 row exists when the owner write lands.
async function mutatePermissionRoster(db, { resolveActor, unclaimedMessage, notFoundMessage, subject, idKey, idValue }, safeMax, desiredRoster) {
  return db.transaction(async (tx) => {
    // The shipped procedures reference their tables unqualified and carry no
    // `SET search_path` of their own; they resolve only because the console
    // connects as the `dune` role, whose default "$user" path puts the dune
    // schema first. Every query this file writes is schema-qualified, so setting
    // it here costs nothing and keeps the feature working if ADMIN_DATABASE_URL
    // is ever pointed at a differently-named role.
    await tx.query("set local search_path to dune, public");

    const actor = await resolveActor(tx);
    if (!actor.mapNameId) {
      throw new Error(`This ${subject}'s map (${actor.map || "unknown"}) has no dune.map_names entry, so the game cannot be notified of the change.`);
    }
    // Lock the claim actor row, not the rank rows: an actor whose roster is
    // being fully replaced may have no rank rows to lock, and `for update` over
    // zero rows serializes nothing. The actors row is guaranteed to exist.
    const locked = await tx.query("select id from dune.actors where id = $1::bigint for update", [actor.actorId]);
    if (!locked.rowCount) throw new Error(notFoundMessage);

    // After the lock, not before: this is the last read the transaction can make
    // before it starts calling the procedures. The game's own pickup path does
    // not take this lock, so a pickup landing mid-edit can still slip past and
    // hit the FK -- that race is what the constraint is for. What this removes
    // is the far more common steady-state case, an unclaimed actor sitting in
    // the panel that every route currently accepts a write for.
    if (!(await permissionActorClaimed(tx, actor.actorId))) throw new Error(unclaimedMessage);

    const existing = await tx.query(
      "select player_id::text as player_id, rank::int as rank from dune.permission_actor_rank where permission_actor_id = $1::bigint",
      [actor.actorId]);
    const currentByPlayer = new Map(existing.rows.map((row) => [String(row.player_id), Number(row.rank)]));
    const desired = normalizeDesiredPermissions(await desiredRoster(existing.rows, tx), subject);
    if (desired.length > safeMax) {
      throw new Error(`This ${subject} would hold ${desired.length} permissions, above the configured maximum of ${safeMax}.`);
    }

    // Every target player must be a real permission holder, i.e. an account's
    // player_controller_id. Newer servers keep this in encrypted_player_state;
    // older schemas expose player_state. Anything else writes a row the game
    // ignores.
    const canonicalSources = [
      "select player_controller_id from dune.player_state where player_controller_id = any($1::bigint[])"
    ];
    if (await tableExists(tx, "encrypted_player_state")) {
      const encryptedColumns = await columnsFor(tx, "encrypted_player_state");
      if (encryptedColumns.has("player_controller_id")) {
        canonicalSources.push("select player_controller_id from dune.encrypted_player_state where player_controller_id = any($1::bigint[])");
      }
    }
    const canonical = await tx.query(
      `select distinct player_controller_id::text as player_id from (${canonicalSources.join(" union all ")}) known_players`,
      [desired.map((entry) => entry.playerId)]);
    const canonicalIds = new Set(canonical.rows.map((row) => String(row.player_id)));
    for (const entry of desired) {
      if (!canonicalIds.has(entry.playerId)) {
        throw new Error(`Player ${entry.playerId} is not a known player character, so the game would ignore this permission.`);
      }
    }

    const desiredByPlayer = new Map(desired.map((entry) => [entry.playerId, entry.rank]));
    const removed = [...currentByPlayer.keys()].filter((playerId) => !desiredByPlayer.has(playerId));
    // Unchanged rows are skipped: every write fires a notify, and re-notifying
    // the game about a rank it already has is pointless traffic.
    const changed = desired.filter((entry) => currentByPlayer.get(entry.playerId) !== entry.rank);

    for (const playerId of removed) {
      await tx.query("select dune.permission_remove_player_rank($1::bigint, $2::bigint)", [actor.actorId, playerId]);
    }
    for (const entry of changed.filter((row) => row.rank !== PERMISSION_OWNER_RANK)) {
      await tx.query("select dune.permission_set_player_rank($1::bigint, $2::bigint, $3::smallint, $4::text)",
        [actor.actorId, entry.playerId, entry.rank, String(actor.mapNameId)]);
    }
    for (const entry of changed.filter((row) => row.rank === PERMISSION_OWNER_RANK)) {
      await tx.query("select dune.permission_set_player_rank($1::bigint, $2::bigint, $3::smallint, $4::text)",
        [actor.actorId, entry.playerId, entry.rank, String(actor.mapNameId)]);
    }

    return {
      ok: true,
      [idKey]: idValue,
      actorId: actor.actorId,
      map: actor.map,
      added: changed.filter((entry) => !currentByPlayer.has(entry.playerId)).length,
      reranked: changed.filter((entry) => currentByPlayer.has(entry.playerId)).length,
      removed: removed.length,
      total: desired.length,
      // Changes reach a running map server immediately: the procedures notify
      // permission_notify_channel, which the server LISTENs on. No restart.
      message: "Permissions were updated. The change applies to the running map immediately."
    };
  });
}

async function mutateBasePermissions(db, target, safeMax, desiredRoster) {
  return mutatePermissionRoster(db, {
    resolveActor: (tx) => basePermissionActor(tx, target),
    unclaimedMessage: BASE_UNCLAIMED_MESSAGE,
    notFoundMessage: "That base was not found.",
    subject: "base",
    idKey: "baseId",
    idValue: target
  }, safeMax, desiredRoster);
}

export async function setBasePermissions(db, baseId, entries, maxPermissionsPerActor = DEFAULT_MAX_PERMISSIONS_PER_ACTOR) {
  await requireCapability(await supportsBasePermissionEditing(db),
    "Base permission editing requires dune.permission_actor_rank, dune.map_names, and the dune.permission_set_player_rank/permission_remove_player_rank functions.");
  const target = intParam(baseId, "base id", 1);
  const safeMax = intParam(maxPermissionsPerActor, "maximum permissions per base", 1, 2147483647);
  // Validate before opening the transaction too, so malformed input fails
  // without taking a claim lock. It is normalized again after the lock because
  // the shared mutation path also accepts a roster built from current state.
  const desired = normalizeDesiredPermissions(entries, "base");
  return mutateBasePermissions(db, target, safeMax, async () => desired);
}

// Pure roster transform shared by the base and vehicle transfer paths: demote
// whoever currently holds rank 1 to Co-Owner, promote/add the custodian at
// rank 1, and leave every other entry untouched.
function systemCustodianRoster(existingRows, custodian) {
  const roster = existingRows.map((row) => ({
    playerId: String(row.player_id),
    rank: Number(row.rank) === PERMISSION_OWNER_RANK ? 2 : Number(row.rank)
  }));
  const currentCustodian = roster.find((entry) => entry.playerId === custodian.playerId);
  if (currentCustodian) currentCustodian.rank = PERMISSION_OWNER_RANK;
  else roster.push({ playerId: custodian.playerId, rank: PERMISSION_OWNER_RANK });
  return roster;
}

export async function transferBaseToSystemCustodian(db, baseId, maxPermissionsPerActor = DEFAULT_MAX_PERMISSIONS_PER_ACTOR) {
  await requireCapability(await supportsBasePermissionEditing(db),
    "Base permission editing requires dune.permission_actor_rank, dune.map_names, and the dune.permission_set_player_rank/permission_remove_player_rank functions.");
  const target = intParam(baseId, "base id", 1);
  const safeMax = intParam(maxPermissionsPerActor, "maximum permissions per base", 1, 2147483647);
  let custodian;
  const result = await mutateBasePermissions(db, target, safeMax, async (existing, tx) => {
    custodian = await permissionSystemCustodian(tx);
    if (!custodian.available) throw new Error(custodian.reason);
    return systemCustodianRoster(existing, custodian);
  });
  return {
    ...result,
    systemCustodian: custodian,
    message: result.reranked === 0 && result.added === 0
      ? `This base is already owned by the ${custodian.name} system custodian.`
      : `Ownership was transferred to the ${custodian.name} system custodian. The change applies to the running map immediately.`
  };
}

// Deliberately distinct from BASE_UNCLAIMED_MESSAGE: it names the vehicle
// situation directly rather than talking about a base-backup/redeploy path
// that does not apply here.
const VEHICLE_UNCLAIMED_MESSAGE = "This vehicle is not claimed -- it has no dune.permission_actor row, so the game has nothing to attach permissions to. A player must claim it in-game first.";

// Unlike a base (buildings -> building_instances -> actor_fgl_entities ->
// actors), a vehicle IS its own permission actor:
// dune.vehicles.id = dune.actors.id = dune.permission_actor.actor_id. The join
// through dune.vehicles is still load-bearing even though it adds no
// indirection -- it is what rejects a non-vehicle actor id (a base's, say)
// passed to this route, rather than the query silently resolving it via
// dune.actors alone.
export async function vehiclePermissionActor(db, vehicleId) {
  const target = intParam(vehicleId, "vehicle id", 1);
  const result = await db.query(`
    select a.id::text as actor_id,
           coalesce(a.map, '') as map,
           coalesce(mn.map_name_id, 0)::int as map_name_id,
           coalesce(a.partition_id, 0)::int as partition_id
    from dune.vehicles v
    join dune.actors a on a.id = v.id
    left join dune.map_names mn on mn.map_name = a.map
    where v.id = $1`, [target]);
  const row = result.rows[0];
  if (!row) throw new Error("That vehicle was not found.");
  return {
    vehicleId: target,
    actorId: String(row.actor_id),
    map: String(row.map || ""),
    mapNameId: Number(row.map_name_id || 0),
    partitionId: Number(row.partition_id || 0)
  };
}

export async function listVehiclePermissions(db, vehicleId) {
  await requireCapability(await vehiclePermissionsSupported(db),
    "Vehicle permission editing requires dune.permission_actor_rank, dune.map_names, and the dune.permission_set_player_rank/permission_remove_player_rank functions.");
  const { actorId, map, mapNameId } = await vehiclePermissionActor(db, vehicleId);
  // Reading an unclaimed vehicle still succeeds -- the roster is simply empty,
  // and seeing that is how an operator diagnoses the vehicle in the first
  // place. The flag rides along so the editor can disable the writes that
  // would fail instead of offering controls that end in an FK error.
  const claimed = await permissionActorClaimed(db, actorId);
  const entries = await listPermissionRoster(db, actorId);
  const systemCustodian = await permissionSystemCustodian(db);
  return {
    vehicleId: intParam(vehicleId, "vehicle id", 1),
    actorId,
    map,
    mapNameId,
    claimed,
    unclaimedReason: claimed ? "" : VEHICLE_UNCLAIMED_MESSAGE,
    systemCustodian,
    entries
  };
}

async function mutateVehiclePermissions(db, target, safeMax, desiredRoster) {
  return mutatePermissionRoster(db, {
    resolveActor: (tx) => vehiclePermissionActor(tx, target),
    unclaimedMessage: VEHICLE_UNCLAIMED_MESSAGE,
    notFoundMessage: "That vehicle was not found.",
    subject: "vehicle",
    idKey: "vehicleId",
    idValue: target
  }, safeMax, desiredRoster);
}

export async function setVehiclePermissions(db, vehicleId, entries, maxPermissionsPerActor = DEFAULT_MAX_PERMISSIONS_PER_ACTOR) {
  await requireCapability(await vehiclePermissionsSupported(db),
    "Vehicle permission editing requires dune.permission_actor_rank, dune.map_names, and the dune.permission_set_player_rank/permission_remove_player_rank functions.");
  const target = intParam(vehicleId, "vehicle id", 1);
  const safeMax = intParam(maxPermissionsPerActor, "maximum permissions per vehicle", 1, 2147483647);
  // Validate before opening the transaction too, so malformed input fails
  // without taking a claim lock. It is normalized again after the lock because
  // the shared mutation path also accepts a roster built from current state.
  const desired = normalizeDesiredPermissions(entries, "vehicle");
  return mutateVehiclePermissions(db, target, safeMax, async () => desired);
}

export async function transferVehicleToSystemCustodian(db, vehicleId, maxPermissionsPerActor = DEFAULT_MAX_PERMISSIONS_PER_ACTOR) {
  await requireCapability(await vehiclePermissionsSupported(db),
    "Vehicle permission editing requires dune.permission_actor_rank, dune.map_names, and the dune.permission_set_player_rank/permission_remove_player_rank functions.");
  const target = intParam(vehicleId, "vehicle id", 1);
  const safeMax = intParam(maxPermissionsPerActor, "maximum permissions per vehicle", 1, 2147483647);
  let custodian;
  const result = await mutateVehiclePermissions(db, target, safeMax, async (existing, tx) => {
    custodian = await permissionSystemCustodian(tx);
    if (!custodian.available) throw new Error(custodian.reason);
    return systemCustodianRoster(existing, custodian);
  });
  return {
    ...result,
    systemCustodian: custodian,
    message: result.reranked === 0 && result.added === 0
      ? `This vehicle is already owned by the ${custodian.name} system custodian.`
      : `Ownership was transferred to the ${custodian.name} system custodian. The change applies to the running map immediately.`
  };
}

// ---------------------------------------------------------------------------
// Vehicle deletion
//
// Mirrors base deletion (see deleteBaseCompletely and the "Base deletion"
// queue section below) with one structural simplification: a vehicle IS its
// own actor (dune.vehicles.id = dune.actors.id), so there is no multi-hop
// actor enumeration the way baseDeletionActorIds needs for buildings and
// placeables -- just the one id, plus whatever the game's own declared
// foreign keys cascade from it.
//
// Verified against a real production schema dump (.claude/dune_backup.sql)
// and confirmed live against a restored copy in a rolled-back transaction:
// vehicles(id)->actors(id), vehicle_modules(vehicle_id)->vehicles(id),
// inventories(vehicle_module_id)->vehicle_modules(id),
// backup_vehicles(vehicle_id)->vehicles(id), and
// recovered_vehicles(vehicle_id)->vehicles(id) are all ON DELETE CASCADE.
// permission_actor_destroy still has to run first: markers/player_markers
// are keyed on marker_hash_id, which has no FK to actors at all -- the same
// reason deleteBaseCompletely calls it before delete_actors.
// ---------------------------------------------------------------------------

async function supportsVehicleDelete(db) {
  for (const table of ["vehicles", "vehicle_modules", "actors"]) {
    if (!(await tableExists(db, table))) return false;
  }
  return await functionExists(db, "dune.permission_actor_destroy(bigint)")
    && await functionExists(db, "dune.delete_actors(bigint[])");
}

// Mirrors supportsBaseDeleteQueue: without dune.world_partition there is no
// way to tell a running map from a stopped one, so the panel hides the queue
// and deletes stay immediate rather than offering a control that silently
// risks a live server resurrecting the deleted rows.
export async function supportsVehicleDeleteQueue(db, { vehicleDelete } = {}) {
  const supported = vehicleDelete !== undefined ? vehicleDelete : await supportsVehicleDelete(db);
  if (!supported) return false;
  return tableExists(db, "world_partition");
}

// The states Funcom's own delete_actors_and_respawns_on_server (the
// Coriolis-storm cleanup procedure -- see docs/console/base-backups.md)
// refuses to delete through: a vehicle mid-overmap-transit, or stashed
// pending recovery. Transcribed, not invented -- an admin delete should
// honor the same exclusions the game's own cleanup already does. Gated on
// Patch 1.5 folded dune.actor_state into dune.actors.state. Keep the legacy
// table fallback for installations that have not migrated yet, and skip the
// guard only when neither schema exposes lifecycle state.
const VEHICLE_DELETE_BLOCKED_STATES = new Set(["Travel", "VehicleBackup", "VehicleRecovery"]);

// Worded with the labels the Vehicles list shows, not the raw enum. The
// recovery message does not say "until its owner recovers it": a Normal
// recovery expires in-game after a limit the database does not record.
const VEHICLE_BLOCKED_DELETE_MESSAGES = {
  Travel: "This vehicle is In Transit and cannot be deleted until it arrives.",
  VehicleBackup: "This vehicle is in Vehicle Backup and cannot be deleted until its owner takes it back out.",
  VehicleRecovery: "This vehicle is Stored for Recovery and cannot be deleted as an ordinary vehicle. Deleting a stored vehicle is a separate action."
};

// The same states as a phrase, for the cargo guard's message.
const VEHICLE_BLOCKED_STATE_PHRASES = {
  Travel: "In Transit",
  VehicleBackup: "in Vehicle Backup",
  VehicleRecovery: "Stored for Recovery"
};

function isVehicleBlockedDeleteMessage(message) {
  return Object.values(VEHICLE_BLOCKED_DELETE_MESSAGES).includes(message);
}

async function vehicleBlockedDeleteState(db, actorId) {
  const actorColumns = await columnsFor(db, "actors");
  let result;
  if (actorColumns.has("state")) {
    result = await db.query("select state::text as state from dune.actors where id = $1::bigint", [actorId]);
  } else if (await tableExists(db, "actor_state")) {
    result = await db.query("select state::text as state from dune.actor_state where actor_id = $1::bigint", [actorId]);
  } else {
    return "";
  }
  const state = String(result.rows[0]?.state || "");
  return VEHICLE_DELETE_BLOCKED_STATES.has(state) ? state : "";
}

// Probes everything the stored delete reads: who the vehicle is held for and
// whether they are online.
export async function supportsStoredVehicleDelete(db, { vehicleDelete } = {}) {
  const supported = vehicleDelete !== undefined ? vehicleDelete : await supportsVehicleDelete(db);
  if (!supported) return false;
  if (!(await columnsFor(db, "actors")).has("state")) return false;
  const recovered = await columnsFor(db, "recovered_vehicles");
  if (!["vehicle_id", "character_id", "time_stored", "reason"].every((column) => recovered.has(column))) return false;
  const playerState = await columnsFor(db, "player_state");
  return ["id", "account_id", "character_name", "online_status"].every((column) => playerState.has(column));
}

// Who a recovered vehicle is held for. Any character on the owning account can
// restore it in-game (load_recovered_vehicles matches on account), so "online"
// means any of them, and any status other than Offline. No record, or a record
// whose character is gone, reads as offline.
//
// `lock` takes FOR SHARE on that account's character rows first. A login
// updates one of those rows, so it waits, and the read below then sees a login
// that was already in flight.
async function storedVehicleOwner(db, actorId, { lock = false } = {}) {
  if (lock) {
    await db.query(`
      select o.id
      from dune.player_state o
      where o.account_id = (
        select ps.account_id
        from dune.recovered_vehicles sv
        join dune.player_state ps on ps.id = sv.character_id
        where sv.vehicle_id = $1::bigint
        limit 1)
      for share of o`, [actorId]);
  }
  const result = await db.query(`
    select coalesce(ps.character_name, '') as owner_name,
           sv.time_stored as stored_at,
           sv.reason::text as reason,
           exists(
             select 1 from dune.player_state o
             where o.account_id = ps.account_id
               and coalesce(o.online_status::text, 'Offline') <> 'Offline'
           ) as owner_online
    from dune.recovered_vehicles sv
    left join dune.player_state ps on ps.id = sv.character_id
    where sv.vehicle_id = $1::bigint
    limit 1`, [actorId]);
  const row = result.rows[0];
  return {
    ownerName: String(row?.owner_name || ""),
    ownerOnline: Boolean(row?.owner_online),
    storedAt: row?.stored_at ? new Date(row.stored_at).toISOString() : "",
    reason: String(row?.reason || "")
  };
}

// Shared by the preflight and the delete transaction so the two cannot drift.
export const STORED_VEHICLE_OWNER_ONLINE = "stored_owner_online";

async function assertStoredVehicleDeletable(db, actorId, { lock = false } = {}) {
  const blockedState = await vehicleBlockedDeleteState(db, actorId);
  if (blockedState !== "VehicleRecovery") {
    throw new Error(blockedState
      ? VEHICLE_BLOCKED_DELETE_MESSAGES[blockedState]
      : "This vehicle is not Stored for Recovery. Use Delete Vehicle instead.");
  }
  const stored = await storedVehicleOwner(db, actorId, { lock });
  if (stored.ownerOnline) {
    // Coded so the route can withhold the name from a caller without players:read.
    throw Object.assign(
      new Error(`${stored.ownerName || "The owner"} is online. A stored vehicle can only be deleted while its owner is offline.`),
      { code: STORED_VEHICLE_OWNER_ONLINE });
  }
  return stored;
}

const STORED_VEHICLE_DELETE_REQUIREMENT =
  "Deleting a stored vehicle requires dune.actors.state, dune.recovered_vehicles, and dune.player_state with online status.";

// Run before the safety backup, so a request that will be refused does not
// cost one (enough of them would rotate the real pre-delete backups out of
// retention). Advisory: deleteVehicleCompletely repeats the checks under lock.
export async function storedVehicleDeletePreflight(db, vehicleId) {
  await requireCapability(await supportsVehicleDelete(db),
    "Vehicle deletion requires dune.vehicles, dune.vehicle_modules, dune.actors, and the dune.permission_actor_destroy(bigint)/delete_actors(bigint[]) functions.");
  await requireCapability(await supportsStoredVehicleDelete(db, { vehicleDelete: true }), STORED_VEHICLE_DELETE_REQUIREMENT);
  const actor = await vehiclePermissionActor(db, intParam(vehicleId, "vehicle id", 1));
  await assertStoredVehicleDeletable(db, actor.actorId);
}

// Permanently deletes a vehicle and everything on it -- modules, their
// inventories and items, any backup/recovery record, and its permission
// roster. A destructive, irreversible operation with the same all-or-nothing
// guarantee as deleteBaseCompletely, for the same reason: a partial failure
// here cannot be retried against player-recoverable state. The caller
// (server.js) owns the mandatory pre-delete safety backup -- this function
// never shells out to the `dune` CLI.
//
// Deliberately does not require the vehicle to be claimed: vehiclePermissionActor
// (unlike setVehiclePermissions' path) never joins through permission_actor,
// so an unclaimed junk vehicle resolves and deletes exactly like a claimed
// one -- arguably the primary use case for this feature.
//
// storedRecoveryOnly deletes only a VehicleRecovery vehicle, and only while
// nobody on the owning account is online: a running game server keeps its own
// copy of an online player's recovery list and is not told about the delete.
// Unlike allowBlockedState, Travel and Vehicle Backup still refuse.
export async function deleteVehicleCompletely(db, vehicleId, { allowBlockedState = false, storedRecoveryOnly = false } = {}) {
  await requireCapability(await supportsVehicleDelete(db),
    "Vehicle deletion requires dune.vehicles, dune.vehicle_modules, dune.actors, and the dune.permission_actor_destroy(bigint)/delete_actors(bigint[]) functions.");
  if (storedRecoveryOnly) {
    await requireCapability(await supportsStoredVehicleDelete(db, { vehicleDelete: true }), STORED_VEHICLE_DELETE_REQUIREMENT);
  }
  // The owner-online rule needs recovered_vehicles and player_state. Without them the
  // check cannot run and a queued delete behaves as it did before #1134.
  const checkOwnerOnline = allowBlockedState && !storedRecoveryOnly
    && await supportsStoredVehicleDelete(db, { vehicleDelete: true });
  const target = intParam(vehicleId, "vehicle id", 1);
  return db.transaction(async (tx) => {
    await tx.query("set local search_path to dune, public");
    // Re-resolved inside the transaction, never trusted from a snapshot
    // taken when the confirm dialog opened or the delete was queued -- same
    // discipline deleteBaseCompletely applies to its actor enumeration.
    const actor = await vehiclePermissionActor(tx, target);
    const locked = await tx.query("select id from dune.actors where id = $1::bigint for update", [actor.actorId]);
    if (!locked.rowCount) throw new Error("That vehicle was not found.");
    let stored = null;
    if (storedRecoveryOnly) {
      // The actors row lock above blocks restore_recovered_vehicle, which updates
      // that row; `lock` blocks a login. See storedVehicleOwner.
      stored = await assertStoredVehicleDeletable(tx, actor.actorId, { lock: true });
    } else {
      const blockedState = await vehicleBlockedDeleteState(tx, actor.actorId);
      if (blockedState && !allowBlockedState) throw new Error(VEHICLE_BLOCKED_DELETE_MESSAGES[blockedState]);
      // A queued or map-down delete may find a vehicle that became Stored for
      // Recovery after it was queued. The running game server keeps an online
      // owner's recovery list and is not told about the delete, so the same
      // owner-offline rule as the stored override applies (#1134).
      if (checkOwnerOnline && blockedState === "VehicleRecovery") {
        await assertStoredVehicleDeletable(tx, actor.actorId, { lock: true });
      }
    }
    const modules = await tx.query(
      "select count(*)::int as n from dune.vehicle_modules where vehicle_id = $1::bigint", [target]);
    // permission_actor_destroy first: it is the only thing that clears
    // markers/player_markers, which are keyed on the claim actor id but not
    // FK-cascaded from actors. Its permission_actor/permission_actor_rank
    // deletes are redundant with the cascade that follows, but a DELETE
    // matching zero rows is a harmless no-op -- same as base deletion.
    await tx.query("select dune.permission_actor_destroy($1::bigint)", [actor.actorId]);
    // Cascades away vehicles, vehicle_modules, inventories, items,
    // backup_vehicles, and recovered_vehicles via their declared
    // ON DELETE CASCADE foreign keys, verified above.
    await tx.query("select dune.delete_actors($1::bigint[])", [[actor.actorId]]);
    return {
      ok: true,
      vehicleId: target,
      actorId: actor.actorId,
      map: actor.map,
      partitionId: actor.partitionId,
      deletedModuleCount: modules.rows[0].n,
      ...(stored ? { storedOwner: stored.ownerName, storedAt: stored.storedAt, storedReason: stored.reason } : {})
    };
  });
}

const BASE_SORT_COLUMNS = {
  base_id: { order: ["id"] },
  name: { order: ["lower(coalesce(name, ''))"] },
  base_type: { order: ["lower(coalesce(base_type, ''))"] },
  owner_name: { order: ["lower(coalesce(owner_name, ''))"], owner: true },
  shared_with: { order: ["shared_count"], shared: true },
  map: { order: ["lower(coalesce(map, ''))"] },
  coordinates: { order: ["x", "y", "z"] },
  piece_count: { order: ["piece_count"], pieces: true },
  placeable_count: { order: ["placeable_count"], placeables: true }
};

const BASE_TYPE_SQL = `case
  when lower(coalesce(a.class, '')) like '%totemsmall%' then 'Sub-Fief'
  when lower(coalesce(a.class, '')) like '%totem%' then 'Advanced Sub-Fief'
  else 'Unknown'
end`;

const BASE_NAME_SQL = `case
  when nullif(btrim(pa.actor_name), '') is not null
    and lower(btrim(pa.actor_name)) <> 'none'
    and btrim(pa.actor_name) not like '##%'
  then btrim(pa.actor_name)
  when lower(coalesce(a.class, '')) like '%totemsmall%' then 'Totem_Small_Patent'
  when lower(coalesce(a.class, '')) like '%totem%' then 'Totem_Patent'
  else 'Unnamed Base'
end`;

const LAND_CLAIM_MAX_VERTICAL_LEVEL = 5;
const LAND_CLAIM_MAX_COORDINATE = 128;
const LAND_CLAIM_MAX_ADDITIONS = 100;

async function supportsLandClaimEditor(db) {
  for (const table of ["buildings", "building_instances", "actor_fgl_entities", "actors", "totems", "landclaim_segments"]) {
    if (!(await tableExists(db, table))) return false;
  }
  const [totemColumns, segmentColumns] = await Promise.all([
    columnsFor(db, "totems"),
    columnsFor(db, "landclaim_segments")
  ]);
  return ["id", "landclaim_vertical_level", "landclaim_original_global_yaw_rotation"].every((column) => totemColumns.has(column))
    && ["totem_id", "grid_location_x", "grid_location_y"].every((column) => segmentColumns.has(column));
}

async function resolveBaseTotem(db, baseId, { lock = false } = {}) {
  const target = intParam(baseId, "base id", 1);
  const result = await db.query(`
    select t.id::text as totem_id,
           coalesce(a.map, '') as map,
           coalesce(a.partition_id, 0)::int as partition_id,
           coalesce(t.landclaim_vertical_level, 0)::int as vertical_level,
           coalesce(t.landclaim_original_global_yaw_rotation, 0)::real as yaw
    from dune.buildings b
    join dune.building_instances bi on bi.building_id = b.id
    join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
    join dune.actors a on a.id = afe.actor_id
    join dune.totems t on t.id = a.id
    where b.id = $1
    order by bi.instance_id
    limit 1${lock ? "\n    for update of t" : ""}`, [target]);
  if (!result.rowCount) {
    const exists = await db.query("select 1 from dune.buildings where id = $1", [target]);
    if (exists.rowCount) throw new Error(`Base ${target} does not have a resolvable Sub-Fief totem.`);
    throw new Error(`Base ${target} was not found.`);
  }
  return { target, ...result.rows[0] };
}

async function landClaimState(db, baseId, options = {}) {
  const totem = await resolveBaseTotem(db, baseId, options);
  const segmentRows = await db.query(`
    select grid_location_x::int as x, grid_location_y::int as y, count(*)::int as row_count
    from dune.landclaim_segments
    where totem_id = $1::bigint
    group by grid_location_x, grid_location_y
    order by grid_location_y, grid_location_x`, [totem.totem_id]);
  const segments = segmentRows.rows.map((row) => ({
    x: Number(row.x),
    y: Number(row.y),
    rowCount: Number(row.row_count)
  }));
  return {
    baseId: totem.target,
    totemId: totem.totem_id,
    map: String(totem.map || ""),
    partitionId: Number(totem.partition_id || 0),
    yaw: Number(totem.yaw || 0),
    verticalLevel: Number(totem.vertical_level || 0),
    maxVerticalLevel: LAND_CLAIM_MAX_VERTICAL_LEVEL,
    segments,
    segmentCount: segments.reduce((total, segment) => total + segment.rowCount, 0),
    duplicateCoordinates: segments.filter((segment) => segment.rowCount > 1).length
  };
}

export async function getBaseLandClaim(db, baseId) {
  await requireCapability(await supportsLandClaimEditor(db),
    "Land Claim Editor requires dune.buildings, building_instances, actor_fgl_entities, actors, totems, and landclaim_segments.");
  return landClaimState(db, baseId);
}

function normalizeLandClaimAdditions(value) {
  if (!Array.isArray(value)) throw new Error("Land claim segments must be an array.");
  if (value.length > LAND_CLAIM_MAX_ADDITIONS) throw new Error(`Add no more than ${LAND_CLAIM_MAX_ADDITIONS} land claim segments at once.`);
  const unique = new Map();
  for (const entry of value) {
    const x = Number(entry?.x);
    const y = Number(entry?.y);
    if (!Number.isInteger(x) || !Number.isInteger(y)
      || Math.abs(x) > LAND_CLAIM_MAX_COORDINATE || Math.abs(y) > LAND_CLAIM_MAX_COORDINATE) {
      throw new Error(`Land claim coordinates must be whole numbers between -${LAND_CLAIM_MAX_COORDINATE} and ${LAND_CLAIM_MAX_COORDINATE}.`);
    }
    if (x === 0 && y === 0) throw new Error("The Sub-Fief already occupies grid coordinate 0, 0.");
    const key = `${x},${y}`;
    if (unique.has(key)) throw new Error(`Land claim coordinate ${key} was supplied more than once.`);
    unique.set(key, { x, y });
  }
  return [...unique.values()];
}

function reachableLandClaimCells(cells) {
  const reachable = new Set(["0,0"]);
  const queue = [[0, 0]];
  while (queue.length) {
    const [x, y] = queue.shift();
    for (const [nextX, nextY] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      const key = `${nextX},${nextY}`;
      if (cells.has(key) && !reachable.has(key)) {
        reachable.add(key);
        queue.push([nextX, nextY]);
      }
    }
  }
  return reachable;
}

export async function updateBaseLandClaim(db, baseId, { addSegments = [], verticalLevel } = {}) {
  await requireCapability(await supportsLandClaimEditor(db),
    "Land Claim Editor requires dune.buildings, building_instances, actor_fgl_entities, actors, totems, and landclaim_segments.");
  const target = intParam(baseId, "base id", 1);
  const additions = normalizeLandClaimAdditions(addSegments);
  const hasVerticalLevel = verticalLevel !== undefined && verticalLevel !== null;
  const normalizedVerticalLevel = hasVerticalLevel ? Number(verticalLevel) : null;
  if (hasVerticalLevel && (!Number.isInteger(normalizedVerticalLevel)
    || normalizedVerticalLevel < 0 || normalizedVerticalLevel > LAND_CLAIM_MAX_VERTICAL_LEVEL)) {
    throw new Error(`Vertical land claim level must be between 0 and ${LAND_CLAIM_MAX_VERTICAL_LEVEL}.`);
  }
  if (!additions.length && !hasVerticalLevel) throw new Error("No land claim changes were requested.");

  return db.transaction(async (tx) => {
    const current = await landClaimState(tx, target, { lock: true });
    if (current.duplicateCoordinates) {
      throw new Error("This land claim contains duplicate database rows. Repair those duplicates before using the editor.");
    }
    if (hasVerticalLevel && normalizedVerticalLevel < current.verticalLevel) {
      throw new Error("Land Claim Editor is expansion-only and cannot lower the existing vertical level.");
    }
    if (!additions.length && (!hasVerticalLevel || normalizedVerticalLevel === current.verticalLevel)) {
      throw new Error("The requested land claim already matches the database. No changes were made.");
    }
    const occupied = new Set(["0,0", ...current.segments.map((segment) => `${segment.x},${segment.y}`)]);
    for (const segment of additions) {
      const key = `${segment.x},${segment.y}`;
      if (occupied.has(key)) throw new Error(`Land claim coordinate ${key} is already occupied.`);
      occupied.add(key);
    }
    const reachable = reachableLandClaimCells(occupied);
    const disconnected = additions.find((segment) => !reachable.has(`${segment.x},${segment.y}`));
    if (disconnected) {
      throw new Error(`Land claim coordinate ${disconnected.x},${disconnected.y} is disconnected. New segments must connect edge-to-edge to the Sub-Fief or its existing claim.`);
    }
    if (additions.length) {
      await tx.query(`
        insert into dune.landclaim_segments (totem_id, grid_location_x, grid_location_y)
        select $1::bigint, x, y
        from unnest($2::bigint[], $3::bigint[]) as requested(x, y)`, [
        current.totemId,
        additions.map((segment) => segment.x),
        additions.map((segment) => segment.y)
      ]);
    }
    if (hasVerticalLevel && normalizedVerticalLevel !== current.verticalLevel) {
      await tx.query("update dune.totems set landclaim_vertical_level = $2 where id = $1::bigint", [current.totemId, normalizedVerticalLevel]);
    }
    const updated = await landClaimState(tx, target);
    return {
      ok: true,
      added: additions.length,
      verticalChanged: hasVerticalLevel && normalizedVerticalLevel !== current.verticalLevel,
      ...updated
    };
  });
}

export async function listBases(db, { q = "", page = 0, pageSize = 50, sortColumn = "name", sortDirection = "asc", includeGenerators = true, playerId = "", access = "all" } = {}) {
  const requiredTables = ["buildings", "building_instances", "actor_fgl_entities", "actors",
    ...(playerId ? ["permission_actor", "permission_actor_rank", "player_state"] : [])];
  // One round-trip each and none of them depends on another, so probe them
  // together rather than five times in series before any real work starts.
  const [required, hasWorldPartition, hasBaseBackups] = await Promise.all([
    Promise.all(requiredTables.map((table) => tableExists(db, table))),
    tableExists(db, "world_partition"),
    tableExists(db, "base_backup_linked_actors")
  ]);
  if (required.some((exists) => !exists)) {
    return { ...unsupported("bases", requiredTables.map((t) => `dune.${t}`)), totalCount: 0, totalBases: 0, totalOwned: 0, totalShared: 0, totalPieces: 0, totalPlaceables: 0 };
  }
  const player = playerId ? await resolvePlayerMutationTarget(db, playerId) : null;
  // The base-backup tool ("pick up base") does not move or delete any of a
  // base's rows -- it only deletes permission_actor/permission_actor_rank
  // (unclaiming it) and registers its actor ids in base_backup_linked_actors
  // so it can be redeployed later. Left un-filtered, a picked-up base still
  // has every buildings/building_instances/placeables row intact and would
  // show up here as an ordinary, ownerless base. Both signals are required
  // -- unclaimed AND backup-linked -- rather than either alone: "unclaimed"
  // by itself would also hide a base that legitimately has no owner for some
  // other reason, and "backup-linked" by itself would hide a base again once
  // redeployed if the game doesn't clean up old linked-actor rows on redeploy
  // (unconfirmed either way). A base satisfying both is unambiguous.
  const backupExclusion = hasBaseBackups
    ? "and not (pa.actor_id is null and exists (select 1 from dune.base_backup_linked_actors bbla where bbla.actor_id = a.id))"
    : "";
  // Player -> Bases uses the permission actor as its source of truth. Rank 1
  // is ownership; every other assigned rank is shared access. Filtering here
  // keeps the paged rows and aggregate totals on exactly the same scope and
  // avoids trusting a character name, which is neither stable nor unique.
  // The co-owner NOT EXISTS is defensive: permission_actor_rank is unique on (actor, player), so a
  // player cannot hold rank 1 and 2 on one actor today; it keeps co-owner exclusive of owner if that changes.
  const playerScope = player
    ? `and exists (select 1 from dune.permission_actor_rank viewer_par where viewer_par.permission_actor_id = a.id and viewer_par.player_id = $1${access === "owner" ? " and viewer_par.rank = 1" : access === "coowner" ? " and viewer_par.rank = 2" : ""})${access === "coowner" ? " and not exists (select 1 from dune.permission_actor_rank owner_par where owner_par.permission_actor_id = a.id and owner_par.player_id = $1 and owner_par.rank = 1)" : ""}`
    : "";
  // What counts as a base, defined once. The paged query (`matched`) and the
  // totals query (`valid_claims`) run in separate round trips but must agree
  // exactly on the candidate set -- if they diverge, total_bases/total_pieces/
  // total_placeables silently stop describing the rows actually being listed.
  // Emitting both from here makes that divergence unrepresentable rather than
  // merely tested for. `extraJoin` is the one sanctioned variation: `matched`
  // needs the owner LATERAL joined before its group-by when searching or
  // sorting by owner, and that join cannot affect which rows qualify (it is a
  // LEFT JOIN LATERAL ... ON TRUE returning at most one row).
  const baseCandidateSource = (extraJoin = "") => `
        from dune.buildings b
        join dune.building_instances bi on bi.building_id = b.id
        join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
        join dune.actors a on a.id = afe.actor_id
        left join dune.permission_actor pa on pa.actor_id = a.id
        ${extraJoin}
        where a.transform is not null
        ${playerScope}
        ${backupExclusion}`;
  // A base's own a.map is the game's map name ("HaggaBasin"), which cannot tell
  // two instances of it apart. world_partition resolves the partition to the
  // name the rest of the console uses ("Survival_1") plus its dimension --
  // together, the identity of one running instance. Optional table: without it
  // the fields come back empty rather than the query failing.
  const partitionSelect = hasWorldPartition
    ? "coalesce(wp.map, '') as partition_map, coalesce(wp.dimension_index, 0) as dimension_index,"
    : "'' as partition_map, 0 as dimension_index,";
  const partitionJoin = hasWorldPartition
    ? "left join dune.world_partition wp on wp.partition_id = p.partition_id"
    : "";
  // The Player -> Bases tab is intentionally unpaginated: one player's
  // permission roster is small and splitting it into 50-row pages adds more UI
  // than value. Keep the normal admin list capped at 200, while allowing the
  // player-scoped endpoint to fetch its complete practical set in one request.
  const safePageSize = intParam(pageSize, "pageSize", 1, player ? 5000 : 200);
  const safePage = intParam(page, "page", 0);
  const offset = safePage * safePageSize;
  const safeSortColumn = Object.hasOwn(BASE_SORT_COLUMNS, sortColumn) ? sortColumn : "name";
  const safeSortDirection = String(sortDirection).toLowerCase() === "desc" ? "desc" : "asc";
  const sortSpec = BASE_SORT_COLUMNS[safeSortColumn];

  // Owner resolution (rank 1 only) is a per-base correlated LATERAL —
  // expensive at scale. When searching, the `having` clause needs it to filter on, so it
  // must run inside `matched` (before pagination) for every candidate base. When not
  // searching, defer it to the final SELECT so it only runs for the page being displayed.
  const searching = Boolean(q);
  const resolveOwnerBeforePaging = searching || sortSpec.owner;
  const values = player ? [player.controllerId] : [];
  let having = "";
  if (searching) {
    const query = String(q).trim();
    values.push(`%${query}%`);
    const fuzzySearchParameter = values.length;
    const exactBaseId = /^\d+$/.test(query) ? Number(query) : null;
    let exactIdCondition = "";
    if (Number.isSafeInteger(exactBaseId) && exactBaseId > 0) {
      values.push(exactBaseId);
      exactIdCondition = ` or min(b.id) = $${values.length}`;
    }
    having = `having (${BASE_NAME_SQL}) ilike $${fuzzySearchParameter} or (${BASE_TYPE_SQL}) ilike $${fuzzySearchParameter} or coalesce(owner.character_name, '') ilike $${fuzzySearchParameter}${exactIdCondition}`;
  }
  values.push(safePageSize, offset);
  const limitParamIndex = values.length - 1;
  const offsetParamIndex = values.length;

  const matchedOwnerSelect = resolveOwnerBeforePaging ? "coalesce(owner.character_name, '') as owner_name,\n               " : "";
  const permissionIdentity = await permissionRosterIdentitySql(db);
  const ownerJoin = (actor) => `
        left join lateral (
          select ${permissionIdentity.name} as character_name
          from dune.permission_actor_rank par
          ${permissionIdentity.joins}
          where par.permission_actor_id = ${actor}
            and par.rank = ${PERMISSION_OWNER_RANK}
          order by par.rank asc, character_name asc, par.player_id asc
          limit 1
        ) owner on true`;
  const matchedOwnerJoin = resolveOwnerBeforePaging ? ownerJoin("a.id") : "";
  const matchedGroupByOwner = resolveOwnerBeforePaging ? "owner.character_name, " : "";

  const finalOwnerSelect = resolveOwnerBeforePaging ? "p.owner_name," : "coalesce(owner.character_name, '') as owner_name,";
  const viewerRankSelect = player
    ? `(select min(viewer_par.rank)::int from dune.permission_actor_rank viewer_par where viewer_par.permission_actor_id = p.actor_id and viewer_par.player_id = $1) as viewer_rank,`
    : "null::int as viewer_rank,";
  const finalOwnerJoin = resolveOwnerBeforePaging ? "" : ownerJoin("p.actor_id");
  const matchedSortSelect = [
    "((a.transform).location).x as x",
    "((a.transform).location).y as y",
    "((a.transform).location).z as z",
    sortSpec.pieces ? "(select count(*) from dune.building_instances count_bi join dune.actor_fgl_entities count_afe on count_afe.entity_id = count_bi.owner_entity_id where count_afe.actor_id = a.id)::int as piece_count" : "",
    sortSpec.placeables ? "(select count(distinct count_pl.id) from dune.placeables count_pl join dune.actor_fgl_entities count_afe on count_afe.entity_id = count_pl.owner_entity_id where count_afe.actor_id = a.id)::int as placeable_count" : "",
    sortSpec.shared ? "(select count(*) from dune.permission_actor_rank count_par where count_par.permission_actor_id = a.id and count_par.rank <> 1)::int as shared_count" : ""
  ].filter(Boolean).join(",\n               ");
  const pagedOrder = [...sortSpec.order, ...(sortSpec.order.includes("id") ? [] : ["id"])].map((column) => `${column} ${safeSortDirection}`).join(", ");
  const finalPieceCount = sortSpec.pieces ? "p.piece_count" : "(select count(*) from dune.building_instances bi join dune.actor_fgl_entities piece_afe on piece_afe.entity_id = bi.owner_entity_id where piece_afe.actor_id = p.actor_id)::int";
  const finalPlaceableCount = sortSpec.placeables ? "p.placeable_count" : "(select count(distinct pl.id) from dune.placeables pl join dune.actor_fgl_entities placeable_afe on placeable_afe.entity_id = pl.owner_entity_id where placeable_afe.actor_id = p.actor_id)::int";

  try {
    const result = await db.query(`
      with matched as (
        -- Recovery/staking can split one claimed base across several buildings rows.
        -- The claim actor is the stable logical base; retain the oldest member id for URLs.
        select min(b.id) as id,
               a.id as actor_id,
               max(bi.owner_entity_id) as owner_entity_id,
               ${BASE_NAME_SQL} as name,
               ${BASE_TYPE_SQL} as base_type,
               ${matchedOwnerSelect}coalesce(a.map, '') as map,
               coalesce(a.partition_id, 0) as partition_id,
               a.transform,
               ${matchedSortSelect}
        ${baseCandidateSource(matchedOwnerJoin)}
        group by a.id, a.class, pa.actor_name, ${matchedGroupByOwner}a.map, a.partition_id, a.transform
        ${having}
      ),
      paged as (
        select *,
               count(*) over() as total_count,
               row_number() over (order by ${pagedOrder}) as sort_position
        from matched
        order by ${pagedOrder}
        limit $${limitParamIndex} offset $${offsetParamIndex}
      )
      select p.id::text as base_id,
             p.name,
             p.base_type,
             ${finalOwnerSelect}
             ${viewerRankSelect}
             p.map,
             p.partition_id,
             ${partitionSelect}
             p.x,
             p.y,
             p.z,
             p.total_count,
             ${finalPieceCount} as piece_count,
             ${finalPlaceableCount} as placeable_count,
             coalesce(shared.entries, '[]'::jsonb) as shared_with
      from paged p
      ${partitionJoin}
      ${finalOwnerJoin}
      left join lateral (
        select jsonb_agg(jsonb_build_object('name', coalesce(nullif(${permissionIdentity.name}, ''), 'Unknown player ' || par.player_id::text), 'rank', par.rank) order by par.rank asc, ${permissionIdentity.name} asc, par.player_id asc) as entries
        from dune.permission_actor_rank par
        ${permissionIdentity.joins}
        where par.permission_actor_id = p.actor_id
          and par.rank <> 1
      ) shared on true
      order by p.sort_position`, values);

    const totalsResult = await db.query(`
      with valid_claims as (
        select distinct a.id as actor_id,
               ${player ? `(select min(viewer_par.rank)::int from dune.permission_actor_rank viewer_par where viewer_par.permission_actor_id = a.id and viewer_par.player_id = $1) as viewer_rank` : "null::int as viewer_rank"}
        ${baseCandidateSource()}
      )
      select (select count(*) from valid_claims)::int as total_bases,
             (select count(*) from valid_claims where viewer_rank = 1)::int as total_owned,
             (select count(*) from valid_claims where viewer_rank is not null and viewer_rank <> 1)::int as total_shared,
             (select count(*) from dune.building_instances bi join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id join valid_claims vc on vc.actor_id = afe.actor_id)::int as total_pieces,
             (select count(distinct pl.id) from dune.placeables pl join dune.actor_fgl_entities afe on afe.entity_id = pl.owner_entity_id join valid_claims vc on vc.actor_id = afe.actor_id)::int as total_placeables`, player ? [player.controllerId] : []);

    // Callers that already resolve generator fuel themselves (the Discord
    // player portal) opt out so the CTE does not run twice per request.
    let generatorDataAvailable = false;
    let fuelByBase = new Map();
    if (includeGenerators) {
      try {
        fuelByBase = await portalGeneratorFuel(db, result.rows.map((row) => row.base_id));
        generatorDataAvailable = true;
      } catch (error) {
        // Keep the base list usable, but do not misrepresent a failed query as
        // proof that every base has no generators.
        console.warn(`Base generator data unavailable: ${error?.message || "Unexpected error."}`);
      }
    }

    // Probed here rather than per row so the panel can disable Refill outright
    // instead of failing on click. These three don't depend on each other, so
    // they run concurrently rather than as three sequential round-trip chains
    // on this hot list/search/sort/page endpoint.
    //
    // basePermissions: probed the same way and for the same reason as
    // generatorRefill -- without the shipped permission procedures the panel
    // hides the editor rather than offering a control that fails on save.
    //
    // waterRefill: gated on supportsWaterRefill rather than
    // supportsGeneratorRefill: water refill needs none of the item-insert
    // columns the generator capability check requires, so reusing that check
    // would wrongly hide Refill Water on a schema that has everything water
    // actually needs.
    const [generatorRefill, basePermissions, waterRefill, baseDelete, baseChildAccess] = await Promise.all([
      supportsGeneratorRefill(db).catch(() => false),
      supportsBasePermissionEditing(db).catch(() => false),
      supportsWaterRefill(db).catch(() => false),
      supportsBaseDelete(db).catch(() => false),
      baseChildAccessSupported(db).catch(() => false)
    ]);
    // Without world_partition the console cannot tell a running map from a
    // stopped one, so the panel hides the queue entirely and refills/deletes
    // stay immediate. Each check reuses the flag just computed above instead
    // of re-deriving it, and all run concurrently for the same reason as above.
    const [generatorRefillQueue, waterRefillQueue, baseDeleteQueue, baseChildAccessQueue] = await Promise.all([
      generatorRefill ? supportsGeneratorRefillQueue(db, { generatorRefill }).catch(() => false) : Promise.resolve(false),
      waterRefill ? supportsWaterRefillQueue(db, { waterRefill }).catch(() => false) : Promise.resolve(false),
      baseDelete ? supportsBaseDeleteQueue(db, { baseDelete }).catch(() => false) : Promise.resolve(false),
      baseChildAccess ? supportsBaseChildAccessQueue(db, { baseChildAccess }).catch(() => false) : Promise.resolve(false)
    ]);

    return {
      capabilities: { bases: true, generatorRefill, generatorRefillQueue, basePermissions, waterRefill, waterRefillQueue, baseDelete, baseDeleteQueue, baseChildAccess, baseChildAccessQueue },
      totalCount: result.rows[0] ? Number(result.rows[0].total_count) : 0,
      totalBases: totalsResult.rows[0] ? Number(totalsResult.rows[0].total_bases) : 0,
      totalOwned: totalsResult.rows[0] ? Number(totalsResult.rows[0].total_owned || 0) : 0,
      totalShared: totalsResult.rows[0] ? Number(totalsResult.rows[0].total_shared || 0) : 0,
      totalPieces: totalsResult.rows[0] ? Number(totalsResult.rows[0].total_pieces) : 0,
      totalPlaceables: totalsResult.rows[0] ? Number(totalsResult.rows[0].total_placeables) : 0,
      rows: result.rows.map(({ total_count, sort_position, viewer_rank, ...row }) => ({
        ...row,
        ...(player ? { relationship: permissionRankLabel(Number(viewer_rank)) } : {}),
        partition_id: Number(row.partition_id || 0),
        partitionMap: String(row.partition_map || ""),
        dimensionIndex: Number(row.dimension_index || 0),
        x: Number(row.x),
        y: Number(row.y),
        z: Number(row.z),
        piece_count: Number(row.piece_count),
        placeable_count: Number(row.placeable_count),
        shared_with: (Array.isArray(row.shared_with) ? row.shared_with : []).map((entry) => ({
          name: entry.name,
          rank: entry.rank,
          label: permissionRankLabel(entry.rank)
        })),
        generatorDataAvailable,
        generatorCount: fuelByBase.get(String(row.base_id))?.generatorCount || 0,
        windtrapCount: fuelByBase.get(String(row.base_id))?.windtrapCount || 0,
        fuelCells: fuelByBase.get(String(row.base_id))?.fuelCells || 0,
        generatorRuntimeSeconds: fuelByBase.get(String(row.base_id))?.runtimeSeconds || 0,
        generatorUptimeMultiplier: fuelByBase.get(String(row.base_id))?.uptimeMultiplier || 1,
        generatorUptimeEventLabel: fuelByBase.get(String(row.base_id))?.uptimeEventLabel || "",
        generatorUptimeEventEndsAt: fuelByBase.get(String(row.base_id))?.uptimeEventEndsAt || "",
        generatorUnstockedCount: fuelByBase.get(String(row.base_id))?.unstockedCount || 0,
        generatorAllUnstocked: fuelByBase.get(String(row.base_id))?.allGeneratorsUnstocked || false,
        generators: fuelByBase.get(String(row.base_id))?.generators || []
      }))
    };
  } catch (error) {
    return { capabilities: { bases: false, generatorRefill: false }, rows: [], totalCount: 0, totalBases: 0, totalOwned: 0, totalShared: 0, totalPieces: 0, totalPlaceables: 0, reason: `Base list query is unsupported by this schema: ${error.message}` };
  }
}

function quaternionYawDegrees(qz, qw) {
  return (2 * Math.atan2(Number(qz) || 0, Number(qw) || 0)) * (180 / Math.PI);
}

// Gates base deletion the same way supportsBasePermissionEditing gates
// permission edits. This feature deliberately composes the game's shipped
// procedures instead of installing a replacement delete routine, so a server
// missing these tables/functions is simply unsupported.
async function supportsBaseDelete(db) {
  // Every relation the delete path names, LEFT JOINs included: permission_actor
  // via the in-transaction baseIsBackedUp guard, map_names via
  // basePermissionActor. A relation the path reads must fail as a clean
  // capability message, not as an aborted transaction after the FOR UPDATE.
  for (const table of ["buildings", "building_instances", "actor_fgl_entities", "placeables", "actors", "permission_actor", "map_names"]) {
    if (!(await tableExists(db, table))) return false;
  }
  return await functionExists(db, "dune.permission_actor_destroy(bigint)")
    && await functionExists(db, "dune.delete_actors(bigint[])");
}

// Mirrors supportsGeneratorRefillQueue: without dune.world_partition there is
// no way to tell a running map from a stopped one, so the panel hides the
// queue and deletes stay immediate rather than offering a control that
// silently risks a live server resurrecting the deleted rows.
export async function supportsBaseDeleteQueue(db, { baseDelete } = {}) {
  const supported = baseDelete !== undefined ? baseDelete : await supportsBaseDelete(db);
  if (!supported) return false;
  return tableExists(db, "world_partition");
}

// Every dune.actors row a full base delete must remove: the claim actor
// itself, every building's actor id (dune.buildings.id IS an actors.id, the
// same fact exportBaseAsBlueprint's piece query below relies on), and every
// placeable's actor id via its own owner_entity_id chain -- a separate FK
// path from building_instances', so it needs its own query. Deleting this
// full set is what lets the declared ON DELETE CASCADE foreign keys clean up
// buildings/building_instances/placeables/inventories/items on their own.
async function baseDeletionActorIds(db, baseId) {
  const actor = await basePermissionActor(db, baseId);
  const buildingRows = await db.query(`
    select distinct bi.building_id
    from dune.building_instances bi
    join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
    where afe.actor_id = $1::bigint`, [actor.actorId]);
  const placeableRows = await db.query(`
    select distinct p.id
    from dune.placeables p
    join dune.actor_fgl_entities afe on afe.entity_id = p.owner_entity_id
    where afe.actor_id = $1::bigint`, [actor.actorId]);
  const ids = new Set([
    actor.actorId,
    ...buildingRows.rows.map((row) => String(row.building_id)),
    ...placeableRows.rows.map((row) => String(row.id))
  ]);
  return {
    actor,
    actorIds: [...ids],
    buildingCount: buildingRows.rowCount,
    placeableCount: placeableRows.rowCount
  };
}

// Permanently deletes a base and everything on it. A destructive, irreversible
// operation, so every statement here must succeed together or not at all --
// db.transaction already rolls back on any thrown error (see db.js), so this
// is a straightforward wrap rather than new plumbing, made an explicit,
// tested guarantee here because unlike most callers of db.transaction, a
// partial failure of this one cannot be retried against player-recoverable
// state. The caller (server.js) is responsible for the mandatory pre-delete
// safety backup -- kept out of this file, which never shells out to the
// `dune` CLI the way runner.js's backupCreate does.
export async function deleteBaseCompletely(db, baseId) {
  await requireCapability(await supportsBaseDelete(db),
    "Base deletion requires dune.buildings, building_instances, actor_fgl_entities, placeables, actors, and the dune.permission_actor_destroy(bigint)/delete_actors(bigint[]) functions.");
  const target = intParam(baseId, "base id", 1);
  return db.transaction(async (tx) => {
    await tx.query("set local search_path to dune, public");
    // Re-enumerated inside the transaction, not reused from an earlier
    // read: never trust a snapshot from when the confirm dialog opened or
    // the delete was queued, the same discipline the refill queue already
    // applies to amounts.
    const { actor, actorIds, buildingCount, placeableCount } = await baseDeletionActorIds(tx, target);
    // Lock the claim actor row, not a maybe-empty child row -- same reasoning
    // as mutateBasePermissions: it is guaranteed to exist, and `for update`
    // over zero rows would serialize nothing. It serializes this delete against
    // another console write taking the same lock; it does NOT hold off the
    // game's own pickup path, which takes no lock on dune.actors. What keeps a
    // pickup out is that the queue only ever flushes with the map down.
    const locked = await tx.query("select id from dune.actors where id = $1::bigint for update", [actor.actorId]);
    if (!locked.rowCount) throw new Error("That base was not found.");
    // Re-checked here, not just at the route, for the same reason the actor ids
    // are re-enumerated above: a delete can sit queued for hours waiting for its
    // map to come down, and a player can pick the base up into a backup in the
    // meantime. The route's check proves nothing about the moment the delete
    // actually runs. A picked-up base still holds all of its data -- the backup
    // tool only unclaims it and registers its actor ids -- so deleting one here
    // destroys something the player expects to redeploy.
    if (await baseIsBackedUp(tx, target)) throw new Error(BASE_DELETE_BACKED_UP_MESSAGE);
    // permission_actor_destroy first: it is the only thing that clears
    // markers/player_markers, which are keyed on the claim actor id but not
    // FK-cascaded from actors (only from map_names). Its permission_actor/
    // permission_actor_rank deletes are redundant with the cascade that
    // follows, but a DELETE matching zero rows is a harmless no-op.
    await tx.query("select dune.permission_actor_destroy($1::bigint)", [actor.actorId]);
    // Cascades away buildings, building_instances, placeables, inventories,
    // and items via their declared ON DELETE CASCADE foreign keys.
    await tx.query("select dune.delete_actors($1::bigint[])", [actorIds]);
    return {
      ok: true,
      baseId: target,
      actorId: actor.actorId,
      map: actor.map,
      partitionId: actor.partitionId,
      deletedActorCount: actorIds.length,
      deletedBuildingCount: buildingCount,
      deletedPlaceableCount: placeableCount
    };
  });
}

export async function exportBaseAsBlueprint(db, id) {
  const baseId = intParam(id, "base id", 1);
  const requiredTables = ["buildings", "building_instances", "actor_fgl_entities", "actors"];
  for (const table of requiredTables) {
    await requireCapability(await tableExists(db, table), `Base export requires dune.${requiredTables.join(", dune.")}.`);
  }
  const baseRow = await db.query(`
    with target_claim as (
      select distinct a.id as actor_id
      from dune.buildings b
      join dune.building_instances requested_bi on requested_bi.building_id = b.id
      join dune.actor_fgl_entities requested_afe on requested_afe.entity_id = requested_bi.owner_entity_id
      join dune.actors a on a.id = requested_afe.actor_id
      where b.id = $1
    )
    select min(b.id)::text as base_id,
           ${BASE_NAME_SQL} as name,
           ${BASE_TYPE_SQL} as base_type,
           coalesce(owner.character_name, '') as owner_name,
           coalesce(a.map, '') as map,
           ((a.transform).location).x as x,
           ((a.transform).location).y as y,
           ((a.transform).location).z as z,
           max(bi.owner_entity_id) as owner_entity_id,
           a.id::text as actor_id
    from target_claim tc
    join dune.actors a on a.id = tc.actor_id
    join dune.actor_fgl_entities afe on afe.actor_id = a.id
    join dune.building_instances bi on bi.owner_entity_id = afe.entity_id
    join dune.buildings b on b.id = bi.building_id
    left join dune.permission_actor pa on pa.actor_id = a.id
    left join lateral (
      select ps.character_name
      from dune.permission_actor_rank par
      join dune.actors player_a on player_a.id = par.player_id
      join dune.player_state ps on ps.account_id = player_a.owner_account_id
      where par.permission_actor_id = a.id and par.rank = ${PERMISSION_OWNER_RANK}
      order by ps.character_name asc
      limit 1
    ) owner on true
    group by pa.actor_name, owner.character_name, a.id, a.class, a.map, a.transform`, [baseId]);
  if (!baseRow.rows.length) {
    // The query above inner-joins all the way to a resolved actor -- it can't
    // usefully left-join instead, since a blueprint needs real, resolved piece
    // data to export. So distinguishing "doesn't exist" from "exists but its
    // owner-entity link is broken" (building_instances.owner_entity_id is
    // nullable) takes a cheap follow-up existence check instead, the same
    // distinction basePermissionActor and baseMapLocation make for their
    // simpler single-row queries.
    const exists = await db.query("select 1 from dune.buildings where id = $1", [baseId]);
    if (exists.rows.length) throw new UnsupportedCapabilityError(`Base ${baseId} has no resolvable owner entity, so it cannot be exported.`);
    throw new UnsupportedCapabilityError(`Base ${baseId} was not found.`);
  }
  const base = baseRow.rows[0];
  const anchor = { x: Number(base.x), y: Number(base.y), z: Number(base.z) };

  // Blueprint import (blueprints.js) expects positions relative to a capture origin and a single
  // yaw-degree rotation for instances, not the live tables' absolute world coords + quaternion.
  // The anchor point is arbitrary (the base's own actor position) but consistent, so the exported
  // pieces stay correctly positioned relative to each other when re-placed anywhere in-game.
  // Rotation is captured yaw-only since every sampled live piece has qx=qy=0; pitch/roll on
  // tilted geometry, if any exists, is lost. Native Solido placeable transforms store that yaw
  // in their second rotation slot (ry), despite the live actor quaternion rotating around Z.
  const pieceRows = await db.query(`
    select bi.building_id, bi.instance_id, bi.building_type, bi.transform
    from dune.building_instances bi
    join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
    where afe.actor_id = $1
    order by bi.building_id, bi.instance_id`, [base.actor_id]);
  const seenInstanceIds = new Set();
  // instance_id is scoped to an internal buildings row. Combined claim exports can therefore
  // contain collisions; only remap when necessary so ordinary single-part exports stay stable.
  const remapInstanceIds = pieceRows.rows.some((row) => {
    const instanceId = Number(row.instance_id);
    if (!Number.isSafeInteger(instanceId) || instanceId < 0 || seenInstanceIds.has(instanceId)) return true;
    seenInstanceIds.add(instanceId);
    return false;
  });
  const instances = pieceRows.rows.map((row, index) => {
    const t = row.transform || [];
    return {
      instance_id: remapInstanceIds ? index : row.instance_id,
      building_type: row.building_type,
      x: (Number(t[0]) || 0) - anchor.x,
      y: (Number(t[1]) || 0) - anchor.y,
      z: (Number(t[2]) || 0) - anchor.z,
      rotation: quaternionYawDegrees(t[5], t[6])
    };
  });

  const placeableRows = (await tableExists(db, "placeables"))
    ? await db.query(`
        select p.id as placeable_id, p.building_type,
               ((a.transform).location).x as x,
               ((a.transform).location).y as y,
               ((a.transform).location).z as z,
               ((a.transform).rotation).z as qz,
               ((a.transform).rotation).w as qw
        from dune.placeables p
        join dune.actors a on a.id = p.id
        join dune.actor_fgl_entities afe on afe.entity_id = p.owner_entity_id
        where afe.actor_id = $1
          and a.transform is not null
          and lower(coalesce(p.building_type, '')) not in ('totem_small_placeable', 'totem_placeable')
        order by p.id`, [base.actor_id])
    : { rows: [] };
  // Keep the JS guard as a second boundary in case a future schema/query path
  // bypasses or changes the SQL predicate. A Solido blueprint must never carry
  // the live base's claim console: projecting it can create a second malformed
  // claim inside the destination fief.
  const placeables = placeableRows.rows.filter((row) => !isFiefClaimPlaceable(row.building_type)).map((row) => ({
    placeable_id: row.placeable_id,
    building_type: row.building_type,
    x: Number(row.x) - anchor.x,
    y: Number(row.y) - anchor.y,
    z: Number(row.z) - anchor.z,
    rx: 0,
    ry: quaternionYawDegrees(row.qz, row.qw),
    rz: 0
  }));

  return {
    base_id: base.base_id,
    name: base.name,
    base_type: base.base_type,
    owner_name: base.owner_name,
    map: base.map,
    x: anchor.x,
    y: anchor.y,
    z: anchor.z,
    piece_count: instances.length,
    placeable_count: placeables.length,
    instances,
    placeables
  };
}

// The Storage list and the live-map storage markers show the same containers as
// the Bases inventory tab: the keys of BASE_INVENTORY_TYPES.storage, so a new
// container is added in one place. Those keys are lower-cased, so both queries
// compare lower(p.building_type), as the base-inventory queries do; before this
// they compared the exact spelling. The two differ only for a row whose
// building_type is spelled with other letter case, and the Bases tab already
// lists such a row. The list is passed as one bound text array, not spliced
// into the SQL.
export function storageBuildingTypeKeys() {
  return Object.keys(BASE_INVENTORY_TYPES.storage.buildingTypes);
}

// Readable label for a container class (`SpiceSilo_Placeable` ->
// "Small Storage Container"); the raw class when the table has no label.
function storageTypeLabel(buildingType) {
  const raw = String(buildingType || "");
  return BASE_INVENTORY_TYPES.storage.buildingTypes[raw.toLowerCase()] || raw;
}

// listStorage's placeable/vehicle rows previously surfaced raw internal
// IDs (building_type like "SpiceSilo_Placeable", vehicle actor_class
// paths) as the only fallback label when a player hadn't custom-named
// their container -- the same class of bug already fixed for items
// (adminItemMetadata) and for player:storage/player:find embeds
// (resolveBuildingDisplayName), just not yet applied here. Reuses the
// existing, already-verified resolvers instead of inventing a third
// building/vehicle name mapping: resolveBuildingDisplayName() for
// placeables (admin-buildings.json, confirmed against dune.gaming.tools
// -- SpiceSilo_Placeable is "Small Storage Container", NOT "Sub-Fief";
// Totem_Small_Placeable is the real Sub-Fief Console) and
// portalVehicleDisplayName() for vehicles, since that function already
// matches on the raw actor_class blueprint path this query's a.class
// column actually contains (not the short admin-vehicles.json id, which
// adminVehicleMetadata() keys on and would never match here).
export async function listStorage(db) {
  const capabilities = {
    storage: false,
    storageGiveItem: false,
    storageFillItem: false
  };
  let rows = [];
  if (await tableExists(db, "placeables")) {
    const placeableResult = await db.query(`
      select p.id,
             coalesce(max(case when pa.actor_name not like '##%' and pa.actor_name <> 'None' then pa.actor_name end), '') as name,
             p.building_type as class,
             coalesce(a.map, '') as map,
             count(i.id)::int as item_count,
             coalesce(max(inv.max_item_count), 0)::int as max_item_count,
             coalesce(max(inv.max_item_volume), 0)::real as max_item_volume,
             coalesce(sum(coalesce(i.volume_override, 0)), 0)::real as current_volume,
             coalesce(max(owner_lat.character_name), '') as owner_name,
              'placeable' as type
      from dune.placeables p
      left join dune.actors a on a.id = p.id
      left join dune.permission_actor pa on pa.actor_id = p.id
      left join dune.inventories inv on inv.actor_id = p.id
      left join dune.items i on i.inventory_id = inv.id
      left join dune.actor_fgl_entities afe on afe.entity_id = p.owner_entity_id
      left join lateral (
        select ps2.character_name
        from dune.permission_actor_rank par2
        join dune.actors player_a2 on player_a2.id = par2.player_id
        join dune.player_state ps2 on ps2.account_id = player_a2.owner_account_id
        where par2.permission_actor_id = afe.actor_id and par2.rank = ${PERMISSION_OWNER_RANK}
        order by ps2.character_name asc
        limit 1
      ) owner_lat on true
      where lower(p.building_type) = any($1::text[])
        and p.is_hologram = false and p.owner_entity_id is not null and p.owner_entity_id != 0
      group by p.id, p.building_type, a.map
      order by p.id`, [storageBuildingTypeKeys()]);
    rows = placeableResult.rows;
    capabilities.storage = true;
    capabilities.storageGiveItem = await supportsStorageGiveItem(db);
  }
  if (await tableExists(db, "vehicles")) {
    // Vehicle ownership does NOT go through actor_fgl_entities /
    // permission_actor_rank the way placeable ownership does -- that
    // chain was copied from the placeable query above without
    // verifying it applies to vehicles, and confirmed live (2026-07-31,
    // a real spawned+owned Buggy) to return zero rows for a vehicle's
    // actor_id (actor_fgl_entities.entity_id never matches a vehicle).
    // The real, verified chain for vehicles is simpler: permission_actor_rank
    // links directly by permission_actor_id = the vehicle's own actor id
    // (no FGL entity hop), to player_id, whose dune.actors row carries
    // owner_account_id, which dune.player_state.account_id resolves to
    // a real character_name. Also confirmed live: a vehicle's own
    // storage inventory IS linked via dune.inventories.actor_id
    // (inventory_type = 0), the same as a placeable -- despite
    // dune.inventories.vehicle_module_id and dune.vehicle_module_inventories
    // existing in the schema, they were empty on every real vehicle
    // module tested, including one with a genuine BuggyInventory_5
    // module attached; whatever those columns are for, it isn't how
    // vehicle storage capacity is actually populated in practice, so
    // the join here intentionally does NOT go through vehicle_modules.
    const vehicleResult = await db.query(`
      select a.id,
             coalesce(max(case when pa.actor_name not like '##%' and pa.actor_name <> 'None' then pa.actor_name end), '') as name,
             coalesce(max(a.class), '') as class,
             coalesce(a.map, '') as map,
             count(i.id)::int as item_count,
             coalesce(max(inv.max_item_count), 0)::int as max_item_count,
             coalesce(max(inv.max_item_volume), 0)::real as max_item_volume,
             coalesce(sum(coalesce(i.volume_override, 0)), 0)::real as current_volume,
             coalesce(max(owner_lat.character_name), '') as owner_name,
             (select vm2.template_id from dune.vehicle_modules vm2 where vm2.vehicle_id = a.id and vm2.template_id ilike '%inventory%' limit 1) as inventory_module_id,
             'vehicle' as type
      from dune.actors a
      join dune.vehicles v on v.id = a.id
      left join dune.permission_actor pa on pa.actor_id = a.id
      left join dune.inventories inv on inv.actor_id = a.id
      left join dune.items i on i.inventory_id = inv.id
      left join lateral (
        select ps2.character_name
        from dune.permission_actor_rank par2
        join dune.actors player_a2 on player_a2.id = par2.player_id
        join dune.player_state ps2 on ps2.account_id = player_a2.owner_account_id
        where par2.permission_actor_id = a.id and par2.rank = ${PERMISSION_OWNER_RANK}
        order by ps2.character_name asc
        limit 1
      ) owner_lat on true
      where a.id is not null
      group by a.id, a.map
      order by a.id`);
    rows = [...rows, ...vehicleResult.rows];
    capabilities.storage = true;
  }
  capabilities.storageFillItem = await supportsStorageFillItem(db);
  rows = rows.map((row) => {
    if (row.type !== "vehicle") {
      // A container without a custom name shows its readable type, not an empty cell.
      return { ...row, name: row.name || storageTypeLabel(row.class), class_name: resolveBuildingDisplayName(row.class) };
    }
    // Per explicit operator direction: a vehicle's storage row must
    // show the real name of its attached inventory MODULE (e.g. "Buggy
    // Storage Mk5" for BuggyInventory_5), not just the vehicle type
    // ("Buggy") -- because capacity, and indeed whether storage is
    // usable at all, depends entirely on which module tier is welded
    // on. Confirmed live 2026-07-31: BuggyInventory_5 already has a
    // real, verified name in admin-items.json (the same catalog
    // adminItemMetadata() already serves elsewhere), matching the
    // in-game module name exactly. Falls back to the vehicle type name
    // only if no inventory-pattern module is attached (shouldn't
    // normally happen for a row that has real max_item_count > 0, but
    // keeps this honest rather than showing an empty/wrong name).
    const { inventory_module_id: moduleId, ...vehicleRow } = row;
    const moduleName = moduleId ? adminItemMetadata().get(moduleId)?.name : null;
    return { ...vehicleRow, class_name: moduleName || portalVehicleDisplayName(row.class) };
  });
  return { capabilities, rows };
}

// Storage containers the given player OWNS (permission rank 1), for the
// console's `player` tier (#1276). Not a filter over listStorage: that query
// joins every permission rank, so a shared container would carry another
// player's name. Here the only rank row joined is the caller's own rank-1 row,
// which is also the ownership test, and owner_name is therefore always the
// caller. `controllerId` is the linked character's player controller id.
export async function listOwnedStorage(db, controllerId) {
  const requiredTables = ["placeables", "actors", "permission_actor", "permission_actor_rank", "inventories", "items", "actor_fgl_entities", "player_state"];
  const present = await Promise.all(requiredTables.map((table) => tableExists(db, table)));
  if (present.some((exists) => !exists)) return unsupported("storage", requiredTables.map((t) => `dune.${t}`));
  const owner = intParam(controllerId, "player controller id", 1);
  const result = await db.query(`
    select p.id,
           coalesce(max(case when pa.actor_name not like '##%' and pa.actor_name <> 'None' then pa.actor_name end), '') as name,
           p.building_type as class,
           coalesce(a.map, '') as map,
           count(distinct i.id)::int as item_count,
           coalesce(max(ps.character_name), '') as owner_name
    from dune.placeables p
    left join dune.actors a on a.id = p.id
    left join dune.permission_actor pa on pa.actor_id = p.id
    left join dune.inventories inv on inv.actor_id = p.id
    left join dune.items i on i.inventory_id = inv.id
    join dune.actor_fgl_entities afe on afe.entity_id = p.owner_entity_id
    join dune.permission_actor_rank par on par.permission_actor_id = afe.actor_id
      and par.player_id = $1 and par.rank = ${PERMISSION_OWNER_RANK}
    left join dune.actors player_a on player_a.id = par.player_id
    left join dune.player_state ps on ps.account_id = player_a.owner_account_id
    where lower(p.building_type) = any($2::text[])
      and p.is_hologram = false and p.owner_entity_id is not null and p.owner_entity_id != 0
    group by p.id, p.building_type, a.map
    order by p.id`, [owner, storageBuildingTypeKeys()]);
  return { capabilities: { storage: true, storageGiveItem: false }, rows: result.rows };
}

export async function storageItems(db, id) {
  if (!(await tableExists(db, "items")) || !(await tableExists(db, "inventories"))) return unsupported("storage-items", ["dune.items", "dune.inventories"]);

  const inv = await db.query(`
    select id, max_item_count, max_item_volume
    from dune.inventories
    where actor_id = $1
    order by id limit 1`, [intParam(id, "storage id", 1)]);

  const invId = inv.rows[0]?.id;
  if (!invId) return { capabilities: { storageItems: false }, rows: [], reason: "No inventory found for the selected storage" };
  const maxSlots = Number(inv.rows[0]?.max_item_count) || 0;
  const maxVolume = Number(inv.rows[0]?.max_item_volume) || 0;

  const result = await db.query(`
    select i.id,
           i.template_id,
           i.stack_size,
           i.quality_level,
           i.position_index,
           i.inventory_id,
           coalesce((i.stats->'FItemStackAndDurabilityStats'->1->>'CurrentDurability'), null) as current_durability,
           coalesce(
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'MaxDurability')::numeric, 0),
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'DecayedMaxDurability')::numeric, 0),
             null
           ) as max_durability,
           i.stats
    from dune.items i
    where i.inventory_id = $1
    order by i.position_index, i.id`, [invId]);

  return { capabilities: { storageItems: true }, rows: result.rows, maxSlots, maxVolume };
}

export async function storageCapabilities(db) {
  return {
    storageGiveItem: await supportsStorageGiveItem(db),
    storageFillItem: await supportsStorageFillItem(db)
  };
}

export async function exportRows(db, query) {
  const result = await runSql(db, query, false);
  return JSON.stringify(result, null, 2);
}

export async function addCurrency(db, id, { currencyId = 0, amount }) {
  await requireCapability(await supportsCurrencyMutation(db), "Currency mutation requires dune.player_virtual_currency_balances plus the game's currency adjustment function.");
  const delta = intParam(amount, "currency amount", -1000000000000, 1000000000000);
  if (delta === 0) throw new Error("Currency amount cannot be zero");
  const currency = await resolveCurrency(db, currencyId);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    if (currency.mode === "enum") {
      await tx.query("select dune.adjust_player_virtual_currency_balance($1::bigint, $2::dune.virtualwallettype, $3::bigint)", [player.controllerId, currency.dbValue, delta]);
    } else {
      await tx.query("select dune.adjust_player_virtual_currency_balance($1::bigint, $2::smallint, $3::bigint)", [player.controllerId, currency.dbValue, delta]);
    }
    const balance = await tx.query(`
      select currency_id, balance
      from dune.player_virtual_currency_balances
      where player_controller_id = $1 and currency_id = $2`, [player.controllerId, currency.dbValue]);
    return {
      ok: true,
      player,
      currencyId: currency.id,
      amount: delta,
      balance: balance.rows[0] || null,
      message: playerOnline(player)
        ? `${currency.label} was updated in the database. The player may need to relog before the new balance appears in-game.`
        : `${currency.label} was updated in the database and will be loaded when the player next joins.`
    };
  });
}

async function restoreEarnedFactionProgression(db, player, factionId, journeyTagsData = {}) {
  const empty = { tagsAdded: [], tierBefore: null, tierAfter: null };
  if (factionId !== 1 && factionId !== 2) return empty;
  const progressionSchema = await journeyIdentitySchema(db);
  if (!progressionSchema) return empty;
  const factionName = factionId === 1 ? "Atreides" : "Harkonnen";
  const tagIdColumn = quoteIdentifier(progressionSchema.tagIdColumn);
  const journeyIdColumn = quoteIdentifier(progressionSchema.journeyIdColumn);
  const tagIdentityId = playerJourneyIdentity(player, progressionSchema.tagIdColumn);
  const journeyIdentityId = playerJourneyIdentity(player, progressionSchema.journeyIdColumn);
  const tags = await db.query(`select tag from dune.player_tags where ${tagIdColumn} = $1`, [tagIdentityId]);
  const existingTags = tags.rows.map((row) => String(row.tag || ""));
  const nodes = await db.query(`
    select story_node_id
    from dune.journey_story_node
    where ${journeyIdColumn} = $1
      and complete_condition_state = 'true'::jsonb
      and story_node_id like 'DA_FQ_ClimbTheRanks.%'`, [journeyIdentityId]);
  const completedNodeIds = nodes.rows.map((row) => String(row.story_node_id || ""));
  const plan = factionProgressionRepairPlan(existingTags, factionName, completedNodeIds, journeyTagsData);
  if (plan.missingTags.length) {
    const inserted = await db.query(`
      insert into dune.player_tags (${tagIdColumn}, tag)
      select $1, incoming.tag
      from unnest($2::text[]) as incoming(tag)
      where not exists (
        select 1 from dune.player_tags existing
        where existing.${tagIdColumn} = $1 and existing.tag = incoming.tag
      )
      returning tag`, [tagIdentityId, plan.missingTags]);
    const insertedTags = new Set(inserted.rows.map((row) => String(row.tag || "")));
    const notInserted = plan.missingTags.filter((tag) => !insertedTags.has(tag));
    if (notInserted.length) throw new Error(`Faction progression repair could not verify tag(s): ${notInserted.join(", ")}`);
  }
  return { tagsAdded: plan.missingTags, tierBefore: plan.currentTier, tierAfter: plan.earnedTier };
}

export async function addFactionReputation(db, id, { factionId, amount }, journeyTagsData = {}) {
  await requireCapability(await supportsFactionMutation(db), "Faction reputation mutation requires dune.player_faction_reputation, dune.actors.properties, and dune.set_player_faction_reputation(bigint,smallint,integer).");
  const faction = intParam(factionId, "faction id", 1, 32767);
  const delta = intParam(amount, "faction reputation amount", -12474, 12474);
  if (delta === 0) throw new Error("Faction reputation amount cannot be zero");
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    requireOfflinePlayer(player, "Faction reputation changes");
    const current = await tx.query(`
      select reputation_amount
      from dune.player_faction_reputation
      where actor_id = $1 and faction_id = $2`, [player.controllerId, faction]);
    const oldValue = Number(current.rows[0]?.reputation_amount || 0);
    const nextValue = Math.max(0, Math.min(12474, oldValue + delta));
    await tx.query("select dune.set_player_faction_reputation($1::bigint, $2::smallint, $3::integer)", [player.controllerId, faction, nextValue]);
    const progressionRepair = await restoreEarnedFactionProgression(tx, player, faction, journeyTagsData);
    if (faction === 1 || faction === 2) await syncFactionComponent(tx, player.controllerId);
    const estimatedRank = faction === 1 || faction === 2 ? factionReputationEstimatedRank(nextValue) : null;
    let currentRankLimit = null;
    const progressionSchema = estimatedRank !== null ? await journeyIdentitySchema(tx) : null;
    if (estimatedRank !== null && progressionSchema) {
      const factionName = faction === 1 ? "Atreides" : "Harkonnen";
      const tagIdColumn = quoteIdentifier(progressionSchema.tagIdColumn);
      const tagIdentityId = playerJourneyIdentity(player, progressionSchema.tagIdColumn);
      const tags = await tx.query(`
        select tag
        from dune.player_tags
        where ${tagIdColumn} = $1
          and tag like $2`, [tagIdentityId, `Faction.${factionName}.Tier%`]);
      const progressionLimit = factionProgressionRankLimit(tags.rows.map((row) => row.tag), factionName);
      if (progressionLimit !== null && estimatedRank > progressionLimit) currentRankLimit = progressionLimit;
    }
    const rankMessage = estimatedRank === null
      ? ""
      : currentRankLimit === null
        ? ` Estimated Rank: ${estimatedRank}.`
        : ` Estimated Rank: ${estimatedRank}. Current Rank Limit: ${currentRankLimit} until the required faction story progression is completed.`;
    return {
      ok: true,
      player,
      factionId: faction,
      actorId: player.controllerId,
      oldValue,
      newValue: nextValue,
      estimatedRank,
      currentRankLimit,
      progressionTagsAdded: progressionRepair.tagsAdded,
      message: `Faction reputation and vendor access were synchronized at ${nextValue}.${rankMessage} They will be loaded when the player next joins.`
    };
  });
}

export async function repairFactionReputation(db, id, journeyTagsData = {}) {
  await requireCapability(await supportsFactionMutation(db) && await tableExists(db, "player_faction"), "Faction reputation repair requires dune.player_faction_reputation, dune.player_faction, dune.actors.properties, and dune.set_player_faction_reputation(bigint,smallint,integer).");
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    requireOfflinePlayer(player, "Faction reputation repair");
    const alignment = await tx.query(`
      select faction_id
      from dune.player_faction
      where actor_id = $1
      for update`, [player.controllerId]);
    const factionId = Number(alignment.rows[0]?.faction_id || 3);
    if (factionId !== 1 && factionId !== 2) {
      throw new Error("Faction reputation repair requires the player to be assigned to Atreides or Harkonnen first.");
    }
    const progressionRepair = await restoreEarnedFactionProgression(tx, player, factionId, journeyTagsData);
    const payload = await syncFactionComponent(tx, player.controllerId);
    const progressionMessage = progressionRepair.tagsAdded.length
      ? ` Restored earned faction story progression from Tier ${progressionRepair.tierBefore} through Tier ${progressionRepair.tierAfter}.`
      : " No missing earned faction story progression was detected.";
    return {
      ok: true,
      player,
      factionId,
      reputations: Object.fromEntries(payload.map((entry) => [entry.Faction.Name, entry.ReputationAmount])),
      progressionTagsAdded: progressionRepair.tagsAdded,
      progressionTierBefore: progressionRepair.tierBefore,
      progressionTierAfter: progressionRepair.tierAfter,
      message: `Faction reputation was synchronized.${progressionMessage} The player can log in now.`
    };
  });
}

// Landsraad contracts are recurring journey trees, so a broad "reset all"
// repair would be destructive: it could erase healthy progress and each tree
// has its own initial reveal state. Keep repairs as explicit, evidence-backed
// recipes. New corruption shapes can be added here only after their healthy
// starting state has been verified against real game data.
const LANDSRAAD_QUEST_REPAIR_RECIPES = Object.freeze([
  Object.freeze({
    id: "syndicate-assassination-completed-available",
    name: "Assassination",
    rootId: "DA_LDR_Syndicate_Assassination_1",
    nodeIds: Object.freeze([
      "DA_LDR_Syndicate_Assassination_1",
      "DA_LDR_Syndicate_Assassination_1.DA_LDR_Syndicate_Assassination_1_1",
      "DA_LDR_Syndicate_Assassination_1.DA_LDR_Syndicate_Assassination_1_2",
      "DA_LDR_Syndicate_Assassination_1.DA_LDR_Syndicate_Assassination_1_3",
      "DA_LDR_Syndicate_Assassination_1.DA_LDR_Syndicate_Assassination_1_4",
      "DA_LDR_Syndicate_Assassination_1.TravelTo"
    ]),
    initiallyRevealedNodeIds: Object.freeze([
      "DA_LDR_Syndicate_Assassination_1.DA_LDR_Syndicate_Assassination_1_1",
      "DA_LDR_Syndicate_Assassination_1.TravelTo"
    ])
  })
]);

function jsonStateIsTrue(value) {
  return value === true || value === "true";
}

function landsraadQuestRepairMatches(rows, recipe) {
  if (rows.length !== recipe.nodeIds.length) return false;
  const byId = new Map(rows.map((row) => [String(row.story_node_id || ""), row]));
  if (recipe.nodeIds.some((nodeId) => !byId.has(nodeId))) return false;
  const root = byId.get(recipe.rootId);
  const metadata = root?.metadata_state && typeof root.metadata_state === "object" ? root.metadata_state : {};
  return jsonStateIsTrue(root?.complete_condition_state)
    && jsonStateIsTrue(root?.reveal_condition_state)
    && String(metadata.IsAvailable ?? "") === "1"
    && recipe.nodeIds.every((nodeId) => jsonStateIsTrue(byId.get(nodeId)?.complete_condition_state));
}

async function requireLandsraadQuestRepairCapability(db) {
  const hasJourney = await tableExists(db, "journey_story_node");
  const hasCooldown = await tableExists(db, "journey_story_node_cooldown");
  const journeyColumns = hasJourney ? await columnsFor(db, "journey_story_node") : new Set();
  const cooldownColumns = hasCooldown ? await columnsFor(db, "journey_story_node_cooldown") : new Set();
  const supported = ["character_id", "story_node_id", "complete_condition_state", "reveal_condition_state", "fail_condition_state", "metadata_state", "has_pending_reward"]
    .every((column) => journeyColumns.has(column))
    && ["character_id", "story_node_id", "time_to_expire"].every((column) => cooldownColumns.has(column));
  await requireCapability(supported,
    "Landsraad quest repair requires dune.journey_story_node and dune.journey_story_node_cooldown.");
}

async function landsraadQuestRepairRows(db, characterId, { lock = false } = {}) {
  const nodeIds = LANDSRAAD_QUEST_REPAIR_RECIPES.flatMap((recipe) => recipe.nodeIds);
  const result = await db.query(`
    select story_node_id, complete_condition_state, reveal_condition_state,
           fail_condition_state, metadata_state, has_pending_reward
    from dune.journey_story_node
    where character_id = $1 and story_node_id = any($2::text[])
    ${lock ? "for update" : ""}`, [characterId, nodeIds]);
  return result.rows || [];
}

async function landsraadQuestRepairCooldowns(db, characterId, { lock = false } = {}) {
  const rootIds = LANDSRAAD_QUEST_REPAIR_RECIPES.map((recipe) => recipe.rootId);
  const result = await db.query(`
    select story_node_id, time_to_expire
    from dune.journey_story_node_cooldown
    where character_id = $1 and story_node_id = any($2::text[])
    ${lock ? "for update" : ""}`, [characterId, rootIds]);
  return result.rows || [];
}

function cooldownIsActive(value, now = Date.now()) {
  if (value == null || value === "") return false;
  const expiresAt = value instanceof Date ? value.getTime() : Date.parse(String(value));
  // An unreadable cooldown is not proof that it expired. Fail closed instead
  // of turning a legitimate current cooldown into a repeatable contract.
  return !Number.isFinite(expiresAt) || expiresAt > now;
}

function matchingLandsraadQuestRepairs(rows, cooldownRows, now = Date.now()) {
  const cooldownByRoot = new Map(cooldownRows.map((row) => [String(row.story_node_id || ""), row.time_to_expire]));
  return LANDSRAAD_QUEST_REPAIR_RECIPES
    .filter((recipe) => landsraadQuestRepairMatches(
      rows.filter((row) => recipe.nodeIds.includes(String(row.story_node_id || ""))), recipe)
      && !cooldownIsActive(cooldownByRoot.get(recipe.rootId), now))
    .map((recipe) => ({ id: recipe.id, name: recipe.name, rootId: recipe.rootId }));
}

export async function inspectLandsraadQuestRepairs(db, id) {
  await requireLandsraadQuestRepairCapability(db);
  const player = await resolvePlayerMutationTarget(db, id);
  requireOfflinePlayer(player, "Landsraad quest repair");
  const [rows, cooldowns] = await Promise.all([
    landsraadQuestRepairRows(db, player.playerStateId),
    landsraadQuestRepairCooldowns(db, player.playerStateId)
  ]);
  const repairs = matchingLandsraadQuestRepairs(rows, cooldowns);
  return {
    ok: true,
    player,
    repairs,
    repairCount: repairs.length,
    message: repairs.length
      ? `${repairs.length} known Landsraad quest problem${repairs.length === 1 ? " was" : "s were"} detected.`
      : "No known Landsraad quest problems were found."
  };
}

export async function repairLandsraadQuests(db, id) {
  await requireLandsraadQuestRepairCapability(db);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    // Lock the player's authoritative status row and re-check it inside the
    // same transaction that changes journey data. This closes the gap between
    // the route's preflight/backup and the actual write if the player begins
    // logging in while the backup is running.
    const status = await tx.query(`
      select online_status::text as online_status
      from dune.player_state
      where id = $1
      for update`, [player.playerStateId]);
    if (!status.rowCount) throw playerNotFoundError();
    requireOfflinePlayer({ ...player, onlineStatus: status.rows[0].online_status }, "Landsraad quest repair");

    const rows = await landsraadQuestRepairRows(tx, player.playerStateId, { lock: true });
    const cooldowns = await landsraadQuestRepairCooldowns(tx, player.playerStateId, { lock: true });
    const matches = matchingLandsraadQuestRepairs(rows, cooldowns);
    if (!matches.length) {
      return { ok: true, player, repairs: [], repairCount: 0, repairedNodes: 0, removedCooldowns: 0,
        message: "No known Landsraad quest problems were found." };
    }

    let repairedNodes = 0;
    let removedCooldowns = 0;
    const repairs = [];
    for (const match of matches) {
      const recipe = LANDSRAAD_QUEST_REPAIR_RECIPES.find((candidate) => candidate.id === match.id);
      if (!recipe) continue;
      const updated = await tx.query(`
        update dune.journey_story_node
        set complete_condition_state = '{}'::jsonb,
            reveal_condition_state = case
              when story_node_id = any($3::text[]) then 'true'::jsonb
              else '{}'::jsonb
            end,
            has_pending_reward = false,
            fail_condition_state = '{}'::jsonb,
            metadata_state = case
              when story_node_id = $2 then metadata_state - 'House'
              else metadata_state
            end
        where character_id = $1 and story_node_id = any($4::text[])`, [
        player.playerStateId,
        recipe.rootId,
        recipe.initiallyRevealedNodeIds,
        recipe.nodeIds
      ]);
      if (Number(updated.rowCount || 0) !== recipe.nodeIds.length) {
        throw new Error(`${recipe.name} changed while the repair was running. No Landsraad changes were saved.`);
      }
      const cooldown = await tx.query(`
        delete from dune.journey_story_node_cooldown
        where character_id = $1 and story_node_id = $2`, [player.playerStateId, recipe.rootId]);
      repairedNodes += Number(updated.rowCount || 0);
      removedCooldowns += Number(cooldown.rowCount || 0);
      repairs.push(match);
    }

    return {
      ok: true,
      player,
      repairs,
      repairCount: repairs.length,
      repairedNodes,
      removedCooldowns,
      message: `Repaired ${repairs.map((repair) => repair.name).join(", ")} Landsraad quest state. The player can log in now.`
    };
  });
}

async function requireCharacterRecoveryCapability(db) {
  for (const table of ["encrypted_player_state", "actors", "inventories", "items", "world_partition", "account_removal_log"]) {
    await requireCapability(await tableExists(db, table), `Deleted-character recovery requires dune.${table}.`);
  }
  await requireCapability(
    await functionExists(db, "dune.decrypt_user_data(bytea)"),
    "Deleted-character recovery requires dune.decrypt_user_data(bytea)."
  );
}

function shapeCharacterRecoveryCandidate(row) {
  return {
    characterStateId: String(row.character_state_id),
    characterName: String(row.character_name || "Unknown Character"),
    lastAvatarActivity: row.last_avatar_activity || null,
    lastLoginTime: row.last_login_time || null,
    deletedAt: row.deleted_at || null,
    controllerId: String(row.player_controller_id),
    pawnId: String(row.player_pawn_id),
    playerStateActorId: String(row.player_state_actor_id),
    map: String(row.map || ""),
    partitionId: String(row.partition_id || ""),
    sietch: String(row.sietch || ""),
    inventoryCount: Number(row.inventory_count || 0),
    itemCount: Number(row.item_count || 0),
    transferCount: Number(row.transfer_count || 0),
    removalReason: String(row.removal_reason || ""),
    removalEventTime: row.removal_event_time || null,
    replacementDetected: row.replacement_detected === true,
    recoverable: row.recoverable === true
  };
}

// encrypted_player_state.last_character_state_change is `timestamp WITHOUT time
// zone`, while account_removal_log.event_time is `timestamptz`. The naive column
// holds whatever wall clock the Postgres session TimeZone was showing when
// dune.delete_account ran, so it only becomes a real instant once that same
// TimeZone is applied back to it. Doing that explicitly matters twice over:
//
//  - Comparing the two implicitly makes Postgres perform this conversion
//    silently, which reads as if the columns were the same type. They are not.
//  - Selecting the raw column hands node-postgres a naive value, which it then
//    parses in the *Node process's* local zone. On any host where the API
//    container's TZ differs from the database's, the emitted deletedAt was off
//    by that offset, and disagreed with the timestamptz fields beside it in the
//    same payload.
//
// Residual limitation: if the database's TimeZone changes between the write and
// the read (restoring a backup onto a host in another zone, say), the naive
// value can no longer be resolved and the correlation below matches nothing --
// the reason comes back empty rather than wrong. Widening the window to cover
// every possible offset is deliberately NOT done: the recovery flow keys
// `recoverable` off this reason, and a wrong match there restores the wrong
// character, which is far worse than a missing label.
function deletedAtInstantSql(epsAlias = "eps") {
  return `(${epsAlias}.last_character_state_change at time zone current_setting('TimeZone'))`;
}

// dune.account_removal_log records the deletion but has no key back to the
// character state row it deleted -- only account_id, which an account reuses
// every time the player recreates. dune.delete_account writes both inside one
// statement, so the removal row and the eps state change land within the same
// moment; a +/-5s window around last_character_state_change, nearest first, is
// the only correlation available. Shared by the recovery flow and the deleted-
// character asset listing so the two can never disagree about which removal
// reason belongs to which deleted character.
function removalLogLateralSql(epsAlias = "eps", alias = "removal") {
  const deletedAt = deletedAtInstantSql(epsAlias);
  return `left join lateral (
      select log.reason, log.event_time
      from dune.account_removal_log log
      where log.account_id = ${epsAlias}.account_id
        and log.event_time between ${deletedAt} - interval '5 seconds'
                               and ${deletedAt} + interval '5 seconds'
      order by abs(extract(epoch from (log.event_time - ${deletedAt}))), log.event_time desc
      limit 1
    ) ${alias} on true`;
}

async function characterRecoveryCandidates(db, accountId, { lock = false } = {}) {
  const result = await db.query(`
    select eps.id::text as character_state_id,
           coalesce(dune.decrypt_user_data(eps.encrypted_character_name), '') as character_name,
           eps.last_avatar_activity,
           eps.last_login_time,
           ${deletedAtInstantSql()} as deleted_at,
           eps.player_controller_id::text,
           eps.player_pawn_id::text,
           eps.player_state_id::text as player_state_actor_id,
           eps.transfer_count,
           coalesce(pawn.map, '') as map,
           coalesce(pawn.partition_id, 0)::text as partition_id,
           coalesce(wp.label, '') as sietch,
           coalesce(removal.reason, '') as removal_reason,
           removal.event_time as removal_event_time,
           (lower(coalesce(removal.reason, '')) = 'new char in fls') as replacement_detected,
           (select count(*)::int from dune.inventories inv where inv.actor_id = eps.player_pawn_id) as inventory_count,
           (select count(*)::int
              from dune.inventories inv
              join dune.items item on item.inventory_id = inv.id
             where inv.actor_id = eps.player_pawn_id) as item_count,
           (controller.id is not null
             and pawn.id is not null
             and state_actor.id is not null
             and wp.partition_id is not null
             and wp.map = 'Survival_1'
             and lower(coalesce(removal.reason, '')) = 'new char in fls') as recoverable
    from dune.encrypted_player_state eps
    left join dune.actors controller on controller.id = eps.player_controller_id
    left join dune.actors pawn on pawn.id = eps.player_pawn_id
    left join dune.actors state_actor on state_actor.id = eps.player_state_id
    left join dune.world_partition wp on wp.partition_id = pawn.partition_id
    ${removalLogLateralSql()}
    where eps.account_id = $1::bigint
      and eps.character_state::text = 'Deleted'
    order by (lower(coalesce(removal.reason, '')) = 'new char in fls') desc,
             eps.last_character_state_change desc nulls last, eps.id desc
    ${lock ? "for update of eps" : ""}`, [accountId]);
  return result.rows.map(shapeCharacterRecoveryCandidate);
}

export async function inspectDeletedCharacterRecovery(db, id) {
  await requireCharacterRecoveryCapability(db);
  const player = await resolvePlayerMutationTarget(db, id);
  const activeResult = await db.query(`
    select eps.id::text as character_state_id,
           coalesce(dune.decrypt_user_data(eps.encrypted_character_name), '') as character_name,
           eps.player_pawn_id::text as pawn_id,
           eps.transfer_count,
           (select count(*)::int
              from dune.inventories inv
              join dune.items item on item.inventory_id = inv.id
             where inv.actor_id = eps.player_pawn_id) as item_count
    from dune.encrypted_player_state eps
    where eps.id = $1::bigint and eps.account_id = $2::bigint
      and eps.character_state::text = 'Active'`, [player.playerStateId, player.accountId]);
  if (!activeResult.rowCount) throw playerNotFoundError();
  const active = activeResult.rows[0];
  const candidates = await characterRecoveryCandidates(db, player.accountId);
  const recoverableCandidates = candidates.filter((candidate) => candidate.recoverable);
  return {
    ok: true,
    player,
    online: playerOnline(player),
    active: {
      characterStateId: String(active.character_state_id),
      characterName: String(active.character_name || "Unknown Character"),
      pawnId: String(active.pawn_id),
      itemCount: Number(active.item_count || 0),
      transferCount: Number(active.transfer_count || 0)
    },
    candidates,
    suggestedCandidateId: recoverableCandidates[0]?.characterStateId || "",
    canRecover: !playerOnline(player) && recoverableCandidates.length > 0,
    message: recoverableCandidates.length
      ? `${recoverableCandidates.length} recoverable deleted character state${recoverableCandidates.length === 1 ? " was" : "s were"} found.`
      : "No recoverable deleted character states were found."
  };
}

export async function recoverDeletedCharacter(db, id, candidateId) {
  await requireCharacterRecoveryCapability(db);
  const requestedCandidateId = bigintParam(candidateId, "deleted character state id");
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    const lockedActive = await tx.query(`
      select eps.*,
             dune.decrypt_user_data(eps.encrypted_character_name) as character_name
      from dune.encrypted_player_state eps
      where eps.id = $1::bigint and eps.account_id = $2::bigint
        and eps.character_state::text = 'Active'
      for update`, [player.playerStateId, player.accountId]);
    if (!lockedActive.rowCount) throw new Error("The active character changed before recovery began. Reload Player Admin and try again.");
    const active = lockedActive.rows[0];
    requireOfflinePlayer({ ...player, onlineStatus: active.online_status }, "Deleted-character recovery");

    const candidates = await characterRecoveryCandidates(tx, player.accountId, { lock: true });
    const candidate = candidates.find((row) => row.characterStateId === requestedCandidateId);
    if (!candidate) throw new Error("The selected deleted character state no longer exists. Reload Player Admin and try again.");
    if (!candidate.recoverable) throw new Error("The selected character cannot be recovered because its replacement event, original actors, or Survival partition could not be verified.");

    const deactivated = await tx.query(`
      update dune.encrypted_player_state
         set character_state = 'Deleted',
             online_status = 'Offline',
             reconnect_grace_period_end = null,
             last_character_state_change = now()
       where id = $1::bigint and account_id = $2::bigint
         and character_state::text = 'Active' and online_status::text = 'Offline'`, [active.id, player.accountId]);
    if (deactivated.rowCount !== 1) throw new Error("The player started logging in while recovery was running. No character changes were saved.");

    const restored = await tx.query(`
      update dune.encrypted_player_state target
         set encrypted_character_name = current_state.encrypted_character_name,
             character_state = 'Active',
             online_status = 'Offline',
             reconnect_grace_period_end = null,
             is_coriolis_processed = current_state.is_coriolis_processed,
             last_login_time = current_state.last_login_time,
             last_character_state_change = now(),
             transfer_count = current_state.transfer_count
        from dune.encrypted_player_state current_state
       where target.id = $1::bigint and target.account_id = $2::bigint
         and target.character_state::text = 'Deleted'
         and current_state.id = $3::bigint and current_state.account_id = target.account_id
         and current_state.character_state::text = 'Deleted'
      returning target.id::text as character_state_id,
                dune.decrypt_user_data(target.encrypted_character_name) as character_name,
                target.player_controller_id::text,
                target.player_pawn_id::text,
                target.player_state_id::text as player_state_actor_id`, [requestedCandidateId, player.accountId, active.id]);
    if (restored.rowCount !== 1) throw new Error("The selected character changed while recovery was running. No character changes were saved.");

    const verification = await tx.query(`
      select count(*)::int as active_count,
             min(id)::text as active_id
      from dune.encrypted_player_state
      where account_id = $1::bigint and character_state::text = 'Active'`, [player.accountId]);
    if (Number(verification.rows[0]?.active_count || 0) !== 1 || String(verification.rows[0]?.active_id || "") !== requestedCandidateId) {
      throw new Error("Recovery did not produce exactly one active character. No character changes were saved.");
    }

    const row = restored.rows[0];
    return {
      ok: true,
      accountId: String(player.accountId),
      activeCharacterStateId: String(row.character_state_id),
      currentCharacterName: String(row.character_name || active.character_name || "Unknown Character"),
      recoveredFromName: candidate.characterName,
      replacedCharacterStateId: String(active.id),
      controllerId: String(row.player_controller_id),
      pawnId: String(row.player_pawn_id),
      playerStateActorId: String(row.player_state_actor_id),
      itemCount: candidate.itemCount,
      inventoryCount: candidate.inventoryCount,
      map: candidate.map,
      partitionId: candidate.partitionId,
      sietch: candidate.sietch,
      message: `${candidate.characterName}'s saved character data was recovered with ${candidate.itemCount} item${candidate.itemCount === 1 ? "" : "s"}. The current Funcom character name remains ${String(row.character_name || active.character_name || "unchanged")}.`
    };
  });
}

// Deleted characters that still hold bases or vehicles.
//
// The obvious query -- "permission ranks whose player has no player_state" --
// can never match. permission_actor_rank.player_id references actors(id) ON
// DELETE CASCADE, so a permanently deleted character's ranks cascade away; and
// dune.ownership_handle_actor_delete(), called by BOTH dune.delete_account (the
// soft path) and delete_account_permanently, deletes every rank row on any
// actor the player owned at rank 1. Measured on a live server: 44 rank rows, 0
// dangling. dune.actors.owner_account_id is NULL on base claim actors and
// vehicles, so that fallback resolves nothing either.
//
// What survives is dune.player_respawn_locations: character_id references
// encrypted_player_state(id) ON DELETE CASCADE, so it outlives a soft delete
// (the eps row stays, marked 'Deleted') and dies with a permanent delete, where
// nothing is recoverable anyway. locator_actor_id points at the base totem or
// vehicle actor. That is the attribution link.
//
// An asset is orphaned when it has a dune.permission_actor row but no rank on
// it resolves to a living character. The permission_actor row is what
// distinguishes a deleted owner's base from world content that was never
// claimed -- unclaimed CHOAM vehicle spawns have no permission_actor row at
// all. The single not-exists below covers both the ordinary case (the ranks
// were deleted outright) and the defensive one (ranks survive but resolve to
// no Active character, which a future patch could produce).
const DELETED_CHARACTER_ASSET_LIMIT = 2000;
const DELETED_CHARACTER_LIMIT = 500;

const DELETED_CHARACTER_RESPAWN_GROUPS = ["BaseTotem", "Vehicle", "RespawnBeacon"];

const RESPAWN_GROUP_LABELS = Object.freeze({
  BaseTotem: "Base Totem",
  Vehicle: "Respawn Point",
  RespawnBeacon: "Respawn Beacon"
});

function orphanedActorPredicate(actorRef) {
  return `not exists (
      select 1
      from dune.permission_actor_rank par
      join dune.actors holder on holder.id = par.player_id
      join dune.player_state ps on ps.account_id = holder.owner_account_id
      where par.permission_actor_id = ${actorRef}
    )`;
}

// Attribution runs against the actor id after grouping, so it is a join on the
// CTE rather than a lateral inside it. Non-asset respawn groups (Checkpoint,
// CheckpointSafe, PlayerStart) are world spawn points and must not attribute
// anything to anyone.
function respawnAttributionJoin(actorRef) {
  return `left join lateral (
      select rl."group", rl.character_id
      from dune.player_respawn_locations rl
      join dune.encrypted_player_state owner_eps on owner_eps.id = rl.character_id
      where rl.locator_actor_id = ${actorRef}
        and rl."group" = any($1::text[])
        and owner_eps.character_state::text = 'Deleted'
      -- Nothing constrains one locator to a single character: the PK is
      -- (id, character_id) and locator_actor_id carries no unique index. Two
      -- deleted characters last respawning at the same totem would therefore
      -- both claim it, and this picks the most recent. No better key exists,
      -- and the collision returns no rows on real data.
      order by rl.last_used_timestamp desc nulls last, rl.character_id desc
      limit 1
    ) attribution on true`;
}

function shapeDeletedCharacterAsset(row, kind) {
  const group = String(row.attributed_group || "");
  return {
    kind,
    id: String(row.asset_id),
    actorId: String(row.actor_id),
    name: String(row.name || ""),
    assetType: String(row.asset_type || ""),
    map: String(row.map || ""),
    partitionId: String(row.partition_id ?? ""),
    partitionMap: String(row.partition_map || ""),
    partitionLabel: String(row.partition_label || ""),
    x: row.x === null || row.x === undefined ? null : Number(row.x),
    y: row.y === null || row.y === undefined ? null : Number(row.y),
    z: row.z === null || row.z === undefined ? null : Number(row.z),
    pieceCount: row.piece_count === null || row.piece_count === undefined ? null : Number(row.piece_count),
    placeableCount: row.placeable_count === null || row.placeable_count === undefined ? null : Number(row.placeable_count),
    moduleCount: row.module_count === null || row.module_count === undefined ? null : Number(row.module_count),
    characterStateId: row.attributed_character_id === null || row.attributed_character_id === undefined
      ? "" : String(row.attributed_character_id),
    matchedBy: RESPAWN_GROUP_LABELS[group] || ""
  };
}

export async function listDeletedCharacterAssets(db) {
  const requiredTables = [
    "encrypted_player_state", "account_removal_log", "player_respawn_locations",
    "permission_actor", "permission_actor_rank", "actors", "player_state",
    "buildings", "building_instances", "actor_fgl_entities", "vehicles"
  ];
  const [required, hasWorldPartition, hasBaseBackups, hasAccounts, hasPlaceables, hasVehicleModules, hasDecrypt] =
    await Promise.all([
      Promise.all(requiredTables.map((table) => tableExists(db, table))),
      tableExists(db, "world_partition"),
      tableExists(db, "base_backup_linked_actors"),
      tableExists(db, "accounts"),
      tableExists(db, "placeables"),
      tableExists(db, "vehicle_modules"),
      functionExists(db, "dune.decrypt_user_data(bytea)")
    ]);
  const missing = requiredTables.filter((table, index) => !required[index]).map((table) => `dune.${table}`);
  if (!hasDecrypt) missing.push("dune.decrypt_user_data(bytea)");
  if (missing.length) {
    // unsupported() also carries a `rows: []` for the list endpoints that shape
    // themselves that way; this one does not have a `rows` concept, so drop it
    // rather than emit a key no consumer should read. `supported` is stated
    // explicitly on both paths so `result.supported === false` is a usable
    // check, not silently undefined on exactly the path that needs it.
    const { rows, ...capability } = unsupported("deletedCharacters", missing);
    void rows;
    return {
      supported: false,
      ...capability,
      characters: [],
      unattributed: { bases: [], vehicles: [] },
      totals: emptyDeletedCharacterTotals()
    };
  }

  // Optional relations degrade a field rather than failing the whole view.
  const partitionSelect = hasWorldPartition
    ? "coalesce(wp.label, '') as partition_label, coalesce(wp.map, '') as partition_map"
    : "'' as partition_label, '' as partition_map";
  const partitionJoin = hasWorldPartition
    ? "left join dune.world_partition wp on wp.partition_id = src.partition_id"
    : "";
  // A base picked up by the backup tool is unclaimed the same way, but the tool
  // deletes the permission_actor row too, so the fingerprint above already
  // excludes it. Kept explicit in case a redeploy ever restores permission_actor
  // without restoring its ranks.
  const backupExclusion = hasBaseBackups
    ? "and not exists (select 1 from dune.base_backup_linked_actors bbla where bbla.actor_id = a.id)"
    : "";
  const placeableCount = hasPlaceables
    ? `(select count(distinct pl.id) from dune.placeables pl
         join dune.actor_fgl_entities pafe on pafe.entity_id = pl.owner_entity_id
         where pafe.actor_id = src.actor_id)::int`
    : "null::int";
  const moduleCount = hasVehicleModules
    ? "(select count(*) from dune.vehicle_modules vm where vm.vehicle_id = src.actor_id)::int"
    : "null::int";

  const groups = [DELETED_CHARACTER_RESPAWN_GROUPS];

  const basesResult = await db.query(`
    with orphan_bases as (
      select min(b.id) as asset_id,
             a.id as actor_id,
             ${BASE_NAME_SQL} as name,
             ${BASE_TYPE_SQL} as asset_type,
             coalesce(a.map, '') as map,
             coalesce(a.partition_id, 0) as partition_id,
             ((a.transform).location).x as x,
             ((a.transform).location).y as y,
             ((a.transform).location).z as z
      from dune.buildings b
      join dune.building_instances bi on bi.building_id = b.id
      join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
      join dune.actors a on a.id = afe.actor_id
      join dune.permission_actor pa on pa.actor_id = a.id
      where a.transform is not null
        and ${orphanedActorPredicate("a.id")}
        ${backupExclusion}
      group by a.id, a.class, pa.actor_name, a.map, a.partition_id, a.transform
    )
    select src.*,
           ${partitionSelect},
           (select count(*) from dune.building_instances cbi
              join dune.actor_fgl_entities cafe on cafe.entity_id = cbi.owner_entity_id
              where cafe.actor_id = src.actor_id)::int as piece_count,
           ${placeableCount} as placeable_count,
           null::int as module_count,
           attribution."group" as attributed_group,
           attribution.character_id as attributed_character_id
    from orphan_bases src
    ${partitionJoin}
    ${respawnAttributionJoin("src.actor_id")}
    order by src.name asc, src.asset_id asc
    limit ${DELETED_CHARACTER_ASSET_LIMIT + 1}`, groups);

  const vehiclesResult = await db.query(`
    with orphan_vehicles as (
      select v.id as asset_id,
             a.id as actor_id,
             coalesce(${VEHICLE_CUSTOM_NAME_SQL}, ${VEHICLE_TYPE_SQL}) as name,
             ${VEHICLE_TYPE_SQL} as asset_type,
             coalesce(a.map, '') as map,
             coalesce(a.partition_id, 0) as partition_id,
             ((a.transform).location).x as x,
             ((a.transform).location).y as y,
             ((a.transform).location).z as z
      from dune.vehicles v
      join dune.actors a on a.id = v.id
      join dune.permission_actor pa on pa.actor_id = v.id
      where ${orphanedActorPredicate("v.id")}
    )
    select src.*,
           ${partitionSelect},
           null::int as piece_count,
           null::int as placeable_count,
           ${moduleCount} as module_count,
           attribution."group" as attributed_group,
           attribution.character_id as attributed_character_id
    from orphan_vehicles src
    ${partitionJoin}
    ${respawnAttributionJoin("src.actor_id")}
    order by src.name asc, src.asset_id asc
    limit ${DELETED_CHARACTER_ASSET_LIMIT + 1}`, groups);

  const flsSelect = hasAccounts ? `coalesce(acct."user", '')` : `''`;
  const flsJoin = hasAccounts ? "left join dune.accounts acct on acct.id = eps.account_id" : "";
  const charactersResult = await db.query(`
    select eps.id::text as character_state_id,
           eps.account_id::text as account_id,
           coalesce(dune.decrypt_user_data(eps.encrypted_character_name), '') as character_name,
           ${deletedAtInstantSql()} as deleted_at,
           eps.last_avatar_activity,
           eps.last_login_time,
           coalesce(eps.player_controller_id::text, '') as controller_id,
           coalesce(eps.player_pawn_id::text, '') as pawn_id,
           ${flsSelect} as fls_id,
           coalesce(removal.reason, '') as removal_reason,
           removal.event_time as removal_event_time,
           coalesce(replacement.character_name, '') as replacement_character_name
    from dune.encrypted_player_state eps
    ${removalLogLateralSql()}
    ${flsJoin}
    left join lateral (
      select coalesce(dune.decrypt_user_data(other.encrypted_character_name), '') as character_name
      from dune.encrypted_player_state other
      where other.account_id = eps.account_id
        and other.character_state::text = 'Active'
      order by other.id desc
      limit 1
    ) replacement on true
    where eps.character_state::text = 'Deleted'
    order by eps.last_character_state_change desc nulls last, eps.id desc
    limit ${DELETED_CHARACTER_LIMIT + 1}`);

  const baseRows = basesResult.rows.slice(0, DELETED_CHARACTER_ASSET_LIMIT).map((row) => shapeDeletedCharacterAsset(row, "base"));
  const vehicleRows = vehiclesResult.rows.slice(0, DELETED_CHARACTER_ASSET_LIMIT).map((row) => shapeDeletedCharacterAsset(row, "vehicle"));
  const characterRows = charactersResult.rows.slice(0, DELETED_CHARACTER_LIMIT);
  const truncated = basesResult.rows.length > DELETED_CHARACTER_ASSET_LIMIT
    || vehiclesResult.rows.length > DELETED_CHARACTER_ASSET_LIMIT
    || charactersResult.rows.length > DELETED_CHARACTER_LIMIT;

  const byCharacter = new Map();
  for (const row of characterRows) {
    byCharacter.set(row.character_state_id, {
      characterStateId: String(row.character_state_id),
      accountId: String(row.account_id || ""),
      characterName: String(row.character_name || "") || "Unknown Character",
      flsId: String(row.fls_id || ""),
      deletedAt: row.deleted_at || null,
      lastAvatarActivity: row.last_avatar_activity || null,
      lastLoginTime: row.last_login_time || null,
      controllerId: String(row.controller_id || ""),
      pawnId: String(row.pawn_id || ""),
      removalReason: String(row.removal_reason || ""),
      removalEventTime: row.removal_event_time || null,
      replacementCharacterName: String(row.replacement_character_name || ""),
      bases: [],
      vehicles: []
    });
  }

  const unattributed = { bases: [], vehicles: [] };
  const assign = (asset, bucket) => {
    const owner = asset.characterStateId ? byCharacter.get(asset.characterStateId) : null;
    // An attribution pointing at a character the character query did not return
    // (past the cap, or deleted between the two round trips) is not a match --
    // fall back to unattributed rather than silently dropping the asset.
    if (owner) owner[bucket].push(asset);
    else unattributed[bucket].push(asset);
  };
  for (const base of baseRows) assign(base, "bases");
  for (const vehicle of vehicleRows) assign(vehicle, "vehicles");

  const characters = [...byCharacter.values()]
    .filter((character) => character.bases.length > 0 || character.vehicles.length > 0)
    .sort((left, right) => {
      const leftAssets = left.bases.length + left.vehicles.length;
      const rightAssets = right.bases.length + right.vehicles.length;
      if (leftAssets !== rightAssets) return rightAssets - leftAssets;
      return String(right.deletedAt || "").localeCompare(String(left.deletedAt || ""));
    });

  return {
    supported: true,
    capabilities: {
      deletedCharacters: true,
      partitionLabels: hasWorldPartition,
      // Without this table the picked-up-base exclusion silently does not run,
      // which the docs present as a correctness guard -- so say so.
      baseBackupExclusion: hasBaseBackups,
      flsIds: hasAccounts,
      placeableCounts: hasPlaceables,
      moduleCounts: hasVehicleModules
    },
    characters,
    unattributed,
    truncated,
    totals: {
      deletedCharacters: byCharacter.size,
      deletedCharactersHoldingAssets: characters.length,
      deletedCharactersWithoutAssets: byCharacter.size - characters.length,
      attributedBases: baseRows.length - unattributed.bases.length,
      attributedVehicles: vehicleRows.length - unattributed.vehicles.length,
      unattributedBases: unattributed.bases.length,
      unattributedVehicles: unattributed.vehicles.length,
      orphanedBases: baseRows.length,
      orphanedVehicles: vehicleRows.length
    }
  };
}

function emptyDeletedCharacterTotals() {
  return {
    deletedCharacters: 0,
    deletedCharactersHoldingAssets: 0,
    deletedCharactersWithoutAssets: 0,
    attributedBases: 0,
    attributedVehicles: 0,
    unattributedBases: 0,
    unattributedVehicles: 0,
    orphanedBases: 0,
    orphanedVehicles: 0
  };
}

const PLAYER_ASSIGNABLE_FACTIONS = Object.freeze({
  1: "Atreides",
  2: "Harkonnen",
  3: "Neutral"
});

export async function setPlayerFaction(db, id, { factionId }) {
  await requireCapability(
    await supportsPlayerFactionAssignment(db),
    "Faction assignment requires dune.player_faction and dune.change_player_faction(bigint,smallint,smallint,timestamp without time zone)."
  );
  const faction = intParam(factionId, "faction id", 1, 3);
  if (!Object.hasOwn(PLAYER_ASSIGNABLE_FACTIONS, faction)) throw new Error("Faction must be Atreides, Harkonnen, or Neutral");

  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    const current = await tx.query(`
      select faction_id
      from dune.player_faction
      where actor_id = $1
      for update`, [player.controllerId]);
    const oldFactionId = Number(current.rows[0]?.faction_id || 3);
    if (oldFactionId === faction) {
      return {
        ok: true,
        changed: false,
        player,
        oldFactionId,
        factionId: faction,
        faction: PLAYER_ASSIGNABLE_FACTIONS[faction],
        message: `Player is already assigned to ${PLAYER_ASSIGNABLE_FACTIONS[faction]}.`
      };
    }

    await tx.query(
      "select dune.change_player_faction($1::bigint, $2::smallint, 3::smallint, now()::timestamp)",
      [player.controllerId, faction]
    );
    // The shipped game function applies normal guild compatibility rules. Keep the
    // console's existing database-editor behavior for guild leaders by re-pledging
    // their guild to the newly selected House after the game breaks old allegiance.
    await pledgeGuildAdminFactionIfNeeded(tx, player.controllerId, faction);

    return {
      ok: true,
      changed: true,
      player,
      oldFactionId,
      oldFaction: PLAYER_ASSIGNABLE_FACTIONS[oldFactionId] || `Faction ${oldFactionId}`,
      factionId: faction,
      faction: PLAYER_ASSIGNABLE_FACTIONS[faction],
      message: `Player faction changed from ${PLAYER_ASSIGNABLE_FACTIONS[oldFactionId] || `Faction ${oldFactionId}`} to ${PLAYER_ASSIGNABLE_FACTIONS[faction]}.`
    };
  });
}

export async function addIntel(db, id, { amount }) {
  await requireCapability(await supportsIntelMutation(db), "Intel mutation requires dune.actors.properties with TechKnowledgePlayerComponent.");
  const delta = intParam(amount, "intel amount", 1, 1000000000);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    requireOfflinePlayer(player, "Intel grants");
    const current = await tx.query(`
      select (properties->'TechKnowledgePlayerComponent'->>'m_TechKnowledgePoints')::bigint as intel
      from dune.actors
      where id = $1 and properties ? 'TechKnowledgePlayerComponent'`, [player.actorId]);
    if (!current.rows.length) throw new UnsupportedCapabilityError(`TechKnowledgePlayerComponent not found for player ${player.actorId}.`);
    const oldValue = Number(current.rows[0]?.intel || 0);
    const applied = Math.min(delta, Math.max(0, MAX_INTEL_POINTS - oldValue));
    const nextValue = oldValue + applied;
    // Do not issue a misleading no-op write once the spendable balance is
    // already full. The response below reports the amount actually applied.
    if (applied > 0) {
      await tx.query(`
        update dune.actors
        set properties = jsonb_set(properties, '{TechKnowledgePlayerComponent,m_TechKnowledgePoints}', to_jsonb($2::bigint))
        where id = $1 and properties ? 'TechKnowledgePlayerComponent'`, [player.actorId, nextValue]);
    }
    return {
      ok: true,
      player,
      oldValue,
      newValue: nextValue,
      amount: applied,
      requestedAmount: delta,
      maxValue: MAX_INTEL_POINTS,
      capped: applied < delta,
      message: applied === 0
        ? `No Intel was added because the player is already at the spendable cap of ${MAX_INTEL_POINTS}.`
        : applied < delta
          ? `Intel was updated up to the spendable cap of ${MAX_INTEL_POINTS} and will be loaded when the player next joins.`
          : "Intel was updated in the database and will be loaded when the player next joins."
    };
  });
}

export async function playerCraftingRecipes(db, id) {
  await requireCapability(await supportsCraftingRecipes(db), "Crafting recipes require dune.actors.properties with CraftingRecipesLibraryActorComponent.");
  const player = await resolvePlayerMutationTarget(db, id);
  const result = await db.query(`
    with player_recipes as (
      select recipe->'BaseRecipeId'->>'Name' as recipe_id
      from dune.actors a
      cross join lateral jsonb_array_elements(coalesce(a.properties->'CraftingRecipesLibraryActorComponent'->'m_KnownItemRecipes', '[]'::jsonb)) recipe
      where a.id = $1 and recipe->'BaseRecipeId'->>'Name' is not null
    )
    select recipe_id from player_recipes
    order by recipe_id`, [player.actorId]);
  const unlocked = new Set(result.rows.map((row) => String(row.recipe_id || "")).filter(Boolean));
  const catalog = craftingRecipeCatalog();
  const rows = catalog.length
    ? catalog.map((row) => ({ ...row, unlocked: unlocked.has(row.recipeId) }))
    : [...unlocked].map((recipeId) => ({
      recipeId,
      displayName: recipeDisplayName(recipeId),
      category: recipeCategory(recipeId),
      source: "Known Recipes",
      qualityLevel: 0,
      unlocked: true
    }));
  return {
    capabilities: { craftingRecipes: true },
    player,
    rows
  };
}

export async function unlockCraftingRecipe(db, id, { recipeId }) {
  await requireCapability(await supportsCraftingRecipes(db), "Crafting recipes require dune.actors.properties with CraftingRecipesLibraryActorComponent.");
  const safeRecipeId = validateRecipeId(recipeId);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    requireOfflinePlayer(player, "Crafting recipe unlocks");
    const catalogHasRecipe = craftingRecipeCatalog().some((row) => row.recipeId === safeRecipeId);
    if (!catalogHasRecipe) {
      const known = await tx.query(`
        select exists (
          select 1
          from dune.actors a
          cross join lateral jsonb_array_elements(coalesce(a.properties->'CraftingRecipesLibraryActorComponent'->'m_KnownItemRecipes', '[]'::jsonb)) recipe
          where recipe->'BaseRecipeId'->>'Name' = $1
        ) as exists`, [safeRecipeId]);
      if (!known.rows[0]?.exists) throw new Error(`Crafting recipe ${safeRecipeId} was not found in the game database.`);
    }
    const current = await tx.query(`
      select properties->'CraftingRecipesLibraryActorComponent'->'m_KnownItemRecipes' as recipes
      from dune.actors
      where id = $1 and properties ? 'CraftingRecipesLibraryActorComponent'
      for update`, [player.actorId]);
    if (!current.rows.length) throw new UnsupportedCapabilityError(`CraftingRecipesLibraryActorComponent not found for player ${player.actorId}.`);
    const recipes = Array.isArray(current.rows[0]?.recipes) ? current.rows[0].recipes : [];
    if (recipes.some((recipe) => recipe?.BaseRecipeId?.Name === safeRecipeId)) {
      return { ok: true, player, recipeId: safeRecipeId, alreadyUnlocked: true };
    }
    // Giving the recipe gives what the research entry gives, so the game's lock on that entry holds here too. The player's row
    // is already locked by the select above; this reads the research list of the same row.
    const research = await tx.query(`
      select properties->'TechKnowledgePlayerComponent'->'m_TechKnowledge'->'m_TechKnowledgeData' as items
      from dune.actors
      where id = $1
      for update`, [player.actorId]);
    refuseGameLockedResearch(researchKeysForUnlockId(safeRecipeId), Array.isArray(research.rows[0]?.items) ? research.rows[0].items : []);
    const nextRecipes = [...recipes, {
      m_Source: "SchematicPickup",
      m_bIsNew: true,
      BaseRecipeId: { Name: safeRecipeId },
      m_QualityLevel: 0,
      m_NumberOfRecipeUses: 0,
      m_bIsLimitedUseRecipe: false
    }];
    await tx.query(`
      update dune.actors
      set properties = jsonb_set(properties, '{CraftingRecipesLibraryActorComponent,m_KnownItemRecipes}', $2::jsonb, true)
      where id = $1 and properties ? 'CraftingRecipesLibraryActorComponent'`, [player.actorId, JSON.stringify(nextRecipes)]);
    return { ok: true, player, recipeId: safeRecipeId, alreadyUnlocked: false };
  });
}

// Adds every catalogued recipe the player does not know yet in one read and one
// write. Nothing is removed or reordered, and a recipe the player already has
// keeps its own state (quality, uses). Offline only, like the single unlock.
export async function unlockAllCraftingRecipes(db, id) {
  await requireCapability(await supportsCraftingRecipes(db), "Crafting recipes require dune.actors.properties with CraftingRecipesLibraryActorComponent.");
  const catalogIds = [...new Set(craftingRecipeCatalog().map((row) => row.recipeId).filter(Boolean))];
  // craftingRecipeCatalog() returns [] when its data file cannot be read; that must
  // not be reported as "every recipe already unlocked".
  if (!catalogIds.length) throw new UnsupportedCapabilityError("The crafting recipe catalog could not be loaded, so nothing was unlocked.");
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    requireOfflinePlayer(player, "Crafting recipe unlocks");
    const current = await tx.query(`
      select properties->'CraftingRecipesLibraryActorComponent'->'m_KnownItemRecipes' as recipes
      from dune.actors
      where id = $1 and properties ? 'CraftingRecipesLibraryActorComponent'
      for update`, [player.actorId]);
    if (!current.rows.length) throw new UnsupportedCapabilityError(`CraftingRecipesLibraryActorComponent not found for player ${player.actorId}.`);
    const recipes = Array.isArray(current.rows[0]?.recipes) ? current.rows[0].recipes : [];
    const known = new Set(recipes.map((recipe) => recipe?.BaseRecipeId?.Name).filter(Boolean));
    const notKnown = catalogIds.filter((recipeId) => !known.has(recipeId));
    // The same game lock as the single unlock (see researchLock.js): a recipe whose research entry the game keeps locked is
    // left out and named instead of written. Only a character that has a ManuallyLocked entry can have such a recipe.
    const research = await tx.query(`
      select properties->'TechKnowledgePlayerComponent'->'m_TechKnowledge'->'m_TechKnowledgeData' as items
      from dune.actors
      where id = $1`, [player.actorId]);
    const researchItems = Array.isArray(research.rows[0]?.items) ? research.rows[0].items : [];
    const skippedLocked = [];
    const missing = [];
    if (researchItems.some((item) => item?.UnlockedState === "ManuallyLocked")) {
      const lockContext = { items: researchItems, groupMembers: researchGroupMemberMap() };
      for (const recipeId of notKnown) {
        if (findResearchLock(researchKeysForUnlockId(recipeId), lockContext)) skippedLocked.push(recipeId); else missing.push(recipeId);
      }
    } else {
      missing.push(...notKnown);
    }
    if (missing.length) {
      const nextRecipes = [...recipes, ...missing.map((recipeId) => ({
        m_Source: "SchematicPickup",
        m_bIsNew: true,
        BaseRecipeId: { Name: recipeId },
        m_QualityLevel: 0,
        m_NumberOfRecipeUses: 0,
        m_bIsLimitedUseRecipe: false
      }))];
      await tx.query(`
        update dune.actors
        set properties = jsonb_set(properties, '{CraftingRecipesLibraryActorComponent,m_KnownItemRecipes}', $2::jsonb, true)
        where id = $1 and properties ? 'CraftingRecipesLibraryActorComponent'`, [player.actorId, JSON.stringify(nextRecipes)]);
    }
    return { ok: true, player, total: catalogIds.length, unlocked: missing.length, alreadyUnlocked: catalogIds.length - missing.length - skippedLocked.length, skippedLocked };
  }, { queryTimeoutMs: 60000 });
}

function craftingRecipeCatalog() {
  if (craftingRecipeCatalogCache) return craftingRecipeCatalogCache;
  try {
    const path = [
      resolve(process.cwd(), "runtime/data/admin-items.json"),
      resolve(process.cwd(), "../../runtime/data/admin-items.json")
    ].find((candidate) => existsSync(candidate)) || resolve(process.cwd(), "runtime/data/admin-items.json");
    craftingRecipeCatalogCache = craftingRecipeCatalogRows(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    craftingRecipeCatalogCache = [];
  }
  return craftingRecipeCatalogCache;
}

export function adminItemMetadata() {
  if (adminItemMetadataCache) return adminItemMetadataCache;
  const metadata = new Map();
  try {
    const path = [
      resolve(process.cwd(), "runtime/data/admin-items.json"),
      resolve(process.cwd(), "../../runtime/data/admin-items.json")
    ].find((candidate) => existsSync(candidate)) || resolve(process.cwd(), "runtime/data/admin-items.json");
    const items = JSON.parse(readFileSync(path, "utf8"));
    const rows = Array.isArray(items) ? items : [];
    for (const item of rows) {
      const id = String(item.id || "").trim();
      if (!id) continue;
      metadata.set(id, {
        name: String(item.name || ""),
        category: String(item.category || ""),
        source: String(item.source || ""),
        group: item.group ? String(item.group) : "",
        volume: item.volume !== null && item.volume !== undefined && Number.isFinite(Number(item.volume)) && Number(item.volume) >= 0
          ? Number(item.volume)
          : null,
        // Strict: only a real positive-integer number counts (matches
        // adminCatalog's isValidStackSize -- keep the two in sync).
        stackSize: typeof item.stackSize === "number" && Number.isInteger(item.stackSize) && item.stackSize > 0
          ? item.stackSize
          : null
      });
    }
    // A row's grantId is the id the item carries in a player's inventory when it
    // differs from the catalog id, so an item given by its grantId shows with the
    // same name and stack data. A row's own id is never taken over by an alias.
    for (const item of rows) {
      const grantId = String(item.grantId || "").trim();
      const id = String(item.id || "").trim();
      if (grantId && id && !metadata.has(grantId)) metadata.set(grantId, metadata.get(id));
    }
  } catch (error) {
    // Inventory display still works without the optional local catalog
    // metadata -- but since issue #430 this loader also feeds per-item
    // stack-limit ENFORCEMENT, so a load failure must be loud: it silently
    // disables every stack limit for the process lifetime otherwise (L2
    // audit, Cloud Security/Architect hats).
    console.warn(`admin-items.json could not be loaded -- catalog metadata AND per-item stack limits are disabled for this process: ${error?.message || "unknown error"}`);
  }
  adminItemMetadataCache = metadata;
  return adminItemMetadataCache;
}

// Display-name overrides for runtime/data/admin-vehicles.json's `id`
// field. Unlike admin-items.json, this catalog has no separate `name`
// field -- its `id` values (Sandbike, Buggy, Tank, ...) are already
// reasonably readable, EXCEPT for the three Ornithopter variants, whose
// bare tier-suffix names (Light/Medium/Transport) don't communicate their
// actual in-game role. Renamed per explicit operator direction
// (2026-07-27): OrnithopterLight -> Scout, OrnithopterMedium -> Assault,
// OrnithopterTransport -> Carrier -- these describe what the vehicle is
// FOR, not just its size class.
//
// Added defensively (2026-07-27): no Discord command currently exposes
// vehicle data at all (confirmed via direct grep of every route/provider
// in this integration before adding this) -- this exists so a future
// vehicle-related command has a correct, ready-to-use lookup rather than
// needing to invent one at that point, and so the same
// "OrnithopterLight" ambiguity found in items doesn't quietly recur here
// too.
const VEHICLE_DISPLAY_NAME_OVERRIDES = Object.freeze({
  OrnithopterLight: "Scout",
  OrnithopterMedium: "Assault",
  OrnithopterTransport: "Carrier"
});

// splitCamelCase: "ContainerVehicle" -> "Container Vehicle",
// "TreadWheel" -> "Tread Wheel". Single-word IDs with no internal
// capitalization (e.g. "Sandcrawler", "Sandbike", "Buggy", "Tank") are
// returned unchanged -- there is nothing to split. Added 2026-07-27,
// same session as the override map above, as the fallback for any
// vehicle ID not explicitly overridden, so a compressed multi-word ID
// never displays as a single mashed-together word by default.
function splitCamelCase(value) {
  return String(value || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2");
}

let adminVehicleMetadataCache = null;

// FIX (2026-07-27, found during manual review after the initial vehicle
// resolver was added -- not yet exercised by a live command): admin-items.json
// (the 2558-entry item catalog) and admin-vehicles.json (this 9-entry
// vehicle-table catalog) are not disjoint -- ContainerVehicle exists in
// BOTH, with two different names ("Carrier Ornithopter Cargo Container"
// in admin-items.json's vehicles category vs. this file's own
// camelCase-split fallback, "Container Vehicle"). Per explicit operator
// direction: admin-items.json is the bigger, more actively-maintained
// catalog, so its real name wins for any ID present in both. This
// function now checks it FIRST, falling back to
// VEHICLE_DISPLAY_NAME_OVERRIDES, then splitCamelCase(), only for IDs
// admin-items.json doesn't know about (the other 8 vehicle-table
// entries -- Sandbike, Buggy, Tank, Sandcrawler, OrnithopterLight/
// Medium/Transport, TreadWheel -- are genuinely vehicle-table-only, not
// items, and are unaffected by this change).
export function adminVehicleMetadata() {
  if (adminVehicleMetadataCache) return adminVehicleMetadataCache;
  const metadata = new Map();
  try {
    const itemCatalog = adminItemMetadata();
    const path = [
      resolve(process.cwd(), "runtime/data/admin-vehicles.json"),
      resolve(process.cwd(), "../../runtime/data/admin-vehicles.json")
    ].find((candidate) => existsSync(candidate)) || resolve(process.cwd(), "runtime/data/admin-vehicles.json");
    const vehicles = JSON.parse(readFileSync(path, "utf8"));
    for (const vehicle of Array.isArray(vehicles) ? vehicles : []) {
      const id = String(vehicle.id || "").trim();
      if (!id) continue;
      const itemCatalogName = itemCatalog.get(id)?.name;
      const name = itemCatalogName || VEHICLE_DISPLAY_NAME_OVERRIDES[id] || splitCamelCase(id);
      metadata.set(id, { name });
    }
  } catch {
    // No vehicle command depends on this yet -- fail open, same
    // convention as adminItemMetadata() above.
  }
  adminVehicleMetadataCache = metadata;
  return adminVehicleMetadataCache;
}

let adminBuildingMetadataCache = null;

// FIX (2026-07-27, found via a real live user report immediately after
// the storage/find display-name fix above shipped): playerOwnedStorageQuery()/
// guildStorageQuery()'s container rows use dune.placeables.building_type
// as their display name directly (e.g. "SpiceSilo_Placeable",
// "Totem_Small_Placeable") -- the exact same class of raw-internal-ID
// bug as the original item display-name report, just for buildings
// instead of items. There is no existing local catalog for building
// display names (unlike items/vehicles) -- runtime/data/admin-buildings.json
// is new, seeded only with the 6 real building_type values confirmed
// live in this world's own database (dune.placeables), each verified
// against the real community database at dune.gaming.tools before being
// added (not guessed or invented):
//   Totem_Small_Placeable -> Sub-Fief Console
//   SpiceSilo_Placeable -> Small Storage Container
//   Fabricator_Placeable -> Fabricator
//   BloodWaterExtractor_Placeable -> Blood Purifier
//   SmallOreRefinery_Placeable -> Small Ore Refinery
//   MTX_Watershippers_Door_Placeable -> Water Shipper Door
// Falls back to splitCamelCase() (stripping the MTX_/_Placeable
// affixes first) for any building_type not yet in the catalog, per
// explicit operator direction: an honest, readable fallback is
// preferable to blocking on confirming every possible building type
// before shipping, since new building types can be added to this
// catalog incrementally as they're confirmed.
function splitBuildingTypeFallback(buildingType) {
  const stripped = String(buildingType || "")
    .replace(/^MTX_/, "")
    .replace(/_Placeable$/, "");
  return splitCamelCase(stripped) || String(buildingType || "Unknown Building");
}

export function adminBuildingMetadata() {
  if (adminBuildingMetadataCache) return adminBuildingMetadataCache;
  const metadata = new Map();
  try {
    const path = [
      resolve(process.cwd(), "runtime/data/admin-buildings.json"),
      resolve(process.cwd(), "../../runtime/data/admin-buildings.json")
    ].find((candidate) => existsSync(candidate)) || resolve(process.cwd(), "runtime/data/admin-buildings.json");
    const buildings = JSON.parse(readFileSync(path, "utf8"));
    for (const building of Array.isArray(buildings) ? buildings : []) {
      const id = String(building.id || "").trim();
      if (!id) continue;
      metadata.set(id, { name: String(building.name || "") || splitBuildingTypeFallback(id) });
    }
  } catch {
    // Storage listings still work (showing the raw building_type,
    // pre-fix behavior) without the optional local catalog metadata.
  }
  adminBuildingMetadataCache = metadata;
  return adminBuildingMetadataCache;
}

// resolveBuildingDisplayName: looks up a real building_type against the
// curated catalog above, falling back to splitBuildingTypeFallback() for
// anything not yet confirmed and added. Exported separately from
// adminBuildingMetadata() so callers needing just the name (the common
// case) don't need to know about the Map-based catalog shape.
export function resolveBuildingDisplayName(buildingType) {
  const id = String(buildingType || "").trim();
  if (!id) return "Unknown Building";
  const metadata = adminBuildingMetadata();
  return metadata.get(id)?.name || splitBuildingTypeFallback(id);
}

// Map area_id -> sub-region name, keyed by dune.actors.map. Sourced from the game
// client paks (see runtime/data/hagga-regions.json); the area_id space matches
// dune.markers.area_id, so a vehicle is labelled by the nearest marker's area.
function mapRegionNames() {
  if (mapRegionNamesCache) return mapRegionNamesCache;
  let data = {};
  try {
    const path = [
      resolve(process.cwd(), "runtime/data/hagga-regions.json"),
      resolve(process.cwd(), "../../runtime/data/hagga-regions.json")
    ].find((candidate) => existsSync(candidate)) || resolve(process.cwd(), "runtime/data/hagga-regions.json");
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    for (const [map, areas] of Object.entries(parsed)) {
      if (!areas || typeof areas !== "object" || Array.isArray(areas)) continue;
      const byId = new Map();
      for (const [areaId, name] of Object.entries(areas)) {
        const id = Number(areaId);
        if (Number.isInteger(id) && typeof name === "string" && name) byId.set(id, name);
      }
      if (byId.size) data[map] = byId;
    }
  } catch {
    // Region labelling is optional; vehicles still list without it.
    data = {};
  }
  mapRegionNamesCache = data;
  return mapRegionNamesCache;
}

// Attach a `region` name to each vehicle row whose map has a region table, using
// the area of the nearest marker. Best-effort: silently no-ops when the markers/
// map_names tables are absent (region stays undefined). Mutates `rows` in place.
async function attachVehicleRegions(db, rows) {
  const regionTable = mapRegionNames();
  const eligible = rows.filter((row) => regionTable[row.map] && row.x !== null && row.x !== undefined && row.y !== null && row.y !== undefined);
  if (!eligible.length) return;
  if (!(await tableExists(db, "markers")) || !(await tableExists(db, "map_names"))) return;

  const byMap = new Map();
  for (const row of eligible) {
    if (!byMap.has(row.map)) byMap.set(row.map, []);
    byMap.get(row.map).push(row);
  }

  for (const [map, mapRows] of byMap) {
    const mapNameResult = await db.query("select map_name_id from dune.map_names where map_name = $1 limit 1", [map]);
    const mapNameId = mapNameResult.rows[0] ? Number(mapNameResult.rows[0].map_name_id) : null;
    if (mapNameId === null || Number.isNaN(mapNameId)) continue;

    const values = [mapNameId];
    const tuples = mapRows.map((row) => {
      values.push(String(row.id), Number(row.x), Number(row.y));
      const base = values.length;
      return `($${base - 2}::bigint, $${base - 1}::numeric, $${base}::numeric)`;
    }).join(", ");

    const result = await db.query(`
      select p.id::text id, near.area_id
      from (values ${tuples}) p(id, vx, vy)
      cross join lateral (
        select m.area_id
        from dune.markers m
        where m.map_name_id = $1 and m.area_id <> 0 and (m.position).x is not null
        order by power((m.position).x - p.vx, 2) + power((m.position).y - p.vy, 2)
        limit 1
      ) near`, values);

    const areaById = new Map(result.rows.map((r) => [String(r.id), Number(r.area_id)]));
    const names = regionTable[map];
    for (const row of mapRows) {
      const areaId = areaById.get(String(row.id));
      if (areaId !== undefined && names.has(areaId)) row.region = names.get(areaId);
    }
  }
}

function augmentCompatibilityCatalog() {
  if (augmentCompatibilityCache) return augmentCompatibilityCache;
  try {
    const path = [
      resolve(process.cwd(), "runtime/data/augment-compatibility.json"),
      resolve(process.cwd(), "../../runtime/data/augment-compatibility.json")
    ].find((candidate) => existsSync(candidate)) || resolve(process.cwd(), "runtime/data/augment-compatibility.json");
    const data = JSON.parse(readFileSync(path, "utf8"));
    const namedItems = new Map();
    for (const [name, tags] of Object.entries(data.methodItems || {})) {
      if (Array.isArray(tags)) namedItems.set(normalizeAugmentName(name), tags.map(String));
    }
    augmentCompatibilityCache = { augments: data.augments || {}, namedItems, equipmentSlots: data.equipmentSlots || {} };
  } catch {
    augmentCompatibilityCache = { augments: {}, namedItems: new Map(), equipmentSlots: {} };
  }
  return augmentCompatibilityCache;
}

export async function playerResearchItems(db, id) {
  await requireCapability(await supportsResearchItems(db), "Research unlocks require dune.actors.properties with TechKnowledgePlayerComponent.");
  const player = await resolvePlayerMutationTarget(db, id);
  const result = await db.query(`
    with all_research as (
      select distinct item->>'ItemKey' as item_key
      from dune.actors a
      cross join lateral jsonb_array_elements(coalesce(a.properties->'TechKnowledgePlayerComponent'->'m_TechKnowledge'->'m_TechKnowledgeData', '[]'::jsonb)) item
      where item->>'ItemKey' is not null
    ),
    player_research as (
      select item->>'ItemKey' as item_key,
             coalesce(nullif(item->>'UnlockedState', ''), 'Unknown') as unlocked_state,
             coalesce((item->>'bIsNewEntry')::boolean, false) as is_new
      from dune.actors a
      cross join lateral jsonb_array_elements(coalesce(a.properties->'TechKnowledgePlayerComponent'->'m_TechKnowledge'->'m_TechKnowledgeData', '[]'::jsonb)) item
      where a.id = $1 and item->>'ItemKey' is not null
    )
    select all_research.item_key,
           coalesce(player_research.unlocked_state, 'Missing') as unlocked_state,
           coalesce(player_research.is_new, false) as is_new
    from all_research
    left join player_research on player_research.item_key = all_research.item_key
    order by all_research.item_key`, [player.actorId]);
  const playerRecipes = await db.query(`
    with player_recipes as (
      select distinct recipe->'BaseRecipeId'->>'Name' as recipe_id
      from dune.actors a
      cross join lateral jsonb_array_elements(coalesce(a.properties->'CraftingRecipesLibraryActorComponent'->'m_KnownItemRecipes', '[]'::jsonb)) recipe
      where a.id = $1 and recipe->'BaseRecipeId'->>'Name' is not null
    )
    select recipe_id from player_recipes`, [player.actorId]);
  const unlockedRecipes = new Set(playerRecipes.rows.map((row) => String(row.recipe_id || "")).filter(Boolean));
  // The same lock rule the writes use: this character's row, aliases and groups (see researchLock.js).
  const groupMembers = researchGroupMemberMap();
  const ownItems = result.rows
    .filter((row) => row.unlocked_state !== "Missing")
    .map((row) => ({ ItemKey: row.item_key, UnlockedState: row.unlocked_state }));
  const progressionColumns = await tableExists(db, "building_progression") ? await columnsFor(db, "building_progression") : new Set();
  const buildingProgressionSupported = ["character_id", "learned_building_sets"].every((column) => progressionColumns.has(column));
  const progression = buildingProgressionSupported && player.playerStateId ? await db.query(`
    select coalesce(learned_building_sets, '{}'::text[]) as learned_building_sets
    from dune.building_progression
    where character_id = $1
    limit 1`, [player.playerStateId]) : { rows: [] };
  const learnedBuildingSets = new Set((progression.rows[0]?.learned_building_sets || []).map(String).filter(Boolean));
  return {
    capabilities: { researchItems: true },
    player,
    // Every entry of the Water Discipline tab as the table has it, listed here or not (display data for the page).
    tabInfo: researchTabInfo(),
    tabEntries: researchTabEntries(),
    rows: result.rows.map((row) => {
      const unlock = linkedResearchUnlock(row.item_key);
      const recipeId = unlock.kind === "recipe" ? unlock.id : "";
      const researchPurchased = row.unlocked_state === "Purchased";
      const researchLocked = Boolean(findResearchLock([row.item_key], { items: ownItems, groupMembers }));
      const unlockMaterialized = unlock.kind === "building"
        ? buildingProgressionSupported && learnedBuildingSets.has(unlock.id)
        : unlock.kind === "recipe"
          ? unlockedRecipes.has(unlock.id)
          : true;
      return {
        itemKey: row.item_key,
        displayName: researchDisplayName(row.item_key),
        category: researchCategory(row.item_key),
        productGroup: researchProductGroup(row.item_key, researchCategory(row.item_key)),
        tab: researchTab(row.item_key),
        stackOf: researchStackOf(row.item_key),
        type: researchType(row.item_key),
        unlockedState: row.unlocked_state || "Unknown",
        isNew: Boolean(row.is_new),
        recipeId,
        recipeUnlocked: unlock.kind !== "recipe" || unlockMaterialized,
        unlockKind: unlock.kind,
        unlockId: unlock.id,
        unlockMaterialized,
        researchPurchased,
        locked: researchLocked,
        actionable: Boolean(unlock.id) && !researchLocked && (unlock.kind !== "building" || buildingProgressionSupported),
        needsRecipeRepair: Boolean(unlock.id && researchPurchased && !unlockMaterialized),
        needsUnlockRepair: Boolean(unlock.id && researchPurchased && !unlockMaterialized),
        unlocked: researchPurchased && unlockMaterialized
      };
    })
  };
}

export async function playerBuildingUnlockState(db, id) {
  const player = await resolvePlayerMutationTarget(db, id);
  const progressionColumns = await tableExists(db, "building_progression") ? await columnsFor(db, "building_progression") : new Set();
  const inventoryColumns = await tableExists(db, "inventories") ? await columnsFor(db, "inventories") : new Set();
  const itemColumns = await tableExists(db, "items") ? await columnsFor(db, "items") : new Set();
  const progressionSupported = ["character_id", "learned_building_sets", "new_buildable_pieces"].every((column) => progressionColumns.has(column));
  const inventorySupported = ["id", "actor_id"].every((column) => inventoryColumns.has(column)) &&
    ["inventory_id", "template_id"].every((column) => itemColumns.has(column));
  if (!progressionSupported) {
    return {
      capabilities: { buildingUnlockOwnership: false, buildingUnlockPending: inventorySupported },
      player,
      owned: [],
      pending: []
    };
  }

  const progression = player.playerStateId ? await db.query(`
    select coalesce(learned_building_sets, '{}'::text[]) as learned_building_sets,
           coalesce(new_buildable_pieces, '{}'::text[]) as new_buildable_pieces
    from dune.building_progression
    where character_id = $1
    limit 1`, [player.playerStateId]) : { rows: [] };
  const row = progression.rows[0] || {};
  const owned = [...new Set([
    ...(Array.isArray(row.learned_building_sets) ? row.learned_building_sets : []),
    ...(Array.isArray(row.new_buildable_pieces) ? row.new_buildable_pieces : [])
  ].map(String).filter(Boolean))];

  let pending = [];
  if (inventorySupported) {
    const pendingResult = await db.query(`
      select distinct i.template_id
      from dune.inventories inv
      join dune.items i on i.inventory_id = inv.id
      where inv.actor_id = $1
        and i.template_id is not null`, [player.actorId]);
    pending = pendingResult.rows.map((item) => String(item.template_id || "")).filter(Boolean);
  }

  return {
    capabilities: { buildingUnlockOwnership: true, buildingUnlockPending: inventorySupported },
    player,
    owned,
    pending
  };
}

export async function playerCustomizationGrantState(db, id) {
  const player = await resolvePlayerMutationTarget(db, id);
  const inventoryColumns = await tableExists(db, "inventories") ? await columnsFor(db, "inventories") : new Set();
  const itemColumns = await tableExists(db, "items") ? await columnsFor(db, "items") : new Set();
  const pendingSupported = ["id", "actor_id"].every((column) => inventoryColumns.has(column)) &&
    ["inventory_id", "template_id"].every((column) => itemColumns.has(column));
  let pending = [];
  if (pendingSupported) {
    const result = await db.query(`
      select distinct i.template_id
      from dune.inventories inv
      join dune.items i on i.inventory_id = inv.id
      where inv.actor_id = $1
        and i.template_id is not null`, [player.actorId]);
    pending = result.rows.map((item) => String(item.template_id || "")).filter(Boolean);
  }
  const ownership = await db.query(`
    select properties->'CustomizationLibraryActorComponent'->'m_UnlockedCustomizationSerializableList'->'m_UnlockedCustomizationIds' as customizations
    from dune.actors where id = $1`, [player.actorId]);
  const customizations = ownership.rows[0]?.customizations;
  const owned = Array.isArray(customizations)
    ? customizations.map((entry) => entry?.m_CustomizationId).filter((itemId) => isDirectCustomizationUnlock({ itemId })) : [];
  return {
    capabilities: { customizationOwnership: false, customizationPending: pendingSupported },
    player,
    owned,
    pending
  };
}

export async function unlockPlayerCustomization(db, id, { itemId }) {
  if (!isDirectCustomizationUnlock({ itemId })) throw new Error("Select a verified event customization.");
  return db.transaction(async (tx) => {
    // Lock the actor before resolving live status and reading the current list.
    const current = await tx.query(`
      select properties->'CustomizationLibraryActorComponent'->'m_UnlockedCustomizationSerializableList'->'m_UnlockedCustomizationIds' as customizations
      from dune.actors where id = $1 for update`, [intParam(id, "player id", 1)]);
    const player = await resolvePlayerMutationTarget(tx, id);
    requireOfflinePlayer(player, "Event customization unlocks");
    const customizations = current.rows[0]?.customizations;
    if (!Array.isArray(customizations)) throw new UnsupportedCapabilityError("This character has no supported customization unlock list.");
    if (customizations.some((entry) => entry?.m_CustomizationId === itemId)) {
      return { ok: true, alreadyUnlocked: true, itemId };
    }
    await tx.query(`
      update dune.actors set properties = jsonb_set(properties,
        '{CustomizationLibraryActorComponent,m_UnlockedCustomizationSerializableList,m_UnlockedCustomizationIds}', $2::jsonb, false)
      where id = $1`, [player.actorId, JSON.stringify([...customizations, { m_CustomizationId: itemId }])]);
    return { ok: true, alreadyUnlocked: false, itemId };
  });
}

export async function unlockResearchItem(db, id, { itemKey }) {
  await requireCapability(await supportsResearchItems(db), "Research unlocks require dune.actors.properties with TechKnowledgePlayerComponent.");
  const safeItemKey = validateResearchKey(itemKey);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    requireOfflinePlayer(player, "Research unlocks");
    return unlockResearchItemWithin(tx, player, safeItemKey);
  });
}

// The unlock itself, for a caller that already holds the transaction and has
// resolved and offline-checked the player. Shared by the single unlock and by
// unlockAllResearchItems so the two cannot drift.
async function unlockResearchItemWithin(tx, player, safeItemKey, { verifyKnown = true } = {}) {
  // A key taken from the research listing already exists in the game database
  // (the listing is built from the same data), so the bulk path skips this
  // whole-table scan instead of repeating it once per key.
  if (verifyKnown) {
    const known = await tx.query(`
      select exists (
        select 1
        from dune.actors a
        cross join lateral jsonb_array_elements(coalesce(a.properties->'TechKnowledgePlayerComponent'->'m_TechKnowledge'->'m_TechKnowledgeData', '[]'::jsonb)) item
        where item->>'ItemKey' = $1
      ) as exists`, [safeItemKey]);
    if (!known.rows[0]?.exists) throw new Error(`Research key ${safeItemKey} was not found in the game database.`);
  }
  const current = await tx.query(`
    select properties->'TechKnowledgePlayerComponent'->'m_TechKnowledge'->'m_TechKnowledgeData' as items
    from dune.actors
    where id = $1 and properties ? 'TechKnowledgePlayerComponent'
    for update`, [player.actorId]);
  if (!current.rows.length) throw new UnsupportedCapabilityError(`TechKnowledgePlayerComponent not found for player ${player.actorId}.`);
  const items = Array.isArray(current.rows[0]?.items) ? current.rows[0].items : [];
  refuseGameLockedResearch([safeItemKey], items);
  let alreadyUnlocked = false;
  let found = false;
  const nextItems = items.map((item) => {
    if (item?.ItemKey !== safeItemKey) return item;
    found = true;
    alreadyUnlocked = item.UnlockedState === "Purchased";
    return { ...item, bIsNewEntry: false, UnlockedState: "Purchased" };
  });
  if (!found) {
    nextItems.push({ ItemKey: safeItemKey, bIsNewEntry: false, UnlockedState: "Purchased" });
  }
  const unlock = linkedResearchUnlock(safeItemKey);
  if (!unlock.id) {
    throw new Error(`Research group ${safeItemKey} cannot be unlocked directly because it does not identify one buildable unlock. Unlock its individual Recipe or Building entries instead.`);
  }
  const materialized = unlock.kind === "building"
    ? await materializeResearchBuildingUnlock(tx, player.playerStateId, unlock.id, unlock.pieceId)
    : await materializeResearchCraftingRecipe(tx, player.actorId, unlock.id);
  await tx.query(`
    update dune.actors
    set properties = jsonb_set(properties, '{TechKnowledgePlayerComponent,m_TechKnowledge,m_TechKnowledgeData}', $2::jsonb, true)
    where id = $1 and properties ? 'TechKnowledgePlayerComponent'`, [player.actorId, JSON.stringify(nextItems)]);
  return {
    ok: true,
    player,
    itemKey: safeItemKey,
    alreadyUnlocked,
    unlockKind: unlock.kind,
    unlockId: unlock.id,
    unlockMaterialized: true,
    recipeId: unlock.kind === "recipe" ? unlock.id : "",
    recipeMaterialized: unlock.kind === "recipe" ? materialized.recipeUnlocked : false,
    recipeAdded: unlock.kind === "recipe" ? materialized.recipeAdded : false,
    buildingUnlockId: unlock.kind === "building" ? unlock.id : "",
    buildingPieceId: unlock.kind === "building" ? unlock.pieceId : "",
    buildingProgressionUpdated: unlock.kind === "building" ? materialized.progressionUpdated : false,
    repairedRecipe: Boolean(unlock.kind === "recipe" && alreadyUnlocked && materialized.recipeAdded),
    repairedUnlock: Boolean(alreadyUnlocked && materialized.added)
  };
}

// Lets a route refuse an unsupported database or an online player before it
// spends a backup on a bulk write that would be rejected anyway. The write repeats the check in its own
// transaction, so this is never trusted as authorization.
export async function preflightBulkUnlock(db, id, kind, actionName) {
  if (kind === "research") {
    await requireCapability(await supportsResearchItems(db), "Research unlocks require dune.actors.properties with TechKnowledgePlayerComponent.");
  } else {
    await requireCapability(await supportsCraftingRecipes(db), "Crafting recipes require dune.actors.properties with CraftingRecipesLibraryActorComponent.");
    if (!craftingRecipeCatalog().length) throw new UnsupportedCapabilityError("The crafting recipe catalog could not be loaded, so nothing was unlocked.");
  }
  requireOfflinePlayer(await resolvePlayerMutationTarget(db, id), actionName);
}

// Unlocks every unlockable research key the player is missing, or has bought
// without its linked recipe/building set, in one all-or-nothing transaction.
// Group markers have no single linked unlock and cannot be unlocked directly,
// so they are skipped and named in the result instead of failing the batch.
export async function unlockAllResearchItems(db, id) {
  await requireCapability(await supportsResearchItems(db), "Research unlocks require dune.actors.properties with TechKnowledgePlayerComponent.");
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    requireOfflinePlayer(player, "Research unlocks");
    const listing = await playerResearchItems(tx, id);
    const skippedGroups = [];
    const skippedUnsupported = [];
    const pending = [];
    let groupMarkers = 0;
    // A building-kind key needs the player's building_progression row. Without
    // one (or on a schema that has none) the single unlock refuses, which would
    // abort the whole batch, so those keys are skipped and named instead.
    const progressionRow = player.playerStateId && await tableExists(tx, "building_progression")
      ? (await tx.query("select 1 from dune.building_progression where character_id = $1 limit 1", [player.playerStateId])).rowCount > 0
      : false;
    for (const row of listing.rows) {
      if (row.unlockKind === "group") {
        groupMarkers += 1;
        if (row.unlockedState !== "Purchased") skippedGroups.push(row.itemKey);
        continue;
      }
      if (row.unlockedState === "Purchased" && row.unlockMaterialized !== false) continue;
      // A game-locked entry cannot be unlocked here; naming it keeps one locked key from aborting the batch.
      if (row.locked || (row.unlockKind === "building" && (!row.actionable || !progressionRow))) {
        skippedUnsupported.push(row.itemKey);
        continue;
      }
      pending.push(row.itemKey);
    }
    let unlocked = 0;
    let repaired = 0;
    for (const itemKey of pending) {
      const result = await unlockResearchItemWithin(tx, player, itemKey, { verifyKnown: false });
      if (result.alreadyUnlocked) repaired += 1; else unlocked += 1;
    }
    return {
      ok: true,
      player,
      total: listing.rows.length,
      unlocked,
      repaired,
      alreadyUnlocked: listing.rows.length - groupMarkers - skippedUnsupported.length - pending.length,
      groupMarkers,
      skippedGroups,
      skippedUnsupported
    };
  }, { queryTimeoutMs: 120000 });
}

// Unlocks the pieces of one group card of the Water Discipline tab in one transaction: either every piece that can be unlocked is
// written, or (on any error) nothing is. A piece that is already purchased and materialized, locked by the game, or not in the
// game data is left as it is and counted. When every piece is purchased afterwards the group's own DA_GRP_* node is set to
// Purchased, as the journey path does when a group's recipes are all known (see journeyTechGroups).
export async function unlockResearchGroup(db, id, { groupKey }) {
  await requireCapability(await supportsResearchItems(db), "Research unlocks require dune.actors.properties with TechKnowledgePlayerComponent.");
  const safeGroupKey = validateResearchKey(groupKey);
  const members = researchStackMembers(safeGroupKey);
  if (!members.length) throw new Error(`Research entry ${safeGroupKey} is not a group card of the Water Discipline tab.`);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    requireOfflinePlayer(player, "Research unlocks");
    const current = await tx.query(`
      select properties->'TechKnowledgePlayerComponent'->'m_TechKnowledge'->'m_TechKnowledgeData' as items
      from dune.actors
      where id = $1 and properties ? 'TechKnowledgePlayerComponent'
      for update`, [player.actorId]);
    if (!current.rows.length) throw new UnsupportedCapabilityError(`TechKnowledgePlayerComponent not found for player ${player.actorId}.`);
    const items = Array.isArray(current.rows[0]?.items) ? current.rows[0].items : [];
    const known = await scanKnownResearchKeys(tx, [safeGroupKey, ...members]);
    for (const item of items) if (item?.ItemKey) known.add(item.ItemKey);
    const groupMembers = researchGroupMemberMap();
    const lockContext = { items, groupMembers };
    // A group the game keeps locked is refused as a whole. A single piece the game keeps locked is left out and counted.
    const groupLock = findResearchLock([safeGroupKey], lockContext);
    if (groupLock) throw researchLockError(groupLock);
    const stateOf = new Map(items.filter((item) => item?.ItemKey).map((item) => [item.ItemKey, item.UnlockedState]));
    const outcome = { unlocked: [], repaired: [], alreadyUnlocked: [], skippedLocked: [], skippedMissing: [] };
    let nextItems = items;
    for (const member of members) {
      if (findResearchLock([member], lockContext)) { outcome.skippedLocked.push(member); continue; }
      const unlock = linkedResearchUnlock(member);
      if (!known.has(member) || !unlock.id) { outcome.skippedMissing.push(member); continue; }
      const materialized = unlock.kind === "building"
        ? await materializeResearchBuildingUnlock(tx, player.playerStateId, unlock.id, unlock.pieceId)
        : await materializeResearchCraftingRecipe(tx, player.actorId, unlock.id);
      const added = unlock.kind === "building" ? materialized.added : materialized.recipeAdded;
      const wasPurchased = stateOf.get(member) === "Purchased";
      if (wasPurchased && !added) { outcome.alreadyUnlocked.push(member); continue; }
      (wasPurchased ? outcome.repaired : outcome.unlocked).push(member);
      nextItems = markResearchPurchased(nextItems, member).items;
    }
    const complete = !outcome.skippedLocked.length && !outcome.skippedMissing.length;
    const marked = complete ? markResearchPurchased(nextItems, safeGroupKey) : { items: nextItems, changed: false };
    nextItems = marked.items;
    const changed = Boolean(outcome.unlocked.length || outcome.repaired.length || marked.changed);
    if (changed) {
      await tx.query(`
        update dune.actors
        set properties = jsonb_set(properties, '{TechKnowledgePlayerComponent,m_TechKnowledge,m_TechKnowledgeData}', $2::jsonb, true)
        where id = $1 and properties ? 'TechKnowledgePlayerComponent'`, [player.actorId, JSON.stringify(nextItems)]);
    }
    return {
      ok: true,
      player,
      groupKey: safeGroupKey,
      changed,
      ...outcome,
      leftOut: outcome.skippedLocked.length + outcome.skippedMissing.length,
      groupMarked: marked.changed
    };
  });
}

// items with the entry set to Purchased (appended when the list has no such entry), as grantJourneyTechRecipe writes it.
function markResearchPurchased(items, key) {
  let found = false;
  let changed = false;
  const next = items.map((item) => {
    if (item?.ItemKey !== key) return item;
    found = true;
    if (item.UnlockedState === "Purchased" && item.bIsNewEntry === false) return item;
    changed = true;
    return { ...item, bIsNewEntry: false, UnlockedState: "Purchased" };
  });
  if (!found) {
    changed = true;
    next.push({ ItemKey: key, bIsNewEntry: false, UnlockedState: "Purchased" });
  }
  return { items: changed ? next : items, changed };
}
export async function playerJourney(db, id, journeyTagsData = {}) {
  const schema = await journeyIdentitySchema(db);
  await requireCapability(await supportsJourneySchema(db, schema), "Journey data is unavailable for this game database schema.");
  const player = await resolvePlayerMutationTarget(db, id);
  const journeyIdColumn = quoteIdentifier(schema.journeyIdColumn);
  const tagIdColumn = quoteIdentifier(schema.tagIdColumn);
  const journeyIdentityId = playerJourneyIdentity(player, schema.journeyIdColumn);
  const tagIdentityId = playerJourneyIdentity(player, schema.tagIdColumn);
  const tagMap = journeyTagsData?.journey_node_tags || {};
  const journeyAliases = journeyTagsData?.journey_aliases || {};
  const contractTags = journeyTagsData?.contract_tags || {};
  const contractAliases = journeyTagsData?.contract_aliases || {};
  const taggedNodeIds = Object.keys(tagMap).sort((a, b) => a.localeCompare(b));
  const discovered = await db.query(`
    select story_node_id
    from dune.journey_story_node
    where story_node_id not like 'DA_Dunipedia_%'
    group by story_node_id
    order by story_node_id`);
  const discoveredNodeIds = discovered.rows.map((row) => String(row.story_node_id || "")).filter(Boolean);
  const catalogNodeIds = Object.keys(journeyAliases);
  const knownNodeIds = [...new Set([...catalogNodeIds, ...taggedNodeIds, ...discoveredNodeIds])]
    .sort((a, b) => compareJourneyCatalogOrder(a, b, journeyTagsData));
  const contractNodeIds = Object.values(contractAliases).filter(Boolean).sort((a, b) => String(a).localeCompare(String(b)));
  const codex = await db.query(`
    select story_node_id
    from dune.journey_story_node
    where story_node_id like 'DA_Dunipedia_%'
    group by story_node_id
    order by story_node_id`);
  const playerNodes = await db.query(`
    select story_node_id,
           complete_condition_state = 'true'::jsonb as is_complete,
           reveal_condition_state = 'true'::jsonb as is_revealed,
           coalesce(has_pending_reward, false) as has_pending_reward
    from dune.journey_story_node
    where ${journeyIdColumn} = $1`, [journeyIdentityId]);
  const playerTags = await db.query(`select tag from dune.player_tags where ${tagIdColumn} = $1`, [tagIdentityId]);
  const state = new Map(playerNodes.rows.map((row) => [row.story_node_id, {
    complete: Boolean(row.is_complete),
    revealed: Boolean(row.is_revealed),
    pendingReward: Boolean(row.has_pending_reward)
  }]));
  const tagState = new Set(playerTags.rows.map((row) => String(row.tag || "")));
  const tutorialRows = await db.query(`
    select t.id,
           t.name,
           tp.tutorial_state
    from dune.tutorials t
    left join dune.tutorial_per_player tp on tp.tutorial_id = t.id and tp.player_id = $1
    order by t.name`, [player.controllerId]);

  const storyRows = knownNodeIds.filter((nodeId) => journeyGroup(nodeId) === "story").map((nodeId) => journeyNodeRow(nodeId, "Story", state, tagMap, knownNodeIds, journeyAliases));
  const journeyContractRows = knownNodeIds.filter((nodeId) => journeyGroup(nodeId) === "contract").map((nodeId) => journeyNodeRow(nodeId, "Contract", state, tagMap, knownNodeIds, journeyAliases));
  const contractRows = [
    ...journeyContractRows,
    ...contractNodeIds.map((nodeId) => contractNodeRow(String(nodeId), contractTags, contractAliases, tagState))
  ].sort((a, b) => a.rawName.localeCompare(b.rawName));
  const codexIds = codex.rows.map((row) => row.story_node_id).filter(Boolean);
  const codexRows = codexIds.map((nodeId) => journeyNodeRow(nodeId, "Codex", state, {}, codexIds, journeyAliases));
  const tutorial = tutorialRows.rows.map((row) => {
    const legacyState = tutorialStateToLegacyNumber(row.tutorial_state);
    return {
      id: String(row.id),
      name: journeyDisplayName(row.name),
      rawName: String(row.name || ""),
      category: "Tutorial",
      depth: 0,
      parentId: "",
      status: tutorialStatus(legacyState),
      complete: legacyState === 2,
      state: legacyState,
      tags: 0
    };
  });
  return { capabilities: { journey: true }, player, rows: { story: storyRows, contract: contractRows, codex: codexRows, tutorial } };
}

function portalMarketEntry(entry, extra = {}) {
  return {
    orderId: String(entry?.orderId || ""),
    templateId: String(entry?.templateId || ""),
    displayName: String(entry?.displayName || ""),
    qualityLevel: String(entry?.qualityLevel || ""),
    itemPrice: String(entry?.itemPrice || ""),
    stackSize: String(entry?.stackSize || ""),
    maxUnitPrice: String(entry?.maxUnitPrice || ""),
    resultCode: Number.isInteger(entry?.resultCode) ? entry.resultCode : -1,
    resultLabel: String(entry?.resultLabel || "unknown"),
    detail: String(entry?.detail || ""),
    ...extra
  };
}

function portalMarketForIdentity(identity, market) {
  if (!market || typeof market !== "object") return null;
  const ownerIds = new Set([identity.actor_id, identity.controller_id, identity.account_id]
    .map((value) => String(value || ""))
    .filter(Boolean));
  const owns = (entry) => ownerIds.has(String(entry?.sellerActorId || ""));
  const matchingListings = (Array.isArray(market.listings) ? market.listings : []).filter(owns);
  const listings = matchingListings.slice(0, 250).map((entry) => portalMarketEntry(entry));
  const history = [];
  for (const batch of Array.isArray(market.batches) ? market.batches : []) {
    for (const entry of Array.isArray(batch?.entries) ? batch.entries : []) {
      if (!owns(entry)) continue;
      history.push(portalMarketEntry(entry, {
        at: String(batch.at || ""),
        source: String(batch.source || "")
      }));
      if (history.length >= 100) break;
    }
    if (history.length >= 100) break;
  }
  return {
    available: market.available === true,
    configured: market.configured === true,
    enabled: market.enabled === true,
    exchangeId: String(market.exchangeId || ""),
    buybackPercent: Number(market.buybackPercent) || 0,
    buybackPriceBasis: String(market.buybackPriceBasis || ""),
    maxBuys: Number(market.maxBuys) || 0,
    evaluatedAt: String(market.evaluatedAt || ""),
    listings,
    listingsTruncated: matchingListings.length > listings.length,
    history
  };
}

function portalExchangeOverview(market) {
  if (!market || typeof market !== "object") return null;
  if (market.overview && typeof market.overview === "object") {
    return {
      available: market.overview.available === true,
      evaluatedAt: String(market.overview.evaluatedAt || ""),
      items: (Array.isArray(market.overview.items) ? market.overview.items : []).map((row) => ({
        templateId: String(row?.templateId || ""),
        displayName: String(row?.displayName || row?.templateId || "Unknown Item"),
        qualityLevel: String(row?.qualityLevel || ""),
        listingCount: Math.max(0, Number(row?.listingCount) || 0),
        totalUnits: Math.max(0, Number(row?.totalUnits) || 0),
        lowestPrice: String(row?.lowestPrice || ""),
        highestPrice: String(row?.highestPrice || ""),
        maxUnitPrice: String(row?.maxUnitPrice || "")
      }))
    };
  }
  const groups = new Map();
  for (const entry of Array.isArray(market.listings) ? market.listings : []) {
    const templateId = String(entry?.templateId || "");
    const displayName = String(entry?.displayName || templateId || "Unknown Item");
    const key = `${templateId}\u0000${String(entry?.qualityLevel || "")}`;
    const price = Number(entry?.itemPrice);
    const quantity = Math.max(0, Number(entry?.stackSize) || 0);
    if (!Number.isFinite(price) || price < 0) continue;
    const row = groups.get(key) || {
      templateId,
      displayName,
      qualityLevel: String(entry?.qualityLevel || ""),
      listingCount: 0,
      totalUnits: 0,
      lowestPrice: price,
      highestPrice: price,
      maxUnitPrice: Number(entry?.maxUnitPrice) || 0
    };
    row.listingCount += 1;
    row.totalUnits += quantity;
    row.lowestPrice = Math.min(row.lowestPrice, price);
    row.highestPrice = Math.max(row.highestPrice, price);
    row.maxUnitPrice = Math.max(row.maxUnitPrice, Number(entry?.maxUnitPrice) || 0);
    groups.set(key, row);
  }
  return {
    available: market.available === true,
    evaluatedAt: String(market.evaluatedAt || ""),
    items: [...groups.values()]
      .sort((left, right) => right.listingCount - left.listingCount || left.displayName.localeCompare(right.displayName))
      .slice(0, 100)
  };
}

// A totem is the logical claim. A live claim can own several building rows,
// so use the same oldest building ID as the Console's Bases tab.
const PORTAL_OWNED_CLAIMS_SQL = `
  select a.id actor_id, min(bi.building_id) base_id, a.partition_id,
         coalesce(a.map, '') map, a.transform, ${BASE_NAME_SQL} name,
         ${BASE_TYPE_SQL} base_type, count(distinct (bi.building_id, bi.instance_id))::int piece_count
  from dune.permission_actor_rank par
  join dune.actors a on a.id = par.permission_actor_id
  join dune.totems t on t.id = a.id
  join dune.actor_fgl_entities f on f.actor_id = a.id
  join dune.building_instances bi on bi.owner_entity_id = f.entity_id
  join dune.buildings b on b.id = bi.building_id
  left join dune.permission_actor pa on pa.actor_id = a.id
  where par.player_id = $1 and par.rank = ${PERMISSION_OWNER_RANK}
    and a.partition_id > 0 and a.transform is not null
  group by a.id, a.class, a.partition_id, a.map, a.transform, pa.actor_name`;

async function portalOwnedBases(db, playerControllerId) {
  const result = await db.query(`
    with owned_claims as (${PORTAL_OWNED_CLAIMS_SQL})
    select c.base_id::text, c.name, c.base_type, c.partition_id, c.map, c.piece_count,
           ((c.transform).location).x x, ((c.transform).location).y y, ((c.transform).location).z z,
           (select count(distinct p.id) from dune.actor_fgl_entities f
             join dune.placeables p on p.owner_entity_id=f.entity_id
             join dune.actors a on a.id=p.id and a.partition_id=c.partition_id
             where f.actor_id=c.actor_id and p.is_hologram=false)::int placeable_count
    from owned_claims c
    order by lower(c.name), c.base_id`, [playerControllerId]);
  return result.rows || [];
}

const PORTAL_STORAGE_MAX_ROWS = 2000;
const PORTAL_STORAGE_MAX_BYTES = 400 * 1024;

function portalStorageName(value) {
  return String(value || "").replace(/^ph[_\s-]+/i, "").replace(/_Placeable$/i, "")
    .replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/_/g, " ").trim().slice(0, 120);
}

export async function portalStorage(db, playerControllerId, ownerName = "") {
  const result = await db.query(`
    with owned_claims as (${PORTAL_OWNED_CLAIMS_SQL}), owned_containers as (
      select distinct on (p.id) p.id, p.building_type, pa.actor_name container_name,
        c.base_id::text, c.name base_name, c.partition_id, coalesce(nullif(a.map, ''), c.map) map
      from owned_claims c
      join dune.actor_fgl_entities f on f.actor_id=c.actor_id
      join dune.placeables p on p.owner_entity_id=f.entity_id and p.is_hologram=false
      join dune.actors a on a.id=p.id and a.partition_id=c.partition_id
      left join dune.permission_actor pa on pa.actor_id=p.id
      where exists (select 1 from dune.inventories inv where inv.actor_id=p.id and inv.max_item_count>=0)
      order by p.id, c.base_id
    ), item_rows as (
      select oc.id, lower(i.template_id) template_id, min(i.template_id) original_template_id,
        coalesce(i.quality_level,0)::int quality_level,
        count(*)::int stack_count,coalesce(sum(i.stack_size),0)::bigint quantity
      from owned_containers oc
      join dune.inventories inv on inv.actor_id=oc.id and inv.max_item_count>=0
      join dune.items i on i.inventory_id=inv.id
      where nullif(i.template_id, '') is not null
      group by oc.id, lower(i.template_id), coalesce(i.quality_level,0)
    ), container_totals as (
      select id, count(*)::int item_types, sum(quantity) total_quantity
      from item_rows group by id
    ), ranked as (
      select oc.*, i.template_id, i.original_template_id, i.quality_level, i.stack_count, i.quantity,
             coalesce(ct.item_types,0) item_types, coalesce(ct.total_quantity,0) container_quantity,
             row_number() over (partition by oc.id order by i.template_id, i.quality_level) row_in_container
      from owned_containers oc
      left join item_rows i on i.id=oc.id
      left join container_totals ct on ct.id=oc.id
    ), page as (
      select * from ranked order by row_in_container, base_id, id, template_id, quality_level limit $2
    ), totals as (
      select (select count(*) from item_rows)::int total_item_rows,
             (select count(*) from owned_containers)::int total_containers,
             (select coalesce(sum(quantity),0) from item_rows) total_quantity
    )
    select page.*, page.id::text as container_id, totals.*
    from totals left join page on true
    order by row_in_container, base_id, id, template_id, quality_level`, [playerControllerId, PORTAL_STORAGE_MAX_ROWS]);
  const containers = new Map();
  const items = [];
  let remainingBytes = PORTAL_STORAGE_MAX_BYTES;
  const totalItemRows = Number(result.rows?.[0]?.total_item_rows) || 0;
  const totalContainers = Number(result.rows?.[0]?.total_containers) || 0;
  const totalQuantity = Number(result.rows?.[0]?.total_quantity) || 0;
  const itemMetadata = adminItemMetadata();
  for (const row of result.rows || []) {
    if (!row.container_id) continue;
    const id = String(row.container_id), existing = containers.get(id);
    const buildingType = String(row.building_type || "");
    const typeName = BASE_INVENTORY_TYPES.storage.buildingTypes[buildingType.toLowerCase()] || portalStorageName(buildingType) || "Storage";
    const container = existing || {
      id, name: portalCustomActorName(row.container_name).slice(0, 120) || typeName,
      typeName, map: String(row.map || "").slice(0, 120), partitionId: Number(row.partition_id) || 0,
      baseId: String(row.base_id), baseName: String(row.base_name || "").slice(0, 120),
      ownerId: String(playerControllerId), ownerName: String(ownerName || "").slice(0, 120),
      itemTypes: Number(row.item_types) || 0, totalQuantity: Number(row.container_quantity) || 0
    };
    const templateId = String(row.template_id || "");
    const label = itemMetadata.get(row.original_template_id)?.name;
    const item = templateId ? {
      containerId: id, containerName: container.name, map: container.map, templateId,
      displayName: portalStorageName(label || row.original_template_id || templateId),
      qualityLevel: Number(row.quality_level) || 0, stackCount: Number(row.stack_count) || 0,
      quantity: Number(row.quantity) || 0
    } : null;
    const bytes = (existing ? 0 : Buffer.byteLength(JSON.stringify(container)) + 1) +
      (item ? Buffer.byteLength(JSON.stringify(item)) + 1 : 0);
    if (bytes > remainingBytes) break;
    remainingBytes -= bytes;
    if (!existing) containers.set(id, container);
    if (item) items.push(item);
  }
  const omittedItemRows = totalItemRows - items.length;
  const omittedContainers = totalContainers - containers.size;
  return {
    truncated: omittedItemRows > 0 || omittedContainers > 0,
    totalItemRows, totalContainers, totalQuantity, omittedItemRows, omittedContainers,
    containers: [...containers.values()], items
  };
}

export async function portalLandsraad(db, playerControllerId) {
  const overview = await landsraadOverview(db);
  if (overview?.capabilities?.landsraad !== true) return null;
  let contributions = [];
  if (overview.capabilities.playerContributions) {
    contributions = (await db.query(`
      select task_id::text "taskId",coalesce(amount,0)::real amount
      from dune.landsraad_task_player_contributions
      where player_id=$1
      order by task_id`, [playerControllerId])).rows || [];
  }
  return {
    term: overview.term,
    tasks: overview.tasks,
    rewards: overview.rewards,
    contributions: contributions.map((row) => ({ taskId: String(row.taskId || row.task_id || ""), amount: Number(row.amount) || 0 }))
  };
}

function portalHomeSietch(identity, configuredNames = {}) {
  const dimensionIndex = Number(identity.home_sietch_dimension_index);
  if (!Number.isInteger(dimensionIndex) || dimensionIndex < 0) return null;
  const partitionId = Number(identity.home_sietch_partition_id) || 0;
  const configuredName = String(configuredNames?.[String(partitionId)] || "").trim();
  const label = String(identity.home_sietch_label || "").trim();
  const name = configuredName || (label
    ? (/^sietch\b/i.test(label) ? label : `Sietch ${label}`)
    : dimensionIndex === 0
      ? "Sietch Abbir"
      : dimensionIndex === 1
        ? "Sietch Alraab"
        : `Sietch ${dimensionIndex + 1}`);
  return { name, partitionId, dimensionIndex };
}

// Answer directory membership probes without returning character names, actor
// ids, or any other player data. Steam ids are hashed locally and only hashes
// explicitly requested by the authenticated directory are compared.
export async function playerServerMemberships(db, requestedAccountHashes) {
  const requested = new Set((Array.isArray(requestedAccountHashes) ? requestedAccountHashes : [])
    .map((value) => String(value || "").toLowerCase())
    .filter((value) => /^[0-9a-f]{64}$/.test(value))
    .slice(0, 250));
  if (!requested.size) return [];

  const identities = await db.query(`
    select distinct ac.platform_id,
           ps.player_controller_id::text as player_controller_id,
           ps.player_pawn_id::text as player_pawn_id
    from dune.accounts ac
    join dune.player_state ps on ps.account_id=ac.id
    join dune.actors pawn on pawn.id=ps.player_pawn_id
    where lower(coalesce(ac.platform_name,''))='steam'
      and ac.platform_id ~ '^[0-9]{17}$'`);
  const levels = await leadershipLevels(db).catch(() => new Map());
  const found = new Map();
  for (const row of identities.rows || []) {
    const accountHash = createHash("sha256").update(String(row.platform_id)).digest("hex");
    if (!requested.has(accountHash)) continue;
    const level = Math.min(200, Math.max(0, Number(
      levels.get(String(row.player_controller_id))
      || levels.get(String(row.player_pawn_id))
      || 0
    ) || 0));
    found.set(accountHash, Math.max(found.get(accountHash) || 0, level));
  }
  return [...requested].map((accountHash) => found.has(accountHash)
    ? { accountHash, found: true, level: found.get(accountHash) }
    : { accountHash, found: false, level: null });
}

// Build private, read-only snapshots only for Steam identities requested by the
// directory. Raw platform IDs and local Market Bot seller IDs never leave the
// battlegroup.
export async function playerPortalSnapshots(db, requestedAccountHashes, journeyTagsData = {}, skillModulesData = [], marketSnapshot = null, portalContext = {}) {
  const requested = new Set((Array.isArray(requestedAccountHashes) ? requestedAccountHashes : [])
    .map((value) => String(value || "").toLowerCase())
    .filter((value) => /^[0-9a-f]{64}$/.test(value))
    .slice(0, 25));
  if (!requested.size) return [];

  const identities = await db.query(`
    select distinct on (ac.id)
      ac.id::text account_id, ac.platform_id,
      ps.character_name, ps.player_controller_id::text controller_id,
      ps.player_pawn_id::text actor_id, ps.online_status::text online_status,
      coalesce(ps.last_avatar_activity, ps.last_login_time) last_seen,
      coalesce(ps.home_dimension_index, -1) home_sietch_dimension_index,
      coalesce(home_sietch.partition_id, 0) home_sietch_partition_id,
      coalesce(home_sietch.label, '') home_sietch_label,
      coalesce(a.map, '') player_map, coalesce(a.partition_id, 0) player_partition_id,
      ((a.transform).location).x player_x,
      ((a.transform).location).y player_y,
      ((a.transform).location).z player_z
    from dune.accounts ac
    join dune.player_state ps on ps.account_id=ac.id
    join dune.actors a on a.id=ps.player_pawn_id
    left join lateral (
      select wp.partition_id, wp.label
      from dune.world_partition wp
      where lower(wp.map)=lower('Survival_1')
        and wp.dimension_index=ps.home_dimension_index
      order by wp.partition_id
      limit 1
    ) home_sietch on true
    where lower(coalesce(ac.platform_name,''))='steam'
      and ac.platform_id ~ '^[0-9]{17}$'
      and ps.player_pawn_id is not null
    order by ac.id, ps.last_avatar_activity desc nulls last`);
  const matched = identities.rows.map((row) => ({
    ...row,
    accountHash: createHash("sha256").update(String(row.platform_id)).digest("hex")
  })).filter((row) => requested.has(row.accountHash));
  if (!matched.length) return [...requested].map((accountHash) => ({ accountHash, found: false }));

  const leadership = await addonLeadershipPlayers(db).catch(() => ({ rows: [] }));
  const leaders = new Map((leadership.rows || []).map((row) => [String(row.actorId), row]));
  const snapshots = [];
  for (const identity of matched) {
    const actorId = Number(identity.actor_id);
    const controllerId = Number(identity.controller_id);
    const [currency, factions, specs, crafting, research, journeys, bases, intel, keystones, blueprints, vehicles, guild, storage, landsraad, ice] = await Promise.all([
      playerCurrency(db, actorId).catch(() => ({ rows: [] })),
      playerFactions(db, actorId).catch(() => ({ rows: [] })),
      playerSpecs(db, actorId).catch(() => ({ rows: [], skillModules: [] })),
      playerCraftingRecipes(db, actorId).catch(() => ({ rows: [] })),
      playerResearchItems(db, actorId).catch(() => ({ rows: [] })),
      playerJourney(db, actorId, journeyTagsData).catch(() => ({ rows: {} })),
      portalOwnedBases(db, identity.controller_id).catch(() => []),
      db.query(`select coalesce((properties->'TechKnowledgePlayerComponent'->>'m_TechKnowledgePoints')::bigint,0)::text intel from dune.actors where id=$1`, [actorId]).catch(() => ({ rows: [] })),
      db.query(`select keystone_id::text from dune.purchased_specialization_keystones where player_id=$1 order by keystone_id`, [controllerId]).catch(() => ({ rows: [] })),
      db.query(`select id::text,item_id::text,building_blueprint_map from dune.building_blueprints where player_id=$1 order by id`, [controllerId]).catch(() => ({ rows: [] })),
      portalVehicles(db, [actorId, controllerId, Number(identity.account_id)]).catch(() => ({ rows: [] })),
      portalGuild(db, identity).catch(() => null),
      portalStorage(db, identity.controller_id, identity.character_name).catch(() => ({ containers: [], items: [], available: false })),
      portalLandsraad(db, controllerId).catch(() => null),
      portalContext.includeProcessedIce ? playerProcessedIceTotal(db, actorId).catch(() => null) : null
    ]);
    const leader = leaders.get(String(actorId)) || {};
    const baseRows = bases;
    const fuelByBase = await portalGeneratorFuel(db, baseRows.map((base) => base.base_id)).catch(() => new Map());
    const waterByBase = new Map(await Promise.all(baseRows.map(async (base) => {
      const water = await baseWater(db, base.base_id).catch(() => ({
        supported: false,
        reason: "Water storage could not be read from this server.",
        containers: []
      }));
      return [String(base.base_id), water];
    })));
    const skillModules = (specs.skillModules || []).map((skill) => portalSkillRow(skill, skillModulesData));
    const journeyRows = Object.values(journeys.rows || {}).flat();
    const unlockedCrafting = (crafting.rows || []).filter((row) => row.unlocked);
    const unlockedResearch = (research.rows || []).filter((row) => row.unlocked);
    const solaris = (currency.rows || []).find((row) => Number(row.currency_id) === 0)?.balance || 0;

    snapshots.push({
      accountHash: identity.accountHash,
      found: true,
      data: {
        overview: {
          characterName: identity.character_name || "Unknown Player",
          level: Math.min(200, Math.max(0, Number(leader.level) || 0)),
          faction: leader.faction || "Unassigned",
          guild: leader.guild || "Unavailable",
          online: String(identity.online_status || "").toLowerCase() === "online",
          lastSeen: identity.last_seen || "",
          homeSietch: portalHomeSietch(identity, portalContext.sietchNames),
          map: identity.player_map || "",
          partitionId: Number(identity.player_partition_id) || 0,
          x: Number(identity.player_x) || 0,
          y: Number(identity.player_y) || 0,
          z: Number(identity.player_z) || 0
        },
        wallet: {
          solaris: Number(solaris) || 0,
          intel: Number(intel.rows[0]?.intel) || 0,
          ...(ice?.capabilities?.processedIce === true && Number.isSafeInteger(ice.total) && ice.total >= 0
            ? { processedIce: ice.total } : {}),
          factionReputation: (factions.rows || []).map((row) => ({
            faction: row.faction_name || `Faction ${row.faction_id}`,
            reputation: Number(row.reputation_amount) || 0
          }))
        },
        specializations: {
          tracks: (specs.rows || []).map((row) => ({ name: row.track_type, level: Math.floor(Number(row.level) || 0), xp: Number(row.xp_amount) || 0 })),
          purchasedKeystones: keystones.rows.map((row) => row.keystone_id),
          skills: skillModules,
          unspentSkillPoints: Number(specs.unspentPoints) || 0
        },
        unlocks: {
          skills: skillModules,
          research: unlockedResearch.map((row) => ({ id: row.itemKey || "", name: row.displayName || row.itemKey || "Research" })),
          schematics: unlockedCrafting.map((row) => ({ id: row.recipeId || "", name: row.displayName || row.recipeId || "Schematic" })),
          missingResearch: (research.rows || []).filter((row) => !row.unlocked).map((row) => ({ id: row.itemKey || "", name: row.displayName || row.itemKey || "Research" })).slice(0, 500),
          missingSchematics: (crafting.rows || []).filter((row) => !row.unlocked).map((row) => ({ id: row.recipeId || "", name: row.displayName || row.recipeId || "Schematic" })).slice(0, 500),
          blueprints: blueprints.rows.map((row) => ({ id: row.id, itemId: row.item_id, map: row.building_blueprint_map || "" }))
        },
        journeys: {
          completed: journeyRows.filter((row) => row.complete).map(portalJourneyRow),
          current: journeyRows.filter((row) => !row.complete && row.status && row.status !== "Locked").map(portalJourneyRow),
          remaining: journeyRows.filter((row) => !row.complete).length
        },
        vehicles: vehicles.rows,
        bases: baseRows.map((base) => ({
          id: base.base_id, name: base.name, type: base.base_type,
          ownership: "Owned", ownerId: String(identity.controller_id), ownerName: identity.character_name || "",
          pieceCount: Number(base.piece_count || 0),
          placeableCount: Number(base.placeable_count || 0),
          buildingCount: Number(base.piece_count || 0) + Number(base.placeable_count || 0),
          fuelCells: fuelByBase.get(String(base.base_id))?.fuelCells || 0,
          generatorCount: fuelByBase.get(String(base.base_id))?.generatorCount || 0,
          generatorRuntimeSeconds: fuelByBase.get(String(base.base_id))?.runtimeSeconds || 0,
          generatorUptimeMultiplier: fuelByBase.get(String(base.base_id))?.uptimeMultiplier || 1,
          generatorUptimeEventLabel: fuelByBase.get(String(base.base_id))?.uptimeEventLabel || "",
          generatorUptimeEventEndsAt: fuelByBase.get(String(base.base_id))?.uptimeEventEndsAt || "",
          generatorUnstockedCount: fuelByBase.get(String(base.base_id))?.unstockedCount || 0,
          generatorAllUnstocked: fuelByBase.get(String(base.base_id))?.allGeneratorsUnstocked || false,
          generators: fuelByBase.get(String(base.base_id))?.generators || [],
          waterSupported: waterByBase.get(String(base.base_id))?.supported === true,
          waterStatus: waterByBase.get(String(base.base_id))?.supported === true
            ? (waterByBase.get(String(base.base_id))?.containers?.length ? "available" : "empty")
            : "unsupported",
          waterReason: String(waterByBase.get(String(base.base_id))?.reason || ""),
          waterContainers: waterByBase.get(String(base.base_id))?.containers || [],
          map: base.map || "",
          partitionId: Number(base.partition_id) || 0,
          x: Number(base.x) || 0,
          y: Number(base.y) || 0,
          z: Number(base.z) || 0
        })),
        storage,
        guild,
        landsraad,
        serverInfo: portalServerInfo(portalContext.serverInfo, identity.character_name),
        carePackages: {
          enabled: portalContext.carePackages?.enabled === true,
          history: (portalContext.carePackages?.history || [])
            .filter((row) => {
              const rowAccount = String(row?.account_id || row?.accountId || "");
              const rowActor = String(row?.actor_id || row?.actorId || "");
              return (rowAccount && rowAccount === String(identity.account_id || ""))
                || (rowActor && rowActor === String(identity.actor_id || ""));
            })
            .slice(0, 25)
            .map((row) => ({
              id: String(row.id || ""),
              timestamp: String(row.timestamp || ""),
              status: String(row.status || "unknown"),
              kitName: String(row.kitName || row.kit_name || row.summary || "Care Package"),
              summary: String(row.summary || "")
            }))
        },
        exchangeOverview: portalExchangeOverview(marketSnapshot),
        ...(marketSnapshot ? { marketBot: portalMarketForIdentity(identity, marketSnapshot) } : {})
      }
    });
  }
  const found = new Set(snapshots.map((entry) => entry.accountHash));
  for (const accountHash of requested) if (!found.has(accountHash)) snapshots.push({ accountHash, found: false });
  return snapshots;
}

function portalServerInfo(serverInfo, playerName) {
  if (!serverInfo || typeof serverInfo !== "object") return null;
  const messageOfTheDay = serverInfo.messageOfTheDay;
  if (!messageOfTheDay || typeof messageOfTheDay !== "object") return serverInfo;
  return {
    ...serverInfo,
    messageOfTheDay: {
      ...messageOfTheDay,
      message: renderPlayerMessageTemplate(messageOfTheDay.message, playerName)
    }
  };
}

function portalJourneyRow(row) {
  return { id: row.id || row.rawName || "", name: row.name || row.rawName || "Journey", status: row.status || "" };
}

function portalSkillRow(skill, catalog) {
  const id = String(skill?.module_id || skill?.id || "");
  const known = (Array.isArray(catalog) ? catalog : []).find((entry) => entry?.id === id) || {};
  const parts = id.split(".");
  return {
    id,
    name: String(known.name || parts.at(-1) || "Unknown Skill").replace(/^XX_/, ""),
    specialization: portalSkillSpecialization(known.category),
    type: portalSkillType(parts[1]),
    // skill_points_spent is a point cost, not a rank -- prefer the resolved level.
    rank: Number(skill?.level ?? skill?.rank ?? 0),
    maxRank: Number(known.maxLevel || 0)
  };
}

function portalSkillSpecialization(value) {
  const label = String(value || "General");
  return label === "BeneGesserit" ? "Bene Gesserit" : label;
}

function portalSkillType(value) {
  return ({ Ability: "Ability", Attribute: "Passive", Key: "Keystone", Perk: "Technique", Science: "Science", Spice: "Spice" })[value] || "Skill";
}

// Admin Vehicles page. Columns operate on the `matched` CTE's output names.
// shared_with is resolved only on the paged rows (not here), so it is not
// sortable — matching how the frontend marks it non-sortable.
const VEHICLE_SORT_COLUMNS = {
  id: { order: ["id"] },
  name: { order: ["lower(coalesce(name, ''))"] },
  type: { order: ["lower(coalesce(type, ''))"] },
  owner: { order: ["lower(coalesce(owner, ''))"] },
  condition_percent: { order: ["condition_percent"] },
  fuel_percent: { order: ["fuel_percent"] },
  map: { order: ["lower(coalesce(map, ''))", "partition_id"] }
};

// Single source of truth for the friendly vehicle-type mapping. Both the SQL
// label (VEHICLE_TYPE_SQL below, computed in SQL so type can be searched/sorted
// server-side) and the JS portalVehicleDisplayName() (Discord portal path) are
// derived from this list, so the two representations can't drift apart. Order
// matters: the first substring match wins.
const VEHICLE_TYPE_MAP = [
  { match: "lightornithopter", label: "Scout Ornithopter" },
  { match: "mediumornithopter", label: "Assault Ornithopter" },
  { match: "transportornithopter", label: "Carrier Ornithopter" },
  { match: "sandcrawler", label: "Sandcrawler" },
  { match: "sandbike", label: "Sandbike" },
  { match: "buggy", label: "Buggy" },
  { match: "tank", label: "Battle Tank" }
];

// Friendly vehicle label, generated from VEHICLE_TYPE_MAP; unmapped classes fall
// back to the stripped class name.
const VEHICLE_TYPE_SQL = `case
${VEHICLE_TYPE_MAP.map((entry) => `  when lower(coalesce(a.class, '')) like '%${entry.match}%' then '${entry.label}'`).join("\n")}
  else regexp_replace(a.class, '^.*/|\\..*$', '', 'g')
end`;

// Custom actor name, cleaned in SQL to mirror portalCustomActorName():
// blank, "none", and "##"-prefixed sentinels resolve to null (no custom name).
const VEHICLE_CUSTOM_NAME_SQL = `case
  when pa.actor_name is null then null
  when btrim(pa.actor_name) = '' then null
  when lower(btrim(pa.actor_name)) = 'none' then null
  when btrim(pa.actor_name) like '##%' then null
  else btrim(pa.actor_name)
end`;

// Shared by the admin Vehicles pages and the dunedocker.app player snapshot.
// The game database always gives us a current value for fuel/durability when it
// records one, but it does not consistently persist a corresponding maximum.
// A verified known maximum is authoritative, followed by a stored module
// maximum. Otherwise, infer a maximum only when at least two non-null
// observations exist for the exact same template.
// Missing current values remain unknown: they must never become 0% or 100%.
// These two Mk6 Assault Ornithopter modules are a verified exception: their
// game maximum is 2000, while damaged historical rows can contain an inflated
// current/decayed value. Treating the largest observation as the maximum made
// the Console preserve 3557 (178%) instead of repairing it back to 2000.
const VEHICLE_MODULE_KNOWN_MAXIMA_SQL = `known_template_maxima(template_id, max_durability) as (
  values
    ('ornithoptermediumengine_6'::text, 2000::numeric),
    ('ornithoptermediumgenerator_6'::text, 2000::numeric)
)`;

// The 1.6 save schema adds quality_level. Older servers still have ungraded
// modules, which share the baseline durability of grade zero.
const VEHICLE_MODULE_GRADE_SQL = `coalesce((to_jsonb(vm)->>'quality_level')::integer, 0)`;

const VEHICLE_STATUS_CTES_SQL = `${VEHICLE_MODULE_KNOWN_MAXIMA_SQL}, module_raw as (
  select vm.id, vm.vehicle_id, vm.template_id, ${VEHICLE_MODULE_GRADE_SQL} as grade,
    (vm.stats->'FVehicleModuleDurabilityStats'->1->>'CurrentDurability')::numeric own_current,
    nullif((vm.stats->'FVehicleModuleDurabilityStats'->1->>'DecayedMaxDurability')::numeric, 0) own_decayed,
    nullif((vm.stats->'FVehicleModuleDurabilityStats'->1->>'MaxDurability')::numeric, 0) own_max,
    known.max_durability known_max
  from dune.vehicle_modules vm
  left join known_template_maxima known on known.template_id=lower(vm.template_id) and ${VEHICLE_MODULE_GRADE_SQL} = 0
), module_observed as (
  select module_raw.*,
    count(own_current) over(partition by template_id, grade)::int current_samples,
    max(own_current) over(partition by template_id, grade) observed_max
  from module_raw
), module_durability as (
  select id, vehicle_id, template_id,
    own_current current_durability,
    coalesce(known_max, own_max, own_decayed,
      case when current_samples >= 2 then observed_max else null end) max_durability,
    case
      when known_max is not null or own_max is not null or own_decayed is not null then false
      when current_samples >= 2 and observed_max is not null then true
      else null
    end max_inferred
  from module_observed
), vehicle_fuel as (
  select v.id vehicle_id,
    fuel.current_fuel,
    generator.template_id generator_template
  from dune.vehicles v
  left join lateral (
    select (fe.components->'FVehicleComponent'->1->>'CurrentFuel')::numeric current_fuel
    from dune.actor_fgl_entities afe
    join dune.fgl_entities fe on fe.entity_id=afe.entity_id
    where afe.actor_id=v.id and fe.components ? 'FVehicleComponent'
    limit 1
  ) fuel on true
  left join lateral (
    select vm.template_id
    from dune.vehicle_modules vm
    where vm.vehicle_id=v.id and vm.template_id ilike '%Generator%'
    limit 1
  ) generator on true
), fuel_capacity as (
  select generator_template,
    max(current_fuel) max_fuel,
    count(current_fuel)::int fuel_samples
  from vehicle_fuel
  where generator_template is not null
  group by generator_template
)`;

// Fixed fragments keyed by an allowlist, so the request value never reaches
// the query text. "Owner" is what the Owner column shows. Stored vehicles are
// their own buckets whether or not an owner resolves, and Travel always counts
// as owned: the game only puts a vehicle in transit with a player attached.
const VEHICLE_STORED_STATES_SQL = `('VehicleBackup', 'VehicleRecovery')`;
const VEHICLE_STATUS_FILTERS = {
  all: "",
  owned: `(vc.lifecycle_state = 'Travel' or (coalesce(own.owner, '') <> '' and vc.lifecycle_state not in ${VEHICLE_STORED_STATES_SQL}))`,
  recovery: `vc.lifecycle_state = 'VehicleRecovery'`,
  backup: `vc.lifecycle_state = 'VehicleBackup'`,
  unowned: `(vc.lifecycle_state <> 'Travel' and coalesce(own.owner, '') = '' and vc.lifecycle_state not in ${VEHICLE_STORED_STATES_SQL})`
};

// Lists every vehicle (across all players) for the admin console, one page at a
// time. Reuses portalVehicles' module-durability and fuel-capacity CTEs, the
// listPlayers totals + LEFT JOIN LATERAL pagination (so totalCount survives an
// out-of-range page — do NOT switch to count(*) over() inside the paged CTE),
// and the listBases shared-with lateral (resolved only on the paged rows).
// `status` defaults to "all" so the player-scoped list and existing API
// callers are unchanged.
export async function listVehicles(db, { q = "", page = 0, pageSize = 50, sortColumn = "name", sortDirection = "asc", playerId = "", status = "all", access = "all", rankOneOnly = false } = {}) {
  const requiredTables = [
    "vehicles", "vehicle_modules", "actors", "permission_actor",
    "permission_actor_rank", "player_state", "actor_fgl_entities", "fgl_entities"
  ];
  for (const table of requiredTables) {
    if (!(await tableExists(db, table))) {
      const result = unsupported("vehicles", requiredTables.map((t) => `dune.${t}`));
      return { ...result, capabilities: { ...result.capabilities, vehiclePermissions: false, vehicleDelete: false, vehicleDeleteQueue: false, vehicleStorage: false, vehicleStoredDelete: false }, totalCount: 0, totalVehicles: 0 };
    }
  }

  // Patch 1.5 stores lifecycle state directly on actors. Preserve the legacy
  // actor_state-table adapter so the same Console build remains upgrade-safe.
  // This state explains undeployed Travel / Backup / Recovery rows without
  // inventing a partition for them.
  const lifecycleState = await vehicleLifecycleStateSql(db);

  // The game clears a vehicle's roster when it stores it and keeps the owner
  // on recovered_vehicles / backup_vehicles (character_id -> player_state.id).
  // Probed by column so an older schema omits the fallback.
  const storedOwnerSql = [];
  let storedDetailSql = "null::timestamptz as stored_at, null::text as stored_reason";
  if ((await columnsFor(db, "player_state")).has("id")) {
    for (const table of ["recovered_vehicles", "backup_vehicles"]) {
      const columns = await columnsFor(db, table);
      // For the stored-delete confirmation.
      if (table === "recovered_vehicles" && ["vehicle_id", "time_stored", "reason"].every((column) => columns.has(column))) {
        storedDetailSql = `(select sv.time_stored from dune.recovered_vehicles sv where sv.vehicle_id=vc.id limit 1) as stored_at,
          (select sv.reason::text from dune.recovered_vehicles sv where sv.vehicle_id=vc.id limit 1) as stored_reason`;
      }
      if (!columns.has("vehicle_id") || !columns.has("character_id")) continue;
      storedOwnerSql.push(`,
            (select ps.character_name
               from dune.${table} sv
               join dune.player_state ps on ps.id=sv.character_id
               where sv.vehicle_id=vc.id
               order by ps.character_name limit 1)`);
    }
  }

  const safePageSize = intParam(pageSize, "pageSize", 1, 200);
  const safePage = intParam(page, "page", 0);
  const offset = safePage * safePageSize;
  const safeSortColumn = Object.hasOwn(VEHICLE_SORT_COLUMNS, sortColumn) ? sortColumn : "name";
  const safeSortDirection = String(sortDirection).toLowerCase() === "desc" ? "desc" : "asc";
  const sortOrder = VEHICLE_SORT_COLUMNS[safeSortColumn].order;
  const pagedOrder = [...sortOrder, ...(sortOrder.includes("id") ? [] : ["id"])]
    .map((column) => `${column} ${safeSortDirection}`).join(", ");

  const player = playerId ? await resolvePlayerMutationTarget(db, playerId) : null;
  const values = [];
  const filters = [];
  let viewerJoin = "";
  let relationshipSql = "null::text";
  if (player) {
    values.push(player.accountId);
    const accountParam = values.length;
    values.push(player.controllerId);
    const controllerParam = values.length;
    viewerJoin = `left join lateral (
          select min(par.rank)::int as rank
          from dune.permission_actor_rank par
          where par.permission_actor_id=vc.id and par.player_id=$${controllerParam}
        ) viewer on true`;
    // rankOneOnly (player tier, #1276): the contract is "vehicles I hold rank 1 on". The
    // account that originally owned a vehicle whose rank 1 was reassigned is not that
    // player any more and must not see the new holder's position.
    // (The account parameter stays referenced so Postgres can type it.)
    const ownerMatch = rankOneOnly ? `(viewer.rank=1 and $${accountParam}::bigint is not null)` : `(vc.owner_account_id=$${accountParam} or viewer.rank=1)`;
    filters.push(access === "owner"
      ? ownerMatch
      : access === "coowner"
        ? `(vc.owner_account_id is distinct from $${accountParam} and viewer.rank=2)`
        : `(vc.owner_account_id=$${accountParam} or viewer.rank is not null)`);
    relationshipSql = `case
            when ${ownerMatch} then 'Owner'
            when viewer.rank=2 then 'Co-Owner'
            when viewer.rank=3 then 'Associate'
            when viewer.rank is not null then 'Rank ' || viewer.rank::text
            else null
          end`;
  }
  if (q) {
    values.push(`%${q}%`);
    const likeParam = values.length;
    values.push(String(q));
    const exactParam = values.length;
    filters.push(`(coalesce(vc.clean_name, vc.type) ilike $${likeParam}`
      + ` or vc.type ilike $${likeParam}`
      + ` or coalesce(own.owner, '') ilike $${likeParam}`
      + ` or vc.map ilike $${likeParam}`
      + ` or vc.id::text = $${exactParam})`);
  }
  const statusFilter = Object.hasOwn(VEHICLE_STATUS_FILTERS, status) ? VEHICLE_STATUS_FILTERS[status] : "";
  if (statusFilter) filters.push(statusFilter);
  const filterClause = filters.length ? `where ${filters.join(" and ")}` : "";
  values.push(safePageSize, offset);
  const limitParamIndex = values.length - 1;
  const offsetParamIndex = values.length;

  try {
    const result = await db.query(`
      with ${VEHICLE_STATUS_CTES_SQL}, vehicle_core as (
        select v.id,
          ${VEHICLE_TYPE_SQL} as type,
          ${VEHICLE_CUSTOM_NAME_SQL} as clean_name,
          coalesce(a.map, '') as map,
          a.partition_id::int as partition_id,
          ${lifecycleState} as lifecycle_state,
          a.transform,
          a.owner_account_id
        from dune.vehicles v
        join dune.actors a on a.id=v.id
        left join dune.permission_actor pa on pa.actor_id=v.id
      ), matched as (
        select vc.id,
          coalesce(vc.clean_name, vc.type) as name,
          vc.type,
          coalesce(own.owner, '') as owner,
          ${relationshipSql} as relationship,
          min(case when md.current_durability is not null and md.max_durability > 0 then
            greatest(0, least(100, floor(100 * md.current_durability / nullif(md.max_durability, 0))))::int
          else null end) condition_percent,
          (count(*) filter(where md.max_inferred is true and md.current_durability is not null and md.max_durability > 0) > 0) condition_estimated,
          fuel.current_fuel,
          case when cap.fuel_samples >= 2 then cap.max_fuel else null end max_fuel,
          case when cap.fuel_samples >= 2 then
            greatest(0, least(100, floor(100 * fuel.current_fuel / nullif(cap.max_fuel, 0))))::int
          else null end fuel_percent,
          vc.map, vc.partition_id,
          vc.lifecycle_state,
          ${storedDetailSql},
          ((vc.transform).location).x::numeric x,
          ((vc.transform).location).y::numeric y,
          ((vc.transform).location).z::numeric z,
          coalesce(jsonb_agg(jsonb_build_object(
            'templateId', md.template_id,
            'condition', md.current_durability,
            'maxCondition', md.max_durability,
            'maxInferred', md.max_inferred,
            'conditionPercent', case when md.current_durability is not null and md.max_durability > 0 then
              greatest(0, least(100, floor(100 * md.current_durability / nullif(md.max_durability, 0))))::int
            else null end
          ) order by md.template_id) filter(where md.id is not null), '[]'::jsonb) modules
        from vehicle_core vc
        left join lateral (
          select coalesce(
            (select ps.character_name
               from dune.permission_actor_rank par
               join dune.actors pa2 on pa2.id=par.player_id
               join dune.player_state ps on ps.account_id=pa2.owner_account_id
               where par.permission_actor_id=vc.id and par.rank=1
               order by ps.character_name limit 1),
            (select ps.character_name
               from dune.player_state ps
               where ps.account_id=vc.owner_account_id
               order by ps.character_name limit 1)${storedOwnerSql.join("")}
          ) as owner
        ) own on true
        ${viewerJoin}
        left join vehicle_fuel fuel on fuel.vehicle_id=vc.id
        left join fuel_capacity cap on cap.generator_template=fuel.generator_template
        left join module_durability md on md.vehicle_id=vc.id
        ${filterClause}
        group by vc.id, vc.type, vc.clean_name, vc.map, vc.partition_id, vc.lifecycle_state, vc.transform,
          vc.owner_account_id, own.owner, ${player ? "viewer.rank," : ""} fuel.current_fuel, cap.max_fuel, cap.fuel_samples
      ), totals as (
        select count(*)::int as total_count from matched
      )
      select paged.*, totals.total_count,
        coalesce(shared.entries, '[]'::jsonb) as shared_with
      from totals
      left join lateral (
        select * from matched
        order by ${pagedOrder}
        limit $${limitParamIndex} offset $${offsetParamIndex}
      ) paged on true
      left join lateral (
        select jsonb_agg(jsonb_build_object('name', ps.character_name, 'rank', par.rank)
          order by par.rank asc, ps.character_name asc) as entries
        from dune.permission_actor_rank par
        join dune.actors player_a on player_a.id = par.player_id
        join dune.player_state ps on ps.account_id = player_a.owner_account_id
        where par.permission_actor_id = paged.id
          and par.rank <> 1
          and ps.character_name is distinct from paged.owner
      ) shared on true
      order by ${pagedOrder}`, values);

    const totalsResult = await db.query("select count(*)::int as total_vehicles from dune.vehicles");

    const rows = result.rows
      .filter((row) => row.id !== null && row.id !== undefined)
      .map(({ total_count, ...row }) => ({
        ...row,
        shared_with: (Array.isArray(row.shared_with) ? row.shared_with : []).map((entry) => ({
          name: entry.name,
          rank: entry.rank,
          label: permissionRankLabel(entry.rank)
        })),
        modules: (row.modules || []).map((module) => ({
          ...module,
          name: portalVehicleModuleName(module.templateId),
          isStorage: isVehicleStorageModule(module.templateId)
        }))
      }));
    await attachVehicleRegions(db, rows);

    // requiredTables above already proved permission_actor_rank/permission_actor/
    // actors/player_state exist, so this only has to check map_names and the two
    // shipped procedures -- not re-probe tables already known to be present.
    const vehiclePermissions = await permissionEditingSupported(db, {
      knownTables: new Set(["permission_actor_rank", "permission_actor", "actors", "player_state"])
    }).catch(() => false);
    // Probed the same way and for the same reason as listBases' baseDelete:
    // without the shipped delete procedures the panel hides the action
    // rather than offering a control that fails on click.
    const vehicleDelete = await supportsVehicleDelete(db).catch(() => false);
    const vehicleDeleteQueue = vehicleDelete
      ? await supportsVehicleDeleteQueue(db, { vehicleDelete }).catch(() => false)
      : false;
    // requiredTables above proved dune.vehicles exists, but not the two
    // relations vehicleStorage actually reads -- probe them rather than
    // inferring, so the Components tab hides View Contents instead of
    // offering a button that comes back unsupported on click.
    const vehicleStorage = await supportsVehicleStorage(db).catch(() => false);
    const vehicleStoredDelete = vehicleDelete
      ? await supportsStoredVehicleDelete(db, { vehicleDelete }).catch(() => false)
      : false;

    return {
      capabilities: { vehicles: true, vehiclePermissions, vehicleDelete, vehicleDeleteQueue, vehicleStorage, vehicleStoredDelete },
      totalCount: result.rows[0] ? Number(result.rows[0].total_count) : 0,
      totalVehicles: totalsResult.rows[0] ? Number(totalsResult.rows[0].total_vehicles) : 0,
      rows
    };
  } catch (error) {
    const result = unsupported("vehicles", requiredTables.map((t) => `dune.${t}`));
    return { ...result, capabilities: { ...result.capabilities, vehiclePermissions: false, vehicleDelete: false, vehicleDeleteQueue: false, vehicleStorage: false, vehicleStoredDelete: false }, totalCount: 0, totalVehicles: 0, reason: `Vehicles query failed: ${error.message}` };
  }
}

// ---------------------------------------------------------------------------
// Vehicle cargo hold (Vehicles -> Components -> View Contents)
//
// A vehicle's cargo inventory hangs off dune.inventories.actor_id -- the
// vehicle's own actor id, since dune.vehicles.id == dune.actors.id -- with
// inventory_type = 0, exactly as fillItemToStorage already documents at the
// top of its own implementation. dune.inventories.vehicle_module_id and
// dune.vehicle_module_inventories exist in the schema but are empty in
// production (0 of 535 / 0 rows in a real dump), so contents cannot be
// attributed to a particular storage module -- and do not need to be: there
// is exactly one hold per vehicle, and its max_item_count/max_item_volume
// already track whichever *Inventory_* module is fitted.
//
// The inventory_type = 0 filter is load-bearing, not decoration: the same
// actor also owns inventory_type IS NULL rows (per-component holds) that
// carry no capacity and are not the cargo hold.
// ---------------------------------------------------------------------------

// Storage modules are catalogued per vehicle class and tier rather than by a
// type column, so the fitted-storage test is on the template id: every entry
// in runtime/data/admin-items.json follows it (BuggyInventory_5,
// SandbikeInventory_2, OrnithopterMediumInventory_5, TreadwheelInventory_2,
// BuggyInventory_Unique_Capacity_04, ...).
export function isVehicleStorageModule(templateId) {
  return /Inventory(_Unique_Capacity)?_\d+$/i.test(String(templateId || ""));
}

async function supportsVehicleStorage(db) {
  for (const table of ["vehicles", "inventories", "items"]) {
    if (!(await tableExists(db, table))) return false;
  }
  return true;
}

// One vehicle's cargo hold, slot by slot. Modelled on baseContainerSlots --
// same probe-then-degrade discipline and the same slot shape -- but flat
// rather than an inventories[] array, because a vehicle has one hold where a
// base container can have several.
export async function vehicleStorage(db, vehicleId, { repoRoot } = {}) {
  const target = intParam(vehicleId, "vehicle id", 1);
  // Every relation the query below names. A partial probe is the trap here:
  // dune.vehicles existing says nothing about dune.inventories.
  const required = ["vehicles", "inventories", "items"];
  const present = await Promise.all(required.map((table) => tableExists(db, table)));
  const missing = required.filter((_, index) => !present[index]);
  if (missing.length) {
    return {
      supported: false,
      reason: `Unsupported by detected schema. Missing required table(s): ${missing.map((table) => `dune.${table}`).join(", ")}`,
      vehicleId: String(target),
      slots: []
    };
  }

  // Probed rather than assumed, for the reason baseContainerSlots gives: a
  // missing column is a parse-time error, not a null, so an older schema
  // would 500 the whole view instead of degrading one field.
  const itemColumns = await columnsFor(db, "items");
  const inventoryColumns = await columnsFor(db, "inventories");
  const hasPositionIndex = itemColumns.has("position_index");
  const hasStats = itemColumns.has("stats");
  const hasVolumeOverride = itemColumns.has("volume_override");
  const hasMaxItemVolume = inventoryColumns.has("max_item_volume");
  // Without inventory_type there is no way to tell the cargo hold from the
  // per-component inventories on the same actor. Rather than guess, fall back
  // to the capacity-carrying row -- the component holds have none.
  const hasInventoryType = inventoryColumns.has("inventory_type");
  const holdFilter = hasInventoryType ? "inv.inventory_type = 0" : "inv.max_item_count > 0";
  const maxItemVolumeSelect = hasMaxItemVolume ? "inv.max_item_volume" : "0::real as max_item_volume";
  const volumeOverrideSelect = hasVolumeOverride ? "i.volume_override" : "0::real as volume_override";
  const slotSelect = [
    hasPositionIndex ? "i.position_index" : "null::bigint as position_index",
    itemColumns.has("quality_level") ? "i.quality_level" : "0::bigint as quality_level",
    hasStats
      ? "coalesce((i.stats->'FItemStackAndDurabilityStats'->1->>'CurrentDurability'), null) as current_durability"
      : "null::text as current_durability",
    hasStats
      ? `coalesce(
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'MaxDurability')::numeric, 0),
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'DecayedMaxDurability')::numeric, 0),
             null
           ) as max_durability`
      : "null::numeric as max_durability",
    hasStats
      ? "i.stats->'FAugmentedItemStats'->1->'AppliedAugments' as applied_augments"
      : "null::jsonb as applied_augments",
    hasStats
      ? "i.stats->'FAugmentedItemStats'->1->'AppliedAugmentQualities' as applied_augment_qualities"
      : "null::jsonb as applied_augment_qualities"
  ].join(",\n           ");
  const slotOrder = hasPositionIndex ? "i.position_index nulls last, i.id" : "i.id";

  // Joined through dune.vehicles rather than reading dune.inventories by
  // actor_id directly: that is what makes an id that is some other kind of
  // actor come back as found:false instead of quietly returning a player's
  // or a placeable's inventory through a vehicles-scoped route.
  const result = await db.query(`
    with hold as (
      select inv.id, inv.max_item_count, ${maxItemVolumeSelect}
      from dune.vehicles v
      join dune.inventories inv on inv.actor_id = v.id and ${holdFilter}
      where v.id = $1
      order by inv.id
      limit 1
    )
    select h.id::text as inventory_id, h.max_item_count, h.max_item_volume,
           i.id::text as item_id, i.template_id, i.stack_size, ${volumeOverrideSelect},
           ${slotSelect}
    from hold h
    left join dune.items i on i.inventory_id = h.id
    order by ${slotOrder}`, [target]);

  if (!result.rows.length) {
    return {
      supported: true,
      found: false,
      reason: "That vehicle has no cargo hold.",
      vehicleId: String(target),
      slots: []
    };
  }

  const itemMetadata = adminItemMetadata();
  const first = result.rows[0];
  const slots = [];
  let currentVolume = 0;
  let volumeComplete = hasMaxItemVolume && hasVolumeOverride;
  for (const row of result.rows) {
    // The left join emits one all-null item row for an empty hold, which is
    // still needed above so the summary and the empty grid render.
    const templateId = String(row.template_id || "");
    if (!templateId) continue;
    // Parallel arrays written by buildAugmentedItemStats; paired positionally
    // and simply stopping at the shorter one, so a corrupt row degrades
    // rather than throwing on a display path.
    const appliedAugments = Array.isArray(row.applied_augments) ? row.applied_augments : [];
    const appliedQualities = Array.isArray(row.applied_augment_qualities) ? row.applied_augment_qualities : [];
    const augments = appliedAugments
      .map((entry, index) => {
        const augmentTemplateId = String(entry?.Name || "");
        if (!augmentTemplateId) return null;
        return {
          templateId: augmentTemplateId,
          name: itemMetadata.get(augmentTemplateId)?.name || augmentTemplateId,
          qualityLevel: Number(appliedQualities[index]) || 0
        };
      })
      .filter((augment) => augment !== null);
    const slotQuantity = Number(row.stack_size) || 0;
    // volume_override is per-unit (see giveItemToStorage's correction note),
    // so this row contributes unitVolume * quantity.
    if (hasMaxItemVolume && hasVolumeOverride) {
      const unitVolume = resolvedItemUnitVolume(templateId, row.volume_override);
      if (unitVolume === null) volumeComplete = false;
      else currentVolume += unitVolume * slotQuantity;
    }
    slots.push({
      itemId: String(row.item_id),
      templateId,
      name: itemMetadata.get(templateId)?.name || templateId,
      // Unlike baseContainerSlots, the icon rides on this response: there is
      // no vehicle equivalent of the base inventory rollup the bases tab
      // harvests images from.
      image: itemImagePath(repoRoot, templateId),
      positionIndex: row.position_index === null || row.position_index === undefined
        ? null
        : Number(row.position_index),
      quantity: slotQuantity,
      qualityLevel: Number(row.quality_level) || 0,
      currentDurability: row.current_durability === null || row.current_durability === undefined
        ? null
        : Number(row.current_durability),
      maxDurability: row.max_durability === null || row.max_durability === undefined
        ? null
        : Number(row.max_durability),
      augments
    });
  }

  return {
    supported: true,
    found: true,
    vehicleId: String(target),
    inventoryId: String(first.inventory_id),
    maxSlots: Math.max(0, Number(first.max_item_count) || 0),
    usedSlots: slots.length,
    maxVolume: Math.max(0, Number(first.max_item_volume) || 0),
    currentVolume,
    volumeComplete,
    slots
  };
}

// ---------------------------------------------------------------------------
// Vehicle cargo hold: deletion
//
// Mirrors the base container delete family (deleteBaseContainerItem and its
// two bulk siblings), minus the base-claim CTE chain -- a vehicle's hold is
// reached from the vehicle's own actor id -- and minus the storage/crafting
// group check, which has no vehicle analogue.
//
// One thing here is deliberately STRICTER than the base version: a vehicle in
// Travel / VehicleBackup / VehicleRecovery refuses, reusing the same
// vehicleBlockedDeleteState guard whole-vehicle delete already applies.
// Measured against a real dump: 35 of 91 vehicles sit in those states and
// every one of them has an empty hold, so this blocks nothing real -- it just
// refuses to race the game's own stash/recovery flow.
//
// Like the base family, this does NOT require a stopped map. The row is gone
// immediately; a running map keeps showing it until the next restart, because
// the engine only claims item rows at startup and nothing (pg_notify, trigger,
// RMQ command) covers inventory.
// ---------------------------------------------------------------------------

async function supportsVehicleStorageItemDelete(db) {
  for (const table of ["vehicles", "inventories", "items"]) {
    if (!(await tableExists(db, table))) return false;
  }
  return functionExists(db, "dune.delete_item(bigint)");
}

// Read-side companion to the delete functions: what the contents overlay reads
// to disable and explain its controls before the operator clicks. The
// authoritative refusal still happens atomically inside
// resolveVehicleCargoHold -- this is the advance notice, not the guard.
//
// Lives here rather than in server.js (where baseContainerDeleteSafety lives)
// because every fact it reports is a database fact; there is no config or
// process state to compose in.
export async function vehicleStorageDeleteSafety(db, vehicleId) {
  const target = intParam(vehicleId, "vehicle id", 1);
  if (!(await supportsVehicleStorageItemDelete(db))) {
    return {
      safe: false,
      known: true,
      state: "",
      reason: "Cargo deletion requires dune.vehicles, dune.inventories, dune.items, and dune.delete_item(bigint)."
    };
  }
  let state = "";
  try {
    state = await vehicleBlockedDeleteState(db, target);
  } catch {
    // known:false, not safe:true -- an unverifiable state is a reason to
    // withhold the control, not to assume the vehicle is idle.
    return {
      safe: false,
      known: false,
      state: "",
      reason: "The console could not verify this vehicle's state, so cargo deletion is disabled."
    };
  }
  if (state) return { safe: false, known: true, state, reason: vehicleBlockedCargoReason(state) };
  return { safe: true, known: true, state: "", reason: "" };
}

function vehicleBlockedCargoReason(state) {
  return `This vehicle is ${VEHICLE_BLOCKED_STATE_PHRASES[state] || state} and its cargo cannot be changed until that clears.`;
}

// The vehicle counterpart of resolveOwnedStorageContainer. Takes `tx`, not
// `db`, so the FOR UPDATE lock and the deletes that follow are one atomic
// unit -- verifying in a separate unlocked query and writing later is the
// TOCTOU gap that had to be closed on the base give/fill paths.
async function resolveVehicleCargoHold(tx, vehicleId) {
  // The DISTINCT-in-a-CTE shape is not stylistic. Combining SELECT DISTINCT
  // with FOR UPDATE OF is rejected outright by Postgres, and the base version
  // of this shipped that way: every real invocation 500'd, and no mocked test
  // could catch it because the fake db.query pattern-matches query text and
  // never parses SQL. Resolve the candidate set in the CTE, then join back to
  // the real relation to take the lock.
  const found = await tx.query(`
    with candidates as (
      select distinct inv.id as inventory_id
      from dune.vehicles v
      join dune.inventories inv on inv.actor_id = v.id and inv.inventory_type = 0
      where v.id = $1
    )
    select c.inventory_id, inv.actor_id,
           coalesce(inv.max_item_count, 0)::int as max_item_count,
           coalesce(inv.max_item_volume, 0)::real as max_item_volume
    from candidates c
    join dune.inventories inv on inv.id = c.inventory_id
    order by c.inventory_id
    for update of inv`, [vehicleId]);

  if (!found.rows.length) throw new Error("That vehicle has no cargo hold.");
  // Deliberately no rows[0] pick. Every vehicle in a real dump has exactly one
  // inventory_type = 0 row, so more than one means an assumption this code
  // rests on has stopped holding -- and a silent "success" that leaves items
  // behind in a second hold is worse than a loud failure. The read path
  // (vehicleStorage) still takes the first, because a display degrading is
  // fine where a destructive path guessing is not.
  if (found.rows.length > 1) {
    throw new Error(`This vehicle backs ${found.rows.length} separate cargo holds, which this action does not support yet. Please report this so it can be fixed.`);
  }

  // Checked after the lock, inside the transaction: the state could otherwise
  // change between the check and the delete.
  const blockedState = await vehicleBlockedDeleteState(tx, vehicleId);
  if (blockedState) throw new Error(vehicleBlockedCargoReason(blockedState));

  return found.rows[0];
}

const VEHICLE_STORAGE_DELETE_CAPABILITY = "Cargo deletion requires dune.vehicles, dune.inventories, dune.items, and dune.delete_item(bigint).";

// Deletes one stack, or part of one, from a vehicle's cargo hold.
export async function deleteVehicleStorageItem(db, vehicleId, itemId, { count = null } = {}) {
  await requireCapability(await supportsVehicleStorageItemDelete(db), VEHICLE_STORAGE_DELETE_CAPABILITY);
  const target = intParam(vehicleId, "vehicle id", 1);
  // bigintParam, never Number(): an item id past Number.MAX_SAFE_INTEGER
  // silently rounds, and a destructive request that retargets a different row
  // is the worst possible failure mode here.
  const safeItemId = bigintParam(itemId, "item id");
  const requestedCount = count === null || count === undefined ? null : intParam(count, "count", 1);

  // Column-probed for the same reason the read path probes: a missing column
  // is a parse-time error, not a null. These enrich the audit record with what
  // was actually destroyed -- without quality and durability, a destroyed
  // pristine legendary logs identically to a broken common of the same
  // template.
  const itemColumns = await columnsFor(db, "items");
  const hasStats = itemColumns.has("stats");
  const stateSelect = [
    itemColumns.has("position_index") ? "i.position_index" : "null::bigint as position_index",
    itemColumns.has("quality_level") ? "i.quality_level" : "0::bigint as quality_level",
    hasStats
      ? "coalesce((i.stats->'FItemStackAndDurabilityStats'->1->>'CurrentDurability'), null) as current_durability"
      : "null::text as current_durability",
    hasStats
      ? `coalesce(
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'MaxDurability')::numeric, 0),
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'DecayedMaxDurability')::numeric, 0),
             null
           ) as max_durability`
      : "null::numeric as max_durability"
  ].join(",\n           ");

  return db.transaction(async (tx) => {
    // dune.delete_item and dune.delete_inventory_item reference their tables
    // unqualified and carry no SET search_path of their own, so against any
    // role but `dune` they raise `relation "items" does not exist` -- which
    // aborts the transaction before the raw-delete fallback can run.
    await tx.query("set local search_path to dune, public");
    const hold = await resolveVehicleCargoHold(tx, target);

    // for update OF i, inv -- not a bare `for update`, which cannot name a
    // relation through a CTE. Locking inv as well is what serializes this
    // against a concurrent delete on the same hold.
    const found = await tx.query(`
      select i.id::text as item_id, i.template_id, i.stack_size, i.inventory_id,
             ${stateSelect}
      from dune.items i
      join dune.inventories inv on inv.id = i.inventory_id
      where i.id = $1 and i.inventory_id = $2
      for update of i, inv`, [safeItemId, hold.inventory_id]);

    const item = found.rows[0];
    // Scoped on the resolved hold's inventory_id, so an item belonging to
    // another vehicle -- or to one of this vehicle's own component
    // inventories -- simply returns zero rows.
    if (!item) throw new Error("That item was not found in this vehicle's cargo hold.");

    const stackSize = Number(item.stack_size) || 0;
    const inventoryId = item.inventory_id;
    const label = item.template_id || "Item";
    // Captured before the delete: the row, and the state that came with it,
    // is gone once the delete succeeds.
    const destroyedState = {
      positionIndex: item.position_index === null || item.position_index === undefined
        ? null : Number(item.position_index),
      qualityLevel: Number(item.quality_level) || 0,
      currentDurability: item.current_durability === null || item.current_durability === undefined
        ? null : Number(item.current_durability),
      maxDurability: item.max_durability === null || item.max_durability === undefined
        ? null : Number(item.max_durability)
    };

    // Refused, never rounded down to "delete it all". The two are not the same
    // request, and the gap between them is a real race: the caller saw 500,
    // asked for 400, and the stack has since dropped to 300 -- widening that
    // into destroying all 300 removes more than was ever agreed to. Only an
    // omitted count means "the whole slot".
    if (requestedCount !== null && requestedCount > stackSize) {
      throw new Error(`Cannot remove ${requestedCount}: the stack holds ${stackSize}. It may have changed since this view was loaded.`);
    }
    const partial = requestedCount !== null && requestedCount < stackSize;

    if (partial) {
      // Refused rather than widened: silently deleting the whole stack because
      // the schema cannot do a partial removal would destroy more than asked.
      await requireCapability(
        await supportsPartialStackDelete(db),
        "Removing part of a stack requires dune.delete_inventory_item(bigint,bigint)."
      );
      // The shipped procedure returns NULL instead of raising when the count
      // exceeds the stack, so a null result is a failure, not a no-op success.
      // A remaining of 0 is a success, which is why a truthy check is wrong.
      const applied = await tx.query(
        "select dune.delete_inventory_item($1::bigint, $2::bigint) as result",
        [safeItemId, requestedCount]
      );
      if (applied.rows[0]?.result === null || applied.rows[0]?.result === undefined) {
        throw new Error("Partial stack removal was rejected by the database. The requested count may exceed the stack.");
      }
      const after = await tx.query("select stack_size from dune.items where id = $1 and inventory_id = $2", [safeItemId, inventoryId]);
      const remaining = after.rows[0] ? Number(after.rows[0].stack_size) || 0 : 0;
      if (remaining !== stackSize - requestedCount) {
        throw new Error("Partial stack removal did not change the stack by the requested amount.");
      }
      return {
        ok: true,
        vehicleId: String(target),
        inventoryId: String(inventoryId),
        partial: true,
        removed: { itemId: item.item_id, templateId: item.template_id, count: requestedCount, remaining, ...destroyedState },
        message: `Removed ${requestedCount} of ${label} from the database, leaving ${remaining}.`
      };
    }

    // Whole slot. Verify -> raw-delete fallback -> verify: the shipped
    // procedure is preferred for its item-tracking log, but the row
    // disappearing is what actually matters. Every fallback statement is
    // re-scoped on inventory_id so the raw delete cannot escape the verified
    // hold.
    await tx.query("select dune.delete_item($1::bigint)", [safeItemId]);
    const stillExists = await tx.query("select exists(select 1 from dune.items where id = $1 and inventory_id = $2) as exists", [safeItemId, inventoryId]);
    if (stillExists.rows[0]?.exists) {
      await tx.query("delete from dune.items where id = $1 and inventory_id = $2", [safeItemId, inventoryId]);
    }
    const deleted = await tx.query("select not exists(select 1 from dune.items where id = $1 and inventory_id = $2) as deleted", [safeItemId, inventoryId]);
    if (!deleted.rows[0]?.deleted) throw new Error("Cargo item delete did not remove the item from the database.");

    return {
      ok: true,
      vehicleId: String(target),
      inventoryId: String(inventoryId),
      partial: false,
      removed: { itemId: item.item_id, templateId: item.template_id, count: stackSize, remaining: 0, ...destroyedState },
      message: `${label} was deleted from the database.`
    };
  });
}

// Deletes a chosen set of whole stacks. No partial-stack support -- the
// per-stack control is where a partial removal belongs.
export async function deleteMultipleVehicleStorageItems(db, vehicleId, itemIds) {
  await requireCapability(await supportsVehicleStorageItemDelete(db), VEHICLE_STORAGE_DELETE_CAPABILITY);
  const target = intParam(vehicleId, "vehicle id", 1);
  // Deduped AFTER bigintParam normalization, so "99" and 99 collapse.
  const safeIds = [...new Set((Array.isArray(itemIds) ? itemIds : []).map((id) => bigintParam(id, "item id")))];
  if (!safeIds.length) throw new Error("At least one item ID is required");
  if (safeIds.length > 200) throw new Error("Cannot delete more than 200 items in a single batch");

  return db.transaction(async (tx) => {
    await tx.query("set local search_path to dune, public");
    const hold = await resolveVehicleCargoHold(tx, target);

    // One set-based select-for-update resolves every id this batch owns. An id
    // not found here (already gone, or never in this hold) is silently
    // excluded -- skipped, not an error.
    const auditDetail = await auditDetailSelectFragment(tx);
    const found = await tx.query(`
      select id::text as item_id, template_id, stack_size, ${auditDetail}
      from dune.items
      where id = any($1::bigint[]) and inventory_id = $2
      for update`, [safeIds, hold.inventory_id]);

    const removed = await finishDeletingLockedItems(tx, hold.inventory_id, found.rows);

    return {
      ok: true,
      vehicleId: String(target),
      inventoryId: String(hold.inventory_id),
      removed,
      message: `${removed.length} of ${safeIds.length} requested item(s) were deleted from the database.`
    };
  });
}

// Empties a vehicle's cargo hold. The list is read fresh inside the same
// transaction that deletes it, so "all" always means everything present at the
// moment of the lock -- never a possibly-stale list the UI fetched earlier.
export async function deleteAllVehicleStorageItems(db, vehicleId) {
  await requireCapability(await supportsVehicleStorageItemDelete(db), VEHICLE_STORAGE_DELETE_CAPABILITY);
  const target = intParam(vehicleId, "vehicle id", 1);

  return db.transaction(async (tx) => {
    await tx.query("set local search_path to dune, public");
    const hold = await resolveVehicleCargoHold(tx, target);

    const auditDetail = await auditDetailSelectFragment(tx);
    const found = await tx.query(`
      select id::text as item_id, template_id, stack_size, ${auditDetail}
      from dune.items
      where inventory_id = $1
      for update`, [hold.inventory_id]);

    const removed = await finishDeletingLockedItems(tx, hold.inventory_id, found.rows);

    return {
      ok: true,
      vehicleId: String(target),
      inventoryId: String(hold.inventory_id),
      removed,
      message: removed.length > 0
        ? `${removed.length} item(s) were deleted from the database.`
        : "This cargo hold was already empty."
    };
  });
}

export async function portalVehicles(db, playerIds) {
  const result = await db.query(`
    with ${VEHICLE_STATUS_CTES_SQL}
    select v.id::text id, regexp_replace(a.class, '^.*/|\\..*$', '', 'g') type,
      pa.actor_name custom_name,
      min(case when vm.current_durability is not null and vm.max_durability > 0 then
        greatest(0, least(100, floor(100 * vm.current_durability / nullif(vm.max_durability, 0))))::int
      else null end) condition_percent,
      (count(*) filter(where vm.max_inferred is true and vm.current_durability is not null and vm.max_durability > 0) > 0) condition_estimated,
      fuel.current_fuel,
      case when capacity.fuel_samples >= 2 then capacity.max_fuel else null end max_fuel,
      case when capacity.fuel_samples >= 2 then
        greatest(0, least(100, floor(100 * fuel.current_fuel / nullif(capacity.max_fuel, 0))))::int
      else null end fuel_percent,
      coalesce(a.map, '') map, a.partition_id::int partition_id,
      ((a.transform).location).x::numeric x,
      ((a.transform).location).y::numeric y,
      ((a.transform).location).z::numeric z,
      coalesce(jsonb_agg(jsonb_build_object(
        'templateId',vm.template_id,
        'condition',vm.current_durability,
        'maxCondition',vm.max_durability,
        'maxInferred',vm.max_inferred,
        'conditionPercent',case when vm.current_durability is not null and vm.max_durability > 0 then
          greatest(0, least(100, floor(100 * vm.current_durability / nullif(vm.max_durability, 0))))::int
        else null end
      ) order by vm.template_id) filter(where vm.id is not null),'[]'::jsonb) modules
    from dune.vehicles v
    join dune.actors a on a.id=v.id
    left join dune.permission_actor pa on pa.actor_id=v.id
    left join vehicle_fuel fuel on fuel.vehicle_id=v.id
    left join fuel_capacity capacity on capacity.generator_template=fuel.generator_template
    left join dune.permission_actor_rank par on par.permission_actor_id=v.id and par.player_id=any($1::bigint[])
    left join module_durability vm on vm.vehicle_id=v.id
    where par.player_id is not null or a.owner_account_id=any($1::bigint[])
    group by v.id,a.class,a.map,a.partition_id,a.transform,pa.actor_name,fuel.current_fuel,capacity.max_fuel,capacity.fuel_samples
    order by v.id`, [playerIds]);
  return {
    ...result,
    rows: result.rows.map((row) => {
      const { custom_name: customName, ...vehicle } = row;
      return {
        ...vehicle,
        name: portalCustomActorName(customName) || portalVehicleDisplayName(row.type),
        modules: (row.modules || []).map((module) => ({
          ...module,
          name: portalVehicleModuleName(module.templateId)
        }))
      };
    })
  };
}

function portalCustomActorName(value) {
  const name = String(value || "").trim();
  return name && name.toLowerCase() !== "none" && !name.startsWith("##") ? name : "";
}

function portalVehicleModuleName(templateId) {
  const id = String(templateId || "");
  const direct = adminItemMetadata().get(id)?.name;
  if (direct) return direct;
  // Locomotion pieces (ornithopter wings, ground-vehicle treads) are catalogued
  // per vehicle + tier, not per mounting position, so the positional template ids
  // the game actually stores (e.g. BuggyLocomotionBackLeft_5,
  // OrnithopterMediumLocomotionCenterRight_5) have no direct catalog entry. Strip
  // the position, resolve the base name, and append the position for readability.
  // Covers every vehicle class and the Front/Back/Center x Left/Right/Center grid.
  const loco = id.match(/^([A-Za-z]+Locomotion)(Front|Back|Center)(Left|Right|Center)_(\d+)$/i);
  if (loco) {
    const base = adminItemMetadata().get(`${loco[1]}_${loco[4]}`)?.name;
    if (base) return `${base} (${loco[2]} ${loco[3]})`;
  }
  return id || "Vehicle Module";
}

// Derived from the same VEHICLE_TYPE_MAP as VEHICLE_TYPE_SQL, so the portal and
// the admin page always agree on the friendly label. Runs on the path-stripped
// class; unmapped classes pass through unchanged.
export function portalVehicleDisplayName(type) {
  const value = String(type || "").toLowerCase();
  const mapped = VEHICLE_TYPE_MAP.find((entry) => value.includes(entry.match));
  return mapped ? mapped.label : String(type || "Vehicle");
}

// Seconds of runtime per fuel unit, measured from m_FuelBurningDuration on the
// live server (2026-07-26). Burn duration is a property of the fuel item, not of
// the generator burning it — every fuel maps to exactly one duration across all
// generators — so these constants replace reading the component per generator.
// Re-verify after game updates; the measurement query lives in
// docs/console/generator-fuel-burn-rates.md.
const FUEL_BURN_SECONDS = {
  oil: 60 * 60,                   // measured across 69 populated components
  spicedfuelcell: 90 * 60,        // measured — confirmed 2026-07-26 after the
                                   // generator rolled to a fresh burn cycle
  windturbinelubricant1: 60 * 60, // measured across 6 turbines
  windturbinelubricant2: 90 * 60, // measured across 2 turbines
  // Windtrap filters, measured 2026-09-26: 1-2 on dune2 (9 windtraps), 2-4 on
  // the kovalt dump (28 windtraps). Filters 1-2 burn in the regular Windtrap,
  // 3-4 in the Large Windtrap; no windtrap was ever seen holding another tier.
  windtrapfilter1: 3 * 60 * 60,
  windtrapfilter2: 8 * 60 * 60,
  windtrapfilter3: 12 * 60 * 60,
  windtrapfilter4: 24 * 60 * 60,
  // 1.6.0, not measured: SolidFuelStats.BurnTime in DT_ItemTableSolidFuel from
  // the public test client. That table matches every measured value above.
  isotopefuel: 2 * 60 * 60,
  processedice: 2.5
};

// Funcom's 1.4.10.2 hotfix applies a temporary 2x uptime multiplier to
// generators, wind turbines, and their consumables from July 1 through
// August 31, 2026. The persisted m_FuelBurningDuration values above remain at
// their normal rates during the event, so the effective player-facing reserve
// must apply the live-event policy separately. Keep the end exclusive so the
// policy automatically returns to normal at the start of September.
const GENERATOR_UPTIME_EVENTS = [{
  startsAt: "2026-07-01T00:00:00.000Z",
  endsAt: "2026-09-01T00:00:00.000Z",
  multiplier: 2,
  label: "Double generator uptime event"
}];

export function generatorUptimePolicy(now = new Date()) {
  const timestamp = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (!Number.isFinite(timestamp)) return { multiplier: 1, label: "", endsAt: "" };
  const event = GENERATOR_UPTIME_EVENTS.find((candidate) =>
    timestamp >= Date.parse(candidate.startsAt) && timestamp < Date.parse(candidate.endsAt));
  return event
    ? { multiplier: event.multiplier, label: event.label, endsAt: event.endsAt }
    : { multiplier: 1, label: "", endsAt: "" };
}

// Display metadata, accepted fuels, and explicit placeable allowlists per
// generator type. Both mappings are passed into SQL as parameters, so adding a
// supported type or known alias requires changing this object only.
// The `refill` block drives refillBaseGenerators: templateId is the cased id
// written to dune.items (it must appear lower-cased in `fuels`), stackSize is
// the per-row stack the game accepts, and totalCap bounds the whole device
// across at most maxStacks rows.
// Every filter tier takes 5 of a windtrap's 25 volume whether or not that
// windtrap can burn it, so all four count toward the cap (`capFuels`) even
// though only the accepted tiers (`fuels`) are ever topped up or measured.
const WINDTRAP_FILTER_FUELS = ["windtrapfilter1", "windtrapfilter2", "windtrapfilter3", "windtrapfilter4"];

const GENERATOR_TYPES = {
  fuel: {
    name: "Fuel-Powered Generator",
    fuelName: "Fuel Cell",
    fuels: ["oil"],
    buildingTypes: ["generator_placeable"],
    refill: { templateId: "Oil", stackSize: 499, maxStacks: 1, totalCap: 499 }
  },
  spice: {
    name: "Spice-Powered Generator",
    fuelName: "Spice-infused Fuel Cell",
    fuels: ["spicedfuelcell"],
    buildingTypes: ["spicegenerator_placeable"],
    refill: { templateId: "SpicedFuelCell", stackSize: 499, maxStacks: 1, totalCap: 499 }
  },
  // 1.6.0, from the public test client: BP_IsotopeGenerator_Placeable has the
  // same 5-slot / 100-volume inventory as the fuel generator, but Isotope Fuel
  // is volume 0.27, so 370 units should fill it. No refill until a 1.6.0 server
  // confirms that: it is listed but never written. Both building_type spellings
  // are listed, as for the 1.6.0 entries in BASE_INVENTORY_TYPES. The 2026
  // uptime event ended before it existed, so the event never covers it.
  isotope: {
    name: "Isotope Generator",
    fuelName: "Isotope Fuel",
    fuels: ["isotopefuel"],
    buildingTypes: ["isotopegenerator_placeable", "c4isotopegenerator_placeable"],
    uptimeEvent: false,
    refill: null
  },
  windTurbineOmni: {
    name: "Omnidirectional Wind Turbine",
    fuelName: "Low-grade Lubricant",
    fuels: ["windturbinelubricant1"],
    buildingTypes: ["windturbineomnidirectional_placeable"],
    refill: { templateId: "WindTurbineLubricant1", stackSize: 100, maxStacks: 5, totalCap: 499 }
  },
  windTurbineDirectional: {
    name: "Directional Wind Turbine",
    fuelName: "Industrial-grade Lubricant",
    fuels: ["windturbinelubricant2"],
    buildingTypes: ["windturbinedirectional_placeable"],
    refill: { templateId: "WindTurbineLubricant2", stackSize: 100, maxStacks: 5, totalCap: 499 }
  },
  // Windtraps burn filters exactly the way generators burn fuel (an
  // FFuelPoweredPlaceableComponent plus filter rows in their first inventory),
  // but accept more than one tier. `fuelTemplates` lists the cased ids of every
  // accepted tier: a refill tops up whichever tier the windtrap already holds or
  // is burning, and falls back to refill.templateId only when it has neither.
  // The inventory is 5 slots / volume 25 and a filter is volume 5, so one stack
  // of 5 fills it; `volumeCap` stops a cap override from exceeding that, since
  // the refill itself only counts slots. The 2x uptime event never covered them.
  // `windtrap` keeps them out of the base-level generator totals: a filter
  // reserve says nothing about power, so it must not hide a "no queued fuel"
  // alert or become the base's lowest power reserve.
  windtrap: {
    name: "Windtrap",
    fuelName: "Filter",
    fuels: ["windtrapfilter1", "windtrapfilter2"],
    fuelTemplates: ["WindTrapFilter1", "WindTrapFilter2"],
    fuelNames: { windtrapfilter1: "Makeshift Filter", windtrapfilter2: "Standard Filter" },
    capFuels: WINDTRAP_FILTER_FUELS,
    buildingTypes: ["windtrap_placeable"],
    uptimeEvent: false,
    windtrap: true,
    volumeCap: 5,
    refill: { templateId: "WindTrapFilter2", stackSize: 5, maxStacks: 1, totalCap: 5 }
  },
  largeWindtrap: {
    name: "Large Windtrap",
    fuelName: "Filter",
    fuels: ["windtrapfilter3", "windtrapfilter4"],
    fuelTemplates: ["WindTrapFilter3", "WindTrapFilter4"],
    fuelNames: { windtrapfilter3: "Particulate Filter", windtrapfilter4: "Advanced Particulate Filter" },
    capFuels: WINDTRAP_FILTER_FUELS,
    buildingTypes: ["largewindtrap_placeable"],
    uptimeEvent: false,
    windtrap: true,
    volumeCap: 5,
    refill: { templateId: "WindTrapFilter4", stackSize: 5, maxStacks: 1, totalCap: 5 }
  },
  // 1.6.0, from the public test client. Burns Processed Ice to speed up
  // refineries and draws 400 power, so like a windtrap it stays out of the
  // base-level generator totals. Its 5 slots / volume 25 should hold 25,000 ice
  // (17h 21m), but no refill until a 1.6.0 server confirms that.
  coolingSystem: {
    name: "Industrial Cooling System",
    fuelName: "Processed Ice",
    fuels: ["processedice"],
    buildingTypes: ["supercooler_placeable", "c4supercooler_placeable"],
    uptimeEvent: false,
    consumer: true,
    refill: null
  }
};

const GENERATOR_TYPE_ORDER = ["fuel", "spice", "isotope", "windTurbineOmni", "windTurbineDirectional", "windtrap", "largeWindtrap", "coolingSystem"];

// Flattened (generator_type, template_id) pairs and (template_id, seconds) pairs,
// shaped for unnest() so the query never interpolates a fuel name.
const GENERATOR_TYPE_FUEL_PAIRS = GENERATOR_TYPE_ORDER.flatMap(
  (type) => GENERATOR_TYPES[type].fuels.map((template) => [type, template])
);
const GENERATOR_BUILDING_TYPE_PAIRS = GENERATOR_TYPE_ORDER.flatMap(
  (type) => GENERATOR_TYPES[type].buildingTypes.map((buildingType) => [type, buildingType])
);
const FUEL_TEMPLATE_IDS = Object.keys(FUEL_BURN_SECONDS);
// Fuels whose device type sits outside the uptime event keep their measured
// duration while the event multiplier applies to everything else.
const UPTIME_EVENT_EXEMPT_FUELS = new Set(GENERATOR_TYPE_ORDER
  .filter((type) => GENERATOR_TYPES[type].uptimeEvent === false)
  .flatMap((type) => GENERATOR_TYPES[type].fuels));

// Operators can retune refill caps per generator type without a rebuild, the
// same way runtime/data/admin-items.json is layered over the shipped catalog.
// Values are clamped so a malformed override cannot request a ten-million-item
// insert, and templateId is never overridable — fuel identity is fixed by the
// game, not by configuration.
function refillCaps(repoRoot) {
  const overridePath = resolve(repoRoot || "", "runtime/data/generator-refill-caps.json");
  let overrides = {};
  try {
    if (repoRoot && existsSync(overridePath)) overrides = JSON.parse(readFileSync(overridePath, "utf8")) || {};
  } catch (error) {
    console.warn(`Ignoring unreadable generator refill cap overrides: ${redact(error?.message || "Unexpected error.")}`);
  }
  const caps = {};
  for (const type of GENERATOR_TYPE_ORDER) {
    const defaults = GENERATOR_TYPES[type].refill;
    // No shipped cap means no refill, and an override cannot enable one.
    if (!defaults) continue;
    const merged = { ...defaults, ...(overrides[type] || {}) };
    merged.templateId = defaults.templateId;
    merged.stackSize = clampInt(merged.stackSize, defaults.stackSize, 1, 10000);
    merged.maxStacks = clampInt(merged.maxStacks, defaults.maxStacks, 1, 50);
    merged.totalCap = clampInt(merged.totalCap, defaults.totalCap, 1,
      Math.min(merged.stackSize * merged.maxStacks, GENERATOR_TYPES[type].volumeCap || Number.MAX_SAFE_INTEGER));
    caps[type] = merged;
  }
  return caps;
}

export async function portalGeneratorFuel(db, baseIds, { now = new Date() } = {}) {
  if (!baseIds.length) return new Map();
  const uptimePolicy = generatorUptimePolicy(now);
  const result = await db.query(`
    with requested_claims as (
      select distinct b.id, afe.actor_id
      from dune.buildings b
      join dune.building_instances bi on bi.building_id = b.id
      join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
      where b.id = any($1::bigint[])
    ), base_entities as (
      select distinct rc.id, claim_afe.entity_id as owner_entity_id
      from requested_claims rc
      join dune.actor_fgl_entities claim_afe on claim_afe.actor_id = rc.actor_id
    ), fuel_durations as (
      select * from unnest($2::text[], $3::numeric[]) as t(template_id, seconds)
    ), type_fuels as (
      select * from unnest($4::text[], $5::text[]) as t(generator_type, template_id)
    ), generator_types as (
      select * from unnest($6::text[], $7::text[]) as t(generator_type, building_type)
    ), generator_spec as (
      -- Classification is an explicit allowlist. Unknown placeables containing
      -- "generator" must not silently become oil generators and report an
      -- invented empty/zero state.
      --
      -- Holograms (placed but unbuilt) are not devices: they have no fuel
      -- component and must neither read as unstocked nor be refilled.
      select be.id::text base_id, p.id generator_id, gt.generator_type
      from base_entities be
      join dune.placeables p on p.owner_entity_id=be.owner_entity_id and p.is_hologram=false
      join generator_types gt on gt.building_type=lower(p.building_type)
    ), generator_state as (
      select gs.base_id, gs.generator_id, gs.generator_type,
        coalesce(stock.stocked_seconds, 0)::numeric stocked_seconds,
        coalesce(stock.total_units, 0)::int fuel_cells
      from generator_spec gs
      left join lateral (
        -- Stock is matched against the fuels the generator type accepts, never
        -- against whatever it reports burning right now. An idle generator
        -- stores the literal string 'None' in m_FuelBurningId.Name rather than
        -- SQL null, and reading that as a fuel id matched no inventory rows —
        -- reporting 0 runtime for generators holding hundreds of cells.
        --
        -- Generators and turbines accept one consumable, windtraps one of two
        -- filter tiers. Joining through type_fuels guarantees that an
        -- incompatible lubricant placed in a turbine's inventory contributes
        -- nothing to its queued reserve.
        select sum(i.stack_size * fd.seconds)::numeric stocked_seconds,
               sum(i.stack_size)::int total_units
        from dune.inventories inv
        join dune.items i on i.inventory_id=inv.id
        join type_fuels tf on tf.generator_type=gs.generator_type
          and tf.template_id=lower(i.template_id)
        join fuel_durations fd on fd.template_id=tf.template_id
        where inv.actor_id=gs.generator_id
      ) stock on true
    ), generator_runtime as (
      -- This is the verifiable queued fuel reserve shown in the generator's
      -- inventory. It is not an exact live countdown: the active burn marker
      -- and its timestamps can remain stale after restart/base load, so they
      -- cannot safely prove whether a partially consumed unit is still active.
      --
      -- m_FuelBurningInitialTime is deliberately NOT subtracted here. It resets
      -- on server restart / base load — whole cohorts of unrelated placeables
      -- share one value — so time elapsed since it says nothing about fuel
      -- actually consumed. Subtracting it reported well-stocked generators as
      -- empty, because the check tripped on whichever ones held the least fuel.
      select base_id, generator_id, generator_type, fuel_cells,
        stocked_seconds::bigint runtime_seconds,
        (fuel_cells = 0) has_no_queued_fuel
      from generator_state
    )
    select base_id, generator_type, count(*)::int generator_count, sum(fuel_cells)::int fuel_cells,
      -- Excludes generators with no queued fuel: including them dragged the
      -- minimum reserve to 0 even when other generators remained stocked. null
      -- means every generator in the group has no queued fuel.
      min(runtime_seconds) filter (where not has_no_queued_fuel)::bigint runtime_seconds,
      count(*) filter (where has_no_queued_fuel)::int unstocked_count
    from generator_runtime group by base_id, generator_type`, [
      baseIds,
      FUEL_TEMPLATE_IDS,
      FUEL_TEMPLATE_IDS.map((template) =>
        FUEL_BURN_SECONDS[template] * (UPTIME_EVENT_EXEMPT_FUELS.has(template) ? 1 : uptimePolicy.multiplier)),
      GENERATOR_TYPE_FUEL_PAIRS.map(([type]) => type),
      GENERATOR_TYPE_FUEL_PAIRS.map(([, template]) => template),
      GENERATOR_BUILDING_TYPE_PAIRS.map(([type]) => type),
      GENERATOR_BUILDING_TYPE_PAIRS.map(([, buildingType]) => buildingType)
    ]);
  const byBase = new Map();
  for (const row of result.rows) {
    const baseId = String(row.base_id);
    const type = row.generator_type;
    // row.runtime_seconds is null when every generator of this type has no
    // queued fuel. Keep it null long enough to exclude it from the base-wide
    // minimum reserve.
    const typeRuntimeSeconds = row.runtime_seconds == null ? null : Number(row.runtime_seconds);
    const detail = {
      type,
      name: GENERATOR_TYPES[type].name,
      fuelName: GENERATOR_TYPES[type].fuelName,
      fuelCells: Number(row.fuel_cells) || 0,
      generatorCount: Number(row.generator_count) || 0,
      runtimeSeconds: typeRuntimeSeconds || 0,
      unstockedCount: Number(row.unstocked_count) || 0
    };
    const current = byBase.get(baseId) || {
      fuelCells: 0,
      generatorCount: 0,
      windtrapCount: 0,
      runtimeSeconds: null,
      unstockedCount: 0,
      uptimeMultiplier: uptimePolicy.multiplier,
      uptimeEventLabel: uptimePolicy.label,
      uptimeEventEndsAt: uptimePolicy.endsAt,
      generators: []
    };
    // Windtraps and cooling systems get their own card (generators[]), but stay
    // out of the base-level power totals below.
    if (GENERATOR_TYPES[type].windtrap || GENERATOR_TYPES[type].consumer) {
      if (GENERATOR_TYPES[type].windtrap) current.windtrapCount += detail.generatorCount;
      current.generators.push(detail);
      current.generators.sort((left, right) =>
        GENERATOR_TYPE_ORDER.indexOf(left.type) - GENERATOR_TYPE_ORDER.indexOf(right.type));
      byBase.set(baseId, current);
      continue;
    }
    current.fuelCells += detail.fuelCells;
    current.generatorCount += detail.generatorCount;
    current.unstockedCount += detail.unstockedCount;
    if (typeRuntimeSeconds != null) {
      current.runtimeSeconds = current.runtimeSeconds == null
        ? typeRuntimeSeconds
        : Math.min(current.runtimeSeconds, typeRuntimeSeconds);
    }
    current.generators.push(detail);
    current.generators.sort((left, right) =>
      GENERATOR_TYPE_ORDER.indexOf(left.type) - GENERATOR_TYPE_ORDER.indexOf(right.type));
    byBase.set(baseId, current);
  }
  for (const value of byBase.values()) {
    value.allGeneratorsUnstocked = value.generatorCount > 0 && value.unstockedCount >= value.generatorCount;
    value.runtimeSeconds ||= 0;
  }
  return byBase;
}

async function portalGuild(db, identity) {
  const result = await db.query(`
    select g.guild_id::text guild_id,g.guild_name,gm.role_id::text role_id
    from dune.guild_members gm join dune.guilds g on g.guild_id=gm.guild_id
    where gm.player_id=any($1::bigint[]) limit 1`, [[identity.actor_id, identity.controller_id, identity.account_id]]);
  if (!result.rowCount) return null;
  const row = result.rows[0];
  const members = await guildMembers(db, row.guild_id);
  const leadership = await addonLeadershipPlayers(db).catch(() => ({ rows: [] }));
  const memberDetails = new Map();
  const memberNames = new Map();
  for (const member of leadership.rows || []) {
    for (const id of [member.actorId, member.controllerId, member.accountId].map(String).filter(Boolean)) memberDetails.set(id, member);
    const nameKey = String(member.name || "").trim().toLocaleLowerCase();
    if (nameKey && !memberNames.has(nameKey)) memberNames.set(nameKey, member);
  }
  const roster = (members.rows || []).map((member) => {
    const detail = memberDetails.get(String(member.player_id || ""))
      || memberNames.get(String(member.character_name || "").trim().toLocaleLowerCase())
      || {};
    return {
      name: member.character_name || detail.name || "Unknown Member",
      role: portalGuildRole(member.role_id),
      level: Math.min(200, Math.max(0, Number(detail.level) || 0)),
      status: String(detail.status || "Offline").toLocaleLowerCase() === "online" ? "Online" : "Offline"
    };
  }).sort((left, right) => {
    const roleOrder = { Leader: 0, Officer: 1, Member: 2 };
    return (roleOrder[left.role] ?? 3) - (roleOrder[right.role] ?? 3) || left.name.localeCompare(right.name);
  });
  return {
    name: row.guild_name || "Unknown Guild", role: portalGuildRole(row.role_id),
    membershipCount: roster.length,
    members: roster,
    onlineMembers: roster.filter((member) => member.status === "Online").map((member) => member.name)
  };
}

function portalGuildRole(roleId) {
  const value = Number(roleId);
  if (value >= GUILD_LEADER_ROLE_ID) return "Leader";
  if (value > 1) return "Officer";
  return "Member";
}

export async function completeJourneyNode(db, id, { nodeId }, journeyTagsData = {}) {
  const schema = await journeyIdentitySchema(db);
  await requireCapability(await supportsJourneySchema(db, schema), "Journey completion is unavailable for this game database schema.");
  const safeNodeId = validateJourneyNodeId(nodeId);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    await lockOfflineJourneyPlayer(tx, player);
    const tagIdentityId = playerJourneyIdentity(player, schema.tagIdColumn);
    if (isContractNode(safeNodeId, journeyTagsData)) {
      const tags = contractTagsForNode(safeNodeId, journeyTagsData);
      const removeTags = catalogStrings(journeyTagsData?.contract_remove_tags?.[safeNodeId]);
      const skills = catalogStrings(journeyTagsData?.contract_skill_grants?.[safeNodeId]);
      const tagResult = await applyDirectJourneyTags(tx, player, tags, "add", schema.tagIdColumn, tagIdentityId);
      const removed = await applyDirectJourneyTags(tx, player, removeTags, "remove", schema.tagIdColumn, tagIdentityId);
      const changedTags = [...tagResult.changedTags, ...removed.changedTags];
      if (changedTags.length) await changeJourneyCard(tx, player, schema, null, true, changedTags);
      const skillsGranted = await mutateContractSkills(tx, player.actorId, skills, "add");
      const dismissedContracts = await dismissActiveContracts(tx, player.actorId, contractShortNames(safeNodeId, journeyTagsData));
      const trackedContractCleared = await clearDanglingTrackedContract(tx, player.actorId);
      return { ok: true, player, nodeId: safeNodeId, updatedRows: 0, tagsApplied: tags.length, tagsRemoved: removeTags.length,
        factionBumps: tagResult.factionBumps, skillsGranted, dismissedContracts, trackedContractCleared, contract: true,
        message: "Contract completion was applied and will take effect on the next login." };
    }

    if (Object.hasOwn(journeyCards, safeNodeId)) return changeJourneyCard(tx, player, schema, safeNodeId, true);
    const journeyIdColumn = quoteIdentifier(schema.journeyIdColumn);
    const journeyIdentityId = playerJourneyIdentity(player, schema.journeyIdColumn);
    const updated = await tx.query(`
      update dune.journey_story_node
      set complete_condition_state = 'true'::jsonb, reveal_condition_state = 'true'::jsonb
      where ${journeyIdColumn} = $1
        and (story_node_id = $2 or starts_with(story_node_id, $2 || '.'))`, [journeyIdentityId, safeNodeId]);
    let updatedRows = Number(updated.rowCount || 0);
    if (updatedRows === 0) {
      const fallback = await tx.query(`
        insert into dune.journey_story_node
          (${journeyIdColumn}, story_node_id, has_pending_reward, complete_condition_state, reveal_condition_state, fail_condition_state, metadata_state, reset_group)
        values ($1, $2, false, 'true'::jsonb, 'true'::jsonb, '{}'::jsonb,
          jsonb_build_object('RandSeed', floor(random() * 2147483648)::integer), 'Default'::dune.JourneyStoryResetGroup)`, [journeyIdentityId, safeNodeId]);
      updatedRows = Number(fallback.rowCount || 1);
    }
    const tags = tagsForJourneyNodeSubtree(safeNodeId, journeyTagsData);
    const uniqueTags = [...new Set(tags)];
    const tagResult = await applyDirectJourneyTags(tx, player, uniqueTags, "add", schema.tagIdColumn, tagIdentityId);
    return { ok: true, player, nodeId: safeNodeId, updatedRows, tagsApplied: uniqueTags.length,
      factionBumps: tagResult.factionBumps,
      message: "Journey completion and its known rewards were applied and will take effect on the next login." };
  });
}

export async function resetJourneyNode(db, id, { nodeId }, journeyTagsData = {}) {
  const schema = await journeyIdentitySchema(db);
  await requireCapability(await supportsJourneySchema(db, schema), "Journey reset is unavailable for this game database schema.");
  const safeNodeId = validateJourneyNodeId(nodeId);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    await lockOfflineJourneyPlayer(tx, player);
    const tagIdentityId = playerJourneyIdentity(player, schema.tagIdColumn);
    if (isContractNode(safeNodeId, journeyTagsData)) {
      const tags = contractTagsForNode(safeNodeId, journeyTagsData);
      const skills = catalogStrings(journeyTagsData?.contract_skill_grants?.[safeNodeId]);
      const removed = await applyDirectJourneyTags(tx, player, tags, "remove", schema.tagIdColumn, tagIdentityId);
      if (removed.changedTags.length) await changeJourneyCard(tx, player, schema, null, false, removed.changedTags);
      const skillsRemoved = await mutateContractSkills(tx, player.actorId, skills, "remove");
      return { ok: true, player, nodeId: safeNodeId, updatedRows: 0, tagsRemoved: tags.length, skillsRemoved, contract: true,
        message: "Contract flags were reset for the next login. A contract item already consumed by completion is not recreated." };
    }
    if (Object.hasOwn(journeyCards, safeNodeId)) return changeJourneyCard(tx, player, schema, safeNodeId, false);
    const journeyIdColumn = quoteIdentifier(schema.journeyIdColumn);
    const journeyIdentityId = playerJourneyIdentity(player, schema.journeyIdColumn);
    const updated = await tx.query(`
      update dune.journey_story_node
      set complete_condition_state = '{}'::jsonb, has_pending_reward = false
      where ${journeyIdColumn} = $1 and (story_node_id = $2 or starts_with(story_node_id, $2 || '.'))`, [journeyIdentityId, safeNodeId]);
    await clearJourneyCooldowns(tx, player, safeNodeId, []);
    const tags = tagsForJourneyNodeSubtree(safeNodeId, journeyTagsData);
    await applyDirectJourneyTags(tx, player, tags, "remove", schema.tagIdColumn, tagIdentityId);
    return { ok: true, player, nodeId: safeNodeId, updatedRows: Number(updated.rowCount || 0), tagsRemoved: tags.length,
      message: "Journey state and mapped tags were reset for the next login. Previously granted rewards are retained." };
  });
}

export async function completeTutorial(db, id, { tutorialId }) {
  await requireCapability(await supportsTutorials(db), "Tutorial completion requires dune.tutorials and dune.tutorial_per_player.");
  const safeTutorialId = intParam(tutorialId, "tutorial id", 1, 32767);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    const known = await tx.query("select exists (select 1 from dune.tutorials where id = $1) as exists", [safeTutorialId]);
    if (!known.rows[0]?.exists) throw new Error(`Tutorial ${safeTutorialId} was not found in the game database.`);
    await writeTutorialEntry(tx, player.controllerId, safeTutorialId, 2);
    return { ok: true, player, tutorialId: safeTutorialId, state: 2 };
  });
}

export async function resetTutorial(db, id, { tutorialId }) {
  await requireCapability(await supportsTutorials(db), "Tutorial reset requires dune.tutorials and dune.tutorial_per_player.");
  const safeTutorialId = intParam(tutorialId, "tutorial id", 1, 32767);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    const deleted = await tx.query("delete from dune.tutorial_per_player where player_id = $1 and tutorial_id = $2", [player.controllerId, safeTutorialId]);
    return { ok: true, player, tutorialId: safeTutorialId, deletedRows: Number(deleted.rowCount || 0) };
  });
}

export async function deleteInventoryItem(db, playerId, itemId) {
  await requireCapability(await supportsInventoryDelete(db), "Inventory delete requires dune.items, dune.inventories, and dune.delete_item(bigint).");
  const safeItemId = intParam(itemId, "item id", 1);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, playerId);
    const item = await tx.query(`
      select i.id, i.template_id, i.stack_size, i.quality_level, i.position_index, i.inventory_id, inv.actor_id
      from dune.items i
      join dune.inventories inv on inv.id = i.inventory_id
      where i.id = $1 and inv.actor_id = $2
      for update`, [safeItemId, player.actorId]);
    if (!item.rows[0]) throw new Error("Inventory item was not found in the selected player's directly-owned inventory");
    await tx.query("select dune.delete_item($1::bigint)", [safeItemId]);
    const stillExists = await tx.query("select exists(select 1 from dune.items where id = $1 and inventory_id = $2) as exists", [safeItemId, item.rows[0].inventory_id]);
    if (stillExists.rows[0]?.exists) {
      await tx.query("delete from dune.items where id = $1 and inventory_id = $2", [safeItemId, item.rows[0].inventory_id]);
    }
    const deleted = await tx.query("select not exists(select 1 from dune.items where id = $1 and inventory_id = $2) as deleted", [safeItemId, item.rows[0].inventory_id]);
    if (!deleted.rows[0]?.deleted) throw new Error("Inventory item delete did not remove the item from the database.");
    return {
      ok: true,
      player,
      deleted: item.rows[0],
      message: playerOnline(player)
        ? `${item.rows[0].template_id || "Item"} was deleted from the database. The player may need to relog, refresh inventory, or restart the affected map before the item disappears in-game.`
        : `${item.rows[0].template_id || "Item"} was deleted from the database and will be gone when the player next joins.`
    };
  });
}

export async function updateInventoryItem(db, playerId, itemId, values) {
  await requireCapability(await supportsInventoryEdit(db), "Inventory edit requires dune.items and dune.inventories.");
  const safeItemId = intParam(itemId, "item id", 1);
  if (Object.prototype.hasOwnProperty.call(values || {}, "max_durability") && values.max_durability !== null && values.max_durability !== "") {
    throw new Error("Maximum durability is read-only because it is determined by the item created in-game");
  }
  const nextValues = Object.fromEntries(Object.entries(values || {}).filter(([key]) => INVENTORY_EDITABLE_COLUMNS.has(key)));
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, playerId);
    const owned = await tx.query(`
      select i.id, i.stats
      from dune.items i
      join dune.inventories inv on inv.id = i.inventory_id
      where i.id = $1 and inv.actor_id = $2
      for update`, [safeItemId, player.actorId]);
    if (!owned.rows[0]) throw new Error("Inventory item was not found in the selected player's directly-owned inventory");

    const hasCurrent = Object.prototype.hasOwnProperty.call(nextValues, "current_durability") && nextValues.current_durability !== null && nextValues.current_durability !== "";
    if (hasCurrent) {
      const stats = owned.rows[0].stats || {};
      const durability = { ...(stats.FItemStackAndDurabilityStats?.[1] || {}) };
      const maxDurability = Number(durability.MaxDurability);
      const storedMaxValue = Number.isFinite(maxDurability) && maxDurability !== 0
        ? durability.MaxDurability
        : durability.DecayedMaxDurability;
      const storedMax = numberParam(storedMaxValue, "stored max durability", 0);
      const nextCurrent = numberParam(nextValues.current_durability, "current durability", 0, storedMax);
      durability.CurrentDurability = nextCurrent;
      nextValues.stats = { ...stats, FItemStackAndDurabilityStats: [stats.FItemStackAndDurabilityStats?.[0] || [], durability] };
    }
    delete nextValues.current_durability;
    delete nextValues.max_durability;

    const rowId = JSON.stringify({ pk: { id: safeItemId } });
    return updateTableRow(tx, "dune", "items", rowId, nextValues);
  });
}

function validateAugmentIds(augments) {
  if (!Array.isArray(augments)) return [];
  const ids = augments.filter(Boolean).slice(0, 20).map((id) => validateTemplateId(id));
  return ids;
}

function isStandaloneAugmentTemplate(templateId) {
  const id = String(templateId || "");
  return Boolean(augmentCompatibilityCatalog().augments[id]) || /^T\d+_Augment_/i.test(id);
}

function normalizeStandaloneAugmentQuality(templateId, qualityLevel) {
  return isStandaloneAugmentTemplate(templateId) && qualityLevel < 1 ? 1 : qualityLevel;
}

function augmentRollPayloadFromStats(stats) {
  const augmentStats = stats?.FAugmentItemStats;
  if (!Array.isArray(augmentStats) || !augmentStats[1] || typeof augmentStats[1] !== "object") return null;
  const payload = augmentStats[1];
  return perfectAugmentRollPayload(payload);
}

function augmentRollCount(augmentId = "") {
  const entry = augmentCompatibilityCatalog().augments[String(augmentId || "")];
  const explicit = Number(entry?.rollCount ?? entry?.statRollCount);
  if (Number.isFinite(explicit) && explicit > 0) return Math.trunc(explicit);
  const gradeEffects = entry?.gradeEffects && typeof entry.gradeEffects === "object" ? Object.values(entry.gradeEffects) : [];
  const effectCounts = gradeEffects
    .filter(Array.isArray)
    .map((effects) => effects.length)
    .filter((count) => count > 0);
  if (effectCounts.length > 0) return Math.max(...effectCounts);
  if (typeof entry?.effectSummary === "string" && entry.effectSummary.trim()) {
    return Math.max(1, entry.effectSummary.split(";").map((part) => part.trim()).filter(Boolean).length);
  }
  return 1;
}

function perfectAugmentRollPayload(payload = {}, augmentId = "") {
  const rollCount = Array.isArray(payload.StatRolls) && payload.StatRolls.length > 0 ? payload.StatRolls.length : augmentRollCount(augmentId);
  return {
    StatRolls: Array.from({ length: rollCount }, () => 1),
    AppliedEffectIndices: Array.isArray(payload.AppliedEffectIndices) ? payload.AppliedEffectIndices : []
  };
}

function augmentItemText(templateId) {
  const metadata = adminItemMetadata().get(String(templateId || "")) || {};
  return [
    templateId,
    metadata.name,
    metadata.category,
    metadata.source
  ].filter(Boolean).join(" ").toLowerCase();
}

function normalizeAugmentName(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function augmentTemplateMetadata(templateId) {
  return adminItemMetadata().get(String(templateId || "")) || {};
}

function equipmentAugmentProfile(templateId) {
  const equipment = augmentCompatibilityCatalog().equipmentSlots;
  return Object.hasOwn(equipment, templateId) ? equipment[templateId] : undefined;
}

function augmentItemKindForTemplate(templateId) {
  const metadata = augmentTemplateMetadata(templateId);
  const category = String(metadata.category || "").toLowerCase();
  const source = String(metadata.source || "").toLowerCase();
  const text = augmentItemText(templateId);
  // A confirmed refined_resource/component (verified against
  // dune.gaming.tools, same catalog fill-item restricts grants to) can
  // never legitimately be a weapon or clothing piece, regardless of
  // words appearing in its display name. Found 2026-07-31: 13 of the
  // 75 fillable items (e.g. "Blade Parts", "Armor Plating", "Stillsuit
  // Tubing", "Ballistic Weave Fabric") were being misclassified as
  // weapon/clothing purely because their real crafting-material names
  // happen to contain weapon/clothing-adjacent keywords -- this
  // injected bogus FWeaponItemStats/full-durability stats or
  // FCustomizationStats-with-clothing-assumptions into what should be
  // a plain resource's stats via buildItemStats(). Checked before the
  // keyword-matching checks below, which remain unchanged for every
  // other item kind.
  if (metadata.group === "refined_resource" || metadata.group === "component") return "other";
  if (category === "schematics" || source === "schematics" || /_schematic$/i.test(String(templateId || "")) || /schematic/i.test(text)) return "schematic";
  if (
    category === "clothing" ||
    source === "clothing" ||
    /social|castoffs|garment|helmet|boots|gloves|stillsuit|still_suit|suit|top|bottom|shirt|pants|robe|cloak|hood|wearable|clothing|armor|chest|guard/i.test(text)
  ) return "clothing";
  if (
    category === "weapons" ||
    source === "weapons" ||
    /weapon|lasgun|lg\b|choamlg|spitdart|jabal|dmr|rifle|longrifle|logrifle|karpov|battle.?rifle|hark.?ar|unique.?ar|\bar\d*|br\d*|disruptor|smg|lmg|vulcan|atre.?lmg|drillshot|shotgun|scattergun|grda|pyrocket|fireball|flamethrower|rocket|missile|pistol|snubnose|rafiq|maula|sda|choamsda|uniquesda|melee|sword|blade|knife|dirk|rapier|kindjal|minotaur|dualblades|crysknife|dewreaper|ghola|hook/i.test(text)
  ) return "weapon";
  return "other";
}

function inferredAugmentItemTags(templateId) {
  const equipment = equipmentAugmentProfile(templateId);
  if (equipment) return [equipment.tag];
  const metadata = augmentTemplateMetadata(templateId);
  const namedTags = augmentCompatibilityCatalog().namedItems.get(normalizeAugmentName(metadata.name));
  if (namedTags?.length) return namedTags;
  return [];
}

function augmentTagsMatch(itemTags, augmentTags) {
  return augmentTags.some((augmentTag) => itemTags.some((itemTag) => itemTag === augmentTag || itemTag.startsWith(`${augmentTag}.`)));
}

function augmentAllowedForTemplate(templateId, augmentId) {
  const entry = augmentCompatibilityCatalog().augments[String(augmentId || "")];
  const augmentTags = Array.isArray(entry?.tags) ? entry.tags.map(String) : [];
  if (augmentTags.length === 0) return false;
  const itemTags = inferredAugmentItemTags(templateId);
  return itemTags.length > 0 && augmentTagsMatch(itemTags, augmentTags);
}

function validateAugmentsForTemplate(templateId, augmentIds) {
  if (!augmentIds.length) return;
  const equipment = equipmentAugmentProfile(templateId);
  const kind = equipment?.kind ?? augmentItemKindForTemplate(templateId);
  if (!equipment && kind !== "clothing" && kind !== "weapon") {
    throw new Error(`Cannot apply augments to ${templateId}. This template has no supported augment slots.`);
  }
  const maxAugments = equipment?.slots ?? (kind === "clothing" ? 2 : 3);
  if (augmentIds.length > maxAugments) throw new Error(`${templateId} supports up to ${maxAugments} augment(s).`);
  const invalid = augmentIds.filter((id) => !augmentAllowedForTemplate(templateId, id));
  if (invalid.length > 0) {
    const guidance = equipment ? "Select compatible augment(s) for this item." : `Select augment(s) that match this ${kind}.`;
    throw new Error(`Cannot apply ${invalid.join(", ")} to ${templateId}. ${guidance}`);
  }
}

function augmentSlotKeystoneIdsForTemplate(templateId) {
  const equipment = equipmentAugmentProfile(templateId);
  if (equipment) return equipment.kind === "vehiclePsu" ? [222, 228] : [211];
  const kind = augmentItemKindForTemplate(templateId);
  if (kind === "clothing") return [42, 43];
  if (kind !== "weapon") return [];

  const tags = inferredAugmentItemTags(templateId);
  const isMelee = tags.some((tag) => /MeleeWeapons/i.test(tag));
  const isRanged = tags.some((tag) => /RangedWeapons/i.test(tag));
  if (isMelee && !isRanged) return [44, 45, 46];
  if (isRanged && !isMelee) return [47, 48, 49];
  return [44, 45, 46, 47, 48, 49];
}

async function ensureAugmentSlotKeystones(tx, player, templateId, augmentIds = []) {
  if (!augmentIds.length) return { supported: true, insertedRows: 0, keystoneIds: [] };
  if (!(await tableExists(tx, "purchased_specialization_keystones")) || !(await tableExists(tx, "specialization_keystones_map"))) {
    return { supported: false, insertedRows: 0, keystoneIds: [] };
  }

  const keystoneIds = augmentSlotKeystoneIdsForTemplate(templateId);
  if (!keystoneIds.length) return { supported: true, insertedRows: 0, keystoneIds: [] };

  if (await tableExists(tx, "specialization_tracks")) {
    await withKnownLiveRefresh(tx, () => tx.query(`
      insert into dune.specialization_tracks (player_id, track_type, xp_amount, level)
      values ($1::bigint, 'Crafting'::dune.specializationtracktype, 3100, 19.338913)
      on conflict (player_id, track_type) do update
      set xp_amount = greatest(dune.specialization_tracks.xp_amount, excluded.xp_amount),
          level = greatest(dune.specialization_tracks.level, excluded.level)`, [player.controllerId]), { features: ["specialization"] });
  }

  const result = await withKnownLiveRefresh(tx, () => tx.query(`
    insert into dune.purchased_specialization_keystones (player_id, keystone_id)
    select $1::bigint, id
    from dune.specialization_keystones_map
    where id = any($2::bigint[])
    on conflict do nothing`, [player.controllerId, keystoneIds]), { features: ["keystones"] });
  return { supported: true, insertedRows: result.rowCount || 0, keystoneIds };
}

function normalizeAugmentQuality(value) {
  return intParam(value ?? 1, "augment grade", 1, 5);
}

function augmentRollScore(rowTemplateId, sourceTemplateId, rollPayload) {
  const rolls = Array.isArray(rollPayload?.StatRolls) ? rollPayload.StatRolls.map(Number) : [];
  const hasSpecificRoll = rolls.length > 1 || rolls.some((value) => value !== 1);
  return (sourceTemplateId && rowTemplateId === sourceTemplateId ? 100 : 0) + (hasSpecificRoll ? 10 : 0);
}

async function loadAugmentRollPayloads(tx, augmentIds = [], qualityOverride = null, { sourceTemplateId = "", excludeItemId = 0 } = {}) {
  const uniqueIds = [...new Set(augmentIds)];
  if (uniqueIds.length === 0) return new Map();
  const equipment = equipmentAugmentProfile(sourceTemplateId);
  if (equipment) {
    const expected = equipment.kind === "vehiclePsu"
      ? ["Crafting_CraftingKeystone_VehicleAugmentSlots9", "Crafting_CraftingKeystone_VehicleAugmentSlots81"]
      : ["Crafting_CraftingKeystone_UtilityAugmentSlots11"];
    const available = (await tableExists(tx, "specialization_keystones_map"))
      ? (await tx.query(
        "select name from dune.specialization_keystones_map where id = any($1::smallint[])",
        [augmentSlotKeystoneIdsForTemplate(sourceTemplateId)]
      )).rows : [];
    if (!expected.every((name) => available.some((row) => row.name === name))) {
      throw new Error("This item requires the Blood and Ice game update before its augments can be applied.");
    }
  }
  const overrideQuality = qualityOverride === null || qualityOverride === undefined ? null : normalizeAugmentQuality(qualityOverride);
  const scoredPayloads = new Map();
  const rows = await tx.query(`
    select distinct on (template_id) template_id, quality_level, stats
    from dune.items
    where template_id = any($1::text[])
      and stats ? 'FAugmentItemStats'
    order by template_id, id desc`, [uniqueIds]);
  const payloads = new Map();
  for (const row of rows.rows) {
    const payload = augmentRollPayloadFromStats(row.stats);
    if (payload) {
      payloads.set(row.template_id, { quality: overrideQuality ?? Number(row.quality_level ?? 1), rollData: payload });
      scoredPayloads.set(row.template_id, 0);
    }
  }
  const missingAfterStandalone = uniqueIds.filter((id) => !payloads.has(id));
  const patterns = uniqueIds.map((id) => `%${id}%`);
  if (patterns.length > 0) {
    const augmentedRows = await tx.query(`
      select id, template_id, stats
      from dune.items
      where stats ? 'FAugmentedItemStats'
        and stats::text like any($1::text[])
        and ($2::bigint = 0 or id <> $2::bigint)
      order by
        case when template_id = $3 then 0 else 1 end,
        id desc
      limit 200`, [patterns, Number(excludeItemId || 0), sourceTemplateId || ""]);
    for (const row of augmentedRows.rows) {
      const payload = row.stats?.FAugmentedItemStats?.[1];
      const applied = Array.isArray(payload?.AppliedAugments) ? payload.AppliedAugments : [];
      const rollData = Array.isArray(payload?.AppliedAugmentRollData) ? payload.AppliedAugmentRollData : [];
      const qualities = Array.isArray(payload?.AppliedAugmentQualities) ? payload.AppliedAugmentQualities : [];
      for (let index = 0; index < applied.length; index += 1) {
        const appliedId = typeof applied[index] === "string" ? applied[index] : applied[index]?.Name;
        if (!uniqueIds.includes(appliedId)) continue;
        const rollPayload = perfectAugmentRollPayload(rollData[index] || {}, appliedId);
        const score = augmentRollScore(row.template_id, sourceTemplateId, rollPayload);
        if (!payloads.has(appliedId) || score > (scoredPayloads.get(appliedId) ?? -1)) {
          payloads.set(appliedId, { quality: overrideQuality ?? Number(qualities[index] ?? 1), rollData: rollPayload });
          scoredPayloads.set(appliedId, score);
        }
      }
    }
  }
  for (const id of uniqueIds) {
    if (!payloads.has(id)) payloads.set(id, { quality: overrideQuality ?? 1, rollData: perfectAugmentRollPayload({}, id) });
  }
  return payloads;
}

function buildAugmentedItemStats(augmentIds = [], rollPayloads = new Map(), existing = []) {
  const missing = augmentIds.filter((id) => !rollPayloads.has(id));
  if (missing.length > 0) {
    throw new Error(`Cannot build augment payloads for: ${missing.join(", ")}.`);
  }
  return [
    Array.isArray(existing[0]) ? existing[0] : [],
    {
      ...existing[1],
      AppliedAugments: augmentIds.map((id) => ({ Name: id })),
      AppliedAugmentQualities: augmentIds.map((id) => rollPayloads.get(id).quality),
      AppliedAugmentRollData: augmentIds.map((id) => rollPayloads.get(id).rollData)
    }
  ];
}

function normalizeDurabilityStats(durabilityStats, fallback = {}) {
  const existing = Array.isArray(durabilityStats) ? durabilityStats : [[], {}];
  const first = Array.isArray(existing[0]) ? existing[0] : [];
  const durability = existing[1] && typeof existing[1] === "object" && !Array.isArray(existing[1])
    ? { ...existing[1] }
    : {};
  if (Object.keys(durability).length > 0) return [first, durability];

  const max = Number(fallback.max ?? fallback.current ?? 100);
  const current = Number(fallback.current ?? max);
  return [first, {
    CurrentDurability: current,
    MaxDurability: max,
    DecayedMaxDurability: max
  }];
}

function normalizeAugmentableBaseStats(templateId, stats = {}, durability = {}) {
  const kind = augmentItemKindForTemplate(templateId);
  if (kind !== "clothing" && kind !== "weapon") return stats || {};
  const next = { ...(stats || {}) };
  next.FCustomizationStats = removeLegacyAugmentsFromCustomization(next.FCustomizationStats);
  next.FItemStackAndDurabilityStats = normalizeDurabilityStats(next.FItemStackAndDurabilityStats, durability);
  if (kind === "weapon" && !Array.isArray(next.FWeaponItemStats)) {
    next.FWeaponItemStats = [[], { CurrentAmmo: 0 }];
  }
  return next;
}

function removeLegacyAugmentsFromCustomization(customizationStats) {
  const existingCustomization = Array.isArray(customizationStats) ? customizationStats : [[], {}];
  const first = Array.isArray(existingCustomization[0]) ? existingCustomization[0] : [];
  const cleanedFirst = first.filter((value) => !(typeof value === "string" && /^T\d+_Augment_/i.test(value)));
  return [cleanedFirst, existingCustomization[1] || {}];
}

function buildItemStats({ templateId = "", augments = [], durability = {}, rollPayloads = new Map() } = {}) {
  const durabilityObj = durability.max !== undefined
    ? { CurrentDurability: Number(durability.current ?? durability.max), MaxDurability: Number(durability.max), DecayedMaxDurability: Number(durability.max) }
    : {};
  // FCustomizationStats must only be present for weapon/clothing items
  // (the only kinds normalizeAugmentableBaseStats actually populates it
  // for) -- confirmed 2026-07-31 by diffing a raw insert's row against
  // a real, engine-verified reference row (granted via the live
  // adminGiveItemId RCON path, server logged "Verified inventory stack
  // increased"). The reference row for a plain resource (AzuriteOre)
  // has NO FCustomizationStats key at all; every prior raw insert here
  // unconditionally included an empty FCustomizationStats: [[], {}],
  // which the reference row never has. Still unconfirmed whether this
  // (or the also-newly-found is_new mismatch, see below) is what
  // actually blocks in-game visibility -- both are real, verified
  // structural differences from a known-good row, not yet proven as
  // the fix.
  const kind = augmentItemKindForTemplate(templateId);
  const baseStats = kind === "clothing" || kind === "weapon"
    ? { FCustomizationStats: [[], {}], FItemStackAndDurabilityStats: [[], durabilityObj] }
    : { FItemStackAndDurabilityStats: [[], durabilityObj] };
  const stats = normalizeAugmentableBaseStats(templateId, baseStats, durability);
  // Plain resources (not weapon/clothing -- those are already handled
  // above via normalizeAugmentableBaseStats -> normalizeDurabilityStats,
  // which fills in Current/Max/DecayedMaxDurability from the fallback)
  // previously never carried a DecayedMaxDurability key at all, unlike
  // every real, naturally-acquired resource item in this world's own
  // database (e.g. {"FItemStackAndDurabilityStats": [[],
  // {"DecayedMaxDurability": 0.0}]}) and unlike this repo's own
  // documented real item-stats format (docs/blueprints.md, the
  // BuildingBlueprint_CopyDevice solido example). This was found
  // 2026-07-31 while investigating a live report that fill-item (and
  // give-item) grants for plain resources never appear in a storage
  // container in-game, even after a full relog -- this fix makes the
  // stats shape match real items exactly, which is a genuine
  // correctness improvement regardless. HOWEVER: this fix has NOT been
  // confirmed to actually resolve the in-game visibility problem --
  // a live test after deploying this change still showed nothing
  // appearing in-game. The root cause of the in-game visibility issue
  // remains open; do not treat this comment as evidence it's fixed.
  // Applied only after normalizeAugmentableBaseStats, so it does not
  // affect items that function already handles (kind === "clothing" or
  // "weapon").
  const statsDurability = stats.FItemStackAndDurabilityStats;
  if (Array.isArray(statsDurability) && statsDurability[1] && typeof statsDurability[1] === "object" && !("DecayedMaxDurability" in statsDurability[1])) {
    stats.FItemStackAndDurabilityStats = [statsDurability[0], { ...statsDurability[1], DecayedMaxDurability: 0.0 }];
  }
  if (isStandaloneAugmentTemplate(templateId)) {
    const payload = rollPayloads.get(templateId)?.rollData;
    if (!payload) throw new Error(`Cannot build standalone augment payload for: ${templateId}.`);
    stats.FAugmentItemStats = [[], payload];
  }
  if (augments.length > 0) stats.FAugmentedItemStats = buildAugmentedItemStats(augments, rollPayloads);
  return stats;
}

function currentEpochSeconds() {
  return Math.floor(Date.now() / 1000);
}

function itemInsertShape(baseColumns, baseValues, itemColumns) {
  const columns = [...baseColumns];
  const values = [...baseValues];
  if (itemColumns.has("is_new")) {
    // Was hardcoded false for every admin-inserted item. Confirmed
    // 2026-07-31 by diffing against a real, engine-verified reference
    // row (granted via the live adminGiveItemId RCON path, server
    // logged "Verified inventory stack increased") -- that row has
    // is_new = true, matching dune.items' own column default. Still
    // unconfirmed whether this (or the also-newly-found
    // FCustomizationStats mismatch, see buildItemStats) is what
    // actually blocks in-game visibility for raw-inserted items.
    columns.push("is_new");
    values.push(true);
  }
  if (itemColumns.has("acquisition_time")) {
    columns.push("acquisition_time");
    values.push(currentEpochSeconds());
  }
  return { columns, values };
}

function extractAugmentIdsFromStats(stats) {
  const found = [];
  const visit = (value) => {
    if (!value) return;
    if (typeof value === "string") {
      if (/^T\d+_Augment_/i.test(value)) found.push(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value === "object") Object.values(value).forEach(visit);
  };
  visit(stats?.FAugmentedItemStats);
  visit(stats?.FCustomizationStats);
  return [...new Set(found)];
}

export async function augmentInventoryItem(db, playerId, itemId, { augments = [], augmentQuality = 1 } = {}) {
  await requireCapability(await supportsInventoryEdit(db), "Augment inventory item requires dune.items and dune.inventories.");
  const safeItemId = intParam(itemId, "item id", 1);
  const augmentIds = validateAugmentIds(augments);
  const augmentQualityLevel = normalizeAugmentQuality(augmentQuality);
  if (augmentIds.length === 0) throw new Error("At least one augment ID is required");
  return db.transaction(async (tx) => {
    const itemColumns = await columnsFor(tx, "items");
    const metadataSelect = [
      itemColumns.has("is_new") ? "i.is_new" : "null::boolean as is_new",
      itemColumns.has("acquisition_time") ? "i.acquisition_time" : "null::bigint as acquisition_time"
    ].join(", ");
    const player = await resolvePlayerMutationTarget(tx, playerId);
    requireOfflinePlayer(player, "Apply augments");
    const owned = await tx.query(`
      select i.id, i.stats, i.template_id, ${metadataSelect}
      from dune.items i
      join dune.inventories inv on inv.id = i.inventory_id
      where i.id = $1 and inv.actor_id = $2
      for update`, [safeItemId, player.actorId]);
    if (!owned.rows[0]) throw new Error("Inventory item was not found in the selected player's directly-owned inventory");
    const existing = owned.rows[0].stats || {};
    const existingAugments = extractAugmentIdsFromStats(existing);
    const nextAugments = [...new Set(augmentIds)].slice(0, 20);
    validateAugmentsForTemplate(owned.rows[0].template_id, nextAugments);
    const rollPayloads = await loadAugmentRollPayloads(tx, nextAugments, augmentQualityLevel, { sourceTemplateId: owned.rows[0].template_id, excludeItemId: safeItemId });
    const slotUnlocks = await ensureAugmentSlotKeystones(tx, player, owned.rows[0].template_id, nextAugments);
    const nextStats = {
      ...normalizeAugmentableBaseStats(owned.rows[0].template_id, existing),
      FAugmentedItemStats: buildAugmentedItemStats(nextAugments, rollPayloads, existing.FAugmentedItemStats || [])
    };
    const setClauses = ["stats = $1::jsonb"];
    const values = [JSON.stringify(nextStats)];
    if (itemColumns.has("is_new")) {
      values.push(false);
      setClauses.push(`is_new = $${values.length}`);
    }
    if (itemColumns.has("acquisition_time") && Number(owned.rows[0].acquisition_time || 0) <= 0) {
      values.push(currentEpochSeconds());
      setClauses.push(`acquisition_time = $${values.length}`);
    }
    values.push(safeItemId);
    await tx.query(`update dune.items set ${setClauses.join(", ")} where id = $${values.length}`, values);
    return { ok: true, itemId: safeItemId, templateId: owned.rows[0].template_id, augments: nextAugments, augmentQuality: augmentQualityLevel, previous: existingAugments, slotUnlocks };
  });
}

export async function playerInventoryItemIds(db, playerId, templateId) {
  const target = intParam(playerId, "player id", 1);
  const resolvedTemplate = validateTemplateId(templateId);
  const result = await db.query(`
    select i.id::bigint as id
    from dune.items i
    join dune.inventories inv on inv.id = i.inventory_id
    where inv.actor_id = $1
      and i.template_id = $2`, [target, resolvedTemplate]);
  return result.rows.map((row) => Number(row.id)).filter((id) => Number.isFinite(id));
}

export async function maxPlayerInventoryItemId(db, playerId, templateId) {
  const ids = await playerInventoryItemIds(db, playerId, templateId);
  return ids.length > 0 ? Math.max(...ids) : 0;
}

export async function augmentNewestPlayerItem(db, playerId, templateId, { afterItemId = 0, existingItemIds = [], augments = [], augmentQuality = 1 } = {}) {
  const target = intParam(playerId, "player id", 1);
  const resolvedTemplate = validateTemplateId(templateId);
  const safeAfterItemId = intParam(afterItemId || 0, "after item id", 0);
  const knownItemIds = Array.isArray(existingItemIds)
    ? [...new Set(existingItemIds.map((id) => intParam(id, "existing item id", 1)))]
    : [];
  const augmentIds = validateAugmentIds(augments);
  if (augmentIds.length === 0) throw new Error("At least one augment ID is required");
  const augmentQualityLevel = normalizeAugmentQuality(augmentQuality);
  validateAugmentsForTemplate(resolvedTemplate, augmentIds);
  return db.transaction(async (tx) => {
    const itemColumns = await columnsFor(tx, "items");
    const found = await tx.query(`
      select i.id, i.stats, i.template_id
      from dune.items i
      join dune.inventories inv on inv.id = i.inventory_id
      where inv.actor_id = $1
        and i.template_id = $2
        and (
          coalesce(array_length($3::bigint[], 1), 0) = 0
          or not (i.id = any($3::bigint[]))
        )
        and (
          coalesce(array_length($3::bigint[], 1), 0) > 0
          or i.id > $4
        )
      order by i.id desc
      limit 1
      for update`, [target, resolvedTemplate, knownItemIds, safeAfterItemId]);
    const item = found.rows[0];
    if (!item) throw new Error(`${resolvedTemplate} was granted live, but the new inventory row was not found yet`);
    const owner = await tx.query(`
      select coalesce(player_controller_id, $1::bigint) as controller_id
      from dune.player_state
      where player_pawn_id = $1::bigint or id = $1::bigint
      limit 1`, [target]);
    const player = { actorId: target, controllerId: Number(owner.rows[0]?.controller_id || target) };
    const rollPayloads = await loadAugmentRollPayloads(tx, augmentIds, augmentQualityLevel, { sourceTemplateId: resolvedTemplate, excludeItemId: Number(item.id) });
    const slotUnlocks = await ensureAugmentSlotKeystones(tx, player, resolvedTemplate, augmentIds);
    const nextStats = {
      ...normalizeAugmentableBaseStats(resolvedTemplate, item.stats || {}, { current: 100, max: 100 }),
      FAugmentedItemStats: buildAugmentedItemStats(augmentIds, rollPayloads, item.stats?.FAugmentedItemStats || [])
    };
    const setClauses = ["stats = $1::jsonb"];
    const values = [JSON.stringify(nextStats)];
    if (itemColumns.has("is_new")) {
      values.push(false);
      setClauses.push(`is_new = $${values.length}`);
    }
    values.push(item.id);
    await tx.query(`update dune.items set ${setClauses.join(", ")} where id = $${values.length}`, values);
    return { ok: true, itemId: Number(item.id), templateId: resolvedTemplate, augments: augmentIds, augmentQuality: augmentQualityLevel, slotUnlocks };
  });
}

export async function playerItemAugmentState(db, playerId, itemId, expectedAugments = []) {
  const target = intParam(playerId, "player id", 1);
  const safeItemId = intParam(itemId, "item id", 1);
  const expected = validateAugmentIds(expectedAugments);
  const result = await db.query(`
    select i.id, i.template_id, i.stats
    from dune.items i
    join dune.inventories inv on inv.id = i.inventory_id
    where i.id = $1 and inv.actor_id = $2
    limit 1`, [safeItemId, target]);
  const item = result.rows[0];
  if (!item) return { ok: false, itemId: safeItemId, reason: "missing" };
  const stats = item.stats || {};
  const applied = extractAugmentIdsFromStats(stats);
  const missingAugments = expected.filter((id) => !applied.includes(id));
  const kind = augmentItemKindForTemplate(item.template_id);
  const missingBaseStats = kind === "weapon" && !Array.isArray(stats.FWeaponItemStats);
  const durabilityStats = Array.isArray(stats.FItemStackAndDurabilityStats) ? stats.FItemStackAndDurabilityStats[1] : null;
  const missingDurability = (kind === "weapon" || kind === "clothing") && (
    !durabilityStats ||
    typeof durabilityStats !== "object" ||
    (
      durabilityStats.CurrentDurability === undefined &&
      durabilityStats.MaxDurability === undefined &&
      durabilityStats.DecayedMaxDurability === undefined
    )
  );
  return {
    ok: missingAugments.length === 0 && !missingBaseStats && !missingDurability,
    itemId: Number(item.id),
    templateId: item.template_id,
    appliedAugments: applied,
    missingAugments,
    missingBaseStats,
    missingDurability,
    kind
  };
}

// Mitigation for a real, confirmed live collision risk (2026-08-19, see
// docs/incidents/INC-2026-08-19-GIVE-FILL-POSITION-INDEX-COLLISION.md):
// the live game engine only reads/claims dune.items rows at server
// startup, so a console-inserted row and a genuine in-game inventory
// move/pickup can both target the same position_index in the same
// container while the map stays running. When that happens, the row that
// loses the race is never claimed on the next restart -- permanently
// orphaned, though not deleted or corrupted. In-game additions/moves
// typically fill a container low-to-high (position_index 0 upward), so a
// console Give picks the HIGHEST unused slot below max_item_count instead
// of the lowest, to reduce (not eliminate -- a full or nearly-full
// container still collides) the chance of landing on a slot the engine is
// about to claim. Per explicit operator direction: this mitigation
// applies to Give (a specific quantity is going into a specific new slot,
// so "furthest from where the engine is filling" is a meaningful,
// implementable reduction) but NOT to Fill (which is meant to top up a
// container to its real capacity -- deliberately filling toward the same
// end the engine does, so there is no meaningful "high end" left once
// Fill has done its job; Fill's own risk is documented, not mitigated).
// Falls back to the pre-existing lowest-next-free behavior when
// max_item_count is 0 (unknown/uncapped on this schema), since there is
// no known high end to start from in that case.

// Per-item max stack size adherence (issue #430). The game engine enforces a
// per-item stack limit, but raw give/fill inserts bypass the engine's own
// stack validation (the RCON grant path's "Verified inventory stack
// increased"), so these paths must split an oversized quantity across
// multiple rows themselves. Stack data is curated in admin-items.json's
// optional stackSize field, exactly like volume; an item with no stackSize
// keeps the pre-existing single-row behavior. Seed-value provenance (each
// value needs a stated source -- see docs/console/base-inventory.md's
// curation note before adding more), externally re-verified 2026-08-20
// against dune.gaming.tools's item data feed (the maxStackSize field,
// after an operator challenge to validate against an external source):
// MelangeSpice 500 (operator-stated from the live game, 2026-08-20,
// issue #430) and both lubricants 100 confirmed correct. Oil and
// SpicedFuelCell were initially seeded at 499 from GENERATOR_TYPES'
// refill block -- WRONG; that refill value is a policy choice (possibly
// a deliberate margin below the true cap), not the engine's real limit.
// The true limit for both is 500, matching addonSeedJob.js's pre-existing
// value (issue #432 tracked this exact contradiction before it was
// externally resolved). GENERATOR_TYPES' own 499 refill value is left
// unchanged here -- it is a separate, already-live system; whether it
// should be raised to 500 is a live-verified change of its own, not a
// data-correction one.
// Case-insensitive (L2 audit, Architect hat): the engine/DB treats
// template ids case-insensitively (refillBaseGenerators matches fuels with
// lower()), so a case-variant of a catalogued id must hit the same limit
// rather than silently bypassing it. Lazily derived from adminItemMetadata,
// so it shares that loader's process-lifetime cache semantics.
let stackSizeByLowerTemplateId = null;
function maxStackSizeForTemplate(templateId) {
  const metadata = adminItemMetadata();
  const key = String(templateId || "");
  const direct = metadata.get(key)?.stackSize;
  if (Number.isInteger(direct) && direct > 0) return direct;
  if (!stackSizeByLowerTemplateId) {
    stackSizeByLowerTemplateId = new Map();
    for (const [id, entry] of metadata) {
      if (Number.isInteger(entry.stackSize) && entry.stackSize > 0) {
        stackSizeByLowerTemplateId.set(id.toLowerCase(), entry.stackSize);
      }
    }
  }
  return stackSizeByLowerTemplateId.get(key.toLowerCase()) || 0;
}

// Runaway backstop, NOT an operational limit (revised per explicit operator
// direction, 2026-08-20): a give/fill computes full stacks plus one final
// remainder stack and completes in ONE action, bounded only by the
// container's real capacity (slots/volume) -- stopping partway and telling
// the operator to rerun is bad UX. This backstop exists solely to protect
// the database from a pathological transaction (e.g. 1,000,000 units of a
// 1-per-stack item = a million-row insert); realistic operations never
// reach it (1,000 rows = 500,000 units of a 500-per-stack item).
const MAX_STACK_ROWS_PER_OPERATION = 1000;

// Splits a total quantity into per-row stack sizes of at most maxStack each,
// bounded by the container's remaining slots (Infinity when uncapped) and
// MAX_STACK_ROWS_PER_OPERATION. maxStack <= 0 means "no catalogued stack
// data": a single row carrying the full quantity, the pre-existing behavior.
// clamped reports whether the plan's total fell short of the requested one.
// clampReason distinguishes WHY a plan fell short (L2 audit, Architect/UI
// hats): "slots" means the container's real remaining slot capacity bound
// it (final -- retrying cannot help), "stack-rows" means only the
// per-operation row cap did (the container has room -- repeating the action
// adds more). Callers fold their own pre-plan volume clamp in as "volume".
// rowCap exists so the batch path can pass its shared remaining budget.
function planStackRows(totalQuantity, maxStack, slotsAvailable, rowCap = MAX_STACK_ROWS_PER_OPERATION) {
  if (!(maxStack > 0)) return { stacks: [totalQuantity], total: totalQuantity, clamped: false, clampReason: null };
  const slotBudget = Number.isFinite(slotsAvailable) ? Math.max(0, Math.trunc(slotsAvailable)) : Infinity;
  const rowBudget = Math.min(slotBudget, rowCap);
  const total = Math.min(totalQuantity, maxStack * rowBudget);
  const stacks = [];
  let remaining = total;
  while (remaining > 0) {
    const stack = Math.min(maxStack, remaining);
    stacks.push(stack);
    remaining -= stack;
  }
  const clamped = total < totalQuantity;
  return { stacks, total, clamped, clampReason: clamped ? (slotBudget < rowCap ? "slots" : "stack-rows") : null };
}

// L2 audit H-1 fix (DBA hat), generalized: for a slot-capped inventory,
// every split path claims positions from a ONE-TIME occupied-set read (the
// same query and pigeonhole guard the batch path's claimPositionIndex uses)
// -- Give claims the HIGHEST free in-range slots (the 2026-08-19 collision
// mitigation: the engine claims low slots at restart), Fill and player Give
// claim the LOWEST -- so no path can ever write a row at or beyond
// max_item_count (the old Fill/player max(position_index)+1 convention
// started AT max_item_count after any high-end Give, and a split amplified
// that to an entire operation's rows landing outside the engine's slot
// grid). The single read also replaces Give's previous
// per-row generate_series re-query (2 round trips per stack row under the
// inventory lock). An uncapped inventory keeps the pre-existing max+1
// convention for all paths, which cannot go out of range.
async function createStackPositionClaimer(tx, inventoryId, maxItemCount, direction) {
  if (!maxItemCount || maxItemCount <= 0) {
    const fallback = await tx.query("select coalesce(max(position_index), -1)::int + 1 as position_index from dune.items where inventory_id = $1", [inventoryId]);
    let next = Number(fallback.rows[0]?.position_index || 0);
    return () => next++;
  }
  const positions = await tx.query("select position_index from dune.items where inventory_id = $1", [inventoryId]);
  const occupied = new Set();
  for (const row of positions.rows) {
    const idx = Number(row.position_index);
    if (Number.isFinite(idx)) occupied.add(idx);
  }
  const step = direction === "high" ? -1 : 1;
  let cursor = direction === "high" ? maxItemCount - 1 : 0;
  return () => {
    while (cursor >= 0 && cursor < maxItemCount) {
      const idx = cursor;
      cursor += step;
      if (!occupied.has(idx)) return idx;
    }
    throw new Error("Could not determine a safe item slot for this container -- its item slot indexes appear inconsistent. Please report this so it can be investigated.");
  };
}

// Operator-facing outcome sentence shared by the four container give/fill
// paths -- also what the standalone Storage tab renders (it has no
// clamp-aware UI of its own, unlike the Bases tab).
function stackOutcomeMessage(verb, templateId, plan, requestedQuantity, clamped, clampReason) {
  const stackNote = plan.stacks.length > 1 ? ` in ${plan.stacks.length} stacks` : "";
  if (!clamped) return `${templateId} x${plan.total} was ${verb}${stackNote}.`;
  if (clampReason === "stack-rows") {
    const requestedNote = requestedQuantity === null ? "" : ` of the requested ${requestedQuantity}`;
    return `${templateId} x${plan.total} was ${verb}${stackNote} -- stopped at the ${MAX_STACK_ROWS_PER_OPERATION}-stack per-operation limit${requestedNote}; the container has room, repeat the action to add more.`;
  }
  const axis = clampReason === "volume" ? "remaining volume" : "remaining item slots";
  return `Only ${plan.total} of the requested ${requestedQuantity} x ${templateId} fit the container's ${axis} and was ${verb}${stackNote}.`;
}

// Shared insert loop for the four container give/fill paths: one dune.items
// row per planned stack, each claiming its own position index via the
// caller's own convention (createStackPositionClaimer "high" for Give,
// lowest-next-free for Fill, claimPositionIndex for the batch path). Returns
// the inserted rows in insertion order.
async function insertPlannedStackRows(tx, itemColumns, { inventoryId, templateId, qualityLevel, stats, itemVolumeNum, stacks, claimPosition }) {
  const rows = [];
  for (const rowStackSize of stacks) {
    const positionIndex = await claimPosition();
    const insertColumns = ["inventory_id", "template_id", "stack_size", "quality_level", "position_index", "stats"];
    const insertValues = [inventoryId, templateId, rowStackSize, qualityLevel, positionIndex, JSON.stringify(stats)];
    if (itemColumns.has("volume_override")) {
      insertColumns.push("volume_override");
      insertValues.push(volumeOverrideForInsert(itemVolumeNum));
    }
    const insert = itemInsertShape(insertColumns, insertValues, itemColumns);
    const inserted = await tx.query(`
      insert into dune.items (${insert.columns.join(", ")})
      values (${insert.values.map((_, index) => {
        const col = insertColumns[index];
        if (col === "stats") return `$${index + 1}::jsonb`;
        if (col === "volume_override") return `$${index + 1}::real`;
        return `$${index + 1}`;
      }).join(", ")})
      returning id, template_id, stack_size, quality_level, position_index, inventory_id, volume_override`, insert.values);
    rows.push(inserted.rows[0]);
  }
  return rows;
}

// Game-created rows normally leave volume_override NULL, which means "use the
// template's catalog volume" rather than zero. Capacity checks must therefore
// resolve each occupied stack instead of summing only explicit overrides.
function resolvedItemUnitVolume(templateId, volumeOverride) {
  if (volumeOverride !== null && volumeOverride !== undefined) {
    const explicit = Number(volumeOverride);
    if (Number.isFinite(explicit) && explicit >= 0) return explicit;
  }
  const catalogValue = adminItemMetadata().get(String(templateId || ""))?.volume;
  if (catalogValue !== null && catalogValue !== undefined) {
    const catalog = Number(catalogValue);
    if (Number.isFinite(catalog) && catalog >= 0) return catalog;
  }
  return null;
}

async function inventoryVolumeState(tx, inventoryId) {
  const result = await tx.query(
    "select template_id, stack_size, volume_override from dune.items where inventory_id = $1",
    [inventoryId]
  );
  let currentVolume = 0;
  const unknownTemplates = new Set();
  for (const row of result.rows) {
    const templateId = String(row.template_id || "");
    const quantity = Math.max(0, Number(row.stack_size) || 0);
    if (!templateId || quantity === 0) continue;
    const unitVolume = resolvedItemUnitVolume(templateId, row.volume_override);
    if (unitVolume === null) unknownTemplates.add(templateId);
    else currentVolume += unitVolume * quantity;
  }
  return { currentVolume, unknownTemplates: [...unknownTemplates] };
}

function requireCompleteInventoryVolume(state) {
  if (state.unknownTemplates.length === 0) return;
  const preview = state.unknownTemplates.slice(0, 3).join(", ");
  const more = state.unknownTemplates.length > 3 ? ` and ${state.unknownTemplates.length - 3} more` : "";
  throw new Error(`Storage volume cannot be calculated safely because ${preview}${more} has no known item volume. Remove the unknown item or update the item catalog before adding more.`);
}

// Volumes originate in PostgreSQL REAL columns, so a mathematically exact
// final unit can arrive as 0.999999999999 of a unit. Compare fixed micro-units
// to avoid rejecting that valid last item while still never exceeding capacity.
function quantityThatFitsByVolume(maxVolume, currentVolume, unitVolume) {
  const scale = 1_000_000;
  const max = Math.round(maxVolume * scale);
  const current = Math.round(currentVolume * scale);
  const unit = Math.round(unitVolume * scale);
  if (unit <= 0) return Number.MAX_SAFE_INTEGER;
  return Math.max(0, Math.floor(Math.max(0, max - current) / unit));
}

// FIX (found during upstream PR #182 post-merge review, 2026-08-20):
// every Give/Fill insert site computed itemVolumeNum as `Number(itemVolume)
// || 0` (see each function's own param default below) and then wrote that
// value straight into volume_override -- indistinguishable, at the
// database level, from a real, catalogued, exactly-zero volume. server.js's
// own route handlers already document this exact gap ("itemVolume defaults
// to 0 for any item without catalogued volume data") but the fix belongs
// here, at the one place that actually writes the column: NULL means "use
// the engine's own catalog volume" (the resolvedItemUnitVolume()/
// inventoryVolumeState() convention this file already established above),
// so an uncatalogued item's per-unit volume must be stored as NULL, not 0
// -- storing 0 makes the engine display the item as having no volume at
// all, rather than falling back to its own real catalog value.
function volumeOverrideForInsert(itemVolumeNum) {
  return itemVolumeNum > 0 ? itemVolumeNum : null;
}

export async function giveItemToStorage(db, storageId, { itemName = "", itemId = "", templateId = "", quantity = 1, quality = 0, itemVolume = 0, augments = [], augmentQuality = 1 }) {
  await requireCapability(await supportsStorageGiveItem(db), "Storage give-item requires compatible dune.inventories and dune.items insert columns including volume_override.");
  const target = intParam(storageId, "storage id", 1);
  const resolvedTemplate = validateTemplateId(templateId || itemId || itemName);
  const requestedQuantity = intParam(quantity, "quantity", 1, 1000000);
  const qualityLevel = normalizeStandaloneAugmentQuality(resolvedTemplate, intParam(quality, "quality", 0, 1000000));
  const augmentIds = validateAugmentIds(augments);
  const augmentQualityLevel = normalizeAugmentQuality(augmentQuality);
  validateAugmentsForTemplate(resolvedTemplate, augmentIds);
  // itemVolume mirrors fillItemToStorage's own volume accounting -- both
  // paths insert into the same dune.items/dune.inventories shape and must
  // agree on what "full" means. Before this, give-item only checked slot
  // count and never checked or recorded volume_override at all, so an
  // operator could give an item whose declared volume exceeded a
  // container's remaining volume, and every subsequent fill-item volume
  // check would silently undercount real usage because give-item's rows
  // never contributed to the sum(volume_override) total in the first
  // place. Found during the 2026-08-18 raw-resource design review, not a
  // live incident -- fixed proactively before it could become one.
  const itemVolumeNum = Number(itemVolume) || 0;
  return db.transaction(async (tx) => {
    const itemColumns = await columnsFor(tx, "items");
    const storage = await tx.query(`
      select id, actor_id, coalesce(max_item_count, 0)::int as max_item_count, coalesce(max_item_volume, 0)::real as max_item_volume
      from dune.inventories
      where actor_id = $1
      order by id
      limit 1
      for update`, [target]);
    if (!storage.rows[0]) throw new Error("Storage inventory was not found for the selected storage actor");
    const inventory = storage.rows[0];
    const count = await tx.query("select count(*)::int as count from dune.items where inventory_id = $1", [inventory.id]);
    const currentCount = Number(count.rows[0]?.count || 0);
    // A container's slot count is the one capacity axis a single give
    // cannot be partially satisfied against -- one give always consumes
    // exactly one slot regardless of quantity, so "no slots left" really
    // does mean nothing at all can be given. This stays a hard rejection.
    if (inventory.max_item_count > 0 && currentCount >= inventory.max_item_count) throw new Error("Storage is full by item slot count");
    // A requested quantity that would exceed the container's remaining
    // VOLUME is clamped down to whatever actually fits, not rejected
    // outright -- giving 375 of a requested 500 is a strictly better
    // outcome than giving 0 of 500 and forcing the operator to guess a
    // smaller number and retry. Each item has a known per-unit volume, so
    // the maximum quantity that fits is always computable directly.
    // Genuinely zero room (not even 1 unit fits) is still a real
    // rejection -- there is nothing to report as given in that case.
    let stackSize = requestedQuantity;
    let clamped = false;
    if (inventory.max_item_volume > 0 && itemVolumeNum > 0) {
      // volume_override is a PER-UNIT value (see the 2026-08-19 correction
      // below) -- the running total for the inventory is volume_override *
      // stack_size, summed across rows, never volume_override alone.
      const volume = await inventoryVolumeState(tx, inventory.id);
      requireCompleteInventoryVolume(volume);
      const currentVolume = volume.currentVolume;
      const maxFit = quantityThatFitsByVolume(inventory.max_item_volume, currentVolume, itemVolumeNum);
      if (stackSize > maxFit) {
        if (maxFit < 1) {
          throw new Error(`Storage is full by volume (${currentVolume.toFixed(1)}/${inventory.max_item_volume.toFixed(1)} used, no room for even 1 unit of ${resolvedTemplate})`);
        }
        stackSize = maxFit;
        clamped = true;
      }
    }
    // Per-item stack-limit split (issue #430) -- see planStackRows' comment.
    // Each stack row consumes its own slot, so the plan is bounded by the
    // container's remaining slot count as well as the per-operation row cap.
    const slotsAvailable = inventory.max_item_count > 0 ? inventory.max_item_count - currentCount : Infinity;
    const plan = planStackRows(stackSize, maxStackSizeForTemplate(resolvedTemplate), slotsAvailable);
    let clampReason = clamped ? "volume" : null;
    if (plan.clamped) {
      clamped = true;
      clampReason = plan.clampReason;
    }
    const standaloneAugment = isStandaloneAugmentTemplate(resolvedTemplate);
    const rollPayloads = await loadAugmentRollPayloads(
      tx,
      standaloneAugment ? [resolvedTemplate] : augmentIds,
      standaloneAugment ? qualityLevel : augmentQualityLevel,
      { sourceTemplateId: resolvedTemplate }
    );
    const stats = buildItemStats({ templateId: resolvedTemplate, augments: augmentIds, rollPayloads });
    // CORRECTED 2026-08-19 (real live in-game bug, see
    // docs/incidents/INC-2026-08-19-VOLUME-OVERRIDE-DOUBLE-MULTIPLIED.md):
    // volume_override must be the item's PER-UNIT volume, not
    // itemVolumeNum * stackSize. Confirmed directly against the live game
    // engine's own audit log: every genuinely in-game-created item
    // (never touched by the console) always has volume_override = NULL,
    // meaning "use the engine's own per-unit catalog volume" -- when the
    // engine sees a non-null volume_override, it multiplies that value by
    // stack_size itself to compute the displayed/effective total. Storing
    // the pre-multiplied total here (the previous, wrong behavior) made
    // the engine multiply by stack_size a second time, inflating displayed
    // volume by a factor of stack_size (e.g. a real 9540-unit Mouse Corpse
    // stack with volume_override wrongly stored as 47700 [the total]
    // displayed in-game as 47700 * 9540 ~= 455 million). The console's own
    // read-side sums (baseInventory, baseContainerListStorage,
    // baseContainerSlots) multiply volume_override * stack_size to compute
    // a total, matching this corrected per-unit convention.
    const insertedRows = await insertPlannedStackRows(tx, itemColumns, {
      inventoryId: inventory.id,
      templateId: resolvedTemplate,
      qualityLevel,
      stats,
      itemVolumeNum,
      stacks: plan.stacks,
      claimPosition: await createStackPositionClaimer(tx, inventory.id, inventory.max_item_count, "high")
    });
    return {
      ok: true,
      storage: inventory,
      inserted: insertedRows[0],
      insertedStacks: insertedRows,
      stacks: insertedRows.length,
      augments: augmentIds.length > 0 ? augmentIds : undefined,
      requested: requestedQuantity,
      given: plan.total,
      clamped,
      clampReason,
      message: stackOutcomeMessage("given to the storage container", resolvedTemplate, plan, requestedQuantity, clamped, clampReason)
    };
  });
}

// Base-container variant of giveItemToStorage, used only by the Bases ->
// Inventory Give action (baseContainerGiveItemRoute). Found during code
// review (2026-08-19): that route previously verified ownership via a
// separate, unlocked call to baseContainerSlots() *before* opening this
// function's own write transaction (baseContainerOwnedStorageId, in
// server.js), then handed the bare placeableId into giveItemToStorage's
// own actor_id lookup (`order by id limit 1`, no group filter, no
// multi-inventory guard). That was a real TOCTOU gap (ownership/group
// verified in one query, the row resolved and written in a later,
// completely separate transaction, with nothing preventing the base's
// ownership or the container's group from changing in between) and a real
// multi-inventory ambiguity gap (that actor_id lookup silently picks
// whichever inventory row sorts first if a storage-group placeable is ever
// found to back more than one qualifying inventory, instead of throwing
// the way resolveOwnedStorageContainer already does for Delete). This
// function closes both gaps by resolving ownership, locking the row, and
// inserting in one atomic transaction via resolveOwnedStorageContainer --
// exactly like deleteMultipleBaseContainerItems/deleteAllBaseContainerItems
// already do. The standalone Storage tab's giveItemToStorage above is left
// unchanged: it operates on an operator-supplied storage id directly, with
// no base+placeable ownership chain to verify in the first place.
export async function giveItemToBaseContainer(db, baseId, placeableId, { itemName = "", itemId = "", templateId = "", quantity = 1, quality = 0, itemVolume = 0, augments = [], augmentQuality = 1 } = {}) {
  await requireCapability(await supportsStorageGiveItem(db), "Storage give-item requires compatible dune.inventories and dune.items insert columns including volume_override.");
  const resolvedTemplate = validateTemplateId(templateId || itemId || itemName);
  const requestedQuantity = intParam(quantity, "quantity", 1, 1000000);
  const qualityLevel = normalizeStandaloneAugmentQuality(resolvedTemplate, intParam(quality, "quality", 0, 1000000));
  const augmentIds = validateAugmentIds(augments);
  const augmentQualityLevel = normalizeAugmentQuality(augmentQuality);
  validateAugmentsForTemplate(resolvedTemplate, augmentIds);
  const itemVolumeNum = Number(itemVolume) || 0;
  return db.transaction(async (tx) => {
    const itemColumns = await columnsFor(tx, "items");
    const resolved = await resolveOwnedStorageContainer(tx, intParam(baseId, "base id", 1), intParam(placeableId, "container id", 1), "given to");
    const inventory = {
      id: resolved.inventory_id,
      max_item_count: Number(resolved.max_item_count) || 0,
      max_item_volume: Number(resolved.max_item_volume) || 0
    };
    const count = await tx.query("select count(*)::int as count from dune.items where inventory_id = $1", [inventory.id]);
    const currentCount = Number(count.rows[0]?.count || 0);
    if (inventory.max_item_count > 0 && currentCount >= inventory.max_item_count) throw new Error("Storage is full by item slot count");
    let stackSize = requestedQuantity;
    let clamped = false;
    if (inventory.max_item_volume > 0 && itemVolumeNum > 0) {
      const volume = await inventoryVolumeState(tx, inventory.id);
      requireCompleteInventoryVolume(volume);
      const currentVolume = volume.currentVolume;
      const maxFit = quantityThatFitsByVolume(inventory.max_item_volume, currentVolume, itemVolumeNum);
      if (stackSize > maxFit) {
        if (maxFit < 1) {
          throw new Error(`Storage is full by volume (${currentVolume.toFixed(1)}/${inventory.max_item_volume.toFixed(1)} used, no room for even 1 unit of ${resolvedTemplate})`);
        }
        stackSize = maxFit;
        clamped = true;
      }
    }
    // Per-item stack-limit split (issue #430) -- see planStackRows' comment.
    const slotsAvailable = inventory.max_item_count > 0 ? inventory.max_item_count - currentCount : Infinity;
    const plan = planStackRows(stackSize, maxStackSizeForTemplate(resolvedTemplate), slotsAvailable);
    let clampReason = clamped ? "volume" : null;
    if (plan.clamped) {
      clamped = true;
      clampReason = plan.clampReason;
    }
    const standaloneAugment = isStandaloneAugmentTemplate(resolvedTemplate);
    const rollPayloads = await loadAugmentRollPayloads(
      tx,
      standaloneAugment ? [resolvedTemplate] : augmentIds,
      standaloneAugment ? qualityLevel : augmentQualityLevel,
      { sourceTemplateId: resolvedTemplate }
    );
    const stats = buildItemStats({ templateId: resolvedTemplate, augments: augmentIds, rollPayloads });
    const insertedRows = await insertPlannedStackRows(tx, itemColumns, {
      inventoryId: inventory.id,
      templateId: resolvedTemplate,
      qualityLevel,
      stats,
      itemVolumeNum,
      stacks: plan.stacks,
      claimPosition: await createStackPositionClaimer(tx, inventory.id, inventory.max_item_count, "high")
    });
    return {
      ok: true,
      storage: inventory,
      placeableId: resolved.placeable_id,
      inventoryId: String(inventory.id),
      inserted: insertedRows[0],
      insertedStacks: insertedRows,
      stacks: insertedRows.length,
      augments: augmentIds.length > 0 ? augmentIds : undefined,
      requested: requestedQuantity,
      given: plan.total,
      clamped,
      clampReason,
      message: stackOutcomeMessage("given to the container", resolvedTemplate, plan, requestedQuantity, clamped, clampReason)
    };
  });
}

export async function fillItemToStorage(db, repoRoot, storageId, { itemName = "", itemId = "", templateId = "", quantity = 1, quality = 0, itemVolume = 0, augments = [], augmentQuality = 1 }) {
  await requireCapability(await supportsStorageFillItem(db), "Storage fill-item requires compatible dune.inventories and dune.items insert columns including volume_override.");
  const target = intParam(storageId, "storage id", 1);
  const resolvedTemplate = validateTemplateId(templateId || itemId || itemName);
  // quantity: 0 is the pre-existing "fill to capacity" sentinel -- an
  // explicit request with no specific target amount, distinct from a
  // positive quantity that might need CLAMPING to what fits (handled
  // below). requestedQuantity stays null in the response for the sentinel
  // case, since there was never a specific number to compare against.
  let stackSize = intParam(quantity, "quantity", 0, 1000000);
  const requestedQuantity = stackSize;
  const toCapacity = stackSize === 0;
  const qualityLevel = normalizeStandaloneAugmentQuality(resolvedTemplate, intParam(quality, "quality", 0, 1000000));
  const augmentIds = validateAugmentIds(augments);
  const augmentQualityLevel = normalizeAugmentQuality(augmentQuality);
  validateAugmentsForTemplate(resolvedTemplate, augmentIds);
  const itemVolumeNum = Number(itemVolume) || 0;
  return db.transaction(async (tx) => {
    const itemColumns = await columnsFor(tx, "items");
    // A vehicle's storage inventory is linked via dune.inventories.actor_id
    // the same as a placeable's (inventory_type = 0, actor_id = the
    // vehicle's own actor id) -- confirmed live 2026-07-31 against a
    // real spawned+owned Buggy with a genuine BuggyInventory_5 module
    // attached. dune.inventories.vehicle_module_id and
    // dune.vehicle_module_inventories exist in the schema but were
    // empty in that real case; do not join through them here.
    const storage = await tx.query(`
      select id, actor_id, coalesce(max_item_count, 0)::int as max_item_count, coalesce(max_item_volume, 0)::real as max_item_volume
      from dune.inventories
      where actor_id = $1
      order by id
      limit 1
      for update`, [target]);
    if (!storage.rows[0]) throw new Error("Storage inventory was not found for the selected storage actor -- if this is a vehicle, it may not have a storage module attached");
    const inventory = storage.rows[0];
    const count = await tx.query("select count(*)::int as count from dune.items where inventory_id = $1", [inventory.id]);
    const currentCount = Number(count.rows[0]?.count || 0);
    // One fill-item call always inserts exactly one dune.items row (one
    // stack, with quantity folded into that row's stack_size) -- it
    // consumes exactly one inventory slot regardless of quantity, the
    // same as giveItemToStorage/giveItemToPlayer below. Checking
    // currentCount + stackSize here (as an earlier version of this
    // function did) wrongly treated "quantity of items" as "number of
    // slots consumed" and rejected fills that had plenty of real slots
    // free -- found via a live discrepancy where a fill was rejected as
    // "full by item slot count" at 9/10 real slots used. Slot count is
    // the one capacity axis that genuinely cannot be partially satisfied
    // (one fill always consumes exactly one slot), so it stays a hard
    // rejection rather than being clamped.
    if (inventory.max_item_count > 0 && currentCount >= inventory.max_item_count) throw new Error("Storage is full by item slot count");
    let clamped = false;
    // volume_override is a PER-UNIT value -- the running total for the
    // inventory is volume_override * stack_size, summed across rows. See
    // the correction comment on the insert below for why.
    if (toCapacity) {
      let volumeRemaining = 1000000;
      if (inventory.max_item_volume > 0 && itemVolumeNum > 0) {
        const volume = await inventoryVolumeState(tx, inventory.id);
        requireCompleteInventoryVolume(volume);
        volumeRemaining = quantityThatFitsByVolume(inventory.max_item_volume, volume.currentVolume, itemVolumeNum);
      }
      stackSize = Math.min(volumeRemaining, 1000000);
      if (stackSize < 1) throw new Error("Container is full (no volume remaining)");
    } else if (inventory.max_item_volume > 0 && itemVolumeNum > 0) {
      // An explicit quantity that would exceed the container's remaining
      // volume is clamped to whatever actually fits, not rejected outright
      // -- filling 375 of a requested 500 is strictly better than filling
      // 0 of 500 and forcing the operator to guess a smaller number and
      // retry. Genuinely zero room is still a real rejection.
      const volume = await inventoryVolumeState(tx, inventory.id);
      requireCompleteInventoryVolume(volume);
      const currentVolume = volume.currentVolume;
      const maxFit = quantityThatFitsByVolume(inventory.max_item_volume, currentVolume, itemVolumeNum);
      if (stackSize > maxFit) {
        if (maxFit < 1) {
          throw new Error(`Storage is full by volume (${currentVolume.toFixed(1)}/${inventory.max_item_volume.toFixed(1)} used, no room for even 1 unit of ${resolvedTemplate})`);
        }
        stackSize = maxFit;
        clamped = true;
      }
    }
    // Per-item stack-limit split (issue #430) -- see planStackRows' comment.
    // Clamp semantics for fill-to-capacity (L2 audit, UI hat H-1): a fill
    // bounded by the container's REAL capacity (volume or slots) genuinely
    // is "as much as fit" and is not a clamp -- but a fill cut short only by
    // the per-operation stack-row cap must say so, because the container
    // still has room and "as much as fit" would be a lie.
    const slotsAvailable = inventory.max_item_count > 0 ? inventory.max_item_count - currentCount : Infinity;
    const plan = planStackRows(stackSize, maxStackSizeForTemplate(resolvedTemplate), slotsAvailable);
    let clampReason = clamped ? "volume" : null;
    if (plan.clamped && (!toCapacity || plan.clampReason === "stack-rows")) {
      clamped = true;
      clampReason = plan.clampReason;
    }
    const claimPosition = await createStackPositionClaimer(tx, inventory.id, inventory.max_item_count, "low");
    const standaloneAugment = isStandaloneAugmentTemplate(resolvedTemplate);
    const rollPayloads = await loadAugmentRollPayloads(
      tx,
      standaloneAugment ? [resolvedTemplate] : augmentIds,
      standaloneAugment ? qualityLevel : augmentQualityLevel,
      { sourceTemplateId: resolvedTemplate }
    );
    const stats = buildItemStats({ templateId: resolvedTemplate, augments: augmentIds, rollPayloads });
    // CORRECTED 2026-08-19 (real live in-game bug, see
    // docs/incidents/INC-2026-08-19-VOLUME-OVERRIDE-DOUBLE-MULTIPLIED.md):
    // volume_override must be the item's PER-UNIT volume, not
    // itemVolumeNum * stackSize -- see giveItemToStorage's matching
    // comment for the full explanation of why the previous "store the
    // total" convention was wrong (it caused the live game engine to
    // double-multiply by stack_size when displaying volume, e.g. a real
    // 9540-unit stack showing ~455 million instead of ~47700). The
    // volume checks above in this function already sum
    // volume_override * stack_size to get a correct running total, so
    // storing the per-unit value here keeps every subsequent fill/give
    // against this container correct too.
    const insertedRows = await insertPlannedStackRows(tx, itemColumns, {
      inventoryId: inventory.id,
      templateId: resolvedTemplate,
      qualityLevel,
      stats,
      itemVolumeNum,
      stacks: plan.stacks,
      claimPosition
    });
    return {
      ok: true,
      storage: inventory,
      inserted: insertedRows[0],
      insertedStacks: insertedRows,
      stacks: insertedRows.length,
      augments: augmentIds.length > 0 ? augmentIds : undefined,
      requested: toCapacity ? null : requestedQuantity,
      given: plan.total,
      clamped,
      clampReason,
      message: stackOutcomeMessage("filled into the storage container", resolvedTemplate, plan, toCapacity ? null : requestedQuantity, clamped, clampReason)
    };
  });
}

// Base-container variant of fillItemToStorage, used only by the Bases ->
// Inventory Fill action (baseContainerFillItemRoute). Same rationale as
// giveItemToBaseContainer above -- resolves ownership, locks the row, and
// inserts in one atomic transaction via resolveOwnedStorageContainer,
// closing the same TOCTOU and multi-inventory-ambiguity gap this route
// previously had via baseContainerOwnedStorageId + fillItemToStorage's own
// actor_id-only lookup. The standalone Storage tab's fillItemToStorage
// above is left unchanged.
export async function fillItemToBaseContainer(db, repoRoot, baseId, placeableId, { itemName = "", itemId = "", templateId = "", quantity = 1, quality = 0, itemVolume = 0, augments = [], augmentQuality = 1 } = {}) {
  await requireCapability(await supportsStorageFillItem(db), "Storage fill-item requires compatible dune.inventories and dune.items insert columns including volume_override.");
  const resolvedTemplate = validateTemplateId(templateId || itemId || itemName);
  let stackSize = intParam(quantity, "quantity", 0, 1000000);
  const requestedQuantity = stackSize;
  const toCapacity = stackSize === 0;
  const qualityLevel = normalizeStandaloneAugmentQuality(resolvedTemplate, intParam(quality, "quality", 0, 1000000));
  const augmentIds = validateAugmentIds(augments);
  const augmentQualityLevel = normalizeAugmentQuality(augmentQuality);
  validateAugmentsForTemplate(resolvedTemplate, augmentIds);
  const itemVolumeNum = Number(itemVolume) || 0;
  return db.transaction(async (tx) => {
    const itemColumns = await columnsFor(tx, "items");
    const resolved = await resolveOwnedStorageContainer(tx, intParam(baseId, "base id", 1), intParam(placeableId, "container id", 1), "filled into");
    const inventory = {
      id: resolved.inventory_id,
      max_item_count: Number(resolved.max_item_count) || 0,
      max_item_volume: Number(resolved.max_item_volume) || 0
    };
    const count = await tx.query("select count(*)::int as count from dune.items where inventory_id = $1", [inventory.id]);
    const currentCount = Number(count.rows[0]?.count || 0);
    if (inventory.max_item_count > 0 && currentCount >= inventory.max_item_count) throw new Error("Storage is full by item slot count");
    let clamped = false;
    if (toCapacity) {
      let volumeRemaining = 1000000;
      if (inventory.max_item_volume > 0 && itemVolumeNum > 0) {
        const volume = await inventoryVolumeState(tx, inventory.id);
        requireCompleteInventoryVolume(volume);
        volumeRemaining = quantityThatFitsByVolume(inventory.max_item_volume, volume.currentVolume, itemVolumeNum);
      }
      stackSize = Math.min(volumeRemaining, 1000000);
      if (stackSize < 1) throw new Error("Container is full (no volume remaining)");
    } else if (inventory.max_item_volume > 0 && itemVolumeNum > 0) {
      const volume = await inventoryVolumeState(tx, inventory.id);
      requireCompleteInventoryVolume(volume);
      const currentVolume = volume.currentVolume;
      const maxFit = quantityThatFitsByVolume(inventory.max_item_volume, currentVolume, itemVolumeNum);
      if (stackSize > maxFit) {
        if (maxFit < 1) {
          throw new Error(`Storage is full by volume (${currentVolume.toFixed(1)}/${inventory.max_item_volume.toFixed(1)} used, no room for even 1 unit of ${resolvedTemplate})`);
        }
        stackSize = maxFit;
        clamped = true;
      }
    }
    // Per-item stack-limit split (issue #430) -- see planStackRows' comment
    // and fillItemToStorage's matching clamp/position notes.
    const slotsAvailable = inventory.max_item_count > 0 ? inventory.max_item_count - currentCount : Infinity;
    const plan = planStackRows(stackSize, maxStackSizeForTemplate(resolvedTemplate), slotsAvailable);
    let clampReason = clamped ? "volume" : null;
    if (plan.clamped && (!toCapacity || plan.clampReason === "stack-rows")) {
      clamped = true;
      clampReason = plan.clampReason;
    }
    const claimPosition = await createStackPositionClaimer(tx, inventory.id, inventory.max_item_count, "low");
    const standaloneAugment = isStandaloneAugmentTemplate(resolvedTemplate);
    const rollPayloads = await loadAugmentRollPayloads(
      tx,
      standaloneAugment ? [resolvedTemplate] : augmentIds,
      standaloneAugment ? qualityLevel : augmentQualityLevel,
      { sourceTemplateId: resolvedTemplate }
    );
    const stats = buildItemStats({ templateId: resolvedTemplate, augments: augmentIds, rollPayloads });
    const insertedRows = await insertPlannedStackRows(tx, itemColumns, {
      inventoryId: inventory.id,
      templateId: resolvedTemplate,
      qualityLevel,
      stats,
      itemVolumeNum,
      stacks: plan.stacks,
      claimPosition
    });
    return {
      ok: true,
      storage: inventory,
      placeableId: resolved.placeable_id,
      inventoryId: String(inventory.id),
      inserted: insertedRows[0],
      insertedStacks: insertedRows,
      stacks: insertedRows.length,
      augments: augmentIds.length > 0 ? augmentIds : undefined,
      requested: toCapacity ? null : requestedQuantity,
      given: plan.total,
      clamped,
      clampReason,
      message: stackOutcomeMessage("filled into the container", resolvedTemplate, plan, toCapacity ? null : requestedQuantity, clamped, clampReason)
    };
  });
}

// Gives one or more distinct item templates to a storage container in a
// single transaction. Built for the Bases -> Inventory (Storage group only)
// "Add Item" action, where an operator may want to add several different
// templates in one confirmation rather than one giveItemToBaseContainer call
// per item -- N separate transactions would let some items succeed and
// others fail on the same click, an inconsistent, confusing partial-success
// state for something the UI presents as one action.
//
// Ownership is resolved once, atomically, via resolveOwnedStorageContainer
// -- the same claim-CTE ownership chain and multi-inventory guard
// deleteMultipleBaseContainerItems/deleteAllBaseContainerItems already use
// -- rather than this function's own earlier actor_id-only lookup (`order
// by id limit 1`, no ownership re-check, no multi-inventory guard), which
// this function shared with giveItemToStorage/fillItemToStorage's
// standalone-Storage-tab shape even though this function itself has never
// had a standalone-tab caller (it exists only for
// baseContainerGiveItemsRoute). Renamed from giveMultipleItemsToStorage to
// giveMultipleItemsToBaseContainer accordingly (issue #347 code-review
// follow-up, 2026-08-19) -- closes the same TOCTOU/multi-inventory-ambiguity
// gap fixed for Give and Fill above.
//
// Round-trip fix, same round: count, volume, and occupied-position-index
// state are each fetched ONCE up front and then maintained in memory as the
// batch inserts rows, instead of re-querying the database after every
// single item (which the previous version deliberately chose, per its own
// removed comment, at a real cost of ~3-4 sequential round trips per item --
// roughly 150-300 sequential statements for a 50-item batch, all held under
// the same inventory row lock for the whole duration, blocking any
// concurrent give/fill/delete against this same container). Safe because
// resolveOwnedStorageContainer's `for update of inv` lock (held for this
// whole transaction) guarantees nothing else can insert/delete rows in this
// inventory between this initial read and the batch's own inserts -- every
// other mutation path in this file (give/fill/delete) takes the same lock
// before touching dune.items, so this is the same guarantee
// finishDeletingLockedItems's own batch-read-then-mutate shape already
// relies on for bulk-delete, applied here to bulk-give.
//
// Never throws on hitting a capacity limit (matches giveItemToBaseContainer's
// own "clamp, don't reject" fix): a requested quantity that would exceed
// remaining volume is clamped to whatever fits and given, exactly like the
// single-item path. What differs for a BATCH specifically -- a deliberate
// design choice, not a limitation -- is that once one item in the batch does
// not fully fit (clamped, or zero room left), the batch stops there rather
// than continuing to try later items that might individually have had
// room: predictable, left-to-right "give as much as you can until you hit
// the wall" semantics are easier for an operator to reason about than a
// batch that skips around filling whichever later items happen to fit.
// Every requested item still appears in `results`, including ones never
// attempted because an earlier item already stopped the batch (`attempted:
// false`), so the response always accounts for all of them, not just the
// ones that got a row inserted.
//
// items: [{ itemName?, itemId?, templateId?, quantity?, quality?, itemVolume?, augments?, augmentQuality? }]
export async function giveMultipleItemsToBaseContainer(db, baseId, placeableId, { items = [] } = {}) {
  await requireCapability(await supportsStorageGiveItem(db), "Storage give-item requires compatible dune.inventories and dune.items insert columns including volume_override.");
  if (!Array.isArray(items) || items.length === 0) throw new Error("At least one item is required");
  if (items.length > 50) throw new Error("Cannot give more than 50 distinct items in a single batch");

  // Validated up front, outside the transaction, so a bad item anywhere in
  // the batch fails the whole request before any row is touched -- the same
  // "all or nothing" guarantee a single giveItemToBaseContainer call already
  // gives the caller for validation errors (a malformed item id, an invalid
  // augment) -- capacity limits are a separate, no-longer-rejecting
  // concern handled inside the transaction below.
  const prepared = items.map((item) => {
    const resolvedTemplate = validateTemplateId(item.templateId || item.itemId || item.itemName || "");
    const requestedQuantity = intParam(item.quantity ?? 1, "quantity", 1, 1000000);
    const qualityLevel = normalizeStandaloneAugmentQuality(resolvedTemplate, intParam(item.quality ?? 0, "quality", 0, 1000000));
    const augmentIds = validateAugmentIds(item.augments || []);
    const augmentQualityLevel = normalizeAugmentQuality(item.augmentQuality ?? 1);
    validateAugmentsForTemplate(resolvedTemplate, augmentIds);
    return {
      resolvedTemplate,
      requestedQuantity,
      qualityLevel,
      augmentIds,
      augmentQualityLevel,
      itemVolumeNum: Number(item.itemVolume) || 0
    };
  });

  return db.transaction(async (tx) => {
    const itemColumns = await columnsFor(tx, "items");
    const resolved = await resolveOwnedStorageContainer(tx, intParam(baseId, "base id", 1), intParam(placeableId, "container id", 1), "given to");
    const inventory = {
      id: resolved.inventory_id,
      max_item_count: Number(resolved.max_item_count) || 0,
      max_item_volume: Number(resolved.max_item_volume) || 0
    };

    const countRow = await tx.query("select count(*)::int as count from dune.items where inventory_id = $1", [inventory.id]);
    let currentCount = Number(countRow.rows[0]?.count || 0);

    let currentVolume = 0;
    if (inventory.max_item_volume > 0) {
      const volume = await inventoryVolumeState(tx, inventory.id);
      requireCompleteInventoryVolume(volume);
      currentVolume = volume.currentVolume;
    }

    // Occupied position_index state, mirroring createStackPositionClaimer's own
    // two branches (see its comment for the collision-mitigation rationale)
    // so this batch's own claims stay consistent with a single-item Give
    // without re-running that function's query once per item.
    const occupied = new Set();
    let uncappedNextIndex = 0;
    if (inventory.max_item_count > 0) {
      const positionsRow = await tx.query("select position_index from dune.items where inventory_id = $1", [inventory.id]);
      for (const row of positionsRow.rows) {
        const idx = Number(row.position_index);
        if (Number.isFinite(idx)) occupied.add(idx);
      }
    } else {
      const maxRow = await tx.query("select coalesce(max(position_index), -1)::int + 1 as position_index from dune.items where inventory_id = $1", [inventory.id]);
      uncappedNextIndex = Number(maxRow.rows[0]?.position_index || 0);
    }
    function claimPositionIndex() {
      if (inventory.max_item_count <= 0) {
        const idx = uncappedNextIndex;
        uncappedNextIndex += 1;
        return idx;
      }
      for (let idx = inventory.max_item_count - 1; idx >= 0; idx--) {
        if (!occupied.has(idx)) {
          occupied.add(idx);
          return idx;
        }
      }
      // Mirrors createStackPositionClaimer's own "throw rather than guess"
      // fallback guard (2026-08-19 code-review fix) instead of silently
      // returning an index at or beyond max_item_count.
      throw new Error("Could not determine a safe item slot for this container -- its item slot indexes appear inconsistent. Please report this so it can be investigated.");
    }

    const results = [];
    let stopped = false;
    let stopReason = "Batch stopped after an earlier item did not fully fit.";
    // The 50-row cap is shared by the WHOLE batch (L2 audit, converging
    // Network/DBA/Security finding): previously each entry got its own
    // 50-row budget, letting a 50-entry batch insert up to 2,500 rows in
    // one transaction under the inventory lock. A batch of 50 unsplit
    // entries still fits exactly (one row each).
    let rowBudgetRemaining = MAX_STACK_ROWS_PER_OPERATION;
    for (const entry of prepared) {
      if (!stopped && rowBudgetRemaining < 1) {
        stopped = true;
        stopReason = "Batch stopped at the per-operation stack-row limit -- the container may still have room; repeat the action with the remaining items.";
      }
      if (stopped) {
        results.push({
          templateId: entry.resolvedTemplate,
          requested: entry.requestedQuantity,
          given: 0,
          clamped: true,
          attempted: false,
          reason: stopReason
        });
        continue;
      }
      // Slot count is still a hard stop, same reasoning as the single-item
      // path: one give always consumes exactly one slot, so "no slots
      // left" cannot be partially satisfied for THIS item or any later one
      // in the batch (a later give would need a slot too) -- the whole
      // batch stops here, not just this item.
      if (inventory.max_item_count > 0 && currentCount >= inventory.max_item_count) {
        results.push({
          templateId: entry.resolvedTemplate,
          requested: entry.requestedQuantity,
          given: 0,
          clamped: true,
          attempted: true,
          reason: "Storage is full by item slot count."
        });
        stopped = true;
        continue;
      }
      let stackSize = entry.requestedQuantity;
      let clamped = false;
      if (inventory.max_item_volume > 0 && entry.itemVolumeNum > 0) {
        // volume_override is a PER-UNIT value -- see giveItemToBaseContainer's
        // 2026-08-19 correction comment. Total is volume_override * stack_size.
        const maxFit = quantityThatFitsByVolume(inventory.max_item_volume, currentVolume, entry.itemVolumeNum);
        if (stackSize > maxFit) {
          stackSize = maxFit;
          clamped = true;
        }
      }
      if (stackSize < 1) {
        results.push({
          templateId: entry.resolvedTemplate,
          requested: entry.requestedQuantity,
          given: 0,
          clamped: true,
          attempted: true,
          reason: "Storage is full by volume."
        });
        stopped = true;
        continue;
      }
      // Per-item stack-limit split (issue #430) -- see planStackRows'
      // comment. Each stack row consumes a slot from the batch's shared
      // slot state AND the batch-wide row budget above.
      const slotsAvailable = inventory.max_item_count > 0 ? inventory.max_item_count - currentCount : Infinity;
      const plan = planStackRows(stackSize, maxStackSizeForTemplate(entry.resolvedTemplate), slotsAvailable, rowBudgetRemaining);
      let clampReason = clamped ? "volume" : null;
      if (plan.clamped) {
        clamped = true;
        clampReason = plan.clampReason;
      }
      const standaloneAugment = isStandaloneAugmentTemplate(entry.resolvedTemplate);
      const rollPayloads = await loadAugmentRollPayloads(
        tx,
        standaloneAugment ? [entry.resolvedTemplate] : entry.augmentIds,
        standaloneAugment ? entry.qualityLevel : entry.augmentQualityLevel,
        { sourceTemplateId: entry.resolvedTemplate }
      );
      const stats = buildItemStats({ templateId: entry.resolvedTemplate, augments: entry.augmentIds, rollPayloads });
      // CORRECTED 2026-08-19: volume_override must be the item's PER-UNIT
      // volume, not entry.itemVolumeNum * stackSize -- see
      // giveItemToBaseContainer's matching comment for the full explanation.
      // High-end position mitigation -- see createStackPositionClaimer's own
      // comment (also used by giveItemToBaseContainer) for why Give, unlike
      // Fill, picks the highest unused slot instead of the lowest.
      const insertedRows = await insertPlannedStackRows(tx, itemColumns, {
        inventoryId: inventory.id,
        templateId: entry.resolvedTemplate,
        qualityLevel: entry.qualityLevel,
        stats,
        itemVolumeNum: entry.itemVolumeNum,
        stacks: plan.stacks,
        claimPosition: () => claimPositionIndex()
      });
      results.push({
        inserted: insertedRows[0],
        insertedStacks: insertedRows,
        stacks: insertedRows.length,
        augments: entry.augmentIds.length > 0 ? entry.augmentIds : undefined,
        templateId: entry.resolvedTemplate,
        requested: entry.requestedQuantity,
        given: plan.total,
        clamped,
        clampReason,
        attempted: true
      });
      currentCount += insertedRows.length;
      currentVolume += entry.itemVolumeNum * plan.total;
      rowBudgetRemaining -= insertedRows.length;
      // A partially-filled item (clamped, even though given > 0) still
      // stops the batch here -- per design, once one item does not fully
      // fit, later items are not attempted, rather than skipping ahead to
      // see if a smaller later item happens to have room. The recorded
      // reason distinguishes a real capacity stop from the row-budget cap.
      if (clamped) {
        stopped = true;
        if (clampReason === "stack-rows") {
          stopReason = "Batch stopped at the per-operation stack-row limit -- the container may still have room; repeat the action with the remaining items.";
        }
      }
    }
    return { ok: true, storage: inventory, placeableId: resolved.placeable_id, inventoryId: String(inventory.id), results };
  });
}

export async function removeItemsFromStorage(db, storageId, { itemIds = [] } = {}) {
  await requireCapability(await supportsInventoryDelete(db), "Storage item removal requires dune.items, dune.inventories, and dune.delete_item(bigint).");
  const target = intParam(storageId, "storage id", 1);
  const safeIds = [...new Set((Array.isArray(itemIds) ? itemIds : []).map((id) => intParam(id, "item id", 1)))];
  if (!safeIds.length) throw new Error("At least one item ID is required");

  return db.transaction(async (tx) => {
    const storage = await tx.query(`
      select id, actor_id
      from dune.inventories
      where actor_id = $1
      order by id
      limit 1
      for update`, [target]);
    if (!storage.rows[0]) throw new Error("Storage inventory was not found for the selected storage — if this is a vehicle, it may not have a storage module attached");
    const inventory = storage.rows[0];

    let removed = 0;
    for (const itemId of safeIds) {
      const owned = await tx.query(`
        select id from dune.items
        where id = $1 and inventory_id = $2
        for update`, [itemId, inventory.id]);
      if (!owned.rows[0]) continue;

      await tx.query("select dune.delete_item($1::bigint)", [itemId]);
      const stillExists = await tx.query("select exists(select 1 from dune.items where id = $1 and inventory_id = $2) as exists", [itemId, inventory.id]);
      if (stillExists.rows[0]?.exists) {
        await tx.query("delete from dune.items where id = $1 and inventory_id = $2", [itemId, inventory.id]);
      }
      removed++;
    }

    return { ok: true, removed, storageId: inventory.actor_id };
  });
}

// Every power device at a base, with the inventory its fuel lives in. Claim
// resolution mirrors portalGeneratorFuel so both agree on which placeables
// belong to a base, and classification is the same explicit allowlist — an
// unknown placeable is left out entirely rather than assumed to burn oil.
// Holograms are excluded here too, so a refill never writes into an unbuilt one.
export async function baseGenerators(db, baseId) {
  const target = intParam(baseId, "base id", 1);
  const result = await db.query(`
    with requested_claims as (
      select distinct b.id, afe.actor_id
      from dune.buildings b
      join dune.building_instances bi on bi.building_id = b.id
      join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
      where b.id = $1
    ), base_entities as (
      select distinct rc.id, claim_afe.entity_id as owner_entity_id
      from requested_claims rc
      join dune.actor_fgl_entities claim_afe on claim_afe.actor_id = rc.actor_id
    ), generator_types as (
      select * from unnest($2::text[], $3::text[]) as t(generator_type, building_type)
    )
    select distinct p.id::text as placeable_id,
      gt.generator_type,
      inv.id::text as inventory_id,
      coalesce(inv.max_item_count, 0)::int as max_item_count
    from base_entities be
    join dune.placeables p on p.owner_entity_id = be.owner_entity_id and p.is_hologram = false
    join generator_types gt on gt.building_type = lower(p.building_type)
    left join lateral (
      select id, max_item_count from dune.inventories where actor_id = p.id order by id limit 1
    ) inv on true
    order by placeable_id`, [
      target,
      GENERATOR_BUILDING_TYPE_PAIRS.map(([type]) => type),
      GENERATOR_BUILDING_TYPE_PAIRS.map(([, buildingType]) => buildingType)
    ]);
  return result.rows;
}

// Per-device fuel level for one base, as a fraction of the same cap
// refillBaseGenerators would fill to. Device discovery goes through
// baseGenerators so the reading and the write share one allowlist and can never
// disagree about what counts as a generator.
//
// This is deliberately per-device rather than reusing portalGeneratorFuel, which
// aggregates by (base_id, generator_type): that shape cannot see a single
// starved device standing among full siblings of the same type, and that device
// is exactly what an automated refill decision turns on.
//
// lowestPercent is null for a base with no recognised devices, not 0 -- "nothing
// to measure" must not read as "empty" to a caller deciding whether to refill.
// lowestGeneratorPercent / lowestWindtrapPercent split it by kind (null when the
// base has none of that kind) so auto-refill can apply a threshold to each.
export async function baseGeneratorFuelLevels(db, repoRoot, baseId) {
  const target = intParam(baseId, "base id", 1);
  const caps = refillCaps(repoRoot);
  const devices = await baseGenerators(db, target);
  const inventoryIds = devices.map((device) => device.inventory_id).filter(Boolean);

  // One grouped read for every device at the base rather than a query per
  // device: this runs for every enrolled base on each scan.
  const stocked = new Map();
  if (inventoryIds.length) {
    const result = await db.query(`
      select inventory_id::text as inventory_id,
        lower(template_id) as template_id,
        sum(stack_size)::int as units
      from dune.items
      where inventory_id = any($1::bigint[])
      group by 1, 2`, [inventoryIds]);
    for (const row of result.rows || []) {
      stocked.set(`${row.inventory_id}:${row.template_id}`, Number(row.units) || 0);
    }
  }

  const entries = [];
  for (const device of devices) {
    const cap = caps[device.generator_type];
    if (!cap) continue;
    // A device with no inventory row cannot hold fuel at all, so it reads as
    // empty -- the same case refillBaseGenerators reports as "no-inventory".
    const units = device.inventory_id
      ? GENERATOR_TYPES[device.generator_type].fuels
        .reduce((sum, fuel) => sum + (stocked.get(`${device.inventory_id}:${fuel}`) || 0), 0)
      : 0;
    entries.push({
      placeableId: device.placeable_id,
      generatorType: device.generator_type,
      units,
      cap: cap.totalCap,
      percent: cap.totalCap > 0 ? Math.round((units / cap.totalCap) * 1000) / 10 : 0
    });
  }

  const lowest = (list) => list.length ? Math.min(...list.map((entry) => entry.percent)) : null;
  return {
    baseId: target,
    deviceCount: entries.length,
    devices: entries,
    lowestPercent: lowest(entries),
    lowestGeneratorPercent: lowest(entries.filter((entry) => !GENERATOR_TYPES[entry.generatorType].windtrap)),
    lowestWindtrapPercent: lowest(entries.filter((entry) => GENERATOR_TYPES[entry.generatorType].windtrap))
  };
}

const NO_POWER_DEVICES_MESSAGE = "No generators, wind turbines or windtraps were found at this base";

// The cased template a refill writes for one device. Single-fuel types always
// use refill.templateId. Multi-tier types (windtraps) keep the tier the player
// chose: the first accepted tier already in the inventory, else the one it is
// burning (an idle device reports the literal 'None', which matches nothing),
// else the configured default.
async function refillTemplateFor(tx, device, type, cap) {
  if (!type.fuelTemplates) return cap.templateId;
  const byLower = new Map(type.fuelTemplates.map((template) => [template.toLowerCase(), template]));
  const stocked = await tx.query(`
    select lower(template_id) as template_id
    from dune.items
    where inventory_id = $1 and lower(template_id) = any($2::text[])
    order by position_index
    limit 1`, [device.inventory_id, type.fuels]);
  const held = byLower.get(stocked.rows[0]?.template_id);
  if (held) return held;
  const burning = await tx.query(`
    select lower(fe.components->'FFuelPoweredPlaceableComponent'->1->'m_FuelBurningId'->>'Name') as template_id
    from dune.actor_fgl_entities afe
    join dune.fgl_entities fe on fe.entity_id = afe.entity_id
    where afe.actor_id = $1 and fe.components ? 'FFuelPoweredPlaceableComponent'
    limit 1`, [device.placeable_id]);
  return byLower.get(burning.rows[0]?.template_id) || cap.templateId;
}

// Tops every power device at a base up to its configured cap in one
// transaction: partial stacks are filled before new rows are created, so a
// device never ends up with more rows than the game would have made itself.
// Windtraps are power devices here too, so a queued refill covers their filters.
export async function refillBaseGenerators(db, repoRoot, baseId) {
  await requireCapability(
    await supportsGeneratorRefill(db),
    "Generator refill requires dune.placeables plus compatible dune.inventories and dune.items insert columns."
  );
  const target = intParam(baseId, "base id", 1);
  const caps = refillCaps(repoRoot);

  return db.transaction(async (tx) => {
    if (await baseIsBackedUp(tx, target)) throw new Error(BASE_REFILL_BACKED_UP_MESSAGE);
    const itemColumns = await columnsFor(tx, "items");
    // Types without a cap are not refillable; a base with nothing else has
    // nothing to do, which also lets a queued entry for it be dropped.
    const devices = (await baseGenerators(tx, target)).filter((device) => caps[device.generator_type]);
    if (!devices.length) throw new Error(NO_POWER_DEVICES_MESSAGE);

    const refilled = [];
    for (const device of devices) {
      const type = GENERATOR_TYPES[device.generator_type];
      const cap = caps[device.generator_type];
      if (!type || !cap) continue;
      const summary = {
        placeableId: device.placeable_id,
        type: device.generator_type,
        label: type.name,
        fuelName: type.fuelName
      };
      if (!device.inventory_id) {
        refilled.push({ ...summary, before: 0, after: 0, added: 0, skipped: "no-inventory" });
        continue;
      }

      // Lock the inventory row itself before its fuel rows: FOR UPDATE only
      // locks rows it selects, so a device with zero fuel rows (new, or fully
      // drained) leaves nothing for a concurrent refill to serialize against.
      // The inventory row always exists once inventory_id is set, so locking
      // it first gives concurrent refills of the same device something to
      // queue behind -- same technique as giveItemToStorage/giveItemToPlayer.
      await tx.query("select id from dune.inventories where id = $1 for update", [device.inventory_id]);

      // Lock this device's fuel rows (every tier that counts toward the cap)
      // so a concurrent refill cannot double-fill it. Tiers other than the one
      // being written count against the cap but are never topped up, so a
      // refill never mixes tiers further or overfills the windtrap's volume.
      const templateId = await refillTemplateFor(tx, device, type, cap);
      const accepted = await tx.query(`
        select id, stack_size, position_index, lower(template_id) as template_id
        from dune.items
        where inventory_id = $1 and lower(template_id) = any($2::text[])
        order by position_index
        for update`, [device.inventory_id, type.capFuels || type.fuels]);
      const existing = { rows: (accepted.rows || []).filter((row) => row.template_id === templateId.toLowerCase()) };
      if (type.fuelNames) summary.fuelName = type.fuelNames[templateId.toLowerCase()] || type.fuelName;

      const before = (accepted.rows || []).reduce((sum, row) => sum + (Number(row.stack_size) || 0), 0);
      let deficit = Math.max(0, cap.totalCap - before);
      if (deficit === 0) {
        refilled.push({ ...summary, before, after: before, added: 0, capped: false });
        continue;
      }

      for (const row of existing.rows) {
        if (deficit === 0) break;
        const room = cap.stackSize - (Number(row.stack_size) || 0);
        if (room <= 0) continue;
        const add = Math.min(room, deficit);
        await tx.query("update dune.items set stack_size = stack_size + $1 where id = $2", [add, row.id]);
        deficit -= add;
      }

      const slotCount = await tx.query(
        "select count(*)::int as count from dune.items where inventory_id = $1", [device.inventory_id]);
      let freeSlots = device.max_item_count > 0
        ? Math.max(0, device.max_item_count - (Number(slotCount.rows[0]?.count) || 0))
        : Number.MAX_SAFE_INTEGER;
      let stacksAllowed = Math.max(0, cap.maxStacks - existing.rows.length);
      const position = await tx.query(
        "select coalesce(max(position_index), -1)::int + 1 as position_index from dune.items where inventory_id = $1",
        [device.inventory_id]);
      let nextPosition = Number(position.rows[0]?.position_index) || 0;

      while (deficit > 0 && stacksAllowed > 0 && freeSlots > 0) {
        const size = Math.min(cap.stackSize, deficit);
        const insert = itemInsertShape(
          ["inventory_id", "template_id", "stack_size", "quality_level", "position_index", "stats"],
          [device.inventory_id, templateId, size, 0, nextPosition, JSON.stringify({})],
          itemColumns
        );
        await tx.query(`
          insert into dune.items (${insert.columns.join(", ")})
          values (${insert.values.map((_, index) => index === 5 ? `$${index + 1}::jsonb` : `$${index + 1}`).join(", ")})`,
          insert.values);
        deficit -= size;
        nextPosition += 1;
        stacksAllowed -= 1;
        freeSlots -= 1;
      }

      const after = cap.totalCap - deficit;
      refilled.push({ ...summary, before, after, added: after - before, capped: deficit > 0 });
    }

    return {
      ok: true,
      baseId: target,
      devices: refilled,
      totalAdded: refilled.reduce((sum, entry) => sum + (entry.added || 0), 0)
    };
  });
}

// Pending-refill queue. A refill written while the base's map has a live game
// server can be silently overwritten the next time that server flushes its own
// state to Postgres, so a refill aimed at a running map is recorded here and
// applied later, in the window where that map is down (see flushGeneratorRefills).
const PENDING_REFILL_PATH = "runtime/generated/pending-generator-refills.json";
const MAX_PENDING_REFILLS = 500;
const MAX_REFILL_FLUSH_ATTEMPTS = 3;

// Backstops for an entry that can never succeed. The attempt limit only counts
// failures classified as permanent, and that classification is a guess from an
// error string -- a genuinely permanent fault whose message looks transient
// (a dropped table reads as `relation ... does not exist`) would otherwise be
// retried on every tick forever. The age limit bounds the entry's life whatever
// its errors say, and the retry delay keeps a failing entry from being retried
// at the full tick rate in the meantime.
function pendingRefillMaxAgeMs() {
  return clampInt(process.env.ADMIN_REFILL_MAX_AGE_MS, 7 * 24 * 60 * 60 * 1000, 1, Number.MAX_SAFE_INTEGER);
}
function pendingRefillRetryDelayMs() {
  return clampInt(process.env.ADMIN_REFILL_RETRY_DELAY_MS, 60000, 1, Number.MAX_SAFE_INTEGER);
}

function pendingRefillFile(repoRoot) {
  return resolve(repoRoot || "", PENDING_REFILL_PATH);
}

function normalizePendingRefill(entry) {
  const baseId = Math.floor(Number(entry?.baseId));
  if (!Number.isInteger(baseId) || baseId < 1) return null;
  const partitionId = Math.floor(Number(entry?.partitionId));
  return {
    baseId,
    map: String(entry?.map ?? "").slice(0, 120),
    partitionId: Number.isInteger(partitionId) && partitionId > 0 ? partitionId : 0,
    queuedAt: typeof entry?.queuedAt === "string" ? entry.queuedAt.slice(0, 40) : "",
    attempts: clampInt(entry?.attempts, 0, 0, MAX_REFILL_FLUSH_ATTEMPTS),
    nextRetryAt: Number.isFinite(Number(entry?.nextRetryAt)) ? Number(entry.nextRetryAt) : 0,
    lastError: String(entry?.lastError ?? "").slice(0, 300)
  };
}

export function listQueuedGeneratorRefills(repoRoot) {
  const file = pendingRefillFile(repoRoot);
  try {
    const parsed = readCachedQueueJson(file);
    if (!Array.isArray(parsed)) return [];
    // One entry per base, so a double-clicked button cannot queue a base twice.
    const seen = new Set();
    return parsed.map(normalizePendingRefill).filter((entry) => {
      if (!entry || seen.has(entry.baseId)) return false;
      seen.add(entry.baseId);
      return true;
    });
  } catch (error) {
    console.warn(`Ignoring unreadable pending generator refill queue: ${redact(error?.message || "Unexpected error.")}`);
    return [];
  }
}

// Deliberately synchronous read-modify-write, matching saveBuybackSchedule in
// addonJobs.js: with no await between read and write, two requests in one
// console process cannot interleave and drop each other's entry. The temp-file
// rename covers crash safety.
function writeQueuedGeneratorRefills(repoRoot, entries) {
  writeJsonAtomic(pendingRefillFile(repoRoot), entries);
  return entries;
}

export function queueGeneratorRefill(repoRoot, { baseId, map = "", partitionId = 0, now = () => new Date() } = {}) {
  const entry = normalizePendingRefill({ baseId, map, partitionId, queuedAt: now().toISOString() });
  if (!entry) throw new Error("Invalid base id");
  const others = listQueuedGeneratorRefills(repoRoot).filter((row) => row.baseId !== entry.baseId);
  if (others.length >= MAX_PENDING_REFILLS) {
    throw new Error(`The pending refill queue already holds ${MAX_PENDING_REFILLS} bases. Restart the affected maps to apply them first.`);
  }
  writeQueuedGeneratorRefills(repoRoot, [...others, entry]);
  return entry;
}

export function cancelQueuedGeneratorRefill(repoRoot, baseId) {
  const target = intParam(baseId, "base id", 1);
  const entries = listQueuedGeneratorRefills(repoRoot);
  const remaining = entries.filter((entry) => entry.baseId !== target);
  if (remaining.length === entries.length) throw new Error("That base has no queued generator refill.");
  writeQueuedGeneratorRefills(repoRoot, remaining);
  return { ok: true, baseId: target, pending: remaining.length };
}

// How long a partition must stay disconnected before a write to its bases is
// considered safe. Absence of a connection is ambiguous in a single sample: a
// restarting map server and a Postgres restart that dropped every connection
// look identical. A reconnecting game server returns in seconds, a restarting
// one stays away for minutes, so requiring the gap to persist tells them apart.
function refillDownDwellMs() {
  return clampInt(process.env.ADMIN_REFILL_DOWN_DWELL_MS, 30000, 1, Number.MAX_SAFE_INTEGER);
}
const partitionDisconnectedSince = new Map();

export function _resetRefillPartitionDwellForTests() {
  partitionDisconnectedSince.clear();
}

// Observes which partitions are safe to write to. Returns null when
// dune.world_partition is absent: without it there is no way to tell a running
// map from a stopped one, so queueing is not offered at all and refills stay
// immediate (see supportsGeneratorRefillQueue).
//
// Connection state is read straight from pg_stat_activity, matching the
// "DuneSandbox - <server_id>" application_name a game server connects under.
// That is the same mechanism as the game's own dune.active_server_ids view, but
// queried directly: pg_stat_activity is a core catalog view present on every
// Postgres, so there is no second, weaker code path to fall back to. Testing
// world_partition.server_id instead would be exactly that weaker path --
// restartService on an always-on map replaces the container without ever
// clearing it, so those partitions would read as permanently live and their
// refills could never flush. This check is also deliberately broader than the
// view, which additionally requires a farm_state row: a server visible here but
// missing from farm_state still counts as connected, which errs toward leaving
// work queued.
//
// Two ways a partition becomes safe:
//   - its server_id is released entirely, which despawn does -- positive
//     evidence the map is gone, trusted immediately so a despawn/spawn pair
//     still gets its short window;
//   - its server_id is still assigned but has had no connection for the whole
//     dwell period, which covers restartService and stop/start, where the
//     assignment lingers.
// Anything else stays unsafe, so a momentary loss of visibility keeps refills
// queued instead of writing them into a live base.
export async function observeRefillPartitions(db, { now = Date.now } = {}) {
  if (!(await tableExists(db, "world_partition"))) return null;
  const result = await db.query(
    `select wp.partition_id,
            nullif(wp.server_id, '') is null as unassigned,
            exists (
              select 1 from pg_stat_activity sa
              where sa.application_name = 'DuneSandbox - ' || nullif(wp.server_id, '')
            ) as connected
     from dune.world_partition wp`);

  const timestamp = now();
  const safe = new Set();
  const known = new Set();
  const disconnected = new Set();
  for (const row of result.rows || []) {
    const partitionId = Number(row.partition_id || 0);
    if (partitionId <= 0) continue;
    known.add(partitionId);
    if (row.connected) {
      partitionDisconnectedSince.delete(partitionId);
      continue;
    }
    disconnected.add(partitionId);
    if (row.unassigned) {
      partitionDisconnectedSince.delete(partitionId);
      safe.add(partitionId);
      continue;
    }
    const since = partitionDisconnectedSince.get(partitionId) ?? timestamp;
    partitionDisconnectedSince.set(partitionId, since);
    if (timestamp - since >= refillDownDwellMs()) safe.add(partitionId);
  }
  for (const partitionId of [...partitionDisconnectedSince.keys()]) {
    if (!known.has(partitionId)) partitionDisconnectedSince.delete(partitionId);
  }
  return { safe, known, disconnected };
}

// A base outside any known partition is simulated by nothing, so it is always
// safe; a null observation means the queue is unsupported and writes stay
// immediate, matching the behaviour before the queue existed.
function partitionWriteSafe(observed, partitionId, trustedDownPartitionIds) {
  if (!observed) return true;
  if (partitionId <= 0) return true;
  if (!observed.known.has(partitionId)) return true;
  if (observed.safe.has(partitionId)) return true;
  // The restart task may bypass only the dwell timer for a partition it has
  // just positively stopped. A fresh pg_stat_activity observation must still
  // show it disconnected, so this cannot turn a live map into a write target.
  return observed.disconnected?.has(partitionId)
    && (trustedDownPartitionIds === "all" || trustedDownPartitionIds?.has?.(partitionId));
}

// Re-observed per entry rather than trusting the pass-start snapshot. Applying
// an entry is several round-trips, and a pass can outlive the window it started
// in: a map server that reconnects partway through, or a pass the restart
// timeout abandoned but could not cancel, would otherwise still be treated as
// down for every remaining entry -- writing to a live map, which is the one
// thing these queues exist to avoid, since the game never picks those writes up.
async function entryWriteSafe(db, observed, entry, now, trustedDownPartitionIds) {
  const fresh = await observeRefillPartitions(db, { now });
  return partitionWriteSafe(fresh || observed, entry.partitionId, trustedDownPartitionIds);
}

// generatorRefill accepts an already-known flag so a caller that just
// computed supportsGeneratorRefill (e.g. listBases) doesn't pay for a second,
// redundant re-derivation of the same boolean on every call.
export async function supportsGeneratorRefillQueue(db, { generatorRefill } = {}) {
  const supported = generatorRefill !== undefined ? generatorRefill : await supportsGeneratorRefill(db);
  if (!supported) return false;
  return tableExists(db, "world_partition");
}

// dune.actors.map and dune.world_partition.map are different namespaces: a base
// on partition 1 reports the in-game region ("HaggaBasin") while the partition
// itself is "Survival_1", and partition 8 reports "DeepDesert" against
// "DeepDesert_1". Only the world_partition name lines up with the restart
// machinery, so anything choosing a restart target has to resolve it from the
// partition id rather than from whatever the base's actor row says.
export async function partitionRestartTargets(db) {
  if (!(await tableExists(db, "world_partition"))) return new Map();
  const result = await db.query(
    "select partition_id, map, coalesce(dimension_index, 0)::int as dimension_index from dune.world_partition");
  const targets = new Map();
  for (const row of result.rows || []) {
    const partitionId = Number(row.partition_id || 0);
    if (partitionId > 0) targets.set(partitionId, { map: String(row.map || ""), dimensionIndex: Number(row.dimension_index || 0) });
  }
  return targets;
}

// The map and partition a base sits in. Resolved server-side on every request:
// whether a write is safe must never depend on a client-supplied map name.
//
// Left-joined rather than inner-joined so a base whose owner-entity link is
// broken (building_instances.owner_entity_id is nullable, ON DELETE SET NULL
// against fgl_entities) is distinguished from a base that never existed --
// autoRefill.js pattern-matches the "was not found" text specifically to
// decide whether to un-enroll a base, so the two cases must throw different
// messages rather than collapse a broken link into "no longer exists".
// order by prefers a resolved sibling piece the same way basePermissionActor
// does, so a multi-piece base with one orphaned piece still resolves cleanly.
//
// A live totem can carry a NULL partition_id (the column is ON DELETE SET NULL
// against world_partition, so it is lost if that row is ever recreated) while
// the placeables built since carry the real one -- seen on 5 of 13 bases on a
// live server. Partition 0 reads as "simulated by nothing" to partitionWriteSafe,
// so without the fallback every queued write to such a base was applied
// straight into the running map and overwritten by it. The claim's placeables
// are resolved the same way baseGenerators resolves them. A base backup nulls
// every piece's partition, so it still resolves to 0, which is correct for it.
export async function baseMapLocation(db, baseId) {
  const target = intParam(baseId, "base id", 1);
  const result = await db.query(`
    select a.id::text as actor_id,
           coalesce(a.map, '') as map,
           coalesce(a.partition_id, piece.partition_id, 0)::int as partition_id
    from dune.buildings b
    left join dune.building_instances bi on bi.building_id = b.id
    left join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
    left join dune.actors a on a.id = afe.actor_id
    left join lateral (
      select pa.partition_id
      from dune.actor_fgl_entities claim_afe
      join dune.placeables p on p.owner_entity_id = claim_afe.entity_id
      join dune.actors pa on pa.id = p.id
      where a.partition_id is null
        and claim_afe.actor_id = a.id
        and pa.partition_id is not null
      group by pa.partition_id
      order by count(*) desc, pa.partition_id
      limit 1
    ) piece on true
    where b.id = $1
    order by (a.id is null) asc, bi.instance_id asc
    limit 1`, [target]);
  const row = result.rows[0];
  if (!row) throw new Error("That base was not found.");
  if (!row.actor_id) throw new Error("This base has no resolvable owner entity, so its map location is unavailable.");
  return { map: String(row.map || ""), partitionId: Number(row.partition_id || 0) };
}

// One probe for the refill route: where the base lives, and whether its map is
// live enough that an immediate write would be at risk.
// `observed` lets a caller looping over many bases in one pass (the auto-refill
// scan) observe the cluster once and reuse it, instead of every base re-running
// the same world_partition/pg_stat_activity query.
export async function baseRefillTarget(db, baseId, { observed } = {}) {
  const resolvedObserved = observed !== undefined ? observed : await observeRefillPartitions(db);
  // Check queue support first. With no way to tell a running map from a stopped
  // one there is nothing to decide, and resolving the base's location would
  // mean querying dune.actors columns an older schema need not have -- which
  // would turn an unsupported queue into a broken refill.
  if (!resolvedObserved) return { map: "", partitionId: 0, queueSupported: false, writeSafeNow: true };
  const location = await baseMapLocation(db, baseId);
  return {
    ...location,
    queueSupported: true,
    writeSafeNow: partitionWriteSafe(resolvedObserved, location.partitionId)
  };
}

// Same probe as baseRefillTarget, for a vehicle. Simpler than the base
// version: a vehicle is its own actor, so vehiclePermissionActor already
// resolves {map, partitionId} directly -- no separate baseMapLocation-style
// resolver needed, and no "orphaned owner entity" case to distinguish (that
// case is specific to a base's building_instances->actor_fgl_entities chain,
// which a vehicle has no equivalent of).
export async function vehicleWriteTarget(db, vehicleId, { observed } = {}) {
  const resolvedObserved = observed !== undefined ? observed : await observeRefillPartitions(db);
  if (!resolvedObserved) return { map: "", partitionId: 0, queueSupported: false, writeSafeNow: true };
  const actor = await vehiclePermissionActor(db, vehicleId);
  return {
    map: actor.map,
    partitionId: actor.partitionId,
    queueSupported: true,
    writeSafeNow: partitionWriteSafe(resolvedObserved, actor.partitionId)
  };
}

// A database that is restarting, or a schema mid-migration, will succeed on a
// later tick. Mirrors the filter runBackgroundTick and the death poller already
// use for the same "the stack is moving, not broken" states.
// Backoff exists so the 5s poller stops hammering a failing entry. The map-down
// hook is the opposite case: a rare window with the map positively down, and the
// only moment some entries can ever apply. Measured against a real database, a
// blocked entry sits inside its 60s window for ~55 of every 60 seconds, so
// honouring it there silently skipped most restarts. Only the hook passes
// ignoreRetryBackoff; the poller keeps backing off.
function retryBackoffBlocks(entry, timestamp, ignoreRetryBackoff) {
  return !ignoreRetryBackoff && Boolean(entry.nextRetryAt) && timestamp < entry.nextRetryAt;
}

function isTransientFlushError(message) {
  return /connect|ECONNREFUSED|ECONNRESET|terminated|timeout|does not exist|relation|shutting down|starting up|deadlock|too many clients/i.test(message);
}

// A queued refill can outlive the thing it targets: players may abandon the
// claim or remove its last compatible storage device before the map next goes
// down. Retrying cannot make that original request applicable again, and it
// leaves a permanently misleading queue badge in the Console. Treat the two
// domain-level "nothing to refill" results as successful reconciliation, not
// as database failures. Keep this deliberately narrower than generic "not
// found" matching so a schema/connection problem can never discard a request.
// The child-access twin of refillNoLongerApplicable. setBaseChildAccessLevels
// throws this when skipStale left nothing to apply -- every queued piece was
// demolished while the entry waited. Retrying cannot make those pieces exist
// again, so it is reconciliation, not a failure to burn attempts against.
// Deliberately an exact-message test, for the same reason as the base-delete
// matcher: it decides whether an entry is dropped.
function childAccessNoLongerApplicable(message) {
  return String(message || "").includes("None of the queued pieces are still children of this base.");
}

function refillNoLongerApplicable(message) {
  return message === NO_POWER_DEVICES_MESSAGE
    || message === "No water storage was found at this base"
    || message === BASE_REFILL_BACKED_UP_MESSAGE;
}

// Applies every queued refill whose map is currently down and leaves the rest
// queued. Driven by a background tick rather than by the restart task runner:
// stop-all.sh removes the Postgres container along with the game servers, so
// there is no post-stop moment when the console could still write. The window
// that does exist is on the way back up (start-all.sh brings Postgres up well
// before the map servers) plus any single-map despawn, and polling for "this
// partition has no server" catches both -- including restarts triggered by the
// scheduler, an IP change, or the CLI, none of which run through the console.
export async function flushGeneratorRefills(db, repoRoot, { now = Date.now, ignoreRetryBackoff = false, trustedDownPartitionIds } = {}) {
  const pending = listQueuedGeneratorRefills(repoRoot);
  if (!pending.length) return { flushed: [], pending: 0 };
  const observed = await observeRefillPartitions(db, { now });
  if (!observed) return { flushed: [], pending: pending.length, unsupported: true };

  const flushed = [];
  const outcomes = new Map();
  const timestamp = now();
  for (const entry of pending) {
    // Age is checked before write-safety: an expired entry should be cleared
    // even for a map that never comes down again.
    const queuedMs = Date.parse(entry.queuedAt);
    if (Number.isFinite(queuedMs) && timestamp - queuedMs >= pendingRefillMaxAgeMs()) {
      const message = `Queued for longer than the ${Math.round(pendingRefillMaxAgeMs() / 3600000)}h limit without being applied.`;
      outcomes.set(entry.baseId, { queuedAt: entry.queuedAt, keep: false });
      flushed.push({ baseId: entry.baseId, map: entry.map, partitionId: entry.partitionId, ok: false, expired: true, dropped: true, error: message });
      continue;
    }
    if (!(await entryWriteSafe(db, observed, entry, now, trustedDownPartitionIds))) continue;
    if (retryBackoffBlocks(entry, timestamp, ignoreRetryBackoff)) continue;
    try {
      const result = await refillBaseGenerators(db, repoRoot, entry.baseId);
      outcomes.set(entry.baseId, { queuedAt: entry.queuedAt, keep: false });
      flushed.push({
        baseId: entry.baseId,
        map: entry.map,
        partitionId: entry.partitionId,
        ok: true,
        totalAdded: result.totalAdded,
        devices: result.devices
      });
    } catch (error) {
      // A base can be released or deleted while its refill sits queued, so a
      // failure that will never succeed must not be retried on every tick
      // forever. Transient failures do not burn an attempt: start-all.sh runs
      // update-db.sh inside the very window this flush targets, and three
      // strikes at a few seconds apart would otherwise all land inside one
      // migration and silently discard the operator's request.
      const message = String(error?.message || "Unexpected error.").slice(0, 300);
      if (refillNoLongerApplicable(message)) {
        outcomes.set(entry.baseId, { queuedAt: entry.queuedAt, keep: false });
        flushed.push({
          baseId: entry.baseId,
          map: entry.map,
          partitionId: entry.partitionId,
          ok: true,
          cleared: true,
          noLongerApplicable: true,
          reason: message
        });
        continue;
      }
      const attempts = isTransientFlushError(message) ? entry.attempts : entry.attempts + 1;
      const dropped = attempts >= MAX_REFILL_FLUSH_ATTEMPTS;
      const nextRetryAt = timestamp + pendingRefillRetryDelayMs();
      outcomes.set(entry.baseId, { queuedAt: entry.queuedAt, keep: !dropped, attempts, nextRetryAt, lastError: message });
      flushed.push({ baseId: entry.baseId, map: entry.map, partitionId: entry.partitionId, ok: false, attempts, dropped, error: message });
    }
  }
  const remaining = outcomes.size ? reconcileQueuedGeneratorRefills(repoRoot, outcomes) : pending;
  return { flushed, pending: remaining.length };
}

// Applies this flush's outcomes to whatever the queue holds *now*, in one
// synchronous read-modify-write. The loop above awaits a database transaction
// per base, and a refill queued or canceled during one of those awaits would be
// lost if the pre-flush snapshot were written back wholesale.
//
// An entry is only touched when its queuedAt still matches the one that was
// processed, so a base canceled and re-queued mid-flush keeps its new entry.
// Cancelling a base whose refill is already mid-transaction cannot recall the
// write; it only stops the entry coming back.
function reconcileQueuedGeneratorRefills(repoRoot, outcomes) {
  const next = [];
  for (const entry of listQueuedGeneratorRefills(repoRoot)) {
    const outcome = outcomes.get(entry.baseId);
    if (!outcome || outcome.queuedAt !== entry.queuedAt) {
      next.push(entry);
      continue;
    }
    if (outcome.keep) next.push({ ...entry, attempts: outcome.attempts, nextRetryAt: outcome.nextRetryAt, lastError: outcome.lastError });
  }
  writeQueuedGeneratorRefills(repoRoot, next);
  return next;
}

// ---------------------------------------------------------------------------
// Base deletion
//
// Permanently removes a base and everything on it. Like a refill, a delete
// aimed at a live map's rows can be silently overwritten the next time that
// map flushes its own state back to Postgres, so this reuses the exact same
// pending-queue/write-safety machinery as the generator refill queue above --
// see baseRefillTarget, observeRefillPartitions, partitionWriteSafe,
// isTransientFlushError. It diverges from that queue in two ways, both noted
// where they happen: a vanished base is success, not a retryable failure, and
// the mandatory pre-delete safety backup is the caller's responsibility (kept
// out of this file -- it shells out to the `dune` CLI, which duneDb.js never
// does; see flushBaseDeletes's onBeforeApply and server.js's baseDeleteRoute).

const PENDING_BASE_DELETE_PATH = "runtime/generated/pending-base-deletes.json";
// Lower than MAX_PENDING_REFILLS: a large backlog of pending deletes is
// itself a signal worth surfacing early, not silently absorbing.
const MAX_PENDING_BASE_DELETES = 200;
const MAX_DELETE_FLUSH_ATTEMPTS = 3;

function pendingBaseDeleteMaxAgeMs() {
  return clampInt(process.env.ADMIN_BASE_DELETE_MAX_AGE_MS, 7 * 24 * 60 * 60 * 1000, 1, Number.MAX_SAFE_INTEGER);
}
function pendingBaseDeleteRetryDelayMs() {
  return clampInt(process.env.ADMIN_BASE_DELETE_RETRY_DELAY_MS, 60000, 1, Number.MAX_SAFE_INTEGER);
}

function pendingBaseDeleteFile(repoRoot) {
  return resolve(repoRoot || "", PENDING_BASE_DELETE_PATH);
}

// Intent only, like normalizePendingRefill -- no captured actor-id list, so
// flushBaseDeletes re-enumerates fresh at flush time rather than trusting
// what existed when the delete was requested.
function normalizePendingBaseDelete(entry) {
  const baseId = Math.floor(Number(entry?.baseId));
  if (!Number.isInteger(baseId) || baseId < 1) return null;
  const partitionId = Math.floor(Number(entry?.partitionId));
  return {
    baseId,
    map: String(entry?.map ?? "").slice(0, 120),
    partitionId: Number.isInteger(partitionId) && partitionId > 0 ? partitionId : 0,
    queuedAt: typeof entry?.queuedAt === "string" ? entry.queuedAt.slice(0, 40) : "",
    attempts: clampInt(entry?.attempts, 0, 0, MAX_DELETE_FLUSH_ATTEMPTS),
    nextRetryAt: Number.isFinite(Number(entry?.nextRetryAt)) ? Number(entry.nextRetryAt) : 0,
    lastError: String(entry?.lastError ?? "").slice(0, 300)
  };
}

export function listQueuedBaseDeletes(repoRoot) {
  const file = pendingBaseDeleteFile(repoRoot);
  try {
    const parsed = readCachedQueueJson(file);
    if (!Array.isArray(parsed)) return [];
    // One entry per base, so a double-clicked button cannot queue it twice.
    const seen = new Set();
    return parsed.map(normalizePendingBaseDelete).filter((entry) => {
      if (!entry || seen.has(entry.baseId)) return false;
      seen.add(entry.baseId);
      return true;
    });
  } catch (error) {
    console.warn(`Ignoring unreadable pending base delete queue: ${redact(error?.message || "Unexpected error.")}`);
    return [];
  }
}

// Deliberately synchronous read-modify-write, matching writeQueuedGeneratorRefills.
function writeQueuedBaseDeletes(repoRoot, entries) {
  writeJsonAtomic(pendingBaseDeleteFile(repoRoot), entries);
  return entries;
}

export function queueBaseDelete(repoRoot, { baseId, map = "", partitionId = 0, now = () => new Date() } = {}) {
  const entry = normalizePendingBaseDelete({ baseId, map, partitionId, queuedAt: now().toISOString() });
  if (!entry) throw new Error("Invalid base id");
  const others = listQueuedBaseDeletes(repoRoot).filter((row) => row.baseId !== entry.baseId);
  if (others.length >= MAX_PENDING_BASE_DELETES) {
    throw new Error(`The pending delete queue already holds ${MAX_PENDING_BASE_DELETES} bases. Restart the affected maps to apply them first.`);
  }
  writeQueuedBaseDeletes(repoRoot, [...others, entry]);
  return entry;
}

export function cancelQueuedBaseDelete(repoRoot, baseId) {
  const target = intParam(baseId, "base id", 1);
  const entries = listQueuedBaseDeletes(repoRoot);
  const remaining = entries.filter((entry) => entry.baseId !== target);
  if (remaining.length === entries.length) throw new Error("That base has no queued delete.");
  writeQueuedBaseDeletes(repoRoot, remaining);
  return { ok: true, baseId: target, pending: remaining.length };
}

// basePermissionActor and baseMapLocation both throw one of these two
// messages for a base that was demolished or never existed, so a flush
// hitting either has already achieved what the queued delete wanted.
// Retrying would either spam a false failure or, worse, wait out the attempt
// limit before dropping an entry that was already done.
function baseDeleteAlreadyGone(message) {
  return /was not found|no resolvable owner entity/i.test(message);
}

// Mirrors flushGeneratorRefills, with two divergences:
//   - deleteBaseCompletely replaces refillBaseGenerators, since there is
//     nothing to recompute an "amount" for -- one delete, not a top-up;
//   - onBeforeApply runs at most once per pass, immediately before the first
//     entry that is actually about to be deleted (not merely queued): a full
//     database backup is not cheap, and several bases can flush in the same
//     pass (e.g. a whole battlegroup restart), so one backup covers the whole
//     batch instead of one per base. If it throws, the entire pass aborts --
//     a failed safety backup is not about any one base, and deleting others
//     without it would defeat the point just the same. Every entry stays
//     queued and is retried, backup included, on the next tick.
export async function flushBaseDeletes(db, repoRoot, { now = Date.now, onBeforeApply, ignoreRetryBackoff = false, trustedDownPartitionIds } = {}) {
  const pending = listQueuedBaseDeletes(repoRoot);
  if (!pending.length) return { flushed: [], pending: 0 };
  const observed = await observeRefillPartitions(db, { now });
  if (!observed) return { flushed: [], pending: pending.length, unsupported: true };

  const flushed = [];
  const outcomes = new Map();
  const timestamp = now();
  let backedUp = false;
  for (const entry of pending) {
    // Age is checked before write-safety: an expired entry should be cleared
    // even for a map that never comes down again.
    const queuedMs = Date.parse(entry.queuedAt);
    if (Number.isFinite(queuedMs) && timestamp - queuedMs >= pendingBaseDeleteMaxAgeMs()) {
      const message = `Queued for longer than the ${Math.round(pendingBaseDeleteMaxAgeMs() / 3600000)}h limit without being applied.`;
      outcomes.set(entry.baseId, { queuedAt: entry.queuedAt, keep: false });
      flushed.push({ baseId: entry.baseId, map: entry.map, partitionId: entry.partitionId, ok: false, expired: true, dropped: true, error: message });
      continue;
    }
    if (!(await entryWriteSafe(db, observed, entry, now, trustedDownPartitionIds))) continue;
    if (retryBackoffBlocks(entry, timestamp, ignoreRetryBackoff)) continue;
    // Checked before the safety backup, not only inside the transaction. A
    // picked-up base is refused either way, but paying for a full-database
    // backup first -- on every retry pass, for up to the age limit -- is pure
    // waste for a delete that cannot proceed. db.sh count-prunes this origin so
    // it cannot fill the disk; this keeps it from churning at all. The
    // in-transaction check is the one that decides; this only avoids the cost
    // of a refusal. If the probe itself fails, fall through and let the
    // transaction decide.
    //
    // Both checks run with the map down, which is what actually keeps a pickup
    // from racing them -- see the note on the row lock in deleteBaseCompletely.
    if (await baseIsBackedUp(db, entry.baseId).catch(() => false)) {
      const nextRetryAt = timestamp + pendingBaseDeleteRetryDelayMs();
      outcomes.set(entry.baseId, { queuedAt: entry.queuedAt, keep: true, attempts: entry.attempts, nextRetryAt, lastError: BASE_DELETE_BACKED_UP_MESSAGE });
      flushed.push({ baseId: entry.baseId, map: entry.map, partitionId: entry.partitionId, ok: false, attempts: entry.attempts, dropped: false, error: BASE_DELETE_BACKED_UP_MESSAGE });
      continue;
    }
    // Same reasoning as the backed-up check above, for the other case that
    // cannot proceed: baseIsBackedUp inner-joins the entity chain, so a base
    // whose owner_entity_id links are gone reports false, buys a full-database
    // backup, and then throws "no resolvable owner entity" on the next line.
    // Measured against a restored dump, 12 of 35 buildings rows resolve to no
    // claim actor. Resolving it here clears the entry for free instead.
    const gone = await basePermissionActor(db, entry.baseId).then(() => null, (error) => String(error?.message || ""));
    if (gone && baseDeleteAlreadyGone(gone)) {
      outcomes.set(entry.baseId, { queuedAt: entry.queuedAt, keep: false });
      flushed.push({ baseId: entry.baseId, map: entry.map, partitionId: entry.partitionId, ok: true, alreadyGone: true });
      continue;
    }
    if (!backedUp && onBeforeApply) {
      try {
        await onBeforeApply();
        backedUp = true;
      } catch (error) {
        return { flushed: [], pending: pending.length, backupFailed: true, error: String(error?.message || "Unexpected error.").slice(0, 300) };
      }
    }
    try {
      const result = await deleteBaseCompletely(db, entry.baseId);
      outcomes.set(entry.baseId, { queuedAt: entry.queuedAt, keep: false });
      flushed.push({ baseId: entry.baseId, map: entry.map, partitionId: entry.partitionId, ok: true, ...result });
    } catch (error) {
      const message = String(error?.message || "Unexpected error.").slice(0, 300);
      if (baseDeleteAlreadyGone(message)) {
        outcomes.set(entry.baseId, { queuedAt: entry.queuedAt, keep: false });
        flushed.push({ baseId: entry.baseId, map: entry.map, partitionId: entry.partitionId, ok: true, alreadyGone: true });
        continue;
      }
      // A base parked in a backup fails identically on every pass, so counting
      // those passes would exhaust the retry budget and silently drop a delete
      // that was never wrong -- only blocked. Deliberately no allowBlockedStates
      // escape hatch of the kind the vehicle queue has for Travel/recovery: those
      // are mid-transit artifacts that a stopped map resolves, whereas a picked-up
      // base is a deliberate player action that survives any number of restarts.
      // The existing age-out above is what eventually clears one that never
      // redeploys.
      const blockedByBackup = baseDeleteBlockedByBackup(message);
      const attempts = (blockedByBackup || isTransientFlushError(message)) ? entry.attempts : entry.attempts + 1;
      const dropped = attempts >= MAX_DELETE_FLUSH_ATTEMPTS;
      const nextRetryAt = timestamp + pendingBaseDeleteRetryDelayMs();
      outcomes.set(entry.baseId, { queuedAt: entry.queuedAt, keep: !dropped, attempts, nextRetryAt, lastError: message });
      flushed.push({ baseId: entry.baseId, map: entry.map, partitionId: entry.partitionId, ok: false, attempts, dropped, error: message });
    }
  }
  const remaining = outcomes.size ? reconcileQueuedBaseDeletes(repoRoot, outcomes) : pending;
  return { flushed, pending: remaining.length };
}

// Mirrors reconcileQueuedGeneratorRefills.
function reconcileQueuedBaseDeletes(repoRoot, outcomes) {
  const next = [];
  for (const entry of listQueuedBaseDeletes(repoRoot)) {
    const outcome = outcomes.get(entry.baseId);
    if (!outcome || outcome.queuedAt !== entry.queuedAt) {
      next.push(entry);
      continue;
    }
    if (outcome.keep) next.push({ ...entry, attempts: outcome.attempts, nextRetryAt: outcome.nextRetryAt, lastError: outcome.lastError });
  }
  writeQueuedBaseDeletes(repoRoot, next);
  return next;
}

// ---------------------------------------------------------------------------
// Vehicle delete queue
//
// Structural copy of the base-delete queue immediately above, vehicleId in
// place of baseId. Not merged into a shared engine: this codebase's stated
// convention (see usePendingRefills.ts on the frontend) is a separate copy
// per resource rather than a shared abstraction, and refactoring the single
// most destructive code path in the console to generalize it is a bigger,
// separately-reviewable change than adding a vehicle delete feature is.
// Own cap and own env vars deliberately: vehicles are far more numerous than
// bases, so a "queue is getting full" signal means something different for
// each and the two knobs should not be coupled.
// ---------------------------------------------------------------------------

const PENDING_VEHICLE_DELETE_PATH = "runtime/generated/pending-vehicle-deletes.json";
const MAX_PENDING_VEHICLE_DELETES = 200;

function pendingVehicleDeleteMaxAgeMs() {
  return clampInt(process.env.ADMIN_VEHICLE_DELETE_MAX_AGE_MS, 7 * 24 * 60 * 60 * 1000, 1, Number.MAX_SAFE_INTEGER);
}
function pendingVehicleDeleteRetryDelayMs() {
  return clampInt(process.env.ADMIN_VEHICLE_DELETE_RETRY_DELAY_MS, 60000, 1, Number.MAX_SAFE_INTEGER);
}

function pendingVehicleDeleteFile(repoRoot) {
  return resolve(repoRoot || "", PENDING_VEHICLE_DELETE_PATH);
}

// Intent only, like normalizePendingBaseDelete -- no captured actor-id list,
// so flushVehicleDeletes re-enumerates fresh at flush time rather than
// trusting what existed when the delete was requested.
function normalizePendingVehicleDelete(entry) {
  const vehicleId = Math.floor(Number(entry?.vehicleId));
  if (!Number.isInteger(vehicleId) || vehicleId < 1) return null;
  const partitionId = Math.floor(Number(entry?.partitionId));
  return {
    vehicleId,
    map: String(entry?.map ?? "").slice(0, 120),
    partitionId: Number.isInteger(partitionId) && partitionId > 0 ? partitionId : 0,
    queuedAt: typeof entry?.queuedAt === "string" ? entry.queuedAt.slice(0, 40) : "",
    attempts: clampInt(entry?.attempts, 0, 0, MAX_DELETE_FLUSH_ATTEMPTS),
    nextRetryAt: Number.isFinite(Number(entry?.nextRetryAt)) ? Number(entry.nextRetryAt) : 0,
    lastError: String(entry?.lastError ?? "").slice(0, 300)
  };
}

export function listQueuedVehicleDeletes(repoRoot) {
  const file = pendingVehicleDeleteFile(repoRoot);
  try {
    const parsed = readCachedQueueJson(file);
    if (!Array.isArray(parsed)) return [];
    // One entry per vehicle, so a double-clicked button cannot queue it twice.
    const seen = new Set();
    return parsed.map(normalizePendingVehicleDelete).filter((entry) => {
      if (!entry || seen.has(entry.vehicleId)) return false;
      seen.add(entry.vehicleId);
      return true;
    });
  } catch (error) {
    console.warn(`Ignoring unreadable pending vehicle delete queue: ${redact(error?.message || "Unexpected error.")}`);
    return [];
  }
}

function writeQueuedVehicleDeletes(repoRoot, entries) {
  writeJsonAtomic(pendingVehicleDeleteFile(repoRoot), entries);
  return entries;
}

export function queueVehicleDelete(repoRoot, { vehicleId, map = "", partitionId = 0, now = () => new Date() } = {}) {
  const entry = normalizePendingVehicleDelete({ vehicleId, map, partitionId, queuedAt: now().toISOString() });
  if (!entry) throw new Error("Invalid vehicle id");
  const others = listQueuedVehicleDeletes(repoRoot).filter((row) => row.vehicleId !== entry.vehicleId);
  if (others.length >= MAX_PENDING_VEHICLE_DELETES) {
    throw new Error(`The pending delete queue already holds ${MAX_PENDING_VEHICLE_DELETES} vehicles. Restart the affected maps to apply them first.`);
  }
  writeQueuedVehicleDeletes(repoRoot, [...others, entry]);
  return entry;
}

export function cancelQueuedVehicleDelete(repoRoot, vehicleId) {
  const target = intParam(vehicleId, "vehicle id", 1);
  const entries = listQueuedVehicleDeletes(repoRoot);
  const remaining = entries.filter((entry) => entry.vehicleId !== target);
  if (remaining.length === entries.length) throw new Error("That vehicle has no queued delete.");
  writeQueuedVehicleDeletes(repoRoot, remaining);
  return { ok: true, vehicleId: target, pending: remaining.length };
}

// vehiclePermissionActor throws exactly one message for a vehicle that was
// destroyed or never existed ("That vehicle was not found") -- unlike bases,
// there is no "no resolvable owner entity" alternative to also match, since
// vehiclePermissionActor has no left-join/nullable-owner-entity chain the
// way baseMapLocation does.
function vehicleDeleteAlreadyGone(message) {
  return /was not found/i.test(message);
}

// Mirrors flushBaseDeletes. Same onBeforeApply-runs-at-most-once-per-pass
// semantics, for the same reason: a full database backup is not cheap, and
// several vehicles can flush in the same pass.
export async function flushVehicleDeletes(db, repoRoot, { now = Date.now, onBeforeApply, allowBlockedStates = false, ignoreRetryBackoff = false, trustedDownPartitionIds } = {}) {
  const pending = listQueuedVehicleDeletes(repoRoot);
  if (!pending.length) return { flushed: [], pending: 0 };
  const observed = await observeRefillPartitions(db, { now });
  if (!observed) return { flushed: [], pending: pending.length, unsupported: true };

  const flushed = [];
  const outcomes = new Map();
  const timestamp = now();
  let backedUp = false;
  for (const entry of pending) {
    const queuedMs = Date.parse(entry.queuedAt);
    if (Number.isFinite(queuedMs) && timestamp - queuedMs >= pendingVehicleDeleteMaxAgeMs()) {
      const message = `Queued for longer than the ${Math.round(pendingVehicleDeleteMaxAgeMs() / 3600000)}h limit without being applied.`;
      outcomes.set(entry.vehicleId, { queuedAt: entry.queuedAt, keep: false });
      flushed.push({ vehicleId: entry.vehicleId, map: entry.map, partitionId: entry.partitionId, ok: false, expired: true, dropped: true, error: message });
      continue;
    }
    if (!(await entryWriteSafe(db, observed, entry, now, trustedDownPartitionIds))) continue;
    if (retryBackoffBlocks(entry, timestamp, ignoreRetryBackoff)) continue;
    // Background retries must not create a full-database backup for a vehicle
    // that the conservative delete path is guaranteed to refuse. These states
    // can persist for days; probing first prevents one backup per retry while
    // preserving the queue for the explicit map-down pass, where
    // allowBlockedStates is intentionally enabled.
    if (!allowBlockedStates) {
      const blockedState = await vehicleBlockedDeleteState(db, entry.vehicleId).catch(() => "");
      if (blockedState) {
        const message = VEHICLE_BLOCKED_DELETE_MESSAGES[blockedState];
        const nextRetryAt = timestamp + pendingVehicleDeleteRetryDelayMs();
        outcomes.set(entry.vehicleId, { queuedAt: entry.queuedAt, keep: true, attempts: entry.attempts, nextRetryAt, lastError: message });
        flushed.push({ vehicleId: entry.vehicleId, map: entry.map, partitionId: entry.partitionId, ok: false, attempts: entry.attempts, dropped: false, error: message });
        continue;
      }
    }
    if (!backedUp && onBeforeApply) {
      try {
        await onBeforeApply();
        backedUp = true;
      } catch (error) {
        return { flushed: [], pending: pending.length, backupFailed: true, error: String(error?.message || "Unexpected error.").slice(0, 300) };
      }
    }
    try {
      const result = await deleteVehicleCompletely(db, entry.vehicleId, { allowBlockedState: allowBlockedStates });
      outcomes.set(entry.vehicleId, { queuedAt: entry.queuedAt, keep: false });
      flushed.push({ vehicleId: entry.vehicleId, map: entry.map, partitionId: entry.partitionId, ok: true, ...result });
    } catch (error) {
      // The owner's name is players:read information; the queue file, the audit entry and
      // the vehicles:read pending-deletes route must not carry it.
      const message = error?.code === STORED_VEHICLE_OWNER_ONLINE
        ? "The vehicle's owner is online. The delete retries once they are offline."
        : String(error?.message || "Unexpected error.").slice(0, 300);
      if (vehicleDeleteAlreadyGone(message)) {
        outcomes.set(entry.vehicleId, { queuedAt: entry.queuedAt, keep: false });
        flushed.push({ vehicleId: entry.vehicleId, map: entry.map, partitionId: entry.partitionId, ok: true, alreadyGone: true });
        continue;
      }
      // Travel/backup/recovery states can persist legitimately until a map is
      // positively stopped. They are not permanent failures and must never
      // burn through the retry limit merely because the background poller saw
      // the same state several times while a restart was in progress.
      // An online owner is as temporary as a lifecycle state: it ends at logout.
      const blockedState = isVehicleBlockedDeleteMessage(message) || error?.code === STORED_VEHICLE_OWNER_ONLINE;
      const attempts = (blockedState || isTransientFlushError(message)) ? entry.attempts : entry.attempts + 1;
      const dropped = attempts >= MAX_DELETE_FLUSH_ATTEMPTS;
      const nextRetryAt = timestamp + pendingVehicleDeleteRetryDelayMs();
      outcomes.set(entry.vehicleId, { queuedAt: entry.queuedAt, keep: !dropped, attempts, nextRetryAt, lastError: message });
      flushed.push({ vehicleId: entry.vehicleId, map: entry.map, partitionId: entry.partitionId, ok: false, attempts, dropped, error: message });
    }
  }
  const remaining = outcomes.size ? reconcileQueuedVehicleDeletes(repoRoot, outcomes) : pending;
  return { flushed, pending: remaining.length };
}

function reconcileQueuedVehicleDeletes(repoRoot, outcomes) {
  const next = [];
  for (const entry of listQueuedVehicleDeletes(repoRoot)) {
    const outcome = outcomes.get(entry.vehicleId);
    if (!outcome || outcome.queuedAt !== entry.queuedAt) {
      next.push(entry);
      continue;
    }
    if (outcome.keep) next.push({ ...entry, attempts: outcome.attempts, nextRetryAt: outcome.nextRetryAt, lastError: outcome.lastError });
  }
  writeQueuedVehicleDeletes(repoRoot, next);
  return next;
}

// ---------------------------------------------------------------------------
// Water
//
// Water storage lives somewhere fundamentally different from generator fuel:
// the fill level is a JSONB scalar on the placeable's own component
// (FWaterStorageComponent.m_WaterStored), not a stack of discrete inventory
// items. Blood (Blood Purifier / Improved Blood Purifier only) is different
// again -- it isn't a component at all, but a Blueprint-class-keyed property
// on dune.actors.properties (BP_BloodWaterExtractor[_Advanced]_C.m_CurrentAmount).
// Both mechanisms, every building_type, and every capacity below were
// confirmed against a live database rather than inferred from display names.
// ---------------------------------------------------------------------------

const WATER_TYPES = {
  waterCistern: {
    name: "Water Cistern",
    buildingTypes: ["watercistern_placeable"],
    capacity: 5000
  },
  mediumWaterCistern: {
    name: "Medium Water Cistern",
    buildingTypes: ["mediumwatercistern_placeable"],
    capacity: 25000
  },
  largeWaterCistern: {
    name: "Large Water Cistern",
    buildingTypes: ["largewatercistern_placeable"],
    capacity: 100000
  },
  // 1.6.0, not live-confirmed: m_WaterCapacity from the public test client's
  // DT_PlaceableData_Functional_PolarCap. The same field gives exactly the
  // confirmed capacities above. Its asset is DA_BLD_B1C4_WaterTower_Placeable,
  // so both spellings are listed. Refill stays off until a 1.6.0 server
  // confirms the capacity.
  waterTower: {
    name: "Water Tower",
    buildingTypes: ["watertower_placeable", "b1c4_watertower_placeable"],
    capacity: 750000,
    refillable: false
  },
  windtrap: {
    name: "Windtrap",
    buildingTypes: ["windtrap_placeable"],
    capacity: 500
  },
  largeWindtrap: {
    name: "Large Windtrap",
    buildingTypes: ["largewindtrap_placeable"],
    // Confirmed against the retained production backup: every Large Windtrap
    // stores its water in the same 500-unit FWaterStorageComponent used by the
    // regular Windtrap. Its larger output does not increase stored capacity.
    capacity: 500
  },
  // Displays in-game as "Blood Purifier" / "Improved Blood Purifier" (see
  // runtime/data/admin-items.json's BloodWaterExtraction[Advanced]_Patent
  // entries) -- building_type keeps the game's own internal name.
  bloodWaterExtractor: {
    name: "Blood Purifier",
    buildingTypes: ["bloodwaterextractor_placeable"],
    capacity: 1000,
    bloodPropertyKey: "BP_BloodWaterExtractor_C",
    bloodCapacity: 6000
  },
  bloodWaterExtractorAdvanced: {
    name: "Improved Blood Purifier",
    buildingTypes: ["bloodwaterextractionadvanced_placeable"],
    capacity: 1000,
    bloodPropertyKey: "BP_BloodWaterExtractor_Advanced_C",
    bloodCapacity: 24000
  }
};

const WATER_TYPE_ORDER = [
  "waterCistern", "mediumWaterCistern", "largeWaterCistern", "waterTower",
  "windtrap", "largeWindtrap", "bloodWaterExtractor", "bloodWaterExtractorAdvanced"
];

const WATER_BUILDING_TYPE_PAIRS = WATER_TYPE_ORDER.flatMap(
  (type) => WATER_TYPES[type].buildingTypes.map((buildingType) => [type, buildingType])
);

function waterTypeParams() {
  return [
    WATER_BUILDING_TYPE_PAIRS.map(([type]) => type),
    WATER_BUILDING_TYPE_PAIRS.map(([, buildingType]) => buildingType)
  ];
}

// Every water container at a base, grouped by type -- the Water tab's shape.
// Mirrors portalGeneratorFuel, but for one base rather than many, and reads
// levels straight off each placeable's own row rather than an inventory:
// there is no fuel-cell-style consumable involved.
export async function baseWater(db, baseId) {
  const target = intParam(baseId, "base id", 1);
  // Every table the query below touches, including fgl_entities inside the
  // lateral -- a missing one raises a bare Postgres error otherwise, which the
  // tab could only render as a failed request with a retry that can never
  // succeed. listBases probes four of these, but not placeables or
  // fgl_entities, so a schema can list bases fine and still be unable to
  // answer this: that is exactly the case the capability response is for.
  const required = ["buildings", "building_instances", "actor_fgl_entities", "placeables", "actors", "fgl_entities"];
  // Independent probes, so one round-trip rather than six in series.
  const present = await Promise.all(required.map((table) => tableExists(db, table)));
  const missing = required.filter((_, index) => !present[index]);
  if (missing.length) {
    return {
      supported: false,
      reason: `Unsupported by detected schema. Missing required table(s): ${missing.map((table) => `dune.${table}`).join(", ")}`,
      baseId: target,
      containers: []
    };
  }
  const [types, buildingTypes] = waterTypeParams();
  const bloodKeys = WATER_BUILDING_TYPE_PAIRS.map(([type]) => WATER_TYPES[type].bloodPropertyKey || null);
  const result = await db.query(`
    with requested_claims as (
      select distinct b.id, afe.actor_id
      from dune.buildings b
      join dune.building_instances bi on bi.building_id = b.id
      join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
      where b.id = $1
    ), base_entities as (
      select distinct rc.id, claim_afe.entity_id as owner_entity_id
      from requested_claims rc
      join dune.actor_fgl_entities claim_afe on claim_afe.actor_id = rc.actor_id
    ), water_types as (
      select * from unnest($2::text[], $3::text[], $4::text[]) as t(water_type, building_type, blood_property_key)
    ), containers as (
      select p.id as placeable_id, wt.water_type,
        coalesce(state.stored, 0) as water_stored,
        case when wt.blood_property_key is not null
          then (a.properties -> wt.blood_property_key ->> 'm_CurrentAmount')::numeric
          else null
        end as blood_stored
      from base_entities be
      join dune.placeables p on p.owner_entity_id = be.owner_entity_id
      join dune.actors a on a.id = p.id
      join water_types wt on wt.building_type = lower(p.building_type)
      left join lateral (
        -- Guarded + limit 1: some water placeables carry a second
        -- actor_fgl_entities row (slot_name='ContainerInventory') alongside
        -- the one that actually holds FWaterStorageComponent. An unguarded
        -- join fans out and double-counts the container -- confirmed live
        -- against dune2 (a base's Windtrap count read 7 instead of 4).
        select (fe.components->'FWaterStorageComponent'->1->>'m_WaterStored')::int as stored
        from dune.actor_fgl_entities afe
        join dune.fgl_entities fe on fe.entity_id = afe.entity_id
        where afe.actor_id = p.id and fe.components ? 'FWaterStorageComponent'
        limit 1
      ) state on true
    )
    select water_type, count(*)::int as container_count,
      sum(water_stored)::int as water_stored,
      sum(blood_stored)::numeric as blood_stored
    from containers group by water_type`, [target, types, buildingTypes, bloodKeys]);

  const containers = result.rows.map((row) => {
    const type = row.water_type;
    const spec = WATER_TYPES[type];
    const count = Number(row.container_count) || 0;
    const stored = Number(row.water_stored) || 0;
    const capacity = count * spec.capacity;
    const entry = {
      type,
      name: spec.name,
      count,
      stored,
      capacity,
      percent: capacity > 0 ? Math.round((stored / capacity) * 1000) / 10 : 0
    };
    if (spec.bloodCapacity) {
      const bloodStored = Math.round(Number(row.blood_stored) || 0);
      const bloodCapacity = count * spec.bloodCapacity;
      entry.bloodStored = bloodStored;
      entry.bloodCapacity = bloodCapacity;
      entry.bloodPercent = bloodCapacity > 0 ? Math.round((bloodStored / bloodCapacity) * 1000) / 10 : 0;
    }
    return entry;
  }).sort((left, right) => WATER_TYPE_ORDER.indexOf(left.type) - WATER_TYPE_ORDER.indexOf(right.type));

  return { supported: true, baseId: target, containers };
}

// Every refillable water device at a base, individually. Refill and the auto-refill scan
// (like baseGeneratorFuelLevels) need to see and write each one, not just a
// per-type total -- entity_id is resolved here through the same guarded
// lateral used by baseWater, so reading and writing can never disagree about
// which fgl_entities row backs a given placeable.
export async function baseWaterDevices(db, baseId) {
  const target = intParam(baseId, "base id", 1);
  const [types, buildingTypes] = waterTypeParams();
  const result = await db.query(`
    with requested_claims as (
      select distinct b.id, afe.actor_id
      from dune.buildings b
      join dune.building_instances bi on bi.building_id = b.id
      join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
      where b.id = $1
    ), base_entities as (
      select distinct rc.id, claim_afe.entity_id as owner_entity_id
      from requested_claims rc
      join dune.actor_fgl_entities claim_afe on claim_afe.actor_id = rc.actor_id
    ), water_types as (
      select * from unnest($2::text[], $3::text[]) as t(water_type, building_type)
    )
    select distinct p.id::text as placeable_id, wt.water_type, entity.entity_id::text as entity_id
    from base_entities be
    join dune.placeables p on p.owner_entity_id = be.owner_entity_id
    join water_types wt on wt.building_type = lower(p.building_type)
    left join lateral (
      select afe.entity_id
      from dune.actor_fgl_entities afe
      join dune.fgl_entities fe on fe.entity_id = afe.entity_id
      where afe.actor_id = p.id and fe.components ? 'FWaterStorageComponent'
      limit 1
    ) entity on true
    order by placeable_id`, [target, types, buildingTypes]);
  return result.rows.filter((row) => WATER_TYPES[row.water_type]?.refillable !== false);
}

export async function supportsWaterRefill(db) {
  if (!(await tableExists(db, "placeables"))) return false;
  if (!(await tableExists(db, "actor_fgl_entities")) || !(await tableExists(db, "fgl_entities"))) return false;
  const placeableColumns = await columnsFor(db, "placeables");
  return ["id", "owner_entity_id", "building_type"].every((column) => placeableColumns.has(column));
}

// Mirrors supportsGeneratorRefillQueue's waterRefill-reuse parameter, for the
// same reason.
export async function supportsWaterRefillQueue(db, { waterRefill } = {}) {
  const supported = waterRefill !== undefined ? waterRefill : await supportsWaterRefill(db);
  if (!supported) return false;
  return tableExists(db, "world_partition");
}

// Tops every water device at a base up to its configured cap, straight into
// FWaterStorageComponent -- one jsonb_set per device, no stack/slot
// bookkeeping like generator fuel needs (water is a scalar, not a stack of
// discrete items). Blood (dune.actors.properties) is never touched here: per
// user decision it's meant to be gathered in-world, not admin-conjured.
export async function refillBaseWater(db, baseId) {
  await requireCapability(await supportsWaterRefill(db),
    "Water refill requires dune.placeables, dune.actor_fgl_entities, and dune.fgl_entities.");
  const target = intParam(baseId, "base id", 1);
  const devices = await baseWaterDevices(db, target);
  if (!devices.length) throw new Error("No water storage was found at this base");

  return db.transaction(async (tx) => {
    if (await baseIsBackedUp(tx, target)) throw new Error(BASE_REFILL_BACKED_UP_MESSAGE);
    const refilled = [];
    for (const device of devices) {
      const spec = WATER_TYPES[device.water_type];
      const summary = { placeableId: device.placeable_id, type: device.water_type, label: spec.name };
      if (!device.entity_id) {
        refilled.push({ ...summary, before: 0, after: 0, added: 0 });
        continue;
      }
      // Lock the entity row before reading it, so a concurrent refill of the
      // same device can't race the read-then-write -- same technique
      // refillBaseGenerators uses for its inventory rows.
      const current = await tx.query(
        `select (components->'FWaterStorageComponent'->1->>'m_WaterStored')::int as stored
         from dune.fgl_entities where entity_id = $1 for update`, [device.entity_id]);
      const before = Number(current.rows[0]?.stored) || 0;
      const cap = spec.capacity;
      if (before >= cap) {
        refilled.push({ ...summary, before, after: before, added: 0 });
        continue;
      }
      await tx.query(
        `update dune.fgl_entities
         set components = jsonb_set(components, '{FWaterStorageComponent,1,m_WaterStored}', to_jsonb($1::int))
         where entity_id = $2`, [cap, device.entity_id]);
      refilled.push({ ...summary, before, after: cap, added: cap - before });
    }
    return {
      ok: true,
      baseId: target,
      devices: refilled,
      totalAdded: refilled.reduce((sum, entry) => sum + (entry.added || 0), 0)
    };
  });
}

// Per-device fill percent for one base, as a fraction of the same cap
// refillBaseWater fills to -- the auto-refill scan's view. Deliberately
// per-device rather than reusing baseWater's per-type aggregate, for the same
// reason baseGeneratorFuelLevels doesn't reuse portalGeneratorFuel: a single
// starved device standing among full siblings of the same type is exactly
// what an automated refill decision turns on.
//
// lowestPercent is null for a base with no recognised devices, not 0 --
// "nothing to measure" must not read as "empty" to a caller deciding whether
// to refill.
export async function baseWaterFuelLevels(db, baseId) {
  const target = intParam(baseId, "base id", 1);
  const devices = await baseWaterDevices(db, target);
  const entityIds = devices.map((device) => device.entity_id).filter(Boolean);

  const stored = new Map();
  if (entityIds.length) {
    const result = await db.query(
      `select entity_id::text as entity_id,
        (components->'FWaterStorageComponent'->1->>'m_WaterStored')::int as stored
       from dune.fgl_entities where entity_id = any($1::bigint[])`, [entityIds]);
    for (const row of result.rows || []) {
      stored.set(row.entity_id, Number(row.stored) || 0);
    }
  }

  const entries = [];
  for (const device of devices) {
    const spec = WATER_TYPES[device.water_type];
    const units = device.entity_id ? (stored.get(device.entity_id) || 0) : 0;
    entries.push({
      placeableId: device.placeable_id,
      waterType: device.water_type,
      units,
      cap: spec.capacity,
      percent: spec.capacity > 0 ? Math.round((units / spec.capacity) * 1000) / 10 : 0
    });
  }

  return {
    baseId: target,
    deviceCount: entries.length,
    devices: entries,
    lowestPercent: entries.length ? Math.min(...entries.map((entry) => entry.percent)) : null
  };
}

// ---------------------------------------------------------------------------
// Base inventory
//
// Classification is an explicit building_type allowlist, for the same reason
// generator_spec's is (see the comment in portalGeneratorFuel): an unknown
// placeable must not silently acquire a group and report an invented fill
// level. Anything not listed here is omitted rather than bucketed.
//
// Grouping does NOT key on dune.inventories.inventory_type even though it
// almost lines up (4 = storage, 12 = refining/crafting, 3 = fuel-and-module).
// Recycler and Repair Station are inventory_type 3, the same as the oil
// generators the Power tab owns -- keying on the type would file a 25-slot
// Recycler holding the most items of anything outside storage under "fuel".
//
// Display names are this console's own: the game stores no type label. Every
// unnamed placeable's dune.permission_actor.actor_name is literally
// '##' || building_type, and a named one holds whatever the player typed
// ("Ore Storage", "Aluminum Refinery"), which is why the '##%' filter below
// mirrors listStorage's.
//
// Where a building_type disagrees with the player-facing name, the catalog
// patent in runtime/data/admin-items.json wins -- it is the same source the
// console already uses for item names. SpiceSilo_Placeable is the one that
// matters: its patent is "Small Storage Container", and the data agrees, since
// 195 of the 198 item rows across 40 of them in the reference dump were not
// spice. "Spice Silo" is the internal blueprint name (BP_SpiceSiloContainer),
// not a label any player sees.
//
// Every label below was read off the in-game build menu. Two were not
// derivable from the data and would have been guessed wrong:
// GenericContainer_Placeable is "Chest" (20 slots), not the "Medium Storage
// Container" its position in the capacity ladder suggests -- that is a real
// but separate 100-slot building. And the fabricators are nine buildings, not
// five: the plain and Advanced variants coexist.
//
// Every building_type string below was verified against the shipped server
// paks on the production host, where each building ships a
// DA_BLD_<building_type>.uasset. That is what caught
// AdvancedVehicleFabricator_Placeable being singular while its own base
// building, VehiclesFabricator_Placeable, is plural.
//
// The reverse does not hold: that extraction is lossy (SpiceSilo_Placeable,
// SmallOreRefinery_Placeable and Fabricator_Placeable all fail to appear in it
// despite being live on the same server), so a type's absence from the paks is
// not evidence against it. An allowlist entry that never matches is inert,
// while a missing one silently hides a container.
const BASE_INVENTORY_TYPES = {
  storage: {
    name: "Storage",
    buildingTypes: {
      storagecontainer_placeable: "Storage Container",
      mediumstoragecontainer_placeable: "Medium Storage Container",
      developer_storagecontainer_placeable: "Developer Storage Container",
      genericcontainer_placeable: "Chest",
      // Two building types display as the same building. SpiceSilo is the
      // legacy name every live placement still carries (48 of them on the
      // production server, 0 of the other); SmallStorageContainer is the
      // asset name shipped in the paks. Both are listed so a rename in a
      // future patch cannot silently empty the tab.
      spicesilo_placeable: "Small Storage Container",
      smallstoragecontainer_placeable: "Small Storage Container",
      // Game update 1.6.0 (Polar Cap), from the public test client only. Each
      // ships as DA_BLD_C4<Name>_Placeable while its placement-data row drops
      // the C4, and no placed instance has been seen yet, so both spellings
      // are listed. Labels are the patents' in-game names.
      ammocontainer_placeable: "Ammunition Chest",
      c4ammocontainer_placeable: "Ammunition Chest",
      componentscontainer_placeable: "Salvage Locker",
      c4componentscontainer_placeable: "Salvage Locker",
      medicalcontainer_placeable: "Medical Storage Bin",
      c4medicalcontainer_placeable: "Medical Storage Bin",
      orecontainer_placeable: "Mineral Vault",
      c4orecontainer_placeable: "Mineral Vault",
      sandcontainer_placeable: "Sand Silo",
      c4sandcontainer_placeable: "Sand Silo",
      schematiccontainer_placeable: "Schematic Archive",
      c4schematiccontainer_placeable: "Schematic Archive"
    }
  },
  refining: {
    name: "Refining",
    buildingTypes: {
      smallorerefinery_placeable: "Small Ore Refinery",
      mediumorerefinery_placeable: "Medium Ore Refinery",
      largeorerefinery_placeable: "Large Ore Refinery",
      smallchemicalrefinery_placeable: "Small Chemical Refinery",
      mediumchemicalrefinery_placeable: "Medium Chemical Refinery",
      // The base spice refinery builds as plain "Spice Refinery" -- Medium and
      // Large are separate buildables, unlike the size-prefixed ore ones.
      spicerefinery_placeable: "Spice Refinery",
      mediumspicerefinery_placeable: "Medium Spice Refinery",
      largespicerefinery_placeable: "Large Spice Refinery",
      // 1.6.0, both spellings as for the storage entries above.
      icerefinery_placeable: "Ice Refinery",
      c4icerefinery_placeable: "Ice Refinery",
      fastrefinery_placeable: "Rapid Refinery",
      c4fastrefinery_placeable: "Rapid Refinery"
    }
  },
  crafting: {
    name: "Crafting",
    buildingTypes: {
      // Nine fabricators: a starter "Fabricator" plus four specialisations,
      // each of which has a separate Advanced building. Do not take the
      // catalog at face value here -- SurvivalFabricator_Patent is *named*
      // "Advanced Survival Fabricator Patent" while AdvancedSurvivalFabricator_
      // Patent carries that same display name, so one of the two entries is
      // simply wrong. The build menu has both buildings and they are distinct.
      fabricator_placeable: "Fabricator",
      survivalfabricator_placeable: "Survival Fabricator",
      vehiclesfabricator_placeable: "Vehicles Fabricator",
      weaponsfabricator_placeable: "Weapons Fabricator",
      wearablesfabricator_placeable: "Garment Fabricator",
      // Both Advanced_ entries carry a literal underscore after "Advanced"
      // that the other three Advanced fabricators below do not -- confirmed
      // against real placed buildings (kovalt_test.backup), not the pak
      // asset names the no-underscore forms were pulled from (see
      // [[reference_building_type_extraction_from_paks]]: presence in the
      // paks is proof an asset exists, not proof of the exact instantiated
      // building_type string). Getting this wrong silently dropped every
      // Advanced Survival/Vehicles Fabricator out of the Inventory tab's
      // Crafting group entirely, via baseInventory's inner join.
      advanced_survivalfabricator_placeable: "Advanced Survival Fabricator",
      // Also plural "Vehicles", matching the base building below it, not the
      // singular "Vehicle" a prior pak-only read assumed.
      advanced_vehiclesfabricator_placeable: "Advanced Vehicles Fabricator",
      advancedweaponsfabricator_placeable: "Advanced Weapons Fabricator",
      advancedwearablesfabricator_placeable: "Advanced Garment Fabricator",
      // 1.6.0, both spellings as for the storage entries above.
      polarfabricator_placeable: "Polar Fabricator",
      c4polarfabricator_placeable: "Polar Fabricator"
    }
  },
  other: {
    name: "Other",
    buildingTypes: {
      recycler_placeable: "Recycler",
      repairstation_placeable: "Repair Station",
      // The base's own claim structure. Unlike every other entry here it is
      // not a placeable a player builds inside their base -- it *is* the
      // base -- but it carries a real 5-slot dune.inventories row of its own
      // (verified against the kovalt_test.backup dump: 17 totem_placeable
      // and 2 totem_small_placeable rows, each with an inv.actor_id = p.id
      // row, max_item_count 5; base 3438's totem_placeable 3437 held 1 item,
      // qty 83, pulled through this same owner_entity_id join with no
      // special-casing). Names are the catalog patent's, matching every
      // other label in this table: Totem_Small_Patent is "Sub-Fief Console",
      // Totem_Patent is "Advanced Sub-Fief".
      totem_small_placeable: "Sub-Fief Console",
      totem_placeable: "Advanced Sub-Fief"
    }
  }
};

const BASE_INVENTORY_GROUP_ORDER = ["storage", "refining", "crafting", "other"];

const BASE_INVENTORY_TRIPLES = BASE_INVENTORY_GROUP_ORDER.flatMap((group) =>
  Object.entries(BASE_INVENTORY_TYPES[group].buildingTypes).map(
    ([buildingType, typeName]) => [group, buildingType, typeName]));

// Shaped for unnest() so a building_type is never interpolated into the SQL.
function baseInventoryTypeParams() {
  return [
    BASE_INVENTORY_TRIPLES.map(([group]) => group),
    BASE_INVENTORY_TRIPLES.map(([, buildingType]) => buildingType),
    BASE_INVENTORY_TRIPLES.map(([, , typeName]) => typeName)
  ];
}


// Every stored item at a base, rolled up two ways off one query: by item
// template (what does this base hold, and where) and by container (what is in
// this box, and how full is it).
//
// Read-only by design. Item writes have no live-sync path -- no pg_notify
// channel carries them, there are no triggers on dune.items or
// dune.inventories, and the RMQ command bus addresses items by template name
// while every id here is a row id -- so an edit could not reach a running map
// without a relog or a map restart.
export async function baseInventory(db, baseId, { repoRoot = "" } = {}) {
  const target = intParam(baseId, "base id", 1);
  // Every table the query below touches, in the order it reaches them. The
  // LEFT JOINs count too: Postgres resolves a relation at parse time, so a
  // missing permission_actor raises exactly as hard as a missing placeables.
  // permission_actor is the one that matters most here -- listBases probes the
  // first three and actors, so a schema lacking only permission_actor lists
  // bases fine and then fails on this tab alone.
  // Independent probes, so one round-trip rather than seven in series.
  const required = [
    "buildings", "building_instances", "actor_fgl_entities",
    "placeables", "inventories", "permission_actor", "items"
  ];
  const present = await Promise.all(required.map((table) => tableExists(db, table)));
  const missing = required.filter((_, index) => !present[index]);
  // A capability response rather than a throw, matching listBases and the rest
  // of the read paths here: the tab can then say the schema cannot support this
  // instead of rendering a failed request with a retry that can never succeed.
  if (missing.length) {
    return {
      supported: false,
      reason: `Unsupported by detected schema. Missing required table(s): ${missing.map((table) => `dune.${table}`).join(", ")}`,
      baseId: target,
      groups: [],
      containers: [],
      items: [],
      totals: { items: 0, distinct: 0, containers: 0, usedSlots: 0, maxSlots: 0, currentVolume: 0, maxVolume: 0, volumeComplete: false }
    };
  }
  const [groups, buildingTypes, typeNames] = baseInventoryTypeParams();

  // Column-probed the same way baseContainerSlots already probes
  // position_index/quality_level/stats (issue #356, found during PR #349's
  // Layer 3 audit): a schema without max_item_volume/volume_override can
  // still list slots and quantities, it just cannot report volume. Neither
  // column is required by anything above -- degrading to 0 here must not
  // fail the whole tab.
  const inventoryColumns = await columnsFor(db, "inventories");
  const itemColumns = await columnsFor(db, "items");
  const hasMaxItemVolume = inventoryColumns.has("max_item_volume");
  const hasVolumeOverride = itemColumns.has("volume_override");
  const maxItemVolumeSelect = hasMaxItemVolume ? "inv.max_item_volume" : "0::real as max_item_volume";
  const volumeOverrideSelect = hasVolumeOverride ? "i.volume_override" : "0::real as volume_override";

  const result = await db.query(`
    with requested_claims as (
      select distinct b.id, afe.actor_id
      from dune.buildings b
      join dune.building_instances bi on bi.building_id = b.id
      join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
      where b.id = $1
    ), base_entities as (
      select distinct rc.id, claim_afe.entity_id as owner_entity_id
      from requested_claims rc
      join dune.actor_fgl_entities claim_afe on claim_afe.actor_id = rc.actor_id
    ), inventory_types as (
      select * from unnest($2::text[], $3::text[], $4::text[]) as t(group_key, building_type, type_name)
    ), containers as (
      -- max_item_count >= 0 drops the second inventory every refinery and
      -- fabricator carries. Both are inventory_type 12; the capped one holds
      -- the ore and crafting inputs, while the uncapped one (max_item_count
      -- = -1, dune.actor_inventories.component_name_hash 26344419) was empty
      -- on all 44 of them in the reference dump. Keeping it would also mean
      -- dividing a slot bar by a negative capacity.
      select p.id as placeable_id, inv.id as inventory_id,
             it.group_key, it.type_name, inv.max_item_count, ${maxItemVolumeSelect},
             coalesce(max(case when pa.actor_name not like '##%' and pa.actor_name <> 'None'
                          then pa.actor_name end), '') as container_name
      from base_entities be
      join dune.placeables p on p.owner_entity_id = be.owner_entity_id
      join inventory_types it on it.building_type = lower(p.building_type)
      join dune.inventories inv on inv.actor_id = p.id and inv.max_item_count >= 0
      left join dune.permission_actor pa on pa.actor_id = p.id
      where p.is_hologram = false
      group by p.id, inv.id, it.group_key, it.type_name, inv.max_item_count${hasMaxItemVolume ? ", inv.max_item_volume" : ""}
    )
    select c.placeable_id::text as placeable_id,
           c.inventory_id::text as inventory_id,
           c.group_key, c.type_name, c.container_name, c.max_item_count, c.max_item_volume,
           i.template_id, i.stack_size, ${volumeOverrideSelect}
    from containers c
    left join dune.items i on i.inventory_id = c.inventory_id
    order by c.placeable_id, i.template_id`, [target, groups, buildingTypes, typeNames]);

  const itemMetadata = adminItemMetadata();
  const containersById = new Map();
  const itemsByTemplate = new Map();
  const countedInventories = new Set();
  // Side indexes over the arrays being built: a container's entry for a
  // template, and an item's holder for a placeable. Without them each row
  // rescans everything accumulated so far, which is quadratic in the distinct
  // templates a base holds.
  const containerEntries = new Map();
  const itemHolders = new Map();

  for (const row of result.rows) {
    const placeableId = String(row.placeable_id);
    let container = containersById.get(placeableId);
    if (!container) {
      container = {
        placeableId,
        name: row.container_name || "",
        typeName: row.type_name,
        group: row.group_key,
        usedSlots: 0,
        maxSlots: 0,
        currentVolume: 0,
        maxVolume: 0,
        volumeComplete: hasMaxItemVolume && hasVolumeOverride,
        itemCount: 0,
        items: []
      };
      containersById.set(placeableId, container);
    }
    // A placeable can back more than one surviving inventory, so capacity is
    // summed per inventory rather than per row -- every item row repeats it.
    const inventoryId = String(row.inventory_id);
    if (!countedInventories.has(inventoryId)) {
      countedInventories.add(inventoryId);
      container.maxSlots += Math.max(0, Number(row.max_item_count) || 0);
      container.maxVolume += Math.max(0, Number(row.max_item_volume) || 0);
    }

    // The left join emits one all-null item for an empty container.
    const templateId = String(row.template_id || "");
    if (!templateId) continue;
    const quantity = Number(row.stack_size) || 0;
    container.usedSlots += 1;
    container.itemCount += quantity;
    // CORRECTED 2026-08-19: volume_override is the item's PER-UNIT volume
    // (see giveItemToStorage's correction comment) -- the total for this
    // row is volume_override * quantity, matching what the live game
    // engine itself computes for display.
    if (hasMaxItemVolume && hasVolumeOverride) {
      const unitVolume = resolvedItemUnitVolume(templateId, row.volume_override);
      if (unitVolume === null) container.volumeComplete = false;
      else container.currentVolume += unitVolume * quantity;
    }

    const metadata = itemMetadata.get(templateId);
    const name = metadata?.name || templateId;
    let entries = containerEntries.get(placeableId);
    if (!entries) containerEntries.set(placeableId, entries = new Map());
    const existing = entries.get(templateId);
    if (existing) existing.quantity += quantity;
    else {
      const entry = { templateId, name, quantity };
      entries.set(templateId, entry);
      container.items.push(entry);
    }

    let item = itemsByTemplate.get(templateId);
    if (!item) {
      item = {
        templateId,
        name,
        image: itemImagePath(repoRoot, templateId),
        category: metadata?.category || "",
        quantity: 0,
        containerCount: 0,
        containers: []
      };
      itemsByTemplate.set(templateId, item);
    }
    item.quantity += quantity;
    let holders = itemHolders.get(templateId);
    if (!holders) itemHolders.set(templateId, holders = new Map());
    const holder = holders.get(placeableId);
    if (holder) holder.quantity += quantity;
    else {
      const next = {
        placeableId,
        name: container.name,
        typeName: container.typeName,
        group: container.group,
        quantity
      };
      holders.set(placeableId, next);
      item.containers.push(next);
    }
  }

  const byQuantityDesc = (left, right) => right.quantity - left.quantity || left.name.localeCompare(right.name);
  const containers = [...containersById.values()].sort((left, right) =>
    BASE_INVENTORY_GROUP_ORDER.indexOf(left.group) - BASE_INVENTORY_GROUP_ORDER.indexOf(right.group) ||
    right.itemCount - left.itemCount ||
    left.placeableId.localeCompare(right.placeableId));
  for (const container of containers) container.items.sort(byQuantityDesc);

  const items = [...itemsByTemplate.values()].sort(byQuantityDesc);
  for (const item of items) {
    item.containers.sort(byQuantityDesc);
    item.containerCount = item.containers.length;
  }

  return {
    supported: true,
    baseId: target,
    groups: BASE_INVENTORY_GROUP_ORDER.map((group) => {
      const owned = containers.filter((container) => container.group === group);
      return {
        key: group,
        name: BASE_INVENTORY_TYPES[group].name,
        containerCount: owned.length,
        itemCount: owned.reduce((total, container) => total + container.itemCount, 0)
      };
    }),
    containers,
    items,
    totals: {
      items: containers.reduce((total, container) => total + container.itemCount, 0),
      distinct: items.length,
      containers: containers.length,
      usedSlots: containers.reduce((total, container) => total + container.usedSlots, 0),
      maxSlots: containers.reduce((total, container) => total + container.maxSlots, 0),
      currentVolume: containers.reduce((total, container) => total + container.currentVolume, 0),
      maxVolume: containers.reduce((total, container) => total + container.maxVolume, 0),
      volumeComplete: containers.every((container) => container.volumeComplete)
    }
  };
}

// The per-slot view of ONE container, kept off baseInventory deliberately.
// Slots roughly triple that response (238KB -> 656KB on the largest base in the
// reference dump, +176%) and it loads on every base expand and auto-refresh,
// while the contents modal only ever shows a single container. So slots are
// fetched per container, on open.
//
// baseInventory's items[] stays template-merged and is unchanged: it backs the
// "N distinct" label and the search filter, both of which mean distinct
// templates rather than stacks. This is the per-slot truth beside it.
//
// Slots hang off an inventory rather than the container because max_item_count
// is summed across every inventory a placeable backs while position_index is
// scoped to one of them -- two inventories would both have a slot 0.
export async function baseContainerSlots(db, baseId, placeableId) {
  const target = intParam(baseId, "base id", 1);
  const container = intParam(placeableId, "container id", 1);
  // Same relations baseInventory probes, minus permission_actor: this query
  // does not resolve display names, so it must not fail on a schema that lacks
  // that table when baseInventory already reported the container.
  const required = [
    "buildings", "building_instances", "actor_fgl_entities",
    "placeables", "inventories", "items"
  ];
  const present = await Promise.all(required.map((table) => tableExists(db, table)));
  const missing = required.filter((_, index) => !present[index]);
  if (missing.length) {
    return {
      supported: false,
      reason: `Unsupported by detected schema. Missing required table(s): ${missing.map((table) => `dune.${table}`).join(", ")}`,
      baseId: target,
      placeableId: String(container),
      inventories: []
    };
  }

  // Probed rather than assumed: a missing column is a parse-time error, not a
  // null, so selecting position_index against a schema without it would 500 a
  // container that used to open. Slots still come back; only the grid degrades,
  // and the frontend falls back to the list when positionIndex is null.
  const itemColumns = await columnsFor(db, "items");
  const hasPositionIndex = itemColumns.has("position_index");
  const hasStats = itemColumns.has("stats");
  // Same volume probe baseInventory uses (issue #356): a schema without
  // max_item_volume/volume_override still opens the container, it just
  // reports 0/0 volume instead of failing the whole slots view.
  const inventoryColumns = await columnsFor(db, "inventories");
  const hasMaxItemVolume = inventoryColumns.has("max_item_volume");
  const hasVolumeOverride = itemColumns.has("volume_override");
  const maxItemVolumeSelect = hasMaxItemVolume ? "inv.max_item_volume" : "0::real as max_item_volume";
  const volumeOverrideSelect = hasVolumeOverride ? "i.volume_override" : "0::real as volume_override";
  const slotSelect = [
    hasPositionIndex ? "i.position_index" : "null::bigint as position_index",
    itemColumns.has("quality_level") ? "i.quality_level" : "0::bigint as quality_level",
    // Lifted verbatim from INVENTORY_ITEM_SELECT so the two paths cannot
    // disagree about where durability lives.
    hasStats
      ? "coalesce((i.stats->'FItemStackAndDurabilityStats'->1->>'CurrentDurability'), null) as current_durability"
      : "null::text as current_durability",
    hasStats
      ? `coalesce(
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'MaxDurability')::numeric, 0),
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'DecayedMaxDurability')::numeric, 0),
             null
           ) as max_durability`
      : "null::numeric as max_durability",
    // Same jsonb path buildAugmentedItemStats writes on the add side
    // (AppliedAugments[].Name paired positionally with
    // AppliedAugmentQualities) -- read back here rather than duplicated, so
    // the two cannot disagree about where an item's augments live.
    hasStats
      ? "i.stats->'FAugmentedItemStats'->1->'AppliedAugments' as applied_augments"
      : "null::jsonb as applied_augments",
    hasStats
      ? "i.stats->'FAugmentedItemStats'->1->'AppliedAugmentQualities' as applied_augment_qualities"
      : "null::jsonb as applied_augment_qualities"
  ].join(",\n           ");
  const slotOrder = hasPositionIndex ? "i.position_index nulls last, i.id" : "i.id";
  const [groups, buildingTypes, typeNames] = baseInventoryTypeParams();

  // The claim-resolution CTEs are baseInventory's, narrowed to one placeable.
  // The inventory_types join is load-bearing, not tidiness: it is what keeps
  // this off generator fuel and windtrap filters, which the Power tab owns
  // -- both carry max_item_count = 5, so the >= 0 filter admits them same as
  // any storage container, and only the allowlist join excludes them.
  // is_hologram/max_item_count >= 0 are kept for the other reason baseInventory
  // has them: a hologram preview and a refinery's second (uncapped) inventory
  // are not real storage, so both would otherwise double-count or divide by a
  // negative capacity.
  const result = await db.query(`
    with requested_claims as (
      select distinct b.id, afe.actor_id
      from dune.buildings b
      join dune.building_instances bi on bi.building_id = b.id
      join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
      where b.id = $1
    ), base_entities as (
      select distinct rc.id, claim_afe.entity_id as owner_entity_id
      from requested_claims rc
      join dune.actor_fgl_entities claim_afe on claim_afe.actor_id = rc.actor_id
    ), inventory_types as (
      select * from unnest($2::text[], $3::text[], $4::text[]) as t(group_key, building_type, type_name)
    ), containers as (
      select distinct p.id as placeable_id, inv.id as inventory_id,
             it.group_key, it.type_name, inv.max_item_count, ${maxItemVolumeSelect}
      from base_entities be
      join dune.placeables p on p.owner_entity_id = be.owner_entity_id
      join inventory_types it on it.building_type = lower(p.building_type)
      join dune.inventories inv on inv.actor_id = p.id and inv.max_item_count >= 0
      where p.is_hologram = false and p.id = $5
    )
    select c.inventory_id::text as inventory_id,
           c.group_key, c.type_name, c.max_item_count, c.max_item_volume,
           i.id::text as item_id, i.template_id, i.stack_size, ${volumeOverrideSelect},
           ${slotSelect}
    from containers c
    left join dune.items i on i.inventory_id = c.inventory_id
    order by c.inventory_id, ${slotOrder}`, [target, groups, buildingTypes, typeNames, container]);

  if (!result.rows.length) {
    return {
      supported: true,
      found: false,
      reason: "That container was not found at the selected base.",
      baseId: target,
      placeableId: String(container),
      inventories: []
    };
  }

  const itemMetadata = adminItemMetadata();
  const inventoriesById = new Map();
  for (const row of result.rows) {
    const inventoryId = String(row.inventory_id);
    let inventory = inventoriesById.get(inventoryId);
    if (!inventory) {
      inventory = {
        inventoryId,
        maxSlots: Math.max(0, Number(row.max_item_count) || 0),
        usedSlots: 0,
        maxVolume: Math.max(0, Number(row.max_item_volume) || 0),
        currentVolume: 0,
        volumeComplete: hasMaxItemVolume && hasVolumeOverride,
        slots: []
      };
      inventoriesById.set(inventoryId, inventory);
    }
    // The left join emits one all-null item row for an empty inventory, which
    // still needs its entry above so the grid can render empty slots.
    const templateId = String(row.template_id || "");
    if (!templateId) continue;
    inventory.usedSlots += 1;
    // AppliedAugments and AppliedAugmentQualities are parallel arrays (see
    // buildAugmentedItemStats, the write side); an item with none has both as
    // null (missing key) rather than empty arrays, and a corrupt row could
    // have mismatched lengths -- read positionally and simply stop pairing
    // past whichever array is shorter, rather than throwing on a display path.
    const appliedAugments = Array.isArray(row.applied_augments) ? row.applied_augments : [];
    const appliedQualities = Array.isArray(row.applied_augment_qualities) ? row.applied_augment_qualities : [];
    const augments = appliedAugments
      .map((entry, index) => {
        const augmentTemplateId = String(entry?.Name || "");
        if (!augmentTemplateId) return null;
        return {
          templateId: augmentTemplateId,
          name: itemMetadata.get(augmentTemplateId)?.name || augmentTemplateId,
          qualityLevel: Number(appliedQualities[index]) || 0
        };
      })
      .filter((augment) => augment !== null);
    const slotQuantity = Number(row.stack_size) || 0;
    // CORRECTED 2026-08-19: volume_override is the item's PER-UNIT volume
    // (see giveItemToStorage's correction comment), matching baseInventory's
    // own accumulation -- multiplied by quantity here to get this row's
    // total contribution.
    if (hasMaxItemVolume && hasVolumeOverride) {
      const unitVolume = resolvedItemUnitVolume(templateId, row.volume_override);
      if (unitVolume === null) inventory.volumeComplete = false;
      else inventory.currentVolume += unitVolume * slotQuantity;
    }
    inventory.slots.push({
      itemId: String(row.item_id),
      templateId,
      name: itemMetadata.get(templateId)?.name || templateId,
      positionIndex: row.position_index === null || row.position_index === undefined
        ? null
        : Number(row.position_index),
      quantity: slotQuantity,
      qualityLevel: Number(row.quality_level) || 0,
      currentDurability: row.current_durability === null || row.current_durability === undefined
        ? null
        : Number(row.current_durability),
      maxDurability: row.max_durability === null || row.max_durability === undefined
        ? null
        : Number(row.max_durability),
      augments
    });
  }

  const inventories = [...inventoriesById.values()];
  return {
    supported: true,
    found: true,
    baseId: target,
    placeableId: String(container),
    typeName: result.rows[0].type_name,
    group: result.rows[0].group_key,
    maxSlots: inventories.reduce((total, inventory) => total + inventory.maxSlots, 0),
    usedSlots: inventories.reduce((total, inventory) => total + inventory.usedSlots, 0),
    maxVolume: inventories.reduce((total, inventory) => total + inventory.maxVolume, 0),
    currentVolume: inventories.reduce((total, inventory) => total + inventory.currentVolume, 0),
    volumeComplete: inventories.every((inventory) => inventory.volumeComplete),
    inventories
  };
}

// Deletes one stored item, or part of its stack, from a base container.
//
// Ownership is the whole job here. The query re-resolves the base's claim from
// scratch rather than trusting the placeable id the caller sent, and keeps
// baseInventory's inventory_types join plus the is_hologram / max_item_count
// filters: together they prove the item sits in an allowlisted container at the
// requested base, which is what stops this reaching a generator fuel or windtrap
// filter inventory that the Power tab owns. Deliberately NOT the
// giveItemToStorage shape, which only checks that some inventory exists for an
// actor and picks one arbitrarily.
//
// There is no live-sync path for inventory (no pg_notify channel, no triggers
// on dune.items), so the API route refuses this operation unless it can verify
// that the owning map is safely down. This lower layer also restricts deletion
// to plain storage: crafting/refining inventories can have active jobs that
// reference these rows, and deleting an allocated ingredient can corrupt that
// job even while the map is stopped.
export async function deleteBaseContainerItem(db, baseId, placeableId, itemId, { count = null } = {}) {
  await requireCapability(
    await supportsBaseContainerItemDelete(db),
    "Container item delete requires dune.buildings, dune.building_instances, dune.actor_fgl_entities, dune.placeables, dune.inventories, dune.items, and dune.delete_item(bigint)."
  );
  const target = intParam(baseId, "base id", 1);
  const container = intParam(placeableId, "container id", 1);
  const safeItemId = bigintParam(itemId, "item id");
  const requestedCount = count === null || count === undefined ? null : intParam(count, "count", 1);
  const [groups, buildingTypes, typeNames] = baseInventoryTypeParams();

  // Column-probed the same way baseContainerSlots reads them: a missing
  // column is a parse-time error, not a null, so a schema without these would
  // fail a delete that used to work. They exist only to enrich the audit
  // record (below) with what was actually destroyed -- quality and durability
  // in particular, since without them a destroyed pristine legendary logs
  // identically to a broken common of the same template.
  const itemColumns = await columnsFor(db, "items");
  const hasPositionIndex = itemColumns.has("position_index");
  const hasStats = itemColumns.has("stats");
  const stateSelect = [
    hasPositionIndex ? "i.position_index" : "null::bigint as position_index",
    itemColumns.has("quality_level") ? "i.quality_level" : "0::bigint as quality_level",
    hasStats
      ? "coalesce((i.stats->'FItemStackAndDurabilityStats'->1->>'CurrentDurability'), null) as current_durability"
      : "null::text as current_durability",
    hasStats
      ? `coalesce(
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'MaxDurability')::numeric, 0),
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'DecayedMaxDurability')::numeric, 0),
             null
           ) as max_durability`
      : "null::numeric as max_durability"
  ].join(",\n           ");

  return db.transaction(async (tx) => {
    // Same reason mutateBasePermissions and deleteBaseCompletely set it: the
    // shipped procedures reference their tables unqualified and carry no
    // `SET search_path` of their own (pg_proc.proconfig is null for both
    // dune.delete_item and dune.delete_inventory_item), so they resolve only
    // because the console connects as the `dune` role. Against any other role
    // they raise `relation "items" does not exist`, which aborts the
    // transaction before the raw-delete fallback below can run.
    await tx.query("set local search_path to dune, public");

    // for update OF i, inv -- not a bare `for update`. Postgres cannot lock a
    // CTE reference, so naming the real relations is required, not stylistic.
    // Note inv is reached by an inner join through i, so when the item row is
    // already gone neither relation is locked -- the zero-row result falls to
    // the "not found" throw below, which is the intended outcome.
    const found = await tx.query(`
      with requested_claims as (
        select distinct b.id, afe.actor_id
        from dune.buildings b
        join dune.building_instances bi on bi.building_id = b.id
        join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
        where b.id = $1
      ), base_entities as (
        select distinct rc.id, claim_afe.entity_id as owner_entity_id
        from requested_claims rc
        join dune.actor_fgl_entities claim_afe on claim_afe.actor_id = rc.actor_id
      ), inventory_types as (
        select * from unnest($2::text[], $3::text[], $4::text[]) as t(group_key, building_type, type_name)
      ), containers as (
        select distinct p.id as placeable_id, inv.id as inventory_id,
               it.group_key, it.type_name
        from base_entities be
        join dune.placeables p on p.owner_entity_id = be.owner_entity_id
        join inventory_types it on it.building_type = lower(p.building_type)
        join dune.inventories inv on inv.actor_id = p.id and inv.max_item_count >= 0
        where p.is_hologram = false and p.id = $5
      )
      select i.id::text as item_id, i.template_id, i.stack_size, i.inventory_id,
             c.placeable_id::text as placeable_id, c.group_key, c.type_name,
             ${stateSelect}
      from containers c
      join dune.items i on i.inventory_id = c.inventory_id
      join dune.inventories inv on inv.id = i.inventory_id
      where i.id = $6
      for update of i, inv`, [target, groups, buildingTypes, typeNames, container, safeItemId]);

    const item = found.rows[0];
    if (!item) throw new Error("That item was not found in a storage container at the selected base.");
    if (item.group_key !== "storage") {
      throw new Error("Items can only be deleted from Storage containers. Crafting and Refining contents are read-only to protect active jobs.");
    }

    const stackSize = Number(item.stack_size) || 0;
    const inventoryId = item.inventory_id;
    const label = item.template_id || "Item";
    // Captured before the delete, since the row -- and the state that came
    // with it -- is gone once the delete succeeds.
    const destroyedState = {
      positionIndex: item.position_index === null || item.position_index === undefined
        ? null : Number(item.position_index),
      qualityLevel: Number(item.quality_level) || 0,
      currentDurability: item.current_durability === null || item.current_durability === undefined
        ? null : Number(item.current_durability),
      maxDurability: item.max_durability === null || item.max_durability === undefined
        ? null : Number(item.max_durability)
    };

    // An explicit count larger than the stack is refused rather than rounded
    // down to "delete it all". The two are not the same request, and the gap
    // between them is a real race: the caller saw 500, asked for 400, and the
    // stack has since dropped to 300 -- widening that into destroying all 300
    // would remove more than was ever agreed to. Only an omitted count means
    // "the whole slot".
    if (requestedCount !== null && requestedCount > stackSize) {
      throw new Error(`Cannot remove ${requestedCount}: the stack holds ${stackSize}. It may have changed since this view was loaded.`);
    }
    const partial = requestedCount !== null && requestedCount < stackSize;

    if (partial) {
      // Refused rather than widened: silently deleting the whole stack because
      // the schema cannot do a partial removal would destroy more than asked.
      await requireCapability(
        await supportsPartialStackDelete(db),
        "Removing part of a stack requires dune.delete_inventory_item(bigint,bigint)."
      );
      // The shipped procedure returns NULL instead of raising when the count
      // exceeds the stack, so a null result is a failure, not a no-op success.
      const applied = await tx.query(
        "select dune.delete_inventory_item($1::bigint, $2::bigint) as result",
        [safeItemId, requestedCount]
      );
      if (applied.rows[0]?.result === null || applied.rows[0]?.result === undefined) {
        throw new Error("Partial stack removal was rejected by the database. The requested count may exceed the stack.");
      }
      const after = await tx.query("select stack_size from dune.items where id = $1 and inventory_id = $2", [safeItemId, inventoryId]);
      const remaining = after.rows[0] ? Number(after.rows[0].stack_size) || 0 : 0;
      if (remaining !== stackSize - requestedCount) {
        throw new Error("Partial stack removal did not change the stack by the requested amount.");
      }
      return {
        ok: true,
        baseId: target,
        placeableId: item.placeable_id,
        inventoryId: String(inventoryId),
        typeName: item.type_name,
        group: item.group_key,
        partial: true,
        removed: { itemId: item.item_id, templateId: item.template_id, count: requestedCount, remaining, ...destroyedState },
        message: `Removed ${requestedCount} of ${label} from the database, leaving ${remaining}.`
      };
    }

    // Whole slot. Same verify -> raw-delete fallback -> verify shape as
    // deleteInventoryItem: the shipped procedure is preferred for its item
    // tracking log, but the row disappearing is what actually matters.
    await tx.query("select dune.delete_item($1::bigint)", [safeItemId]);
    const stillExists = await tx.query("select exists(select 1 from dune.items where id = $1 and inventory_id = $2) as exists", [safeItemId, inventoryId]);
    if (stillExists.rows[0]?.exists) {
      await tx.query("delete from dune.items where id = $1 and inventory_id = $2", [safeItemId, inventoryId]);
    }
    const deleted = await tx.query("select not exists(select 1 from dune.items where id = $1 and inventory_id = $2) as deleted", [safeItemId, inventoryId]);
    if (!deleted.rows[0]?.deleted) throw new Error("Stored item delete did not remove the item from the database.");

    return {
      ok: true,
      baseId: target,
      placeableId: item.placeable_id,
      inventoryId: String(inventoryId),
      typeName: item.type_name,
      group: item.group_key,
      partial: false,
      removed: { itemId: item.item_id, templateId: item.template_id, count: stackSize, remaining: 0, ...destroyedState },
      message: `${label} was deleted from the database.`
    };
  });
}

// The inverse of deleteBaseContainerItem, and deliberately its neighbour: the
// two share an ownership proof, and keeping them adjacent is what makes a
// drift between the copies visible in a diff.
//
// The parameter surface is giveItemToStorage's verbatim so resolveCatalogItem's
// output drops straight in. What it does NOT take is a slot: placement is
// always max(position_index)+1, and there is no merging into a matching stack,
// so one add is always exactly one new row in one new slot. Both are contracts
// the UI states out loud -- see the placement note in the add panel.
//
// No `set local search_path` here, unlike its sibling above. That line exists
// there because the shipped dune.delete_item/dune.delete_inventory_item carry
// no search_path of their own (pg_proc.proconfig is null for both). This path
// calls no procedure -- it is a plain schema-qualified insert -- so the line
// would be cargo-culted noise. Its absence is meaningful.
export async function addBaseContainerItem(db, baseId, placeableId, {
  itemName = "", itemId = "", templateId = "",
  quantity = 1, quality = 0, augments = [], augmentQuality = 1
} = {}) {
  await requireCapability(
    await supportsBaseContainerItemAdd(db),
    "Container item add requires dune.buildings, dune.building_instances, dune.actor_fgl_entities, dune.placeables, dune.inventories and dune.items with insertable item columns."
  );
  const target = intParam(baseId, "base id", 1);
  const container = intParam(placeableId, "container id", 1);
  const resolvedTemplate = validateTemplateId(templateId || itemId || itemName);
  const requestedQuantity = intParam(quantity, "quantity", 1, 1000000);
  // Per-item stack-limit adherence (issue #430): unlike Give/Fill, this
  // slot-grid path deliberately places exactly one row in one slot, so an
  // oversized quantity is CLAMPED to the game's per-item stack limit rather
  // than split across rows -- see maxStackSizeForTemplate's comment for why
  // the limit must be enforced at all on raw inserts.
  const maxStack = maxStackSizeForTemplate(resolvedTemplate);
  const stackSize = maxStack > 0 ? Math.min(requestedQuantity, maxStack) : requestedQuantity;
  const stackClamped = stackSize < requestedQuantity;
  // 0-5, not giveItemToStorage's 0-1000000. That range is an outlier -- every
  // other path and the entire UI treat grade as 0-5 -- and widening it here
  // would let the console write a grade the game has no meaning for.
  const qualityLevel = normalizeStandaloneAugmentQuality(resolvedTemplate, intParam(quality, "grade", 0, 5));
  const augmentIds = validateAugmentIds(augments);
  const augmentQualityLevel = normalizeAugmentQuality(augmentQuality);
  validateAugmentsForTemplate(resolvedTemplate, augmentIds);
  const [groups, buildingTypes, typeNames] = baseInventoryTypeParams();

  return db.transaction(async (tx) => {
    // Ownership is re-proved from the base id, never trusted from the
    // placeable id the caller sent. The inventory_types join is what keeps
    // this off generator fuel and windtrap filter inventories, which the Power tab
    // owns.
    //
    // for update OF inv -- not a bare `for update`, since Postgres cannot lock
    // a CTE reference. The outer query re-joins dune.inventories purely to
    // have a lockable relation; the copy inside the containers CTE is not one.
    // `select distinct` stays inside the CTE for the same reason: FOR UPDATE is
    // rejected alongside DISTINCT at the locking query level.
    //
    // Taking this lock BEFORE the capacity and position reads below is the
    // whole concurrency argument, not a style choice. See the comment there.
    const found = await tx.query(`
      with requested_claims as (
        select distinct b.id, afe.actor_id
        from dune.buildings b
        join dune.building_instances bi on bi.building_id = b.id
        join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
        where b.id = $1
      ), base_entities as (
        select distinct rc.id, claim_afe.entity_id as owner_entity_id
        from requested_claims rc
        join dune.actor_fgl_entities claim_afe on claim_afe.actor_id = rc.actor_id
      ), inventory_types as (
        select * from unnest($2::text[], $3::text[], $4::text[]) as t(group_key, building_type, type_name)
      ), containers as (
        select distinct p.id as placeable_id, inv.id as inventory_id,
               it.group_key, it.type_name
        from base_entities be
        join dune.placeables p on p.owner_entity_id = be.owner_entity_id
        join inventory_types it on it.building_type = lower(p.building_type)
        join dune.inventories inv on inv.actor_id = p.id and inv.max_item_count >= 0
        where p.is_hologram = false and p.id = $5
      )
      select c.placeable_id::text as placeable_id, c.inventory_id,
             c.group_key, c.type_name,
             coalesce(inv.max_item_count, 0)::int as max_item_count
      from containers c
      join dune.inventories inv on inv.id = c.inventory_id
      order by c.inventory_id
      limit 1
      for update of inv`, [target, groups, buildingTypes, typeNames, container]);

    const containerRow = found.rows[0];
    if (!containerRow) throw new Error("That container was not found at the selected base.");
    if (containerRow.group_key !== "storage") {
      throw new Error("Items can only be added to Storage containers. Crafting and Refining contents are read-only to protect active jobs.");
    }

    // One inventory, resolved deterministically rather than chosen by the
    // caller. A placeable can back more than one surviving inventory, but the
    // only shipped type that does is a refinery, which is off the storage
    // allowlist above -- so `limit 1` cannot silently pick the wrong one here.
    // An optional inventoryId parameter is the extension point if that ever
    // changes; it would need its own membership check against `containers`.
    const inventoryId = containerRow.inventory_id;
    const maxItemCount = Number(containerRow.max_item_count) || 0;

    // count(*) counts ROWS, not summed stack sizes -- correct precisely
    // because this never merges, so one add always consumes exactly one slot.
    // A max_item_count of 0 means uncapped, matching giveItemToStorage and
    // giveItemToPlayer; inventing a third convention for it would be worse
    // than the unreachable edge it leaves open.
    const count = await tx.query("select count(*)::int as count from dune.items where inventory_id = $1", [inventoryId]);
    const currentCount = Number(count.rows[0]?.count || 0);
    if (maxItemCount > 0 && currentCount >= maxItemCount) {
      throw new Error(`This container is full: ${currentCount} of ${maxItemCount} slots are used. Delete an item to make room.`);
    }

    // Safe against a concurrent add despite there being no unique constraint
    // on (inventory_id, position_index): db.transaction issues a bare `begin`,
    // so this runs at READ COMMITTED, where the FOR UPDATE above makes a second
    // adder block until the first commits and then re-evaluate rather than
    // abort. These two reads are separate statements taking fresh snapshots, so
    // the waiter sees the committed insert and computes max+1, not the stale
    // value. The delete's `for update of i, inv` -- specifically the inv -- is
    // what serializes a concurrent delete against this; trimming it there would
    // silently break the guarantee here.
    //
    // Worst case if that reasoning ever fails: layoutSlots routes a duplicate
    // index to the overflow list, which still renders with a working delete.
    // Degraded display, never a lost or unreachable row.
    const position = await tx.query("select coalesce(max(position_index), -1)::int + 1 as position_index from dune.items where inventory_id = $1", [inventoryId]);
    const positionIndex = Number(position.rows[0]?.position_index || 0);

    // No explicit durability, deliberately. buildItemStats already gives
    // clothing and weapons a 100/100 fallback, while ore, spice and salvage get
    // an empty stat block -- which is what real resource rows actually look
    // like. Passing giveItemToPlayer's {current:100,max:100} here would stamp
    // MaxDurability onto a stack of ScrapMetal, inventing state the game never
    // wrote and that the read path would then render as a durability bar.
    const standaloneAugment = isStandaloneAugmentTemplate(resolvedTemplate);
    const rollPayloads = await loadAugmentRollPayloads(
      tx,
      standaloneAugment ? [resolvedTemplate] : augmentIds,
      standaloneAugment ? qualityLevel : augmentQualityLevel,
      { sourceTemplateId: resolvedTemplate }
    );
    const stats = buildItemStats({ templateId: resolvedTemplate, augments: augmentIds, rollPayloads });
    const itemColumns = await columnsFor(tx, "items");
    const insert = itemInsertShape(
      ["inventory_id", "template_id", "stack_size", "quality_level", "position_index", "stats"],
      [inventoryId, resolvedTemplate, stackSize, qualityLevel, positionIndex, JSON.stringify(stats)],
      itemColumns
    );
    const inserted = await tx.query(`
      insert into dune.items (${insert.columns.join(", ")})
      values (${insert.values.map((_, index) => index === 5 ? `$${index + 1}::jsonb` : `$${index + 1}`).join(", ")})
      returning id, template_id, stack_size, quality_level, position_index, inventory_id`, insert.values);
    const row = inserted.rows[0];
    if (!row) throw new Error("Stored item add did not insert the item into the database.");

    const label = resolvedTemplate || "Item";
    return {
      ok: true,
      baseId: target,
      placeableId: containerRow.placeable_id,
      inventoryId: String(inventoryId),
      typeName: containerRow.type_name,
      group: containerRow.group_key,
      // Stringified because dune.items.id is bigint and every other id on this
      // API surface is a decimal string. Reporting the slot after the fact is
      // fine; promising one beforehand is what the UI must not do.
      added: {
        itemId: String(row.id),
        templateId: row.template_id,
        quantity: Number(row.stack_size),
        qualityLevel: Number(row.quality_level),
        positionIndex: Number(row.position_index),
        augments: augmentIds.length > 0 ? augmentIds : undefined
      },
      capacity: { usedSlots: currentCount + 1, maxSlots: maxItemCount },
      requested: requestedQuantity,
      clamped: stackClamped,
      message: `${label} x${stackSize} was added to ${containerRow.type_name} in slot #${positionIndex}.${stackClamped ? ` The requested ${requestedQuantity} exceeded this item's ${maxStack}-per-stack limit, so one full stack was placed.` : ""}`
    };
  });
}

// Resolves and locks the storage-group inventory for one base container,
// the same claim-CTE ownership chain deleteBaseContainerItem uses, shared by
// deleteMultipleBaseContainerItems and deleteAllBaseContainerItems so both
// bulk-delete paths verify ownership identically to the existing single-item
// path rather than trusting the caller's placeableId directly. Must be
// called inside the caller's own transaction (tx), not db, so the FOR
// UPDATE lock and the deletes that follow are atomic with each other.
// docs/console/base-inventory.md explicitly documents that "a placeable can
// back more than one surviving inventory" as a general schema fact, not
// something scoped to Refining/Crafting's known dual-inventory case --
// baseContainerSlots/baseInventory already handle this for the read path by
// summing across every qualifying inventory a placeable has. This function
// intentionally does NOT silently pick one of several qualifying inventories
// the way an earlier version of this function did (no ORDER BY/LIMIT,
// `rows[0]` taken unconditionally -- found and fixed during this PR's own
// Layer 3 audit, both the DBA and QA hats independently caught it): if a
// storage-group placeable is ever found to back more than one qualifying
// inventory, this throws rather than guessing, because deleteAllBaseContainerItems
// silently "succeeding" while leaving real items behind in a second,
// un-selected inventory is worse than a loud failure an operator can report.
// No storage-group building type is currently known to carry more than one
// qualifying inventory (unlike Refining/Crafting's documented
// inventory_type=12 pair) -- see the resolveOwnedStorageContainer test suite
// (db.test.js) for the explicit test constructing this exact 2-inventory
// scenario and asserting it throws rather than picking one. If this is ever
// found to be a real, legitimate case for some storage building type, this
// function needs a real design decision (sum across inventories, like the
// read path does, or require the caller to disambiguate) -- not a silent
// rows[0] pick.
//
// Also returns actor_id/max_item_count/max_item_volume from the locked
// dune.inventories row (added for issue #347 code-review follow-up), so
// giveItemToBaseContainer/fillItemToBaseContainer/
// giveMultipleItemsToBaseContainer can resolve their target inventory
// through this same atomic, ownership-verified, multi-inventory-guarded
// path instead of giveItemToStorage/fillItemToStorage's own actor_id-only
// lookup (`order by id limit 1`, no ownership re-check, no multi-inventory
// guard) -- giveMultipleItemsToStorage used that same shape until it was
// renamed to giveMultipleItemsToBaseContainer as part of this same fix.
// That lookup remains correct and unchanged for the standalone Storage tab
// (giveItemToStorage/fillItemToStorage), which
// operates on an operator-supplied storage id directly and has no
// base+placeable ownership chain to verify in the first place, but it was
// a real ownership-verified-outside-the-lock (TOCTOU) and
// silently-picks-a-row (multi-inventory ambiguity) gap when it was reused,
// via a separate unlocked pre-check, for the Bases-scoped Give/Fill routes.
// actionLabel customizes the group-mismatch error's verb ("deleted from" /
// "given to" / "filled into") since this function is now shared by
// actions with different verbs, not just delete.
async function resolveOwnedStorageContainer(tx, baseId, placeableId, actionLabel = "deleted from") {
  const [groups, buildingTypes, typeNames] = baseInventoryTypeParams();
  // Found during the real-HTTP integration tests added for issue #353: this
  // query 500'd on every real invocation with "FOR UPDATE is not allowed
  // with DISTINCT clause" -- Postgres flatly rejects combining SELECT
  // DISTINCT with FOR UPDATE in the same query, a restriction no mocked
  // test in this file's own db.test.js suite could ever catch, since the
  // fake db's query() never actually parses SQL. Every mutation function
  // that calls resolveOwnedStorageContainer (deleteMultipleBaseContainerItems,
  // deleteAllBaseContainerItems, and -- through baseContainerOwnedStorageId's
  // own baseContainerSlots call in server.js -- give/give-multiple/fill as
  // well, transitively) was broken against a real database from the moment
  // this function was introduced. Fixed by resolving the DISTINCT candidate
  // set in a CTE first, then joining back to the real dune.inventories row
  // to take the lock -- FOR UPDATE only ever applies to that final,
  // non-DISTINCT join, which Postgres allows.
  const found = await tx.query(`
    with requested_claims as (
      select distinct b.id, afe.actor_id
      from dune.buildings b
      join dune.building_instances bi on bi.building_id = b.id
      join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
      where b.id = $1
    ), base_entities as (
      select distinct rc.id, claim_afe.entity_id as owner_entity_id
      from requested_claims rc
      join dune.actor_fgl_entities claim_afe on claim_afe.actor_id = rc.actor_id
    ), inventory_types as (
      select * from unnest($2::text[], $3::text[], $4::text[]) as t(group_key, building_type, type_name)
    ), candidates as (
      select distinct p.id as placeable_id, inv.id as inventory_id,
             it.group_key, it.type_name
      from base_entities be
      join dune.placeables p on p.owner_entity_id = be.owner_entity_id
      join inventory_types it on it.building_type = lower(p.building_type)
      join dune.inventories inv on inv.actor_id = p.id and inv.max_item_count >= 0
      where p.is_hologram = false and p.id = $5
    )
    select c.placeable_id::text as placeable_id, c.inventory_id,
           c.group_key, c.type_name, inv.actor_id,
           coalesce(inv.max_item_count, 0)::int as max_item_count,
           coalesce(inv.max_item_volume, 0)::real as max_item_volume
    from candidates c
    join dune.inventories inv on inv.id = c.inventory_id
    order by c.inventory_id
    for update of inv`, [baseId, groups, buildingTypes, typeNames, placeableId]);

  if (found.rows.length === 0) throw new Error("That container was not found at the selected base.");
  if (found.rows.length > 1) {
    throw new Error(`This container backs ${found.rows.length} separate inventories, which this action does not support yet. Please report this so it can be fixed.`);
  }
  const container = found.rows[0];
  if (container.group_key !== "storage") {
    throw new Error(`Items can only be ${actionLabel} Storage containers. Crafting and Refining contents are read-only to protect active jobs.`);
  }
  return container;
}

// Deletes a specific set of items (whole stacks only -- no partial-stack
// support here, unlike deleteBaseContainerItem's single-item count option)
// from one storage container in a single transaction. Built for the Bases
// -> Inventory "select several items, delete selected" action, so an
// operator does not have to confirm N separate deletions for N items.
//
// Ownership-verified the same way deleteBaseContainerItem is (claim CTE,
// storage-group-only), NOT the removeItemsFromStorage shape below, which
// only checks that some inventory exists for an actor and picks one
// arbitrarily with no group filter -- that shape must never be reused here,
// since it could otherwise reach a Refining/Crafting inventory this
// function is specifically scoped to avoid.

// The same column-probed audit-detail SELECT fragment deleteBaseContainerItem
// builds inline, factored out so deleteMultipleBaseContainerItems and
// deleteAllBaseContainerItems (issue #350) can select the same
// position_index/quality_level/durability fields without duplicating the
// probe logic a third time. A missing column degrades to a null/0 literal
// rather than failing the query, matching every other column-probed read in
// this file.
async function auditDetailSelectFragment(tx) {
  const itemColumns = await columnsFor(tx, "items");
  const hasStats = itemColumns.has("stats");
  return [
    itemColumns.has("position_index") ? "position_index" : "null::bigint as position_index",
    itemColumns.has("quality_level") ? "quality_level" : "0::bigint as quality_level",
    hasStats
      ? "coalesce((stats->'FItemStackAndDurabilityStats'->1->>'CurrentDurability'), null) as current_durability"
      : "null::text as current_durability",
    hasStats
      ? `coalesce(
             nullif((stats->'FItemStackAndDurabilityStats'->1->>'MaxDurability')::numeric, 0),
             nullif((stats->'FItemStackAndDurabilityStats'->1->>'DecayedMaxDurability')::numeric, 0),
             null
           ) as max_durability`
      : "null::numeric as max_durability"
  ].join(",\n           ");
}

// Shared by deleteMultipleBaseContainerItems/deleteAllBaseContainerItems.
// Found during PR #349's own Layer 3 audit (DBA and Security hats,
// independently, issue #352): the original version of both functions did a
// per-item loop of 4 sequential round-trips (select-for-update,
// dune.delete_item call, an exists check, a conditional fallback delete),
// worst case ~800 sequential statements for a 200-item batch, all while
// resolveOwnedStorageContainer's `for update of inv` lock was held for the
// full duration -- blocking any concurrent give/fill/delete against the
// SAME container for that whole window, with no overall transaction
// timeout (ADMIN_DB_STATEMENT_TIMEOUT_MS/ADMIN_DB_QUERY_TIMEOUT_MS bound
// each individual statement, not the cumulative transaction).
//
// dune.delete_item(bigint) is a shipped stored procedure taking exactly one
// id -- it cannot be batched into a single set-based call, so the N calls
// to it are irreducible. Everything AROUND those N calls is now set-based
// instead of per-item: this function takes the rows the CALLER already
// selected-for-update (deleteMultipleBaseContainerItems selects by id list;
// deleteAllBaseContainerItems selects the whole inventory) -- it does not
// re-select or re-lock them itself, and verifies/cleans up every row in one
// pair of set-based statements after the delete_item loop, not one pair per
// row. Round-trips drop from ~4N to ~N+2 for a batch of N items.
async function finishDeletingLockedItems(tx, inventoryId, rows) {
  if (!rows.length) return [];
  const ids = rows.map((row) => row.item_id);

  // dune.delete_item is a per-row shipped procedure -- this loop is the one
  // part of the batch that genuinely cannot be reduced to a single
  // statement. It performs no other DB round-trip; the "did it actually
  // delete" verification below is checked once, for every row together.
  for (const id of ids) {
    await tx.query("select dune.delete_item($1::bigint)", [id]);
  }

  // One set-based check replaces N individual exists() calls: which of the
  // rows dune.delete_item was just asked to remove are still present.
  const stillPresent = await tx.query(
    "select id::text as item_id from dune.items where id = any($1::bigint[]) and inventory_id = $2",
    [ids, inventoryId]
  );
  if (stillPresent.rows.length) {
    // Same raw-delete fallback the single-item delete uses, now applied to
    // every row the procedure left behind in one statement instead of one
    // per row.
    await tx.query(
      "delete from dune.items where id = any($1::bigint[]) and inventory_id = $2",
      [stillPresent.rows.map((row) => row.item_id), inventoryId]
    );
  }

  // Same audit-detail fields deleteBaseContainerItem's own destroyedState
  // captures (issue #350, found during PR #349's Layer 3 audit): without
  // these, a bulk-destroyed pristine legendary logs identically to a
  // bulk-destroyed broken common of the same template. The caller's own
  // SELECT is column-probed the same way baseContainerSlots/
  // deleteBaseContainerItem already are, so a schema missing these columns
  // degrades to null fields rather than failing the whole batch -- this
  // function only ever reads whatever fields the caller's row actually
  // carries, it does not re-query for them.
  return rows.map((row) => ({
    itemId: row.item_id,
    templateId: row.template_id,
    count: Number(row.stack_size) || 0,
    positionIndex: row.position_index === null || row.position_index === undefined ? null : Number(row.position_index),
    qualityLevel: Number(row.quality_level) || 0,
    currentDurability: row.current_durability === null || row.current_durability === undefined ? null : Number(row.current_durability),
    maxDurability: row.max_durability === null || row.max_durability === undefined ? null : Number(row.max_durability)
  }));
}

export async function deleteMultipleBaseContainerItems(db, baseId, placeableId, itemIds) {
  await requireCapability(
    await supportsBaseContainerItemDelete(db),
    "Container item delete requires dune.buildings, dune.building_instances, dune.actor_fgl_entities, dune.placeables, dune.inventories, dune.items, and dune.delete_item(bigint)."
  );
  const target = intParam(baseId, "base id", 1);
  const container = intParam(placeableId, "container id", 1);
  const safeIds = [...new Set((Array.isArray(itemIds) ? itemIds : []).map((id) => bigintParam(id, "item id")))];
  if (!safeIds.length) throw new Error("At least one item ID is required");
  if (safeIds.length > 200) throw new Error("Cannot delete more than 200 items in a single batch");

  return db.transaction(async (tx) => {
    await tx.query("set local search_path to dune, public");
    const resolved = await resolveOwnedStorageContainer(tx, target, container);

    // One set-based select-for-update resolves every id this batch actually
    // owns, replacing the N individual `select ... for update` calls the
    // original version made. An id not found here (already gone, or never
    // belonged to this inventory) is silently excluded -- skipped, not an
    // error, matching this function's existing skip-on-miss behavior.
    const auditDetail = await auditDetailSelectFragment(tx);
    const found = await tx.query(`
      select id::text as item_id, template_id, stack_size, ${auditDetail}
      from dune.items
      where id = any($1::bigint[]) and inventory_id = $2
      for update`, [safeIds, resolved.inventory_id]);

    const removed = await finishDeletingLockedItems(tx, resolved.inventory_id, found.rows);

    return {
      ok: true,
      baseId: target,
      placeableId: resolved.placeable_id,
      inventoryId: String(resolved.inventory_id),
      typeName: resolved.type_name,
      group: resolved.group_key,
      removed,
      message: `${removed.length} of ${safeIds.length} requested item(s) were deleted from the database.`
    };
  });
}

// Deletes every item currently in one storage container. Built for the
// Bases -> Inventory "Delete All" action. Ownership-verified identically to
// deleteMultipleBaseContainerItems/deleteBaseContainerItem -- storage-group
// only, claim-CTE resolved, never the actor_id-only lookup give/fill use.
//
// The item list to delete is read fresh inside the same transaction that
// deletes them (not passed in by the caller), so a "delete all" always
// means everything actually in the container at the moment of the lock,
// not a possibly-stale list the UI fetched moments earlier.
export async function deleteAllBaseContainerItems(db, baseId, placeableId) {
  await requireCapability(
    await supportsBaseContainerItemDelete(db),
    "Container item delete requires dune.buildings, dune.building_instances, dune.actor_fgl_entities, dune.placeables, dune.inventories, dune.items, and dune.delete_item(bigint)."
  );
  const target = intParam(baseId, "base id", 1);
  const container = intParam(placeableId, "container id", 1);

  return db.transaction(async (tx) => {
    await tx.query("set local search_path to dune, public");
    const resolved = await resolveOwnedStorageContainer(tx, target, container);

    const auditDetail = await auditDetailSelectFragment(tx);
    const items = await tx.query(`
      select id::text as item_id, template_id, stack_size, ${auditDetail}
      from dune.items
      where inventory_id = $1
      for update`, [resolved.inventory_id]);

    const removed = await finishDeletingLockedItems(tx, resolved.inventory_id, items.rows);

    return {
      ok: true,
      baseId: target,
      placeableId: resolved.placeable_id,
      inventoryId: String(resolved.inventory_id),
      typeName: resolved.type_name,
      group: resolved.group_key,
      removed,
      message: removed.length > 0
        ? `${removed.length} item(s) were deleted from the database.`
        : "Container was already empty."
    };
  });
}

// Pending water-refill queue. Same reasoning and shape as the generator
// queue above (a live map can overwrite an immediate write, so a refill
// aimed at one is recorded here and applied once that map is confirmed
// down) -- own file, so the two queues can never collide or cross-count.
const PENDING_WATER_REFILL_PATH = "runtime/generated/pending-water-refills.json";

function pendingWaterRefillFile(repoRoot) {
  return resolve(repoRoot || "", PENDING_WATER_REFILL_PATH);
}

export function listQueuedWaterRefills(repoRoot) {
  const file = pendingWaterRefillFile(repoRoot);
  try {
    const parsed = readCachedQueueJson(file);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    return parsed.map(normalizePendingRefill).filter((entry) => {
      if (!entry || seen.has(entry.baseId)) return false;
      seen.add(entry.baseId);
      return true;
    });
  } catch (error) {
    console.warn(`Ignoring unreadable pending water refill queue: ${redact(error?.message || "Unexpected error.")}`);
    return [];
  }
}

function writeQueuedWaterRefills(repoRoot, entries) {
  writeJsonAtomic(pendingWaterRefillFile(repoRoot), entries);
  return entries;
}

export function queueWaterRefill(repoRoot, { baseId, map = "", partitionId = 0, now = () => new Date() } = {}) {
  const entry = normalizePendingRefill({ baseId, map, partitionId, queuedAt: now().toISOString() });
  if (!entry) throw new Error("Invalid base id");
  const others = listQueuedWaterRefills(repoRoot).filter((row) => row.baseId !== entry.baseId);
  if (others.length >= MAX_PENDING_REFILLS) {
    throw new Error(`The pending water refill queue already holds ${MAX_PENDING_REFILLS} bases. Restart the affected maps to apply them first.`);
  }
  writeQueuedWaterRefills(repoRoot, [...others, entry]);
  return entry;
}

export function cancelQueuedWaterRefill(repoRoot, baseId) {
  const target = intParam(baseId, "base id", 1);
  const entries = listQueuedWaterRefills(repoRoot);
  const remaining = entries.filter((entry) => entry.baseId !== target);
  if (remaining.length === entries.length) throw new Error("That base has no queued water refill.");
  writeQueuedWaterRefills(repoRoot, remaining);
  return { ok: true, baseId: target, pending: remaining.length };
}

function reconcileQueuedWaterRefills(repoRoot, outcomes) {
  const next = [];
  for (const entry of listQueuedWaterRefills(repoRoot)) {
    const outcome = outcomes.get(entry.baseId);
    if (!outcome || outcome.queuedAt !== entry.queuedAt) {
      next.push(entry);
      continue;
    }
    if (outcome.keep) next.push({ ...entry, attempts: outcome.attempts, nextRetryAt: outcome.nextRetryAt, lastError: outcome.lastError });
  }
  writeQueuedWaterRefills(repoRoot, next);
  return next;
}

// Applies every queued water refill whose map is currently down and leaves
// the rest queued. Same driver and reasoning as flushGeneratorRefills.
export async function flushWaterRefills(db, repoRoot, { now = Date.now, ignoreRetryBackoff = false, trustedDownPartitionIds } = {}) {
  const pending = listQueuedWaterRefills(repoRoot);
  if (!pending.length) return { flushed: [], pending: 0 };
  const observed = await observeRefillPartitions(db, { now });
  if (!observed) return { flushed: [], pending: pending.length, unsupported: true };

  const flushed = [];
  const outcomes = new Map();
  const timestamp = now();
  for (const entry of pending) {
    const queuedMs = Date.parse(entry.queuedAt);
    if (Number.isFinite(queuedMs) && timestamp - queuedMs >= pendingRefillMaxAgeMs()) {
      const message = `Queued for longer than the ${Math.round(pendingRefillMaxAgeMs() / 3600000)}h limit without being applied.`;
      outcomes.set(entry.baseId, { queuedAt: entry.queuedAt, keep: false });
      flushed.push({ baseId: entry.baseId, map: entry.map, partitionId: entry.partitionId, ok: false, expired: true, dropped: true, error: message });
      continue;
    }
    if (!(await entryWriteSafe(db, observed, entry, now, trustedDownPartitionIds))) continue;
    if (retryBackoffBlocks(entry, timestamp, ignoreRetryBackoff)) continue;
    try {
      const result = await refillBaseWater(db, entry.baseId);
      outcomes.set(entry.baseId, { queuedAt: entry.queuedAt, keep: false });
      flushed.push({
        baseId: entry.baseId,
        map: entry.map,
        partitionId: entry.partitionId,
        ok: true,
        totalAdded: result.totalAdded,
        devices: result.devices
      });
    } catch (error) {
      const message = String(error?.message || "Unexpected error.").slice(0, 300);
      if (refillNoLongerApplicable(message)) {
        outcomes.set(entry.baseId, { queuedAt: entry.queuedAt, keep: false });
        flushed.push({
          baseId: entry.baseId,
          map: entry.map,
          partitionId: entry.partitionId,
          ok: true,
          cleared: true,
          noLongerApplicable: true,
          reason: message
        });
        continue;
      }
      const attempts = isTransientFlushError(message) ? entry.attempts : entry.attempts + 1;
      const dropped = attempts >= MAX_REFILL_FLUSH_ATTEMPTS;
      const nextRetryAt = timestamp + pendingRefillRetryDelayMs();
      outcomes.set(entry.baseId, { queuedAt: entry.queuedAt, keep: !dropped, attempts, nextRetryAt, lastError: message });
      flushed.push({ baseId: entry.baseId, map: entry.map, partitionId: entry.partitionId, ok: false, attempts, dropped, error: message });
    }
  }
  const remaining = outcomes.size ? reconcileQueuedWaterRefills(repoRoot, outcomes) : pending;
  return { flushed, pending: remaining.length };
}

export async function giveItemToPlayer(db, playerId, { itemName = "", itemId = "", templateId = "", quantity = 1, quality = 1, augments = [], augmentQuality = 1, allowOnlinePreAugmented = false }) {
  if (isDirectCustomizationUnlock({ itemId: templateId || itemId || itemName })) throw new Error("Event cosmetics must be unlocked from Customizations.");
  await requireCapability(await supportsPlayerGiveItem(db), "Player give-item requires compatible dune.inventories and dune.items insert columns.");
  const target = intParam(playerId, "player id", 1);
  const resolvedTemplate = validateTemplateId(templateId || itemId || itemName);
  const stackSize = intParam(quantity, "quantity", 1, 1000000);
  const qualityLevel = normalizeStandaloneAugmentQuality(resolvedTemplate, intParam(quality, "grade", 0, 5));
  const augmentIds = validateAugmentIds(augments);
  const augmentQualityLevel = normalizeAugmentQuality(augmentQuality);
  validateAugmentsForTemplate(resolvedTemplate, augmentIds);
  return db.transaction(async (tx) => {
    const itemColumns = await columnsFor(tx, "items");
    const player = await resolvePlayerMutationTarget(tx, target);
    const playerOnline = String(player.onlineStatus || "").toLowerCase() === "online";
    if (augmentIds.length > 0 && !allowOnlinePreAugmented) requireOfflinePlayer(player, "Pre-augmented item grants");
    const inventory = await tx.query(`
      select id, actor_id, coalesce(max_item_count, 0)::int as max_item_count, coalesce(max_item_volume, 0)::int as max_item_volume
      from dune.inventories
      where actor_id = $1 and inventory_type = 0
      order by id
      limit 1
      for update`, [player.actorId]);
    const fallbackInventory = inventory.rows[0] ? inventory : await tx.query(`
      select id, actor_id, coalesce(max_item_count, 0)::int as max_item_count, coalesce(max_item_volume, 0)::int as max_item_volume
      from dune.inventories
      where actor_id = $1
      order by id
      limit 1
      for update`, [player.actorId]);
    if (!fallbackInventory.rows[0]) throw new Error("Player inventory was not found");
    const inv = fallbackInventory.rows[0];
    const count = await tx.query("select count(*)::int as count from dune.items where inventory_id = $1", [inv.id]);
    const currentCount = Number(count.rows[0]?.count || 0);
    if (inv.max_item_count > 0 && currentCount >= inv.max_item_count) throw new Error("Player inventory is full by item slot count");
    // Per-item stack-limit split (issue #430) -- see planStackRows' comment.
    // Player inventories get the same treatment as containers: the game's
    // per-item stack limit applies to a backpack row the same as a storage
    // row. This path keeps its own insert shape (no volume_override --
    // player inventories are not volume-tracked by this function).
    const slotsAvailable = inv.max_item_count > 0 ? inv.max_item_count - currentCount : Infinity;
    const plan = planStackRows(stackSize, maxStackSizeForTemplate(resolvedTemplate), slotsAvailable);
    // In-range position claiming, same H-1 fix as the fill paths -- see
    // createSequentialPositionClaimer's comment.
    const claimPosition = await createStackPositionClaimer(tx, inv.id, inv.max_item_count, "low");
    const standaloneAugment = isStandaloneAugmentTemplate(resolvedTemplate);
    const rollPayloads = await loadAugmentRollPayloads(
      tx,
      standaloneAugment ? [resolvedTemplate] : augmentIds,
      standaloneAugment ? qualityLevel : augmentQualityLevel,
      { sourceTemplateId: resolvedTemplate }
    );
    const slotUnlocks = await ensureAugmentSlotKeystones(tx, player, resolvedTemplate, augmentIds);
    const stats = buildItemStats({ templateId: resolvedTemplate, augments: augmentIds, durability: { current: 100, max: 100 }, rollPayloads });
    const insertedRows = [];
    for (const rowStackSize of plan.stacks) {
      const insert = itemInsertShape(
        ["inventory_id", "template_id", "stack_size", "quality_level", "position_index", "stats"],
        [inv.id, resolvedTemplate, rowStackSize, qualityLevel, claimPosition(), JSON.stringify(stats)],
        itemColumns
      );
      const inserted = await tx.query(`
        insert into dune.items (${insert.columns.join(", ")})
        values (${insert.values.map((_, index) => index === 5 ? `$${index + 1}::jsonb` : `$${index + 1}`).join(", ")})
        returning id, template_id, stack_size, quality_level, position_index, inventory_id`, insert.values);
      insertedRows.push(inserted.rows[0]);
    }
    const augmentNote = augmentIds.length > 0 ? ` with ${augmentIds.length} augment(s) pre-applied` : "";
    // The clamp must be loud in the message itself (L2 audit, Architect
    // H-1): every player-give consumer (care packages, the Players grant
    // route, Discord) reports success from this result, and pre-#430 the
    // full quantity always landed -- a silent partial delivery here would
    // read as a full one everywhere downstream.
    const clampNote = plan.clamped
      ? ` Only ${plan.total} of the requested ${stackSize} could be granted (${plan.clampReason === "stack-rows" ? `${MAX_STACK_ROWS_PER_OPERATION}-stack per-operation limit -- repeat the grant to add more` : "the player's inventory ran out of free item slots"}).`
      : "";
    return {
      ok: true,
      playerId: player.actorId,
      inserted: insertedRows[0],
      insertedStacks: insertedRows,
      stacks: insertedRows.length,
      requested: stackSize,
      given: plan.total,
      clamped: plan.clamped,
      clampReason: plan.clampReason,
      augments: augmentIds.length > 0 ? augmentIds : undefined,
      augmentQuality: augmentIds.length > 0 ? augmentQualityLevel : undefined,
      slotUnlocks,
      requiresRelog: playerOnline,
      message: `${resolvedTemplate} x${plan.total} was added at Grade ${qualityLevel}${augmentNote}.${clampNote}${playerOnline ? " Relog required for item or augments to appear correctly." : " The player will see the database edit on next login."}`
    };
  });
}

export async function repairGear(db, id) {
  await requireCapability(await supportsRepairGear(db), "Repair gear requires dune.items.stats and dune.inventories.inventory_type.");
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    if (String(player.onlineStatus).toLowerCase() === "online") throw new Error("Repair gear requires the player to be offline so live state cannot overwrite the DB change");
    const items = await tx.query(`
      select i.id, i.stats
      from dune.items i
      join dune.inventories inv on inv.id = i.inventory_id
      where inv.actor_id = $1 and inv.inventory_type in (0, 1, 14, 15, 27, 30)
      for update`, [player.actorId]);
    let repaired = 0;
    for (const row of items.rows) {
      const stats = row.stats || {};
      const durability = stats.FItemStackAndDurabilityStats?.[1];
      if (!durability || typeof durability !== "object") continue;
      const target = repairTarget(durability);
      if (!target) continue;
      durability.CurrentDurability = target;
      durability.DecayedDurability = target;
      await tx.query("update dune.items set stats = $1::jsonb where id = $2", [JSON.stringify(stats), row.id]);
      repaired += 1;
    }
    return { ok: true, player, scanned: items.rows.length, repaired };
  });
}

// Vehicle-module rows in current dedicated-server databases commonly omit
// MaxDurability altogether. Prefer a verified game maximum, then a stored
// maximum for the exact module; otherwise infer a conservative cap only when
// at least two modules of that template and grade provide a positive current or
// decayed-cap sample.
// Both repair queries use this CTE so their eligibility and reported counts
// cannot disagree.
const VEHICLE_REPAIR_TEMPLATE_MAXIMA_CTE = `${VEHICLE_MODULE_KNOWN_MAXIMA_SQL}, module_samples as (
  select vm.template_id, ${VEHICLE_MODULE_GRADE_SQL} as grade,
         case
           when (durability->>'CurrentDurability') ~ '^[0-9]+(\\.[0-9]+)?$'
             then (durability->>'CurrentDurability')::numeric
         end as current_durability,
         case
           when (durability->>'DecayedMaxDurability') ~ '^[0-9]+(\\.[0-9]+)?$'
             then (durability->>'DecayedMaxDurability')::numeric
         end as decayed_max_durability,
         case
           when (durability->>'MaxDurability') ~ '^[0-9]+(\\.[0-9]+)?$'
             then nullif((durability->>'MaxDurability')::numeric, 0)
         end as stored_max_durability,
         known.max_durability as known_max_durability
  from dune.vehicle_modules vm
  left join known_template_maxima known on known.template_id=lower(vm.template_id) and ${VEHICLE_MODULE_GRADE_SQL} = 0
  cross join lateral (select vm.stats->'FVehicleModuleDurabilityStats'->1 as durability) d
  where jsonb_typeof(vm.stats->'FVehicleModuleDurabilityStats') = 'array'
    and jsonb_array_length(vm.stats->'FVehicleModuleDurabilityStats') >= 2
    and jsonb_typeof(durability) = 'object'
), template_maxima as (
  select template_id, grade,
         coalesce(
           max(known_max_durability),
           max(stored_max_durability),
           case
             when count(*) filter (
               where coalesce(greatest(current_durability, decayed_max_durability), 0) > 0
             ) >= 2
               then greatest(max(current_durability), max(decayed_max_durability))
           end
         ) as max_durability,
         max(known_max_durability) as known_max_durability
  from module_samples
  group by template_id, grade
)`;

const VEHICLE_REPAIR_MAXIMA_JOIN = `left join template_maxima tm on tm.template_id = vm.template_id and tm.grade = ${VEHICLE_MODULE_GRADE_SQL}`;

const VEHICLE_REPAIR_EFFECTIVE_MAX_SQL = `coalesce(
  tm.known_max_durability,
  case
    when (durability->>'MaxDurability') ~ '^[0-9]+(\\.[0-9]+)?$'
      then nullif((durability->>'MaxDurability')::numeric, 0)
  end,
  tm.max_durability
)`;

function vehicleRepairThreshold(value) {
  const threshold = Number(value);
  if (!Number.isFinite(threshold) || threshold < 1 || threshold > 100) throw new Error("Vehicle repair threshold must be between 1 and 100 percent");
  return { threshold, thresholdRatio: threshold / 100 };
}

// A vehicle remains live in its map server even after its owner logs out. The
// game keeps that module state in memory and can overwrite a direct database
// repair later, so the API must know exactly which running partitions to stop
// before repairVehicleDecay writes. This preflight deliberately uses the same
// maxima and eligibility rules as the write query below.
export async function inspectVehicleDecayRepair(db, id, { thresholdPercent = 50 } = {}) {
  await requireCapability(await supportsRepairVehicleDecay(db), "Repair vehicle decay requires dune.vehicle_modules.stats, dune.vehicle_modules.vehicle_id, and dune.actors.owner_account_id.");
  const { threshold, thresholdRatio } = vehicleRepairThreshold(thresholdPercent);
  const player = await resolvePlayerMutationTarget(db, id);
  if (String(player.onlineStatus).toLowerCase() === "online") throw new Error("Repair vehicle decay requires the player to be offline so live state cannot overwrite the DB change");
  const hasPermissionOwnership = await tableExists(db, "permission_actor_rank");
  const hasWorldPartitions = await tableExists(db, "world_partition");
  const permissionOwnershipClause = hasPermissionOwnership
    ? `or exists (
            select 1 from dune.permission_actor_rank par
            where par.permission_actor_id = vm.vehicle_id
              and par.player_id = $2
              and par.rank = 1
          )`
    : "";
  const ownerValues = hasPermissionOwnership ? [player.accountId, player.controllerId] : [player.accountId];
  const thresholdParam = ownerValues.length + 1;
  const result = await db.query(`
    with ${VEHICLE_REPAIR_TEMPLATE_MAXIMA_CTE}, eligible as (
      select vm.id,
             vm.vehicle_id,
             coalesce(a.map, '') as actor_map,
             coalesce(a.partition_id, 0)::int as partition_id
      from dune.vehicle_modules vm
      join dune.actors a on a.id = vm.vehicle_id
      ${VEHICLE_REPAIR_MAXIMA_JOIN}
      cross join lateral (select vm.stats->'FVehicleModuleDurabilityStats'->1 as durability) d
      where (
          a.owner_account_id = $1
          ${permissionOwnershipClause}
        )
        and vm.stats is not null
        and jsonb_typeof(vm.stats->'FVehicleModuleDurabilityStats') = 'array'
        and jsonb_array_length(vm.stats->'FVehicleModuleDurabilityStats') >= 2
        and jsonb_typeof(durability) = 'object'
        and durability ? 'CurrentDurability'
        and (durability->>'CurrentDurability') ~ '^[0-9]+(\\.[0-9]+)?$'
        and ${VEHICLE_REPAIR_EFFECTIVE_MAX_SQL} > 0
        and (
          (durability->>'CurrentDurability')::numeric < (${VEHICLE_REPAIR_EFFECTIVE_MAX_SQL} * $${thresholdParam})
          or (
            tm.known_max_durability is not null
            and (durability->>'CurrentDurability')::numeric > ${VEHICLE_REPAIR_EFFECTIVE_MAX_SQL}
          )
        )
    )
    select e.partition_id,
           min(e.actor_map) as actor_map,
           ${hasWorldPartitions ? "coalesce(wp.map, '')" : "''::text"} as partition_map,
           ${hasWorldPartitions ? "coalesce(wp.dimension_index, 0)::int" : "0::int"} as dimension_index,
           ${hasWorldPartitions ? `exists (
             select 1 from pg_stat_activity sa
             where sa.application_name = 'DuneSandbox - ' || nullif(wp.server_id, '')
           )` : "false"} as connected,
           count(*)::int as modules,
           count(distinct e.vehicle_id)::int as vehicles
    from eligible e
    ${hasWorldPartitions ? "left join dune.world_partition wp on wp.partition_id = e.partition_id" : ""}
    group by e.partition_id${hasWorldPartitions ? ", wp.map, wp.dimension_index, wp.server_id" : ""}
    order by e.partition_id`, [...ownerValues, thresholdRatio]);
  const targets = result.rows.map((row) => ({
    partitionId: Number(row.partition_id || 0),
    actorMap: String(row.actor_map || ""),
    partitionMap: String(row.partition_map || ""),
    dimensionIndex: Number(row.dimension_index || 0),
    connected: row.connected === true || row.connected === "t",
    modules: Number(row.modules || 0),
    vehicles: Number(row.vehicles || 0)
  }));
  return {
    ok: true,
    player,
    thresholdPercent: threshold,
    eligible: targets.reduce((sum, row) => sum + row.modules, 0),
    eligibleVehicles: targets.reduce((sum, row) => sum + row.vehicles, 0),
    targets,
    restartSupported: hasWorldPartitions
  };
}

export async function repairVehicleDecay(db, id, { thresholdPercent = 50 } = {}) {
  await requireCapability(await supportsRepairVehicleDecay(db), "Repair vehicle decay requires dune.vehicle_modules.stats, dune.vehicle_modules.vehicle_id, and dune.actors.owner_account_id.");
  const { threshold, thresholdRatio } = vehicleRepairThreshold(thresholdPercent);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    if (String(player.onlineStatus).toLowerCase() === "online") throw new Error("Repair vehicle decay requires the player to be offline so live state cannot overwrite the DB change");
    const hasPermissionOwnership = await tableExists(tx, "permission_actor_rank");
    const permissionOwnershipClause = hasPermissionOwnership
      ? `or exists (
              select 1 from dune.permission_actor_rank par
              where par.permission_actor_id = vm.vehicle_id
                and par.player_id = $2
                and par.rank = 1
            )`
      : "";
    const ownerValues = hasPermissionOwnership ? [player.accountId, player.controllerId] : [player.accountId];
    const thresholdParam = ownerValues.length + 1;
    const scanned = await tx.query(`
      with ${VEHICLE_REPAIR_TEMPLATE_MAXIMA_CTE}, owned_modules as (
        select vm.vehicle_id,
               vm.stats->'FVehicleModuleDurabilityStats'->1 as durability,
               coalesce(
                 tm.known_max_durability,
                 case
                   when (vm.stats->'FVehicleModuleDurabilityStats'->1->>'MaxDurability') ~ '^[0-9]+(\\.[0-9]+)?$'
                     then nullif((vm.stats->'FVehicleModuleDurabilityStats'->1->>'MaxDurability')::numeric, 0)
                 end,
                 tm.max_durability
               ) as effective_max
        from dune.vehicle_modules vm
        join dune.actors a on a.id = vm.vehicle_id
        ${VEHICLE_REPAIR_MAXIMA_JOIN}
        where (
            a.owner_account_id = $1
            ${permissionOwnershipClause}
          )
          and vm.stats is not null
          and jsonb_typeof(vm.stats->'FVehicleModuleDurabilityStats') = 'array'
          and jsonb_array_length(vm.stats->'FVehicleModuleDurabilityStats') >= 2
          and jsonb_typeof(vm.stats->'FVehicleModuleDurabilityStats'->1) = 'object'
      )
      select count(*)::int as scanned,
             count(distinct vehicle_id)::int as vehicles,
             count(*) filter (
               where durability ? 'CurrentDurability'
                 and (durability->>'CurrentDurability') ~ '^[0-9]+(\\.[0-9]+)?$'
                 and effective_max > 0
             )::int as comparable,
             count(*) filter (
               where durability ? 'CurrentDurability'
                 and (durability->>'CurrentDurability') ~ '^[0-9]+(\\.[0-9]+)?$'
                 and effective_max is null
             )::int as missing_maximum,
             count(*) filter (
               where not (durability ? 'CurrentDurability')
                  or not coalesce((durability->>'CurrentDurability') ~ '^[0-9]+(\\.[0-9]+)?$', false)
             )::int as missing_current
      from owned_modules`, ownerValues);
    const repaired = await tx.query(`
      with ${VEHICLE_REPAIR_TEMPLATE_MAXIMA_CTE}, eligible as (
        select vm.id,
               vm.vehicle_id,
               ${VEHICLE_REPAIR_EFFECTIVE_MAX_SQL} as max_durability
        from dune.vehicle_modules vm
        join dune.actors a on a.id = vm.vehicle_id
        ${VEHICLE_REPAIR_MAXIMA_JOIN}
        cross join lateral (
          select vm.stats->'FVehicleModuleDurabilityStats'->1 as durability
        ) d
        where (
            a.owner_account_id = $1
            ${permissionOwnershipClause}
          )
          and vm.stats is not null
          and jsonb_typeof(vm.stats->'FVehicleModuleDurabilityStats') = 'array'
          and jsonb_array_length(vm.stats->'FVehicleModuleDurabilityStats') >= 2
          and jsonb_typeof(durability) = 'object'
          and durability ? 'CurrentDurability'
          and (durability->>'CurrentDurability') ~ '^[0-9]+(\\.[0-9]+)?$'
          and ${VEHICLE_REPAIR_EFFECTIVE_MAX_SQL} > 0
          and (
            (durability->>'CurrentDurability')::numeric < (${VEHICLE_REPAIR_EFFECTIVE_MAX_SQL} * $${thresholdParam})
            or (
              tm.known_max_durability is not null
              and (durability->>'CurrentDurability')::numeric > ${VEHICLE_REPAIR_EFFECTIVE_MAX_SQL}
            )
          )
      )
      update dune.vehicle_modules vm
      set stats = case
        when (vm.stats->'FVehicleModuleDurabilityStats'->1->>'DecayedMaxDurability') ~ '^[0-9]+(\\.[0-9]+)?$'
          then jsonb_set(
            jsonb_set(
              vm.stats,
              '{FVehicleModuleDurabilityStats,1,CurrentDurability}',
              to_jsonb(eligible.max_durability)
            ),
            '{FVehicleModuleDurabilityStats,1,DecayedMaxDurability}',
            to_jsonb(eligible.max_durability)
          )
        else jsonb_set(
          vm.stats,
          '{FVehicleModuleDurabilityStats,1,CurrentDurability}',
          to_jsonb(eligible.max_durability)
        )
      end
      from eligible
      where vm.id = eligible.id
      returning vm.id, vm.vehicle_id`, [...ownerValues, thresholdRatio]);
    const repairedVehicles = new Set(repaired.rows.map((row) => String(row.vehicle_id))).size;
    return {
      ok: true,
      player,
      thresholdPercent: threshold,
      scanned: Number(scanned.rows[0]?.scanned || 0),
      vehicles: Number(scanned.rows[0]?.vehicles || 0),
      comparable: Number(scanned.rows[0]?.comparable || 0),
      missingMaximum: Number(scanned.rows[0]?.missing_maximum || 0),
      missingCurrent: Number(scanned.rows[0]?.missing_current || 0),
      repaired: repaired.rows.length,
      repairedVehicles
    };
  });
}

export async function refuelVehicle(db, id, { vehicleId }) {
  await requireCapability(await supportsRefuelVehicle(db), "Refuel vehicle requires dune.actors.owner_account_id, class, and properties JSON.");
  const safeVehicleId = intParam(vehicleId, "vehicle id", 1);
  return db.transaction(async (tx) => {
    const player = await resolvePlayerMutationTarget(tx, id);
    if (String(player.onlineStatus).toLowerCase() === "online") throw new Error("Refuel vehicle requires the player to be offline so live state cannot overwrite the DB change");
    const vehicle = await tx.query(`
      select id, class, owner_account_id, properties
      from dune.actors
      where id = $1
      for update`, [safeVehicleId]);
    const row = vehicle.rows[0];
    if (!row) throw new Error("Vehicle actor was not found");
    if (Number(row.owner_account_id || 0) !== Number(player.accountId || 0)) throw new Error("Vehicle is not owned by the selected player's account");
    const bpClass = String(row.class || "").split(".").pop();
    if (!bpClass) throw new Error("Vehicle class could not be resolved");
    await tx.query(`
      update dune.actors
      set properties = jsonb_set(coalesce(properties, '{}'::jsonb), $1::text[], '1.0'::jsonb, true)
      where id = $2`, [[bpClass, "m_InitialFuel"], safeVehicleId]);
    return { ok: true, player, vehicle: { id: row.id, class: row.class } };
  });
}

async function playerCapabilities(db) {
  return {
    inventory: await tableExists(db, "items") && await tableExists(db, "inventories"),
    currency: await tableExists(db, "player_virtual_currency_balances"),
    factions: await tableExists(db, "player_faction_reputation"),
    specs: await tableExists(db, "specialization_tracks"),
    addCurrency: await supportsCurrencyMutation(db),
    addFactionReputation: await supportsFactionMutation(db),
    assignFaction: await supportsPlayerFactionAssignment(db),
    addIntel: await supportsIntelMutation(db),
    craftingRecipes: await supportsCraftingRecipes(db),
    researchItems: await supportsResearchItems(db),
    inventoryDelete: await supportsInventoryDelete(db),
    inventoryEdit: await supportsInventoryEdit(db),
    repairGear: await supportsRepairGear(db),
    repairVehicleDecay: await supportsRepairVehicleDecay(db),
    refuelVehicle: await supportsRefuelVehicle(db),
    vitals: await supportsPlayerVitals(db),
    progression: await supportsPlayerProgression(db),
    dungeons: await supportsDungeonCompletions(db),
    events: false,
    stats: false,
    history: false
  };
}

async function supportsIntelMutation(db) {
  if (!(await tableExists(db, "actors"))) return false;
  const actorColumns = await columnsFor(db, "actors");
  return actorColumns.has("properties");
}

async function supportsPlayerVitals(db) {
  if (!(await tableExists(db, "actors")) || !(await tableExists(db, "player_state")) ||
      !(await tableExists(db, "actor_fgl_entities")) || !(await tableExists(db, "fgl_entities"))) return false;
  const actorColumns = await columnsFor(db, "actors");
  return actorColumns.has("gas_attributes");
}

async function supportsDungeonCompletions(db) {
  return (await tableExists(db, "dungeon_completion")) && (await tableExists(db, "dungeon_completion_players"));
}

async function supportsPlayerProgression(db) {
  return (await tableExists(db, "player_state")) && (await tableExists(db, "actor_fgl_entities")) && (await tableExists(db, "fgl_entities"));
}

async function supportsCraftingRecipes(db) {
  if (!(await tableExists(db, "actors"))) return false;
  const actorColumns = await columnsFor(db, "actors");
  return actorColumns.has("properties");
}

async function supportsResearchItems(db) {
  if (!(await tableExists(db, "actors"))) return false;
  const actorColumns = await columnsFor(db, "actors");
  return actorColumns.has("properties");
}

async function supportsJourney(db) {
  return await supportsJourneySchema(db, await journeyIdentitySchema(db));
}

async function supportsJourneySchema(db, schema) {
  return Boolean(schema) &&
    await tableExists(db, "player_tags") &&
    await supportsTutorials(db);
}

async function supportsTutorials(db) {
  return await tableExists(db, "tutorials") &&
    await tableExists(db, "tutorial_per_player") &&
    Boolean(await tutorialEntryStateType(db));
}

function journeyGroup(nodeId) {
  const value = String(nodeId || "");
  if (/^DA_(CT|LDR)_/.test(value)) return "contract";
  return "story";
}

function journeyNodeRow(nodeId, category, state, tagMap, allNodeIds, journeyAliases = {}) {
  const nodeState = state.get(nodeId) || {};
  return {
    id: nodeId,
    name: journeyDisplayName(nodeId, journeyAliases),
    rawName: nodeId,
    category,
    depth: journeyDepth(nodeId, allNodeIds),
    parentId: journeyParentId(nodeId, allNodeIds),
    status: nodeState.complete ? "Complete" : nodeState.revealed ? "Revealed" : "Incomplete",
    complete: Boolean(nodeState.complete),
    revealed: Boolean(nodeState.revealed),
    pendingReward: Boolean(nodeState.pendingReward),
    tags: Array.isArray(tagMap?.[nodeId]) ? tagMap[nodeId].length : 0,
    dependency: journeyParentId(nodeId, allNodeIds) || ""
  };
}

function contractNodeRow(nodeId, contractTags, contractAliases, tagState) {
  const tags = Array.isArray(contractTags?.[nodeId]) ? contractTags[nodeId] : [];
  const shortName = Object.entries(contractAliases || {}).find(([, full]) => full === nodeId)?.[0] || nodeId.replace(/^DA_CT_/, "");
  const complete = tags.length > 0 && tags.every((tag) => tagState.has(String(tag)));
  return {
    id: nodeId,
    name: journeyDisplayName(shortName),
    rawName: shortName,
    category: "Contract",
    depth: 0,
    parentId: "",
    status: tags.length ? (complete ? "Complete" : "Incomplete") : "Untracked",
    readOnly: !tags.length,
    complete,
    revealed: false,
    pendingReward: false,
    tags: tags.length,
    dependency: ""
  };
}

function validateJourneyNodeId(value) {
  const nodeId = String(value || "").trim();
  if (!nodeId || nodeId.length > 500 || /[\r\n]/.test(nodeId)) throw new Error("Journey node ID is invalid");
  return nodeId;
}

function catalogStrings(value) {
  return Array.isArray(value) ? [...new Set(value.map((entry) => String(entry || "").trim()).filter(Boolean))] : [];
}

function isContractNode(nodeId, journeyTagsData = {}) {
  return Array.isArray(journeyTagsData?.contract_tags?.[nodeId]);
}

function contractTagsForNode(nodeId, journeyTagsData = {}) {
  const tags = catalogStrings(journeyTagsData?.contract_tags?.[nodeId]);
  if (!tags.length) throw new Error("This contract has no completion tag. Its completion cannot be verified.");
  return tags;
}

async function clearJourneyCooldowns(tx, player, selected, ids) {
  const columns = await columnsFor(tx, "journey_story_node_cooldown");
  const key = firstExistingColumn(columns, ["character_id", "account_id"]);
  if (!key || !columns.has("story_node_id")) return;
  await tx.query(`delete from dune.journey_story_node_cooldown
    where ${quoteIdentifier(key)} = $1 and
      (story_node_id = $2 or starts_with(story_node_id, $2 || '.') or story_node_id = any($3::text[]))`,
  [playerJourneyIdentity(player, key), selected, ids]);
}

async function lockOfflineJourneyPlayer(tx, player) {
  requireOfflinePlayer(player, "Journey changes");
  const status = await tx.query("select online_status::text as online_status from dune.player_state where id = $1 for update", [player.playerStateId]);
  if (!status.rowCount) throw playerNotFoundError();
  requireOfflinePlayer({ ...player, onlineStatus: status.rows[0].online_status }, "Journey changes");
}

async function changeJourneyCard(tx, player, schema, nodeId, completing, tagEvents = []) {
  const column = quoteIdentifier(schema.journeyIdColumn);
  const identity = playerJourneyIdentity(player, schema.journeyIdColumn);
  const rows = await tx.query(`select story_node_id, complete_condition_state, reveal_condition_state, has_pending_reward
    from dune.journey_story_node where ${column} = $1 for update`, [identity]);
  const tags = await tx.query(`select tag from dune.player_tags where ${column} = $1`, [identity]);
  const plan = planJourneyChange(rows.rows, new Set(tags.rows.map(row => row.tag)), nodeId, completing, tagEvents);
  if (plan.changes.length) {
    await tx.query(`insert into dune.journey_story_node
      (${column}, story_node_id, has_pending_reward, complete_condition_state, reveal_condition_state, fail_condition_state, metadata_state, reset_group)
      select $1, change.id, false, change.complete, change.reveal, '{}',
        jsonb_build_object('RandSeed', floor(random() * 2147483648)::integer),
        coalesce((select sibling.reset_group from dune.journey_story_node sibling
          where sibling.${column} = $1 and split_part(sibling.story_node_id, '.', 1) = split_part(change.id, '.', 1)
          order by sibling.story_node_id limit 1), 'Default'::dune.JourneyStoryResetGroup)
      from jsonb_to_recordset($2::jsonb) as change(id text, complete jsonb, reveal jsonb)
      on conflict (${column}, story_node_id) do update set
        complete_condition_state = excluded.complete_condition_state,
        reveal_condition_state = excluded.reveal_condition_state`, [identity, JSON.stringify(plan.changes)]);
  }
  if (!completing) {
    await clearJourneyCooldowns(tx, player, nodeId, plan.clearCooldowns);
    await tx.query(`update dune.journey_story_node set has_pending_reward = false
      where ${column} = $1 and has_pending_reward and story_node_id = any($2::text[])`, [identity, plan.clearCooldowns]);
  }
  await applyDirectJourneyTags(tx, player, plan.remove, "remove", schema.tagIdColumn, identity);
  const { factionBumps } = await applyDirectJourneyTags(tx, player, plan.add, "add", schema.tagIdColumn, identity);
  let recipesGranted = 0;
  let recipesSkippedLocked = 0;
  // The game's lock holds for journey rewards too: a recipe or group the game keeps locked for this character is left out and
  // counted, the rest of the journey change goes ahead (a refusal would roll back tags and states that have nothing to do with it).
  const lockContext = plan.recipes.length ? await journeyResearchLockContext(tx, player.actorId) : null;
  for (const recipe of plan.recipes) {
    if (findResearchLock(["RCP_" + recipe], lockContext)) { recipesSkippedLocked++; continue; }
    const result = await materializeResearchCraftingRecipe(tx, player.actorId, recipe);
    await grantJourneyTechRecipe(tx, player.actorId, "RCP_" + recipe);
    if (result.recipeAdded) recipesGranted++;
  }
  if (plan.recipes.length) {
    const known = await tx.query(`select recipe->'BaseRecipeId'->>'Name' as id
      from dune.actors a cross join lateral jsonb_array_elements(
        a.properties #> '{CraftingRecipesLibraryActorComponent,m_KnownItemRecipes}') recipe
      where a.id = $1`, [player.actorId]);
    const knownIds = new Set(known.rows.map(row => row.id));
    for (const [groupId, required] of Object.entries(journeyTechGroups)) {
      if (required.some(id => plan.recipes.includes(id)) && required.every(id => knownIds.has(id)) && !findResearchLock([groupId], lockContext)) {
        await grantJourneyTechRecipe(tx, player.actorId, groupId);
      }
    }
  }
  return { ok: true, player, nodeId, updatedRows: plan.changes.length, tagsApplied: plan.add.length,
    tagsRemoved: plan.remove.length, recipesGranted, recipesSkippedLocked, factionBumps };
}

// The lock context for the recipes (and the journey groups) a journey change is about to give, read inside its transaction.
async function journeyResearchLockContext(db, actorId) {
  const current = await db.query(`
    select properties->'TechKnowledgePlayerComponent'->'m_TechKnowledge'->'m_TechKnowledgeData' as items
    from dune.actors where id = $1`, [actorId]);
  const items = Array.isArray(current.rows[0]?.items) ? current.rows[0].items : [];
  const groupMembers = researchGroupMemberMap();
  return { items, groupMembers };
}

function contractShortNames(nodeId, journeyTagsData = {}) {
  const aliases = Object.entries(journeyTagsData?.contract_aliases || {})
    .filter(([, fullId]) => fullId === nodeId)
    .map(([shortName]) => shortName);
  return [...new Set([...aliases, nodeId.replace(/^DA_CT_/, "")])];
}

async function applyDirectJourneyTags(db, player, tags, mode, tagColumnName, identityId) {
  if (!tags.length) return { factionBumps: 0, changedTags: [] };
  const tagColumn = quoteIdentifier(tagColumnName);
  if (mode === "remove") {
    const removed = await db.query(`delete from dune.player_tags where ${tagColumn} = $1 and tag = any($2::text[]) returning tag`, [identityId, tags]);
    return { factionBumps: 0, changedTags: removed.rows.map(row => row.tag) };
  }
  const added = await db.query(`
    insert into dune.player_tags (${tagColumn}, tag)
    select $1, incoming.tag from unnest($2::text[]) as incoming(tag)
    where not exists (select 1 from dune.player_tags existing
      where existing.${tagColumn} = $1 and existing.tag = incoming.tag) returning tag`, [identityId, tags]);
  return { ...await applyJourneyFactionBumps(db, player, tags), changedTags: added.rows.map(row => row.tag) };
}

async function applyJourneyFactionBumps(db, player, tags) {
  const bumps = factionTierBumps(tags);
  let factionBumps = 0;
  for (const [name, rep] of bumps.entries()) {
    const factionId = factionIdByName(name);
    if (!factionId) continue;
    const current = await db.query(`select coalesce(reputation_amount, 0) as reputation_amount
      from dune.player_faction_reputation where actor_id = $1 and faction_id = $2`, [player.controllerId, factionId]);
    if (Number(current.rows[0]?.reputation_amount || 0) >= rep) continue;
    await db.query("select dune.set_player_faction_reputation($1::bigint, $2::smallint, $3::integer)", [player.controllerId, factionId, rep]);
    factionBumps += 1;
  }
  if (factionBumps > 0) await syncFactionComponent(db, player.controllerId);
  return { factionBumps };
}

// Journey rewards write the research entry of a recipe (and of a group, see journeyTechGroups). changeJourneyCard checks the
// game lock (researchLock.js) before it calls this, so a reward the game keeps locked for the character is not written.
async function grantJourneyTechRecipe(db, actorId, recipeId) {
  const current = await db.query(`select properties->'TechKnowledgePlayerComponent'->'m_TechKnowledge'->'m_TechKnowledgeData' as items
    from dune.actors where id = $1 for update`, [actorId]);
  if (!current.rows.length) return false;
  const items = Array.isArray(current.rows[0]?.items) ? current.rows[0].items : [];
  let found = false;
  let changed = false;
  const next = items.map((item) => {
    if (item?.ItemKey !== recipeId) return item;
    found = true;
    if (item.UnlockedState === "Purchased" && item.bIsNewEntry === false) return item;
    changed = true;
    return { ...item, bIsNewEntry: false, UnlockedState: "Purchased" };
  });
  if (!found) {
    changed = true;
    next.push({ ItemKey: recipeId, bIsNewEntry: false, UnlockedState: "Purchased" });
  }
  if (changed) {
    await db.query(`update dune.actors set properties = jsonb_set(
      jsonb_set(jsonb_set(coalesce(properties, '{}'::jsonb), '{TechKnowledgePlayerComponent}', coalesce(properties->'TechKnowledgePlayerComponent', '{}'::jsonb), true),
        '{TechKnowledgePlayerComponent,m_TechKnowledge}', coalesce(properties#>'{TechKnowledgePlayerComponent,m_TechKnowledge}', '{}'::jsonb), true),
      '{TechKnowledgePlayerComponent,m_TechKnowledge,m_TechKnowledgeData}', $2::jsonb, true)
      where id = $1`, [actorId, JSON.stringify(next)]);
  }
  return changed;
}

async function mutateContractSkills(db, actorId, skills, mode) {
  let changed = 0;
  for (const skill of skills) {
    const key = `(TagName="${skill}")`;
    const result = mode === "add"
      ? await db.query(`update dune.fgl_entities fe
          set components = jsonb_set(fe.components, array['FLevelComponent','1','ModuleData',$2], '{"SkillPointsSpent":1}'::jsonb, true)
          where fe.entity_id = (select entity_id from dune.actor_fgl_entities where actor_id = $1 and slot_name = 'DuneCharacter')
            and coalesce((fe.components->'FLevelComponent'->1->'ModuleData'->$2->>'SkillPointsSpent')::int, 0) < 1`, [actorId, key])
      : await db.query(`update dune.fgl_entities fe
          set components = jsonb_set(fe.components, array['FLevelComponent','1','ModuleData'], (fe.components->'FLevelComponent'->1->'ModuleData') - $2)
          where fe.entity_id = (select entity_id from dune.actor_fgl_entities where actor_id = $1 and slot_name = 'DuneCharacter')
            and coalesce((fe.components->'FLevelComponent'->1->'ModuleData'->$2->>'SkillPointsSpent')::int, 0) <= 1`, [actorId, key]);
    changed += Number(result.rowCount || 0);
  }
  return changed;
}

async function dismissActiveContracts(db, actorId, shortNames) {
  const result = await db.query(`delete from dune.items i using dune.inventories inv
    where inv.id = i.inventory_id and inv.actor_id = $1 and inv.inventory_type = 29
      and i.template_id = 'ContractItem'
      and i.stats->'FContractItemStats'->1->'ContractName'->>'Name' = any($2::text[])`, [actorId, shortNames]);
  return Number(result.rowCount || 0);
}

async function clearDanglingTrackedContract(db, actorId) {
  const result = await db.query(`update dune.actors a
    set properties = jsonb_set(a.properties, '{ContractsCoordinatorComponent,m_TrackedContractItemUid}', to_jsonb('!!itm#0'::text), true)
    where a.id = $1 and a.properties ? 'ContractsCoordinatorComponent'
      and coalesce(a.properties->'ContractsCoordinatorComponent'->>'m_TrackedContractItemUid', '!!itm#0') <> '!!itm#0'
      and not exists (select 1 from dune.items item
        where ('!!itm#' || item.id::text) = a.properties->'ContractsCoordinatorComponent'->>'m_TrackedContractItemUid')`, [actorId]);
  return Number(result.rowCount || 0) > 0;
}

// The groups that name a member for the lock rule: the tab's group cards and the journey groups (members as research keys).
function researchGroupMemberMap() {
  return researchGroupMembers(Object.fromEntries(Object.entries(journeyTechGroups).map(([group, ids]) => [group, ids.map((recipeId) => `RCP_${recipeId}`)])));
}

// Which of `keys` (exact spelling) appear in some character's TechKnowledge list.
async function scanKnownResearchKeys(db, keys) {
  const result = await db.query(`
    with known_research as (
      select distinct item->>'ItemKey' as item_key
      from dune.actors a
      cross join lateral jsonb_array_elements(coalesce(a.properties->'TechKnowledgePlayerComponent'->'m_TechKnowledge'->'m_TechKnowledgeData', '[]'::jsonb)) item
      where item->>'ItemKey' = any($1::text[])
    )
    select item_key from known_research`, [keys]);
  return new Set(result.rows.map((row) => String(row.item_key || "")).filter(Boolean));
}

// Throws ResearchLockedError when the game keeps any of `keys` locked (see researchLock.js for the rule). `items` is the
// character's stored research list, read by the caller under its own row lock.
function refuseGameLockedResearch(keys, items) {
  const groupMembers = researchGroupMemberMap();
  const lock = findResearchLock(keys, { items, groupMembers });
  if (lock) throw researchLockError(lock);
}

// For a grant that gives a recipe or a building unlock without going through the research writers (the building grant, the
// reward delivery): refuses it when the game keeps the matching research entry locked for the character. Read only.
export async function assertResearchUnlockNotGameLocked(db, id, unlockId) {
  const player = await resolvePlayerMutationTarget(db, id);
  const current = await db.query(`
    select properties->'TechKnowledgePlayerComponent'->'m_TechKnowledge'->'m_TechKnowledgeData' as items
    from dune.actors
    where id = $1 and properties ? 'TechKnowledgePlayerComponent'`, [player.actorId]);
  refuseGameLockedResearch(researchKeysForUnlockId(unlockId), Array.isArray(current.rows[0]?.items) ? current.rows[0].items : []);
}

function linkedResearchUnlock(itemKey) {
  const value = String(itemKey || "");
  if (value.startsWith("BLD_")) {
    const buildingId = value.slice(4);
    let unlockId = buildingId;
    if (!value.endsWith("_Patent")) {
      const metadata = adminItemMetadata().get(buildingId);
      if (String(metadata?.category || "").toLowerCase() !== "buildings") unlockId = `${buildingId}_Patent`;
    }
    return {
      kind: "building",
      id: unlockId,
      pieceId: `${unlockId.replace(/_Patent$/i, "")}_Placeable`
    };
  }
  const recipeId = researchRecipeId(value);
  return recipeId
    ? { kind: "recipe", id: recipeId, pieceId: "" }
    : { kind: "group", id: "", pieceId: "" };
}

async function materializeResearchBuildingUnlock(db, characterId, unlockId, pieceId) {
  if (!characterId) throw new UnsupportedCapabilityError("Player building progression was not found; research was not changed.");
  const columns = await tableExists(db, "building_progression") ? await columnsFor(db, "building_progression") : new Set();
  if (!["character_id", "learned_building_sets", "new_buildable_pieces"].every((column) => columns.has(column))) {
    throw new UnsupportedCapabilityError("Building progression is unavailable in this game database; research was not changed.");
  }
  const current = await db.query(`
    select coalesce(learned_building_sets, '{}'::text[]) as learned_building_sets,
           coalesce(new_buildable_pieces, '{}'::text[]) as new_buildable_pieces
    from dune.building_progression
    where character_id = $1
    for update`, [characterId]);
  if (!current.rows.length) {
    throw new UnsupportedCapabilityError(`Building progression was not found for player state ${characterId}; research was not changed.`);
  }
  const learned = Array.isArray(current.rows[0]?.learned_building_sets) ? current.rows[0].learned_building_sets.map(String) : [];
  const pieces = Array.isArray(current.rows[0]?.new_buildable_pieces) ? current.rows[0].new_buildable_pieces.map(String) : [];
  const addUnlock = !learned.includes(unlockId);
  const addPiece = Boolean(pieceId) && !pieces.includes(pieceId);
  if (addUnlock || addPiece) {
    await db.query(`
      update dune.building_progression
      set learned_building_sets = $2::text[],
          new_buildable_pieces = $3::text[]
      where character_id = $1`, [
      characterId,
      addUnlock ? [...learned, unlockId] : learned,
      addPiece ? [...pieces, pieceId] : pieces
    ]);
  }
  return { progressionUpdated: addUnlock || addPiece, added: addUnlock || addPiece };
}

async function materializeResearchCraftingRecipe(db, actorId, recipeId) {
  const current = await db.query(`
    select properties->'CraftingRecipesLibraryActorComponent'->'m_KnownItemRecipes' as recipes
    from dune.actors
    where id = $1 and properties ? 'CraftingRecipesLibraryActorComponent'
    for update`, [actorId]);
  if (!current.rows.length) {
    throw new UnsupportedCapabilityError(`CraftingRecipesLibraryActorComponent not found for player ${actorId}; research was not changed.`);
  }
  const recipes = Array.isArray(current.rows[0]?.recipes) ? current.rows[0].recipes : [];
  if (recipes.some((recipe) => recipe?.BaseRecipeId?.Name === recipeId)) {
    return { recipeUnlocked: true, recipeAdded: false };
  }
  const nextRecipes = [...recipes, {
    m_Source: "SchematicPickup",
    m_bIsNew: true,
    BaseRecipeId: { Name: recipeId },
    m_QualityLevel: 0,
    m_NumberOfRecipeUses: 0,
    m_bIsLimitedUseRecipe: false
  }];
  await db.query(`
    update dune.actors
    set properties = jsonb_set(properties, '{CraftingRecipesLibraryActorComponent,m_KnownItemRecipes}', $2::jsonb, true)
    where id = $1 and properties ? 'CraftingRecipesLibraryActorComponent'`, [actorId, JSON.stringify(nextRecipes)]);
  return { recipeUnlocked: true, recipeAdded: true };
}

async function supportsCurrencyMutation(db) {
  return Boolean(await currencyStorageMode(db));
}

async function supportsFactionMutation(db) {
  if (!(await tableExists(db, "player_faction_reputation")) || !(await tableExists(db, "actors"))) return false;
  const actorColumns = await columnsFor(db, "actors");
  return actorColumns.has("properties") &&
    await functionExists(db, "dune.set_player_faction_reputation(bigint,smallint,integer)");
}

async function supportsPlayerFactionAssignment(db) {
  return await tableExists(db, "player_faction") &&
    await functionExists(db, "dune.change_player_faction(bigint,smallint,smallint,timestamp without time zone)");
}

async function supportsInventoryDelete(db) {
  return await tableExists(db, "items") &&
    await tableExists(db, "inventories") &&
    await functionExists(db, "dune.delete_item(bigint)");
}

async function supportsInventoryEdit(db) {
  return await tableExists(db, "items") && await tableExists(db, "inventories");
}

// Every relation deleteBaseContainerItem's ownership query names, not just the
// two it writes through. Postgres resolves a relation at parse time, so a
// missing buildings raises exactly as hard as a missing items -- a partial
// probe would report the capability as present and then fail on use.
// dune.delete_inventory_item is probed separately: it is only needed for a
// partial-stack delete, and a schema without it should still allow whole-slot
// deletes rather than losing the feature entirely.
async function supportsBaseContainerItemDelete(db) {
  const required = [
    "buildings", "building_instances", "actor_fgl_entities",
    "placeables", "inventories", "items"
  ];
  const present = await Promise.all(required.map((table) => tableExists(db, table)));
  if (present.some((exists) => !exists)) return false;
  return functionExists(db, "dune.delete_item(bigint)");
}

async function supportsPartialStackDelete(db) {
  return functionExists(db, "dune.delete_inventory_item(bigint,bigint)");
}

// Same six relations as the delete probe above, and for the same reason: the
// add's ownership query names every one of them, and Postgres resolves a
// relation at parse time, so a partial probe reports the capability as present
// and then fails on use.
//
// No functionExists check -- the add invokes no shipped procedure, which is
// also why it needs no search_path. Two column notes worth keeping:
// placeables.is_hologram is probed because the query filters on it (the delete
// probe does not, a small pre-existing gap left alone here), and
// max_item_volume is deliberately absent -- supportsStorageGiveItem probes for
// it but never reads it, and probing a column this path never selects would
// make the capability narrower than the feature.
async function supportsBaseContainerItemAdd(db) {
  const required = [
    "buildings", "building_instances", "actor_fgl_entities",
    "placeables", "inventories", "items"
  ];
  const present = await Promise.all(required.map((table) => tableExists(db, table)));
  if (present.some((exists) => !exists)) return false;
  const placeableColumns = await columnsFor(db, "placeables");
  const inventoryColumns = await columnsFor(db, "inventories");
  const itemColumns = await columnsFor(db, "items");
  return ["id", "owner_entity_id", "building_type", "is_hologram"].every((column) => placeableColumns.has(column)) &&
    ["id", "actor_id", "max_item_count"].every((column) => inventoryColumns.has(column)) &&
    ["inventory_id", "template_id", "stack_size", "quality_level", "position_index", "stats"].every((column) => itemColumns.has(column));
}

async function supportsStorageItemInsert(db) {
  if (!(await tableExists(db, "items")) || !(await tableExists(db, "inventories"))) return false;
  const inventoryColumns = await columnsFor(db, "inventories");
  const itemColumns = await columnsFor(db, "items");
  return ["id", "actor_id", "max_item_count", "max_item_volume"].every((column) => inventoryColumns.has(column)) &&
    ["inventory_id", "template_id", "stack_size", "quality_level", "position_index", "stats"].every((column) => itemColumns.has(column));
}

async function supportsStorageGiveItem(db) {
  if (!(await supportsStorageItemInsert(db))) return false;
  return (await columnsFor(db, "items")).has("volume_override");
}

// Refill writes the same items/inventories shape a storage grant does, plus it
// has to resolve placeables to classify each device.
export async function supportsGeneratorRefill(db) {
  if (!(await tableExists(db, "placeables"))) return false;
  if (!(await supportsStorageItemInsert(db))) return false;
  const placeableColumns = await columnsFor(db, "placeables");
  return ["id", "owner_entity_id", "building_type", "is_hologram"].every((column) => placeableColumns.has(column));
}

async function supportsPlayerGiveItem(db) {
  if (!(await tableExists(db, "items")) || !(await tableExists(db, "inventories"))) return false;
  const inventoryColumns = await columnsFor(db, "inventories");
  const itemColumns = await columnsFor(db, "items");
  return ["id", "actor_id", "inventory_type", "max_item_count", "max_item_volume"].every((column) => inventoryColumns.has(column)) &&
    ["inventory_id", "template_id", "stack_size", "quality_level", "position_index", "stats"].every((column) => itemColumns.has(column));
}

async function supportsStorageFillItem(db) {
  if (!(await tableExists(db, "items")) || !(await tableExists(db, "inventories"))) return false;
  const inventoryColumns = await columnsFor(db, "inventories");
  const itemColumns = await columnsFor(db, "items");
  return ["id", "actor_id", "max_item_count", "max_item_volume"].every((column) => inventoryColumns.has(column)) &&
    ["inventory_id", "template_id", "stack_size", "quality_level", "position_index", "stats", "volume_override"].every((column) => itemColumns.has(column));
}

async function supportsRepairGear(db) {
  if (!(await tableExists(db, "items")) || !(await tableExists(db, "inventories"))) return false;
  const inventoryColumns = await columnsFor(db, "inventories");
  const itemColumns = await columnsFor(db, "items");
  return inventoryColumns.has("inventory_type") && itemColumns.has("stats");
}

async function supportsRepairVehicleDecay(db) {
  if (!(await tableExists(db, "vehicle_modules")) || !(await tableExists(db, "actors"))) return false;
  const moduleColumns = await columnsFor(db, "vehicle_modules");
  const actorColumns = await columnsFor(db, "actors");
  return ["id", "vehicle_id", "stats"].every((column) => moduleColumns.has(column)) &&
    ["id", "owner_account_id"].every((column) => actorColumns.has(column));
}

async function supportsRefuelVehicle(db) {
  if (!(await tableExists(db, "actors"))) return false;
  const actorColumns = await columnsFor(db, "actors");
  return ["id", "class", "owner_account_id", "properties"].every((column) => actorColumns.has(column));
}

async function functionExists(db, signature) {
  const result = await db.query("select to_regprocedure($1) is not null as exists", [signature]);
  return Boolean(result.rows[0]?.exists);
}

async function requireCapability(supported, reason) {
  if (!supported) throw new UnsupportedCapabilityError(reason);
}

function playerNotFoundError() {
  return Object.assign(new Error("Player not found"), { statusCode: 404 });
}

// This is the identity boundary for every player-scoped database operation.
// Actor ids are shared by players, terminals, placeables, vehicles, and many
// other world objects, so an actors row alone must never be treated as proof
// that the caller selected a player.
export async function resolvePlayerTarget(db, id) {
  const actorId = intParam(id, "player id", 1);
  const result = await db.query(`
    select a.id as actor_id,
           coalesce(nullif(ps.account_id, 0), nullif(a.owner_account_id, 0), 0) as account_id,
           coalesce(ps.player_controller_id, 0) as controller_id,
           ps.id as player_state_id,
           coalesce(ps.online_status::text, 'Offline') as online_status
    from dune.actors a
    left join dune.player_state ps on ps.player_pawn_id = a.id
    where a.id = $1
      and a.class ilike '%PlayerCharacter%'
      and ps.id is not null
    limit 1`, [actorId]);
  const row = result.rows[0];
  if (!row) throw playerNotFoundError();
  return {
    actorId: Number(row.actor_id),
    accountId: Number(row.account_id || 0),
    controllerId: Number(row.controller_id || 0),
    playerStateId: Number(row.player_state_id || 0),
    onlineStatus: row.online_status || "Offline"
  };
}

async function resolvePlayerMutationTarget(db, id) {
  return resolvePlayerTarget(db, id);
}

// Short-TTL cache for read-only capability endpoints (factions/progression/intel/vitals) that
// otherwise each independently re-run the same actors/player_state join when the Player Summary
// panel fires them as parallel requests. NOT used for mutation code paths — those must always
// see a fresh onlineStatus for requireOfflinePlayer() to be safe.
export async function resolvePlayerTargetCached(db, id) {
  const key = String(id);
  const cached = playerTargetCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.promise;
  const promise = resolvePlayerMutationTarget(db, id);
  playerTargetCache.set(key, { promise, expiresAt: Date.now() + PLAYER_TARGET_CACHE_TTL_MS });
  promise.catch(() => playerTargetCache.delete(key));
  return promise;
}

export function _resetPlayerTargetCacheForTests() {
  playerTargetCache.clear();
}

function playerOnline(player) {
  return String(player?.onlineStatus || "").toLowerCase() === "online";
}

function requireOfflinePlayer(player, actionName) {
  if (playerOnline(player)) {
    throw new Error(`${actionName} require the player to be offline. Have the player log out fully, wait until their status is Offline, then apply the edit.`);
  }
}

async function currencyStorageMode(db) {
  if (!(await tableExists(db, "player_virtual_currency_balances"))) return null;
  if (await functionExists(db, "dune.adjust_player_virtual_currency_balance(bigint,dune.virtualwallettype,bigint)")) return "enum";
  if (await functionExists(db, "dune.adjust_player_virtual_currency_balance(bigint,smallint,bigint)")) return "smallint";
  return null;
}

async function currencyOptions(db) {
  const mode = await currencyStorageMode(db);
  if (mode === "enum") {
    return [
      { id: 0, key: "Solaris", label: "Solari Credit" },
      { id: 1, key: "HouseCredit", label: "House Credit" }
    ];
  }
  if (mode === "smallint") {
    return [
      { id: 0, key: "Solaris", label: "Solari Credit" },
      { id: 1, key: "Scrip", label: "Scrip" }
    ];
  }
  return [];
}

async function resolveCurrency(db, currencyId) {
  const mode = await currencyStorageMode(db);
  if (!mode) throw new UnsupportedCapabilityError("The game currency adjustment function is unavailable in this schema.");
  const raw = String(currencyId ?? "0").trim().toLowerCase();
  if (mode === "enum") {
    if (!raw || raw === "0" || raw === "solaris") return { id: 0, dbValue: "Solaris", label: "Solari Credit", mode };
    if (raw === "1" || raw === "housecredit" || raw === "house credit") return { id: 1, dbValue: "HouseCredit", label: "House Credit", mode };
    throw new Error("Currency id must be 0 (Solaris) or 1 (House Credit).");
  }
  if (!raw || raw === "0" || raw === "solaris") {
    if (!(await functionExists(db, "dune.get_solaris_id()"))) {
      throw new UnsupportedCapabilityError("Solaris currency requires dune.get_solaris_id() in this schema.");
    }
    const result = await db.query("select dune.get_solaris_id()::int as currency_id");
    return { id: 0, dbValue: intParam(result.rows[0]?.currency_id, "currency id", 0, 32767), label: "Solari Credit", mode };
  }
  const numericId = intParam(raw, "currency id", 0, 32767);
  return { id: numericId, dbValue: numericId, label: numericId === 1 ? "Scrip" : `Currency ${numericId}`, mode };
}

async function syncFactionComponent(db, actorId) {
  const result = await db.query(`
    select faction_id, reputation_amount
    from dune.player_faction_reputation
    where actor_id = $1 and faction_id in (1, 2)`, [actorId]);
  const reps = new Map(result.rows.map((row) => [Number(row.faction_id), Number(row.reputation_amount || 0)]));
  const timestamp = Date.now() / 1000;
  const actor = await db.query(`
    select properties->'FactionPlayerComponent'->'m_FactionDataArray' as faction_data
    from dune.actors
    where id = $1
    for update`, [actorId]);
  const existing = Array.isArray(actor.rows[0]?.faction_data) ? actor.rows[0].faction_data : [];
  const payload = [
    { Faction: { Name: "Atreides" }, timestamp, ReputationAmount: reps.get(1) || 0 },
    { Faction: { Name: "Harkonnen" }, timestamp, ReputationAmount: reps.get(2) || 0 },
    ...existing.filter((entry) => !["Atreides", "Harkonnen"].includes(String(entry?.Faction?.Name || "")))
  ];
  const updated = await db.query(`
    update dune.actors
    set properties = jsonb_set(
      jsonb_set(coalesce(properties, '{}'::jsonb), '{FactionPlayerComponent}', coalesce(properties->'FactionPlayerComponent', '{}'::jsonb), true),
      '{FactionPlayerComponent,m_FactionDataArray}', $1::jsonb, true)
    where id = $2
    returning id`, [JSON.stringify(payload), actorId]);
  if (updated.rowCount === 0) throw new Error(`Faction component actor ${actorId} was not found.`);
  return payload;
}

function factionComponentReputationMap(value) {
  const rows = Array.isArray(value) ? value : [];
  const factionIds = new Map([["Atreides", 1], ["Harkonnen", 2], ["None", 3], ["Smuggler", 4]]);
  const result = new Map();
  for (const row of rows) {
    const factionId = factionIds.get(String(row?.Faction?.Name || ""));
    const reputation = Number(row?.ReputationAmount);
    if (factionId && Number.isFinite(reputation)) result.set(factionId, reputation);
  }
  return result;
}

function mapFilterClause(map, values, alias) {
  const safe = validateMapName(map);
  if (!safe) return "";
  values.push(safe);
  return ` and ${alias}.map = $${values.length}`;
}

function validActorPartitionClause(hasWorldPartition, alias) {
  const partitionId = `coalesce(${alias}.partition_id, 0)`;
  if (!hasWorldPartition) return ` and ${partitionId} > 0`;
  return ` and ${partitionId} > 0 and exists (select 1 from dune.world_partition wp where wp.partition_id = ${alias}.partition_id and nullif(wp.server_id, '') is not null)`;
}

function validatePlayerIdForDb(value) {
  const raw = String(value || "");
  if (/^[A-Za-z0-9_:#.-]{1,128}$/.test(raw)) return raw;
  throw new Error("Invalid player id");
}

async function resolveTeleportPartition(db, playerId, partitionId) {
  const requested = Number(partitionId || 0);
  if (Number.isInteger(requested) && requested > 0) return requested;
  const current = await db.query(`
    select coalesce(a.partition_id, 0) as partition_id
    from dune.accounts ac
    join dune.player_state ps on ps.account_id = ac.id
    join dune.actors a on a.id = ps.player_pawn_id
    where ac."user" = $1
    limit 1`, [playerId]).catch(() => ({ rows: [] }));
  const currentPartition = Number(current.rows[0]?.partition_id || 0);
  if (currentPartition > 0) return currentPartition;
  const fallback = await db.query(`
    select partition_id
    from dune.world_partition
    where coalesce(blocked, false) = false
    order by partition_id
    limit 1`).catch(() => ({ rows: [] }));
  return Number(fallback.rows[0]?.partition_id || 0);
}

async function offlineTeleportPlayerExists(db, playerId) {
  const result = await db.query(`
    select exists (
      select 1
      from dune.accounts ac
      join dune.player_state ps on ps.account_id = ac.id
      join dune.actors a on a.id = ps.player_pawn_id
      where ac."user" = $1
      limit 1
    ) as exists`, [playerId]);
  return Boolean(result.rows[0]?.exists);
}

function normalizeMarker(row) {
  return withLiveMapSector({
    ...row,
    id: Number(row.id),
    partition_id: Number(row.partition_id || 0),
    x: Number(row.x),
    y: Number(row.y),
    z: Number(row.z)
  });
}

function unsupportedMap(feature, requiredTables) {
  return {
    capabilities: { [feature]: false },
    rows: [],
    reason: `Unsupported by detected schema. Missing required table(s): ${requiredTables.join(", ")}`
  };
}

function unsupported(feature, requiredTables) {
  return {
    capabilities: { [feature]: false },
    rows: [],
    reason: `Unsupported by detected schema. Missing required table(s): ${requiredTables.join(", ")}`
  };
}

function emptyAddonOpsHealthPlayers() {
  return {
    total: 0,
    onlineStatus: {},
    lifeState: {},
    characterState: {},
    combinations: []
  };
}

function emptyAddonOpsHealthFarms() {
  return {
    total: 0,
    ready: 0,
    alive: 0,
    connectedPlayers: 0,
    incomingS2SConnections: 0,
    outgoingS2SConnections: 0
  };
}

function addCount(target, key, count) {
  target[String(key || "Unknown")] = (target[String(key || "Unknown")] || 0) + count;
}

export async function addonOpsHealthPlayers(db) {
  if (!(await tableExists(db, "player_state"))) return emptyAddonOpsHealthPlayers();

  const columns = await columnsFor(db, "player_state");
  const required = ["online_status", "life_state", "character_state"];
  if (!required.every((column) => columns.has(column))) return emptyAddonOpsHealthPlayers();

  const result = await db.query(`
    select coalesce(online_status::text, 'Unknown') as online_status,
           coalesce(life_state::text, 'Unknown') as life_state,
           coalesce(character_state::text, 'Unknown') as character_state,
           count(*)::int as players
    from dune.player_state
    group by 1, 2, 3
    order by 1, 2, 3`);

  const out = emptyAddonOpsHealthPlayers();
  for (const row of result.rows || []) {
    const players = Number(row.players || 0);
    const onlineStatus = String(row.online_status || "Unknown");
    const lifeState = String(row.life_state || "Unknown");
    const characterState = String(row.character_state || "Unknown");

    out.total += players;
    addCount(out.onlineStatus, onlineStatus, players);
    addCount(out.lifeState, lifeState, players);
    addCount(out.characterState, characterState, players);
    out.combinations.push({ onlineStatus, lifeState, characterState, players });
  }

  return out;
}

export async function addonOpsHealthFarms(db) {
  if (!(await tableExists(db, "farm_state"))) return emptyAddonOpsHealthFarms();

  const columns = await columnsFor(db, "farm_state");
  const boolCount = (column) => columns.has(column)
    ? `sum(case when coalesce(${quoteIdentifier(column)}, false) then 1 else 0 end)::int`
    : "0::int";
  const intSum = (column) => columns.has(column)
    ? `coalesce(sum(coalesce(${quoteIdentifier(column)}, 0)), 0)::int`
    : "0::int";

  const result = await db.query(`
    select count(*)::int as total,
           ${boolCount("ready")} as ready,
           ${boolCount("alive")} as alive,
           ${intSum("connected_players")} as connected_players,
           ${intSum("incoming_s2s_connections")} as incoming_s2s_connections,
           ${intSum("outgoing_s2s_connections")} as outgoing_s2s_connections
    from dune.farm_state`);

  const row = result.rows?.[0] || {};
  return {
    total: Number(row.total || 0),
    ready: Number(row.ready || 0),
    alive: Number(row.alive || 0),
    connectedPlayers: Number(row.connected_players || 0),
    incomingS2SConnections: Number(row.incoming_s2s_connections || 0),
    outgoingS2SConnections: Number(row.outgoing_s2s_connections || 0)
  };
}

export async function addonOpsHealthSummaryV2(db) {
  const [players, farms] = await Promise.all([
    addonOpsHealthPlayers(db),
    addonOpsHealthFarms(db)
  ]);

  return { players, farms };
}

export async function addonOpsHealthSummary(db) {
  return addonOpsHealthSummaryV2(db);
}

export async function addonOpsActivitySummary(db) {
  const exists = await tableExists(db, "player_state");
  if (!exists) return emptyActivitySummary();

  const columns = await columnsFor(db, "player_state");
  const hasLoginTime = columns.has("last_login_time");
  const hasActivity = columns.has("last_avatar_activity");
  const hasReturning = columns.has("last_returning_player_event_time");
  const hasTransfer = columns.has("transfer_count");

  const now = "now()";
  const constraints = [];

  if (hasActivity) {
    constraints.push(
      `count(*) filter (where last_avatar_activity > ${now} - interval '1 hour')::int as active_last_1h`,
      `count(*) filter (where last_avatar_activity > ${now} - interval '24 hours')::int as active_last_24h`,
      `count(*) filter (where last_avatar_activity > ${now} - interval '7 days')::int as active_last_7d`,
      `count(*) filter (where last_avatar_activity < ${now} - interval '30 days')::int as inactive_players`
    );
  } else {
    constraints.push("0::int as active_last_1h", "0::int as active_last_24h", "0::int as active_last_7d", "0::int as inactive_players");
  }

  if (hasReturning) {
    constraints.push(`count(*) filter (where last_returning_player_event_time > ${now} - interval '7 days')::int as returning_players`);
  } else {
    constraints.push("0::int as returning_players");
  }

  if (hasTransfer) {
    constraints.push("count(*) filter (where transfer_count = 0)::int as new_players");
  } else if (hasLoginTime) {
    constraints.push(`count(*) filter (where last_login_time > ${now} - interval '7 days')::int as new_players`);
  } else {
    constraints.push("0::int as new_players");
  }

  const result = await db.query(`
    select count(*)::int as total_players,
           count(*) filter (where online_status = 'Online')::int as online_players,
           count(*) filter (where life_state::text <> 'Alive')::int as players_dead,
           ${constraints.join(",\n           ")}
    from dune.player_state`);

  const r = result.rows?.[0] || {};

  let guildActivity = [];
  try {
    const guildsExist = await tableExists(db, "guilds");
    const membersExist = await tableExists(db, "guild_members");
    if (guildsExist && membersExist) {
      const memberCols = await columnsFor(db, "guild_members");
      const guildCols = await columnsFor(db, "guilds");
      const playerCol = firstExistingColumn(memberCols, ["player_id", "player_controller_id", "account_id"]);
      const memberGuildCol = firstExistingColumn(memberCols, ["guild_id", "id"]);
      const guildIdCol = firstExistingColumn(guildCols, ["guild_id", "id"]);
      const guildNameCol = firstExistingColumn(guildCols, ["guild_name", "name", "display_name"]);
      if (playerCol && memberGuildCol && guildIdCol && guildNameCol) {
        const guildResult = await db.query(`
          select coalesce(g.${quoteIdentifier(guildNameCol)}, 'Unknown') as guild,
                 count(gm.*)::int as members,
                 count(ps.*) filter (where ps.online_status = 'Online')::int as online
          from dune.guilds g
          left join dune.guild_members gm on gm.${quoteIdentifier(memberGuildCol)} = g.${quoteIdentifier(guildIdCol)}
          left join dune.player_state ps on ps.player_controller_id::text = gm.${quoteIdentifier(playerCol)}::text
          group by g.${quoteIdentifier(guildNameCol)}
          order by members desc
          limit 20`);
        guildActivity = guildResult.rows || [];
      }
    }
  } catch { }

  let factionActivity = [];
  try {
    const factionExists = await tableExists(db, "player_faction");
    if (factionExists) {
      const factionCols = await columnsFor(db, "player_faction");
      const factionsExist = await tableExists(db, "factions");
      const actorCol = firstExistingColumn(factionCols, ["actor_id", "player_id", "player_controller_id"]);
      const factionIdCol = firstExistingColumn(factionCols, ["faction_id", "faction"]);
      if (actorCol && factionIdCol) {
        const factionResult = await db.query(`
          select coalesce(f.name, pf.${quoteIdentifier(factionIdCol)}::text, 'Unknown') as faction,
                 count(*)::int as members,
                 count(*) filter (where ps.online_status = 'Online')::int as online
          from dune.player_faction pf
          join dune.player_state ps on ps.player_pawn_id::text = pf.${quoteIdentifier(actorCol)}::text
          ${factionsExist ? "left join dune.factions f on f.id::text = pf." + quoteIdentifier(factionIdCol) + "::text" : ""}
          group by f.name, pf.${quoteIdentifier(factionIdCol)}
          order by members desc
          limit 20`);
        factionActivity = factionResult.rows || [];
      }
    }
  } catch { }

  let mapActivity = [];
  try {
    const mapsExist = await tableExists(db, "map_names");
    const playerMapTable = await tableExists(db, "overmap_players");
    if (mapsExist) {
      const mapCols = await columnsFor(db, "map_names");
      const mapIdCol = firstExistingColumn(mapCols, ["map_name_id", "id"]);
      const mapNameCol = firstExistingColumn(mapCols, ["map_name", "name"]);
      if (mapIdCol && mapNameCol) {
        const mapResult = await db.query(`
          select coalesce(mn.${quoteIdentifier(mapNameCol)}, 'Unknown') as map,
                 ${playerMapTable
                    ? `count(op.*)::int as actors,
                       count(op.*) filter (where op.is_online)::int as online
                       from dune.map_names mn
                       left join dune.overmap_players op on op.map_name_id = mn.${quoteIdentifier(mapIdCol)}
                       group by mn.${quoteIdentifier(mapNameCol)}`
                    : `0::int as actors, 0::int as online
                       from dune.map_names mn
                       group by mn.${quoteIdentifier(mapNameCol)}`}
          order by actors desc
          limit 20`);
        mapActivity = mapResult.rows || [];
      }
    }
  } catch { }

  return {
    totalPlayers: Number(r.total_players || 0),
    onlinePlayers: Number(r.online_players || 0),
    activeLast1h: r.active_last_1h != null ? Number(r.active_last_1h) : null,
    activeLast24h: r.active_last_24h != null ? Number(r.active_last_24h) : null,
    activeLast7d: r.active_last_7d != null ? Number(r.active_last_7d) : null,
    inactivePlayers: r.inactive_players != null ? Number(r.inactive_players) : null,
    returningPlayers: r.returning_players != null ? Number(r.returning_players) : null,
    newPlayers: r.new_players != null ? Number(r.new_players) : null,
    playersDead: Number(r.players_dead || 0),
    guildActivity,
    factionActivity,
    mapActivity
  };
}

function emptyActivitySummary() {
  return {
    totalPlayers: 0, onlinePlayers: 0,
    activeLast1h: 0, activeLast24h: 0, activeLast7d: 0,
    inactivePlayers: 0, returningPlayers: 0, newPlayers: 0,
    playersDead: 0,
    guildActivity: [], factionActivity: [], mapActivity: []
  };
}

// Display-map-name -> server-partition-map-name alias, for joining spice
// data (dune.resourcefield_state/spicefield_types, keyed by the in-game
// display map name e.g. "HaggaBasin"/"DeepDesert") to partition/combat-state
// data (dune.world_partition, keyed by the server-instance map name e.g.
// "Survival_1"/"DeepDesert_1"). This is the SAME real, already-used
// alias table server.js's mapChatServerMaps() defines — duplicated here
// (not imported) only because server.js imports duneDb.js, not the
// reverse, and importing server.js from here would be circular. Keep
// these two lists in sync if either display map ever gets a different
// underlying partition map name.
const SPICE_MAP_PARTITION_ALIAS = {
  HaggaBasin: "Survival_1",
  DeepDesert: "DeepDesert_1"
};

// Which spice field sizes each map supports by design, independent of
// which sizes happen to have a live spicefield_types row on any given
// server (a size can be a real, supported category for a map even if
// zero fields of that size are currently spawned anywhere). Hagga Basin
// currently only spawns Small fields in this game version — verified
// directly against a live, populated deployment (no Medium/Large
// spicefield_types rows exist for HaggaBasin on any known real server).
// Deep Desert supports all three sizes. If a future game update adds
// Medium/Large to Hagga Basin, or a new size to either map, this table
// must be updated to match — it is intentionally not auto-derived from
// whatever a single server's spicefield_types rows happen to contain,
// so a quiet/freshly-reset server doesn't misreport its own map as
// supporting fewer sizes than it actually does.
const SUPPORTED_SIZES_BY_DISPLAY_MAP = {
  DeepDesert: ["Small", "Medium", "Large"],
  HaggaBasin: ["Small"]
};

// addonOpsResourcesSummary: Deep Desert / Hagga Basin spice-field summary
// for the OPS observability addon's Spice Melange tab, separated by map
// and by instance/sietch (dune.world_partition row, keyed by
// dimension_index), each annotated with its real, config-resolved PvP/PvE
// state (services/mapCombatState.js — never inferred from dimension_index,
// labels, or lifecycle mode).
//
// Verified live against a real deployment before writing this: confirmed
// resourcefield_state has real per-field value_remaining but NO size-tier
// label; spicefield_types has real per-size active-field counts but NO
// remaining-spice column; there is no shared join key between them (no
// common field-instance id) and no evidence of a fixed value-per-size
// relationship (all live fields observed had identical value_remaining
// regardless of size, and no static per-size capacity/value config exists
// anywhere in the schema). Given that, per-size "active fields" is real
// and reported; per-size "remaining spice" has no real source and is
// reported as null, never estimated or apportioned from the map-level
// total by ratio -- that would be exactly the fabrication anti-pattern
// this whole effort exists to eliminate. The map/dimension-level total
// remaining spice IS real (summed directly from resourcefield_state) and
// is reported at the instance and summary level.
export async function addonOpsResourcesSummary(db, config) {
  if (!(await tableExists(db, "resourcefield_state"))) return emptyResourcesSummary();

  // Load sietch display-name overrides (operator-set via "Save Sietch Settings")
  const deepDesert = await resourcesSectionForDisplayMap(db, config, "DeepDesert");
  const haggaBasin = await resourcesSectionForDisplayMap(db, config, "HaggaBasin");

  return { deepDesert, haggaBasin };
}

function sietchDisplayName(partitionId, databaseLabel, displayMap, dimensionIndex, repoRoot) {
  // Prefer the operator-set display_name from sietch-config.json.
  // sietch-config stores under the actual map key (e.g. "Survival_1"),
  // not the display map name (e.g. "HaggaBasin").
  const partitionMap = SPICE_MAP_PARTITION_ALIAS[displayMap];
  if (repoRoot && partitionMap) {
    try {
      const cfgPath = resolve(repoRoot, "runtime/generated/sietch-config.json");
      if (existsSync(cfgPath)) {
        const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
        if (cfg && cfg.maps) {
          const mapCfg = cfg.maps[partitionMap];
          if (mapCfg) {
            const dimCfg = mapCfg.dimensions && mapCfg.dimensions[String(dimensionIndex)];
            if (dimCfg && dimCfg.display_name) return dimCfg.display_name;
            if (mapCfg.display_name && String(mapCfg.partition_id) === String(partitionId)) return mapCfg.display_name;
          }
        }
      }
    } catch { /* file missing or malformed — fall through to label */ }
  }

  // Fall back to the database_label with "Sietch " prefix for Survival_1
  const label = (databaseLabel || "").trim();
  if (label) {
    if (partitionMap === "Survival_1" && !label.toLowerCase().startsWith("sietch ")) {
      return `Sietch ${label}`;
    }
    return label;
  }

  return `${displayMap} ${dimensionIndex}`;
}

// Builds one map's (Deep Desert's or Hagga Basin's) full section: real
// per-instance/sietch rows (each with real PvP/PvE state, real per-size
// active-field counts, and real total remaining spice), plus a summary
// aggregated ONLY from the instances actually returned -- never from
// hidden, filtered, or historical records, per the addon's own
// requirements.
async function resourcesSectionForDisplayMap(db, config, displayMap) {
  const partitionMap = SPICE_MAP_PARTITION_ALIAS[displayMap];
  const emptySection = {
    summary: emptyResourcesSectionSummary(),
    instances: []
  };
  if (!partitionMap) return emptySection;

  // Real per-instance/dimension identity + runtime status, from the same
  // query the Console's own map-combat-state route already uses
  // (server.js's mapCombatStateRoute -> mapCombatPartitionRows). A
  // successful, empty result here (no world_partition rows for this map)
  // is a normal, valid "no instances currently provisioned" state --
  // e.g. Deep Desert with nothing spawned -- never treated as an error.
  const partitionResult = await mapCombatPartitionRows(db, partitionMap);
  if (partitionResult.capabilities?.combatState === false || !partitionResult.rows.length) {
    return emptySection;
  }

  const partitionRows = partitionResult.rows.map((row) => ({
    partitionId: row.partition_id,
    dimensionIndex: row.dimension_index,
    databaseLabel: row.database_label || null,
    serverId: row.server_id || "",
    ready: Boolean(row.ready),
    alive: Boolean(row.alive),
    blocked: Boolean(row.blocked)
  }));

  // Real, config-resolved PvP/PvE per instance -- never inferred from
  // dimension_index, label, or lifecycle. Resolver failures degrade to
  // "UNKNOWN" per-partition (see mapCombatState.js's own error handling)
  // rather than throwing and losing the whole section.
  let combatState;
  try {
    combatState = await resolveMapCombatState(config, partitionMap, partitionRows);
  } catch {
    combatState = { map: partitionMap, mapState: "UNKNOWN", partitions: partitionRows.map((p) => ({ ...p, configuredState: "UNKNOWN" })) };
  }
  const combatStateByDimension = new Map(combatState.partitions.map((p) => [Number(p.dimensionIndex), p]));

  // resourcefield_state.field_kind_id is gone on updated servers (dropped
  // in the same game update that reshaped dune.markers -- see issue #963);
  // columnsFor probes for it so this still works unmodified against an
  // older, not-yet-updated schema that still has it. See
  // liveMapSpiceFieldRows's own comment for why "value_remaining <> 60000"
  // is the correct spice complement once the column is gone.
  const hasKindColumn = (await columnsFor(db, "resourcefield_state")).has("field_kind_id");
  const spiceFilter = hasKindColumn ? "field_kind_id = 1" : "value_remaining <> 60000";

  // Real per-dimension field totals (count + summed remaining spice) --
  // ground truth, counted directly from live field rows, not a
  // separately-maintained counter.
  const totalsResult = await db.query(`
    select dimension_index,
           count(*)::int as active_fields,
           coalesce(sum(value_remaining), 0)::bigint as remaining_spice
    from dune.resourcefield_state
    where map = $1 and ${spiceFilter}
    group by dimension_index`, [displayMap]);
  const totalsByDimension = new Map(totalsResult.rows.map((r) => [Number(r.dimension_index), { activeFields: Number(r.active_fields || 0), remainingSpice: Number(r.remaining_spice || 0) }]));

  // Real per-dimension, per-size active-field counts, from
  // dune.spicefield_types -- the game's own real, authoritative
  // size-naming and per-size capacity table (field_type names the size
  // directly: "Small"/"Medium"/"Large"; max_globally_active/
  // current_globally_active are real, live-configured caps -- e.g. Hagga
  // Basin's Small-field limit of 5 is spicefield_types.max_globally_active
  // for its one Small row, verified live 2026-07-24).
  let sizesByDimension = new Map();
  try {
    const sizesExist = await tableExists(db, "spicefield_types");
    if (sizesExist) {
      const sizesResult = await db.query(`
        select dimension_index, field_type, coalesce(current_globally_active, 0)::int as active_fields
        from dune.spicefield_types
        where map_name = $1
        order by dimension_index, field_type`, [displayMap]);
      for (const row of sizesResult.rows) {
        const dim = Number(row.dimension_index);
        if (!sizesByDimension.has(dim)) sizesByDimension.set(dim, []);
        sizesByDimension.get(dim).push({ size: row.field_type, activeFields: Number(row.active_fields || 0), remainingSpice: null });
      }
    }
  } catch { }

  // Real per-dimension groupings of resourcefield_state's raw
  // value_remaining, used ONLY as input to resolvePerSizePotentialSpice's
  // rank-match attempt below -- resourcefield_state itself still has no
  // size-tier column (verified 2026-07-24: schema is field_id, map,
  // dimension_index, spawn_time, value_remaining, field_kind_id; no foreign
  // key to spicefield_types. field_kind_id itself was later dropped -- see
  // hasKindColumn above).
  let valueGroupsByDimension = new Map();
  try {
    const valuesResult = await db.query(`
      select dimension_index, value_remaining, count(*)::int as field_count
      from dune.resourcefield_state
      where map = $1 and ${spiceFilter}
      group by dimension_index, value_remaining
      order by dimension_index, value_remaining`, [displayMap]);
    for (const row of valuesResult.rows) {
      const dim = Number(row.dimension_index);
      if (!valueGroupsByDimension.has(dim)) valueGroupsByDimension.set(dim, []);
      valueGroupsByDimension.get(dim).push({ valueRemaining: Number(row.value_remaining), fieldCount: Number(row.field_count) });
    }
  } catch { }

  const instances = partitionRows
    .map((row) => {
      const dim = Number(row.dimensionIndex);
      const combat = combatStateByDimension.get(dim);
      const totals = totalsByDimension.get(dim) || { activeFields: 0, remainingSpice: 0 };
      // Every size tier this map supports BY DESIGN must appear as a row,
      // even at 0 active fields for this specific instance -- a reporting
      // instance with no active Small fields shows Small: 0, never an
      // omitted row (0 is a valid, real value; omission would look like
      // missing data). Deliberately keyed off the fixed
      // SUPPORTED_SIZES_BY_DISPLAY_MAP table, not off whatever sizes
      // happen to have a live spicefield_types row today -- a size that
      // is real for this map but has zero fields spawned anywhere right
      // now must still show as a real 0, not be silently dropped from
      // the row list entirely.
      const supportedSizes = SUPPORTED_SIZES_BY_DISPLAY_MAP[displayMap] || allKnownSizesForDisplayMap(sizesByDimension);
      const sizesForThisDimension = sizesByDimension.get(dim) || [];
      const sizesByName = new Map(sizesForThisDimension.map((s) => [s.size, s]));
      // Real per-size Potential Spice, when it can be determined safely --
      // see resolvePerSizePotentialSpice's own comment for the exact
      // rank-match condition and why it refuses to guess when that
      // condition doesn't hold.
      const perSizeSpice = resolvePerSizePotentialSpice(supportedSizes, valueGroupsByDimension.get(dim) || []);
      const sizes = supportedSizes.map((size) => {
        const base = sizesByName.get(size) || { size, activeFields: 0, remainingSpice: null };
        return { ...base, remainingSpice: perSizeSpice.has(size) ? perSizeSpice.get(size) : null };
      });

      return {
        partitionId: row.partitionId,
        dimensionIndex: dim,
        // Resolve the canonical display name: prefer the operator-set
        // sietch-config.json display_name (e.g. "Sietch Zahir"), then
        // fall back to world_partition.label (e.g. "Abbir" → "Sietch
        // Abbir"), then a stable "<Map> <dim>" identifier — never
        // invent a name.
        name: sietchDisplayName(row.partitionId, row.databaseLabel, displayMap, dim, config.repoRoot),
        runtimeStatus: combat?.runtimeStatus || "UNKNOWN",
        // PVP/PVE/CONFLICT/UNKNOWN, normalized uppercase per
        // mapCombatState.js's own contract -- never re-derived here.
        combatState: combat?.configuredState || "UNKNOWN",
        activeFields: totals.activeFields,
        remainingSpice: totals.remainingSpice,
        sizes
      };
    })
    // Natural sort by dimensionIndex (Deep Desert's real numbering) with
    // a stable fallback to name for maps where dimensionIndex ties (not
    // expected today, but a defensible, deterministic order if it ever
    // happens) -- NOT alphabetical by name for Deep Desert (its identity
    // is numeric), matching the addon's own natural-sort requirement for
    // Deep Desert vs. alphabetical-by-name for Hagga Basin, which the
    // addon's own rendering layer applies per section.
    .sort((a, b) => a.dimensionIndex - b.dimensionIndex);

  const summary = {
    totalActiveFields: instances.reduce((sum, i) => sum + i.activeFields, 0),
    totalRemainingSpice: instances.reduce((sum, i) => sum + i.remainingSpice, 0),
    pvpInstances: instances.filter((i) => i.combatState === "PVP").length,
    pveInstances: instances.filter((i) => i.combatState === "PVE").length,
    bySize: aggregateSizesAcrossInstances(instances)
  };

  return { summary, instances };
}

// Attempts to determine real, per-size Potential Spice for one map
// dimension by rank-matching resourcefield_state's distinct
// value_remaining groups against the map's known, ordered size list
// (Small < Medium < Large, dune.spicefield_types.field_type is the real,
// authoritative size name -- see SUPPORTED_SIZES_BY_DISPLAY_MAP).
//
// Verified live 2026-07-24 against a real Deep Desert spawn: every field
// of a given size shared one exact value_remaining (10 Small fields all
// at 5000, 10 Medium at 150000, 1 Large at 2500000 -- confirmed by
// grouping, not a single-sample coincidence), and Hagga Basin's Small
// fields independently matched the same 5000 value -- consistent with
// value_remaining being a fixed per-size starting capacity, not a
// randomly-varying harvested-down amount (spawn_time varied across
// fields within the same value group, yet the value never did).
//
// resourcefield_state has no size-tier column and no foreign key to
// spicefield_types (verified: schema is field_id, map, dimension_index,
// spawn_time, value_remaining, field_kind_id only) -- so there is no
// robust way to join a specific field row to a specific size. Matching
// by live active-field COUNT is not safe either: this map's own real
// data has produced a genuine tie (Small and Medium both showing
// current_globally_active = 10 simultaneously), which would make a
// count-based join ambiguous or silently wrong.
//
// Rank-matching by value is used instead: sort the map's supported
// sizes in their real, natural order (Small < Medium < Large) and sort
// the distinct observed values ascending, then pair position-by-
// position. This is only applied when the number of distinct
// value_remaining groups exactly equals the number of supported sizes
// for that map -- if it doesn't (e.g. a size hasn't spawned any fields
// yet, so its value never appears; or harvesting has ever caused two
// fields of the same size to diverge in value, producing more distinct
// groups than sizes), the mapping is ambiguous and this function
// deliberately returns nothing rather than guess. This is an inference
// grounded in real, live-verified data, not a guaranteed formula --
// documented as such in docs/tabs/SPICE-MELANGE.md.
function resolvePerSizePotentialSpice(supportedSizes, valueGroups) {
  const result = new Map();
  if (!Array.isArray(valueGroups) || valueGroups.length !== supportedSizes.length || valueGroups.length === 0) {
    return result;
  }
  const orderedSizes = [...supportedSizes].sort((a, b) => {
    const order = ["Small", "Medium", "Large"];
    const ai = order.indexOf(a);
    const bi = order.indexOf(b);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });
  const orderedGroups = [...valueGroups].sort((a, b) => a.valueRemaining - b.valueRemaining);
  for (let i = 0; i < orderedSizes.length; i++) {
    result.set(orderedSizes[i], orderedGroups[i].valueRemaining * orderedGroups[i].fieldCount);
  }
  return result;
}

function allKnownSizesForDisplayMap(sizesByDimension) {
  const sizes = new Set();
  for (const rows of sizesByDimension.values()) {
    for (const row of rows) sizes.add(row.size);
  }
  // Stable, canonical ordering when multiple sizes exist; falls back to
  // whatever was actually found (never fabricates a size that doesn't
  // appear anywhere in the real data).
  const order = ["Small", "Medium", "Large"];
  return [...sizes].sort((a, b) => (order.indexOf(a) === -1 ? 99 : order.indexOf(a)) - (order.indexOf(b) === -1 ? 99 : order.indexOf(b)));
}

function aggregateSizesAcrossInstances(instances) {
  // sumBySize/hasNullBySize are tracked separately (rather than folding
  // null-handling into a single running total) so a null from any one
  // instance can correctly poison only that size's final total, without
  // the running-sum math itself needing to branch on null every
  // iteration.
  const sumBySize = new Map();
  const hasNullBySize = new Map();
  const activeFieldsBySize = new Map();
  const order = [];
  for (const instance of instances) {
    for (const s of instance.sizes) {
      if (!sumBySize.has(s.size)) {
        sumBySize.set(s.size, 0);
        hasNullBySize.set(s.size, false);
        activeFieldsBySize.set(s.size, 0);
        order.push(s.size);
      }
      activeFieldsBySize.set(s.size, activeFieldsBySize.get(s.size) + s.activeFields);
      if (s.remainingSpice === null) {
        hasNullBySize.set(s.size, true);
      } else {
        sumBySize.set(s.size, sumBySize.get(s.size) + s.remainingSpice);
      }
    }
  }
  // Only sum a real number into a real number -- if any contributing
  // instance's per-size remainingSpice is null (rank-match wasn't safe
  // for that instance/dimension), the section-level per-size total for
  // that size is null too, rather than silently summing partial data as
  // if it were the complete real total.
  return order.map((size) => ({
    size,
    activeFields: activeFieldsBySize.get(size),
    remainingSpice: hasNullBySize.get(size) ? null : sumBySize.get(size)
  }));
}

function emptyResourcesSectionSummary() {
  return { totalActiveFields: 0, totalRemainingSpice: 0, pvpInstances: 0, pveInstances: 0, bySize: [] };
}

function emptyResourcesSummary() {
  return { deepDesert: { summary: emptyResourcesSectionSummary(), instances: [] }, haggaBasin: { summary: emptyResourcesSectionSummary(), instances: [] } };
}

export async function addonOpsCombatDeaths(db) {
  const exists = await tableExists(db, "player_death_log");
  if (!exists) return emptyCombatDeaths();

  const result = await db.query(`
    select count(*)::int as total_deaths,
           count(*) filter (where death_cause = 'Dead')::int as unknown_deaths,
           count(*) filter (where death_cause = 'DeadByCoriolis')::int as coriolis_deaths,
           count(*) filter (where death_cause = 'DeadBySandworm')::int as sandworm_deaths
    from dune.player_death_log`);

  const r = result.rows?.[0] || {};
  const causes = [
    { cause: "Sandworm", count: Number(r.sandworm_deaths || 0) },
    { cause: "Coriolis", count: Number(r.coriolis_deaths || 0) },
    { cause: "Unknown", count: Number(r.unknown_deaths || 0) }
  ].filter(d => d.count > 0);

  return {
    totalDeaths: Number(r.total_deaths || 0),
    pvpDeaths: 0,
    pveDeaths: Number(r.total_deaths || 0),
    deathsByCause: causes,
    deathsByMap: [],
    topHostileNpcs: [],
    kdRatio: null
  };
}

function emptyCombatDeaths() {
  return { totalDeaths: 0, pvpDeaths: 0, pveDeaths: 0, deathsByCause: [], deathsByMap: [], topHostileNpcs: [], kdRatio: null };
}

export async function addonOpsEconomySummary(db) {
  let totalCurrencyHolders = 0;
  let totalSupply = 0;
  let currencyBreakdown = [];

  try {
    const currencyExists = await tableExists(db, "player_virtual_currency_balances");
    if (currencyExists) {
      const result = await db.query(`
        select count(distinct player_controller_id)::int as holders,
               coalesce(sum(balance), 0)::bigint as total_supply
        from dune.player_virtual_currency_balances`);
      const r = result.rows?.[0] || {};
      totalCurrencyHolders = Number(r.holders || 0);
      totalSupply = Number(r.total_supply || 0);

      const breakdown = await db.query(`
        select currency_id::text as currency_id,
               count(distinct player_controller_id)::int as holders,
               coalesce(sum(balance), 0)::bigint as supply,
               coalesce(round(avg(balance)), 0)::bigint as avg_balance,
               coalesce(min(balance), 0)::bigint as min_balance,
               coalesce(max(balance), 0)::bigint as max_balance
        from dune.player_virtual_currency_balances
        group by currency_id
        order by supply desc`);
      currencyBreakdown = breakdown.rows || [];
    }
  } catch { }

  let activeOrders = 0;
  let fulfilledOrders = 0;
  let topTradedItems = [];

  try {
    const ordersExist = await tableExists(db, "dune_exchange_orders");
    const fulfilledExist = await tableExists(db, "dune_exchange_fulfilled_orders");
    if (ordersExist) {
      const ordersResult = await db.query(`select count(*)::int as count from dune.dune_exchange_orders`);
      activeOrders = Number(ordersResult.rows?.[0]?.count || 0);

      const topResult = await db.query(`
        select coalesce(template_id, 'Unknown') as template_id,
               count(*)::int as orders,
               coalesce(round(avg(item_price)), 0)::bigint as avg_price,
               coalesce(min(item_price), 0)::bigint as min_price,
               coalesce(max(item_price), 0)::bigint as max_price
        from dune.dune_exchange_orders
        group by template_id
        order by orders desc
        limit 20`);
      topTradedItems = topResult.rows || [];
    }
    if (fulfilledExist) {
      const fulfilledResult = await db.query(`select count(*)::int as count from dune.dune_exchange_fulfilled_orders`);
      fulfilledOrders = Number(fulfilledResult.rows?.[0]?.count || 0);
    }
  } catch { }

  let taxCollected = 0;
  try {
    const taxExists = await tableExists(db, "tax_invoice");
    if (taxExists) {
      const taxResult = await db.query(`
        select coalesce(sum(amount), 0)::bigint as total
        from dune.tax_invoice`);
      taxCollected = Number(taxResult.rows?.[0]?.total || 0);
    }
  } catch { }

  return {
    totalCurrencyHolders,
    totalSupply,
    activeOrders,
    fulfilledOrders,
    taxCollected,
    currencyBreakdown,
    topTradedItems
  };
}

function emptyEconomySummary() {
  return { totalCurrencyHolders: 0, totalSupply: 0, activeOrders: 0, fulfilledOrders: 0, taxCollected: 0, currencyBreakdown: [], topTradedItems: [] };
}

// addonOpsInventorySummary: aggregate-only, read-only inventory/storage
// summary for the OPS observability addon's Inventory tab. Reuses
// listStorage()'s existing storage-container query for storageUsage/
// totalInventories (already used by /api/storage — see that route in
// server.js) rather than duplicating its SQL. itemsByTemplate is a new
// query grouping dune.items by template_id across all non-hologram,
// owned storage containers, enriched with human-readable names/
// categories from the same local admin-items.json catalog
// adminItemMetadata()/playerInventory() already use.
//
// totalCrafted has no real source anywhere in this schema — verified by
// direct search (only per-player recipe-*unlock* tracking exists, which
// is a different concept from a crafted-item count) — and is returned
// as null unconditionally. Do not estimate this from itemsByTemplate,
// storageUsage, or any other proxy; an unavailable field must stay
// unavailable, never a guessed number that merely looks plausible.
export async function addonOpsInventorySummary(db) {
  if (!(await tableExists(db, "items")) || !(await tableExists(db, "inventories")) || !(await tableExists(db, "placeables"))) {
    return emptyInventorySummary();
  }

  let totalItems = 0;
  let itemsByTemplate = [];
  try {
    const totals = await db.query(`
      select count(*)::int as total_items
      from dune.items i
      join dune.inventories inv on i.inventory_id = inv.id
      join dune.placeables p on p.id = inv.actor_id
      where p.is_hologram = false and p.owner_entity_id is not null and p.owner_entity_id != 0`);
    totalItems = Number(totals.rows?.[0]?.total_items || 0);

    const byTemplate = await db.query(`
      select i.template_id::text as template_id,
             count(*)::int as count,
             coalesce(sum(i.stack_size), 0)::bigint as total_stack
      from dune.items i
      join dune.inventories inv on i.inventory_id = inv.id
      join dune.placeables p on p.id = inv.actor_id
      where p.is_hologram = false and p.owner_entity_id is not null and p.owner_entity_id != 0
      group by i.template_id
      order by count desc
      limit 50`);
    const metadata = adminItemMetadata();
    itemsByTemplate = (byTemplate.rows || []).map((row) => {
      const meta = metadata.get(row.template_id);
      return { ...row, name: meta?.name || row.template_id, category: meta?.category || "" };
    });
  } catch { }

  let storageUsage = [];
  let totalInventories = 0;
  try {
    const storage = await listStorage(db);
    storageUsage = (storage.rows || []).map((row) => ({ inventoryId: row.id, itemCount: row.item_count, totalStack: null }));
    totalInventories = storageUsage.length;
  } catch { }

  return {
    totalItems,
    totalInventories,
    itemsByTemplate,
    totalCrafted: null,
    storageUsage
  };
}

function emptyInventorySummary() {
  return { totalItems: 0, totalInventories: 0, itemsByTemplate: [], totalCrafted: null, storageUsage: [] };
}

// addonOpsSocSummary: platform-health summary for the OPS observability
// addon's SOC tab. Deliberately does not take a `db` parameter — unlike
// every other addonOps* function, this domain has no aggregate SQL query
// backing it. bridgeRequests/bridgeErrors/bridgeSuccessRate come from an
// in-memory rolling counter (audit.js's getBridgeRequestSummary()),
// updated at audit()-call time whenever an addons.bridge action is
// logged, rather than re-parsing the (potentially large) audit log file
// on every request — see audit.js's own comment for why. Verified against
// this project's own live, running audit log (runtime/generated/
// web-admin-audit.jsonl, 1301 real lines, 485 real addons.bridge entries
// at the time of writing) that the exact detail.ok field shape this
// depends on is correct in production, not just in a mocked test.
export function addonOpsSocSummary() {
  const { requests, errors } = getBridgeRequestSummary();
  const successRate = requests > 0 ? Math.round(((requests - errors) / requests) * 100) : null;
  const platformHealth = requests === 0 ? "Unknown" : errors / requests > 0.1 ? "Degraded" : "Healthy";
  return {
    platformHealth,
    bridgeRequests: requests,
    bridgeErrors: errors,
    bridgeSuccessRate: successRate
  };
}

// addonOpsPrometheusHealth: reports the health of this project's optional,
// opt-in metrics stack (docker-compose.metrics.yml, started via
// `dune metrics start` — NOT running by default). Deliberately takes no
// `db` parameter — this is an HTTP integration against a local Prometheus
// instance, not a SQL query.
//
// Mandatory precondition check, verified live on a real deployment before
// writing this: attempts a short-timeout /-/healthy request first. If
// Prometheus is not reachable (the default, common state — this stack is
// opt-in), returns { status: "planned", domain: "prometheus", reason:
// "metrics_stack_not_running", message, summary: {} } — deliberately
// reusing the exact same { status: "planned", ... } shape
// opsPrometheusProvider's own placeholder already returns (opsProvider.js's
// opsPlaceholder()), which is the shape the addon's own
// fetchLiveOrUnavailable() (web/data-providers.js) already knows how to
// recognize as "unavailable" without requiring any change on the addon
// side. The added `reason: "metrics_stack_not_running"` field distinguishes
// this specific case from a route that's genuinely not implemented at all
// (location, still a bare opsPlaceholder with no reason field) for any
// caller that inspects the raw bridge response directly — e.g. the
// Discord bot, or a future addon version — even though the current addon
// version's fetchLiveOrUnavailable() collapses both into the same
// "not_implemented" SourceResult reason today. This is intentional: Core
// reports the most specific truth it can; it is not Core's job to decide
// how precisely a particular consumer chooses to surface that truth.
//
// avgCpuPercent/avgMemoryMb come from node-exporter host-level metrics
// (100 - idle-cpu-percent; MemTotal - MemAvailable), which were directly
// verified to work correctly against a real, running instance of this
// exact metrics stack. totalRestarts and any per-container breakdown are
// NOT computed here: verified live, on this same real deployment, that
// this stack's cAdvisor (docker-compose.metrics.yml's current
// --docker_only=true / --store_container_labels=false configuration) only
// exposes root-cgroup-aggregate metrics (id="/", no per-container `name`
// label) on this system's Docker/OverlayFS configuration — confirmed via
// cAdvisor's own container logs ("failed to identify the read-write layer
// ID for container ..." for every single running container). This is a
// pre-existing cAdvisor configuration/compatibility issue in
// docker-compose.metrics.yml itself, out of scope for this change to fix,
// and NOT something to work around by fabricating or guessing a
// totalRestarts value — it is returned as null, honestly reflecting that
// per-container metrics are not currently obtainable from this stack as
// configured, distinct from the target simply being reachable (which
// `targets.active`/`targets.total` below correctly reports based on
// Prometheus's own /api/v1/targets `health` field, which does NOT depend
// on cAdvisor's per-container metric quality — a target can be "up"
// (reachable, scraping successfully) while still only exposing an
// incomplete/aggregate metric set).
export async function addonOpsPrometheusHealth(
  promBaseUrl,
  repoRoot = process.env.DUNE_DOCKER_DIR || process.env.RUNTIME_DIR || process.cwd()
) {
  // metricsPrometheus is env-var-only today (not profile-file-backed),
  // so repoRoot doesn't change this specific field's value -- accepted
  // explicitly anyway so this doesn't rely on process.cwd() coincidentally
  // matching config.repoRoot the moment a profile-backed field is ever
  // added here, matching the same fix applied to db.js/server.js.
  promBaseUrl = promBaseUrl || process.env.METRICS_PROMETHEUS_URL || `http://127.0.0.1:${resolvePorts(process.env, repoRoot).metricsPrometheus}`;
  try {
    const healthRes = await fetch(`${promBaseUrl}/-/healthy`, { signal: AbortSignal.timeout(2000) });
    if (!healthRes.ok) return metricsStackNotRunning();
  } catch {
    return metricsStackNotRunning();
  }

  let active = 0;
  let total = 0;
  const services = {};
  try {
    const targetsRes = await fetch(`${promBaseUrl}/api/v1/targets`, { signal: AbortSignal.timeout(3000) });
    const targetsBody = await targetsRes.json();
    const activeTargets = targetsBody?.data?.activeTargets || [];
    total = activeTargets.length;
    for (const t of activeTargets) {
      const job = t.labels?.job || t.labels?.service || "unknown";
      const isUp = t.health === "up";
      if (isUp) active += 1;
      services[job] = isUp ? "up" : "down";
    }
  } catch { }

  const avgCpuPercent = await promScalar(promBaseUrl, `100 - (avg(rate(node_cpu_seconds_total{mode="idle"}[1m])) * 100)`);
  const memUsedBytes = await promScalar(promBaseUrl, `node_memory_MemTotal_bytes - node_memory_MemAvailable_bytes`);

  // Flat shape (not nested under an extra `data` key) — this return value
  // becomes the addon-bridge response's `result` field directly (see
  // server.js's addonBridgeRoute), which becomes exactly what the addon's
  // web/data-providers.js receives as its raw bridge response and wraps
  // in its own SourceResult envelope as `.data`. Matches the shape
  // web/addon.js's renderPrometheus() already expects to read
  // (result.data.healthy / .targets / .summary).
  return {
    healthy: true,
    targets: { active, inactive: total - active, pending: 0, total },
    services,
    summary: {
      avgCpuPercent: avgCpuPercent === null ? null : Math.round(avgCpuPercent * 10) / 10,
      avgMemoryMb: memUsedBytes === null ? null : Math.round(memUsedBytes / (1024 * 1024)),
      // Not computed — see the function-level comment above for the
      // real, verified reason (cAdvisor per-container metrics are not
      // currently obtainable from this stack's configuration on this
      // system). Never estimated from the root-cgroup aggregate or any
      // other proxy.
      totalRestarts: null
    }
  };
}

// Parses newline-delimited `docker ... --format '{{json .}}'` output into
// an array of parsed row objects. Exported for direct unit testing.
export function parseDockerJsonLines(output) {
  return String(output || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

// Merges `docker stats` output with `docker ps` output (real container
// status -- docker stats's own status field is unreliable) into the shape
// the dune-ops-observability addon's NOC Infra tab already expects
// (name/cpu/mem/memLimit/netIO/blockIO/status). Exported for direct unit
// testing without needing to mock child_process.
export function mergeContainerHealth(statsOutput, statusOutput) {
  const statuses = new Map(
    parseDockerJsonLines(statusOutput).map((row) => [
      String(row.Names || row.Name || "").trim(),
      String(row.Status || "unknown")
    ])
  );
  return parseDockerJsonLines(statsOutput).map((c) => {
    const name = String(c.Name || "unknown").trim();
    return {
      name,
      cpu: c.CPUPerc || "0%",
      mem: c.MemUsage ? c.MemUsage.split(" / ")[0] : "0B",
      memLimit: c.MemUsage ? c.MemUsage.split(" / ")[1] || "" : "",
      netIO: c.NetIO || "0B",
      blockIO: c.BlockIO || "0B",
      status: statuses.get(name) || "unknown"
    };
  });
}

function execFileText(command, args) {
  return new Promise((resolvePromise, rejectPromise) => {
    // Lazy import keeps this module's top-level import list unchanged for
    // every other export in this large file; child_process is only ever
    // needed by this one function.
    import("node:child_process").then(({ execFile }) => {
      execFile(command, args, { encoding: "utf8", timeout: 5000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
        if (error) rejectPromise(error);
        else resolvePromise(stdout);
      });
    }, rejectPromise);
  });
}

export async function addonOpsContainerHealth(options = {}) {
  // Scoped to this deployment's own Compose project only -- an earlier
  // version had no --filter at all, exposing resource stats for every
  // container on the host (including unrelated projects) to any addon
  // with ops:read. Also uses execFile (non-blocking, no shell) instead of
  // the earlier execSync, which blocked the whole Console API's event
  // loop for the duration of the docker stats call. See issue #240.
  //
  // `docker stats` has no --filter flag (confirmed via `docker stats
  // --help` against a live deployment -- only `docker ps` supports label
  // filters; see issue #246, found during the live-deployment test this
  // fix's own PR requires). The scoping is therefore done in two steps:
  // resolve this project's container names via a filtered `docker ps`
  // first, then pass those names positionally to `docker stats`.
  const projectName = String(
    options.projectName ?? process.env.DUNE_COMPOSE_PROJECT_NAME ?? process.env.COMPOSE_PROJECT_NAME ?? ""
  ).trim();
  if (!projectName) {
    return { containers: [], error: "The Dune Compose project name is not configured." };
  }
  const run = options.run || execFileText;
  const filter = `label=com.docker.compose.project=${projectName}`;
  try {
    const statusOutput = await run("docker", ["ps", "--filter", filter, "--format", "{{json .}}"]);
    const names = parseDockerJsonLines(statusOutput)
      .map((row) => String(row.Names || row.Name || "").trim())
      .filter(Boolean);
    if (names.length === 0) {
      return { containers: [] };
    }
    const statsOutput = await run("docker", ["stats", "--no-stream", "--format", "{{json .}}", ...names]);
    return { containers: mergeContainerHealth(statsOutput, statusOutput) };
  } catch {
    return { containers: [], error: "Docker stats unavailable — is Docker running?" };
  }
}


function metricsStackNotRunning() {
  return {
    status: "planned",
    domain: "prometheus",
    reason: "metrics_stack_not_running",
    message: "The optional Prometheus metrics stack is not running on this deployment. Run `dune metrics start` to enable it.",
    summary: {}
  };
}

// Exported (was module-private) so console/api/test/postgresHealth.test.js
// and rabbitmqHealth.test.js can exercise the exact same PromQL-query
// helper addonOpsPrometheusHealth() already uses, via dependency
// injection (a fake fetchImpl), rather than duplicating this parsing
// logic in a second, untested copy.
export async function promScalar(promBaseUrl, query, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`${promBaseUrl}/api/v1/query?${new URLSearchParams({ query })}`, { signal: AbortSignal.timeout(3000) });
    const body = await res.json();
    const value = body?.data?.result?.[0]?.value?.[1];
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  } catch {
    return null;
  }
}

// Sibling to promScalar() for queries that are naturally per-instance
// (e.g. RabbitMQ's two brokers, admin + game) rather than a single
// reducible number -- returns the raw `data.result` vector (each entry's
// `.metric` labels + `.value[1]` as a string, matching Prometheus's own
// instant-query response shape) instead of collapsing to result[0].
export async function promVector(promBaseUrl, query, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`${promBaseUrl}/api/v1/query?${new URLSearchParams({ query })}`, { signal: AbortSignal.timeout(3000) });
    const body = await res.json();
    return body?.data?.result || [];
  } catch {
    return [];
  }
}

// addonOpsPostgresHealth: Postgres connection/cache/deadlock health via
// the already-deployed, already-scraped dune-postgres-exporter
// (docker-compose.metrics.yml) -- part of the same opt-in metrics stack
// as addonOpsPrometheusHealth(), so it reuses the identical
// metricsStackNotRunning() short-circuit (same operator action,
// `dune metrics start`, brings both up together). See
// dune-ops-observability-addon#133's L1 design doc
// (docs/design/noc-overview-rebuild-l1-design-2026-08-17.md) for the
// full design and the real PromQL these queries are lifted directly
// from (runtime/metrics/rules/postgres.yml's own alert expressions --
// deliberately reusing the exact same queries the alerting rules use,
// not inventing parallel ones, so a UI reading "18/100 connections"
// and an Alertmanager warning about high connections are always
// describing the identical underlying number).
export async function addonOpsPostgresHealth(promBaseUrl = process.env.METRICS_PROMETHEUS_URL || `http://127.0.0.1:${process.env.METRICS_PROMETHEUS_PORT || 9090}`, fetchImpl = fetch) {
  const up = await promScalar(promBaseUrl, "pg_up", fetchImpl);
  if (up === null) return metricsStackNotRunning();

  const activeConnections = await promScalar(promBaseUrl, "sum(pg_stat_activity_count)", fetchImpl);
  const maxConnections = await promScalar(promBaseUrl, "sum(pg_settings_max_connections)", fetchImpl);
  const cacheHitRatioPercent = await promScalar(
    promBaseUrl,
    '100 * (pg_stat_database_blks_hit{datname="dune"} / (pg_stat_database_blks_hit{datname="dune"} + pg_stat_database_blks_read{datname="dune"}))',
    fetchImpl
  );
  const deadlocksLast5m = await promScalar(promBaseUrl, 'increase(pg_stat_database_deadlocks{datname="dune"}[5m])', fetchImpl);

  return {
    up: up === 1,
    connections: {
      active: activeConnections,
      max: maxConnections
    },
    cacheHitRatioPercent: cacheHitRatioPercent === null ? null : Math.round(cacheHitRatioPercent * 10) / 10,
    deadlocksLast5m: deadlocksLast5m === null ? null : Math.round(deadlocksLast5m)
  };
}

// addonOpsRabbitmqHealth: RabbitMQ queue depth/memory/fd health for both
// broker instances (admin + game) via the already-enabled
// rabbitmq_prometheus plugin (runtime/scripts/start-rabbitmq.sh already
// enables it on both instances today) -- NEVER rabbitmqctl eval or the
// management API's queue-contents endpoints, per
// dune-ops-observability-addon#133's L1 design doc, Finding H-4: the
// game RMQ instance's ports are exposed on all interfaces (not
// 127.0.0.1-scoped), so a new, broader query surface against it would
// be a real, avoidable network-exposure increase; this stays entirely
// on the existing, already-loopback-scoped Prometheus scrape path.
// PromQL lifted directly from runtime/metrics/rules/rabbitmq.yml's own
// alert expressions, same rationale as addonOpsPostgresHealth() above.
export async function addonOpsRabbitmqHealth(promBaseUrl = process.env.METRICS_PROMETHEUS_URL || `http://127.0.0.1:${process.env.METRICS_PROMETHEUS_PORT || 9090}`, fetchImpl = fetch) {
  const up = await promScalar(promBaseUrl, "min(rabbitmq_up)", fetchImpl);
  if (up === null) return metricsStackNotRunning();

  const instanceVector = await promVector(promBaseUrl, "rabbitmq_up", fetchImpl);
  const instances = instanceVector.map((entry) => ({
    name: entry.metric?.service || entry.metric?.job || "unknown",
    up: Number(entry.value?.[1]) === 1
  }));

  const queueReady = await promScalar(promBaseUrl, "sum(rabbitmq_queue_messages_ready)", fetchImpl);
  const queueUnacked = await promScalar(promBaseUrl, "sum(rabbitmq_queue_messages_unacked)", fetchImpl);
  const queueDepth = queueReady === null && queueUnacked === null
    ? null
    : (queueReady || 0) + (queueUnacked || 0);
  const memPercent = await promScalar(promBaseUrl, "100 * max(rabbitmq_process_resident_memory_bytes / rabbitmq_resident_memory_limit_bytes)", fetchImpl);
  const fdPercent = await promScalar(promBaseUrl, "100 * max(rabbitmq_process_open_fds / rabbitmq_process_max_fds)", fetchImpl);

  return {
    up: up === 1,
    instances,
    queueDepth,
    memPercent: memPercent === null ? null : Math.round(memPercent * 10) / 10,
    fdPercent: fdPercent === null ? null : Math.round(fdPercent * 10) / 10
  };
}
// All Discord-linking state lives in a dedicated `console` schema, NOT
// in `dune` — the `dune` schema belongs entirely to the game server
// itself (Funcom's igw-postgres image owns and manages it; every table
// in it besides these was created by the game, not by this project).
// This project has no business creating tables inside a vendor-owned
// schema: a future game-server upgrade could add, rename, or otherwise
// collide with anything living there, and mixing our own state into it
// makes "what does this project actually own" impossible to tell at a
// glance. `console` is a schema this project fully owns in the same
// Postgres database (not a separate database or container) — this
// keeps existing pg_dump-based backup/restore tooling (runtime/scripts/
// db.sh, db-manager.sh) working unchanged, since it backs up the whole
// `dune` database, schemas included, with zero new infrastructure.
//
// Migration note (FINDING-LINK-SCHEMA, found during review): earlier
// versions of this migration created these same four tables directly
// under `dune.*`. Since confirmed via direct inspection of a live
// deployment that no production data had ever been written to them
// (discord_player_links was empty; discord_account_links/
// discord_pending_account_links had never even been created yet), this
// migration drops the old `dune.*` copies outright rather than adding
// a data-preserving migration path — there is nothing to preserve. If
// you are running this against a deployment where these tables somehow
// do contain data, back it up manually before upgrading; this migration
// will discard it.
async function ensureConsoleSchema(tx) {
  await tx.query("create schema if not exists console");

  // Migrate data from the old dune.* tables if they contain rows.
  // Previously this was a destructive DROP; now we copy existing data
  // transactionally so no operator loses link state on upgrade.
  for (const table of ["discord_player_links", "discord_pending_links",
                        "discord_account_links", "discord_pending_account_links"]) {
    const exists = await tx.query(
      `select exists (select 1 from information_schema.tables where table_schema = 'dune' and table_name = $1)`, [table]);
    if (!exists.rows[0]?.exists) continue;

    await tx.query(`insert into console.${table} select * from dune.${table} on conflict do nothing`);

    // Warn but do not drop — the old tables stay until the operator
    // manually removes them after confirming the migration was successful.
    console.warn(`Migrated data from dune.${table} to console.${table}. The old dune.* table was NOT dropped — drop it manually after verifying no data loss.`);
  }
}

export async function migrateDiscordAdapterSchema(db) {
  const migrate = async (tx) => {
    await ensureConsoleSchema(tx);

    await tx.query(`
      create table if not exists console.discord_player_links (
        discord_user_id text primary key,
        player_controller_id text not null,
        linked_at timestamp with time zone not null default now()
      )`);
    await tx.query("alter table console.discord_player_links alter column linked_at set default now()");
    await tx.query("update console.discord_player_links set linked_at = now() where linked_at is null");
    await tx.query("alter table console.discord_player_links alter column linked_at set not null");
    await tx.query(`
      delete from console.discord_player_links older
      using console.discord_player_links newer
      where older.player_controller_id = newer.player_controller_id
        and (older.linked_at, older.discord_user_id) < (newer.linked_at, newer.discord_user_id)`);
    await tx.query(`
      create unique index if not exists discord_player_links_player_controller_id_uidx
      on console.discord_player_links (player_controller_id)`);
    await tx.query(`
      create table if not exists console.discord_pending_links (
        code text primary key,
        discord_user_id text not null,
        player_controller_id text not null,
        character_name text not null,
        created_at timestamp with time zone not null default now(),
        expires_at timestamp with time zone not null
      )`);
    await tx.query("alter table console.discord_pending_links alter column created_at set default now()");
    await tx.query("update console.discord_pending_links set created_at = now() where created_at is null");
    await tx.query("alter table console.discord_pending_links alter column created_at set not null");
    await tx.query("delete from console.discord_pending_links where expires_at <= now()");
    await tx.query(`
      delete from console.discord_pending_links older
      using console.discord_pending_links newer
      where older.discord_user_id = newer.discord_user_id
        and (older.created_at, older.code) < (newer.created_at, newer.code)`);
    await tx.query(`
      delete from console.discord_pending_links older
      using console.discord_pending_links newer
      where older.player_controller_id = newer.player_controller_id
        and (older.created_at, older.code) < (newer.created_at, newer.code)`);
    await tx.query(`
      create unique index if not exists discord_pending_links_discord_user_id_uidx
      on console.discord_pending_links (discord_user_id)`);
    await tx.query(`
      create unique index if not exists discord_pending_links_player_controller_id_uidx
      on console.discord_pending_links (player_controller_id)`);

    // Multi-account linking — FINDING-LINK-6
    // (docs/security/discord-player-link-hardening.md). console.discord_player_links
    // above uniques on discord_user_id alone, so one Discord user can only
    // ever have ONE linked character at a time; re-linking silently
    // overwrites the previous link. console.discord_account_links is
    // additive: it uniques on (discord_user_id, player_controller_id)
    // instead, letting one Discord user link multiple characters/accounts,
    // while still keeping player_controller_id unique on its own (a
    // character still belongs to exactly one Discord user, never shared).
    // Deliberately does NOT replace or migrate discord_player_links — both
    // tables coexist; see linkAdditionalPlayerProvider() /
    // FINDING-LINK-6's "Minimal Impact" note for why no data migration is
    // required.
    await tx.query(`
      create table if not exists console.discord_account_links (
        id bigint generated always as identity primary key,
        discord_user_id text not null,
        player_controller_id text not null,
        is_default boolean not null default false,
        linked_at timestamp with time zone not null default now()
      )`);
    await tx.query(`
      create unique index if not exists discord_account_links_user_player_uidx
      on console.discord_account_links (discord_user_id, player_controller_id)`);
    await tx.query(`
      create unique index if not exists discord_account_links_player_uidx
      on console.discord_account_links (player_controller_id)`);
    // Partial unique index: at most one default row per discord_user_id.
    // (Zero defaults is allowed — e.g. immediately after linking a second
    // account before the caller has chosen a default — but never more than
    // one.)
    await tx.query(`
      create unique index if not exists discord_account_links_default_uidx
      on console.discord_account_links (discord_user_id) where is_default`);

    // Pending links for the multi-account flow are keyed by
    // (discord_user_id, player_controller_id) rather than discord_user_id
    // alone, so a user verifying a second/third account does not collide
    // with — or silently cancel — a still-pending verification for a
    // different character. This mirrors console.discord_pending_links'
    // shape but with a wider uniqueness key.
    await tx.query(`
      create table if not exists console.discord_pending_account_links (
        code text primary key,
        discord_user_id text not null,
        player_controller_id text not null,
        character_name text not null,
        created_at timestamp with time zone not null default now(),
        expires_at timestamp with time zone not null
      )`);
    await tx.query("delete from console.discord_pending_account_links where expires_at <= now()");
    await tx.query(`
      delete from console.discord_pending_account_links older
      using console.discord_pending_account_links newer
      where older.discord_user_id = newer.discord_user_id
        and older.player_controller_id = newer.player_controller_id
        and (older.created_at, older.code) < (newer.created_at, newer.code)`);
    await tx.query(`
      delete from console.discord_pending_account_links older
      using console.discord_pending_account_links newer
      where older.player_controller_id = newer.player_controller_id
        and older.discord_user_id <> newer.discord_user_id
        and (older.created_at, older.code) < (newer.created_at, newer.code)`);
    await tx.query(`
      create unique index if not exists discord_pending_account_links_user_player_uidx
      on console.discord_pending_account_links (discord_user_id, player_controller_id)`);
    await tx.query(`
      create unique index if not exists discord_pending_account_links_player_uidx
      on console.discord_pending_account_links (player_controller_id)`);

    // Guild grants (issue #696): per-(Discord guild, linked character) enable
    // state and default, distinct from discord_account_links' own is_default
    // (global across all guilds a user shares this bot with). A user active
    // in multiple Discord servers may want a different character "active"
    // (and a different one "default" for commands that resolve "your
    // character" with no argument) in each. Additive, new table -- does not
    // touch or migrate discord_account_links. No row here for a given
    // (discord_user_id, guild_id, player_controller_id) means "enabled,
    // no default" (the same as an explicit enabled=true/is_default=false
    // row) -- see resolveGuildCharacterState()'s own comment for why a
    // missing row and an explicit enabled row must read identically.
    await tx.query(`
      create table if not exists console.discord_account_link_guild_state (
        discord_user_id text not null,
        player_controller_id text not null,
        guild_id text not null,
        enabled boolean not null default true,
        is_default boolean not null default false,
        updated_at timestamp with time zone not null default now(),
        primary key (discord_user_id, guild_id, player_controller_id)
      )`);
    // Partial unique index: at most one default row per (discord_user_id,
    // guild_id) -- mirrors discord_account_links' own
    // discord_account_links_default_uidx pattern, scoped one level deeper.
    await tx.query(`
      create unique index if not exists discord_account_link_guild_state_default_uidx
      on console.discord_account_link_guild_state (discord_user_id, guild_id) where is_default`);
    // Clean up stale rows where the underlying account link no longer
    // exists (character unlinked) -- mirrors the discord_account_links /
    // discord_player_links cleanup immediately below.
    await tx.query(`
      delete from console.discord_account_link_guild_state gs
      where not exists (
        select 1 from console.discord_account_links dal
        where dal.discord_user_id = gs.discord_user_id and dal.player_controller_id = gs.player_controller_id
      )`);
    // Clean up stale link rows where the game character was deleted (M5, #183).
    // The outer table is aliased `l` and referenced as l.player_controller_id: an
    // unqualified player_controller_id inside the subquery binds to ps.player_controller_id
    // (bigint), turning this into `ps.id::text = ps.id` and failing the WHOLE adapter
    // migration with "operator does not exist: text = bigint" (Core#1095).
    await tx.query(`delete from console.discord_account_links l where not exists (select 1 from dune.player_state ps where ps.player_controller_id::text = l.player_controller_id)`);
    await tx.query(`delete from console.discord_player_links l where not exists (select 1 from dune.player_state ps where ps.player_controller_id::text = l.player_controller_id)`);
  };
  if (typeof db.transaction === "function") return db.transaction(migrate);
  return migrate(db);
}

export async function resolvePlayerByName(db, characterName) {
  const result = await db.query(`
    select distinct on (ps.player_controller_id)
           ps.player_controller_id::text as player_controller_id,
           ps.character_name,
           ps.player_pawn_id::text as player_pawn_id,
           coalesce(ps.online_status::text, 'Offline') as online_status,
           coalesce(ac.funcom_id, '') as funcom_id,
           coalesce(ac."user", '') as fls_id
    from dune.player_state ps
    left join dune.accounts ac on ac.id = ps.account_id
    where lower(ps.character_name) = lower($1)
    order by ps.player_controller_id,
             case when coalesce(ps.online_status::text, '') = 'Online' then 0 else 1 end,
             ps.player_pawn_id desc`, [String(characterName).trim()]);
  return result.rows;
}

// characterHasSteamId: read-only check used when a player first runs
// /dune player link <character-name>, BEFORE any OAuth flow starts -- this
// is what decides whether the bot offers a "Link via Steam" button at all,
// or falls straight to the existing whisper flow with no mention of Steam.
// Separate from matchSteamIdForCharacter() below, which runs LATER, after
// the player has completed OAuth, to check whether their specific
// connected Steam account(s) actually match.
//
// Live-schema verification (2026-07-26, dune-postgres container, re-checked
// after upstream v1.3.66 sync): dune.accounts is a view over
// encrypted_accounts exposing platform_id/platform_name (no unique
// constraint on platform_id); dune.player_state is a view over
// encrypted_player_state filtered to character_state = 'Active', joined via
// account_id. Matches the same join shape already used by
// playerPortalSnapshots() above.
export async function characterHasSteamId(db, playerControllerId) {
  if (!playerControllerId) return false;
  const result = await db.query(`
    select 1
    from dune.accounts ac
    join dune.player_state ps on ps.account_id = ac.id
    where ps.player_controller_id::text = $1
      and lower(coalesce(ac.platform_name, '')) = 'steam'
      and ac.platform_id is not null
      and ac.platform_id != ''
    limit 1`, [String(playerControllerId)]);
  return result.rows.length > 0;
}

// matchSteamIdForCharacter: read-only check used by the Discord bot's
// Steam-connections-based linking flow (see
// Project-Arrakis/sentinel:docs/steam-link-architecture.md). Given
// ONE specific playerControllerId (already resolved and named by the
// player -- this is never a bulk/candidate-list lookup) and the array of
// SteamID64 strings Discord's own GET /users/@me/connections returned for
// the linking Discord user, returns true if that character's on-file
// platform_id appears anywhere in the array.
//
// SECURITY NOTE (added during five-hat pre-implementation review,
// 2026-07-26): this function itself performs no actor/ownership check --
// that is the CALLER's responsibility. It is intentionally not exposed as
// its own adapter route; it is only ever called from inside
// linkAccountViaSteamProvider() below, which is reached only via the
// PLAYERS_ACCOUNTS_LINK_STEAM route, itself gated by
// requireSelfScopedCapability() with discordUserId bound to actor.userId,
// exactly like every other self-scoped route. An earlier draft of this
// feature proposed a SEPARATE match-steam route taking a raw
// playerControllerId with no discordUserId binding at all -- that would
// have let any actor above "public" tier probe arbitrary characters they
// don't own (an enumeration oracle), since requireSelfScopedCapability()
// only checks capability tier, never target ownership (see its own doc
// comment in policy.js). Folding the match check into the single
// link-steam call site, which already carries a real discordUserId,
// closes that gap structurally rather than requiring a second, easier-to-
// misuse public entry point into this check.
export async function matchSteamIdForCharacter(db, playerControllerId, steamId64List) {
  const ids = (Array.isArray(steamId64List) ? steamId64List : [])
    .map((value) => String(value || "").trim())
    .filter((value) => /^[0-9]{17}$/.test(value)); // SteamID64 is always 17 digits
  if (!ids.length || !playerControllerId) return false;
  const result = await db.query(`
    select 1
    from dune.accounts ac
    join dune.player_state ps on ps.account_id = ac.id
    where lower(coalesce(ac.platform_name, '')) = 'steam'
      and ac.platform_id = any($1::text[])
      and ps.player_controller_id::text = $2
    limit 1`, [ids, String(playerControllerId)]);
  return result.rows.length > 0;
}

// getLinkedPlayer: returns the ONE character a Discord user should be
// treated as linked to for every read/write route that isn't explicitly
// multi-account-aware (players/me, players/inventory, players/storage,
// players/find, guilds/storage, guilds/find -- all via
// requireLinkedPlayer() below).
//
// FIX (2026-07-26, found via a real live end-to-end test): this
// previously checked ONLY console.discord_player_links (the legacy
// single-link table). A user linked exclusively via
// console.discord_account_links (the multi-account table --
// FINDING-LINK-6, and every Steam-connections-based link via
// FINDING-LINK-7, since linkAccountViaSteamProvider() always writes into
// this table, never the legacy one) was therefore ALWAYS treated as
// "not linked" by every one of the six routes above, regardless of
// having a real, successful link. Confirmed live: a real Steam-link
// success wrote a real row into discord_account_links, and the very
// next /dune data inventory call failed with 403 not_linked.
//
// Fix: check the legacy table first (preserves exact existing behavior
// for every pre-existing single-link user, zero migration needed), and
// if nothing is found there, fall back to the multi-account table's
// DEFAULT account (is_default = true) -- matching this function's own
// contract of returning exactly ONE character, and matching
// linkAdditionalAccount()'s own invariant that a user with >=1 linked
// account always has exactly one default.
export async function getLinkedPlayer(db, discordUserId) {
  const singleLinkResult = await db.query(`
    select dpl.discord_user_id,
           dpl.player_controller_id,
           coalesce(ps.character_name, '') as character_name,
           coalesce(ps.player_pawn_id::text, '0') as player_pawn_id,
           coalesce(ps.online_status::text, 'Offline') as online_status
    from console.discord_player_links dpl
    join dune.player_state ps on ps.player_controller_id::text = dpl.player_controller_id
    where dpl.discord_user_id = $1
    limit 1`, [String(discordUserId)]);
  if (singleLinkResult.rows[0]) return singleLinkResult.rows[0];

  const multiAccountResult = await db.query(`
    select dal.discord_user_id,
           dal.player_controller_id,
           coalesce(ps.character_name, '') as character_name,
           coalesce(ps.player_pawn_id::text, '0') as player_pawn_id,
           coalesce(ps.online_status::text, 'Offline') as online_status
    from console.discord_account_links dal
    join dune.player_state ps on ps.player_controller_id::text = dal.player_controller_id
    where dal.discord_user_id = $1
      and dal.is_default = true
    limit 1`, [String(discordUserId)]);
  return multiAccountResult.rows[0] || null;
}

export async function getAllLinkedPlayers(db, discordUserId) {
  const result = await db.query(`
    select dal.player_controller_id,
           coalesce(ps.character_name, '') as character_name
    from console.discord_account_links dal
    join dune.player_state ps on ps.player_controller_id::text = dal.player_controller_id
    where dal.discord_user_id = $1
    union
    select dpl.player_controller_id,
           coalesce(ps2.character_name, '') as character_name
    from console.discord_player_links dpl
    join dune.player_state ps2 on ps2.player_controller_id::text = dpl.player_controller_id
    where dpl.discord_user_id = $1`, [String(discordUserId)]);
  return result.rows;
}

// Real, live in-game faction for one character (issue #696's
// players-faction route) -- deliberately reads dune.player_faction
// directly rather than caching or accepting a caller-supplied value,
// same guard pattern as leadershipCurrentFactions() above. Returns
// null if the character has no faction row (e.g. never joined one) or
// if this deployment doesn't have the player_faction table at all.
export async function getPlayerRealFaction(db, playerControllerId) {
  if (!(await tableExists(db, "player_faction"))) return null;
  const hasFactions = await tableExists(db, "factions");
  const result = await db.query(`
    select pf.actor_id::text as actor_id,
           pf.faction_id::text as faction_id,
           ${hasFactions ? "coalesce(f.name, '')" : "''"} as faction_name
    from dune.player_faction pf
    ${hasFactions ? "left join dune.factions f on f.id = pf.faction_id" : ""}
    where pf.actor_id::text = $1
    limit 1`, [String(playerControllerId)]);
  const row = result.rows[0];
  if (!row) return null;
  return { factionId: row.faction_id, factionName: factionDisplayName(row) };
}

// Real-faction tally across many Discord users at once (issue #699) --
// used by the guild-wide faction-summary route to auto-derive a Discord
// guild's cosmetic themed-embed faction from its real membership, rather
// than a manually set value. One batched query resolving each
// discordUserId to a character (same single-link-then-multi-account-
// default precedence as getLinkedPlayer(), but for many users in one
// round trip instead of N), then one query tallying real factions for
// the resolved set. Deliberately does NOT consult per-guild
// discord_account_link_guild_state overrides -- no other player-facing
// route does either today (see issue #699's own scope note); this
// matches existing behavior rather than introducing a new inconsistency.
// Returns counts only, never a discordUserId -> faction mapping, so this
// route cannot be used to learn any individual member's faction beyond
// what /dune player faction already discloses for their own account.
// Corrected (before this route ever merged): this tallies each linked
// player's real IN-GAME GUILD's faction (dune.guilds.guild_faction), NOT
// their own personal dune.player_faction. These are two genuinely
// different game concepts -- a faction (Atreides/Harkonnen/Fremen) can
// have thousands of members; an in-game guild is a much smaller
// player-run organization (max 32 members, at most one per player,
// MAX_GUILD_COUNT_PER_PLAYER below) with its own faction affiliation,
// independent of any individual member's own personal faction. A Discord
// server's cosmetic theme is meant to reflect "which in-game guild does
// this community belong to," which is this second concept, not the
// first -- see the guild-faction-summary route's own comment for the
// full reasoning. Same column-resolution defensiveness as
// leadershipGuildFactions() above (this repo's existing precedent for
// reading dune.guilds/dune.guild_members, whose exact column names can
// vary by deployment/schema version).
export async function getGuildFactionTally(db, discordUserIds) {
  const ids = Array.isArray(discordUserIds)
    ? [...new Set(discordUserIds.map((id) => String(id || "").trim()).filter(Boolean))].slice(0, 1000)
    : [];
  if (!ids.length) return { tally: {}, consideredCount: 0 };
  if (!(await tableExists(db, "guild_members")) || !(await tableExists(db, "guilds"))) {
    return { tally: {}, consideredCount: 0 };
  }
  const memberColumns = await columnsFor(db, "guild_members");
  const guildColumns = await columnsFor(db, "guilds");
  const memberPlayerColumn = firstExistingColumn(memberColumns, ["player_id", "player_controller_id", "actor_id", "account_id", "player_pawn_id"]);
  const memberGuildColumn = firstExistingColumn(memberColumns, ["guild_id", "id"]);
  const guildIdColumn = firstExistingColumn(guildColumns, ["guild_id", "id"]);
  const guildFactionColumn = firstExistingColumn(guildColumns, ["guild_faction", "faction_id", "faction"]);
  if (!memberPlayerColumn || !memberGuildColumn || !guildIdColumn || !guildFactionColumn) {
    return { tally: {}, consideredCount: 0 };
  }
  const hasFactions = await tableExists(db, "factions");
  const result = await db.query(`
    with resolved as (
      select coalesce(dpl.player_controller_id, dal.player_controller_id) as player_controller_id
      from unnest($1::text[]) as input(discord_user_id)
      left join console.discord_player_links dpl on dpl.discord_user_id = input.discord_user_id
      left join console.discord_account_links dal
        on dal.discord_user_id = input.discord_user_id and dal.is_default = true
      where coalesce(dpl.player_controller_id, dal.player_controller_id) is not null
    )
    select ${hasFactions ? "coalesce(f.name, '')" : "''"} as faction_name,
           count(distinct r.player_controller_id)::int as tally_count
    from resolved r
    join dune.guild_members gm on gm.${quoteIdentifier(memberPlayerColumn)}::text = r.player_controller_id
    join dune.guilds g on g.${quoteIdentifier(guildIdColumn)} = gm.${quoteIdentifier(memberGuildColumn)}
    ${hasFactions ? `left join dune.factions f on f.id = g.${quoteIdentifier(guildFactionColumn)}` : ""}
    where g.${quoteIdentifier(guildFactionColumn)} is not null
      and g.${quoteIdentifier(guildFactionColumn)} <> ${NEUTRAL_GUILD_FACTION_ID}
    group by ${hasFactions ? "coalesce(f.name, '')" : "''"}`,
    [ids]);
  const tally = {};
  let consideredCount = 0;
  for (const row of result.rows) {
    const name = factionDisplayName({ faction_id: "", faction_name: row.faction_name });
    tally[name] = row.tally_count;
    consideredCount += row.tally_count;
  }
  return { tally, consideredCount };
}

// Checks the given discord_*_links table (in the console schema — see
// migrateDiscordAdapterSchema()'s comment for why this project's own
// state lives there, not in dune) for a row that would conflict with
// linking playerControllerId to discordUserId. Used to enforce "a
// character belongs to exactly one Discord user" ACROSS both the
// single-link (console.discord_player_links) and multi-account
// (console.discord_account_links) tables, not just within whichever
// table a given operation is writing to. Without this cross-table
// check, the two flows each only enforced that invariant within their
// own table — a character already owned by one Discord user via one
// flow could be silently claimed by a DIFFERENT Discord user via the
// other flow. Locks the matching row (if any) with "for update" so this
// check is race-safe against a concurrent link attempt in the other
// table within the same transaction. `table` must be a fixed,
// non-user-controlled string literal from a caller in this module —
// never pass through user input.
async function otherTableLinkConflict(tx, table, playerControllerId, discordUserId) {
  const result = await tx.query(`
    select discord_user_id
    from console.${table}
    where player_controller_id = $1
      and discord_user_id <> $2
    for update`, [playerControllerId, String(discordUserId)]);
  return result.rowCount > 0;
}

export async function discordPlayerLink(db, discordUserId, playerControllerId) {
  const link = async (tx) => {
    await tx.query(`select pg_advisory_xact_lock(hashtext('link:' || $1::text))`, [playerControllerId]);
    const conflict = await tx.query(`
      select discord_user_id
      from console.discord_player_links
      where player_controller_id = $1
        and discord_user_id <> $2
      for update`, [playerControllerId, String(discordUserId)]);
    if (conflict.rowCount) {
      return { conflict: true };
    }
    // FINDING-LINK-6 cross-table check: reject if this character is
    // already linked to a DIFFERENT Discord user via the multi-account
    // table, even though this is the single-link table's own insert.
    if (await otherTableLinkConflict(tx, "discord_account_links", playerControllerId, discordUserId)) {
      return { conflict: true };
    }
    await tx.query(`
      insert into console.discord_player_links (discord_user_id, player_controller_id)
      values ($1, $2)
      on conflict (discord_user_id) do update
        set player_controller_id = excluded.player_controller_id,
            linked_at = now()`, [String(discordUserId), playerControllerId]);
    return { conflict: false, player: await getLinkedPlayer(tx, discordUserId) };
  };
  const result = typeof db.transaction === "function" ? await db.transaction(link) : await link(db);
  if (result.conflict) {
    const error = new Error("This character is already linked to another Discord account.");
    error.code = "character_already_linked";
    error.statusCode = 409;
    throw error;
  }
  return result.player;
}

// discordPlayerUnlink: the legacy, no-character-argument /dune player
// unlink path. FIX (2026-07-26, found alongside the getLinkedPlayer()
// fix above): this previously deleted ONLY from
// console.discord_player_links, regardless of which table getLinkedPlayer()
// actually found the player in. For a multi-account-only user (every
// Steam-linked user, and anyone using FINDING-LINK-6's multi-account
// flow), this meant: getLinkedPlayer() correctly reports them as linked,
// this function's Boolean(player) return correctly reports success, but
// the delete statement affects zero rows -- a silent no-op that claims
// success while leaving the real link entirely intact.
//
// Fix: delete from whichever table the player was actually found in.
// Mirrors getLinkedPlayer()'s own single-link-table-first,
// multi-account-default-fallback order, and reuses
// unlinkAdditionalAccount() (not a duplicated delete) so the multi-account
// path also gets that function's own default-promotion behavior for free.
export async function discordPlayerUnlink(db, discordUserId) {
  const singleLinkResult = await db.query(
    "select 1 from console.discord_player_links where discord_user_id = $1",
    [String(discordUserId)]
  );
  if (singleLinkResult.rowCount) {
    await db.query("delete from console.discord_player_links where discord_user_id = $1", [String(discordUserId)]);
    return true;
  }

  const defaultAccount = await db.query(
    "select player_controller_id from console.discord_account_links where discord_user_id = $1 and is_default = true limit 1",
    [String(discordUserId)]
  );
  if (!defaultAccount.rows[0]) return false;
  // unlinkAdditionalAccount() returns a plain boolean (result.removed),
  // not { removed: boolean } -- verified directly against its own source
  // before relying on this, since guessing the wrong shape here would
  // have silently always evaluated to false.
  return await unlinkAdditionalAccount(db, discordUserId, defaultAccount.rows[0].player_controller_id);
}

// ─── Multi-account linking (console.discord_account_links) — FINDING-LINK-6 ──
//
// Independent of, and additive to, the single-link functions above. See
// migrateDiscordAdapterSchema()'s comment for why both tables coexist,
// and for why this project's own state lives in the console schema
// rather than dune.

export async function listLinkedAccounts(db, discordUserId) {
  const result = await db.query(`
    select dal.discord_user_id,
           dal.player_controller_id,
           dal.is_default,
           dal.linked_at,
           coalesce(ps.character_name, '') as character_name,
           coalesce(ps.player_pawn_id::text, '0') as player_pawn_id,
           coalesce(ps.online_status::text, 'Offline') as online_status
    from console.discord_account_links dal
    join dune.player_state ps on ps.player_controller_id::text = dal.player_controller_id
    where dal.discord_user_id = $1
    order by dal.is_default desc, dal.linked_at asc`, [String(discordUserId)]);
  return result.rows;
}

// Links an additional character to a Discord user who may already have
// other linked accounts. Unlike discordPlayerLink() (single-link,
// "on conflict do update" overwrite semantics), this INSERTs a new row and
// throws on a genuine conflict rather than silently replacing anything.
// The first account a user links becomes their default automatically;
// subsequent accounts are not default unless setDefaultLinkedAccount() is
// called.
export async function linkAdditionalAccount(db, discordUserId, playerControllerId) {
  const link = async (tx) => {
    await tx.query(`select pg_advisory_xact_lock(hashtext('link:' || $1::text))`, [playerControllerId]);
    const conflict = await tx.query(`
      select discord_user_id
      from console.discord_account_links
      where player_controller_id = $1
        and discord_user_id <> $2
      for update`, [playerControllerId, String(discordUserId)]);
    if (conflict.rowCount) {
      return { conflict: "character_already_linked" };
    }
    // FINDING-LINK-6 cross-table check: reject if this character is
    // already linked to a DIFFERENT Discord user via the legacy
    // single-link table. See otherTableLinkConflict()'s comment above
    // discordPlayerLink() for why this check exists in both directions.
    if (await otherTableLinkConflict(tx, "discord_player_links", playerControllerId, discordUserId)) {
      return { conflict: "character_already_linked" };
    }
    const existing = await tx.query(`
      select 1 from console.discord_account_links
      where discord_user_id = $1 and player_controller_id = $2`,
      [String(discordUserId), playerControllerId]);
    if (existing.rowCount) {
      return { conflict: "already_linked_to_this_account" };
    }
    // FIX (2026-07-27, per explicit operator direction): phase one is a
    // strict 1:1 relationship (one Discord user, one character, globally)
    // -- the multi-account system itself stays intact and tested, but is
    // gated off from actually letting a user acquire a SECOND, DIFFERENT
    // character for now. Checks BOTH tables: a user with an existing
    // legacy single-link (discord_player_links) for a different character
    // must be rejected here too -- this is the multi-account side of the
    // exact same gate added to linkPlayerProvider() (linkProvider.js) for
    // the single-link side. Re-linking the SAME character via the other
    // table is not reachable in practice (a character with a Steam ID on
    // file always takes the Steam-link path exclusively, per
    // characterHasSteamId()'s check in linkPlayerProvider() -- there is no
    // real flow that links the same character via both tables), so this
    // does not special-case it.
    const existingSingleLink = await tx.query(`
      select player_controller_id from console.discord_player_links
      where discord_user_id = $1 limit 1`, [String(discordUserId)]);
    if (existingSingleLink.rowCount && existingSingleLink.rows[0].player_controller_id !== playerControllerId) {
      return { conflict: "user_already_has_a_character" };
    }
    const hasAnyExisting = await tx.query(`
      select player_controller_id from console.discord_account_links where discord_user_id = $1 limit 1`,
      [String(discordUserId)]);
    if (hasAnyExisting.rowCount && hasAnyExisting.rows[0].player_controller_id !== playerControllerId) {
      return { conflict: "user_already_has_a_character" };
    }
    const shouldBeDefault = true;
    await tx.query(`
      insert into console.discord_account_links (discord_user_id, player_controller_id, is_default)
      values ($1, $2, $3)`, [String(discordUserId), playerControllerId, shouldBeDefault]);
    return { conflict: null };
  };
  const result = typeof db.transaction === "function" ? await db.transaction(link) : await link(db);
  if (result.conflict === "character_already_linked") {
    const error = new Error("This character is already linked to another Discord account.");
    error.code = "character_already_linked";
    error.statusCode = 409;
    throw error;
  }
  if (result.conflict === "already_linked_to_this_account") {
    const error = new Error("This character is already linked to your Discord account.");
    error.code = "already_linked_to_this_account";
    error.statusCode = 409;
    throw error;
  }
  if (result.conflict === "user_already_has_a_character") {
    const existingCharacter = await getLinkedPlayer(db, discordUserId);
    const existingName = existingCharacter?.character_name || "another character";
    const error = new Error(`Your voice already answers to ${existingName} in the eyes of the Landsraad. A soul may not walk two paths in the desert -- use /dune player unlink before you may bind yourself to a new name.`);
    error.code = "user_already_has_a_character";
    error.statusCode = 409;
    throw error;
  }
  return listLinkedAccounts(db, discordUserId);
}

export async function unlinkAdditionalAccount(db, discordUserId, playerControllerId) {
  const unlink = async (tx) => {
    const existing = await tx.query(`
      select is_default from console.discord_account_links
      where discord_user_id = $1 and player_controller_id = $2`,
      [String(discordUserId), playerControllerId]);
    if (!existing.rowCount) return { removed: false };
    await tx.query(`
      delete from console.discord_account_links
      where discord_user_id = $1 and player_controller_id = $2`,
      [String(discordUserId), playerControllerId]);
    // If the removed account was the default, promote the next-oldest
    // remaining link (if any) to default so the user always has at most
    // one unambiguous default rather than none, as long as they still
    // have at least one linked account.
    if (existing.rows[0].is_default) {
      await tx.query(`
        update console.discord_account_links
        set is_default = true
        where id = (
          select id from console.discord_account_links
          where discord_user_id = $1
          order by linked_at asc
          limit 1
        )`, [String(discordUserId)]);
    }
    return { removed: true };
  };
  const result = typeof db.transaction === "function" ? await db.transaction(unlink) : await unlink(db);
  return result.removed;
}

export async function setDefaultLinkedAccount(db, discordUserId, playerControllerId) {
  const setDefault = async (tx) => {
    const existing = await tx.query(`
      select 1 from console.discord_account_links
      where discord_user_id = $1 and player_controller_id = $2`,
      [String(discordUserId), playerControllerId]);
    if (!existing.rowCount) return { found: false };
    await tx.query(`
      update console.discord_account_links set is_default = false
      where discord_user_id = $1 and is_default`, [String(discordUserId)]);
    await tx.query(`
      update console.discord_account_links set is_default = true
      where discord_user_id = $1 and player_controller_id = $2`,
      [String(discordUserId), playerControllerId]);
    return { found: true };
  };
  const result = typeof db.transaction === "function" ? await db.transaction(setDefault) : await setDefault(db);
  return result.found;
}

// Guild grants (issue #696) -- enable/disable a linked character in one
// specific Discord guild, independent of every other guild that character
// link is also visible in. Returns { found: false } if the character isn't
// linked to this Discord user at all (caller must link it first via
// linkAdditionalAccount()); a row in discord_account_link_guild_state is
// only ever created for an EXPLICIT enable/disable/default call -- a
// character with no row is implicitly enabled (see the migration's own
// comment for why a missing row and enabled=true must read identically).
//
// Disabling a character that is currently this guild's default clears the
// default too -- a disabled character silently remaining "the" default for
// commands that resolve "your character" with no argument would be a real,
// confusing bug: those commands would keep resolving to a character the
// user explicitly turned off in this guild.
export async function setGuildCharacterEnabled(db, discordUserId, guildId, playerControllerId, enabled) {
  const setEnabled = async (tx) => {
    const existingLink = await tx.query(`
      select 1 from console.discord_account_links
      where discord_user_id = $1 and player_controller_id = $2`,
      [String(discordUserId), playerControllerId]);
    if (!existingLink.rowCount) return { found: false };
    await tx.query(`
      insert into console.discord_account_link_guild_state
        (discord_user_id, guild_id, player_controller_id, enabled, updated_at)
      values ($1, $2, $3, $4, now())
      on conflict (discord_user_id, guild_id, player_controller_id)
      do update set enabled = excluded.enabled, updated_at = excluded.updated_at`,
      [String(discordUserId), String(guildId), playerControllerId, Boolean(enabled)]);
    if (!enabled) {
      await tx.query(`
        update console.discord_account_link_guild_state
        set is_default = false, updated_at = now()
        where discord_user_id = $1 and guild_id = $2 and player_controller_id = $3 and is_default`,
        [String(discordUserId), String(guildId), playerControllerId]);
    }
    return { found: true };
  };
  const result = typeof db.transaction === "function" ? await db.transaction(setEnabled) : await setEnabled(db);
  return result.found;
}

// Setting a character as this guild's default also enables it here --
// a disabled default would be self-contradictory (nothing could ever
// resolve "your character" to it while also correctly excluding it from
// "your enabled characters in this guild" listings), so this is the one
// path allowed to silently flip enabled back to true rather than requiring
// a separate /dune player enable call first.
export async function setDefaultLinkedAccountForGuild(db, discordUserId, guildId, playerControllerId) {
  const setDefault = async (tx) => {
    const existingLink = await tx.query(`
      select 1 from console.discord_account_links
      where discord_user_id = $1 and player_controller_id = $2`,
      [String(discordUserId), playerControllerId]);
    if (!existingLink.rowCount) return { found: false };
    await tx.query(`
      update console.discord_account_link_guild_state set is_default = false, updated_at = now()
      where discord_user_id = $1 and guild_id = $2 and is_default`,
      [String(discordUserId), String(guildId)]);
    await tx.query(`
      insert into console.discord_account_link_guild_state
        (discord_user_id, guild_id, player_controller_id, enabled, is_default, updated_at)
      values ($1, $2, $3, true, true, now())
      on conflict (discord_user_id, guild_id, player_controller_id)
      do update set enabled = true, is_default = true, updated_at = excluded.updated_at`,
      [String(discordUserId), String(guildId), playerControllerId]);
    return { found: true };
  };
  const result = typeof db.transaction === "function" ? await db.transaction(setDefault) : await setDefault(db);
  return result.found;
}

export async function createPendingAccountLink(db, discordUserId, playerControllerId, characterName, code, expiresAt) {
  const create = async (tx) => {
    await tx.query(`
      delete from console.discord_pending_account_links
      where discord_user_id = $1 and player_controller_id = $2`,
      [String(discordUserId), playerControllerId]);
    const result = await tx.query(`
      insert into console.discord_pending_account_links (code, discord_user_id, player_controller_id, character_name, expires_at)
      values ($1, $2, $3, $4, $5)
      on conflict (code) do nothing`, [code, String(discordUserId), playerControllerId, characterName, expiresAt]);
    return result.rowCount === 1;
  };
  if (typeof db.transaction === "function") return db.transaction(create);
  return create(db);
}

export async function deletePendingAccountLink(db, discordUserId, code) {
  const result = await db.query(`
    delete from console.discord_pending_account_links
    where discord_user_id = $1 and code = $2`, [String(discordUserId), code]);
  return result.rowCount || 0;
}

export async function consumePendingAccountLink(db, discordUserId, code) {
  const result = await db.query(`
    delete from console.discord_pending_account_links
    where code = $1
      and discord_user_id = $2
      and expires_at > now()
    returning discord_user_id, player_controller_id, character_name`, [code, String(discordUserId)]);
  return result.rows[0] || null;
}

// FIX (2026-07-27, found via a real live user report immediately after
// the building display-name fix shipped): a Water Shipper Door and a
// Blood Purifier both showed up in this player's real storage listing,
// despite neither one being a storage container in-game at all -- a
// Blood Purifier's real function is water extraction (confirmed via
// dune.gaming.tools: "Water Capacity 1000", no "Inventory Slot
// Capacity" field at all, unlike every genuine storage/fabricator
// placeable which does have one), and a cosmetic door obviously has no
// inventory. Root cause: this query LEFT JOINs dune.inventories, so
// every owned placeable is returned regardless of whether it actually
// has a dune.inventories row -- confirmed live via direct query showing
// both the Door and the Blood Purifier have zero rows in
// dune.inventories (inventory_id is null), while the three genuine
// containers (Sub-Fief Console, Small Storage Container, Fabricator)
// each have at least one. Added an EXISTS filter requiring at least one
// real dune.inventories row for the placeable before it's considered a
// "container" at all -- this is a correctness fix at the data-selection
// level, not a display-name issue, and is independent of (but was only
// discovered because of) the building display-name fix above.
export async function playerOwnedStorageQuery(db, playerControllerId) {
  const result = await db.query(`
    select p.id,
           coalesce(max(case when pa.actor_name not like '##%' and pa.actor_name <> 'None' then pa.actor_name end), p.building_type) as name,
           p.building_type as class,
           coalesce(a.map, '') as map,
           count(i.id)::int as item_count
    from dune.placeables p
    left join dune.actors a on a.id = p.id
    left join dune.inventories inv on inv.actor_id = p.id
    left join dune.items i on i.inventory_id = inv.id
    left join dune.actor_fgl_entities afe on afe.entity_id = p.owner_entity_id
    left join dune.permission_actor_rank par on par.permission_actor_id = afe.actor_id
    left join dune.permission_actor pa on pa.actor_id = par.permission_actor_id
    where par.player_id = $1
      and par.rank = 1
      and p.is_hologram = false
      and p.owner_entity_id is not null
      and p.owner_entity_id != 0
      and exists (select 1 from dune.inventories inv2 where inv2.actor_id = p.id)
    group by p.id, p.building_type, a.map
    order by p.id`, [playerControllerId]);
  return { rows: result.rows };
}

export async function guildStorageQuery(db, playerControllerId) {
  const result = await db.query(`
    select p.id,
           coalesce(max(case when pa.actor_name not like '##%' and pa.actor_name <> 'None' then pa.actor_name end), p.building_type) as name,
           p.building_type as class,
           coalesce(a.map, '') as map,
           count(i.id)::int as item_count
    from dune.placeables p
    left join dune.actors a on a.id = p.id
    left join dune.inventories inv on inv.actor_id = p.id
    left join dune.items i on i.inventory_id = inv.id
    left join dune.actor_fgl_entities afe on afe.entity_id = p.owner_entity_id
    left join dune.permission_actor_rank par on par.permission_actor_id = afe.actor_id
    left join dune.guild_members gm on gm.player_id = par.player_id
    left join dune.guild_members self_gm on self_gm.player_id = $1
    left join dune.permission_actor pa on pa.actor_id = par.permission_actor_id
    where gm.guild_id = self_gm.guild_id
      and p.is_hologram = false
      and p.owner_entity_id is not null
      and p.owner_entity_id != 0
      and exists (select 1 from dune.inventories inv2 where inv2.actor_id = p.id)
    group by p.id, p.building_type, a.map
    order by p.id`, [playerControllerId]);
  return { rows: result.rows };
}

// FIX (2026-07-27, found via a real live user report on /dune player
// storage showing "No owned storage containers found" despite a real
// base with real containers): this previously returned only
// container_id, with no container name or map at all. The Discord
// bot's formatFindEmbed has always expected each result to carry
// container_name and map (to answer "search found it, but WHICH
// container, on WHICH map") -- Core never actually supplied either
// field, so results were consistently gutted of exactly the context
// a player needs to go retrieve the item. Added the same
// name-resolution join (permission_actor / actor_name, falling back to
// building_type) and map join already used by
// playerOwnedStorageQuery()/guildStorageQuery() above, so a search
// result and a storage listing describe a container identically.
export async function searchItemsInContainers(db, { playerControllerId, query, scope = "owned" }) {
  const searchTerm = `%${String(query).trim()}%`;

  if (scope === "owned") {
    const result = await db.query(`
      select i.id,
             i.template_id,
             i.stack_size,
             i.quality_level,
             i.inventory_id,
             inv.actor_id as container_id,
             coalesce(max(case when pa.actor_name not like '##%' and pa.actor_name <> 'None' then pa.actor_name end), p.building_type) as container_name,
             coalesce(a.map, '') as map,
             coalesce(
               nullif((max(i.stats->'FItemStackAndDurabilityStats'->1->>'CurrentDurability')), null),
               null
             ) as current_durability,
             coalesce(
               nullif((max(i.stats->'FItemStackAndDurabilityStats'->1->>'MaxDurability'))::numeric, 0),
               nullif((max(i.stats->'FItemStackAndDurabilityStats'->1->>'DecayedMaxDurability'))::numeric, 0),
               null
             ) as max_durability
      from dune.items i
      join dune.inventories inv on i.inventory_id = inv.id
      join dune.placeables p on p.id = inv.actor_id
      left join dune.actors a on a.id = p.id
      left join dune.actor_fgl_entities afe on afe.entity_id = p.owner_entity_id
      left join dune.permission_actor_rank par on par.permission_actor_id = afe.actor_id
      left join dune.permission_actor pa on pa.actor_id = par.permission_actor_id
      where par.player_id = $1
        and par.rank = 1
        and i.template_id ilike $2
      group by i.id, i.template_id, i.stack_size, i.quality_level, i.inventory_id, inv.actor_id, p.building_type, a.map
      order by i.template_id
      limit 200`, [playerControllerId, searchTerm]);
    return { rows: result.rows };
  }

  if (scope === "guild") {
    const result = await db.query(`
      select i.id,
             i.template_id,
             i.stack_size,
             i.quality_level,
             i.inventory_id,
             inv.actor_id as container_id,
             coalesce(max(case when pa.actor_name not like '##%' and pa.actor_name <> 'None' then pa.actor_name end), p.building_type) as container_name,
             coalesce(a.map, '') as map,
             coalesce(
               nullif((max(i.stats->'FItemStackAndDurabilityStats'->1->>'CurrentDurability')), null),
               null
             ) as current_durability,
             coalesce(
               nullif((max(i.stats->'FItemStackAndDurabilityStats'->1->>'MaxDurability'))::numeric, 0),
               nullif((max(i.stats->'FItemStackAndDurabilityStats'->1->>'DecayedMaxDurability'))::numeric, 0),
               null
             ) as max_durability
      from dune.items i
      join dune.inventories inv on i.inventory_id = inv.id
      join dune.placeables p on p.id = inv.actor_id
      left join dune.actors a on a.id = p.id
      left join dune.actor_fgl_entities afe on afe.entity_id = p.owner_entity_id
      left join dune.permission_actor_rank par on par.permission_actor_id = afe.actor_id
      left join dune.guild_members gm on gm.player_id = par.player_id
      left join dune.guild_members self_gm on self_gm.player_id = $1
      left join dune.permission_actor pa on pa.actor_id = par.permission_actor_id
      where gm.guild_id = self_gm.guild_id
        and i.template_id ilike $2
      group by i.id, i.template_id, i.stack_size, i.quality_level, i.inventory_id, inv.actor_id, p.building_type, a.map
      order by i.template_id
      limit 200`, [playerControllerId, searchTerm]);
    return { rows: result.rows };
  }

  throw new Error(`Unsupported search scope: ${scope}. Use "owned" or "guild".`);
}

export async function searchItemsInPlayerInventory(db, playerPawnId, query) {
  const searchTerm = `%${String(query).trim()}%`;
  const result = await db.query(`
    select i.id,
           i.template_id,
           i.stack_size,
           i.quality_level,
           i.position_index,
           i.inventory_id,
           coalesce(
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'CurrentDurability'), null),
             null
           ) as current_durability,
           coalesce(
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'MaxDurability')::numeric, 0),
             nullif((i.stats->'FItemStackAndDurabilityStats'->1->>'DecayedMaxDurability')::numeric, 0),
             null
           ) as max_durability
    from dune.items i
    join dune.inventories inv on i.inventory_id = inv.id
    where inv.actor_id = $1
      and i.template_id ilike $2
    order by i.template_id
    limit 200`, [intParam(playerPawnId, "player pawn id", 1), searchTerm]);
  return { rows: result.rows };
}

export async function createPendingLink(db, discordUserId, playerControllerId, characterName, code, expiresAt) {
  const create = async (tx) => {
    await tx.query(`
      delete from console.discord_pending_links
      where discord_user_id = $1`, [String(discordUserId)]);
    const result = await tx.query(`
      insert into console.discord_pending_links (code, discord_user_id, player_controller_id, character_name, expires_at)
      values ($1, $2, $3, $4, $5)
      on conflict (code) do nothing`, [code, String(discordUserId), playerControllerId, characterName, expiresAt]);
    return result.rowCount === 1;
  };
  if (typeof db.transaction === "function") return db.transaction(create);
  return create(db);
}

export async function deletePendingLink(db, discordUserId, code) {
  const result = await db.query(`
    delete from console.discord_pending_links
    where discord_user_id = $1 and code = $2`, [String(discordUserId), code]);
  return result.rowCount || 0;
}

export async function consumePendingLink(db, discordUserId, code) {
  const result = await db.query(`
    delete from console.discord_pending_links
    where code = $1
      and discord_user_id = $2
      and expires_at > now()
    returning discord_user_id, player_controller_id, character_name`, [code, String(discordUserId)]);
  return result.rows[0] || null;
}

export async function cleanupExpiredPendingLinks(db) {
  const result = await db.query("delete from console.discord_pending_links where expires_at <= now()");
  return result.rowCount;
}
