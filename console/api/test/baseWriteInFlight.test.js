import test from "node:test";
import assert from "node:assert/strict";
import { trackBaseWrite, waitForBaseWrites } from "../src/duneDb.js";

// The in-flight registry behind a base delete's wait (review of PR 512, finding 2). A write to a base container is
// tracked from before its transaction opens until it has committed or rolled back; a delete of that base waits for the
// writes tracked at that moment, so none of them can commit into a delete that was queued after its last check.
const gate = () => {
  let open;
  const promise = new Promise((resolve) => { open = resolve; });
  return { promise, open };
};
const settled = (promise, ms = 50) => Promise.race([promise.then(() => true, () => true), new Promise((resolve) => setTimeout(() => resolve(false), ms))]);

test("a wait with no write in flight resolves at once", async () => {
  assert.equal(await settled(waitForBaseWrites(9101)), true);
});

test("a wait resolves only after the tracked write has committed, and the write's own result is returned", async () => {
  const hold = gate();
  const write = trackBaseWrite(9102, async () => { await hold.promise; return { ok: true }; });
  const waiting = waitForBaseWrites(9102);
  assert.equal(await settled(waiting), false, "still waiting for the write");
  hold.open();
  assert.deepEqual(await write, { ok: true });
  assert.equal(await settled(waiting), true);
});

test("a write that fails releases the wait and still rejects to its caller", async () => {
  const hold = gate();
  const write = trackBaseWrite(9103, async () => { await hold.promise; throw new Error("insert failed"); });
  const waiting = waitForBaseWrites(9103);
  hold.open();
  await assert.rejects(write, /insert failed/);
  assert.equal(await settled(waiting), true);
  assert.equal(await settled(waitForBaseWrites(9103)), true, "nothing is left registered");
});

test("a write that throws before it returns a promise is released too", async () => {
  await assert.rejects(trackBaseWrite(9104, () => { throw new Error("sync failure"); }), /sync failure/);
  assert.equal(await settled(waitForBaseWrites(9104)), true);
});

test("a write to another base does not delay the wait", async () => {
  const hold = gate();
  const other = trackBaseWrite(9105, () => hold.promise);
  assert.equal(await settled(waitForBaseWrites(9106)), true);
  hold.open();
  await other;
});

test("with two writes in flight the wait resolves after both", async () => {
  const first = gate();
  const second = gate();
  const a = trackBaseWrite(9107, () => first.promise);
  const b = trackBaseWrite(9107, () => second.promise);
  const waiting = waitForBaseWrites(9107);
  first.open();
  await a;
  assert.equal(await settled(waiting), false, "one write is still running");
  second.open();
  await b;
  assert.equal(await settled(waiting), true);
});

test("a base id is the same base as a string or a number", async () => {
  const hold = gate();
  const write = trackBaseWrite("9108", () => hold.promise);
  assert.equal(await settled(waitForBaseWrites(9108)), false);
  hold.open();
  await write;
});

test("a write that outlasts the cap makes the wait refuse with a conflict, and the registry still empties afterwards", async () => {
  const hold = gate();
  const write = trackBaseWrite(9109, () => hold.promise);
  await assert.rejects(waitForBaseWrites(9109, { timeoutMs: 20 }), (error) => error.conflict === true && /write to this base is still in progress/i.test(error.message));
  hold.open();
  await write;
  assert.equal(await settled(waitForBaseWrites(9109)), true);
});

// V2 review, M3: a write that registers while the delete waits is waited for too (the loop, not one snapshot).
test("a write that starts while the wait is running is waited for as well", async () => {
  const first = gate();
  const second = gate();
  const a = trackBaseWrite(9110, () => first.promise);
  const waiting = waitForBaseWrites(9110);
  const b = trackBaseWrite(9110, () => second.promise);
  first.open();
  await a;
  assert.equal(await settled(waiting), false, "the second write is still running");
  second.open();
  await b;
  assert.equal(await settled(waiting), true);
});

// V2 review, L4: the same base under the queue's own normalisation of the id.
test("a fractional base id waits on the base the delete queue would use", async () => {
  const hold = gate();
  const write = trackBaseWrite(9111, () => hold.promise);
  assert.equal(await settled(waitForBaseWrites(9111.5)), false);
  hold.open();
  await write;
});
