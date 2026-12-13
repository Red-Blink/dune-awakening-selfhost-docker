// Server Transfer Import: moves players and bases from another Dune:
// Awakening server database (typically a CubeCoders AMP instance) into this
// one. The source is only ever read: plain queries run with
// default_transaction_read_only, and the game's export functions (which need
// temporary tables) run in a transaction that is always rolled back.
//
// Flow: analyzeServerTransfer() compares both databases and returns a plan
// proposal (FLS-id conflicts, transferable inventory/progression, base
// overlaps and a free position for each base). applyServerTransfer() executes
// the plan the operator confirmed, in one local transaction, so a failure or a
// dry run leaves this server untouched.

import pg from "pg";
import { BaseBackupError, exportLiveBase, importBaseBackup } from "./baseBackups.js";
import { baseTransferCoins, captureTransferProfile, ensureServerActivity, recordTransferActivity } from "./services/serverActivity.js";
import { inventoryVolumeState, permissionSystemCustodian, quantityThatFitsByVolume, resolvedItemUnitVolume } from "./duneDb.js";
import { ensureCarePackageServerPersona } from "./carePackage.js";
import { CARE_PACKAGE_SERVER_PERSONA } from "./systemPersonas.js";
import { redactDbError } from "./db.js";
import { clampInt } from "./jsonStore.js";
import {
  CREATE_SUPPLEMENT_CATEGORIES,
  ensureLedger,
  normalizeSyncCategories,
  planCharacterSync,
  readCharacterState,
  readLedger,
  recordLedger,
  sourceIdentity,
  sourceIsNewer,
  SYNC_CATEGORIES,
  writeCharacterSync
} from "./characterSync.js";

const { Pool } = pg;

export const DEFAULT_SOURCE = Object.freeze({ host: "127.0.0.1", port: 15532, database: "dune", user: "postgres" });

// Inventory containers of a player pawn, by dune.inventories.inventory_type.
export const INVENTORY_LABELS = Object.freeze({
  0: "Backpack",
  1: "Worn gear",
  15: "Loadout",
  30: "Unique schematics",
  14: "Emotes",
  27: "Emotes"
});
// Slot-bound containers: an item keeps its slot or falls back to the backpack.
const SLOT_INVENTORY_TYPES = new Set([1, 15]);
// Unlock-style containers: an item the character already has is skipped.
const UNIQUE_INVENTORY_TYPES = new Set([14, 27, 30]);
const TRANSFERABLE_INVENTORY_TYPES = [0, 1, 15, 30, 14, 27];
const BACKPACK = 0;

// System personas (GM, Server, MOTD) live in this controller id range.
const PERSONA_CONTROLLER_MIN = 900000000;
const PERSONA_CONTROLLER_MAX = 900009999;

// Base footprint: the land claim circle, or the farthest building piece plus a
// margin when pieces reach beyond it.
const FOOTPRINT_MARGIN = 1000;
const DEFAULT_CLAIM_RADIUS = 6500;
export const PLACEMENT_STEP = 2000;
export const PLACEMENT_MAX_RINGS = 75;
// Statement timeout for a transfer run, 1 s - 1 h. A blank value means unset;
// clampInt alone would read "" as 0 -> the minimum.
export function transferTimeoutMs() {
  return clampInt(process.env.ADMIN_SERVER_TRANSFER_TIMEOUT_MS?.trim() || undefined, 300000, 1000, 3600000);
}

// Same shape as BaseBackupError, so the HTTP layer maps both the same way.
export class ServerTransferError extends BaseBackupError {
  constructor(message, options = {}) {
    super(message, options);
    this.name = "ServerTransferError";
  }
}

// ---------------------------------------------------------------------------
// Source connection

// Operator defaults (.env ADMIN_TRANSFER_SOURCE_*) over the AMP defaults.
export function sourceDefaults(env = process.env) {
  const { password, ...defaults } = normalizeSourceSettings({
    host: env.ADMIN_TRANSFER_SOURCE_HOST?.trim() || undefined,
    port: env.ADMIN_TRANSFER_SOURCE_PORT?.trim() || undefined,
    database: env.ADMIN_TRANSFER_SOURCE_DATABASE?.trim() || undefined,
    user: env.ADMIN_TRANSFER_SOURCE_USER?.trim() || undefined
  }, DEFAULT_SOURCE);
  return defaults;
}

export function normalizeSourceSettings(input = {}, defaults = sourceDefaults()) {
  const host = String(input.host ?? defaults.host).trim();
  const port = Number(input.port ?? defaults.port);
  const database = String(input.database ?? defaults.database).trim();
  const user = String(input.user ?? defaults.user).trim();
  const password = input.password == null ? "" : String(input.password);
  if (!/^[A-Za-z0-9._:-]{1,253}$/.test(host)) throw new ServerTransferError("Invalid source host.");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ServerTransferError("Invalid source port.");
  if (!/^[A-Za-z0-9_-]{1,63}$/.test(database)) throw new ServerTransferError("Invalid source database name.");
  if (!/^[A-Za-z0-9_-]{1,63}$/.test(user)) throw new ServerTransferError("Invalid source database user.");
  if (password.length > 512) throw new ServerTransferError("Source password is too long.");
  return { host, port, database, user, password };
}

// A db-shaped wrapper ({query, transaction}) around the source server, usable
// by the base backup exporter. Nothing it runs is ever committed.
export function openSourceDb(settings, { PoolImpl = Pool } = {}) {
  const pool = new PoolImpl({
    ...settings,
    password: settings.password || undefined,
    max: 2,
    application_name: "dune-console-server-transfer",
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 5000,
    statement_timeout: transferTimeoutMs(),
    query_timeout: transferTimeoutMs() + 5000,
    options: "-c default_transaction_read_only=on -c search_path=dune,public"
  });
  pool.on?.("error", () => {});
  // An unreachable source gets its own code: the UI explains the AMP
  // loopback-only listener instead of a generic "Postgres is not running".
  const wrapError = (error) => {
    const unreachable = ["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ETIMEDOUT", "EAI_AGAIN"].includes(error?.code)
      || /timeout expired|Connection terminated due to connection timeout/i.test(String(error?.message || ""));
    if (unreachable) {
      return new ServerTransferError(`The source database at ${settings.host}:${settings.port} cannot be reached (${error?.code || "timeout"}).`, {
        statusCode: 502, code: "source_unreachable", details: { host: settings.host, port: settings.port }
      });
    }
    return new ServerTransferError(`Source database: ${redactDbError(error)}`, { statusCode: 502, code: "source_error" });
  };
  return {
    async query(text, values = []) {
      try { return await pool.query(text, values); } catch (error) { throw wrapError(error); }
    },
    // Read-write only for pg_temp: the export helpers stage rows in a
    // temporary table. Always rolled back, whatever fn does.
    async transaction(fn) {
      let client;
      try { client = await pool.connect(); } catch (error) { throw wrapError(error); }
      try {
        await client.query("begin read write");
        return await fn({ query: (text, values = []) => client.query(text, values) });
      } catch (error) {
        throw error instanceof ServerTransferError ? error : wrapError(error);
      } finally {
        try { await client.query("rollback"); } catch {}
        client.release();
      }
    },
    close: () => pool.end()
  };
}

// ---------------------------------------------------------------------------
// Which database is down? Both are checked separately so the operator sees
// whether this server (target) or the AMP server (source) is the problem.

// { state: "ok" | "down" } for this server's own game database.
export async function probeTarget(db) {
  try {
    await db.query("select 1 from dune.applied_patches limit 1");
    return { state: "ok" };
  } catch (error) {
    return { state: "down", detail: redactDbError(error) };
  }
}

// { state: "ok" | "unreachable" | "error" } for the source database.
export async function probeSource(source) {
  try {
    await source.query("select 1 from dune.applied_patches limit 1");
    return { state: "ok" };
  } catch (error) {
    return { state: error?.code === "source_unreachable" ? "unreachable" : "error", detail: String(error?.message || "") };
  }
}

