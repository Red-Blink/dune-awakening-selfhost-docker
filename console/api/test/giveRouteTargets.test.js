// POST /api/give: the request shapes of a player target, a typed Storage target id with an optional
// expectation). Pure parsing; the writes are proven in giveRoutePlayerAndVehicle.integration.test.js and giveStorageTarget.integration.test.js on real PostgreSQL.

import test from "node:test";
import assert from "node:assert/strict";
import { parseUnifiedGiveRequest } from "../src/giveRoute.js";

const ITEM = { itemId: "ScrapMetal", quantity: 3 };
const ok = (body) => {
  const parsed = parseUnifiedGiveRequest(body);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  return parsed;
};
const refused = (body, pattern) => {
  const parsed = parseUnifiedGiveRequest(body);
  assert.equal(parsed.ok, false, "the request must be refused");
  assert.match(parsed.error, pattern);
};

test("a Storage target takes actorId, and the old storageId stays an alias with the same meaning", () => {
  const typed = ok({ mode: "give", target: { type: "storage", actorId: 4242 }, items: [ITEM], confirmation: "GIVE ITEM TO STORAGE" });
  const alias = ok({ mode: "give", target: { type: "storage", storageId: "4242" }, items: [ITEM], confirmation: "GIVE ITEM TO STORAGE" });
  assert.equal(typed.storageId, "4242");
  assert.equal(alias.storageId, "4242");
  assert.equal(typed.action, "storage:mutate");
  assert.equal(typed.phrase, "GIVE ITEM TO STORAGE");
});

test("a Storage target that sends both names must send the same id", () => {
  assert.equal(ok({ mode: "fill", target: { type: "storage", actorId: "7", storageId: 7 }, items: [ITEM] }).storageId, "7");
  refused({ mode: "fill", target: { type: "storage", actorId: "7", storageId: "8" }, items: [ITEM] }, /actorId and .*storageId.*same/i);
});

test("a Storage target needs an id, and a number that could round to a neighbour is refused", () => {
  refused({ mode: "give", target: { type: "storage" }, items: [ITEM] }, /actorId/i);
  refused({ mode: "give", target: { type: "storage", actorId: "9007199254740993" }, items: [ITEM] }, /actorId/i);
  refused({ mode: "give", target: { type: "storage", actorId: -4 }, items: [ITEM] }, /actorId/i);
});

test("expect says what kind of Storage target the caller means, and only placeable or vehicle are allowed", () => {
  assert.equal(ok({ mode: "give", target: { type: "storage", actorId: 5, expect: "vehicle" }, items: [ITEM] }).expect, "vehicle");
  assert.equal(ok({ mode: "give", target: { type: "storage", actorId: 5, expect: "placeable" }, items: [ITEM] }).expect, "placeable");
  assert.equal(ok({ mode: "give", target: { type: "storage", actorId: 5 }, items: [ITEM] }).expect, undefined);
  refused({ mode: "give", target: { type: "storage", actorId: 5, expect: "base" }, items: [ITEM] }, /expect must be placeable or vehicle/i);
  refused({ mode: "give", target: { type: "baseContainer", baseId: 1, containerId: 2, expect: "vehicle" }, items: [ITEM] }, /expect.*Storage target/i);
});

test("a player target takes give, needs the player give action and no confirmation phrase", () => {
  const single = ok({ mode: "give", target: { type: "player", playerId: "71001" }, items: [ITEM] });
  assert.equal(single.targetType, "player");
  assert.equal(single.playerId, "71001");
  assert.equal(single.action, "players:give-item");
  assert.equal(single.phrase, null, "the old player routes ask for no phrase, so this one asks for none");
  assert.deepEqual(single.innerBody, ITEM);
  assert.equal(single.playerRoute, "give-item-id");

  const named = ok({ mode: "give", target: { type: "player", playerId: 71001 }, items: [{ itemName: "Scrap Metal", quantity: 1 }] });
  assert.equal(named.playerId, "71001");
  assert.equal(named.playerRoute, "give-item");

  const list = ok({ mode: "give", target: { type: "player", playerId: "71001" }, items: [ITEM, { itemId: "Stone", quantity: 2 }] });
  assert.equal(list.playerRoute, "give-items");
  assert.deepEqual(list.innerBody, { items: [ITEM, { itemId: "Stone", quantity: 2 }] });
});

test("a player target takes at most 25 items, like Give Multiple Items", () => {
  const many = (n) => Array.from({ length: n }, () => ITEM);
  assert.equal(ok({ mode: "give", target: { type: "player", playerId: "1" }, items: many(25) }).items.length, 25);
  refused({ mode: "give", target: { type: "player", playerId: "1" }, items: many(26) }, /1-25 items/);
});

test("a player target refuses fill and add, and a bad player id", () => {
  refused({ mode: "fill", target: { type: "player", playerId: "71001" }, items: [ITEM] }, /player.*give/i);
  refused({ mode: "add", target: { type: "player", playerId: "71001" }, items: [ITEM] }, /player.*give/i);
  for (const playerId of ["", " ", null, undefined, {}, ["1"], 0, -3, 1.5]) {
    refused({ mode: "give", target: { type: "player", playerId }, items: [ITEM] }, /playerId/i);
  }
  // The old routes did not refuse a slash or a long id at the route (the lookup answered 404); the id only travels URL-encoded.
  for (const playerId of ["../x", "a/b", "x".repeat(129)]) {
    assert.equal(ok({ mode: "give", target: { type: "player", playerId }, items: [ITEM] }).playerId, playerId);
  }
});

test("a confirmation key inside a player item never stands in for anything", () => {
  const parsed = ok({ mode: "give", target: { type: "player", playerId: "1" }, items: [{ ...ITEM, confirmation: "x" }] });
  assert.equal("confirmation" in parsed.innerBody, false);
});

