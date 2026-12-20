// Player commands: a Player links and reads their own data; only Admin and
// above may read another player's, and only by naming them.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DISCORD_CAPABILITIES, DISCORD_ROLE_TIERS, discordActorCan, minTierForCapability
} from "../src/integrations/discord/policy.js";
import { handleDiscordAdapterRoute } from "../src/integrations/discord/routes.js";
import { buildCommandCatalog } from "../src/integrations/discord/commandCatalog.js";

const TOKEN = "player-access-test-token";
const ROLES = { public: [], player: ["role-player"], moderator: ["role-moderator"], admin: ["role-admin"], owner: ["role-owner"] };
const MAPPING = { playerRoleIds: ["role-player"], moderatorRoleIds: ["role-moderator"], adminRoleIds: ["role-admin"], ownerRoleIds: ["role-owner"] };

const workDir = mkdtempSync(join(tmpdir(), "discord-player-access-"));
const config = { auditLog: join(workDir, "audit.jsonl"), generatedDir: join(workDir, "generated") };
Object.assign(process.env, {
  DUNE_DISCORD_ADAPTER_ENABLED: "true", DUNE_DISCORD_ADAPTER_TOKEN: TOKEN,
  DISCORD_PLAYER_ROLE_IDS: "role-player", DISCORD_MODERATOR_ROLE_IDS: "role-moderator",
  DISCORD_ADMIN_ROLE_IDS: "role-admin", DISCORD_OWNER_ROLE_IDS: "role-owner"
});
delete process.env.DISCORD_OBSERVER_ROLE_IDS;
test.after(() => rmSync(workDir, { recursive: true, force: true }));

// Two players, "Chani" (the caller's own character) and "Stilgar" (someone
// else), plus a second "Duncan" pair to make a name ambiguous. Every item and
// container a query returns is tagged with the id the query was run for, so a
// response says whose data it is.
const PLAYERS = [
  { player_controller_id: "42", player_pawn_id: "84", character_name: "Chani", online_status: "Online" },
  { player_controller_id: "43", player_pawn_id: "85", character_name: "Stilgar", online_status: "Online" },
  { player_controller_id: "44", player_pawn_id: "86", character_name: "Duncan", online_status: "Offline" },
  { player_controller_id: "45", player_pawn_id: "87", character_name: "Duncan", online_status: "Offline" }
];