export function databasesUnavailable(databases) {
  const down = [];
  if (databases.target.state !== "ok") down.push("Dune Docker database (target)");
  if (databases.source.state !== "ok") down.push("source database");
  return new ServerTransferError(`Not available: ${down.join(" and ")}.`, { statusCode: 503, code: "databases_unavailable", details: { databases } });
}

// ---------------------------------------------------------------------------
// Reading one server (same SQL on source and target)

const PLAYERS_SQL = `
  select upper(a."user") as fls,
         coalesce(ps.character_name, '') as character_name,
         ps.id::text as character_id,
         ps.player_controller_id::text as controller_id,
         ps.player_pawn_id::text as pawn_id,
         coalesce(ps.online_status::text, 'Offline') as online_status,
         coalesce(pawn.dimension_index, 0) as dimension_index,
         ps.last_login_time
  from dune.player_state ps
  join dune.accounts a on a.id = ps.account_id
  left join dune.actors pawn on pawn.id = ps.player_pawn_id
  where ps.character_state::text = 'Active'
    and ps.player_controller_id not between ${PERSONA_CONTROLLER_MIN} and ${PERSONA_CONTROLLER_MAX}
  order by lower(coalesce(ps.character_name, '')), a."user"`;

const BASES_SQL = `
  with totem as (
    select t.id, a.map, a.partition_id, a.dimension_index,
           (a.transform).location.x as x, (a.transform).location.y as y, (a.transform).location.z as z,
           af.entity_id,
           coalesce((f.components -> 'FTotemLandclaimComponent' -> 1 ->> 'm_BoundingCircleRadius')::float8, 0) as claim_radius
    from dune.totems t
    join dune.actors a on a.id = t.id
    left join dune.actor_fgl_entities af on af.actor_id = t.id and af.slot_name = 'Actor'
    left join dune.fgl_entities f on f.entity_id = af.entity_id
    where a.partition_id is not null
      and coalesce(a.state::text, 'Default') <> 'BaseBackup'
      and a.transform is not null
  )
  select t.id::text as totem_id, t.map, t.partition_id::text as partition_id,
         coalesce(t.dimension_index, 0) as dimension_index,
         wp.map as partition_map,
         t.x, t.y, t.z, t.claim_radius,
         coalesce(nullif(regexp_replace(pa.actor_name, '^##', ''), ''), 'Base ' || t.id) as name,
         owner.controller_id, owner.fls, owner.character_name as owner_name,
         pieces.building_id::text as building_id,
         coalesce(pieces.count, 0)::int as pieces,
         coalesce(pieces.extent, 0)::float8 as extent,
         coalesce(plc.count, 0)::int as placeables
  from totem t
  left join dune.world_partition wp on wp.partition_id = t.partition_id
  left join dune.permission_actor pa on pa.actor_id = t.id
  left join lateral (
    select r.player_id::text as controller_id, upper(ac."user") as fls, ps.character_name
    from dune.permission_actor_rank r
    left join dune.player_state ps on ps.player_controller_id = r.player_id
    left join dune.accounts ac on ac.id = ps.account_id
    where r.permission_actor_id = t.id and r.rank = 1
    order by r.player_id limit 1
  ) owner on true
  left join lateral (
    select count(*) as count, min(bi.building_id) as building_id,
           max(sqrt(power(bi.transform[array_lower(bi.transform, 1)] - t.x, 2)
                  + power(bi.transform[array_lower(bi.transform, 1) + 1] - t.y, 2))) as extent
    from dune.building_instances bi
    where bi.owner_entity_id = t.entity_id
  ) pieces on true
  left join lateral (
    select count(*) as count from dune.placeables p where p.owner_entity_id = t.entity_id
  ) plc on true
  order by t.id`;

const PATCHES_SQL = `
  select md5(coalesce(string_agg("name", ',' order by "name"), '')) as checksum,
         count(*)::int as count
  from dune.applied_patches`;

const PARTITIONS_SQL = `
  select partition_id::text as partition_id, map, coalesce(dimension_index, 0) as dimension_index
  from dune.world_partition`;

// This server's own game database: when it is down (battlegroup stopped), say
// so instead of a generic connection error that reads like the source failed.
async function readTargetServer(db) {
  try {
    return await readServer(db);
  } catch (error) {
    if (/ECONNREFUSED|Postgres is not running|database restore|terminating connection|the database system is (starting|shutting) up/i.test(String(error?.message || ""))) {
      throw new ServerTransferError("This server's own game database is not running. Start the server (Server Control) and try again.", { statusCode: 503, code: "target_unavailable" });
    }
    throw error;
  }
}

async function readServer(db) {
  const [players, bases, patches, partitions] = await Promise.all([
    db.query(PLAYERS_SQL), db.query(BASES_SQL), db.query(PATCHES_SQL), db.query(PARTITIONS_SQL)
  ]);
  return {
    players: players.rows,
    bases: bases.rows.map(normalizeBase),
    patches: patches.rows[0] || { checksum: "", count: 0 },
    partitions: partitions.rows
  };
}

function normalizeBase(row) {
  const claimRadius = Number(row.claim_radius) || 0;
  const extent = Number(row.extent) || 0;
  return {
    totemId: String(row.totem_id),
    buildingId: row.building_id == null ? null : String(row.building_id),
    name: String(row.name || ""),
    map: String(row.map || ""),
    partitionId: row.partition_id == null ? null : String(row.partition_id),
    partitionMap: row.partition_map || null,
    dimensionIndex: Number(row.dimension_index) || 0,
    location: { x: Number(row.x), y: Number(row.y), z: Number(row.z) },
    claimRadius,
    footprint: baseFootprint(claimRadius, extent),
    owner: row.controller_id ? { controllerId: String(row.controller_id), fls: row.fls || null, name: row.owner_name || "" } : null,
    pieces: Number(row.pieces) || 0,
    placeables: Number(row.placeables) || 0
  };
}

export function baseFootprint(claimRadius, extent) {
  const claim = claimRadius > 0 ? claimRadius : DEFAULT_CLAIM_RADIUS;
  return Math.max(claim, extent > 0 ? extent + FOOTPRINT_MARGIN : 0);
}

// ---------------------------------------------------------------------------
// Overlap check and placement

function sameArea(a, b) {
  return a.map === b.map && (a.dimensionIndex || 0) === (b.dimensionIndex || 0);
}

export function findOverlaps(base, location, obstacles) {
  const hits = [];
  for (const other of obstacles) {
    if (!sameArea(base, other)) continue;
    const distance = Math.hypot(location.x - other.location.x, location.y - other.location.y);
    const required = base.footprint + other.footprint;
    if (distance < required) {
      hits.push({ totemId: other.totemId, name: other.name, origin: other.origin || "target", distance: Math.round(distance), required: Math.round(required) });
    }
  }
  return hits;
}

// Nearest overlap-free spot on growing rings around the original position.
// Height is kept: the game re-settles nothing, so the operator is warned when
// a base had to move.
// Where a moved base may go: away from the target's bases and moved imports
// (`obstacles`), and also away from every other imported base's position.
export function placementObstacles(base, obstacles, sourceBases) {
  return [...obstacles, ...sourceBases.filter((b) => b.totemId !== base.totemId)];
}

