// POST /api/give with mode "delete": the request shapes. Pure parsing; the deletes are proven in
// giveRouteDelete.integration.test.js on real PostgreSQL.
//
// Every target and selection pair is either one of the seven existing delete routes or refused before anything runs, so the table
// below is the proof that no pair maps to the wrong route: each row names the action the pair narrows to, the phrase the route
// asks for, the audit entry it writes and the body the existing handler will read.

import test from "node:test";
import assert from "node:assert/strict";
import { actionForRoute, CONTENT_CONDITIONAL_ACTIONS } from "../src/actions.js";
import { allKnownActions, DEFAULT_POLICIES, evaluate } from "../src/policy.js";
import { DELETE_ROUTE_ACTION, GIVE_ROUTE_ACTION, deletePlan, parseUnifiedGiveRequest } from "../src/giveRoute.js";

// The database's bigint maximum, and the first number above it.
const BIGINT_MAX = String(2n ** 63n - 1n);
const ABOVE_BIGINT_MAX = String(2n ** 63n);

const BASE = { type: "baseContainer", baseId: 12, containerId: 345 };
const VEHICLE = { type: "vehicle", vehicleId: 9500 };
const STORAGE = { type: "storage", actorId: 4242 };
const PLAYER = { type: "player", playerId: "71001" };
const ok = (body) => {
  const parsed = parseUnifiedGiveRequest(body);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  return parsed;
};
const refused = (body, pattern) => {
  const parsed = parseUnifiedGiveRequest(body);
  assert.equal(parsed.ok, false, `the request must be refused: ${JSON.stringify(body)}`);
  assert.match(parsed.error, pattern);
};

// A destructive mode fails closed: a key it does not know (a dry-run flag it does not offer, a misspelt safety flag) is refused,
// never silently ignored, so a caller can never believe a safeguard is on when it is not.
test("delete refuses any key it does not know, at the top level, in the target and in the selection", () => {
  const good = { mode: "delete", target: BASE, selection: { all: true }, confirmation: "DELETE ALL ITEMS" };
  ok(good);
  for (const extra of [{ dryRun: true }, { dry_run: true }, { dryrun: "yes" }, { preview: true }, { force: false }, { confirm: "DELETE ALL ITEMS" }, { Confirmation: "x" }, { reason: "tidy" }, { asList: false }, { expect: { actorId: 1 } }]) {
    refused({ ...good, ...extra }, /delete takes only|asList and the history|expect and expectName/);
  }
  for (const [target, extra] of [[BASE, { vehicleId: 5 }], [BASE, { dryRun: true }], [VEHICLE, { baseId: 12 }], [VEHICLE, { containerId: 1 }], [PLAYER, { vehicleId: 5 }], [PLAYER, { actorId: 4242 }]]) {
    refused({ mode: "delete", target: { ...target, ...extra }, selection: { itemId: 1 }, confirmation: "DELETE ITEM" }, /target takes only/);
  }
  refused({ ...good, selection: { all: true, dryRun: true } }, /selection takes only/);
  // The keys it does know still work, in every shape.
  ok({ mode: "delete", target: VEHICLE, selection: { itemId: 5, count: 2 } });
  ok({ mode: "delete", target: PLAYER, selection: { itemId: 5 }, confirmation: "DELETE ITEM" });
});

test("the delete action is its own name beside the give one, is not the target of any route, and is listed so the key catalog sees it", () => {
  assert.equal(DELETE_ROUTE_ACTION, "bases:unified-delete");
  assert.notEqual(DELETE_ROUTE_ACTION, GIVE_ROUTE_ACTION);
  assert.equal(actionForRoute("/api/give", "POST"), GIVE_ROUTE_ACTION, "the route's own action is still the one way in for every mode");
  assert.ok(CONTENT_CONDITIONAL_ACTIONS.includes(DELETE_ROUTE_ACTION), "decided from the body, so no route maps to it");
  assert.ok(allKnownActions().has(DELETE_ROUTE_ACTION));
  // No prefix shared with a specific action: a "bases:delete-item*" wildcard in a hand-written policy must not grant it.
  for (const action of ["bases:delete-item", "bases:bulk-delete-items", "bases:delete", "vehicles:delete-item", "vehicles:bulk-delete-items", "players:delete-item"]) {
    assert.equal(action.startsWith(DELETE_ROUTE_ACTION), false);
    assert.equal(DELETE_ROUTE_ACTION.startsWith(action), false);
  }
});

