// GM Ingame Console relay: queue, allow-list gate, delivery and acks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  GM_RELAY_TTL_MS, ackRelay, enqueueRelay, parseAckBody, pollRelay, recentRelays,
  playerRelayToken, relayFlsFromToken, resolveRelayCommand, listRelayClients, noteRelayClient,
  getRelayCatalog, publicCatalog, serverTaskFor, relayUrlFromRequest, clientIni,
} from "../src/gmRelay.js";

const ADMIN = "A1B2C3D4E5F60718";
const OTHER = "AABBCCDDEEFF0011";

function repo(whitelist = [ADMIN]) {
  const root = mkdtempSync(join(tmpdir(), "gm-relay-"));
  mkdirSync(join(root, "runtime/container"), { recursive: true });
  writeFileSync(join(root, "runtime/container/fls-gm-whitelist.txt"), `# comment\n${whitelist.join("\n")}\n`);
  return root;
}

// The repository root, independent of the directory the tests are started from,
// so the catalog is always built from the real runtime/data files.
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const catalog = getRelayCatalog(REPO_ROOT);
const lines = (key, action, params) => resolveRelayCommand(catalog, key, action, params).lines;

test("catalog mirrors the in-game GM interface: 8 categories, unique keys", () => {
  const categories = publicCatalog(catalog);
  assert.deepEqual(categories.map((c) => c.title), ["Player", "Items & Sets", "Vehicles & Map", "World & Weather", "Build & AI", "Worm & Spice", "Debug & Tools", "Server & Log"]);
  const keys = categories.flatMap((c) => c.groups.flatMap((g) => g.commands.map((cmd) => cmd.key)));
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.length >= 100, `expected the full command set, got ${keys.length}`);
});

test("resolves switches, toggles and the overlay's own console commands", () => {
  assert.deepEqual(lines("demigod", "on"), ["Demigod 1"]);
  assert.deepEqual(lines("demigod", "off"), ["Demigod 0"]);
  assert.deepEqual(lines("invisible", "on"), ["IgnoreMe 1"]);
  assert.deepEqual(lines("no_dehydration", "on"), ["EnableDehydration 0"]);
  assert.ok(!catalog.byKey.has("reveal_fog"), "FogOfWarVisibility never reveals the map");
  assert.deepEqual(lines("god", "on"), ["God"]);
  assert.throws(() => lines("god", "off"), /no off command/);
  assert.throws(() => lines("exec rm", "on"), /Unknown GM command/);
});

test("fills parameters and validates their ranges and characters", () => {
  assert.deepEqual(lines("set_health", "on", { value: 500 }), ["SetPlayerHealth 500"]);
  assert.deepEqual(lines("set_health", "on", {}), ["SetPlayerHealth 150"], "defaults apply");
  assert.deepEqual(lines("spawn_item", "on", { item: "T6_Augment_Armor1", quantity: 5, durability: 0.5, quality: 3 }), ["AddItemToInventory T6_Augment_Armor1 5 0.5 3"]);
  assert.deepEqual(lines("spawn_sandstorm", "on", { large: true }), ["SpawnSandStorm 1 1 1 0 0 4000"], "the classic admin panel's argument order");
  assert.deepEqual(lines("spawn_coriolis", "on", {}), ["SpawnCoriolis 0 False False"]);
  assert.deepEqual(lines("worm_movement", "off"), ["SandwormSetEnableMovement 0"]);
  assert.deepEqual(lines("spawn_ai", "on", { preset: "Civ_Atre_SH_T1_Civilian" }), ["SpawnAi Civ_Atre_SH_T1_Civilian 1"]);
  assert.deepEqual(lines("spice_vision_trigger", "on", {}), ["TriggerSpiceVision"], "optional text may be empty");
  assert.deepEqual(lines("tp_poi", "on", { poi: "-62220 304371 1687" }), ["TeleportToExact -62220 304371 1687"]);
  assert.deepEqual(lines("profile_architect", "on"), ["Fly", "SetNoBuildingCostsCheat 1", "InventoryEnableRestrictions 0"]);
  assert.throws(() => lines("set_health", "on", { value: 5 }), /between 10 and 2000/);
  assert.throws(() => lines("set_health", "on", { value: "1.5" }), /whole number/);
  assert.throws(() => lines("tp_player", "on", { name: "a b" }), /not allowed/);
  assert.throws(() => lines("override_stat", "on", { name: "Health|God" }), /not allowed/);
  assert.throws(() => lines("tp_poi", "on", { poi: "0 0 0; God" }), /valid location/);
  assert.throws(() => lines("console_command", "on", { command: "God\nFly" }), /single line/);
  assert.deepEqual(lines("console_command", "on", { command: "sethydration 50" }), ["sethydration 50"]);
});

