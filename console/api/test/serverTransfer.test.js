import test from "node:test";
import assert from "node:assert/strict";
import {
  applyServerTransfer,
  baseFootprint,
  findFreePosition,
  findOverlaps,
  normalizePlan,
  normalizeSourceSettings,
  openSourceDb,
  restoreWorldPermissions,
  ServerTransferError,
  sourceDefaults,
  transferTimeoutMs
} from "../src/serverTransfer.js";
import { SYNC_CATEGORIES } from "../src/characterSync.js";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

test("transfer timeout is clamped and a blank or invalid value uses the default", () => {
  const saved = process.env.ADMIN_SERVER_TRANSFER_TIMEOUT_MS;
  try {
    for (const [value, expected] of [[undefined, 300000], ["", 300000], [" \t ", 300000], ["abc", 300000], ["5", 1000], ["600000", 600000], ["99999999", 3600000]]) {
      if (value === undefined) delete process.env.ADMIN_SERVER_TRANSFER_TIMEOUT_MS;
      else process.env.ADMIN_SERVER_TRANSFER_TIMEOUT_MS = value;
      assert.equal(transferTimeoutMs(), expected, `value ${JSON.stringify(value)}`);
    }
  } finally {
    if (saved === undefined) delete process.env.ADMIN_SERVER_TRANSFER_TIMEOUT_MS;
    else process.env.ADMIN_SERVER_TRANSFER_TIMEOUT_MS = saved;
  }
});

// The console container has no env_file: .env reaches it only through the
// compose environment map, so each transfer setting must be passed through.
test("transfer settings are passed through compose and listed in .env.example", () => {
  const compose = readFileSync(resolve(repoRoot, "docker-compose.web.yml"), "utf8");
  const envExample = readFileSync(resolve(repoRoot, ".env.example"), "utf8");
  for (const name of ["ADMIN_TRANSFER_SOURCE_HOST", "ADMIN_TRANSFER_SOURCE_PORT", "ADMIN_TRANSFER_SOURCE_DATABASE", "ADMIN_TRANSFER_SOURCE_USER"]) {
    assert.match(compose, new RegExp(`^\\s+${name}:\\s+"\\$\\{${name}:-\\}"$`, "m"));
    assert.match(envExample, new RegExp(`^${name}=$`, "m"));
  }
  assert.match(compose, /^\s+ADMIN_SERVER_TRANSFER_TIMEOUT_MS:\s+"\$\{ADMIN_SERVER_TRANSFER_TIMEOUT_MS:-300000\}"$/m);
  assert.match(envExample, /^ADMIN_SERVER_TRANSFER_TIMEOUT_MS=300000$/m);
});

test("blank source settings fall back to the AMP defaults", () => {
  const blank = sourceDefaults({
    ADMIN_TRANSFER_SOURCE_HOST: " ",
    ADMIN_TRANSFER_SOURCE_PORT: "\t",
    ADMIN_TRANSFER_SOURCE_DATABASE: "",
    ADMIN_TRANSFER_SOURCE_USER: " "
  });
  assert.deepEqual(blank, sourceDefaults({}));
});

test("configured source defaults never contain a password", () => {
  assert.deepEqual(sourceDefaults({
    ADMIN_TRANSFER_SOURCE_HOST: "amp.example.test",
    ADMIN_TRANSFER_SOURCE_PORT: "15466",
    ADMIN_TRANSFER_SOURCE_DATABASE: "dune_source",
    ADMIN_TRANSFER_SOURCE_USER: "transfer_user",
    ADMIN_TRANSFER_SOURCE_PASSWORD: "fixture value"
  }), { host: "amp.example.test", port: 15466, database: "dune_source", user: "transfer_user" });
});

test("transfer plans reject duplicate players and bases before any import", () => {
  assert.throws(() => normalizePlan({ players: [
    { fls: "9abcdef0", mode: "merge" }, { fls: "9ABCDEF0", mode: "merge" }
  ] }), /player appears more than once/);
  assert.throws(() => normalizePlan({ bases: [
    { totemId: "42" }, { totemId: 42 }
  ] }), /base appears more than once/);
});

