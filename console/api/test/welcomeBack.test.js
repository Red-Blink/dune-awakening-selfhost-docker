import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { adminItemMetadata } from "../src/duneDb.js";
import { deliveryPlan, grantFailure, suggestedTier, approveRecovery, welcomeBackWorker } from "../src/services/welcomeBack.js";

const { tiers } = JSON.parse(readFileSync(new URL("../src/services/welcomeBackPackages.json", import.meta.url)));
const catalog = adminItemMetadata();

test("requires a native grant failure for the same user and character, not an FLS 408 alone", () => {
  const line = "[2026.12.27-18.35.52:644][378][117][0]LogDuneCharacter: Error: FReturningPlayerUtils::GrantReturnRewards() Failed to grant returning-player award packs for the character sh-exampleuser-abcdef belonging to the player exampleuser";
  assert.equal(grantFailure(line).at.toISOString(), "2026-12-27T18:35:52.644Z");
  for (const invalid of [line.replace("LogDuneCharacter", "LogChat"), line.replace("sh-exampleuser", "sh-other"), "408 Request Timeout", line.replace("2026.12", "2026.14")]) {
    assert.equal(grantFailure(invalid), null);
  }
});

test("research is only suggested from purchased nodes", () => {
  assert.equal(suggestedTier([{ ItemKey: "BLD_AdvancedSurvivalFabricator_Placeable", UnlockedState: "Purchased" }]), 6);
  assert.equal(suggestedTier([{ ItemKey: "BLD_AdvancedSurvivalFabricator_Placeable", UnlockedState: "NotPurchased" }]), null);
  assert.equal(suggestedTier(null), null);
});

test("each native package is exactly conserved over many small backpacks", () => {
  const expectedSlots = [16, 26, 38, 62, 108, 131];
  const expectedTotals = [1703, 3445, 6482, 14379, 21446, 31646];
  for (const [key, items] of Object.entries(tiers)) {
    const tier = Number(key);
    let rest = items;
    const granted = {};
    const full = deliveryPlan(tier, rest, 500, 1000000);
    assert.deepEqual(full.rest, {});
    assert.equal(full.batch.reduce((n, item) => n + Math.ceil(item.quantity / catalog.get(item.templateId).stackSize), 0), expectedSlots[tier - 1]);
    assert.equal(full.batch.reduce((n, item) => n + item.quantity, 0), expectedTotals[tier - 1]);
    for (let i = 0; Object.keys(rest).length && i < 500; i++) {
      const next = deliveryPlan(tier, rest, 3, 110);
      assert.ok(next.batch.length);
      assert.ok(next.batch.reduce((n, x) => n + Math.ceil(x.quantity / catalog.get(x.templateId).stackSize), 0) <= 3);
      assert.ok(next.batch.reduce((n, x) => n + x.quantity * catalog.get(x.templateId).volume, 0) <= 110.000001);
      for (const x of next.batch) granted[x.templateId] = (granted[x.templateId] || 0) + x.quantity;
      rest = next.rest;
    }
    assert.deepEqual(granted, items);
  }
});

test("no space, unknown metadata and an inflated balance fail closed", () => {
  assert.deepEqual(deliveryPlan(1, tiers[1], 0, 1000).batch, []);
  assert.throws(() => deliveryPlan(1, tiers[1], 2, 1000, new Map()));
  assert.throws(() => deliveryPlan(1, { invalid: 2 }, 2, 1000));
  const id = Object.keys(tiers[1])[0];
  assert.throws(() => deliveryPlan(1, { [id]: tiers[1][id] + 1 }, 1, 1));
});

test("a timeout cannot approve itself and mock consoles cannot scan", async () => {
  await assert.rejects(approveRecovery({}, 1, { tier: 1 }), /Confirm/);
  await assert.rejects(approveRecovery({}, 1, { tier: 7, emptyConfirmed: true }), /Confirm/);
  let calls = 0;
  await welcomeBackWorker(() => { calls++; }, { mockMode: true })();
  assert.equal(calls, 0);
});