// target, selection, then what the existing route is: [action, phrase, audit, inner body (without the phrase)]
const PAIRS = [
  ["baseContainer one", BASE, { itemId: 61001 }, "bases:delete-item", "DELETE ITEM", "bases.container-item-delete", {}],
  ["baseContainer one with count", BASE, { itemId: "61001", count: 5 }, "bases:delete-item", "DELETE ITEM", "bases.container-item-delete", { count: 5 }],
  ["baseContainer several", BASE, { itemIds: [61001, "61002"] }, "bases:bulk-delete-items", "DELETE ITEMS", "bases.container-items-delete", { itemIds: [61001, "61002"] }],
  ["baseContainer all", BASE, { all: true }, "bases:bulk-delete-items", "DELETE ALL ITEMS", "bases.container-all-items-delete", {}],
  ["vehicle one", VEHICLE, { itemId: 61001 }, "vehicles:delete-item", "DELETE ITEM", "vehicles.storage-item-delete", {}],
  ["vehicle one with count", VEHICLE, { itemId: 61001, count: 2 }, "vehicles:delete-item", "DELETE ITEM", "vehicles.storage-item-delete", { count: 2 }],
  ["vehicle several", VEHICLE, { itemIds: [61001, 61002] }, "vehicles:bulk-delete-items", "DELETE ITEMS", "vehicles.storage-items-delete", { itemIds: [61001, 61002] }],
  ["vehicle all", VEHICLE, { all: true }, "vehicles:bulk-delete-items", "DELETE ALL ITEMS", "vehicles.storage-all-items-delete", {}],
  ["player one", PLAYER, { itemId: 61001 }, "players:delete-item", "DELETE ITEM", "players.inventory-delete", {}]
];

for (const [name, target, selection, action, phrase, audit, inner] of PAIRS) {
  test(`delete: ${name} runs the existing route with its own action, phrase, audit entry and body`, () => {
    const parsed = ok({ mode: "delete", target, selection, confirmation: phrase });
    assert.equal(parsed.mode, "delete");
    assert.equal(parsed.targetType, target.type);
    assert.equal(parsed.action, action);
    assert.equal(parsed.phrase, phrase);
    assert.equal(parsed.audit, audit);
    // The phrase is the request's own and travels on; the existing handler checks it.
    assert.deepEqual(parsed.innerBody, { ...inner, confirmation: phrase });
  });
}

test("delete: the ids the existing route reads come out typed (a base, a container, a vehicle, an item, a player)", () => {
  const base = ok({ mode: "delete", target: BASE, selection: { itemId: "61001" } });
  assert.equal(base.baseId, 12);
  assert.equal(base.placeableId, 345);
  assert.equal(base.itemId, "61001");
  assert.equal(ok({ mode: "delete", target: VEHICLE, selection: { all: true } }).vehicleId, 9500);
  assert.equal(ok({ mode: "delete", target: PLAYER, selection: { itemId: 5 } }).playerId, "71001");
});

test("delete: a missing confirmation is not invented; the existing handler refuses it", () => {
  const parsed = ok({ mode: "delete", target: BASE, selection: { all: true } });
  assert.deepEqual(parsed.innerBody, {});
});

