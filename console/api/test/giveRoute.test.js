import test from "node:test";
import assert from "node:assert/strict";
import { actionForRoute } from "../src/actions.js";
import { DEFAULT_POLICIES, evaluate } from "../src/policy.js";
import { GIVE_ROUTE_ACTION, gateActionOf, parseUnifiedGiveRequest } from "../src/giveRoute.js";

// POST /api/give. This file pins how a request body is read and which action the request needs.
// The route itself is run against a real server and PostgreSQL in giveRoute.integration.test.js.

const base = { type: "baseContainer", baseId: 12, containerId: 345 };
const storage = { type: "storage", storageId: "678" };
const ok = (body) => {
  const parsed = parseUnifiedGiveRequest(body);
  assert.equal(parsed.ok, true, parsed.error);
  return parsed;
};
const refused = (body) => {
  const parsed = parseUnifiedGiveRequest(body);
  assert.equal(parsed.ok, false);
  return parsed.error;
};

test("the gate action is its own action, so a narrow policy opts in to the new route on purpose", () => {
  assert.equal(GIVE_ROUTE_ACTION, "bases:unified-give");
  assert.equal(actionForRoute("/api/give", "POST"), GIVE_ROUTE_ACTION);
  assert.equal(actionForRoute("/api/give", "GET"), null, "no other method resolves to an action");
});

test("a hand-written wildcard for the old give, fill and add actions does not open the new route, and bases:* and * do", () => {
  const session = { tier: "owner" };
  const withAllow = (...actions) => {
    const policies = structuredClone(DEFAULT_POLICIES);
    policies.owner.statements = [{ Effect: "Allow", Action: actions }];
    return policies;
  };
  const wildcards = ["bases:give-item*", "bases:give-*", "bases:fill-item*", "bases:fill-*", "bases:add-item*", "bases:add-*", "bases:give-item", "storage:mutate", "players:give-item"];
  assert.equal(evaluate(session, GIVE_ROUTE_ACTION, withAllow(...wildcards)), false);
  assert.equal(evaluate(session, "bases:give-item", withAllow("bases:give-*")), true, "the same wildcard does open the old action it names");
  assert.equal(evaluate(session, GIVE_ROUTE_ACTION, withAllow("bases:*")), true);
  assert.equal(evaluate(session, GIVE_ROUTE_ACTION, withAllow("*")), true);
  assert.equal(evaluate(session, GIVE_ROUTE_ACTION, withAllow(GIVE_ROUTE_ACTION)), true);
});

test("each mode and target needs exactly the action its old route needs", () => {
  const cases = [
    [{ mode: "give", target: base, items: [{ itemId: "ScrapMetal", quantity: 5 }] }, "POST", "/api/bases/12/containers/345/give-items"],
    [{ mode: "fill", target: base, items: [{ itemId: "ScrapMetal", quantity: 0 }] }, "POST", "/api/bases/12/containers/345/fill-item"],
    [{ mode: "add", target: base, items: [{ itemId: "ScrapMetal", quantity: 5 }] }, "POST", "/api/bases/12/containers/345/items"],
    [{ mode: "give", target: storage, items: [{ itemId: "ScrapMetal", quantity: 5 }] }, "POST", "/api/storage/678/give-item"],
    [{ mode: "fill", target: storage, items: [{ itemId: "ScrapMetal", quantity: 0 }] }, "POST", "/api/storage/678/fill-item"]
  ];
  for (const [body, method, oldPath] of cases) {
    assert.equal(ok(body).action, actionForRoute(oldPath, method), `${body.mode} ${body.target.type}`);
  }
});

test("give to a base container carries the whole list as one batch, with the batch phrase and audit name", () => {
  const items = [{ itemId: "ScrapMetal", quantity: 5 }, { itemName: "Copper Ingot", quantity: 2 }];
  const parsed = ok({ mode: "give", target: base, items, confirmation: "GIVE ITEMS TO STORAGE" });
  assert.equal(parsed.targetType, "baseContainer");
  assert.equal(parsed.baseId, 12);
  assert.equal(parsed.placeableId, 345);
  assert.equal(parsed.phrase, "GIVE ITEMS TO STORAGE");
  assert.equal(parsed.audit, "bases.container-give-items");
  assert.deepEqual(parsed.innerBody, { items, confirmation: "GIVE ITEMS TO STORAGE" });
});