const fls = "9ABCDEF0";
const sourcePlayer = { fls, character_name: "Test", online_status: "Offline", character_id: "4", controller_id: "5", pawn_id: "6" };
const destinationPlayer = { ...sourcePlayer, character_id: "51", controller_id: "50", pawn_id: "52" };
const sourcePlayersRef = [sourcePlayer];
const createPlan = { players: [{ fls, mode: "create" }] };
const mergePlan = { players: [{ fls, mode: "merge" }] };

// Character-state reads of the sync (one character, all empty here) and the
// transfer ledger (absent until the first write).
const CHARACTER_STATE_SQL = /from dune\.(actors where id|fgl_entities|journey_story_node|map_areas|consumed_per_player_lore|dialogue_met_npcs|dialogue_taken_nodes|tutorial_per_player|player_faction|player_tags|specialization_tracks|purchased_specialization_keystones|building_progression|player_virtual_currency_balances|mnemonic_recall)/;
const LEDGER_SQL = /console_character_transfer_ledger|pg_control_system|pg_advisory_xact_lock/;

function transferFixture({ initialPlayers = [], readItems, write, ledgerRows = null, totems = [] } = {}) {
  let destination = initialPlayers;
  const sqlCalls = [];
  const ledgerWrites = [];
  const read = (sql, players) => {
    if (sql.includes("pg_control_system")) return { rows: [{ id: "7715" }] };
    if (sql.includes("to_regclass")) return { rows: [{ present: Boolean(ledgerRows) }] };
    if (sql.includes("from dune.console_character_transfer_ledger")) return { rows: ledgerRows || [] };
    if (LEDGER_SQL.test(sql)) return { rows: [] };
    if (sql.includes("from dune.totems") && players === sourcePlayersRef) return { rows: totems };
    if (sql.includes("from dune.applied_patches")) return { rows: [{ checksum: "matching", count: 1 }] };
    if (sql.includes("from dune.player_state")) return { rows: players };
    if (sql.includes("from dune.encrypted_player_state")) return { rows: players };
    if (sql.includes("from dune.totems") || sql.includes("from dune.world_partition")) return { rows: [] };
    if (CHARACTER_STATE_SQL.test(sql)) return { rows: [] };
    assert.fail(sql);
  };
  const source = {
    query: async (sql) => sql.includes("where inv.actor_id") ? { rows: readItems || [] } : read(sql, sourcePlayersRef),
    transaction: async (fn) => fn({ query: async (sql, args) => {
      assert.match(sql, /character_transfer_export/);
      assert.deepEqual(args, [fls]);
      return { rows: [{ data: "{}" }] };
    } })
  };
  const target = {
    query: async (sql) => read(sql, destination),
    transaction: async (fn) => fn({ query: async (sql, args) => {
      sqlCalls.push(sql.trim());
      if (sql.startsWith("set local ") || sql.startsWith("lock table ") || sql.includes("for update nowait")) return { rows: [] };
      if (sql.includes("from dune.player_state ps")) return read(sql, destination);
      if (sql.includes("insert into dune.console_character_transfer_ledger")) { ledgerWrites.push(JSON.parse(args[1])); return { rows: [] }; }
      if (LEDGER_SQL.test(sql) || sql.includes("to_regclass")) return read(sql, destination);
      if (CHARACTER_STATE_SQL.test(sql) && !sql.includes("for update")) return { rows: [] };
      return write(sql, args);
    } })
  };
  return { source, target, sqlCalls, ledgerWrites, setDestination: (rows) => { destination = rows; }, setLedger: (rows) => { ledgerRows = rows; } };
}

test("character transfer dry runs roll back and write failures leave no partial import", async () => {
  const committed = [];
  let staged = [];
  let failAfterInsert = false;
  let backups = 0;
  const { source, target } = transferFixture({ write: (sql, args) => {
    if (sql.includes("character_transfer_import")) {
      assert.deepEqual(args, ["{}", fls, "Test"]);
      staged.push(fls);
      return { rows: [{ id: "50" }] };
    }
    if (sql.includes("where player_controller_id")) {
      if (failAfterInsert) throw new Error("simulated write failure");
      return { rows: [{ character_id: "51", pawn_id: "52" }] };
    }
    assert.fail(sql);
  } });
  const transaction = target.transaction;
  target.transaction = async (fn) => {
    staged = [];
    const result = await transaction(fn);
    committed.push(...staged);
    return result;
  };
  const options = { beforeWrite: async () => { backups += 1; } };
  assert.equal((await applyServerTransfer(source, target, createPlan, options)).players[0].characterId, "51");
  assert.deepEqual(committed, []);
  assert.equal(backups, 0);

  failAfterInsert = true;
  await assert.rejects(applyServerTransfer(source, target, { ...createPlan, dryRun: false }, options), /simulated write failure/);
  assert.deepEqual(committed, []);
  assert.equal(backups, 1);

  failAfterInsert = false;
  assert.equal((await applyServerTransfer(source, target, { ...createPlan, dryRun: false }, options)).dryRun, false);
  assert.deepEqual(committed, [fls]);
  assert.equal(backups, 2);
});