test("delete: exactly one selection key, and the keys only the right pair can use are refused before anything runs", () => {
  refused({ mode: "delete", target: BASE }, /selection is required/);
  refused({ mode: "delete", target: BASE, selection: [] }, /selection is required/);
  refused({ mode: "delete", target: BASE, selection: {} }, /exactly one of itemId, itemIds or all/);
  refused({ mode: "delete", target: BASE, selection: { itemId: 1, itemIds: [2] } }, /exactly one of itemId, itemIds or all/);
  refused({ mode: "delete", target: BASE, selection: { itemId: 1, all: true } }, /exactly one of itemId, itemIds or all/);
  refused({ mode: "delete", target: BASE, selection: { all: false } }, /all must be true/);
  refused({ mode: "delete", target: BASE, selection: { all: "yes" } }, /all must be true/);
  refused({ mode: "delete", target: BASE, selection: { itemIds: [1], count: 2 } }, /count is for one item/);
  refused({ mode: "delete", target: BASE, selection: { all: true, count: 2 } }, /count is for one item/);
  refused({ mode: "delete", target: BASE, selection: { itemId: 1, extra: 1 } }, /selection takes only/);
  // A pair with no existing route.
  refused({ mode: "delete", target: PLAYER, selection: { itemIds: [1, 2] } }, /player.*one item/i);
  refused({ mode: "delete", target: PLAYER, selection: { all: true } }, /player.*one item/i);
  refused({ mode: "delete", target: PLAYER, selection: { itemId: 1, count: 2 } }, /count is for a base container or a vehicle/);
});

// A Storage target for delete is an actor id: what it is (a chest at a base or a vehicle) is read from the database, and the delete
// then runs the existing base container or vehicle handler, so the action and the phrase are known only after that read.
test("delete: a Storage target is parsed, its selection rules are the others', and its action is left to the resolved target", () => {
  const one = ok({ mode: "delete", target: STORAGE, selection: { itemId: "9007199254740993", count: 3 } });
  assert.equal(one.targetType, "storage");
  assert.equal(one.storageId, "4242");
  assert.equal(one.selection, "one");
  assert.equal(one.itemId, "9007199254740993", "a wide id stays a string");
  assert.deepEqual(one.innerBody, { count: 3 });
  assert.equal(one.action, undefined, "which delete action it needs is decided by what the actor turns out to be");
  const several = ok({ mode: "delete", target: { ...STORAGE, expect: "placeable", expectName: " Ore  Locker " }, selection: { itemIds: [1, "2"] }, confirmation: "DELETE ITEMS" });
  assert.deepEqual(several.innerBody, { itemIds: [1, "2"], confirmation: "DELETE ITEMS" });
  assert.equal(several.expect, "placeable");
  assert.equal(several.expectName, " Ore  Locker ");
  assert.equal(ok({ mode: "delete", target: { type: "storage", storageId: 4242 }, selection: { all: true } }).storageId, "4242", "storageId is the older name for actorId");
  // The resolved target decides the plan, from the same table the other targets use.
  assert.deepEqual(deletePlan("baseContainer", "several"), { action: "bases:bulk-delete-items", phrase: "DELETE ITEMS", audit: "bases.container-items-delete" });
  assert.deepEqual(deletePlan("vehicle", "one"), { action: "vehicles:delete-item", phrase: "DELETE ITEM", audit: "vehicles.storage-item-delete" });
  assert.equal(deletePlan("storage", "one"), undefined, "a Storage target has no plan of its own");
  // Refusals.
  refused({ mode: "delete", target: { type: "storage" }, selection: { all: true } }, /target\.actorId/);
  refused({ mode: "delete", target: { ...STORAGE, actorId: 0 }, selection: { all: true } }, /target\.actorId/);
  refused({ mode: "delete", target: { ...STORAGE, storageId: 1 }, selection: { all: true } }, /same actor/);
  refused({ mode: "delete", target: { ...STORAGE, expect: "chest" }, selection: { all: true } }, /expect must be placeable or vehicle/);
  refused({ mode: "delete", target: { ...STORAGE, expectName: "" }, selection: { all: true } }, /expectName/);
  refused({ mode: "delete", target: { ...STORAGE, baseId: 12 }, selection: { all: true } }, /storage target takes only/);
  refused({ mode: "delete", target: STORAGE, selection: { itemIds: [] } }, /itemIds must be a list of 1-200/);
  refused({ mode: "delete", target: STORAGE, selection: { all: true, count: 2 } }, /count is for one item/);
});