function createDb(links) {
  const db = {
    reads: [],
    lookups: [],
    transaction: (fn) => fn(db),
    async query(text, values = []) {
      if (text.includes("to_regclass")) return { rows: [{ exists: true }], rowCount: 1 };
      if (text.includes("from dune.discord_player_links dpl")) {
        const controller = links[String(values[0])];
        const player = PLAYERS.find((row) => row.player_controller_id === controller);
        return { rows: player ? [{ discord_user_id: values[0], ...player }] : [], rowCount: player ? 1 : 0 };
      }
      if (text.includes("lower(ps.character_name) = lower($1)")) {
        db.lookups.push({ by: "name", value: values[0] });
        const rows = PLAYERS.filter((row) => row.character_name.toLowerCase() === String(values[0]).toLowerCase())
          .map((row) => ({ ...row, funcom_id: "", fls_id: "" }));
        return { rows, rowCount: rows.length };
      }
      if (text.includes("from dune.player_state ps") && text.includes("ps.player_controller_id::text = $1")) {
        db.lookups.push({ by: "id", value: values[0] });
        const rows = PLAYERS.filter((row) => row.player_controller_id === String(values[0]));
        return { rows, rowCount: rows.length };
      }
      if (text.includes("from dune.inventories") && text.includes("inventory_type = 0") && !text.includes("dune.items")) {
        return { rows: [{ id: 1, max_item_count: 40, max_item_volume: 225 }], rowCount: 1 };
      }
      if (text.includes("from dune.items i")) {
        db.reads.push({ kind: "items", id: String(values[0]) });
        return { rows: [{ id: 1, template_id: `ITEM_OF_${values[0]}`, stack_size: 1, inventory_id: 1, container_id: 1, stats: null }], rowCount: 1 };
      }
      if (text.includes("from dune.placeables p")) {
        db.reads.push({ kind: "storage", id: String(values[0]) });
        return { rows: [{ id: 1, name: `STORAGE_OF_${values[0]}`, class: "x", map: "m", item_count: 1 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
  };
  return db;
}

async function call(path, tier, body, { db, userId = "user-1" } = {}) {
  const out = {};
  await handleDiscordAdapterRoute({
    req: { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } }, res: {},
    path: `/api/integrations/discord/${path}`, config, db,
    readJson: async () => ({ actor: { guildId: "g", channelId: "c", userId, username: "tester", roleIds: ROLES[tier] }, ...body }),
    json: (_res, status, payload) => { out.status = status; out.body = payload; }
  });
  return out;
}

const ownRoutes = [
  ["players/inventory", {}],
  ["players/inventory-search", { query: "x" }],
  ["players/storage", {}],
  ["players/find", { query: "x" }]
];

const auditRows = () => (existsSync(config.auditLog)
  ? readFileSync(config.auditLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((row) => row.action === "discord.player.lookup")
  : []);

test("policy: Player holds self-access capabilities, only Admin and above hold players:lookup", () => {
  const actorFor = (tier) => ({ userId: "u", guildId: "g", channelId: "c", username: "t", roleIds: ROLES[tier] });
  for (const capability of [DISCORD_CAPABILITIES.INVENTORY_READ, DISCORD_CAPABILITIES.STORAGE_READ, DISCORD_CAPABILITIES.PLAYER_LINK_WRITE]) {
    assert.equal(discordActorCan(actorFor("public"), MAPPING, capability), false, `public ${capability}`);
    assert.equal(discordActorCan(actorFor("player"), MAPPING, capability), true, `player ${capability}`);
  }
  assert.equal(minTierForCapability(DISCORD_CAPABILITIES.PLAYERS_LOOKUP), "admin");
  for (const tier of ["public", "player", "moderator"]) assert.equal(discordActorCan(actorFor(tier), MAPPING, DISCORD_CAPABILITIES.PLAYERS_LOOKUP), false, tier);
  for (const tier of ["admin", "owner"]) assert.equal(discordActorCan(actorFor(tier), MAPPING, DISCORD_CAPABILITIES.PLAYERS_LOOKUP), true, tier);
  // Guild data keeps its own, higher tier.
  assert.equal(minTierForCapability(DISCORD_CAPABILITIES.GUILD_READ), "moderator");
  assert.deepEqual(DISCORD_ROLE_TIERS, ["public", "player", "moderator", "admin", "owner"]);
});

test("a linked Player (and Moderator) reads only their own data on every player route", async () => {
  for (const tier of ["player", "moderator"]) {
    for (const [path, body] of ownRoutes) {
      const db = createDb({ "user-1": "42" });
      const out = await call(path, tier, body, { db });
      assert.equal(out.status, 200, `${tier} ${path}: ${JSON.stringify(out.body)}`);
      const text = JSON.stringify(out.body);
      assert.ok(text.includes("OF_84") || text.includes("OF_42"), `${tier} ${path} should hold own data: ${text}`);
      assert.ok(!/OF_(43|85|44|86|45|87)/.test(text), `${tier} ${path} leaked another player: ${text}`);
      assert.ok(db.reads.every((read) => ["84", "42"].includes(read.id)), `${tier} ${path} read ${JSON.stringify(db.reads)}`);
    }
  }
});

test("an unlinked Player gets the not_linked answer on every self route, and can start linking", async () => {
  for (const [path, body] of ownRoutes) {
    const db = createDb({});
    const out = await call(path, "player", body, { db });
    assert.equal(out.status, 403, path);
    assert.equal(out.body.code, "not_linked", path);
    assert.match(out.body.error, /Not linked to a game character\. Use \/dune player link <name> first\./);
    assert.equal(db.reads.length, 0, `${path} must read no player data`);
  }
  const whoami = await call("players/me", "player", {}, { db: createDb({}) });
  assert.equal(whoami.status, 200);
  assert.equal(whoami.body.linked, false);
  const link = await call("players/link", "player", { characterName: "Nobody" }, { db: createDb({}) });
  assert.equal(link.status, 200, JSON.stringify(link.body));
  // An unknown character gets the same reply as a whispered one: nothing says whether it exists.
  assert.equal(link.body.ok, true);
  assert.equal(link.body.pending, true);
  assert.doesNotMatch(JSON.stringify(link.body), /Nobody|not found|Check the character/i);
  assert.equal((await call("players/unlink", "player", {}, { db: createDb({}) })).status, 200);
});

test("a Player or Moderator who names a target is refused, never served, and nothing is looked up", async () => {
  const targets = ["Stilgar", "stilgar", "  Stilgar  ", "43", "85", "Chani", "42", "Nobody", 43, { name: "Stilgar" }, ["Stilgar"], true];
  for (const tier of ["player", "moderator"]) {
    for (const [path, body] of ownRoutes) {
      for (const target of targets) {
        const db = createDb({ "user-1": "42" });
        const out = await call(path, tier, { ...body, player: target }, { db });
        assert.equal(out.status, 403, `${tier} ${path} ${JSON.stringify(target)}`);
        assert.equal(out.body.code, "lookup_not_allowed");
        assert.equal(out.body.error, "Looking up another player needs the Admin role.");
        assert.equal(db.reads.length, 0, `${tier} ${path} ${JSON.stringify(target)} read data`);
        assert.equal(db.lookups.length, 0, `${tier} ${path} ${JSON.stringify(target)} looked a player up`);
        assert.ok(!/OF_|STORAGE_OF/.test(JSON.stringify(out.body)));
      }
    }
  }
});

test("a refused lookup reads the same whether or not the target exists", async () => {
  const exists = await call("players/inventory", "player", { player: "Stilgar" }, { db: createDb({ "user-1": "42" }) });
  const missing = await call("players/inventory", "player", { player: "Nobody At All" }, { db: createDb({ "user-1": "42" }) });
  assert.deepEqual(exists, missing);
});

test("an unlinked Player naming a target is refused for the tier, not asked to link", async () => {
  const out = await call("players/inventory", "player", { player: "Stilgar" }, { db: createDb({}) });
  assert.equal(out.body.code, "lookup_not_allowed");
});

test("other identity fields in the body never change whose data is read", async () => {
  const body = {
    playerControllerId: "43", playerPawnId: "85", player_controller_id: "43", player_pawn_id: "85",
    discordUserId: "user-other", userId: "user-other", characterName: "Stilgar", controllerId: "43", pawnId: "85", id: "43"
  };
  for (const [path, extra] of ownRoutes) {
    const db = createDb({ "user-1": "42", "user-other": "43" });
    const out = await call(path, "player", { ...extra, ...body }, { db });
    assert.equal(out.status, 200, path);
    assert.ok(!/OF_(43|85)/.test(JSON.stringify(out.body)), `${path} followed a body identity field: ${JSON.stringify(out.body)}`);
    assert.ok(db.reads.every((read) => ["84", "42"].includes(read.id)), `${path} read ${JSON.stringify(db.reads)}`);
  }
});

test("a Player cannot reach guild data through the player routes' scope field", async () => {
  for (const path of ["players/storage", "players/find"]) {
    const db = createDb({ "user-1": "42" });
    const out = await call(path, "player", { scope: "guild", query: "x" }, { db });
    assert.equal(out.status, 403, path);
    assert.equal(out.body.code, "not_authorized", path);
    assert.equal(db.reads.length, 0);
    // A Moderator holds guild:read and keeps it.
    assert.equal((await call(path, "moderator", { scope: "guild", query: "x" }, { db: createDb({ "user-1": "42" }) })).status, 200, path);
  }
  for (const path of ["guilds/storage", "guilds/find"]) {
    const out = await call(path, "player", { query: "x" }, { db: createDb({ "user-1": "42" }) });
    assert.equal(out.status, 403, path);
    assert.equal(out.body.code, "not_authorized", path);
  }
});

test("the public tier (no mapped role) is refused on every player route", async () => {
  for (const [path, body] of [...ownRoutes, ["players/me", {}], ["players/link", { characterName: "Chani" }], ["players/link/verify", { code: "x" }], ["players/unlink", {}]]) {
    const out = await call(path, "public", body, { db: createDb({ "user-1": "42" }) });
    assert.equal(out.status, 403, path);
    assert.equal(out.body.code, "not_authorized", path);
  }
});

test("an Admin or Owner can look up another player by name or id, unlinked, and it is audited", async () => {
  for (const tier of ["admin", "owner"]) {
    for (const [path, body] of ownRoutes) {
      for (const target of ["Stilgar", "stilgar", "43"]) {
        const db = createDb({});
        const out = await call(path, tier, { ...body, player: target }, { db, userId: "admin-1" });
        assert.equal(out.status, 200, `${tier} ${path} ${target}: ${JSON.stringify(out.body)}`);
        const text = JSON.stringify(out.body);
        assert.ok(/OF_(43|85)/.test(text), `${tier} ${path} ${target} should hold Stilgar's data: ${text}`);
        assert.ok(!/OF_(42|84)/.test(text), `${path} mixed in the caller's own data`);
      }
    }
  }
  const rows = auditRows().filter((row) => row.detail.result === "allowed");
  assert.equal(rows.length, 2 * ownRoutes.length * 3);
  const sample = rows.find((row) => row.detail.detail.route === "/api/integrations/discord/players/inventory");
  assert.equal(sample.detail.discordUserId, "admin-1");
  assert.equal(sample.detail.targetType, "player");
  assert.equal(sample.detail.targetId, "43");
  assert.equal(sample.detail.capability, "players:lookup");
});

test("an Admin without a target reads their own linked data, and needs the link", async () => {
  const linked = await call("players/inventory", "admin", {}, { db: createDb({ "admin-1": "42" }), userId: "admin-1" });
  assert.equal(linked.status, 200);
  assert.ok(!/OF_(43|85)/.test(JSON.stringify(linked.body)));
  const unlinked = await call("players/inventory", "admin", {}, { db: createDb({}), userId: "admin-1" });
  assert.equal(unlinked.body.code, "not_linked");
  for (const blank of ["", "   ", null]) {
    const out = await call("players/inventory", "admin", { player: blank }, { db: createDb({ "admin-1": "42" }), userId: "admin-1" });
    assert.equal(out.status, 200, JSON.stringify(blank));
  }
});

test("an Admin lookup of an unknown, ambiguous or malformed target fails clearly and serves nothing", async () => {
  const run = (player) => call("players/inventory", "admin", { player }, { db: createDb({}), userId: "admin-1" });
  const missing = await run("Nobody");
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, "player_not_found");
  const ambiguous = await run("Duncan");
  assert.equal(ambiguous.status, 409);
  assert.equal(ambiguous.body.code, "player_ambiguous");
  assert.match(ambiguous.body.error, /id 44/);
  assert.equal((await run("44")).status, 200); // the id disambiguates
  const malformed = await run({ name: "Stilgar" });
  assert.equal(malformed.status, 400);
  assert.equal((await run("x".repeat(65))).status, 400);
});

test("refused lookups are audited as blocked, with the actor and route", async () => {
  await call("players/storage", "player", { player: "Stilgar" }, { db: createDb({ "user-1": "42" }), userId: "audit-player" });
  const row = auditRows().find((entry) => entry.detail.discordUserId === "audit-player");
  assert.ok(row, "the refused lookup must leave an audit row");
  assert.equal(row.detail.result, "blocked");
  assert.equal(row.detail.detail.route, "/api/integrations/discord/players/storage");
  assert.equal(row.detail.detail.reason, "tier_too_low");
});

test("the catalog marks the target param Admin-only on the four routes that take it", () => {
  const withTarget = [];
  for (const group of buildCommandCatalog().groups) {
    for (const sub of group.subcommands) {
      for (const route of sub.routes) {
        for (const param of route.params) {
          if (param.name === "player") withTarget.push({ command: `${group.name} ${sub.name}`, route: route.route, minTier: param.minTier, bodyField: param.bodyField });
        }
      }
    }
  }
  assert.deepEqual(withTarget.map((entry) => entry.route).sort(), [
    "/api/integrations/discord/players/find", "/api/integrations/discord/players/inventory",
    "/api/integrations/discord/players/inventory-search", "/api/integrations/discord/players/storage"
  ]);
  for (const entry of withTarget) {
    assert.equal(entry.minTier, "admin", entry.route);
    assert.equal(entry.bodyField, "player");
  }
});

// ---- audit of failed and refused lookups, bounded per actor ----

const rowsFor = (userId) => auditRows().filter((row) => row.detail.discordUserId === userId);

test("a failed Admin lookup (not found, ambiguous) is audited as blocked, before any data is read", async () => {
  const db = createDb({});
  const missing = await call("players/inventory", "admin", { player: "Nobody At All" }, { db, userId: "failed-admin" });
  assert.equal(missing.status, 404);
  const ambiguous = await call("players/storage", "admin", { player: "Duncan" }, { db, userId: "failed-admin" });
  assert.equal(ambiguous.status, 409);
  assert.equal(db.reads.length, 0, "no player data may be read for a failed lookup");
  const rows = rowsFor("failed-admin");
  assert.deepEqual(rows.map((row) => row.detail.detail.reason).sort(), ["player_ambiguous", "player_not_found"]);
  for (const row of rows) {
    assert.equal(row.detail.result, "blocked");
    assert.equal(row.detail.capability, "players:lookup");
    assert.ok(/players\/(inventory|storage)$/.test(row.detail.detail.route));
  }
});

test("failed Admin lookups write a bounded number of audit rows per minute and report the rest as a count", async () => {
  const { FAILED_LOOKUP_ROWS_PER_MINUTE, failedLookupAuditLimiter } = await import("../src/integrations/discord/playerTarget.js");
  failedLookupAuditLimiter.reset();
  const attempts = FAILED_LOOKUP_ROWS_PER_MINUTE + 15;
  for (let i = 0; i < attempts; i += 1) {
    assert.equal((await call("players/inventory", "admin", { player: `Nobody ${i}` }, { db: createDb({}), userId: "flood-admin" })).status, 404);
  }
  const rows = rowsFor("flood-admin");
  assert.equal(rows.length, FAILED_LOOKUP_ROWS_PER_MINUTE, "rows past the bound must not be written");
  assert.equal(rows[rows.length - 1].detail.detail.furtherRowsSuppressedThisMinute, true);
  // Another actor is not held back by this one's flood.
  await call("players/inventory", "admin", { player: "Nobody" }, { db: createDb({}), userId: "other-admin" });
  assert.equal(rowsFor("other-admin").length, 1);
});

test("refused lookups by a Player write a bounded number of audit rows per minute", async () => {
  const { DENIED_LOOKUP_ROWS_PER_MINUTE, deniedLookupAuditLimiter } = await import("../src/integrations/discord/playerTarget.js");
  deniedLookupAuditLimiter.reset();
  for (let i = 0; i < DENIED_LOOKUP_ROWS_PER_MINUTE + 20; i += 1) {
    const out = await call("players/inventory", "player", { player: "Stilgar" }, { db: createDb({ "denied-spammer": "42" }), userId: "denied-spammer" });
    assert.equal(out.status, 403);
    assert.equal(out.body.code, "lookup_not_allowed");
  }
  assert.equal(rowsFor("denied-spammer").length, DENIED_LOOKUP_ROWS_PER_MINUTE);
  assert.equal(rowsFor("denied-spammer").every((row) => row.detail.result === "blocked"), true);
});

test("the audit limiter writes the first rows of a window, counts the rest and reports the count on the next window", async () => {
  const { createAuditLimiter } = await import("../src/integrations/discord/audit.js");
  let clock = 1000;
  const limiter = createAuditLimiter({ limit: 2, windowMs: 60_000, now: () => clock });
  assert.deepEqual(limiter.admit("a"), { write: true, suppressedBefore: 0, lastInWindow: false });
  assert.deepEqual(limiter.admit("a"), { write: true, suppressedBefore: 0, lastInWindow: true });
  assert.equal(limiter.admit("a").write, false);
  assert.equal(limiter.admit("a").write, false);
  assert.equal(limiter.admit("b").write, true, "keys are independent");
  clock += 60_000;
  assert.deepEqual(limiter.admit("a"), { write: true, suppressedBefore: 2, lastInWindow: false });
  assert.deepEqual(limiter.admit("a"), { write: true, suppressedBefore: 0, lastInWindow: true });
});

test("guild routes refuse a named player instead of ignoring it, for every tier", async () => {
  for (const path of ["guilds/storage", "guilds/find"]) {
    for (const target of ["Stilgar", "43", "Chani", 43, { name: "x" }]) {
      // Moderator cannot look players up: the same refusal as on the player routes.
      const moderator = await call(path, "moderator", { query: "x", player: target }, { db: createDb({ "user-1": "42" }) });
      assert.equal(moderator.status, 403, `${path} moderator ${JSON.stringify(target)}`);
      assert.equal(moderator.body.code, "lookup_not_allowed");
      // Admin may look players up, but not on a route that has no target.
      const db = createDb({ "user-1": "42" });
      const admin = await call(path, "admin", { query: "x", player: target }, { db });
      assert.equal(admin.status, 400, `${path} admin ${JSON.stringify(target)}`);
      assert.equal(admin.body.code, "target_not_supported");
      assert.equal(db.reads.length + db.lookups.length, 0, "nothing may be looked up or read");
    }
    // A blank target is no target: the caller's own guild is served.
    assert.equal((await call(path, "moderator", { query: "x", player: "  " }, { db: createDb({ "user-1": "42" }) })).status, 200, path);
    assert.equal((await call(path, "moderator", { query: "x" }, { db: createDb({ "user-1": "42" }) })).status, 200, path);
  }
});

test("a Player who passes their own character's name is refused too (the field is Admin-only, even for yourself)", async () => {
  for (const path of ["players/inventory", "players/storage", "players/find", "players/inventory-search"]) {
    const out = await call(path, "player", { query: "x", player: "Chani" }, { db: createDb({ "user-1": "42" }) });
    assert.equal(out.status, 403, path);
    assert.equal(out.body.code, "lookup_not_allowed", path);
  }
});