test("transfer refuses a destination character created during backup before invoking the game importer", async () => {
  const { source, target, sqlCalls, setDestination } = transferFixture({ write: assert.fail });
  await assert.rejects(applyServerTransfer(source, target, { ...createPlan, dryRun: false }, {
    beforeWrite: async () => setDestination([destinationPlayer])
  }), { statusCode: 409, code: "player_exists" });
  const lockIndex = sqlCalls.findIndex((sql) => sql.includes("lock table dune.encrypted_accounts, dune.encrypted_player_state"));
  assert.ok(lockIndex >= 0 && lockIndex < sqlCalls.findIndex((sql) => sql.includes("from dune.player_state")));
  assert.equal(sqlCalls.some((sql) => sql.includes("character_transfer_import")), false);
});

test("merge refuses a replacement character or a login that began during backup", async () => {
  for (const [destination, code] of [
    [{ ...destinationPlayer, character_id: "57" }, "player_changed"],
    [{ ...destinationPlayer, online_status: "Online" }, "player_online"],
    [{ ...destinationPlayer, online_status: "LoggingOut" }, "player_online"]
  ]) {
    const { source, target, sqlCalls, setDestination } = transferFixture({ initialPlayers: [destinationPlayer], write: assert.fail });
    await assert.rejects(applyServerTransfer(source, target, { ...mergePlan, dryRun: false }, {
      beforeWrite: async () => setDestination([destination])
    }), { statusCode: 409, code });
    assert.ok(sqlCalls.some((sql) => sql.includes("for update nowait")));
    assert.equal(sqlCalls.some((sql) => sql.startsWith("lock table")), false);
  }
});

test("merge measures existing inventory volume and skips entire stacks that no longer fit", async () => {
  const stack = (id, stack_size, volume_override) => ({
    id, template_id: "AluminiumBar", inventory_type: 0, stack_size, volume_override
  });
  const inserts = [];
  const { source, target } = transferFixture({
    initialPlayers: [destinationPlayer],
    readItems: [stack("101", "3", 2), stack("102", "2", 2), stack("103", "1", 2), stack("104", "1", 1)],
    write: (sql, args) => {
      if (sql.includes("order by id for update")) return { rows: [{ id: "22" }] };
      if (sql.includes("from dune.inventories")) {
        return { rows: [{ id: "22", inventory_type: 0, max_item_count: 10, max_item_volume: 10, item_count: 1, positions: ["0"], templates: ["IronBar"] }] };
      }
      if (sql.includes("select template_id, stack_size, volume_override")) {
        return { rows: [{ template_id: "IronBar", stack_size: "2", volume_override: 1 }] };
      }
      if (sql.includes("insert into dune.items")) {
        inserts.push(args);
        return { rows: [{ id: String(199 + inserts.length) }] };
      }
      assert.fail(sql);
    }
  });
  const plan = { players: [{ fls, mode: "merge", merge: { itemIds: ["101", "102", "103", "104"] } }], dryRun: false };
  const { items } = (await applyServerTransfer(source, target, plan)).players[0];
  assert.deepEqual(items.transferred.map((item) => item.sourceId), ["101", "103"]);
  assert.deepEqual(items.skipped.map((item) => item.id), ["102", "104"]);
  assert.ok(items.skipped.every((item) => item.reason.includes("remaining volume")));
  assert.deepEqual(inserts.map((args) => args.slice(0, 3)), [["22", "3", "1"], ["22", "1", "2"]]);
});

