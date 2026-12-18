// Every item the Care Package and the add-on item grant deliver goes through one entry point (playerItemDelivery.js).
//
// The callers take the entry point as a dependency (`deliverItem`, the real one by default). These tests wrap it with a recorder
// and run a stub game command that logs every command it receives, so a delivery that skipped the entry point would show:
// the stub command would log a command the recorder never saw. They do not read the source as text.
// The policy word is the caller's decision from what it knows (actor id, database, mock mode), not from whether a check is present;
// a check that is passed but is not a function fails loudly instead of falling back to "none".

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { carePackageHistory, grantCarePackage, grantEligibleCarePackages, saveCarePackageConfig } from "../src/carePackage.js";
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

test("every Care Package item goes through the entry point: the database item in-write (no command pending, no whisper waiting), each live item lenient", async (t) => {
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

test("with a full backpack the live items are refused by the entry point's check and nothing is sent", async (t) => {
  const config = setup(t);
  const { calls, deliverItem } = recording();
  const result = await runPackage(config, { deliverItem, checkPlayerCapacity: async () => { throw refusal(); }, dbGiveItemToPlayer: async () => ({ ok: true, inserted: {} }) });
  const live = result.results.filter((entry) => entry.item && entry.operation !== "dbGiveItemToPlayer" && entry.ok === false);
  assert.equal(live.length, 2, JSON.stringify(result.results));
  assert.ok(live.every((entry) => /Not enough free backpack slots/.test(entry.error)));
  assert.deepEqual(commandsSent(config), [], "nothing reached the game");
  assert.deepEqual(calls.filter((call) => call.capacity === "lenient").map((call) => call.delivered), [false, false], "the refused live items were never delivered");
});

// The policy word is the caller's decision from what it knows, not from whether a check happens to be present.
test("a Care Package whose capacity check is passed but is not a function fails loudly before anything is sent or recorded", async (t) => {
  const config = setup(t);
  const { calls, deliverItem } = recording();
  await assert.rejects(() => runPackage(config, { deliverItem, checkPlayerCapacity: "not a function" }), /capacity check is missing/i);
  assert.deepEqual(commandsSent(config), [], "nothing was sent");
  assert.deepEqual(calls, [], "no item reached the entry point");
  assert.equal(carePackageHistory(config).rows.length, 0, "no history row was written");
  const later = await runPackage(config, { deliverItem, dbGiveItemToPlayer: async () => ({ ok: true, inserted: {} }) });
  assert.equal(later.results.filter((entry) => entry.ok).length, 3, "so the same package can still be granted");
  assert.equal(carePackageHistory(config).rows.length, 1, "and the grant that went through wrote its one history row");
});

// A policy word the entry point refuses is a programming error, not a failed item: it must come out of the grant, not be turned
// into a failed item with a whisper and a history row.
test("a Care Package whose delivery refuses the policy word throws out of the grant: no failed item, nothing sent or recorded", async (t) => {
  const config = setup(t);
  const wrongWord = (options) => deliverPlayerItem({ ...options, capacity: "bogus" });
  await assert.rejects(() => runPackage(config, { deliverItem: wrongWord }), (error) => error instanceof TypeError && /capacity must be/.test(error.message));
  assert.deepEqual(commandsSent(config), [], "no item reached the game");
  assert.equal(carePackageHistory(config).rows.length, 0, "no history row was written");
});

// The grant leaves as a thrown error, but not before it cleans up as every other early exit does: a first-online claim it reserved
// is released when nothing was delivered (the player can still receive the package), and what was already delivered is recorded.
const firstOnlineBody = { confirmation: "GRANT CARE PACKAGE", kitId: "kit", actorId: 101, grantWhen: "first_online" };

test("a policy error before anything was delivered releases the first-online claim it reserved, so the package can still be granted", async (t) => {
  const config = setup(t);
  const wrongWord = (options) => deliverPlayerItem({ ...options, capacity: "bogus" });
  await assert.rejects(() => grantCarePackage(config, "Player#1", firstOnlineBody, { db: {}, checkPlayerCapacity: async () => {}, deliverItem: wrongWord }), TypeError);
  assert.equal(carePackageHistory(config).rows.length, 0, "nothing was delivered, so nothing is recorded");
  const { deliverItem } = recording();
  const later = await grantCarePackage(config, "Player#1", firstOnlineBody, { db: {}, checkPlayerCapacity: async () => {}, deliverItem, dbGiveItemToPlayer: async () => ({ ok: true, inserted: {} }) });
  assert.equal(later.results.filter((entry) => entry.ok).length, 3, "the claim was released: the package is granted, not skipped as already received");
});

test("a policy error after an item was delivered records what was delivered, keeps the claim as the existing failure path does, and still throws", async (t) => {
  const config = setup(t);
  // XP above zero, so the XP step exists to be skipped; the kit's third item has a valid word, so a missing break would deliver it.
  saveCarePackageConfig(config, {
    enabled: true, activeKitId: "kit",
    kits: [{ id: "kit", name: "Kit", xp: 500, items: [
      { itemId: "ArmorPiercingAugment", itemName: "Armor Piercing Augment", quantity: 1, quality: 0 },
      { itemId: "PlantFiber_1", itemName: "Plant Fiber", quantity: 10, quality: 0 },
      { itemId: "CupWater_1", itemName: "Cup of Water", quantity: 4, quality: 0 }
    ] }]
  });
  let calls = 0;
  const wrongOnSecond = (options) => deliverPlayerItem({ ...options, capacity: ++calls === 2 ? "bogus" : options.capacity });
  const context = { db: {}, checkPlayerCapacity: async () => {}, deliverItem: wrongOnSecond, dbGiveItemToPlayer: async () => ({ ok: true, inserted: {} }) };
  await assert.rejects(() => grantCarePackage(config, "Player#1", firstOnlineBody, context), TypeError);
  assert.equal(calls, 2, "the third item was never offered to the entry point (the grant stops at the error)");
  const rows = carePackageHistory(config).rows;
  assert.equal(rows.length, 1, "the grant is on record");
  assert.equal(rows[0].results.filter((entry) => entry.ok).length, 1, "with the item that was delivered");
  assert.equal(rows[0].results.some((entry) => entry.operation === "adminAddXp"), false, "and no XP step");
  assert.equal(commandsSent(config).length, 0, "no game command ran after the policy error: no later item, no XP");
  // The claim is kept (a package that delivered something counts as received): the claims file holds it, and a second grant is
  // skipped as already received instead of delivering the package again.
  const claims = JSON.parse(readFileSync(join(config.generatedDir, "care-package-first-online-claims.json"), "utf8"));
  assert.equal(Object.keys(claims.players).length, 1, "the first-online claim is still held");
  const again = await grantCarePackage(config, "Player#1", firstOnlineBody, { ...context, deliverItem: recording().deliverItem });
  assert.equal(again.results.some((entry) => entry.ok), false, "the second grant delivered nothing");
  assert.equal(commandsSent(config).length, 0);
});

test("a Care Package in mock mode, or for a player whose database is not known, names the policy none for its live items", async (t) => {
  const config = setup(t);
  const mock = recording();
  await grantCarePackage({ ...config, mockMode: true }, "Player#1", { confirmation: "GRANT CARE PACKAGE", kitId: "kit", actorId: 101 }, { db: {}, deliverItem: mock.deliverItem, checkPlayerCapacity: async () => {} });
  assert.deepEqual(mock.calls.map((call) => call.capacity), ["in-write", "none", "none"]);
  const config2 = setup(t);
  const noDb = recording();
  await grantCarePackage(config2, "Player#1", { confirmation: "GRANT CARE PACKAGE", kitId: "kit", actorId: 101 }, { deliverItem: noDb.deliverItem });
  assert.deepEqual(noDb.calls.map((call) => [call.capacity, call.hasCheck]), [["none", false], ["none", false], ["none", false]], "no database: the augment item has no write to wait for and goes as a game command");
});

test("the add-on item grant goes through the entry point: lenient when the caller says so with a check, none when it gives no capacity context", async (t) => {
  const repoRoot = mkdtempSync(join(tmpdir(), "player-item-entry-addon-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  const sent = [];
  const runDuneImpl = async (_config, args) => { sent.push(args); return { code: 0, stdout: "ok", stderr: "" }; };
  const { calls, deliverItem } = recording();
  const payload = (id) => ({ requestId: id, playerId: "FLS_TEST", itemId: "WaterBottle_1", quantity: 2 });
  await grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", payload("with-check"), { runDuneImpl, deliverItem, capacity: "lenient", checkCapacity: async () => {} });
  await grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", payload("no-context"), { runDuneImpl, deliverItem });
  await grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", payload("none"), { runDuneImpl, deliverItem, capacity: "none" });
  assert.deepEqual(calls.map((call) => [call.capacity, call.hasCheck]), [["lenient", true], ["none", false], ["none", false]]);
  assert.equal(sent.length, 3, "all three commands were sent by the entry point");
  // The policy is the caller's word, never inferred from the check: a check with no word is a caller that forgot to say so.
  assert.throws(() => grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", payload("check-no-word"), { runDuneImpl, deliverItem, checkCapacity: async () => {} }), TypeError);
  assert.equal(sent.length, 3, "nothing more was sent");
});

test("an add-on grant that names the lenient policy without a check fails loudly before the receipt is read or anything is sent", async (t) => {
  const repoRoot = mkdtempSync(join(tmpdir(), "player-item-entry-addon-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  const sent = [];
  const runDuneImpl = async (_config, args) => { sent.push(args); return { code: 0, stdout: "ok", stderr: "" }; };
  const payload = { requestId: "missing-check", playerId: "FLS_TEST", itemId: "WaterBottle_1", quantity: 2 };
  await assert.rejects(async () => grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", payload, { runDuneImpl, capacity: "lenient" }), /capacity check is missing/i);
  await assert.rejects(async () => grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", payload, { runDuneImpl, capacity: "lenient", checkCapacity: null }), /capacity check is missing/i);
  assert.deepEqual(sent, []);
  assert.equal(existsSync(join(repoRoot, "runtime/addons/grant-receipts/airdrop-addon.json")), false, "no receipt");
});

// "in-write" has no meaning for the add-on (it has no database write of its own to wait for), and a check goes with "lenient" only.
test("an add-on grant accepts only lenient or none, and a check goes with lenient only: anything else throws before the receipt is read or anything is sent", async (t) => {
  const repoRoot = mkdtempSync(join(tmpdir(), "player-item-entry-addon-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  const sent = [];
  const runDuneImpl = async (_config, args) => { sent.push(args); return { code: 0, stdout: "ok", stderr: "" }; };
  const payload = { requestId: "wrong-word", playerId: "FLS_TEST", itemId: "WaterBottle_1", quantity: 2 };
  const check = async () => {};
  for (const options of [
    { capacity: "in-write" },
    { checkCapacity: check },
    { capacity: "in-write", checkCapacity: check },
    { capacity: "none", checkCapacity: check },
    { capacity: "bogus", checkCapacity: check },
    { capacity: "" }
  ]) {
    assert.throws(() => grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", payload, { runDuneImpl, ...options }), TypeError, JSON.stringify(Object.keys(options)));
  }
  assert.deepEqual(sent, []);
  assert.equal(existsSync(join(repoRoot, "runtime/addons/grant-receipts/airdrop-addon.json")), false, "no receipt");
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
  const options = { runDuneImpl: async (_config, args) => { sent.push(args); return { code: 0, stdout: "ok", stderr: "" }; }, capacity: "lenient", checkCapacity: async () => { throw refusal(); } };
  await assert.rejects(() => grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", { requestId: "full-1", playerId: "FLS_TEST", itemId: "WaterBottle_1", quantity: 2 }, options), /Not enough free backpack slots/);
  assert.deepEqual(sent, []);
  assert.equal(existsSync(join(repoRoot, "runtime/addons/grant-receipts/airdrop-addon.json")), false);
});

// Upstream verifies a live grant against the receiving backpack: a command that was published but whose backpack delivery could not
// be verified may still arrive, so the package keeps counting it (and tells the caller it was not verified) through the entry point.
test("a published item whose delivery could not be verified still counts against the items after it, through the entry point", async (t) => {
  const config = setup(t);
  writeFileSync(config.duneScript, STUB.replace("exit 0", 'echo "Backpack delivery could not be verified." >&2\nexit 0'), { mode: 0o700 });
  const asked = [];
  const result = await runPackage(config, {
    checkPlayerCapacity: async (_db, _actorId, items) => { asked.push(items.map((entry) => `${entry.templateId}x${entry.quantity}`).join("+")); },
    dbGiveItemToPlayer: async () => ({ ok: true, inserted: {} })
  });
  assert.deepEqual(asked, ["PlantFiber_1x10", "PlantFiber_1x10+CupWater_1x4"], "the second live item is checked together with the first, which was published but not verified");
  const live = result.results.filter((entry) => entry.operation && entry.operation !== "dbGiveItemToPlayer" && entry.operation !== "carePackageWelcomeWhisper");
  assert.equal(live.length, 2);
  assert.ok(live.every((entry) => entry.ok === true && entry.inventoryVerified === false), JSON.stringify(live));
});

test("a database item after pending game commands is checked together with them before it is written", async (t) => {
  const config = setup(t);
  saveCarePackageConfig(config, { enabled: true, activeKitId: "kit", kits: [{ id: "kit", name: "Kit", xp: 0, items: [
    { itemId: "PlantFiber_1", itemName: "Plant Fiber", quantity: 10, quality: 0 },
    { itemId: "ArmorPiercingAugment", itemName: "Armor Piercing Augment", quantity: 1, quality: 0 }
  ] }] });
  const { calls, deliverItem } = recording();
  const asked = [];
  const written = [];
  await runPackage(config, {
    deliverItem,
    checkPlayerCapacity: async (_db, _actorId, items) => { asked.push(items.map((entry) => entry.templateId).join("+")); },
    dbGiveItemToPlayer: async (_actorId, item) => { written.push(item.templateId); return { ok: true, inserted: {} }; }
  });
  assert.deepEqual(calls.map((call) => [call.capacity, call.hasCheck]), [["lenient", true], ["lenient", true]], "the database item is preflighted because a game command is pending");
  assert.deepEqual(asked, ["PlantFiber_1", "PlantFiber_1+ArmorPiercingAugment"]);
  assert.equal(written.length, 1);
});

test("a refused preflight of a database item writes nothing", async (t) => {
  const config = setup(t);
  saveCarePackageConfig(config, { enabled: true, activeKitId: "kit", kits: [{ id: "kit", name: "Kit", xp: 0, items: [
    { itemId: "PlantFiber_1", itemName: "Plant Fiber", quantity: 10, quality: 0 },
    { itemId: "ArmorPiercingAugment", itemName: "Armor Piercing Augment", quantity: 1, quality: 0 }
  ] }] });
  let writes = 0;
  const result = await runPackage(config, {
    checkPlayerCapacity: async (_db, _actorId, items) => { if (items.length > 1) throw refusal(); },
    dbGiveItemToPlayer: async () => { writes += 1; return { ok: true, inserted: {} }; }
  });
  assert.equal(writes, 0);
  assert.equal(result.results.filter((entry) => entry.ok === false && entry.error === FULL).length, 1, JSON.stringify(result.results));
});

// The check passed in by a caller is used as given; no check passed (undefined, null, false) means the package's own, as upstream
// has it (`context.checkPlayerCapacity || ...`): with the database the shared check, without it nothing to check.
test("no check passed in (null) means the package's own check with a database and none without one, as upstream has it", async (t) => {
  const config = setup(t);
  const withDb = recording();
  await grantCarePackage(config, "Player#1", { confirmation: "GRANT CARE PACKAGE", kitId: "kit", actorId: 101 }, { db: {}, deliverItem: withDb.deliverItem, checkPlayerCapacity: null, dbGiveItemToPlayer: async () => ({ ok: true, inserted: {} }) });
  assert.deepEqual(withDb.calls.map((call) => [call.capacity, call.hasCheck]), [["in-write", false], ["lenient", true], ["lenient", true]]);
  const config2 = setup(t);
  const noDb = recording();
  await grantCarePackage(config2, "Player#1", { confirmation: "GRANT CARE PACKAGE", kitId: "kit", actorId: 101 }, { deliverItem: noDb.deliverItem, checkPlayerCapacity: null });
  assert.deepEqual(noDb.calls.map((call) => [call.capacity, call.hasCheck]), [["none", false], ["none", false], ["none", false]]);
  assert.equal(commandsSent(config2).length, 3, "no database: nothing to check, every item is sent as before");
});

// The welcome whisper that a refused package would repeat at every automatic scan: a database item is checked first when the
// whisper is still waiting, even with no game command pending.
test("a database item is checked before the welcome whisper while the whisper is waiting, and a full backpack writes and whispers nothing", async (t) => {
  const config = setup(t);
  saveCarePackageConfig(config, { enabled: true, activeKitId: "kit", kits: [{ id: "kit", name: "Kit", xp: 0, sendMessage: "Welcome", items: [
    { itemId: "ArmorPiercingAugment", itemName: "Armor Piercing Augment", quantity: 1, quality: 0 }
  ] }] });
  const { calls, deliverItem } = recording();
  let writes = 0;
  const result = await runPackage(config, { deliverItem, checkPlayerCapacity: async () => { throw refusal(); }, dbGiveItemToPlayer: async () => { writes += 1; return { ok: true, inserted: {} }; } });
  assert.deepEqual(calls.map((call) => [call.capacity, call.hasCheck, call.delivered]), [["lenient", true, false]]);
  assert.equal(writes, 0, "nothing was written");
  assert.equal(result.results.some((entry) => entry.operation === "carePackageWelcomeWhisper"), false, "no whisper was attempted");
  assert.equal(result.status, "failed");
});

// A live item whose command cannot be built is refused for lack of room first, as before the entry point: the capacity check
// runs before the command is built, so the welcome whisper stays waiting instead of repeating at every automatic scan.
test("a live item with a full backpack is refused for room before its command is built: no build error and no whisper", async (t) => {
  const config = setup(t);
  // A catalog entry whose name the game command refuses to build ("Invalid item name": longer than 200 characters), which a kit
  // may still name (a kit item name may be 240 characters).
  const longName = "N".repeat(201);
  writeFileSync(join(config.repoRoot, "runtime/data/admin-items.json"), JSON.stringify([
    { id: "LongName_1", name: longName, category: "materials" }
  ]));
  saveCarePackageConfig(config, { enabled: true, activeKitId: "kit", kits: [{ id: "kit", name: "Kit", xp: 0, sendMessage: "Welcome", items: [
    { itemName: longName, quantity: 1, quality: 0 }
  ] }] });
  const { deliverItem } = recording();
  const result = await runPackage(config, { deliverItem, checkPlayerCapacity: async () => { throw refusal(); } });
  assert.equal(result.results.some((entry) => entry.operation === "carePackageWelcomeWhisper"), false, "no whisper was attempted");
  const failed = result.results.filter((entry) => entry.ok === false);
  assert.equal(failed.length, 1, JSON.stringify(result.results));
  assert.match(failed[0].error, /Not enough free backpack slots/, "refused for room, not for the name");
  assert.deepEqual(commandsSent(config), []);
});

test("without a waiting whisper or pending commands a database item is left to its own locked check, and the shared check is not asked", async (t) => {
  const config = setup(t);
  saveCarePackageConfig(config, { enabled: true, activeKitId: "kit", kits: [{ id: "kit", name: "Kit", xp: 0, items: [
    { itemId: "ArmorPiercingAugment", itemName: "Armor Piercing Augment", quantity: 1, quality: 0 }
  ] }] });
  const { calls, deliverItem } = recording();
  let asked = 0;
  let writes = 0;
  await runPackage(config, { deliverItem, checkPlayerCapacity: async () => { asked += 1; }, dbGiveItemToPlayer: async () => { writes += 1; return { ok: true, inserted: {} }; } });
  assert.deepEqual(calls.map((call) => [call.capacity, call.hasCheck]), [["in-write", false]]);
  assert.equal(asked, 0);
  assert.equal(writes, 1);
});

// A policy error that stops the package after something was delivered is recorded as what it is: the package did not complete.
test("a policy error after an item was delivered is recorded as a failed package, with the items it stopped before shown as not attempted", async (t) => {
  const config = setup(t);
  let calls = 0;
  const wrongOnSecond = (options) => deliverPlayerItem({ ...options, capacity: ++calls === 2 ? "bogus" : options.capacity });
  await assert.rejects(() => grantCarePackage(config, "Player#1", firstOnlineBody, { db: {}, checkPlayerCapacity: async () => {}, deliverItem: wrongOnSecond, dbGiveItemToPlayer: async () => ({ ok: true, inserted: {} }) }), TypeError);
  const rows = carePackageHistory(config).rows;
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].status, "granted", "a package that stopped at an error is not recorded as granted");
  assert.equal(rows[0].ok, false);
  assert.equal(rows[0].results.filter((entry) => entry.ok === false && /Plant Fiber|PlantFiber/.test(JSON.stringify(entry.item))).length, 1, "the failing item is shown as failed");
  assert.equal(rows[0].results.filter((entry) => entry.ok === false && /Not attempted/.test(entry.error || "")).length, 1, "the item after it is shown as not attempted");
});

test("a bulk grant that meets a policy error after a delivery leaves one history row for that player, not two", async (t) => {
  const config = setup(t);
  saveCarePackageConfig(config, { enabled: true, activeKitId: "kit", autoGrantKitId: "kit", kits: [{ id: "kit", name: "Kit", xp: 0, items: [
    { itemId: "ArmorPiercingAugment", itemName: "Armor Piercing Augment", quantity: 1, quality: 0 },
    { itemId: "PlantFiber_1", itemName: "Plant Fiber", quantity: 10, quality: 0 }
  ] }] });
  let calls = 0;
  const wrongOnSecond = (options) => deliverPlayerItem({ ...options, capacity: ++calls === 2 ? "bogus" : options.capacity });
  const summary = await grantEligibleCarePackages(config, [{ action_player_id: "Player#1", actor_id: 101, character_name: "A", online_status: "online" }],
    { confirmation: "GRANT CARE PACKAGE TO ELIGIBLE PLAYERS" }, { db: {}, checkPlayerCapacity: async () => {}, deliverItem: wrongOnSecond, dbGiveItemToPlayer: async () => ({ ok: true, inserted: {} }) });
  assert.equal(summary.results.length, 1);
  assert.equal(carePackageHistory(config).rows.length, 1, "one history row, not a delivered row and a second failed row");
  assert.equal(summary.granted, 0);
});
