// Every item the Care Package and the add-on item grant deliver goes through one entry point (playerItemDelivery.js).
//
// The callers take the entry point as a dependency (`deliverItem`, the real one by default). These tests wrap it with a recorder
// and run a stub game command that logs every command it receives, so a delivery that skipped the entry point would show:
// the stub command would log a command the recorder never saw. They do not read the source as text.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { grantCarePackage, saveCarePackageConfig } from "../src/carePackage.js";
import { grantAddonItem } from "../src/addonItemGrants.js";
import { deliverPlayerItem } from "../src/playerItemDelivery.js";

const FULL = "Not enough free backpack slots for Plant Fiber: it needs 1 slot and 0 are free (40 of 40 used).";
const refusal = () => Object.assign(new Error(FULL), { capacity: true });

const STUB = `#!/bin/sh
echo "$*" >> calls.log
echo "grant item command published"
exit 0
`;

function setup(t) {
  const repoRoot = mkdtempSync(join(tmpdir(), "player-item-entry-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  mkdirSync(join(repoRoot, "runtime/scripts"), { recursive: true });
  const duneScript = join(repoRoot, "runtime/scripts/dune");
  writeFileSync(duneScript, STUB, { mode: 0o700 });
  mkdirSync(join(repoRoot, "runtime/data"), { recursive: true });
  writeFileSync(join(repoRoot, "runtime/data/admin-items.json"), JSON.stringify([
    { id: "PlantFiber_1", name: "Plant Fiber", category: "materials" },
    { id: "CupWater_1", name: "Cup of Water", category: "consumables" },
    { id: "ArmorPiercingAugment", name: "Armor Piercing Augment", category: "augments", source: "Items" }
  ]));
  const config = { repoRoot, generatedDir: resolve(repoRoot, "runtime/generated"), duneScript, commandTimeoutMs: 10000, mockMode: false };
  saveCarePackageConfig(config, {
    enabled: true, activeKitId: "kit",
    kits: [{ id: "kit", name: "Kit", xp: 0, items: [
      { itemId: "ArmorPiercingAugment", itemName: "Armor Piercing Augment", quantity: 1, quality: 0 },
      { itemId: "PlantFiber_1", itemName: "Plant Fiber", quantity: 10, quality: 0 },
      { itemId: "CupWater_1", itemName: "Cup of Water", quantity: 4, quality: 0 }
    ] }]
  });
  return config;
}

const commandsSent = (config) => (existsSync(join(config.repoRoot, "calls.log")) ? readFileSync(join(config.repoRoot, "calls.log"), "utf8").trim().split("\n").filter(Boolean) : []);
const runPackage = (config, context) => grantCarePackage(config, "Player#1",
  { confirmation: "GRANT CARE PACKAGE", kitId: "kit", actorId: 101 }, { db: {}, checkPlayerCapacity: async () => {}, ...context });

// Wraps the real entry point: records each call's policy and counts the deliveries that actually ran through it.
function recording() {
  const calls = [];
  const deliverItem = async (options) => {
    const entry = { capacity: options.capacity, hasCheck: typeof options.check === "function", delivered: false };
    calls.push(entry);
    return deliverPlayerItem({ ...options, send: async () => { entry.delivered = true; return options.send(); } });
  };
  return { calls, deliverItem };
}

test("every Care Package item goes through the entry point: the database item in-write, each live item lenient", async (t) => {
  const config = setup(t);
  const { calls, deliverItem } = recording();
  const written = [];
  const result = await runPackage(config, { deliverItem, dbGiveItemToPlayer: async (_actorId, item) => { written.push(item.templateId); return { ok: true, inserted: {} }; } });
  assert.deepEqual(calls.map((call) => [call.capacity, call.hasCheck]), [["in-write", false], ["lenient", true], ["lenient", true]]);
  assert.ok(calls.every((call) => call.delivered), "each call delivered");
  assert.equal(written.length, 1, "the database write ran once, inside the entry point");
  assert.equal(commandsSent(config).length, 2, "the stub game command saw exactly the two live items the entry point sent");
  assert.equal(result.results.filter((entry) => entry.ok).length, 3);
});

test("a Care Package for a player with no known backpack names the policy none, so the choice is explicit", async (t) => {
  const config = setup(t);
  const { calls, deliverItem } = recording();
  await grantCarePackage(config, "Player#1", { confirmation: "GRANT CARE PACKAGE", kitId: "kit" }, { db: {}, deliverItem });
  assert.deepEqual(calls.map((call) => [call.capacity, call.hasCheck]), [["none", false], ["none", false], ["none", false]]);
  assert.equal(commandsSent(config).length, 3, "without an actor id every item is a game command, as before");
});

test("nothing is sent around the entry point: with a deliverItem that delivers nothing, no command and no write reaches the game or the database", async (t) => {
  const config = setup(t);
  let writes = 0;
  const idle = async () => ({ ok: true, code: 0, stdout: "", stderr: "" });
  await runPackage(config, { deliverItem: idle, dbGiveItemToPlayer: async () => { writes += 1; return { ok: true, inserted: {} }; } });
  assert.deepEqual(commandsSent(config), [], "the stub game command received nothing");
  assert.equal(writes, 0);
});

test("with a full backpack the entry point refuses the live items and the database write refuses its item, and nothing is sent", async (t) => {
  const config = setup(t);
  const { calls, deliverItem } = recording();
  const result = await runPackage(config, {
    deliverItem,
    checkPlayerCapacity: async () => { throw refusal(); },
    dbGiveItemToPlayer: async () => { throw refusal(); }
  });
  const items = result.results.filter((entry) => entry.item);
  assert.equal(items.length, 3);
  assert.ok(items.every((entry) => entry.ok === false && /Not enough free backpack slots/.test(entry.error)), JSON.stringify(items));
  assert.deepEqual(commandsSent(config), []);
  assert.equal(calls.filter((call) => call.capacity === "lenient").every((call) => call.delivered === false), true, "a refused live item was never delivered");
});

test("the add-on item grant goes through the entry point: lenient with a check, none without one", async (t) => {
  const repoRoot = mkdtempSync(join(tmpdir(), "player-item-entry-addon-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  const sent = [];
  const runDuneImpl = async (_config, args) => { sent.push(args); return { code: 0, stdout: "ok", stderr: "" }; };
  const { calls, deliverItem } = recording();
  const payload = (id) => ({ requestId: id, playerId: "FLS_TEST", itemId: "WaterBottle_1", quantity: 2 });
  await grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", payload("with-check"), { runDuneImpl, deliverItem, checkCapacity: async () => {} });
  await grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", payload("no-check"), { runDuneImpl, deliverItem });
  assert.deepEqual(calls.map((call) => [call.capacity, call.hasCheck]), [["lenient", true], ["none", false]]);
  assert.equal(sent.length, 2, "both commands were sent by the entry point");
});

test("an add-on grant sends nothing when the entry point delivers nothing, and a repeated request does not call it", async (t) => {
  const repoRoot = mkdtempSync(join(tmpdir(), "player-item-entry-addon-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  const sent = [];
  const runDuneImpl = async (_config, args) => { sent.push(args); return { code: 0, stdout: "ok", stderr: "" }; };
  let calls = 0;
  const payload = { requestId: "idle-1", playerId: "FLS_TEST", itemId: "WaterBottle_1", quantity: 2 };
  await grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", payload, { runDuneImpl, deliverItem: async () => { calls += 1; return { code: 0, stdout: "", stderr: "" }; } });
  assert.deepEqual(sent, [], "no command went around the entry point");
  assert.equal(calls, 1);
  await grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", payload, { runDuneImpl, deliverItem: async () => { calls += 1; return { code: 0 }; } });
  assert.equal(calls, 1, "a duplicate request is answered from the receipt, before any delivery");
  const mock = await grantAddonItem({ repoRoot, mockMode: true }, "airdrop-addon", { ...payload, requestId: "mock-1" }, { runDuneImpl, deliverItem: async () => { calls += 1; return {}; } });
  assert.equal(mock.ok, true);
  assert.equal(calls, 1, "mock mode never delivers");
});

test("an add-on grant refused by the check reaches the add-on as the call's error and writes no receipt", async (t) => {
  const repoRoot = mkdtempSync(join(tmpdir(), "player-item-entry-addon-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  const sent = [];
  const options = { runDuneImpl: async (_config, args) => { sent.push(args); return { code: 0, stdout: "ok", stderr: "" }; }, checkCapacity: async () => { throw refusal(); } };
  await assert.rejects(() => grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", { requestId: "full-1", playerId: "FLS_TEST", itemId: "WaterBottle_1", quantity: 2 }, options), /Not enough free backpack slots/);
  assert.deepEqual(sent, []);
  assert.equal(existsSync(join(repoRoot, "runtime/addons/grant-receipts/airdrop-addon.json")), false);
});