test("fill, add and a Storage give carry the one item at the top of the body, like their old routes", () => {
  const item = { itemId: "ScrapMetal", quantity: 7, quality: 0 };
  const fill = ok({ mode: "fill", target: base, items: [item], confirmation: "FILL ITEM TO STORAGE" });
  assert.deepEqual(fill.innerBody, { ...item, confirmation: "FILL ITEM TO STORAGE" });
  assert.equal(fill.audit, "bases.container-fill-item");
  const add = ok({ mode: "add", target: base, items: [item], confirmation: "ADD ITEM TO CONTAINER" });
  assert.equal(add.phrase, "ADD ITEM TO CONTAINER");
  assert.equal(add.audit, "bases.container-item-add");
  const give = ok({ mode: "give", target: storage, items: [item], confirmation: "GIVE ITEM TO STORAGE" });
  assert.equal(give.storageId, "678");
  assert.equal(give.phrase, "GIVE ITEM TO STORAGE");
  assert.equal(give.audit, "storage.give-item");
  assert.deepEqual(give.innerBody, { ...item, confirmation: "GIVE ITEM TO STORAGE" });
  const storageFill = ok({ mode: "fill", target: storage, items: [item] });
  assert.equal(storageFill.audit, "storage.fill-item");
});

test("ids may be digit strings but nothing else", () => {
  assert.equal(ok({ mode: "fill", target: { type: "baseContainer", baseId: "12", containerId: "345" }, items: [{}] }).baseId, 12);
  for (const bad of [0, -1, 1.5, "1e3", "abc", "", null, undefined, 2 ** 60]) {
    assert.match(refused({ mode: "fill", target: { type: "baseContainer", baseId: bad, containerId: 1 }, items: [{}] }), /baseId/);
    assert.match(refused({ mode: "fill", target: { type: "baseContainer", baseId: 1, containerId: bad }, items: [{}] }), /containerId/);
    assert.match(refused({ mode: "fill", target: { type: "storage", storageId: bad }, items: [{}] }), /storageId/);
  }
});

test("a digit string too long to hold exactly is refused, not rounded to a neighbouring id", () => {
  assert.match(refused({ mode: "fill", target: { type: "storage", storageId: "9007199254740993" }, items: [{}] }), /storageId/);
  assert.match(refused({ mode: "fill", target: { type: "baseContainer", baseId: "9007199254740993", containerId: 1 }, items: [{}] }), /baseId/);
  assert.equal(ok({ mode: "fill", target: { type: "storage", storageId: "9007199254740991" }, items: [{}] }).storageId, "9007199254740991");
});

test("the phrase is the request's own: a confirmation inside an item never stands in for it", () => {
  const item = { itemId: "ScrapMetal", quantity: 1, confirmation: "FILL ITEM TO STORAGE" };
  const parsed = ok({ mode: "fill", target: base, items: [item] });
  assert.equal(Object.hasOwn(parsed.innerBody, "confirmation"), false);
  const withOwn = ok({ mode: "fill", target: base, items: [item], confirmation: "FILL ITEM TO STORAGE" });
  assert.equal(withOwn.innerBody.confirmation, "FILL ITEM TO STORAGE");
});

test("a confirmation inside the items of a base container give is dropped from every item", () => {
  const items = [{ itemId: "ScrapMetal", quantity: 1, confirmation: "GIVE ITEMS TO STORAGE" }, { itemId: "AzuriteOre", quantity: 2, confirmation: "x" }];
  const parsed = ok({ mode: "give", target: base, items });
  assert.equal(Object.hasOwn(parsed.innerBody, "confirmation"), false);
  assert.deepEqual(parsed.innerBody.items, [{ itemId: "ScrapMetal", quantity: 1 }, { itemId: "AzuriteOre", quantity: 2 }]);
  assert.equal(items[0].confirmation, "GIVE ITEMS TO STORAGE", "the caller's own list is not changed");
});