export function findFreePosition(base, obstacles, { step = PLACEMENT_STEP, maxRings = PLACEMENT_MAX_RINGS } = {}) {
  const origin = base.location;
  if (!findOverlaps(base, origin, obstacles).length) return { ...origin, moved: 0, offset: { x: 0, y: 0 } };
  for (let ring = 1; ring <= maxRings; ring += 1) {
    const radius = ring * step;
    const samples = Math.max(8, Math.ceil((2 * Math.PI * radius) / step));
    for (let k = 0; k < samples; k += 1) {
      const angle = (2 * Math.PI * k) / samples;
      const candidate = { x: origin.x + radius * Math.cos(angle), y: origin.y + radius * Math.sin(angle), z: origin.z };
      if (!findOverlaps(base, candidate, obstacles).length) {
        return {
          x: round2(candidate.x),
          y: round2(candidate.y),
          z: origin.z,
          moved: Math.round(radius),
          offset: { x: round2(candidate.x - origin.x), y: round2(candidate.y - origin.y) }
        };
      }
    }
  }
  return null;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function targetPartitionFor(base, sourcePartitions, targetPartitions) {
  const sourcePartition = sourcePartitions.find((p) => String(p.partition_id) === String(base.partitionId));
  const map = sourcePartition?.map || base.partitionMap;
  if (!map) return null;
  const dimension = sourcePartition ? Number(sourcePartition.dimension_index) || 0 : base.dimensionIndex;
  const match = targetPartitions.find((p) => p.map === map && (Number(p.dimension_index) || 0) === dimension);
  return match ? { partitionId: String(match.partition_id), map: match.map, dimensionIndex: dimension } : null;
}

// ---------------------------------------------------------------------------
// Per-player transfer details (only for players that already exist here)

async function sourceCharacterDetails(source, pawnId, controllerId, characterId) {
  const [items, level, intel, specs, keystones, sets] = await Promise.all([
    source.query(`
      select it.id::text as id, it.template_id, it.stack_size::text as stack_size,
             coalesce(it.quality_level, 0)::int as quality_level, inv.inventory_type, it.position_index::int as position_index
      from dune.items it
      join dune.inventories inv on inv.id = it.inventory_id
      where inv.actor_id = $1::bigint and inv.inventory_type = any($2::int[])
      order by inv.inventory_type, it.position_index, it.id`, [pawnId, TRANSFERABLE_INVENTORY_TYPES]),
    source.query(`
      select (fe.components -> 'FLevelComponent' -> 1 ->> 'TotalXPEarned')::bigint as xp,
             (fe.components -> 'FLevelComponent' -> 1 ->> 'TotalSkillPoints')::int as skill_points,
             (fe.components -> 'FLevelComponent' -> 1 ->> 'UnspentSkillPoints')::int as unspent,
             (select count(*)::int from jsonb_each(fe.components -> 'FLevelComponent' -> 1 -> 'ModuleData') m(k, v)
               where coalesce((v ->> 'SkillPointsSpent')::int, 0) > 0) as skills_learned
      from dune.fgl_entities fe
      join dune.actor_fgl_entities afe on afe.entity_id = fe.entity_id
      where afe.slot_name = 'DuneCharacter' and afe.actor_id = $1::bigint
      limit 1`, [pawnId]),
    source.query(`select (properties -> 'TechKnowledgePlayerComponent' ->> 'm_TechKnowledgePoints')::bigint as intel
      from dune.actors where id = $1::bigint`, [pawnId]),
    source.query(`select track_type::text as track, xp_amount, level from dune.specialization_tracks where player_id = $1::bigint order by 1`, [controllerId]),
    source.query(`select count(*)::int as count from dune.purchased_specialization_keystones where player_id = $1::bigint`, [controllerId]),
    source.query(`select coalesce(cardinality(learned_building_sets), 0)::int as count from dune.building_progression where character_id = $1::bigint`, [characterId])
  ]);
  const lv = level.rows[0] || {};
  return {
    items: items.rows.map((row) => ({
      id: row.id,
      templateId: row.template_id,
      stackSize: row.stack_size,
      quality: row.quality_level,
      inventoryType: Number(row.inventory_type),
      inventory: INVENTORY_LABELS[row.inventory_type] || `Inventory ${row.inventory_type}`
    })),
    progression: {
      xp: Number(lv.xp || 0),
      skillPoints: Number(lv.skill_points || 0),
      unspentSkillPoints: Number(lv.unspent || 0),
      skillsLearned: Number(lv.skills_learned || 0),
      intel: Number(intel.rows[0]?.intel || 0),
      specializations: specs.rows.map((row) => ({ track: row.track, xp: Number(row.xp_amount || 0), level: Number(row.level || 0) })),
      keystones: Number(keystones.rows[0]?.count || 0),
      buildingSets: Number(sets.rows[0]?.count || 0)
    }
  };
}

// ---------------------------------------------------------------------------
// Analysis

function isOnline(status) {
  return String(status).toLowerCase() !== "offline";
}

function loginText(value) {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function destinationCharacter(row) {
  return {
    characterName: row.character_name,
    characterId: row.character_id,
    pawnId: row.pawn_id,
    controllerId: row.controller_id,
    online: isOnline(row.online_status),
    lastLogin: loginText(row.last_login_time)
  };
}

// Sync preview for a player that exists on both servers: what a sync of all
// categories would add or update here, per category.
async function syncPreview(source, target, sourceIds, existing, ledgerItems, sourceLastLogin) {
  const [src, dst] = await Promise.all([
    readCharacterState(source, sourceIds, { items: true, inventoryTypes: TRANSFERABLE_INVENTORY_TYPES }),
    readCharacterState(target, existing)
  ]);
  const plan = planCharacterSync(src, dst, SYNC_CATEGORIES, {
    ledgerItems,
    sourceNewer: sourceIsNewer(sourceLastLogin, existing.lastLogin)
  });
  return { changes: plan.changes, summary: plan.summary, sourceNewer: sourceIsNewer(sourceLastLogin, existing.lastLogin) };
}

// Both servers, players matched by FLS id (upper-cased by the SQL) and bases
// placed in order, each one also avoiding the bases placed before it.
// `details` adds the transferable inventory/progression of players that
// already exist here; apply does not need it.
export async function analyzeServerTransfer(source, target, { details = true } = {}) {
  const [src, dst, sourceKey] = await Promise.all([readServer(source), readTargetServer(target), sourceIdentity(source)]);
  const compatible = Boolean(src.patches.checksum) && src.patches.checksum === dst.patches.checksum;
  const targetByFls = new Map(dst.players.map((p) => [p.fls, p]));
  const ledger = await readLedger(target, sourceKey);

  const players = await Promise.all(src.players.map(async (p) => {
    const existing = targetByFls.get(p.fls) || null;
    const entry = {
      fls: p.fls,
      characterName: p.character_name,
      characterId: p.character_id,
      controllerId: p.controller_id,
      pawnId: p.pawn_id,
      dimensionIndex: Number(p.dimension_index) || 0,
      online: isOnline(p.online_status),
      lastLogin: loginText(p.last_login_time),
      existing: existing ? destinationCharacter(existing) : null,
      previousTransfer: ledger.runs.get(p.fls) || null,
      transferredItems: ledger.items.get(p.fls)?.size || 0
    };
    if (existing && details) {
      Object.assign(entry, await sourceCharacterDetails(source, p.pawn_id, p.controller_id, p.character_id));
      const sourceIds = { characterId: p.character_id, controllerId: p.controller_id, pawnId: p.pawn_id };
      entry.sync = await syncPreview(source, target, sourceIds, entry.existing, ledger.items.get(p.fls) || new Set(), entry.lastLogin);
    }
    return entry;
  }));

  // Source bases that already stand side by side keep their positions: only
  // the target's bases (and imports that had to move) count as obstacles.
  const obstacles = dst.bases.map((b) => ({ ...b, origin: "target" }));
  const bases = src.bases.map((base) => {
    const overlaps = findOverlaps(base, base.location, obstacles);
    const suggested = overlaps.length
      ? findFreePosition(base, placementObstacles(base, obstacles, src.bases))
      : { ...base.location, moved: 0, offset: { x: 0, y: 0 } };
    const ownerOnTarget = base.owner?.fls ? targetByFls.get(base.owner.fls) || null : null;
    if (suggested?.moved) obstacles.push({ ...base, location: suggested, origin: "import" });
    return {
      ...base,
      exportable: Boolean(base.buildingId && base.owner),
      overlaps,
      suggested,
      targetPartition: targetPartitionFor(base, src.partitions, dst.partitions),
      ownerOnTarget: ownerOnTarget ? { characterName: ownerOnTarget.character_name, pawnId: ownerOnTarget.pawn_id } : null,
      previousTransfer: ledger.bases.get(base.totemId) || null
    };
  });

  return {
    ok: true,
    sourceKey,
    compatibility: {
      compatible,
      source: { patchesChecksum: src.patches.checksum, appliedPatches: src.patches.count },
      target: { patchesChecksum: dst.patches.checksum, appliedPatches: dst.patches.count }
    },
    summary: {
      players: players.length,
      existingPlayers: players.filter((p) => p.existing).length,
      newPlayers: players.filter((p) => !p.existing).length,
      previouslyTransferredPlayers: players.filter((p) => p.previousTransfer).length,
      bases: bases.length,
      overlappingBases: bases.filter((b) => b.overlaps.length).length,
      previouslyTransferredBases: bases.filter((b) => b.previousTransfer).length
    },
    players,
    bases,
    targetBases: dst.bases.map(({ totemId, name, map, dimensionIndex, location, footprint }) => ({ totemId, name, map, dimensionIndex, location, footprint }))
  };
}

// ---------------------------------------------------------------------------
// Plan validation

// create: new character with the game's transfer; merge: chosen items and
// progression; sync: everything that is missing or older here (repeatable).
const PLAYER_MODES = new Set(["skip", "create", "merge", "sync"]);
const EXISTING_MODES = new Set(["merge", "sync"]);
const BASE_OWNER_MODES = new Set(["player", "unassigned"]);
const BASE_PLACEMENTS = new Set(["world", "backup"]);
const ID_PATTERN = /^[1-9][0-9]{0,18}$/;

function idList(value, label) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 5000) throw new ServerTransferError(`${label} must be a list.`);
  return [...new Set(value.map((v) => {
    const id = String(v);
    if (!ID_PATTERN.test(id)) throw new ServerTransferError(`Invalid id in ${label}.`);
    return id;
  }))];
}