test("client package relay URL is the address it was downloaded from", () => {
  assert.equal(relayUrlFromRequest({ host: "203.0.113.10:8088" }), "http://203.0.113.10:8088");
  assert.equal(relayUrlFromRequest({ host: "dune.example.org", encrypted: true }), "https://dune.example.org");
  // The stack's TLS front proxies on this host: trust its forwarded headers.
  assert.equal(relayUrlFromRequest({ host: "127.0.0.1:8088", remoteAddress: "127.0.0.1", forwardedProto: "https", forwardedHost: "dune.example.org" }), "https://dune.example.org");
  // ...but never from a remote peer.
  assert.equal(relayUrlFromRequest({ host: "203.0.113.10:8088", remoteAddress: "203.0.113.9", forwardedHost: "evil.example" }), "http://203.0.113.10:8088");
  assert.equal(relayUrlFromRequest({ host: "localhost:8088" }), null, "a package must not point at localhost");
  assert.equal(relayUrlFromRequest({ host: "a b" }), null);
  assert.match(clientIni("http://203.0.113.10:8088", "ab".repeat(32)), /^url=http:\/\/203\.0\.113\.10:8088$/m);
});

test("vehicle spawns run as a console server task, owned by the target player", () => {
  const root = repo();
  const task = serverTaskFor(root, { target: ADMIN.toLowerCase(), key: "spawn_vehicle", action: "on", params: { vehicle: "Sandbike Default" } });
  assert.equal(task.operation, "adminSpawnVehicle");
  assert.deepEqual(task.payload, { playerId: ADMIN, vehicleId: "Sandbike", template: "Default", offset: 1000 });
  assert.equal(serverTaskFor(root, { target: ADMIN, key: "god", action: "on", params: {} }), null, "everything else is relayed");
  assert.throws(() => serverTaskFor(root, { target: "*", key: "spawn_vehicle", action: "on", params: { vehicle: "Sandbike Default" } }), /one player/);
  assert.throws(() => serverTaskFor(root, { target: OTHER, key: "spawn_vehicle", action: "on", params: { vehicle: "Sandbike Default" } }), /allow-list/);
  assert.throws(() => serverTaskFor(root, { target: ADMIN, key: "spawn_vehicle", action: "on", params: { vehicle: "Sandbike; God" } }), /valid vehicle/);
});

test("in-game test fixes: field types, worm aggro, full flag reset", () => {
  assert.deepEqual(lines("field_activate_type", "on", {}), ["ResourceFieldActivateNearestFieldOfType DA_FieldType_Spice_Small"]);
  assert.deepEqual(lines("field_activate_type", "on", { type: "DA_FieldType_Spice_Medium" }), ["ResourceFieldActivateNearestFieldOfType DA_FieldType_Spice_Medium"]);
  assert.throws(() => lines("field_activate_type", "on", { type: "MediumSpiceField" }), /valid field type/);
  assert.deepEqual(lines("worm_target_player", "on", {}), ["SandwormSetMyThreatScore 10000"], "hunts the relay's target player");
  assert.deepEqual(lines("worm_threat", "on", {}), ["SandwormSetMyThreatScore 10000"]);
  assert.throws(() => lines("worm_threat", "on", { score: 20000 }), /between 0 and 10000/);
  assert.ok(lines("profile_reset", "on").includes("SetNoBuildingCostsCheat 0"), "reset undoes Architect Mode's free building");
  assert.ok(!catalog.byKey.has("spice_vision_server"), "server-wide spice vision never reaches the server");
  assert.deepEqual(lines("time_of_day", "on", { hour: 3 }), ["SetTimeOfDay 3"], "the Server* RPC names are ignored as commands");
  assert.deepEqual(lines("time_speed", "on", {}), ["SetTimeOfDaySpeed 1"]);
  assert.deepEqual(lines("global_biome", "on", {}), ["SetTimeOfDayRegionBiomeWithName Arrakis_Day_01"]);
  assert.ok(!catalog.byKey.has("destroy_target_vehicle"), "DestroyTargetVehicle does nothing on dedicated servers");
});