test("world base permissions follow actor ids for vertically aligned containers", async () => {
  const writes = [];
  const tx = { query: async (sql, values) => writes.push(values) };
  const stacked = [
    { transfer_id: "7", actor_name: "Lower", ranks: [{ playerId: "6", rank: 2 }] },
    { transfer_id: "8", actor_name: "Upper", ranks: [{ playerId: "5", rank: 1 }, { playerId: "7", rank: 2 }] }
  ];
  const restored = await restoreWorldPermissions(tx, stacked, { owner: { controllerId: "5" } },
    new Map([["8", "102"], ["7", "101"]]), "50", new Map([["6", "60"], ["7", "70"]]));
  assert.deepEqual(writes.filter((values) => values.length === 3), [["101", "60", 2], ["102", "50", 1], ["102", "70", 2]]);
  assert.deepEqual(restored, { actors: 2, ranks: 3, droppedRanks: 0, unmatched: 0 });
  await assert.rejects(restoreWorldPermissions(tx, stacked, {}, new Map(), "50", new Map()), { code: "base_permissions_unmapped" });
});


// A key-shaped placeholder, assembled at runtime so secret scanners do not
// read the test source as a private key block.
const PEM_LABEL = ["OPENSSH", "PRIVATE", "KEY"].join(" ");
const fakeKey = (body) => `-----BEGIN ${PEM_LABEL}-----\n${body}\n-----END ${PEM_LABEL}-----`;
const base = (totemId, x, y, footprint = 6500, extra = {}) => ({
  totemId, name: `Base ${totemId}`, map: "HaggaBasin", dimensionIndex: 0, location: { x, y, z: 1000 }, footprint, ...extra
});

test("baseFootprint uses the land claim radius, or the farthest piece plus a margin", () => {
  assert.equal(baseFootprint(6491, 2000), 6491);
  assert.equal(baseFootprint(6491, 9000), 10000);
  assert.equal(baseFootprint(0, 0), 6500);
});

test("findOverlaps only counts bases on the same map and dimension closer than both footprints", () => {
  const imported = base("1", 0, 0);
  const obstacles = [
    base("2", 10000, 0),                                   // 10000 < 13000: overlap
    base("3", 20000, 0),                                   // far enough
    base("4", 0, 0, 6500, { map: "DeepDesert" }),          // other map
    base("5", 0, 0, 6500, { dimensionIndex: 1 })           // other dimension
  ];
  const hits = findOverlaps(imported, imported.location, obstacles);
  assert.deepEqual(hits.map((h) => h.totemId), ["2"]);
  assert.equal(hits[0].distance, 10000);
  assert.equal(hits[0].required, 13000);
});

test("findFreePosition keeps a free base where it is", () => {
  const result = findFreePosition(base("1", 0, 0), [base("2", 50000, 0)]);
  assert.deepEqual(result, { x: 0, y: 0, z: 1000, moved: 0, offset: { x: 0, y: 0 } });
});

test("findFreePosition moves an overlapping base to the nearest free ring without changing height", () => {
  const imported = base("1", 0, 0);
  const result = findFreePosition(imported, [base("2", 0, 0)], { step: 1000 });
  assert.ok(result, "a free spot exists");
  assert.equal(result.z, 1000);
  // Exactly the first ring that clears both footprints (13000 apart).
  assert.equal(result.moved, 13000);
  assert.ok(Math.hypot(result.x, result.y) >= 13000 - 0.01);
  assert.deepEqual(findOverlaps(imported, result, [base("2", 0, 0)]), []);
});

test("findFreePosition avoids every obstacle and gives up beyond the search radius", () => {
  const imported = base("1", 0, 0);
  const ring = [base("2", 0, 0), base("3", 14000, 0), base("4", -14000, 0)];
  const result = findFreePosition(imported, ring, { step: 1000 });
  assert.ok(result);
  assert.deepEqual(findOverlaps(imported, result, ring), []);
  assert.equal(findFreePosition(imported, [base("2", 0, 0, 1e9)], { step: 1000, maxRings: 3 }), null);
});