export function normalizePlan(input = {}) {
  if (!input || typeof input !== "object") throw new ServerTransferError("Transfer plan required.");
  const players = Array.isArray(input.players) ? input.players : [];
  const bases = Array.isArray(input.bases) ? input.bases : [];
  if (players.length > 500 || bases.length > 500) throw new ServerTransferError("The transfer plan is too large.");
  const playerIds = new Set();
  const baseIds = new Set();
  return {
    players: players.map((p) => {
      const fls = String(p?.fls || "").toUpperCase();
      if (!/^[0-9A-F]{8,64}$/.test(fls)) throw new ServerTransferError("Invalid FLS id in the transfer plan.");
      if (playerIds.has(fls)) throw new ServerTransferError("A player appears more than once in the transfer plan.");
      playerIds.add(fls);
      const mode = String(p?.mode || "skip");
      if (!PLAYER_MODES.has(mode)) throw new ServerTransferError(`Invalid player mode "${mode}".`);
      const merge = p?.merge || {};
      const categories = normalizeSyncCategories(p?.sync?.categories);
      if (!categories) throw new ServerTransferError(`Invalid sync categories. Allowed: ${SYNC_CATEGORIES.join(", ")}.`);
      if (mode === "sync" && !categories.length) throw new ServerTransferError("Choose at least one category to sync.");
      return {
        fls,
        mode,
        merge: {
          itemIds: idList(merge.itemIds, "itemIds"),
          progression: merge.progression === true,
          specializations: merge.specializations === true,
          buildingSets: merge.buildingSets === true
        },
        sync: { categories }
      };
    }),
    bases: bases.map((b) => {
      const totemId = String(b?.totemId || "");
      if (!ID_PATTERN.test(totemId)) throw new ServerTransferError("Invalid base id in the transfer plan.");
      if (baseIds.has(totemId)) throw new ServerTransferError("A base appears more than once in the transfer plan.");
      baseIds.add(totemId);
      const owner = String(b?.owner || "unassigned");
      const placement = String(b?.placement || "world");
      if (!BASE_OWNER_MODES.has(owner)) throw new ServerTransferError(`Invalid base owner mode "${owner}".`);
      if (!BASE_PLACEMENTS.has(placement)) throw new ServerTransferError(`Invalid base placement "${placement}".`);
      return { totemId, owner, placement, repeat: b?.repeat === true };
    }),
    dryRun: input.dryRun !== false
  };
}

function guardBaseCopy(base, plan, previousTransfer) {
  if (previousTransfer && !plan.repeat) {
    throw new ServerTransferError(`Base "${base.name}" was already transferred from this source server on ${previousTransfer.at}. Skip it, or confirm a second copy.`, {
      statusCode: 409, code: "base_already_transferred", details: { totemId: plan.totemId, previousTransfer }
    });
  }
}

// Refuse invalid plans before the safety backup or a source export.
function validatePlan(plan, analysis, allowVersionMismatch) {
  if (!analysis.compatibility.compatible && !allowVersionMismatch) {
    throw new ServerTransferError("Source and target run different game database patch levels. Update both servers to the same game build first.", {
      statusCode: 409, code: "version_mismatch", details: analysis.compatibility
    });
  }
  const players = new Map(analysis.players.map((p) => [p.fls, p]));
  const bases = new Map(analysis.bases.map((b) => [b.totemId, b]));
  const created = new Set(plan.players.filter((p) => p.mode === "create").map((p) => p.fls));
  for (const p of plan.players) {
    const info = players.get(p.fls);
    if (!info) throw new ServerTransferError(`Player ${p.fls} was not found on the source server.`, { statusCode: 404, code: "not_found" });
    if (p.mode === "create" && info.existing) throw new ServerTransferError(`${p.fls} already exists on this server; choose "merge" for this player.`, { statusCode: 409, code: "player_exists" });
    if (p.mode === "create" && info.online) throw new ServerTransferError(`${info.characterName || p.fls} is online on the source server. The game only exports offline characters; skip this player or wait until they log out.`, { statusCode: 409, code: "source_online" });
    if (EXISTING_MODES.has(p.mode) && !info.existing) throw new ServerTransferError(`${p.fls} does not exist on this server; choose "create" for this player.`, { statusCode: 409, code: "player_missing" });
    if (p.mode === "sync" && info.online) throw new ServerTransferError(`${info.characterName || p.fls} is online on the source server. A sync compares saved progress; wait until they log out.`, { statusCode: 409, code: "source_online" });
    if (EXISTING_MODES.has(p.mode) && info.existing.online) throw new ServerTransferError(`${info.existing.characterName || p.fls} is online on this server. They must log out before their character can be changed.`, { statusCode: 409, code: "player_online" });
  }
  for (const b of plan.bases) {
    const base = bases.get(b.totemId);
    if (!base) throw new ServerTransferError(`Base ${b.totemId} was not found on the source server.`, { statusCode: 404, code: "not_found" });
    if (!base.buildingId) throw new ServerTransferError(`Base "${base.name}" has no building pieces and cannot be exported.`, { statusCode: 409, code: "base_empty" });
    guardBaseCopy(base, b, base.previousTransfer);
    if (!base.owner) throw new ServerTransferError(`Base "${base.name}" has no owner on the source server, so the game cannot export it. Claim it on the source server first, or copy it as a blueprint.`, { statusCode: 409, code: "base_no_owner" });
    const ownerFls = base.owner?.fls;
    if (b.owner === "player" && !(ownerFls && (players.get(ownerFls)?.existing || created.has(ownerFls)))) {
      throw new ServerTransferError(`Base "${base.name}" has no owner on this server. Transfer its owner too, or import it unassigned.`, { statusCode: 409, code: "owner_missing" });
    }
  }
  return { players, bases };
}