test("commands match the game's cheat functions (object dump of the live client)", () => {
  assert.deepEqual(lines("spice_consume", "on", { amount: 10 }), ["SpiceAddictionConsumeSpice 10"]);
  assert.deepEqual(lines("spice_level", "on", { level: 2 }), ["SpiceAddictionSetAddictionLevel 2"]);
  assert.deepEqual(lines("spice_reset", "on"), ["SpiceAddictionResetSpiceAddiction"]);
  assert.deepEqual(lines("respawn", "on"), ["KillMe"]);
  assert.deepEqual(lines("refuel_generators", "on"), ["AddRequiredItemsToAllInventoryGeneratorsInClosestBase"]);
  assert.deepEqual(lines("override_stat", "on", {}), ["SetCharacterFloatStat Health 100"]);
  // Switches the game only offers as classic admin panel check boxes.
  assert.deepEqual(lines("sandworm_system", "off"), ["panel EnableSandwormSystemCheckboxChanged false"]);
  assert.deepEqual(lines("building_stabilization", "on"), ["panel BuildingStabilizationCheckBoxChanged true"]);
  for (const gone of ["move_speed", "exiles_building", "debug_building", "build_and_fill", "worm_start", "worm_stop", "effect_display", "eyes_of_ibad_visible", "reset_landsraad", "spawn_actor"]) {
    assert.ok(!catalog.byKey.has(gone), `${gone} is no command of the game`);
  }
});

test("vehicle choices come from the console's vehicle catalog", () => {
  const vehicles = JSON.parse(readFileSync(join(REPO_ROOT, "runtime/data/admin-vehicles.json"), "utf8"));
  const expected = vehicles.flatMap((vehicle) => (vehicle.templates || []).length
    ? vehicle.templates.map((template) => `${vehicle.id} ${template}`)
    : [`${vehicle.id} Default`]);
  const options = catalog.byKey.get("spawn_vehicle").params[0].options.map((option) => option.value);
  assert.ok(expected.length > 0);
  assert.deepEqual(options, expected, "one option per catalog template, no extra Default entries");
  assert.deepEqual(lines("spawn_vehicle", "on", { vehicle: options[0] }), [`SpawnVehicle ${options[0]}`]);
});

test("refuses players that are not on the GM allow-list", () => {
  const root = repo();
  assert.throws(() => enqueueRelay(root, { target: OTHER, key: "god" }), /not on the GM allow-list/);
  assert.throws(() => enqueueRelay(root, { target: "nope", key: "god" }), /16-character FLS id/);
});

test("delivers a player command once, only to that player, and records the ack", () => {
  const root = repo([ADMIN, OTHER]);
  const entry = enqueueRelay(root, { target: ADMIN, key: "demigod", action: "on" }, 1000);
  assert.equal(entry.label, "Demigod");
  assert.deepEqual(pollRelay(root, OTHER, 1001), []);
  assert.deepEqual(pollRelay(root, ADMIN.toLowerCase(), 1002), [{ id: entry.id, command: "Demigod 1" }]);
  assert.deepEqual(pollRelay(root, ADMIN, 1003), [], "not delivered twice");
  assert.equal(ackRelay(root, ADMIN, parseAckBody(`${entry.id}\texecuted\tServerExecRPC sent\n`), 1004), 1);
  const [recent] = recentRelays(root, 5, 1005);
  assert.equal(recent.deliveries[0].status, "executed");
  assert.equal(recent.deliveries[0].fls, ADMIN);
});

test("world commands reach every allow-listed player and expire", () => {
  const root = repo([ADMIN, OTHER]);
  enqueueRelay(root, { target: "*", key: "fill_water" }, 0);
  assert.equal(pollRelay(root, ADMIN, 10).length, 1);
  assert.equal(pollRelay(root, OTHER, 10).length, 1);
  enqueueRelay(root, { target: "*", key: "full_health" }, 0);
  assert.deepEqual(pollRelay(root, ADMIN, GM_RELAY_TTL_MS + 1), [], "expired");
});

