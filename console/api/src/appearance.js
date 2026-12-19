// Read-only appearance leaves for players, vehicles and bases.
//
//   GET /api/players/{id}/appearance   players:read
//   GET /api/vehicles/{id}/appearance  vehicles:read
//   GET /api/bases/{id}/appearance     bases:read
//
// What each leaf answers is one shared design: one response shape
// ({ capabilities, capabilityReasons?, ...sections }), raw game names as values,
// never an id, an owner or character name, player-entered text or a coordinate.
// This file holds the data access only; the HTTP side (status codes, headers,
// dispatch) lives in server.js.
//
// Query rules (all three leaves):
//   * one read-only repeatable-read transaction, so every section of one answer
//     comes from the same snapshot, with a statement timeout well under the
//     pool's own (the pool is shared with the whole Console);
//   * every lookup goes through the entity's own table (the player resolver,
//     dune.vehicles, the base chain), so an actor id of another kind answers
//     exactly like an unknown id;
//   * JSON is read with type guards, never trusted: a value that is not a string
//     passing isSafeName() is "no value", and "None"/"" are "no value" too;
//   * ids are bigint text, parameters are bound, JSON paths are literals;
//   * counts are built in SQL or in a Map, never in an object keyed by
//     database text.
import { baseIsBackedUp, columnsFor, resolvePlayerTarget, tableExists } from "./duneDb.js";

// A value that may reach a client: game content names only. Anything else
// (slashes, a path, an id-shaped run, free text) is answered as "no value". The
// game's own names are mostly one token (PlaceableDyePackHarkonnen) but some dye
// names are spaced words ("Watershippers Global", seen on a real base), so up to
// four tokens separated by single spaces are allowed.
const SAFE_NAME_PATTERN = /^[A-Za-z0-9_.:-]+(?: [A-Za-z0-9_.:-]+){0,3}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Keep the SQL and JS checks aligned for content names stored as JSON or text.
export function isSafeName(value) {
  if (typeof value !== "string" || value.length > 128 || !SAFE_NAME_PATTERN.test(value)) return false;
  const compact = value.replace(/ /g, "");
  return !/[0-9]{8,}|^[0-9]+$|^[0-9a-f]{16,}$/i.test(compact) && !UUID_PATTERN.test(compact);
}
function safeNameSql(expr) {
  const compact = `replace(${expr}, ' ', '')`;
  return `(length(${expr}) <= 128 and ${expr} ~ '^[A-Za-z0-9_.:-]+( [A-Za-z0-9_.:-]+){0,3}$'
     and ${compact} !~* '[0-9]{8,}|^[0-9]+$|^[0-9a-f]{16,}$'
     and ${compact} !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')`;
}

// ADMIN_APPEARANCE_STATEMENT_TIMEOUT_MS exists so a test can force the timeout
// path; a deployment has no reason to touch it. Clamped to 100 ms .. 30 s.
export const STATEMENT_TIMEOUT_MS = Math.min(30000, Math.max(100, Number(process.env.ADMIN_APPEARANCE_STATEMENT_TIMEOUT_MS) || 5000));
// Client side bound, a little above the statement timeout so the server's own
// cancel is the one that normally fires.
export const QUERY_TIMEOUT_MS = STATEMENT_TIMEOUT_MS + 1000;
export const BASE_GROUP_CAP = 500;
export const BASE_DYE_CAP = 100;
export const PART_DYE_CAP = 100;
export const WORN_CAP = 200;
export const BASE_CACHE_MS = 30000;
const BASE_CACHE_ENTRIES = 64;

// Inventory types the game uses for what a character wears (1) and for the
// loadout/hotbar (15); every other type is excluded (emotes 14 and 27 and so on).
const WORN_INVENTORY_TYPE = 1;
const LOADOUT_INVENTORY_TYPE = 15;

export class AppearanceError extends Error {
  constructor(message, statusCode) {
    super(message);
    this.name = "AppearanceError";
    this.statusCode = statusCode;
  }
}

