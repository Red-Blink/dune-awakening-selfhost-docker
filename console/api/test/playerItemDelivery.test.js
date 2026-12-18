// The one entry point that delivers an item to a player on behalf of the Care Package and the add-on item grant
// (playerItemDelivery.js). It owns three things: the capacity policy the caller must name, the order (check, then the
// caller's pre-send step, then the delivery), and the list of live items the package has already had accepted. The capacity
// decision itself is pinned in capacityDecision.test.js and liveGrantCapacity.test.js (src/duneDb/capacityDecision.js); the callers' behaviour is pinned in
// carePackageCapacity.test.js, addonItemCapacity.test.js and playerItemEntryPoint.test.js.

import test from "node:test";
import assert from "node:assert/strict";
import { deliverPlayerItem, newDeliveryRun } from "../src/playerItemDelivery.js";

const DEMAND = { templateId: "PlantFiber_1", quantity: 10 };
const OTHER = { templateId: "CupWater_1", quantity: 4 };
const refusal = () => Object.assign(new Error("Not enough free backpack slots for Plant Fiber."), { capacity: true });

function recorder() {
  const steps = [];
  return {
    steps,
    check: async (items) => { steps.push(["check", items.map((item) => `${item.templateId}x${item.quantity}`)]); },
    beforeSend: async () => { steps.push(["beforeSend"]); },
    send: async () => { steps.push(["send"]); return { code: 0 }; }
  };
}

test("the capacity policy has no default: a missing or unknown word is refused before anything runs", async () => {
  const r = recorder();
  for (const capacity of [undefined, null, "", "strict", "LENIENT", "yes"]) {
    await assert.rejects(() => deliverPlayerItem({ capacity, demand: DEMAND, send: r.send }), /capacity must be/i, String(capacity));
  }
  assert.deepEqual(r.steps, [], "nothing was checked, announced or sent");
});

test("lenient: the check runs first, then the pre-send step, then the delivery, and the answer is the delivery's own", async () => {
  const r = recorder();
  const answer = await deliverPlayerItem({ capacity: "lenient", check: r.check, demand: DEMAND, beforeSend: r.beforeSend, send: r.send });
  assert.deepEqual(r.steps.map((step) => step[0]), ["check", "beforeSend", "send"]);
  assert.deepEqual(r.steps[0][1], ["PlantFiber_1x10"]);
  assert.deepEqual(answer, { code: 0 });
});

test("lenient: a refusal reaches the caller untouched and neither the pre-send step nor the delivery runs", async () => {
  const r = recorder();
  const error = refusal();
  await assert.rejects(() => deliverPlayerItem({ capacity: "lenient", check: async () => { throw error; }, demand: DEMAND, beforeSend: r.beforeSend, send: r.send }), (thrown) => thrown === error && thrown.capacity === true);
  assert.deepEqual(r.steps, []);
});

test("lenient needs a check, and a policy that checks nothing refuses one", async () => {
  const r = recorder();
  await assert.rejects(() => deliverPlayerItem({ capacity: "lenient", demand: DEMAND, send: r.send }), /needs a check/i);
  await assert.rejects(() => deliverPlayerItem({ capacity: "in-write", check: r.check, demand: DEMAND, send: r.send }), /takes no check/i);
  await assert.rejects(() => deliverPlayerItem({ capacity: "none", check: r.check, demand: DEMAND, send: r.send }), /takes no check/i);
  assert.deepEqual(r.steps, []);
});

test("in-write and none never call a check: the write decides (in-write) or there is no backpack to read (none)", async () => {
  for (const capacity of ["in-write", "none"]) {
    const r = recorder();
    await deliverPlayerItem({ capacity, demand: DEMAND, beforeSend: r.beforeSend, send: r.send });
    assert.deepEqual(r.steps.map((step) => step[0]), ["beforeSend", "send"], capacity);
  }
});

test("a delivery without a pre-send step just sends", async () => {
  const r = recorder();
  await deliverPlayerItem({ capacity: "none", demand: DEMAND, send: r.send });
  assert.deepEqual(r.steps, [["send"]]);
});

test("the delivery's own failure reaches the caller, and the item does not count as accepted", async () => {
  const run = newDeliveryRun();
  const failure = new Error("the game command failed");
  await assert.rejects(() => deliverPlayerItem({ capacity: "none", run, demand: DEMAND, accepted: () => true, send: async () => { throw failure; } }), (thrown) => thrown === failure);
  assert.deepEqual(run.accepted, []);
});

test("only an item the delivery reports as accepted counts against the items after it", async () => {
  const run = newDeliveryRun();
  const r = recorder();
  const ok = async () => ({ code: 0 });
  const failed = async () => ({ code: 1 });
  const accepted = (result) => result.code === 0;
  await deliverPlayerItem({ capacity: "lenient", check: r.check, run, demand: DEMAND, accepted, send: ok });
  await deliverPlayerItem({ capacity: "lenient", check: r.check, run, demand: OTHER, accepted, send: failed });
  await deliverPlayerItem({ capacity: "lenient", check: r.check, run, demand: DEMAND, accepted, send: ok });
  assert.deepEqual(r.steps.map((step) => step[1]), [
    ["PlantFiber_1x10"],
    ["PlantFiber_1x10", "CupWater_1x4"],
    ["PlantFiber_1x10", "PlantFiber_1x10"]
  ], "each check sees the accepted items first and then its own demand; the failed item is not in the second list");
  assert.equal(run.accepted.length, 2);
});

test("a refused item is not counted, and each package starts from its own run", async () => {
  const run = newDeliveryRun();
  await assert.rejects(() => deliverPlayerItem({ capacity: "lenient", check: async () => { throw refusal(); }, run, demand: DEMAND, accepted: () => true, send: async () => ({ code: 0 }) }));
  assert.deepEqual(run.accepted, []);
  const next = newDeliveryRun();
  assert.notEqual(next.accepted, run.accepted);
});

test("a check receives a copy: a check that changes its list cannot change the run", async () => {
  const run = newDeliveryRun();
  await deliverPlayerItem({ capacity: "none", run, demand: DEMAND, accepted: () => true, send: async () => ({ code: 0 }) });
  await deliverPlayerItem({ capacity: "lenient", run, demand: OTHER, check: async (items) => { items.length = 0; }, accepted: () => true, send: async () => ({ code: 0 }) });
  assert.equal(run.accepted.length, 2, "the first item is still counted");
});

test("lenient without a demand checks the accepted items only: a caller whose check reads its own grant needs none", async () => {
  const run = newDeliveryRun();
  const seen = [];
  await deliverPlayerItem({ capacity: "none", run, demand: DEMAND, accepted: () => true, send: async () => ({ code: 0 }) });
  await deliverPlayerItem({ capacity: "lenient", run, check: async (items) => { seen.push(items.map((item) => item.templateId)); }, send: async () => ({ code: 0 }) });
  assert.deepEqual(seen, [["PlantFiber_1"]]);
  const alone = [];
  await deliverPlayerItem({ capacity: "lenient", check: async (items) => { alone.push(items.length); }, send: async () => ({ code: 0 }) });
  assert.deepEqual(alone, [0], "no undefined entry is added to the list");
});
