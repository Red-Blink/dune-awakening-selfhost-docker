import test from "node:test";
import assert from "node:assert/strict";
import { createShortCache } from "../src/services/shortCache.js";

test("a short cache shares one read per key, forgets it on clear and after its time, and never keeps a failure", async () => {
  let time = 0, reads = 0;
  const cache = createShortCache({ ttlMs: 10, now: () => time });
  const read = async () => ++reads;
  assert.deepEqual(await Promise.all([cache.get(read), cache.get(read)]), [1, 1]);
  assert.equal(await cache.get(read, "other"), 2);
  cache.clear();
  assert.equal(await cache.get(read, "other"), 3);
  time = 10;
  assert.equal(await cache.get(read, "other"), 4);
  cache.clear();
  await assert.rejects(cache.get(async () => { throw new Error("down"); }), /down/);
  assert.equal(await cache.get(read), 5);
});

test("a read that began before a change is not kept after it", async () => {
  const cache = createShortCache({ ttlMs: 1000 });
  let finish;
  const early = cache.get(() => new Promise((resolve) => { finish = resolve; }));
  await Promise.resolve();
  cache.clear();
  assert.equal(await cache.get(async () => "new"), "new");
  finish("old");
  assert.equal(await early, "old");
  assert.equal(await cache.get(async () => "newer"), "new");
});