test("a body that is not a request is refused with a message that names the field", () => {
  assert.match(refused(null), /JSON object/);
  assert.match(refused([]), /JSON object/);
  assert.match(refused({ target: base, items: [{}] }), /mode must be give, fill, add or delete/);
  assert.match(refused({ mode: "remove", target: base, items: [{}] }), /mode must be give, fill, add or delete/);
  // delete takes a selection, not items (its own requests are pinned in giveRouteDelete.test.js).
  assert.match(refused({ mode: "delete", target: base, items: [{}] }), /delete takes selection, not items/);
  // selection belongs to delete only.
  assert.match(refused({ mode: "give", target: base, items: [{ itemId: "ScrapMetal", quantity: 1 }], selection: { all: true } }), /selection is for delete/);
  assert.match(refused({ mode: "give", items: [{}] }), /target/);
  assert.match(refused({ mode: "give", target: { type: "vehicle" }, items: [{}] }), /target\.type must be baseContainer, storage or player/);
  assert.match(refused({ mode: "give", target: base }), /items/);
  assert.match(refused({ mode: "give", target: base, items: [] }), /items/);
  assert.match(refused({ mode: "give", target: base, items: ["ScrapMetal"] }), /each item must be an object/);
  assert.match(refused({ mode: "give", target: base, items: [[]] }), /each item must be an object/);
});

test("a player target takes give only; the full set of player target rules is in giveRouteTargets.test.js", () => {
  assert.match(refused({ mode: "fill", target: { type: "player", playerId: 5 }, items: [{}] }), /player target takes give/);
});

test("fill and add take one item, and a Storage give takes one item in this version", () => {
  const two = [{ itemId: "A" }, { itemId: "B" }];
  assert.match(refused({ mode: "fill", target: base, items: two }), /fill takes exactly one item/);
  assert.match(refused({ mode: "add", target: base, items: two }), /add takes exactly one item/);
  assert.match(refused({ mode: "give", target: storage, items: two }), /Storage give takes one item per call/);
  assert.match(refused({ mode: "add", target: storage, items: [{}] }), /add is for base containers/);
});

test("a give list is capped at 50 items before any item is looked up", () => {
  const fifty = Array.from({ length: 50 }, () => ({ itemId: "ScrapMetal", quantity: 1 }));
  assert.equal(ok({ mode: "give", target: base, items: fifty }).innerBody.items.length, 50);
  assert.match(refused({ mode: "give", target: base, items: [...fifty, fifty[0]] }), /1-50 items/);
});

test("a confirmation the client sent is passed through untouched for the phrase check, and a missing one is left missing", () => {
  const parsed = ok({ mode: "fill", target: base, items: [{ itemId: "ScrapMetal" }] });
  assert.equal(Object.hasOwn(parsed.innerBody, "confirmation"), false);
  assert.equal(ok({ mode: "fill", target: base, items: [{ itemId: "ScrapMetal" }], confirmation: "wrong" }).innerBody.confirmation, "wrong");
});

// Which action the route's own gate asks for. Only a Storage delete has none (it asks inside the read, once the kind is known);
// every other request names one, and a request that does not is refused rather than let through.
test("gateActionOf: every parsed request names its action, a Storage delete asks inside the read, anything else without one is refused", () => {
  const give = parseUnifiedGiveRequest({ mode: "give", target: base, items: [{ itemId: "Stone", quantity: 1 }], confirmation: "GIVE ITEMS TO STORAGE" });
  assert.equal(give.ok, true);
  assert.equal(gateActionOf(give), give.action);
  const baseDelete = parseUnifiedGiveRequest({ mode: "delete", target: base, selection: { all: true }, confirmation: "DELETE ALL ITEMS" });
  assert.equal(gateActionOf(baseDelete), baseDelete.action);
  const storageDelete = parseUnifiedGiveRequest({ mode: "delete", target: { type: "storage", actorId: 678 }, selection: { all: true }, confirmation: "DELETE ALL ITEMS" });
  assert.equal(storageDelete.ok, true);
  assert.equal(gateActionOf(storageDelete), null, "a Storage delete is authorized inside the read");
  // A request with no action that is not a Storage delete is never let through.
  assert.throws(() => gateActionOf({ ...give, action: undefined }), /no action/i);
  assert.throws(() => gateActionOf({ ...baseDelete, action: "" }), /no action/i);
  assert.throws(() => gateActionOf({ ...storageDelete, mode: "give" }), /no action/i);
  assert.throws(() => gateActionOf({ ...storageDelete, targetType: "baseContainer" }), /no action/i);
});
