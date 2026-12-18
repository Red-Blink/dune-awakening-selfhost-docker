// The add-on item grant API and the shared capacity decision .
//
// admin.items.grant sends the item to the game as a live command. Before the shared check it never asked whether the player's backpack had
// room. It now asks the shared capacity check (injected here as `checkCapacity`; the real one on PostgreSQL is in
// giveCareAddonCapacity.integration.test.js) after the receipt lookup and before the command. A refusal sends nothing, writes
// no receipt (so the add-on may retry the same requestId once there is room) and reaches the add-on as the call's error.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as addonGrants from "../src/addonItemGrants.js";

const { grantAddonItem } = addonGrants;

const PAYLOAD = { requestId: "reward-1", playerId: "FLS_TEST", itemId: "WaterBottle_1", quantity: 2 };
const FULL = "Not enough free backpack slots for ScrapMetal: it needs 1 slot and 0 are free (40 of 40 used).";
const receiptFile = (root) => join(root, "runtime/addons/grant-receipts/airdrop-addon.json");

function setup(t) {
  const repoRoot = mkdtempSync(join(tmpdir(), "dune-addon-capacity-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  const sent = [];
  const options = (checkCapacity) => ({
    runDuneImpl: async (_config, args) => { sent.push(args); return { code: 0, stdout: "ok", stderr: "" }; },
    now: () => new Date("2026-12-17T12:00:00.000Z"),
    capacity: "lenient",
    checkCapacity
  });
  return { repoRoot, sent, options };
}

test("an add-on grant that does not fit is refused: nothing is sent and no receipt is written", async (t) => {
  const { repoRoot, sent, options } = setup(t);
  const asked = [];
  await assert.rejects(
    () => grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", PAYLOAD, options(async (grant) => { asked.push(grant); throw Object.assign(new Error(FULL), { capacity: true }); })),
    /Not enough free backpack slots/);
  assert.equal(sent.length, 0, "the game was never asked");
  assert.equal(existsSync(receiptFile(repoRoot)), false, "no receipt, so the same requestId can be retried");
  assert.equal(asked.length, 1);
  assert.deepEqual({ playerId: asked[0].playerId, itemId: asked[0].itemId, quantity: asked[0].quantity }, { playerId: "FLS_TEST", itemId: "WaterBottle_1", quantity: 2 });
});

test("a refused add-on grant can be retried with the same requestId once there is room", async (t) => {
  const { repoRoot, sent, options } = setup(t);
  await assert.rejects(() => grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", PAYLOAD, options(async () => { throw new Error(FULL); })));
  const later = await grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", PAYLOAD, options(async () => {}));
  assert.equal(later.duplicate, false);
  assert.equal(sent.length, 1);
});

test("a grant that fits is unchanged: sent once, one receipt, same answer shape", async (t) => {
  const { repoRoot, sent, options } = setup(t);
  const result = await grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", PAYLOAD, options(async () => {}));
  assert.deepEqual(Object.keys(result).sort(), ["duplicate", "grantedAt", "itemId", "ok", "playerId", "quality", "quantity", "requestId"]);
  assert.equal(result.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(JSON.parse(readFileSync(receiptFile(repoRoot), "utf8")).length, 1);
});

test("a repeat of a delivered requestId answers from the receipt without asking the capacity check again", async (t) => {
  const { repoRoot, sent, options } = setup(t);
  await grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", PAYLOAD, options(async () => {}));
  let asked = 0;
  const repeat = await grantAddonItem({ repoRoot, mockMode: false }, "airdrop-addon", PAYLOAD, options(async () => { asked += 1; throw new Error(FULL); }));
  assert.equal(repeat.duplicate, true);
  assert.equal(asked, 0);
  assert.equal(sent.length, 1);
});

test("mock mode sends nothing and asks nothing", async (t) => {
  const { repoRoot, sent, options } = setup(t);
  let asked = 0;
  const result = await grantAddonItem({ repoRoot, mockMode: true }, "airdrop-addon", PAYLOAD, options(async () => { asked += 1; }));
  assert.equal(result.duplicate, false);
  assert.equal(asked, 0);
  assert.equal(sent.length, 0);
});

// The check the Console wires into the bridge call (addonGrantCapacityCheck): a real capacity refusal blocks; a player the
// Console cannot resolve, a backpack that cannot be read, and mock mode never do (the lenient contract of liveGrantCapacity.js).
const GRANT = { playerId: "FLS_TEST", itemId: "WaterBottle_1", quantity: 2 };
const refusal = () => Object.assign(new Error(FULL), { capacity: true });
function wired(overrides = {}) {
  const calls = { resolved: 0, checked: [], warned: [] };
  const check = addonGrants.addonGrantCapacityCheck({
    resolveTarget: async () => { calls.resolved += 1; return { actorId: "9001" }; },
    check: async (_db, actorId, items) => { calls.checked.push({ actorId, items }); },
    db: {},
    mockMode: false,
    warn: (line) => calls.warned.push(line),
    ...overrides
  });
  return { check, calls };
}

test("the bridge check asks the shared decision with the resolved player's backpack and the granted item", async () => {
  const { check, calls } = wired();
  await check(GRANT);
  assert.deepEqual(calls.checked, [{ actorId: "9001", items: [{ templateId: "WaterBottle_1", quantity: 2 }] }]);
});

test("the bridge check lets a real capacity refusal through as the grant's refusal", async () => {
  const { check } = wired({ check: async () => { throw refusal(); } });
  await assert.rejects(() => check(GRANT), (error) => error.capacity === true && error.message === FULL);
});

test("the bridge check does not block a player the Console cannot resolve (404 or 409): the grant goes on as before", async () => {
  for (const statusCode of [404, 409]) {
    const { check, calls } = wired({ resolveTarget: async () => { throw Object.assign(new Error("Player not found."), { statusCode }); } });
    await check(GRANT);
    assert.deepEqual(calls.checked, []);
    assert.deepEqual(calls.warned, ["Add-on grant capacity check skipped because the player could not be resolved."]);
  }
});

test("the bridge check does not block when the backpack cannot be read", async () => {
  const { check, calls } = wired({ check: async () => { throw new Error("Player backpack was not found"); } });
  await check(GRANT);
  assert.equal(calls.warned.length, 1);
});

test("the bridge check in mock mode resolves nothing and asks nothing", async () => {
  const { check, calls } = wired({ mockMode: true });
  await check(GRANT);
  assert.equal(calls.resolved, 0);
  assert.deepEqual(calls.checked, []);
});