test("normalizeSourceSettings applies AMP defaults and rejects unsafe values", () => {
  assert.deepEqual(normalizeSourceSettings({}), { host: "127.0.0.1", port: 15532, database: "dune", user: "postgres", password: "" });
  assert.throws(() => normalizeSourceSettings({ host: "a b" }), ServerTransferError);
  assert.throws(() => normalizeSourceSettings({ port: 70000 }), /port/);
  assert.throws(() => normalizeSourceSettings({ database: "dune;drop" }), /database/);
  assert.throws(() => normalizeSourceSettings({ user: "x'--" }), /user/);
});

test("normalizePlan defaults to a dry run and validates every entry", () => {
  const plan = normalizePlan({
    players: [{ fls: "A1B2C3D4E5F60718", mode: "merge", merge: { itemIds: ["12", "12", "13"], progression: true, buildingSets: "yes" } }],
    bases: [{ totemId: "23" }]
  });
  assert.equal(plan.dryRun, true);
  assert.deepEqual(plan.players[0].merge, { itemIds: ["12", "13"], progression: true, specializations: false, buildingSets: false });
  assert.deepEqual(plan.bases[0], { totemId: "23", owner: "unassigned", placement: "world", repeat: false });
  assert.deepEqual(plan.players[0].sync.categories, SYNC_CATEGORIES.filter((category) => category !== "items"));
  assert.deepEqual(normalizePlan({ players: [{ fls: "ABCDEF12", mode: "sync", sync: { categories: ["lore", "items"] } }] }).players[0].sync.categories, ["items", "lore"]);
  assert.throws(() => normalizePlan({ players: [{ fls: "ABCDEF12", mode: "sync", sync: { categories: ["guilds"] } }] }), /sync categories/);
  assert.throws(() => normalizePlan({ players: [{ fls: "ABCDEF12", mode: "sync", sync: { categories: [] } }] }), /at least one category/);
  assert.equal(normalizePlan({ dryRun: false }).dryRun, false);
  assert.throws(() => normalizePlan({ players: [{ fls: "nothex!", mode: "merge" }] }), /FLS/);
  assert.throws(() => normalizePlan({ players: [{ fls: "ABCDEF12", mode: "delete" }] }), /mode/);
  assert.throws(() => normalizePlan({ players: [{ fls: "ABCDEF12", mode: "merge", merge: { itemIds: ["1; drop"] } }] }), /Invalid id/);
  assert.throws(() => normalizePlan({ bases: [{ totemId: "23", placement: "moon" }] }), /placement/);
});

test("the source connection is read-only and its transactions are always rolled back", async () => {
  const log = [];
  let poolOptions;
  class FakePool {
    constructor(options) { poolOptions = options; }
    on() {}
    query(text) { log.push(`pool:${text}`); return { rows: [] }; }
    connect() {
      return { query: async (text) => { log.push(text); return { rows: [] }; }, release: () => log.push("release") };
    }
    end() {}
  }
  const source = openSourceDb(normalizeSourceSettings({}), { PoolImpl: FakePool });
  assert.match(poolOptions.options, /default_transaction_read_only=on/);
  const value = await source.transaction(async (tx) => { await tx.query("insert into pg_temp.export_data values (1)"); return 42; });
  assert.equal(value, 42);
  assert.deepEqual(log, ["begin read write", "insert into pg_temp.export_data values (1)", "rollback", "release"]);
  log.length = 0;
  await assert.rejects(source.transaction(async () => { throw new Error("boom"); }), /boom/);
  assert.deepEqual(log, ["begin read write", "rollback", "release"]);
});