// A malformed id is the caller's mistake (400). A well-formed id that names
// nothing is 404, and an id above the safe-integer range is 404 as well: the
// Console resolves players, bases and vehicles through helpers that address ids
// as numbers, and no such row exists in a real database.
export function parseEntityId(value, label) {
  const raw = String(value ?? "");
  if (!/^[1-9][0-9]{0,17}$/.test(raw)) throw new AppearanceError(`Invalid ${label}`, 400);
  if (BigInt(raw) > BigInt(Number.MAX_SAFE_INTEGER)) throw new AppearanceError("Not found", 404);
  return raw;
}

function notFound() {
  return new AppearanceError("Not found", 404);
}

// One snapshot for every statement of an answer. "SELECT only" is enforced by
// the transaction mode, not by convention: the game's own database account can
// write, so a read-only transaction is what makes a slip fail instead of
// changing the game.
export async function readSnapshot(db, fn) {
  if (typeof db?.transaction !== "function") throw new Error("Appearance reads need transaction support.");
  return db.transaction(async (tx) => {
    // Must be the first statement of the transaction.
    await tx.query("set transaction isolation level repeatable read, read only");
    await tx.query(`set local statement_timeout = ${Number(STATEMENT_TIMEOUT_MS)}`);
    return fn(tx);
  }, { queryTimeoutMs: QUERY_TIMEOUT_MS });
}

export function isStatementTimeout(error) {
  return error?.code === "57014" || /statement timeout|query read timeout|Query read timeout/i.test(String(error?.message || ""));
}

export function isRestoreInProgress(error) {
  return /Database restore is in progress/i.test(String(error?.message || ""));
}

// Errors that mean "the database is busy or away, try again" and not "this
// answer is broken". db.transaction rewraps every error as a plain Error, so the
// SQLSTATE is lost and the message text is what is left to read.
const UNAVAILABLE_MESSAGE = /Database restore is in progress|timeout exceeded when trying to connect|Connection terminated|terminating connection|the database system is (starting up|shutting down|in recovery mode)|too many (clients|connections)|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND/i;
export function isDatabaseUnavailable(error) {
  return /^(08|57P0[123]|53300)/.test(String(error?.code || "")) || UNAVAILABLE_MESSAGE.test(String(error?.message || ""));
}

// A small door in front of the leaves. The statement timeout bounds each
// statement, not a whole answer, and every answer holds one connection of the
// pool the whole Console shares, so a burst of requests could otherwise take all
// of them. At most `active` answers run at once, `queued` more wait their turn,
// and anything beyond that is told to come back (503 + retry-after).
export class AppearanceBusyError extends AppearanceError {
  constructor() {
    super("Too many appearance requests at once. Try again shortly.", 503);
    this.retryAfter = 2;
  }
}