test("an FLS removed from the allow-list stops receiving commands", () => {
  const root = repo([ADMIN]);
  enqueueRelay(root, { target: ADMIN, key: "fly" }, 0);
  writeFileSync(join(root, "runtime/container/fls-gm-whitelist.txt"), "\n");
  assert.deepEqual(pollRelay(root, ADMIN, 1), []);
});

test("relay tokens are bound to one player and checked against the server secret", () => {
  const root = repo([ADMIN, OTHER]);
  const token = playerRelayToken(root, ADMIN.toLowerCase());
  assert.match(token, new RegExp(`^${ADMIN}\\.[0-9a-f]{64}$`));
  assert.equal(playerRelayToken(root, ADMIN), token, "stable for the same player");
  assert.equal(relayFlsFromToken(root, token), ADMIN);
  assert.notEqual(playerRelayToken(root, OTHER), token);
  // A package cannot claim another player's identity by editing the FLS part.
  assert.equal(relayFlsFromToken(root, `${OTHER}.${token.split(".")[1]}`), null);
  assert.equal(relayFlsFromToken(root, "x"), null);
  assert.equal(relayFlsFromToken(root, undefined), null);
  assert.equal(relayFlsFromToken(root, readFileSync(join(root, "runtime/secrets/gm-relay-secret.txt"), "utf8")), null,
    "the server secret itself is not a client token");
  // Another server (different secret) does not accept the token.
  assert.equal(relayFlsFromToken(repo([ADMIN]), token), null);
  assert.throws(() => playerRelayToken(root, "nope"), /valid FLS/);
});

test("a removed player can no longer acknowledge commands", () => {
  const root = repo([ADMIN]);
  const entry = enqueueRelay(root, { target: ADMIN, key: "god" }, 0);
  pollRelay(root, ADMIN, 1);
  writeFileSync(join(root, "runtime/container/fls-gm-whitelist.txt"), "# nobody\n");
  assert.equal(ackRelay(root, ADMIN, [{ id: entry.id, status: "executed" }], 2), 0);
});

test("ack parser ignores malformed lines and unknown statuses", () => {
  const root = repo();
  const entry = enqueueRelay(root, { target: ADMIN, key: "god" }, 0);
  pollRelay(root, ADMIN, 1);
  assert.equal(ackRelay(root, ADMIN, parseAckBody(`garbage\n${entry.id}\thacked\tx\n`), 2), 0);
});

test("records connected relay clients, including unidentified ones", () => {
  noteRelayClient({ fls: ADMIN, name: "aster-vale", ip: "1.2.3.4", via: "token" }, 1_000);
  noteRelayClient({ fls: null, name: "", ip: "5.6.7.8", via: null }, 2_000);
  const clients = listRelayClients(3_000);
  assert.ok(clients.some((c) => c.fls === ADMIN && c.via === "token" && c.secondsAgo === 2));
  assert.ok(clients.some((c) => c.fls === null && c.name === null));
  assert.equal(listRelayClients(3_000 + 11 * 60 * 1000).length, 0, "stale clients drop out");
});

test("a profile delivers every command line under one id, labelled with its values", () => {
  const root = repo();
  const profile = enqueueRelay(root, { target: ADMIN, key: "profile_combat" }, 0);
  const delivered = pollRelay(root, ADMIN, 1);
  assert.ok(delivered.length > 3 && delivered.every((line) => line.id === profile.id));
  const health = enqueueRelay(root, { target: ADMIN, key: "set_health", params: { value: 700 } }, 2);
  assert.equal(health.label, "Set Health (Health: 700)");
});

test("item spawner accepts catalog ids with '&' and sends the game's grant id", () => {
  assert.deepEqual(lines("spawn_item", "on", { item: "MTX_Leto_Chair_&_Desk_pack_Patent" }), ["AddItemToInventory MTX_Leto_Chair_&_Desk_pack_Patent 1 1 0"]);
  if (catalog.grantIds.size) {
    assert.deepEqual(lines("spawn_item", "on", { item: "MTX_Neut_DesertMechanicSet02_Patent" }), ["AddItemToInventory MTX_Neut_DesertMechanicSet_02_Patent 1 1 0"]);
  }
});