test("imported bases that already stand side by side are not pushed apart; a moved one avoids them", async () => {
  const { analyzeServerTransfer } = await import("../src/serverTransfer.js");
  const rows = (bases) => ({ rows: bases.map((b) => ({ totem_id: b.id, map: "HaggaBasin", partition_id: "1", partition_map: "Survival_1", dimension_index: 0, x: b.x, y: b.y, z: 0, claim_radius: 6500, name: b.id, building_id: b.id, pieces: 1, extent: 0, placeables: 0, controller_id: null })) });
  const fakeDb = (bases) => ({
    query: async (sql) => {
      if (sql.includes("from dune.player_state ps")) return { rows: [] };
      if (sql.includes("from dune.totems")) return rows(bases);
      if (sql.includes("applied_patches")) return { rows: [{ checksum: "x", count: 1 }] };
      return { rows: [{ partition_id: "1", map: "Survival_1", dimension_index: 0 }] };
    }
  });
  // Source bases A and B are 5000 apart (closer than two claims) and coexist;
  // target base T sits on A.
  const source = fakeDb([{ id: "1", x: 0, y: 0 }, { id: "2", x: 5000, y: 0 }]);
  const target = fakeDb([{ id: "9", x: 0, y: 0 }]);
  const a = await analyzeServerTransfer(source, target);
  const [A, B] = a.bases;
  assert.equal(A.overlaps.length, 1, "A overlaps the target base");
  assert.equal(B.overlaps.length, 1, "B overlaps the target base too (5000 < 13000)");
  assert.ok(A.suggested.moved > 0 && B.suggested.moved > 0);
  // Neither lands on the target base nor on the other's final spot.
  assert.ok(Math.hypot(A.suggested.x - B.suggested.x, A.suggested.y - B.suggested.y) >= 13000 - 1);
  const far = await analyzeServerTransfer(fakeDb([{ id: "1", x: 0, y: 0 }, { id: "2", x: 5000, y: 0 }]), fakeDb([{ id: "9", x: 900000, y: 0 }]));
  assert.deepEqual(far.bases.map((b) => [b.overlaps.length, b.suggested.moved]), [[0, 0], [0, 0]], "coexisting source bases stay put");
});

test("SSH settings validation, AMP port discovery and ssh error messages", async () => {
  const { normalizeSshSettings, parseAmpPorts, pickAmpPort, sshFailureMessage } = await import("../src/sourceTunnel.js");
  const key = fakeKey("AAAA");
  assert.equal(normalizeSshSettings(null), null);
  assert.equal(normalizeSshSettings({ host: "" }), null);
  assert.deepEqual(normalizeSshSettings({ host: "203.0.113.9", user: "root", privateKey: `${key}\r\n` }), { host: "203.0.113.9", port: 22, user: "root", privateKey: `${key}\n`, instance: "" });
  assert.throws(() => normalizeSshSettings({ host: "a b", user: "root", privateKey: key }), /SSH host/);
  assert.throws(() => normalizeSshSettings({ host: "h", user: "root;rm", privateKey: key }), /SSH user/);
  assert.throws(() => normalizeSshSettings({ host: "h", user: "root", privateKey: "ssh-ed25519 AAAA public" }), /private key/);
  assert.throws(() => normalizeSshSettings({ host: "h", user: "root", privateKey: key, instance: "../x" }), /instance/);

  const found = parseAmpPorts("/home/amp/.ampdata/instances/dune01/duneawakening/server/state/ports.env:DUNE_PG_PORT=15632\n/home/amp/.ampdata/instances/test/duneawakening/server/state/ports.env:DUNE_PG_PORT=15732\nnoise");
  assert.deepEqual(found, [{ instance: "dune01", port: 15632 }, { instance: "test", port: 15732 }]);
  assert.deepEqual(pickAmpPort(found, "test"), { instance: "test", port: 15732 });
  assert.throws(() => pickAmpPort(found), /Several AMP Dune instances/);
  assert.throws(() => pickAmpPort([]), /No AMP Dune instance/);
  assert.deepEqual(pickAmpPort(found.slice(0, 1)), { instance: "dune01", port: 15632 });

  const ssh = { host: "h", port: 22, user: "u" };
  assert.match(sshFailureMessage("u@h: Permission denied (publickey).", ssh), /refused/);
  assert.match(sshFailureMessage("Host key verification failed.", ssh), /host key/);
  assert.match(sshFailureMessage("ssh: connect to host h port 22: Connection refused", ssh), /No SSH connection/);
});

test("SSH password login settings", async () => {
  const { normalizeSshSettings, sshFailureMessage } = await import("../src/sourceTunnel.js");
  assert.deepEqual(normalizeSshSettings({ host: "h", user: "root", password: "pw" }), { host: "h", port: 22, user: "root", password: "pw", instance: "" });
  assert.throws(() => normalizeSshSettings({ host: "h", user: "root", password: "a\nb" }), /password/);
  assert.throws(() => normalizeSshSettings({ host: "h", user: "root", password: "pw", privateKey: fakeKey("A") }), /not both/);
  assert.throws(() => normalizeSshSettings({ host: "h", user: "root" }), /password, or paste/);
  assert.match(sshFailureMessage("Permission denied (password).", { host: "h", user: "root", password: "x" }), /PasswordAuthentication/);
});