// A queued request waits at most `waitMs` for a slot, then is turned away like
// one that found the queue full, so a client that has gone away cannot hold a
// place in the queue for the length of several slow statements.
export const GATE_WAIT_MS = 10000;
export function createAppearanceGate({ active = 4, queued = 32, waitMs = GATE_WAIT_MS } = {}) {
  let running = 0;
  const waiting = [];
  function release() {
    const next = waiting.shift();
    if (next) { clearTimeout(next.timer); next.resolve(); } // the slot passes straight to the next waiter
    else running -= 1;
  }
  return async function runGated(fn) {
    if (running >= active) {
      if (waiting.length >= queued) throw new AppearanceBusyError();
      await new Promise((resolve, reject) => {
        const waiter = { resolve, timer: undefined };
        waiter.timer = setTimeout(() => {
          const index = waiting.indexOf(waiter);
          if (index >= 0) waiting.splice(index, 1);
          reject(new AppearanceBusyError());
        }, waitMs);
        waiting.push(waiter);
      });
    } else {
      running += 1;
    }
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

// The base answer cache lifetime. 0 turns the cache off. A value that is not a
// non-negative number falls back to the default instead of silently turning the
// cache off, and a very large value is held to five minutes.
export const MAX_BASE_CACHE_MS = 300000;
export function appearanceCacheMs(value) {
  const parsed = Number(value);
  if (value === undefined || value === null || value === "" || !Number.isFinite(parsed) || parsed < 0) return BASE_CACHE_MS;
  return Math.min(parsed, MAX_BASE_CACHE_MS);
}

// Builds the text of a jsonb string read that answers null for anything that is
// not a safe, meaningful name. `expr` is a jsonb expression (SQL text built only
// from literals in this file, never from request data).
function safeStringSql(expr) {
  return `case when jsonb_typeof(${expr}) = 'string'
              and lower(btrim(${expr} #>> '{}')) not in ('', 'none')
              and ${safeNameSql(`(${expr} #>> '{}')`)}
            then ${expr} #>> '{}' end`;
}

// The value of one key of an FCustomizationStats pair, e.g. SwatchId. The game
// stores the group as a two-element array [[], {...}]; element 1 holds the
// values, and `{}` there means nothing is applied.
function customizationStatsKeySql(statsColumn, key) {
  const group = `(${statsColumn} -> 'FCustomizationStats')`;
  const value = `(${group} -> 1 -> '${key}')`;
  return `case when jsonb_typeof(${group}) = 'array' and jsonb_typeof(${group} -> 1) = 'object'
               then ${safeStringSql(value)} end`;
}

// An actor's own component object is keyed by the actor's class name (the part
// after the last dot, e.g. BP_Buggy_CHOAM_C). Read that first; if the class
// name does not match, fall back to the first object property that carries the
// key. Both are bounded to the one actor row the caller already selected.
function actorPropertySql(actorAlias, key) {
  const props = `${actorAlias}.properties`;
  const byClass = `${props} -> regexp_replace(${actorAlias}.class, '^.*[.]', '') -> '${key}'`;
  const anyComponent = `(select e.value -> '${key}'
      from jsonb_each(case when jsonb_typeof(${props}) = 'object' then ${props} else '{}'::jsonb end) e
      where jsonb_typeof(e.value) = 'object' and e.value ? '${key}'
      order by e.key limit 1)`;
  return `coalesce(${byClass}, ${anyComponent})`;
}

async function capabilitiesFor(db, requirements) {
  // requirements: [{ table, columns: [...] }]. Table and column presence only:
  // a catalog probe (cached by the pool's schema cache), never a scan over
  // actors to see whether a JSON key exists.
  const missing = [];
  for (const { table, columns } of requirements) {
    if (!(await tableExists(db, table))) { missing.push(`dune.${table}`); continue; }
    const present = await columnsFor(db, table);
    for (const column of columns || []) if (!present.has(column)) missing.push(`dune.${table}.${column}`);
  }
  return missing;
}

function unsupportedReason(missing) {
  return `Not available on this game database: missing ${missing.join(", ")}`;
}

// Applies the capability rule of the response contract: a false section is
// omitted from the body and carries a reason; `reasons` may also carry a note
// for a section that is true but degraded.
function shapeResponse(capabilities, sections, reasons) {
  const body = { capabilities };
  const reasonMap = {};
  for (const [name, reason] of Object.entries(reasons || {})) if (reason) reasonMap[name] = reason;
  if (Object.keys(reasonMap).length) body.capabilityReasons = reasonMap;
  for (const [name, value] of Object.entries(sections)) {
    if (capabilities[name] === false) continue;
    body[name] = value;
  }
  return body;
}

// ---------------------------------------------------------------- player

export async function playerAppearance(db, id) {
  const raw = parseEntityId(id, "player id");
  const flagsMissing = await capabilitiesFor(db, [{ table: "actors", columns: ["id", "properties"] }]);
  const wornMissing = await capabilitiesFor(db, [
    { table: "inventories", columns: ["id", "actor_id", "inventory_type"] },
    { table: "items", columns: ["id", "inventory_id", "template_id", "stats"] }
  ]);
  const capabilities = {
    helmetShown: flagsMissing.length === 0,
    eyesOfIbadVisible: flagsMissing.length === 0,
    worn: wornMissing.length === 0
  };
  const reasons = {};
  if (flagsMissing.length) {
    reasons.helmetShown = unsupportedReason(flagsMissing);
    reasons.eyesOfIbadVisible = reasons.helmetShown;
  }
  if (wornMissing.length) reasons.worn = unsupportedReason(wornMissing);
  const sections = { helmetShown: null, eyesOfIbadVisible: null, worn: [] };

  const itemColumns = capabilities.worn ? await columnsFor(db, "items") : new Set();
  const order = itemColumns.has("position_index") ? "i.position_index nulls last, i.id" : "i.id";

  const found = await readSnapshot(db, async (tx) => {
    // The existing identity boundary: an actors row alone is not a player. It is
    // read inside the snapshot with the data, so existence and values are one view
    // (a character deleted meanwhile answers 404, never a 200 with nothing in it).
    // The 404 is caught here because db.transaction rewraps what is thrown through it.
    let player;
    try {
      player = await resolvePlayerTarget(tx, raw);
    } catch (error) {
      if (error?.statusCode === 404) return false;
      throw error;
    }
    if (capabilities.helmetShown) {
      const pawn = "a.properties -> 'BP_DunePlayerCharacter_C'";
      const result = await tx.query(`
        select case when jsonb_typeof(${pawn} -> 'm_bShowHelmet') = 'boolean'
                    then (${pawn} ->> 'm_bShowHelmet')::boolean end as helmet_shown,
               case when jsonb_typeof(${pawn} -> 'm_bEyesOfIbadVisible') = 'boolean'
                    then (${pawn} ->> 'm_bEyesOfIbadVisible')::boolean end as eyes_visible
        from dune.actors a
        where a.id = $1::bigint`, [String(player.actorId)]);
      const row = result.rows[0];
      sections.helmetShown = typeof row?.helmet_shown === "boolean" ? row.helmet_shown : null;
      sections.eyesOfIbadVisible = typeof row?.eyes_visible === "boolean" ? row.eyes_visible : null;
    }
    if (capabilities.worn) {
      const result = await tx.query(`
        select inv.inventory_type::int as inventory_type,
               case when ${safeNameSql("i.template_id")} then i.template_id end as template,
               ${customizationStatsKeySql("i.stats", "VariantId")} as variant,
               ${customizationStatsKeySql("i.stats", "SwatchId")} as swatch
        from dune.inventories inv
        join dune.items i on i.inventory_id = inv.id
        where inv.actor_id = $1::bigint
          and inv.inventory_type in (${WORN_INVENTORY_TYPE}, ${LOADOUT_INVENTORY_TYPE})
        order by inv.inventory_type, ${order}
        limit ${WORN_CAP}`, [String(player.actorId)]);
      sections.worn = result.rows.map((row) => ({
        source: Number(row.inventory_type) === WORN_INVENTORY_TYPE ? "worn" : "loadout",
        template: row.template ?? null,
        variant: row.variant ?? null,
        swatch: row.swatch ?? null
      }));
    }
    return true;
  });
  if (!found) throw notFound();
  return shapeResponse(capabilities, sections, reasons);
}

// ---------------------------------------------------------------- vehicle

export async function vehicleAppearance(db, id) {
  const raw = parseEntityId(id, "vehicle id");
  const base = await capabilitiesFor(db, [{ table: "vehicles", columns: ["id"] }]);
  if (base.length) {
    // Without dune.vehicles there is nothing a vehicle id could name.
    return shapeResponse({ look: false, partDyes: false }, {}, {
      look: unsupportedReason(base),
      partDyes: unsupportedReason(base)
    });
  }
  const actorMissing = await capabilitiesFor(db, [{ table: "actors", columns: ["id", "properties", "class"] }]);
  const actorReadable = actorMissing.length === 0;

  // Stored vehicles (Vehicle Backup, Stored for Recovery) keep their look in a
  // column of the stored tables, in this order of precedence.
  const storedSources = [];
  for (const [priority, table, timeColumn] of [[1, "recovered_vehicles", "time_stored"], [2, "backup_vehicles", null]]) {
    if (!(await tableExists(db, table))) continue;
    const columns = await columnsFor(db, table);
    if (!columns.has("vehicle_id")) continue;
    storedSources.push({
      priority,
      table,
      hasLook: columns.has("customization_id"),
      time: timeColumn && columns.has(timeColumn) ? `s.${timeColumn}` : "null::timestamptz"
    });
  }
  const storedHasAnyLookColumn = storedSources.some((source) => source.hasLook);
  const lookReadable = actorReadable || storedHasAnyLookColumn;

  const modulesMissing = await capabilitiesFor(db, [{ table: "vehicle_modules", columns: ["vehicle_id", "stats"] }]);
  const capabilities = { look: lookReadable, partDyes: modulesMissing.length === 0 };
  const reasons = {};
  if (!lookReadable) reasons.look = unsupportedReason(actorMissing.length ? actorMissing : ["dune.recovered_vehicles.customization_id"]);
  if (!capabilities.partDyes) reasons.partDyes = unsupportedReason(modulesMissing);
  const sections = { look: null, partDyes: [] };
  if (!capabilities.look && !capabilities.partDyes) {
    // Still has to say "no such vehicle" for an unknown id.
    const known = await readSnapshot(db, async (tx) => {
      const exists = await tx.query("select 1 from dune.vehicles where id = $1::bigint", [raw]);
      return exists.rows.length > 0;
    });
    if (!known) throw notFound();
    return shapeResponse(capabilities, sections, reasons);
  }

  const found = await readSnapshot(db, async (tx) => {
    // Kind scoping: the vehicle is read through dune.vehicles. A player pawn, a
    // placeable or any other actor id has no row here and answers like an unknown id.
    const stored = storedSources.length
      ? storedSources.map((source) => `
          select ${source.priority} as prio, ${source.time} as stored_at,
                 ${source.hasLook ? "s.customization_id::text" : "null::text"} as look,
                 ${source.hasLook ? "true" : "false"} as has_look
          from dune.${source.table} s where s.vehicle_id = v.id`).join("\n          union all")
      : `select 0 as prio, null::timestamptz as stored_at, null::text as look, false as has_look where false`;
    const actorLook = actorReadable ? safeStringSql(`(${actorPropertySql("a", "m_CustomizationId")})`) : "null::text";
    const actorJoin = actorReadable ? "left join dune.actors a on a.id = v.id" : "";
    const result = await tx.query(`
      select v.id::text as vehicle,
             st.prio as stored_prio, st.look as stored_look, st.has_look as stored_has_look,
             ${actorLook} as actor_look
      from dune.vehicles v
      ${actorJoin}
      left join lateral (
        select * from (${stored}) u
        order by u.prio, u.stored_at desc nulls last, u.look nulls last
        limit 1
      ) st on true
      where v.id = $1::bigint`, [raw]);
    const row = result.rows[0];
    if (!row) return false;

    if (capabilities.look) {
      const clean = (value) => (isSafeName(value) && value.toLowerCase() !== "none" ? value : null);
      if (row.stored_prio != null && row.stored_has_look) {
        sections.look = clean(row.stored_look);
      } else {
        if (row.stored_prio != null && actorReadable) {
          reasons.look = "The vehicle is stored and its stored record has no look column on this database; the world copy of the look is shown.";
        }
        sections.look = actorReadable ? clean(row.actor_look) : null;
      }
    }

    if (capabilities.partDyes) {
      const dyes = await tx.query(`
        select swatch, count(*)::int as parts
        from (
          select ${customizationStatsKeySql("m.stats", "SwatchId")} as swatch
          from dune.vehicles v
          join dune.vehicle_modules m on m.vehicle_id = v.id
          where v.id = $1::bigint
        ) x
        where swatch is not null
        group by swatch
        order by parts desc, swatch
        limit ${PART_DYE_CAP}`, [raw]);
      sections.partDyes = dyes.rows.map((entry) => ({ swatch: entry.swatch, parts: Number(entry.parts) }));
    }
    return true;
  });
  if (!found) throw notFound();
  return shapeResponse(capabilities, sections, reasons);
}

// ------------------------------------------------------------------ base

// Locale-independent order, so ties sort the same on every host.
function codePointCompare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function buildingName(buildingType) {
  const type = String(buildingType || "");
  if (!type) return "Unknown Building";
  return isSafeName(type) ? type : "Unknown Building";
}

export async function baseAppearance(db, id) {
  const raw = parseEntityId(id, "base id");
  const missing = await capabilitiesFor(db, [
    { table: "buildings", columns: ["id"] },
    { table: "building_instances", columns: ["building_id", "owner_entity_id"] },
    { table: "actor_fgl_entities", columns: ["actor_id", "entity_id"] },
    { table: "placeables", columns: ["id", "owner_entity_id", "building_type", "is_hologram"] },
    { table: "actors", columns: ["id", "properties", "class"] }
  ]);
  if (missing.length) {
    const reason = unsupportedReason(missing);
    if (missing.includes("dune.buildings") || missing.includes("dune.buildings.id")) {
      return shapeResponse({ dyed: false, dyes: false }, {}, { dyed: reason, dyes: reason });
    }
    const known = await readSnapshot(db, async (tx) => {
      const exists = await tx.query("select 1 from dune.buildings where id = $1::bigint", [raw]);
      return exists.rows.length > 0;
    });
    if (!known) throw notFound();
    return shapeResponse({ dyed: false, dyes: false }, {}, { dyed: reason, dyes: reason });
  }

  const answer = await readSnapshot(db, async (tx) => {
    const exists = await tx.query("select 1 from dune.buildings where id = $1::bigint", [raw]);
    if (!exists.rows.length) return null;
    const stored = await baseIsBackedUp(tx, Number(raw));

    // Narrow by the base chain first (the same chain the base inventory route
    // uses), reach actors by primary key, and group in SQL. No JSON predicate
    // runs over actors as a whole. Holograms and the base's own totem are not
    // building pieces a player dyes.
    const result = await tx.query(`
      with requested_claims as (
        select distinct b.id, afe.actor_id
        from dune.buildings b
        join dune.building_instances bi on bi.building_id = b.id
        join dune.actor_fgl_entities afe on afe.entity_id = bi.owner_entity_id
        where b.id = $1::bigint
      ), base_entities as (
        select distinct rc.id, claim_afe.entity_id as owner_entity_id
        from requested_claims rc
        join dune.actor_fgl_entities claim_afe on claim_afe.actor_id = rc.actor_id
      ), base_pieces as materialized (
        -- the base's own pieces first, then actors for these ids. Whether actors is
        -- reached by primary key depends on the planner's statistics; the statement
        -- timeout bounds a bad plan (measured on small data only)
        select p.id, coalesce(p.building_type, '') as building_type
        from base_entities be
        join dune.placeables p on p.owner_entity_id = be.owner_entity_id
        where p.is_hologram = false
          and coalesce(p.building_type, '') !~* 'totem'
      ), dyed_pieces as materialized (
        -- materialized so the JSON read happens once per piece, not once per
        -- reference in the safe-name checks below
        select bp.building_type,
               ${actorPropertySql("a", "m_CurrentSwatchCustomization")} as swatch_json
        from base_pieces bp
        join dune.actors a on a.id = bp.id
      ), dyed_named as (
        select building_type, ${safeStringSql("swatch_json")} as swatch from dyed_pieces
      ), dyed as (
        select building_type, swatch from dyed_named where swatch is not null
      ), by_type as (
        -- rn is the cut order: biggest groups first, ties by byte order so the
        -- kept rows do not depend on the database's collation
        select building_type, swatch, count(*)::int as n,
               row_number() over (order by count(*) desc, building_type collate "C", swatch collate "C") as rn
        from dyed group by building_type, swatch
        order by rn
        limit ${BASE_GROUP_CAP + 1}
      ), by_dye as (
        select swatch, count(*)::int as n,
               row_number() over (order by count(*) desc, swatch collate "C") as rn
        from dyed group by swatch
        order by rn
        limit ${BASE_DYE_CAP + 1}
      )
      select kind, building_type, swatch, n from (
        select 'dyed' as kind, 1 as k, rn, building_type, swatch, n from by_type
        union all
        select 'dye', 2, rn, null, swatch, n from by_dye
        union all
        select 'link', 3, 0::bigint, null, null, (select count(*)::int from requested_claims)
      ) u order by k, rn`, [raw]);

    const groups = new Map();
    const dyeRows = [];
    let groupRows = 0;
    let linkCount = 0;
    for (const row of result.rows) {
      if (row.kind === "link") { linkCount = Number(row.n); continue; }
      if (row.kind === "dye") { dyeRows.push({ swatch: row.swatch, count: Number(row.n) }); continue; }
      groupRows += 1;
    }
    const dyedTruncated = groupRows > BASE_GROUP_CAP;
    let seen = 0;
    for (const row of result.rows) {
      if (row.kind !== "dyed") continue;
      seen += 1;
      if (seen > BASE_GROUP_CAP) break;
      const name = buildingName(row.building_type);
      const key = JSON.stringify([name, row.swatch]);
      const entry = groups.get(key);
      if (entry) entry.count += Number(row.n);
      else groups.set(key, { name, swatch: row.swatch, count: Number(row.n) });
    }
    const dyedList = [...groups.values()].sort((a, b) => b.count - a.count || codePointCompare(a.name, b.name) || codePointCompare(a.swatch, b.swatch));
    const dyesTruncated = dyeRows.length > BASE_DYE_CAP;
    const dyesList = dyeRows.slice(0, BASE_DYE_CAP).sort((a, b) => b.count - a.count || codePointCompare(a.swatch, b.swatch));

    const reasons = {};
    if (linkCount === 0) {
      const reason = "This base has no building link in the game database, so its pieces cannot be found.";
      reasons.dyed = reason;
      reasons.dyes = reason;
    }
    const body = shapeResponse({ dyed: true, dyes: true }, {
      dyed: dyedList,
      dyedTruncated,
      dyes: dyesList,
      dyesTruncated
    }, reasons);
    body.stored = stored;
    return body;
  });
  if (!answer) throw notFound();
  return answer;
}

// One answer per base for a short while, and one query at a time per base: a
// dashboard polling many bases cannot hold the shared connection pool. The key
// is the base id alone, so a base is never served another base's answer; errors
// are not cached.
// `run` wraps only the database read, so a cached answer or one already being
// read is returned without taking a place in the concurrency gate.
export function createBaseAppearanceReader({ ttlMs = BASE_CACHE_MS, maxEntries = BASE_CACHE_ENTRIES, now = () => Date.now(), run = (fn) => fn() } = {}) {
  const entries = new Map();
  let cachedDb;
  let cachedGeneration;
  return function readBaseAppearance(db, id) {
    // Validation runs before the cache so a bad id never creates an entry.
    const key = parseEntityId(id, "base id");
    const schemaCache = db.schemaCache;
    // Sample the restore flag before returning a cached answer. The generation
    // also changes when a restore task completes or the watcher observes one.
    const restoring = schemaCache?.refresh();
    if (db !== cachedDb || schemaCache?.generation !== cachedGeneration) {
      entries.clear();
      cachedDb = db;
      cachedGeneration = schemaCache?.generation;
    }
    if (restoring || schemaCache?.enabled === false || !(ttlMs > 0)) return run(() => baseAppearance(db, key));
    const current = entries.get(key);
    if (current && current.expires > now()) return current.promise;
    const promise = run(() => baseAppearance(db, key));
    const entry = { promise, expires: now() + ttlMs };
    entries.delete(key); // re-insert so the Map's order tracks recency, not first insertion
    entries.set(key, entry);
    // A failed read must not be served again.
    promise.catch(() => { if (entries.get(key) === entry) entries.delete(key); });
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    return promise;
  };
}
