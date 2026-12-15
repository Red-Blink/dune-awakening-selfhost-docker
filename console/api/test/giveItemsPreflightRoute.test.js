import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// server.js is an entrypoint, so this only checks that the route is wired to the handler. What the handler does (spy
// grant, 400 body, audit line, admin-history row, online re-read) is tested by running it in giveItemsHandler.test.js,
// and what the set does on a refusal in giveItemsSet.test.js.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const serverSource = readFileSync(resolve(repoRoot, "console/api/src/server.js"), "utf8");

test("the give-items route calls handleGiveItems and nothing else, with the real grant", () => {
  const start = serverSource.indexOf("function giveItemsRoute(");
  assert.notEqual(start, -1);
  const body = serverSource.slice(start, serverSource.indexOf("\n}\n", start));
  assert.match(body, /return handleGiveItems\(/);
  assert.match(body, /grant: grantPlayerItem/);
  assert.doesNotMatch(body, /grantPlayerItem\(playerId, item/, "the route must not grant items itself");
});

test("the single-item grant plans through the same function as the set", () => {
  assert.match(serverSource, /async function grantPlayerItem\(playerId, item, target, plan = planPlayerItemGrant\(grantContext\(\), playerId, item, target\)\)/);
});