test("delete: item ids are positive whole numbers the old routes could name, and a list is 1-200 of them", () => {
  for (const bad of [0, -1, 1.5, "0", "1.5", "abc", "", null, {}, [], ABOVE_BIGINT_MAX, "0123", Number.MAX_SAFE_INTEGER + 1, true]) {
    refused({ mode: "delete", target: BASE, selection: { itemId: bad } }, /itemId must be a positive whole number/);
  }
  assert.equal(ok({ mode: "delete", target: BASE, selection: { itemId: BIGINT_MAX } }).itemId, BIGINT_MAX);
  refused({ mode: "delete", target: BASE, selection: { itemIds: [] } }, /itemIds must be a list of 1-200/);
  refused({ mode: "delete", target: BASE, selection: { itemIds: "1,2" } }, /itemIds must be a list of 1-200/);
  refused({ mode: "delete", target: BASE, selection: { itemIds: Array.from({ length: 201 }, (_, i) => i + 1) } }, /itemIds must be a list of 1-200/);
  refused({ mode: "delete", target: BASE, selection: { itemIds: [1, "x"] } }, /every itemIds entry must be a positive whole number/);
  assert.equal(ok({ mode: "delete", target: BASE, selection: { itemIds: Array.from({ length: 200 }, (_, i) => i + 1) } }).innerBody.itemIds.length, 200);
  for (const bad of [0, -2, 1.5, "2", null, Number.MAX_SAFE_INTEGER + 1]) {
    refused({ mode: "delete", target: BASE, selection: { itemId: 1, count: bad } }, /count must be a positive whole number/);
  }
});

test("delete: targets are checked as strictly as the give modes check theirs", () => {
  refused({ mode: "delete", selection: { all: true } }, /target is required/);
  refused({ mode: "delete", target: { type: "vehicle" }, selection: { all: true } }, /target\.vehicleId must be a positive whole number/);
  refused({ mode: "delete", target: { type: "vehicle", vehicleId: "x" }, selection: { all: true } }, /target\.vehicleId/);
  refused({ mode: "delete", target: { ...BASE, baseId: 0 }, selection: { all: true } }, /target\.baseId/);
  refused({ mode: "delete", target: { ...BASE, containerId: "x" }, selection: { all: true } }, /target\.containerId/);
  refused({ mode: "delete", target: { type: "player", playerId: "" }, selection: { itemId: 1 } }, /target\.playerId/);
  refused({ mode: "delete", target: { type: "chest" }, selection: { all: true } }, /target\.type must be baseContainer, vehicle, storage or player/);
  // expect is for a Storage target, as for the give modes.
  refused({ mode: "delete", target: { ...BASE, expect: "vehicle" }, selection: { all: true } }, /expect and expectName are for a Storage target/);
});

test("delete takes selection, never items; the other modes take items, never selection; a vehicle target is for delete only", () => {
  refused({ mode: "delete", target: BASE, selection: { all: true }, items: [{ itemId: "ScrapMetal", quantity: 1 }] }, /delete takes selection, not items/);
  refused({ mode: "give", target: BASE, items: [{ itemId: "ScrapMetal", quantity: 1 }], selection: { all: true } }, /selection is for delete/);
  refused({ mode: "fill", target: BASE, items: [{ itemId: "ScrapMetal", quantity: 1 }], selection: { itemId: 1 } }, /selection is for delete/);
  refused({ mode: "add", target: BASE, items: [{ itemId: "ScrapMetal", quantity: 1 }], selection: { itemId: 1 } }, /selection is for delete/);
  refused({ mode: "give", target: VEHICLE, items: [{ itemId: "ScrapMetal", quantity: 1 }] }, /target\.type must be baseContainer, storage or player/);
  refused({ mode: "delete", target: BASE, selection: { all: true }, asList: true }, /asList and the history fields are for a player give/);
  refused({ mode: "delete", target: PLAYER, selection: { itemId: 1 }, historyScope: "admin-tools" }, /asList and the history fields are for a player give/);
  refused({ mode: "delete", target: PLAYER, selection: { itemId: 1 }, historyFriendly: "x" }, /asList and the history fields are for a player give/);
});

test("the modes are give, fill, add and delete, and the message says so", () => {
  refused({ mode: "steal", target: BASE, items: [{}] }, /mode must be give, fill, add or delete/);
  refused({ target: BASE, items: [{}] }, /mode must be give, fill, add or delete/);
});

test("a confirmation key inside the selection is not a phrase", () => {
  refused({ mode: "delete", target: BASE, selection: { all: true, confirmation: "DELETE ALL ITEMS" } }, /selection takes only/);
});

