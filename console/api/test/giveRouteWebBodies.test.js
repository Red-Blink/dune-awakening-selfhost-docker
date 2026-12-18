import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseUnifiedGiveRequest } from "../src/giveRoute.js";

// The Console's pages build these bodies; console/web/src/api/giveRoute.test.ts calls each page function and asserts the request body
// equals `body` in the SAME file read here, console/web/src/api/__fixtures__/give-web-bodies.json (inside the web package, which the console image builds alone). This file reads each `body` with the route's own
// parser and asserts what it makes of it (`parsed`), so a body the parser would refuse or read differently fails here, and a body a
// page function stops sending fails there.
const fixture = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../web/src/api/__fixtures__/give-web-bodies.json"), "utf8"));

test("the fixture covers every page function that now posts to /api/give", () => {
  const functions = new Set(fixture.cases.map((entry) => entry.call.fn));
  assert.deepEqual([...functions].sort(), [
    "basesApi.addContainerItem", "basesApi.deleteAllContainerItems", "basesApi.deleteContainerItem", "basesApi.deleteContainerItems",
    "basesApi.fillContainerItem", "basesApi.giveContainerItems", "playersApi.deleteInventoryItem", "playersApi.giveItemId",
    "playersApi.giveItems", "vehiclesApi.deleteAllStorageItems", "vehiclesApi.deleteStorageItem", "vehiclesApi.deleteStorageItems",
    "worldDataApi.storageGiveItem"
  ]);
});

for (const entry of fixture.cases) {
  test(`the pages' body is read by the route's parser: ${entry.name}`, () => {
    const request = parseUnifiedGiveRequest(structuredClone(entry.body));
    assert.equal(request.ok, true, JSON.stringify(request));
    for (const [key, value] of Object.entries(entry.parsed)) assert.deepEqual(request[key], value, key);
  });
}
