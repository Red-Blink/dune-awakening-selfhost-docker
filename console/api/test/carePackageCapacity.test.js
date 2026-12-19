// The Care Package and the shared capacity decision.
//
// A plain Care Package item is sent to the game as a live command. Before the shared check that path never asked whether the player's
// backpack had room, so it could send what every other give route refuses. It now asks the same lenient check the other live
// grants ask (checkLiveGrantCapacity) before each live item: a real capacity refusal is that item's failure (its own
// { ok: false, item, error } entry, the rest of the package still runs); an error in READING the backpack never blocks a grant.
// These tests inject the check and run a stub game command; the real check on PostgreSQL is in
// giveCareAddonCapacity.integration.test.js.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { grantCarePackage, saveCarePackageConfig } from "../src/carePackage.js";

const FULL = "Not enough free backpack slots for Plant Fiber: it needs 1 slot and 0 are free (40 of 40 used).";
const refusal = (message = FULL) => Object.assign(new Error(message), { capacity: true });

// A stub game command that records every call and fails for any template named in the file `fail-templates`.
const STUB = `#!/bin/sh
echo "$*" >> calls.log
for t in $(cat fail-templates 2>/dev/null); do
  case "$*" in *"$t"*) echo "the game refused" >&2; exit 1;; esac
done
echo "grant item command published"
exit 0
`;

function tempConfig() {
  const repoRoot = mkdtempSync(join(tmpdir(), "care-package-capacity-"));
  mkdirSync(join(repoRoot, "runtime/scripts"), { recursive: true });
  const duneScript = join(repoRoot, "runtime/scripts/dune");
  writeFileSync(duneScript, STUB, { mode: 0o700 });
  return { repoRoot, generatedDir: resolve(repoRoot, "runtime/generated"), duneScript, commandTimeoutMs: 10000, mockMode: false };
}

function writeCatalog(config) {
  mkdirSync(resolve(config.repoRoot, "runtime/data"), { recursive: true });
  writeFileSync(resolve(config.repoRoot, "runtime/data/admin-items.json"), JSON.stringify([
    { id: "PlantFiber_1", name: "Plant Fiber", category: "materials" },
    { id: "CupWater_1", name: "Cup of Water", category: "consumables" },
    { id: "ArmorPiercingAugment", name: "Armor Piercing Augment", category: "augments", source: "Items" }
  ]));
}

const sent = (config) => (existsSync(join(config.repoRoot, "calls.log")) ? readFileSync(join(config.repoRoot, "calls.log"), "utf8").trim().split("\n").filter(Boolean) : []);
const kit = (items) => ({ enabled: true, activeKitId: "kit", kits: [{ id: "kit", name: "Kit", xp: 0, items }] });
const THREE = [
  { itemId: "PlantFiber_1", itemName: "Plant Fiber", quantity: 10, quality: 0 },
  { itemId: "CupWater_1", itemName: "Cup of Water", quantity: 4, quality: 0 },
  { itemId: "PlantFiber_1", itemName: "Plant Fiber", quantity: 3, quality: 0 }
];

function setup(t, items = THREE) {
  const config = tempConfig();
  t.after(() => rmSync(config.repoRoot, { recursive: true, force: true }));
  writeCatalog(config);
  saveCarePackageConfig(config, kit(items));
  return config;
}

const run = (config, context, body = {}) => grantCarePackage(config, "Player#1",
  { confirmation: "GRANT CARE PACKAGE", kitId: "kit", actorId: 101, ...body }, { db: {}, ...context });
const itemEntries = (result) => result.results.filter((entry) => entry.item);
const demandText = (items) => items.map((item) => `${item.templateId}x${item.quantity}`);

test("published items with unreadable backpack counts keep their reservation and show a warning", async t => {
  const config = setup(t, THREE.slice(0, 2));
  writeFileSync(config.duneScript, STUB.replace("exit 0", 'echo "Backpack delivery could not be verified." >&2\nexit 0'));
  const asked = [];
  const result = await run(config, { checkPlayerCapacity: async (_db, _actorId, items) => asked.push(demandText(items)) });
  assert.equal(sent(config).length, 2);
  assert.deepEqual(asked[1], ["PlantFiber_1x10", "CupWater_1x4"]);
  assert.ok(itemEntries(result).every(entry => entry.ok && entry.inventoryVerified === false));
  assert.match(result.summary, /backpack delivery could not be verified/i);
});

test("a plain item that does not fit the backpack is a failed item and is never sent to the game", async (t) => {
  const config = setup(t);
  const asked = [];
  const result = await run(config, { checkPlayerCapacity: async (_db, actorId, items) => { asked.push({ actorId, items }); throw refusal(); } });
  const items = itemEntries(result);
  assert.equal(items.length, 3);
  for (const entry of items) {
    assert.equal(entry.ok, false);
    assert.equal(entry.error, FULL);
    assert.equal(entry.stdout, undefined, "nothing was sent to the game");
  }
  assert.equal(result.ok, false);
  assert.match(result.summary, /Plant Fiber x10 failed: Not enough free backpack slots/);
  assert.deepEqual(sent(config), []);
  assert.equal(asked.length, 3, "one check per live item");
  assert.equal(asked[0].actorId, 101);
  assert.deepEqual(demandText(asked[0].items), ["PlantFiber_1x10"]);
});