// The parser must refuse an id the handler would refuse, before the route spends a rate-limit tick or writes an audit row. A base
// container and a vehicle read item ids as bigint (as strings: an id past 2^53 must not round to a neighbour row); the player route
// reads it as a safe integer, so an id above 2^53 is refused for the player target here and kept for the other two.
test("delete: an item id above the safe integer range is refused for a player target, which cannot read it, and kept as a string for a base and a vehicle", () => {
  const big = ["9007199254740993", BIGINT_MAX, "9007199254740992"];
  for (const id of big) {
    refused({ mode: "delete", target: PLAYER, selection: { itemId: id } }, /itemId must be a positive whole number/);
    assert.equal(ok({ mode: "delete", target: BASE, selection: { itemId: id } }).itemId, id);
    assert.equal(ok({ mode: "delete", target: VEHICLE, selection: { itemId: id } }).itemId, id);
    assert.deepEqual(ok({ mode: "delete", target: BASE, selection: { itemIds: [id] } }).innerBody.itemIds, [id]);
    assert.deepEqual(ok({ mode: "delete", target: VEHICLE, selection: { itemIds: [id] } }).innerBody.itemIds, [id]);
  }
  assert.equal(ok({ mode: "delete", target: PLAYER, selection: { itemId: Number.MAX_SAFE_INTEGER } }).itemId, String(Number.MAX_SAFE_INTEGER));
});

// The delete action is decided by the same policy engine as every action, so a hand-written wildcard grants or denies it exactly as
// it reads. These pin it, so a change to the matcher cannot loosen a Deny unnoticed. The route itself needs two actions for a delete
// (its own, which is the way in for every mode, and this one), so a Deny of either turns a delete off.
test("delete: bases:* and * grant bases:unified-delete, a wildcard for the specific delete actions does not, and a wildcard Deny refuses it", () => {
  const session = { tier: "owner" };
  const withAllow = (...actions) => {
    const policies = structuredClone(DEFAULT_POLICIES);
    policies.owner.statements = [{ Effect: "Allow", Action: actions }];
    return policies;
  };
  const withDeny = (action) => {
    const policies = structuredClone(DEFAULT_POLICIES);
    policies.owner.statements = [{ Effect: "Allow", Action: ["*"] }, { Effect: "Deny", Action: [action] }];
    return policies;
  };
  const wildcards = ["bases:delete-item*", "bases:delete-*", "bases:bulk-delete-items", "bases:bulk-delete-*", "bases:delete*", "vehicles:delete-item", "players:delete-item"];
  assert.equal(evaluate(session, DELETE_ROUTE_ACTION, withAllow(...wildcards)), false, "the specific delete actions and their wildcards do not grant it");
  assert.equal(evaluate(session, "bases:delete-item", withAllow("bases:delete-*")), true, "the same wildcard does grant the action it names");
  for (const pattern of ["bases:*", "*", DELETE_ROUTE_ACTION, "bases:unified-*"]) {
    assert.equal(evaluate(session, DELETE_ROUTE_ACTION, withAllow(pattern)), true, `${pattern} grants it`);
    assert.equal(evaluate(session, DELETE_ROUTE_ACTION, withDeny(pattern)), false, `a Deny of ${pattern} refuses it`);
  }
  assert.equal(evaluate(session, GIVE_ROUTE_ACTION, withDeny(DELETE_ROUTE_ACTION)), true, "a Deny of the delete action leaves the route's own action alone");
  assert.equal(evaluate(session, DELETE_ROUTE_ACTION, withDeny(GIVE_ROUTE_ACTION)), true, "and a Deny of the route's own action is decided at the gate, not here");
  assert.equal(evaluate(session, DELETE_ROUTE_ACTION, withDeny("bases:delete-item")), true, "a Deny of a specific delete action is not a Deny of this one");
  assert.equal(evaluate(session, DELETE_ROUTE_ACTION, withDeny("bases:delete-*")), true, "bases:delete-* shares no prefix with bases:unified-delete");
  for (const pattern of ["bases:*", "*"]) assert.equal(evaluate(session, GIVE_ROUTE_ACTION, withDeny(pattern)), false, `a Deny of ${pattern} refuses the route's own action too`);
});