test("database probes report each side separately", async () => {
  const { probeTarget, probeSource, databasesUnavailable } = await import("../src/serverTransfer.js");
  const ok = { query: async () => ({ rows: [{}] }) };
  const refused = { query: async () => { throw new Error("connect ECONNREFUSED 127.0.0.1:15432"); } };
  const unreachable = { query: async () => { const e = new Error("x"); e.code = "source_unreachable"; throw e; } };
  assert.deepEqual(await probeTarget(ok), { state: "ok" });
  assert.equal((await probeTarget(refused)).state, "down");
  assert.equal((await probeSource(unreachable)).state, "unreachable");
  const error = databasesUnavailable({ target: { state: "down" }, source: { state: "ok" } });
  assert.equal(error.code, "databases_unavailable");
  assert.equal(error.statusCode, 503);
  assert.match(error.message, /Dune Docker database \(target\)/);
  assert.doesNotMatch(error.message, /source/);
});

test("sync copies only items that were never transferred and records them in the ledger", async () => {
  const item = (id) => ({ id, template_id: "IronBar", inventory_type: 0, stack_size: "1", position_index: "0", volume_override: 0 });
  const inserts = [];
  const { source, target, ledgerWrites } = transferFixture({
    initialPlayers: [destinationPlayer],
    readItems: [item("101"), item("102")],
    ledgerRows: [{ fls, kind: "item", source_ref: "101", transferred_at: "2026-12-01" }],
    write: (sql, args) => {
      if (sql.includes("order by id for update")) return { rows: [{ id: "22" }] };
      if (sql.includes("from dune.inventories")) {
        return { rows: [{ id: "22", inventory_type: 0, max_item_count: 10, max_item_volume: 0, item_count: 0, positions: [], templates: [] }] };
      }
      if (sql.includes("insert into dune.items")) {
        inserts.push(args);
        return { rows: [{ id: "300" }] };
      }
      assert.fail(sql);
    }
  });
  const defaultReport = await applyServerTransfer(source, target, { players: [{ fls, mode: "sync" }] });
  assert.equal(defaultReport.players[0].items, undefined);
  assert.equal(inserts.length, 0);
  const report = await applyServerTransfer(source, target, { players: [{ fls, mode: "sync", sync: { categories: ["items"] } }] });
  assert.equal(report.players[0].action, "synced");
  assert.deepEqual(report.players[0].items.transferred.map((i) => i.sourceId), ["102"]);
  assert.equal(inserts.length, 1);
  const entries = ledgerWrites.flat();
  assert.deepEqual(entries.filter((e) => e.kind === "item").map((e) => [e.source_ref, e.target_ref]), [["102", "300"]]);
  assert.equal(entries.find((e) => e.kind === "run").details.mode, "sync");
});

test("a committed transfer records its before and after activity while dry runs and receipt failures preserve transfer behavior", async () => {
  const receipts = [];
  let failReceipt = false;
  const { source, target, sqlCalls, ledgerWrites } = transferFixture({
    initialPlayers: [destinationPlayer],
    readItems: [{ template_id: "SolarisCoin", stack_size: "10" }],
    write(sql, args) {
      if (/(savepoint|release savepoint) server_activity/.test(sql)) return { rows: [] };
      if (sql.includes("from dune.player_state") && sql.includes("account_id::text")) return { rows: [{ account_id: "3" }] };
      if (sql.includes("i.stats ? 'FAugmentedItemStats'")) return { rows: [{ template_id: "SolarisCoin", stack_size: "5" }] };
      if (sql.includes("insert into dune.console_activity_transfer")) {
        if (failReceipt) throw new Error("fixture receipt write error");
        receipts.push({ build: args[0], players: JSON.parse(args[1]), bases: JSON.parse(args[2]) });
        return { rows: [] };
      }
      assert.fail(sql);
    }
  });
  const query = target.query;
  target.query = (sql, args) => args?.[0] === "dune.console_activity_wallet" ? { rows: [{ exists: true }] } : query(sql, args);
  const plan = { players: [{ fls, mode: "sync" }] };
  const options = { recordActivity: true, serverBuild: "fixture" };
  assert.equal((await applyServerTransfer(source, target, plan, options)).dryRun, true);
  assert.deepEqual(receipts, []);
  assert.equal(sqlCalls.some((sql) => sql.includes("server_activity")), false);

  assert.equal((await applyServerTransfer(source, target, { ...plan, dryRun: false }, options)).ok, true);
  assert.equal(receipts[0].build, "fixture");
  const [player] = receipts[0].players;
  assert.deepEqual([player.accountId, player.source.coins, player.before.coins, player.after.coins], ["3", "10", "5", "5"]);

  failReceipt = true;
  const previousRuns = ledgerWrites.length;
  const report = await applyServerTransfer(source, target, { ...plan, dryRun: false }, options);
  assert.equal(report.ok, true);
  assert.equal(ledgerWrites.length, previousRuns + 1);
  assert.match(report.warnings.join("\n"), /could not record the detailed transfer/);
  assert.equal(receipts.length, 1);
  assert.ok(sqlCalls.includes("rollback to savepoint server_activity"));
});