test("a package where only one item does not fit gives partial results: the others are still sent", async (t) => {
  const config = setup(t);
  const asked = [];
  const result = await run(config, {
    checkPlayerCapacity: async (_db, _actorId, items) => { asked.push(demandText(items)); if (items.at(-1).templateId === "CupWater_1") throw refusal(); }
  });
  assert.deepEqual(itemEntries(result).map((entry) => entry.ok), [true, false, true]);
  assert.equal(itemEntries(result)[1].error, FULL);
  assert.equal(result.status, "partial_failed");
  assert.match(result.summary, /2 succeeded, 1 failed/);
  assert.match(result.summary, /Cup of Water x4 failed: Not enough free backpack slots/);
  // Each live item is checked together with the live items already delivered in this package; a refused item is not counted.
  assert.deepEqual(asked, [["PlantFiber_1x10"], ["PlantFiber_1x10", "CupWater_1x4"], ["PlantFiber_1x10", "PlantFiber_1x3"]]);
  assert.equal(sent(config).length, 2);
});

test("an item whose game command failed is not counted against the items after it", async (t) => {
  const config = setup(t, [
    { itemId: "PlantFiber_1", itemName: "Plant Fiber", quantity: 30, quality: 0 },
    { itemId: "CupWater_1", itemName: "Cup of Water", quantity: 10, quality: 0 }
  ]);
  writeFileSync(join(config.repoRoot, "fail-templates"), "PlantFiber_1\n");
  // A small backpack: room for 35 in total. The first item (30) fails in the game, so only the second (10) is real demand.
  const check = async (_db, _actorId, items) => {
    const total = items.reduce((sum, item) => sum + item.quantity, 0);
    if (total > 35) throw refusal();
  };
  const result = await run(config, { checkPlayerCapacity: check });
  const items = itemEntries(result);
  assert.equal(items[0].ok, false);
  assert.match(items[0].error, /failed with exit 1/);
  assert.equal(items[1].ok, true, JSON.stringify(items[1]));
  assert.equal(result.status, "partial_failed");
});

test("an error in reading the backpack never blocks a package item: it is sent as before", async (t) => {
  const config = setup(t);
  const result = await run(config, { checkPlayerCapacity: async () => { throw new Error("Player backpack was not found"); } });
  assert.deepEqual(itemEntries(result).map((entry) => entry.ok), [true, true, true]);
  assert.equal(result.status, "granted");
  assert.equal(sent(config).length, 3);
});

test("a package that fits is unchanged: every item sent, status granted", async (t) => {
  const config = setup(t);
  const result = await run(config, { checkPlayerCapacity: async () => {} });
  assert.ok(itemEntries(result).every((entry) => entry.ok && entry.operation === "adminGiveItemId"));
  assert.equal(result.status, "granted");
  assert.equal(sent(config).length, 3);
});

test("a player without a database actor id is not checked (nothing to look up) and the package behaves as before", async (t) => {
  const config = setup(t);
  let asked = 0;
  const result = await run(config, { checkPlayerCapacity: async () => { asked += 1; throw refusal(); } }, { actorId: undefined });
  assert.equal(asked, 0);
  assert.equal(result.status, "granted");
});

test("mock mode asks nothing", async (t) => {
  const config = setup(t);
  config.mockMode = true;
  let asked = 0;
  const result = await run(config, { checkPlayerCapacity: async () => { asked += 1; throw refusal(); } });
  assert.equal(asked, 0);
  assert.equal(result.status, "granted");
});

test("an item that needs a database grant keeps its own capacity check and does not use the live one", async (t) => {
  const config = setup(t, [{ itemId: "ArmorPiercingAugment", itemName: "Armor Piercing Augment", quantity: 1 }]);
  let live = 0;
  const result = await run(config, { checkPlayerCapacity: async () => { live += 1; }, dbGiveItemToPlayer: async () => ({ inserted: true }) });
  assert.equal(live, 0, "the database path checks inside giveItemToPlayer");
  assert.equal(result.results.find((entry) => entry.operation === "dbGiveItemToPlayer")?.ok, true);
});

// The welcome whisper goes out before the items, as it always has, but not for a package in which nothing could be given
// because the backpack is full: an automatic scan runs that package again at every interval until there is room, and a
// whisper each time would message the player over and over. (Upstream already sends no whisper when no item resolves.)
const kitWith = (items, extra = {}) => ({ enabled: true, activeKitId: "kit", kits: [{ id: "kit", name: "Kit", xp: 0, sendMessage: "Welcome", items, ...extra }] });
const whisperEntries = (result) => result.results.filter((entry) => entry.operation === "carePackageWelcomeWhisper");

function setupWelcome(t, items = THREE, extra = {}) {
  const config = tempConfig();
  t.after(() => rmSync(config.repoRoot, { recursive: true, force: true }));
  writeCatalog(config);
  saveCarePackageConfig(config, kitWith(items, extra));
  return config;
}