// ---------------------------------------------------------------------------
// Reading the source (all of it happens before the local transaction opens,
// so no lock on this server waits on the network)

async function exportCharacter(source, fls) {
  return source.transaction(async (tx) => {
    const data = (await tx.query("select dune.character_transfer_export($1)::text as data", [fls])).rows[0]?.data;
    if (!data) throw new ServerTransferError(`The source server returned no character data for ${fls}.`, { statusCode: 404, code: "not_found" });
    return data;
  });
}

async function readMergeSource(source, info, merge) {
  const [items, level, intel, tracks, keystones, sets] = await Promise.all([
    merge.itemIds.length ? source.query(`
      select it.id::text as id, it.template_id, it.stack_size::text as stack_size, it.position_index::text as position_index,
             it.acquisition_time::text as acquisition_time, it.stats::text as stats, it.quality_level::text as quality_level,
             it.volume_override, inv.inventory_type
      from dune.items it
      join dune.inventories inv on inv.id = it.inventory_id
      where inv.actor_id = $1::bigint and it.id = any($2::bigint[]) and inv.inventory_type = any($3::int[])`,
    [info.pawnId, merge.itemIds, TRANSFERABLE_INVENTORY_TYPES]) : { rows: [] },
    merge.progression ? source.query(`
      select (fe.components -> 'FLevelComponent')::text as level
      from dune.fgl_entities fe join dune.actor_fgl_entities afe on afe.entity_id = fe.entity_id
      where afe.slot_name = 'DuneCharacter' and afe.actor_id = $1::bigint limit 1`, [info.pawnId]) : { rows: [] },
    merge.progression ? source.query(`
      select (properties -> 'TechKnowledgePlayerComponent' ->> 'm_TechKnowledgePoints') as intel
      from dune.actors where id = $1::bigint`, [info.pawnId]) : { rows: [] },
    merge.specializations ? source.query(
      "select track_type::text as track_type, xp_amount, level from dune.specialization_tracks where player_id = $1::bigint", [info.controllerId]) : { rows: [] },
    merge.specializations ? source.query(
      "select keystone_id from dune.purchased_specialization_keystones where player_id = $1::bigint", [info.controllerId]) : { rows: [] },
    merge.buildingSets ? source.query(
      "select coalesce(learned_building_sets, '{}')::text[] as sets from dune.building_progression where character_id = $1::bigint", [info.characterId]) : { rows: [] }
  ]);
  return {
    items: items.rows,
    missingItems: merge.itemIds.filter((id) => !items.rows.some((row) => row.id === id)),
    level: level.rows[0]?.level || null,
    intel: intel.rows[0]?.intel ?? null,
    tracks: tracks.rows,
    keystones: keystones.rows,
    buildingSets: sets.rows[0]?.sets || []
  };
}

function sourceIdsOf(info) {
  return { characterId: info.characterId, controllerId: info.controllerId, pawnId: info.pawnId };
}

async function readSource(source, plan, players, bases, versionInfo) {
  const characters = new Map();
  const merges = new Map();
  const syncs = new Map();
  const exports = new Map();
  for (const p of plan.players) {
    const info = players.get(p.fls);
    if (p.mode === "create") {
      characters.set(p.fls, await exportCharacter(source, p.fls));
      // Items are recorded in the ledger (the game import copies them) and the
      // categories the game export lacks are added after the import.
      syncs.set(p.fls, await readCharacterState(source, sourceIdsOf(info), { items: true, inventoryTypes: TRANSFERABLE_INVENTORY_TYPES }));
    }
    if (p.mode === "merge") merges.set(p.fls, await readMergeSource(source, info, p.merge));
    if (p.mode === "sync") {
      syncs.set(p.fls, await readCharacterState(source, sourceIdsOf(info), {
        items: p.sync.categories.includes("items"),
        inventoryTypes: TRANSFERABLE_INVENTORY_TYPES
      }));
    }
  }
  for (const b of plan.bases) {
    const base = bases.get(b.totemId);
    const exported = await exportLiveBase(source, base.buildingId, versionInfo, { includeWorldPermissions: b.placement === "world" });
    exports.set(b.totemId, exported);
  }
  return { characters, merges, syncs, exports };
}

// ---------------------------------------------------------------------------
// Writing this server (inside one transaction)

async function inventoryState(tx, pawnId) {
  // Serialize with other Console inventory writes before measuring slots or volume.
  await tx.query(`
    select id from dune.inventories
    where actor_id = $1::bigint and inventory_type = any($2::int[])
    order by id for update`, [pawnId, TRANSFERABLE_INVENTORY_TYPES]);
  const rows = (await tx.query(`
    select inv.inventory_type, inv.id::text as id, coalesce(inv.max_item_count, -1) as max_item_count,
           inv.max_item_volume,
           coalesce(array_agg(it.position_index::text) filter (where it.id is not null), '{}') as positions,
           coalesce(array_agg(it.template_id) filter (where it.id is not null), '{}') as templates,
           count(it.id)::int as item_count
    from dune.inventories inv
    left join dune.items it on it.inventory_id = inv.id
    where inv.actor_id = $1::bigint and inv.inventory_type = any($2::int[])
    group by inv.id`, [pawnId, TRANSFERABLE_INVENTORY_TYPES])).rows;
  return new Map(rows.map((row) => [Number(row.inventory_type), {
    id: row.id,
    type: Number(row.inventory_type),
    max: Number(row.max_item_count),
    maxVolume: Number(row.max_item_volume),
    volume: null,
    positions: new Set(row.positions),
    count: Number(row.item_count),
    templates: new Set(row.templates)
  }]));
}

function freePosition(inventory) {
  let position = 0;
  while (inventory.positions.has(String(position))) position += 1;
  return String(position);
}

async function mergeItems(tx, existing, data) {
  const report = { transferred: [], skipped: data.missingItems.map((id) => ({ id, reason: "Item no longer exists on the source character." })) };
  if (!data.items.length) return report;
  const inventories = await inventoryState(tx, existing.pawnId);
  for (const item of data.items) {
    const type = Number(item.inventory_type);
    let inventory = inventories.get(type);
    let position = null;
    if (inventory && UNIQUE_INVENTORY_TYPES.has(type) && inventory.templates.has(item.template_id)) {
      report.skipped.push({ id: item.id, templateId: item.template_id, reason: "Already unlocked on the target character." });
      continue;
    }
    if (inventory && SLOT_INVENTORY_TYPES.has(type)) {
      if (inventory.positions.has(item.position_index)) inventory = null; // slot occupied: goes to the backpack
      else position = item.position_index;
    }
    inventory ??= inventories.get(BACKPACK);
    if (!inventory) { report.skipped.push({ id: item.id, templateId: item.template_id, reason: "Target character has no matching inventory." }); continue; }
    if (inventory.max >= 0 && inventory.count >= inventory.max) {
      report.skipped.push({ id: item.id, templateId: item.template_id, reason: "Target inventory is full." });
      continue;
    }
    const quantity = Number(item.stack_size);
    let addedVolume = 0;
    if (inventory.maxVolume > 0) {
      const unitVolume = resolvedItemUnitVolume(item.template_id, item.volume_override);
      if (unitVolume !== 0) {
        inventory.volume ??= await inventoryVolumeState(tx, inventory.id);
        if (unitVolume === null || inventory.volume.unknownTemplates.length) {
          report.skipped.push({ id: item.id, templateId: item.template_id, reason: "Target inventory capacity could not be verified because an item volume is unknown." });
          continue;
        }
        if (quantity > quantityThatFitsByVolume(inventory.maxVolume, inventory.volume.currentVolume, unitVolume)) {
          report.skipped.push({ id: item.id, templateId: item.template_id, reason: "The full stack exceeds the target inventory's remaining volume." });
          continue;
        }
        addedVolume = unitVolume * quantity;
      }
    }
    position ??= freePosition(inventory);
    const inserted = await tx.query(`
      insert into dune.items (inventory_id, stack_size, position_index, template_id, is_new, acquisition_time, stats, quality_level, volume_override)
      values ($1::bigint, $2::bigint, $3::bigint, $4, true, $5::bigint, $6::jsonb, $7::bigint, $8)
      returning id::text as id`,
    [inventory.id, item.stack_size, position, item.template_id, item.acquisition_time || "0", item.stats || "{}", item.quality_level || "0", item.volume_override]);
    inventory.positions.add(position);
    inventory.count += 1;
    if (inventory.volume) inventory.volume.currentVolume += addedVolume;
    inventory.templates.add(item.template_id);
    report.transferred.push({ sourceId: item.id, targetId: inserted.rows[0].id, templateId: item.template_id, stackSize: item.stack_size, inventory: INVENTORY_LABELS[inventory.type] || "Backpack" });
  }
  return report;
}