const baseTotem = {
  totem_id: "900", map: "Survival_1", partition_id: "1", dimension_index: 0, partition_map: "Survival_1",
  x: 0, y: 0, z: 0, claim_radius: 0, name: "Home", controller_id: "5", fls, owner_name: "Test",
  building_id: "77", pieces: 1, extent: 0, placeables: 0
};
const baseLedger = [{ fls, kind: "base", source_ref: "900", transferred_at: "2026-12-01", target_ref: "12" }];
const basePlan = { bases: [{ totemId: "900", owner: "player", placement: "backup" }] };

test("a base that was already transferred is refused unless a second copy is confirmed", async () => {
  const { source, target } = transferFixture({
    initialPlayers: [destinationPlayer],
    totems: [baseTotem],
    ledgerRows: baseLedger,
    write: assert.fail
  });
  await assert.rejects(applyServerTransfer(source, target, basePlan), { statusCode: 409, code: "base_already_transferred" });
});

test("base import revalidates the ledger under its transaction lock after preparing the backup", async () => {
  const { source, target, setLedger, sqlCalls, ledgerWrites } = transferFixture({
    initialPlayers: [destinationPlayer],
    totems: [baseTotem],
    write: assert.fail
  });
  const query = source.query;
  const base = { ...baseTotem, owner_id: "5", state: "Default" };
  source.query = async (sql) => {
    if (/to_regclass|to_regprocedure/.test(sql)) return { rows: [{ exists: true }] };
    if (sql.includes("to_regtype")) return { rows: [{ kinds: [
      "act", "fgl", "inv", "itm", "bbp", "PermissionActor", "PermissionActorRank", "ActorInventory", "Building",
      "BuildingInstance", "Placeable", "Totem", "BaseBackup", "BaseBackupLinkedActor", "LandclaimSegment",
      "TaxInvoice", "Sinkchart", "BuildingBlueprintInstance", "BuildingBlueprintPlaceable", "BuildingBlueprintPentashield", "Character"
    ] }] };
    if (sql.includes("with base as")) return { rows: [base] };
    return query(sql);
  };
  source.transaction = async (fn) => fn({ query: async (sql) => {
    if (sql.includes("select totem_id, owner_id, state")) return { rows: [base] };
    if (sql.includes("returning transfer_id")) return { rows: [{ transfer_id: 1 }] };
    if (sql.includes("filter (where kind = 'BuildingInstance')")) return { rows: [{ pieces: 1, placeables: 0, items: 0 }] };
    if (sql.includes("jsonb_pretty")) return { rows: [{ text: "{}" }] };
    return { rows: [] };
  } });
  await assert.rejects(applyServerTransfer(source, target, { ...basePlan, dryRun: false }, {
    beforeWrite: async () => setLedger(baseLedger)
  }), { statusCode: 409, code: "base_already_transferred" });
  const lock = sqlCalls.findIndex((sql) => sql.includes("pg_advisory_xact_lock"));
  const lookup = sqlCalls.findIndex((sql) => sql.includes("from dune.console_character_transfer_ledger"));
  assert.ok(lock >= 0 && lookup > lock);
  assert.deepEqual(ledgerWrites, []);
});
