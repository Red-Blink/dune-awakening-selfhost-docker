// The known-leak helper of the leakage matrix: it must fail loudly, with the entry's name, when a leak is
// fixed, and it must not pass because a probe broke.
import test from "node:test";
import assert from "node:assert/strict";

import { judgeKnownLeak, knownLeak } from "../test-support/knownLeak.js";

const fakeT = { test: async (_name, run) => run() };

test("a known leak that is still there, for the recorded reason, passes", () => {
  judgeKnownLeak({ name: "state route", issue: 1796, problems: ['"version" in the body'], expected: /version/ });
});

test("a fixed leak fails with the entry's name, the issue and the pull request that deletes the entry", () => {
  assert.throws(
    () => judgeKnownLeak({ name: "state route", issue: 1796, problems: [], expected: /version/ }),
    (error) => error.name === "AssertionError" && /KNOWN LEAK FIXED/.test(error.message) && /state route/.test(error.message) && /1796/.test(error.message) && /#1811/.test(error.message)
  );
});

test("a leak that fails for another reason than the recorded one fails", () => {
  assert.throws(
    () => judgeKnownLeak({ name: "state route", issue: 1796, problems: ["fetch failed"], expected: /version/ }),
    (error) => error.name === "AssertionError" && /another reason/.test(error.message) && /state route/.test(error.message)
  );
});

test("a probe that throws (a broken fixture) fails the entry, it is not read as a leak", async () => {
  await assert.rejects(
    () => knownLeak(fakeT, "state route", 1796, async () => { throw new TypeError("fixture is broken"); }, /version/),
    (error) => error instanceof TypeError && /fixture is broken/.test(error.message)
  );
  await assert.rejects(() => knownLeak(fakeT, "state route", 1796, async () => "not a list", /version/), /list of problems/);
  await knownLeak(fakeT, "state route", 1796, async () => ["version"], /version/);
});

test("every issue a matrix entry can name has an owner pull request", async () => {
  const { FIXED_BY } = await import("../test-support/knownLeak.js");
  for (const issue of [1796, 1785, 1802, 1801]) assert.match(FIXED_BY[issue], /^#\d+/, String(issue));
});