test("the old refusals for a bad target type name the allowed types, now including player", () => {
  refused({ mode: "give", target: { type: "vehicle", actorId: 1 }, items: [ITEM] }, /baseContainer, storage or player/);
});

// The Admin Tools page records its give in the admin history through the list route's historyScope and historyFriendly fields
// A player target carries them on to that route; a request that names a scope always runs as a list, because
// only the list route records the history.
const PLAYER = { type: "player", playerId: "71001" };

test("a player target passes historyScope and historyFriendly on to the list route", () => {
  const parsed = ok({ mode: "give", target: PLAYER, items: [ITEM, { itemId: "Stone", quantity: 2 }], historyScope: "admin-tools", historyFriendly: "Hydrate All" });
  assert.equal(parsed.playerRoute, "give-items");
  assert.deepEqual(parsed.innerBody, { items: parsed.items, historyScope: "admin-tools", historyFriendly: "Hydrate All" });
});

test("a player target with a history scope runs one item as a list of one, so the history is recorded", () => {
  const parsed = ok({ mode: "give", target: PLAYER, items: [ITEM], historyScope: "admin-tools", historyFriendly: "Hydrate All" });
  assert.equal(parsed.playerRoute, "give-items");
  assert.equal(parsed.audit, "players.give-items");
  assert.deepEqual(parsed.innerBody, { items: [ITEM], historyScope: "admin-tools", historyFriendly: "Hydrate All" });
});

test("a player target without history fields is unchanged: one item still takes the single route", () => {
  const parsed = ok({ mode: "give", target: PLAYER, items: [ITEM] });
  assert.equal(parsed.playerRoute, "give-item-id");
  assert.deepEqual(parsed.innerBody, ITEM);
  assert.equal("historyScope" in ok({ mode: "give", target: PLAYER, items: [ITEM, ITEM] }).innerBody, false);
});

test("historyFriendly alone is passed on and the single route is kept (the list route is only forced by a scope)", () => {
  const parsed = ok({ mode: "give", target: PLAYER, items: [ITEM, ITEM], historyFriendly: "Starter kit" });
  assert.equal(parsed.innerBody.historyFriendly, "Starter kit");
  assert.equal("historyScope" in parsed.innerBody, false);
});

test("the history fields are checked: only the admin-tools scope, a short text, and only on a player target", () => {
  refused({ mode: "give", target: PLAYER, items: [ITEM], historyScope: "everything" }, /historyScope must be admin-tools/);
  refused({ mode: "give", target: PLAYER, items: [ITEM], historyFriendly: "" }, /historyFriendly/);
  refused({ mode: "give", target: PLAYER, items: [ITEM], historyFriendly: "x".repeat(81) }, /historyFriendly/);
  refused({ mode: "give", target: PLAYER, items: [ITEM], historyFriendly: 5 }, /historyFriendly/);
  refused({ mode: "give", target: { type: "storage", actorId: 5 }, items: [ITEM], historyScope: "admin-tools" }, /history.*player target/i);
  refused({ mode: "give", target: { type: "baseContainer", baseId: 1, containerId: 2 }, items: [ITEM], historyFriendly: "x" }, /history.*player target/i);
});

// A page that sends one item but reads the list route's answer (Give Multiple Items with a single entry) asks for it with asList
// Without it, one item is a single give, as before.
test("asList runs one item through the list route, so the answer keeps the list shape", () => {
  const parsed = ok({ mode: "give", target: PLAYER, items: [ITEM], asList: true });
  assert.equal(parsed.playerRoute, "give-items");
  assert.deepEqual(parsed.innerBody, { items: [ITEM] });
  assert.equal(ok({ mode: "give", target: PLAYER, items: [ITEM], asList: false }).playerRoute, "give-item-id");
});

test("asList must be true or false and is for a player target only", () => {
  refused({ mode: "give", target: PLAYER, items: [ITEM], asList: "yes" }, /asList must be true or false/);
  refused({ mode: "give", target: { type: "storage", actorId: 5 }, items: [ITEM], asList: true }, /asList.*player target/i);
  refused({ mode: "give", target: { type: "baseContainer", baseId: 1, containerId: 2 }, items: [ITEM], asList: true }, /asList.*player target/i);
});

// The old player routes took whatever id the page held (no character check at the route; an unknown id was a 404), so the
// route must not be stricter.
test("a player id the old routes accepted is accepted: spaces and non-ASCII letters, up to 256 characters", () => {
  for (const playerId of ["Dante Ö 1", "ÅSA#0042", "a b", "x".repeat(256)]) {
    assert.equal(ok({ mode: "give", target: { type: "player", playerId }, items: [ITEM] }).playerId, playerId);
  }
});

test("a player id with a control character, no visible character, or over 256 characters is refused", () => {
  for (const playerId of ["a\nb", "tab\there", "\u0000", "   ", "", "x".repeat(257)]) {
    refused({ mode: "give", target: { type: "player", playerId }, items: [ITEM] }, /playerId/);
  }
});

// A label goes into the admin history file and the Console log: control characters are cut at the route.
test("historyFriendly loses control characters and keeps its words; a label that is only control characters is refused", () => {
  const parsed = ok({ mode: "give", target: PLAYER, items: [ITEM], historyScope: "admin-tools", historyFriendly: "Hydrate\nAll\u0007" });
  assert.equal(parsed.innerBody.historyFriendly, "Hydrate All");
  refused({ mode: "give", target: PLAYER, items: [ITEM], historyScope: "admin-tools", historyFriendly: "\n\u0007" }, /historyFriendly/);
});
