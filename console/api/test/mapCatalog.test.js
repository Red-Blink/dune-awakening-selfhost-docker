import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FRIENDLY_NAMES, friendlyMapName, mapCategory } from "../src/services/mapCatalog.js";

const WEB_MAP_NAMES = new URL("../../web/src/features/maps/mapNames.ts", import.meta.url);

// Names the web table also holds for the game's own map names (what dune.actors
// stores, for example HaggaBasin). The server-side table is keyed by service id
// only, so these five legitimately exist on the web side alone.
const WEB_ONLY_GAME_MAP_NAMES = ["deepdesert", "haggabasin", "halloween2026shipwreck", "harkovillage", "overland"];

function webMapNames() {
  const source = readFileSync(WEB_MAP_NAMES, "utf8");
  const start = source.indexOf("Object.freeze({");
  assert.ok(start > 0, "mapNames.ts: MAP_FRIENDLY_NAMES table not found");
  const body = source.slice(start, source.indexOf("});", start));
  const entries = [...body.matchAll(/^\s*([A-Za-z0-9_]+):\s*"((?:[^"\\]|\\.)*)"/gm)].map((match) => [match[1], match[2]]);
  assert.ok(entries.length > 20, "mapNames.ts: table could not be parsed");
  return Object.fromEntries(entries);
}

test("Sietch Tabr resolves under both of its ids and is a story map", () => {
  assert.equal(friendlyMapName("SietchTabr"), "Sietch Tabr");
  assert.equal(friendlyMapName("Standalone_Story_SietchTabr"), "Sietch Tabr");
  assert.equal(mapCategory("SietchTabr"), "story");
  assert.equal(mapCategory("sietchtabr"), "story");
  assert.equal(mapCategory("Standalone_Story_SietchTabr"), "story");
});

test("map-name lookup ignores inherited object properties", () => {
  for (const id of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]) {
    assert.equal(friendlyMapName(id), id, id);
    assert.equal(typeof friendlyMapName(id), "string", id);
  }
});

test("the server-side map names match the web table (same ids, same names)", () => {
  const web = webMapNames();
  const api = { ...FRIENDLY_NAMES };
  const webOnly = Object.keys(web).filter((key) => !Object.hasOwn(api, key)).sort();
  const apiOnly = Object.keys(api).filter((key) => !Object.hasOwn(web, key)).sort();
  assert.deepEqual(webOnly, WEB_ONLY_GAME_MAP_NAMES, "web ids missing from console/api/src/services/mapCatalog.js (add them there, or list them as game-name-only)");
  assert.deepEqual(apiOnly, [], "server ids missing from console/web/src/features/maps/mapNames.ts");
  for (const key of Object.keys(api)) assert.equal(api[key], web[key], `display name differs for ${key}`);
});