async function mergeProgression(tx, existing, data) {
  const result = { skills: false, intel: false };
  if (data.level) {
    const updated = await tx.query(`
      update dune.fgl_entities fe set components = jsonb_set(fe.components, '{FLevelComponent}', $2::jsonb, true)
      from dune.actor_fgl_entities afe
      where afe.entity_id = fe.entity_id and afe.slot_name = 'DuneCharacter' and afe.actor_id = $1::bigint`, [existing.pawnId, data.level]);
    result.skills = updated.rowCount > 0;
  }
  if (data.intel != null) {
    const updated = await tx.query(`
      update dune.actors set properties = jsonb_set(properties, '{TechKnowledgePlayerComponent,m_TechKnowledgePoints}', to_jsonb($2::bigint), true)
      where id = $1::bigint and properties ? 'TechKnowledgePlayerComponent'`, [existing.pawnId, data.intel]);
    result.intel = updated.rowCount > 0;
  }
  return result;
}

async function mergeSpecializations(tx, existing, data) {
  await tx.query("delete from dune.specialization_tracks where player_id = $1::bigint", [existing.controllerId]);
  await tx.query(`
    insert into dune.specialization_tracks (player_id, track_type, xp_amount, level)
    select $1::bigint, t.track_type::dune.specializationtracktype, t.xp_amount, t.level
    from jsonb_to_recordset($2::jsonb) as t(track_type text, xp_amount int, level real)`,
  [existing.controllerId, JSON.stringify(data.tracks)]);
  await tx.query("delete from dune.purchased_specialization_keystones where player_id = $1::bigint", [existing.controllerId]);
  await tx.query(`
    insert into dune.purchased_specialization_keystones (player_id, keystone_id)
    select $1::bigint, k from unnest($2::smallint[]) k`, [existing.controllerId, data.keystones.map((k) => k.keystone_id)]);
  return { tracks: data.tracks.length, keystones: data.keystones.length };
}

async function mergeBuildingSets(tx, existing, sets) {
  if (!sets.length) return { sourceSets: 0 };
  const updated = await tx.query(`
    update dune.building_progression bp
    set learned_building_sets = (select array_agg(distinct s order by s) from unnest(coalesce(bp.learned_building_sets, '{}') || $2::text[]) s)
    where bp.character_id = $1::bigint`, [existing.characterId, sets]);
  if (!updated.rowCount) {
    await tx.query("insert into dune.building_progression (character_id, learned_building_sets, new_buildable_pieces) values ($1::bigint, $2::text[], '{}')", [existing.characterId, sets]);
  }
  return { sourceSets: sets.length };
}

async function createCharacter(tx, fls, characterName, data) {
  // The game function returns the new character's player controller id.
  const controllerId = (await tx.query("select dune.character_transfer_import($1::jsonb, $2, $3)::text as id", [data, fls, characterName || fls])).rows[0]?.id;
  const row = (await tx.query(`
    select id::text as character_id, player_pawn_id::text as pawn_id
    from dune.player_state where player_controller_id = $1::bigint`, [controllerId])).rows[0];
  if (!row?.pawn_id) throw new ServerTransferError(`The game did not create a character for ${fls}.`, { statusCode: 500, code: "create_failed" });
  return { characterId: row.character_id, pawnId: row.pawn_id, controllerId };
}

// Owner of bases imported "unassigned": the console's reserved Server
// identity, created on first use. Admins reassign these bases later.
async function resolveCustodian(tx) {
  let custodian = await permissionSystemCustodian(tx);
  if (!custodian.available && custodian.canCreate) {
    await ensureCarePackageServerPersona(tx);
    custodian = await permissionSystemCustodian(tx);
  }
  if (!custodian.available) throw new ServerTransferError(`Unassigned import needs a system custodian: ${custodian.reason}`, { statusCode: 409, code: "custodian_missing" });
  return String(custodian.playerId || CARE_PACKAGE_SERVER_PERSONA.playerControllerId);
}

// Moves an imported (picked-up) base into the live world: shifts every linked
// actor and building piece by the placement offset, attaches it to the target
// map partition and removes the base backup row (what the game's
// base_backup_finish_placing does when a player redeploys it in-game).
async function placeImportedBase(tx, backupId, offset, partition) {
  const linked = "select actor_id from dune.base_backup_linked_actors where id = $1::bigint";
  await tx.query(`
    update dune.actors set
      transform.location.x = (transform).location.x + $2::float8,
      transform.location.y = (transform).location.y + $3::float8,
      partition_id = $4::bigint,
      dimension_index = $5::int,
      state = 'Default'
    where id in (${linked}) and transform is not null`, [backupId, offset.x, offset.y, partition.partitionId, partition.dimensionIndex]);
  await tx.query(`
    update dune.actors set partition_id = $2::bigint, dimension_index = $3::int, state = 'Default'
    where id in (${linked}) and transform is null`, [backupId, partition.partitionId, partition.dimensionIndex]);
  if (offset.x || offset.y) {
    await tx.query(`
      update dune.building_instances bi set
        transform[array_lower(bi.transform, 1)] = bi.transform[array_lower(bi.transform, 1)] + $2::real,
        transform[array_lower(bi.transform, 1) + 1] = bi.transform[array_lower(bi.transform, 1) + 1] + $3::real
      where bi.building_id in (${linked})`, [backupId, offset.x, offset.y]);
    await tx.query(`
      update dune.totems t set
        landclaim_original_global_location[array_lower(t.landclaim_original_global_location, 1)] =
          t.landclaim_original_global_location[array_lower(t.landclaim_original_global_location, 1)] + $2::real,
        landclaim_original_global_location[array_lower(t.landclaim_original_global_location, 1) + 1] =
          t.landclaim_original_global_location[array_lower(t.landclaim_original_global_location, 1) + 1] + $3::real
      where t.id in (${linked})`, [backupId, offset.x, offset.y]);
  }
  await tx.query("delete from dune.base_backups where id = $1::bigint", [backupId]);
}

