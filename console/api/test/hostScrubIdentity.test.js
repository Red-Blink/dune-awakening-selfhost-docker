// hostScrub.js is one file shared by two stacks of pull requests (the Discord adapter, and the host
// view of the Console's own responses). Both must carry the same bytes, or the two views drift.
// This test pins the hash of the file and is identical in both stacks: it passes in a tree only when
// that tree's hostScrub.js is the pinned one. Change the engine, then change this hash in BOTH.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const PINNED_SHA256 = "2b34b008b29b5c82f2f8220df1a87ea72db773f4f9b72a6e1e2d621a3f2c7f4f";

test("hostScrub.js is the pinned engine (the same file in both stacks)", () => {
  const text = readFileSync(new URL("../src/hostScrub.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.equal(createHash("sha256").update(text).digest("hex"), PINNED_SHA256);
});