test("a package in which every live item is refused for capacity sends no welcome whisper", async (t) => {
  const config = setupWelcome(t);
  const result = await run(config, { checkPlayerCapacity: async () => { throw refusal(); } });
  assert.deepEqual(whisperEntries(result), []);
  assert.equal(itemEntries(result).length, 3);
  assert.deepEqual(sent(config), []);
  assert.equal(result.ok, false);
  assert.equal(result.status, "failed", "nothing was delivered, so the package is failed, not partial");
});

test("two automatic scans over a package that is fully refused for capacity send no whisper at all, and a later scan with room delivers it with the whisper first", async (t) => {
  const config = setupWelcome(t);
  const auto = (context) => run(config, context, { source: "auto" });
  const full = { checkPlayerCapacity: async () => { throw refusal(); } };
  assert.deepEqual(whisperEntries(await auto(full)), []);
  assert.deepEqual(whisperEntries(await auto(full)), []);
  assert.deepEqual(sent(config), []);
  const withRoom = await auto({ checkPlayerCapacity: async () => {} });
  assert.equal(withRoom.results[0].operation, "carePackageWelcomeWhisper", "the whisper is still the first entry when something is delivered");
  assert.equal(itemEntries(withRoom).every((entry) => entry.ok), true);
  assert.equal(sent(config).length, 3);
});

test("a manual grant of a fully refused package still runs (and reports every refusal)", async (t) => {
  const config = setupWelcome(t);
  const result = await run(config, { checkPlayerCapacity: async () => { throw refusal(); } }, { source: "manual" });
  assert.equal(itemEntries(result).length, 3);
  assert.equal(result.ok, false);
  assert.match(result.summary, /Not enough free backpack slots/);
  assert.deepEqual(whisperEntries(result), [], "a manual package follows the same whisper rule");
});

test("a package that partly fits is unchanged: the whisper is attempted first, before the item that fits", async (t) => {
  const config = setupWelcome(t);
  const result = await run(config, { checkPlayerCapacity: async (_db, _actorId, items) => { if (items.at(-1).templateId === "CupWater_1") throw refusal(); } });
  assert.equal(result.results[0].operation, "carePackageWelcomeWhisper");
  assert.deepEqual(itemEntries(result).map((entry) => entry.ok), [true, false, true]);
});

test("a package with experience points is not skipped: the whisper is attempted even when every item is refused", async (t) => {
  const config = setupWelcome(t, THREE, { xp: 100 });
  const result = await run(config, { checkPlayerCapacity: async () => { throw refusal(); } });
  assert.equal(result.results[0].operation, "carePackageWelcomeWhisper");
});

test("a refusal that is not about capacity does not hold the whisper back", async (t) => {
  const config = setupWelcome(t, THREE);
  const result = await run(config, { checkPlayerCapacity: async () => { throw new Error("Player backpack was not found"); } });
  // Only a real capacity refusal blocks; this is a read error, so the items are sent and the whisper goes first.
  assert.equal(result.results[0].operation, "carePackageWelcomeWhisper");
  assert.equal(sent(config).length, 3);
});

// The whisper is sent late in these cases, so it must be put at the FRONT of the results; a push would leave it behind the
// refused item's entry.
test("the first item refused for capacity and the second delivered: the whisper is still the first entry", async (t) => {
  const config = setupWelcome(t, THREE.slice(0, 2));
  const result = await run(config, { checkPlayerCapacity: async (_db, _actorId, items) => { if (items.at(-1).templateId === "PlantFiber_1") throw refusal(); } });
  assert.equal(result.results[0].operation, "carePackageWelcomeWhisper");
  assert.deepEqual(itemEntries(result).map((entry) => entry.ok), [false, true]);
  assert.equal(result.results.length, 3);
});

test("the first item refused for capacity and the second failing in the game: the whisper is still the first entry", async (t) => {
  const config = setupWelcome(t, THREE.slice(0, 2));
  writeFileSync(join(config.repoRoot, "fail-templates"), "CupWater_1\n");
  const result = await run(config, { checkPlayerCapacity: async (_db, _actorId, items) => { if (items.at(-1).templateId === "PlantFiber_1") throw refusal(); } });
  assert.equal(result.results[0].operation, "carePackageWelcomeWhisper");
  assert.deepEqual(itemEntries(result).map((entry) => entry.ok), [false, false]);
  assert.match(itemEntries(result)[1].error, /failed with exit 1/);
});

test("the first item refused for capacity and the second not in the catalog: the whisper is still the first entry", async (t) => {
  const config = setupWelcome(t, [THREE[0], { itemName: "No Such Item Anywhere", quantity: 1, quality: 0 }]);
  const result = await run(config, { checkPlayerCapacity: async () => { throw refusal(); } });
  assert.equal(result.results[0].operation, "carePackageWelcomeWhisper", JSON.stringify(result.results.map((entry) => entry.operation || entry.error)));
  assert.equal(itemEntries(result).length, 2);
});