// The import allocates a new actor id for each transfer id. Reuse that mapping
// so access follows the exact actor even for identical or stacked placeables.
export async function restoreWorldPermissions(tx, rows, analysisBase, actorIds, ownerControllerId, controllerMap) {
  const sourceOwner = analysisBase.owner?.controllerId || null;
  const result = { actors: 0, ranks: 0, droppedRanks: 0, unmatched: 0 };
  for (const row of rows) {
    const actorId = actorIds.get(row.transfer_id);
    if (!actorId) throw new ServerTransferError("Could not identify the imported actor for a base permission. The transfer was canceled.", { statusCode: 409, code: "base_permissions_unmapped" });
    await tx.query(`
      insert into dune.permission_actor (actor_id, actor_name, actor_type, access_level, is_child, edited_by_player_id)
      values ($1::bigint, $2, $3, $4, $5, $6::bigint) on conflict do nothing`,
    [actorId, row.actor_name, row.actor_type, row.access_level, row.is_child, ownerControllerId]);
    result.actors += 1;
    for (const rank of row.ranks || []) {
      const playerId = rank.playerId === sourceOwner ? ownerControllerId : controllerMap.get(rank.playerId);
      if (!playerId) { result.droppedRanks += 1; continue; }
      await tx.query(`insert into dune.permission_actor_rank (permission_actor_id, player_id, rank)
        values ($1::bigint, $2::bigint, $3) on conflict do nothing`, [actorId, playerId, rank.rank]);
      result.ranks += 1;
    }
  }
  return result;
}

async function transferBase(tx, planBase, analysisBase, exported, owner, obstacles, sourceBases, controllerMap, options) {
  const imported = await importBaseBackup(transactionDb(tx), owner.pawnId, exported.text, {
    allowVersionMismatch: options.allowVersionMismatch,
    serverBuild: options.serverBuild,
    ownerControllerId: owner.pawnId ? null : owner.controllerId,
    includeActorIds: planBase.placement === "world"
  });
  // The importer lowers statement_timeout for the rest of the transaction.
  await tx.query(`set local statement_timeout = ${transferTimeoutMs()}`);
  const report = {
    totemId: analysisBase.totemId,
    name: analysisBase.name,
    owner: owner.pawnId ? "player" : "unassigned",
    pieces: exported.summary?.counts?.pieces ?? analysisBase.pieces,
    backupId: imported.backupId,
    placement: "backup",
    warnings: [...(imported.warnings || [])]
  };
  if (planBase.placement !== "world") return report;
  const position = findOverlaps(analysisBase, analysisBase.location, obstacles).length
    ? findFreePosition(analysisBase, placementObstacles(analysisBase, obstacles, sourceBases))
    : { ...analysisBase.location, moved: 0, offset: { x: 0, y: 0 } };
  if (!analysisBase.targetPartition) {
    report.warnings.push(`This server has no partition for map ${analysisBase.partitionMap || analysisBase.map}; the base was kept as a base backup to redeploy in-game.`);
    return report;
  }
  if (!position) {
    report.warnings.push("No overlap-free position was found nearby; the base was kept as a base backup to redeploy in-game.");
    return report;
  }
  await placeImportedBase(tx, imported.backupId, position.offset, analysisBase.targetPartition);
  if (position.moved) obstacles.push({ ...analysisBase, location: position, origin: "import" });
  report.permissions = await restoreWorldPermissions(tx, exported.worldPermissions, analysisBase, imported.actorIds,
    String(owner.controllerId || imported.playerControllerId), controllerMap);
  if (report.permissions.droppedRanks) {
    report.warnings.push(`${report.permissions.droppedRanks} access rank(s) of players that do not exist on this server were not copied.`);
  }
  Object.assign(report, { placement: "world", backupId: null, position: { x: position.x, y: position.y, z: position.z }, moved: position.moved });
  if (position.moved) {
    report.warnings.push(`Moved ${Math.round(position.moved / 100)} m from its original position to avoid an overlap. The height was kept; check the base in-game in case the terrain differs.`);
  }
  return report;
}

// Runs everything inside the caller's transaction (tx); the base importer gets
// a db-shaped view of that same transaction.
function transactionDb(tx) {
  return { query: (text, values = []) => tx.query(text, values), transaction: (fn) => fn(tx) };
}

// Every source controller id (deleted characters included) -> its FLS id, so
// access ranks of any character of an account map to that account here.
async function sourceAccountsByController(source) {
  const rows = (await source.query(`
    select ps.player_controller_id::text as controller_id, upper(a."user") as fls
    from dune.encrypted_player_state ps join dune.accounts a on a.id = ps.account_id`)).rows;
  return new Map(rows.map((row) => [row.controller_id, row.fls]));
}

// ---------------------------------------------------------------------------
// Apply

async function lockDestinationCharacters(tx, plan, players) {
  try {
    if (plan.some((player) => player.mode === "create")) {
      // No character row exists to lock on create. The native importer can
      // replace an offline character, so block account/character writes from
      // the fresh validation through commit. Source reads and backup are done.
      await tx.query("lock table dune.encrypted_accounts, dune.encrypted_player_state in share row exclusive mode nowait");
    } else if (plan.length) {
      await tx.query(`
        select id from dune.encrypted_player_state
        where id = any($1::bigint[]) order by id for update nowait`,
      [plan.map(({ fls }) => players.get(fls).existing.characterId)]);
    }
  } catch (error) {
    if (error.code !== "55P03") throw error;
    throw new ServerTransferError("Character data is busy. Wait for the current operation to finish and try the transfer again.", { statusCode: 409, code: "players_busy" });
  }
}

// options.beforeWrite runs after the plan was validated and before anything is
// written (the HTTP route takes its safety backup there).
export async function applyServerTransfer(source, target, rawPlan, options = {}) {
  const plan = normalizePlan(rawPlan);
  const analysis = await analyzeServerTransfer(source, target, { details: false });
  const { players, bases } = validatePlan(plan, analysis, options.allowVersionMismatch);
  const selectedPlayers = plan.players.filter((p) => p.mode !== "skip");
  const data = await readSource(source, plan, players, bases, options.versionInfo || {});
  const sourceAccounts = await sourceAccountsByController(source);
  const report = { ok: true, dryRun: plan.dryRun, players: [], bases: [], warnings: [] };
  const sourceProfiles = new Map();
  let activityReady = false;
  if (options.recordActivity && !plan.dryRun) {
    try {
      await ensureServerActivity(target);
      activityReady = true;
      for (const player of selectedPlayers) {
        const profile = await captureTransferProfile(source, sourceIdsOf(players.get(player.fls))).catch(() => null);
        sourceProfiles.set(player.fls, profile);
      }
    } catch {
      report.warnings.push("Server Activity could not record the detailed transfer. The transfer ledger will still be updated.");
    }
  }
  if (!plan.dryRun) await options.beforeWrite?.();

  const sourceOnline = selectedPlayers.filter((p) => players.get(p.fls).online);
  if (sourceOnline.length) {
    report.warnings.push(`Online on the source server: ${sourceOnline.map((p) => p.fls).join(", ")}. Unsaved in-game progress since the last save is not included.`);
  }

  // db.transaction rethrows every error as a plain, redacted Error. The real
  // one is kept here so typed refusals keep their status, and the dry-run
  // rollback is recognised by identity.
  const dryRunRollback = new Error("Server transfer dry run: rolled back.");
  let failure = null;
  try {
    await target.transaction(async (tx) => {
      try {
        // The game's transfer functions use unqualified table names.
        await tx.query("set local search_path = dune, public");
        await tx.query(`set local statement_timeout = ${transferTimeoutMs()}`);
        await tx.query("set local lock_timeout = '5s'");
        await lockDestinationCharacters(tx, selectedPlayers, players);
        // FLS id -> this server's character, for base owners and co-owners.
        // By FLS rather than controller id: a base may still rank an older
        // (deleted) character of the same account.
        const targetPlayers = new Map((await tx.query(PLAYERS_SQL)).rows.map((row) => [row.fls, destinationCharacter(row)]));
        for (const { fls, mode } of selectedPlayers) {
          const destination = targetPlayers.get(fls);
          if (mode === "create" && destination) {
            throw new ServerTransferError("A destination character appeared while preparing the import. Analyze the servers again and choose Merge.", { statusCode: 409, code: "player_exists" });
          }
          if (EXISTING_MODES.has(mode)) {
            const expected = players.get(fls).existing;
            if (!destination || destination.characterId !== expected.characterId || destination.pawnId !== expected.pawnId || destination.controllerId !== expected.controllerId) {
              throw new ServerTransferError("The destination character changed while preparing the import. Analyze the servers again.", { statusCode: 409, code: "player_changed" });
            }
            if (destination.online) {
              throw new ServerTransferError("The destination character must finish logging out before it can be changed.", { statusCode: 409, code: "player_online" });
            }
          }
        }
        // The ledger remembers what came from this source server, so a later
        // run does not copy the same items or bases again.
        await ensureLedger(tx);
        const sourceKey = analysis.sourceKey;
        const ledger = await readLedger(tx, sourceKey);
        // The backup and source reads run before the transaction. Check again
        // with the ledger lock held before writing any character or base.
        for (const basePlan of plan.bases) {
          guardBaseCopy(bases.get(basePlan.totemId), basePlan, ledger.bases.get(basePlan.totemId));
        }
        const destinationProfiles = new Map();
        if (activityReady) {
          for (const { fls } of selectedPlayers) {
            const player = targetPlayers.get(fls);
            if (player) destinationProfiles.set(fls, await optionalActivity(tx, () => captureTransferProfile(tx, player)));
          }
        }
        const ledgerEntries = [];
        const runEntry = (fls, mode, extra = {}) => ledgerEntries.push({
          fls, kind: "run", source_ref: "last",
          details: { mode, sourceLastLogin: players.get(fls).lastLogin, ...extra }
        });
        const itemEntries = (fls, itemReport) => {
          for (const item of itemReport.transferred) ledgerEntries.push({ fls, kind: "item", source_ref: item.sourceId, target_ref: item.targetId });
          // An unlock the character already has counts as transferred.
          for (const item of itemReport.skipped) {
            if (/Already unlocked/.test(item.reason)) ledgerEntries.push({ fls, kind: "item", source_ref: item.id });
          }
        };

        for (const p of selectedPlayers) {
          const info = players.get(p.fls);
          if (p.mode === "create") {
            const created = await createCharacter(tx, p.fls, info.characterName, data.characters.get(p.fls));
            targetPlayers.set(p.fls, created);
            const entry = { fls: p.fls, action: "created", characterName: info.characterName, characterId: created.characterId };
            // The game import already copied the items; record them. Then
            // add what the game's export does not contain.
            const sourceState = data.syncs.get(p.fls);
            for (const item of sourceState.items) ledgerEntries.push({ fls: p.fls, kind: "item", source_ref: item.id });
            const supplement = planCharacterSync(sourceState, await readCharacterState(tx, created), CREATE_SUPPLEMENT_CATEGORIES);
            if (supplement.changes) entry.supplement = await writeCharacterSync(tx, created, supplement);
            runEntry(p.fls, "create");
            report.players.push(entry);
            continue;
          }
          const destination = targetPlayers.get(p.fls);
          if (p.mode === "sync") {
            const sourceState = data.syncs.get(p.fls);
            const sourceNewer = sourceIsNewer(info.lastLogin, destination.lastLogin);
            const syncPlan = planCharacterSync(sourceState, await readCharacterState(tx, destination), p.sync.categories, {
              ledgerItems: ledger.items.get(p.fls) || new Set(),
              sourceNewer
            });
            const entry = { fls: p.fls, action: "synced", characterName: destination.characterName, sourceNewer, previousTransfer: info.previousTransfer };
            if (syncPlan.writes.items) {
              entry.items = await mergeItems(tx, destination, { items: syncPlan.writes.items, missingItems: [] });
              itemEntries(p.fls, entry.items);
            }
            const written = await writeCharacterSync(tx, destination, syncPlan);
            entry.sync = { changes: syncPlan.changes, summary: written.summary, notes: written.notes };
            runEntry(p.fls, "sync", { categories: p.sync.categories });
            report.players.push(entry);
            continue;
          }
          const merge = data.merges.get(p.fls);
          const entry = { fls: p.fls, action: "merged", characterName: destination.characterName };
          entry.items = await mergeItems(tx, destination, merge);
          itemEntries(p.fls, entry.items);
          if (p.merge.progression) entry.progression = await mergeProgression(tx, destination, merge);
          if (p.merge.specializations) entry.specializations = await mergeSpecializations(tx, destination, merge);
          if (p.merge.buildingSets) entry.buildingSets = await mergeBuildingSets(tx, destination, merge.buildingSets);
          runEntry(p.fls, "merge");
          report.players.push(entry);
        }
        const controllerMap = new Map([...sourceAccounts]
          .filter(([, fls]) => targetPlayers.has(fls))
          .map(([controllerId, fls]) => [controllerId, targetPlayers.get(fls).controllerId]));

        let custodian = null;
        const obstacles = analysis.targetBases.map((b) => ({ ...b, origin: "target" }));
        for (const b of plan.bases) {
          const base = bases.get(b.totemId);
          const previousTransfer = ledger.bases.get(b.totemId);
          const owner = b.owner === "player"
            ? targetPlayers.get(base.owner.fls)
            : { pawnId: null, controllerId: (custodian ??= await resolveCustodian(tx)) };
          if (!owner?.pawnId && !owner?.controllerId) throw new ServerTransferError(`Base "${base.name}" has no owner on this server.`, { statusCode: 409, code: "owner_missing" });
          const baseReport = await transferBase(tx, b, base, data.exports.get(b.totemId), owner, obstacles, analysis.bases, controllerMap, options);
          if (previousTransfer) {
            baseReport.warnings.push(`This base was already transferred from this source server on ${previousTransfer.at}; it now exists twice here.`);
          }
          report.bases.push(baseReport);
          ledgerEntries.push({
            fls: base.owner?.fls || "", kind: "base", source_ref: b.totemId,
            target_ref: baseReport.backupId == null ? null : String(baseReport.backupId),
            details: { placement: b.placement, owner: b.owner }
          });
        }
        await recordLedger(tx, sourceKey, ledgerEntries);
        if (activityReady) {
          const receipt = [];
          for (const player of report.players) {
            const after = await optionalActivity(tx, () => captureTransferProfile(tx, targetPlayers.get(player.fls)));
            receipt.push({
              character: player.characterName,
              action: player.action,
              accountId: after?.accountId ?? null,
              source: sourceProfiles.get(player.fls) ?? null,
              before: destinationProfiles.get(player.fls) ?? null,
              after,
              insertedItems: player.items?.transferred.length ?? null
            });
          }
          const importedBases = report.bases.map((base) => ({
            name: base.name || bases.get(base.totemId)?.name || "Base",
            placement: base.placement,
            coins: baseTransferCoins(data.exports.get(base.totemId))
          }));
          const recorded = await optionalActivity(tx, async () => {
            await recordTransferActivity(tx, options.serverBuild, receipt, importedBases);
            return true;
          });
          if (!recorded) report.warnings.push("Server Activity could not record the detailed transfer. The transfer ledger was updated.");
        }
        if (plan.dryRun) throw dryRunRollback;
      } catch (error) {
        failure = error;
        throw error;
      }
    }, { queryTimeoutMs: transferTimeoutMs() + 5000 });
  } catch (error) {
    if (failure !== dryRunRollback) throw failure instanceof BaseBackupError ? failure : error;
  }
  if (!plan.dryRun && report.bases.some((b) => b.placement === "world")) {
    report.warnings.push("Restart the affected map server so it spawns the bases placed in the world.");
  }
  if (!plan.dryRun && report.players.length) {
    report.warnings.push("Affected players should log in only after the import finished.");
  }
  return report;
}

// Telemetry participates in the import transaction, but losing a snapshot
// must never turn a successful game write into a failed import.
async function optionalActivity(tx, readOrRecord) {
  await tx.query("savepoint server_activity");
  try {
    return await readOrRecord();
  } catch {
    await tx.query("rollback to savepoint server_activity");
    return null;
  } finally {
    await tx.query("release savepoint server_activity");
  }
}
