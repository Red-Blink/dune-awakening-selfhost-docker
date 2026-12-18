// POST /api/give: the one route to give, fill or add items to a base container, a Storage-tab container (a placeable chest or a
// vehicle) or, for give only, a player, and to delete item rows from a base container, a vehicle's cargo hold or a player. This module only reads and checks the request body and says which action the request
// needs; server.js runs it through the same write functions, phrase checks, rate limits and audit entries as the existing
// routes, so the write, the phrase and the audit entry are the existing route's own.
//
// One route with the target in the body; give takes a list, fill and add take one item; no dry run.
//
// A Storage target is an actor id, typed: "actorId" (the older "storageId" stays an alias). A bare number cannot be told from an
// inventory id by looking at it, so the write says what it resolved (kind, name, class), and the request may say what it
// expects: "expect" (placeable or vehicle) and "expectName" are checked against that, and a mismatch writes nothing.
//
// A player target is give only. The route picks the delivery path with the existing player routes' own rules (see server.js)
// and the answer says which one it used ("delivery"). The existing player routes ask for no confirmation phrase, so this one asks
// for none.
//
// Delete takes a selection instead of items: { itemId, count? }, { itemIds: [1-200] } or { all: true }, and a base container, a
// vehicle (the one target type only delete has: a vehicle's cargo hold has its own delete routes) or a player target. Each pair is
// one of the seven existing delete routes and runs that route's handler, so its phrase, pending-delete and backup checks, rate
// limit and audit entry are the existing route's own. A Storage target (an actor id) is read first: a chest at exactly one base becomes a base container and a vehicle a vehicle, and the matching handler runs.

// The gate action: the way in. A body-dependent route is gated on a fixed action first (handleApi cannot read the body), then on
// the action its mode and target need (requireAction in server.js), so a principal needs both: this action to reach the route and
// the specific action for what the request does. An explicit Deny of this action is a switch that turns the route off. The name
// shares no prefix with bases:give-item, bases:fill-item or bases:add-item, so a "bases:give-item*" style wildcard in a
// hand-written policy does not grant it by accident; the shipped owner and admin policies grant it through "*" and "bases:*".
export const GIVE_ROUTE_ACTION = "bases:unified-give";
// The delete mode's own action, beside the give one, so a policy can allow gives and refuse deletes. A delete needs three actions:
// the route's own (above, the way in for every mode), this one, and the specific action the pair needs. Holding this one alone
// grants nothing, and an explicit Deny of it refuses a delete only: the policy engine decides it as it decides every action.
// Decided from the body, so no route maps to it (actions.js lists it with the other content-conditional actions). The name shares
// no prefix with the specific delete actions, so a "bases:delete-item*" style wildcard in a hand-written policy does not grant it
// by accident; the shipped owner and admin policies grant it through "*" and "bases:*".
export const DELETE_ROUTE_ACTION = "bases:unified-delete";
export const GIVE_MAX_ITEMS = 50;
// The Give Multiple Items route takes 1-25 items; a player target keeps that limit.
export const PLAYER_GIVE_MAX_ITEMS = 25;
export const PLAYER_GIVE_ACTION = "players:give-item";
const STORAGE_KINDS = new Set(["placeable", "vehicle"]);
// The player routes took the id as the page held it and looked it up (an unknown id was a 404); this is no stricter: any
// 1-256 characters with a visible one and no control character. It is only looked up and sent URL-encoded, never put in a query.
const PLAYER_ID = /^(?=.*\S)[^\u0000-\u001f\u007f]{1,256}$/u;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/gu;

const POSITIVE_ID = /^[1-9][0-9]{0,15}$/;
const asId = (value) => {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? value : null;
  // A long digit string can name a number the engine cannot hold exactly (it would round to a neighbour id), so it is refused.
  if (typeof value === "string" && POSITIVE_ID.test(value)) return Number.isSafeInteger(Number(value)) ? Number(value) : null;
  return null;
};

const fail = (error) => ({ ok: false, error });

// An item id as the delete routes take it: a positive whole number up to the database's bigint, as a number the engine can hold
// exactly or as a digit string (an id past 2^53 cannot be a number). Returns the id as a string, or null.
const ITEM_ID = /^[1-9][0-9]{0,18}$/;
const BIGINT_MAX = 2n ** 63n - 1n; // the database's bigint maximum
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
// `wide` is for the targets whose handlers read the id as a bigint (a base container, a vehicle); the player handler reads it as a
// safe integer, so for it an id above 2^53 is refused here, before the route takes a rate-limit tick or writes an audit row.
const asItemId = (value, wide = true) => {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  if (typeof value === "string" && ITEM_ID.test(value) && BigInt(value) <= (wide ? BIGINT_MAX : MAX_SAFE)) return value;
  return null;
};
// The batch delete functions refuse more than 200 ids at once.
export const DELETE_MAX_ITEMS = 200;

// The existing routes' own gates, by mode and target.
const BASE_PLAN = {
  give: { action: "bases:give-item", phrase: "GIVE ITEMS TO STORAGE", audit: "bases.container-give-items" },
  fill: { action: "bases:fill-item", phrase: "FILL ITEM TO STORAGE", audit: "bases.container-fill-item" },
  add: { action: "bases:add-item", phrase: "ADD ITEM TO CONTAINER", audit: "bases.container-item-add" }
};
const STORAGE_PLAN = {
  give: { action: "storage:mutate", phrase: "GIVE ITEM TO STORAGE", audit: "storage.give-item" },
  fill: { action: "storage:mutate", phrase: "FILL ITEM TO STORAGE", audit: "storage.fill-item" }
};

// Delete: each target and selection pair, and the existing delete route it runs. The action is what the pair narrows to; the phrase
// and the audit name are that route's own. A pair with no existing route is not in the table and is refused before anything runs.
const DELETE_PLAN = {
  baseContainer: {
    one: { action: "bases:delete-item", phrase: "DELETE ITEM", audit: "bases.container-item-delete" },
    several: { action: "bases:bulk-delete-items", phrase: "DELETE ITEMS", audit: "bases.container-items-delete" },
    all: { action: "bases:bulk-delete-items", phrase: "DELETE ALL ITEMS", audit: "bases.container-all-items-delete" }
  },
  vehicle: {
    one: { action: "vehicles:delete-item", phrase: "DELETE ITEM", audit: "vehicles.storage-item-delete" },
    several: { action: "vehicles:bulk-delete-items", phrase: "DELETE ITEMS", audit: "vehicles.storage-items-delete" },
    all: { action: "vehicles:bulk-delete-items", phrase: "DELETE ALL ITEMS", audit: "vehicles.storage-all-items-delete" }
  },
  player: {
    one: { action: "players:delete-item", phrase: "DELETE ITEM", audit: "players.inventory-delete" }
  }
};
// The plan of a base container, vehicle or player target; a Storage target has none of its own: what it names is read from the
// database first, and the plan is the one of the base container or vehicle it turns out to be.
export const deletePlan = (targetType, kind) => DELETE_PLAN[targetType]?.[kind];

// The action the route's own gate asks for once the body is read. A Storage target for delete has none: it is authorized inside the
// read, once the kind of the actor is known (null says so). Every other request names its action, and one that does not is refused
// rather than let through, so a request that lost its action can never skip the check.
export function gateActionOf(request) {
  if (request.mode === "delete" && request.targetType === "storage") return null;
  if (!request.action) throw new Error("The request has no action to check, so it is refused.");
  return request.action;
}
const DELETE_SELECTION_KEYS = new Set(["itemId", "itemIds", "all", "count"]);
// Delete is destructive, so it fails closed: a key it does not know is refused, never ignored (a dry-run flag it does not offer, a
// misspelt safety flag). The existing delete routes have no dry run, so none is offered here either.
const DELETE_BODY_KEYS = new Set(["mode", "target", "selection", "confirmation"]);
const DELETE_TARGET_KEYS = {
  baseContainer: new Set(["type", "baseId", "containerId"]),
  vehicle: new Set(["type", "vehicleId"]),
  player: new Set(["type", "playerId"]),
  storage: new Set(["type", "actorId", "storageId", "expect", "expectName"])
};

function parseDeleteSelection(selection, targetType) {
  const wide = targetType !== "player";
  if (!selection || typeof selection !== "object" || Array.isArray(selection)) return fail("selection is required: { itemId }, { itemIds: [...] } or { all: true }.");
  if (Object.keys(selection).some((key) => !DELETE_SELECTION_KEYS.has(key))) return fail("selection takes only itemId, itemIds, all and count.");
  const given = ["itemId", "itemIds", "all"].filter((key) => selection[key] !== undefined);
  if (given.length !== 1) return fail("selection takes exactly one of itemId, itemIds or all.");
  const kind = given[0] === "itemId" ? "one" : given[0] === "itemIds" ? "several" : "all";
  if (selection.count !== undefined && kind !== "one") return fail("count is for one item (itemId).");
  if (targetType === "player" && kind !== "one") return fail("A player target deletes one item at a time: selection is { itemId }.");
  if (selection.count !== undefined && targetType === "player") return fail("count is for a base container or a vehicle.");
  if (kind === "one") {
    const itemId = asItemId(selection.itemId, wide);
    if (itemId === null) return fail("selection.itemId must be a positive whole number.");
    if (selection.count !== undefined && !(Number.isSafeInteger(selection.count) && selection.count > 0)) return fail("selection.count must be a positive whole number.");
    return { ok: true, kind, itemId, count: selection.count };
  }
  if (kind === "several") {
    const list = selection.itemIds;
    if (!Array.isArray(list) || list.length < 1 || list.length > DELETE_MAX_ITEMS) return fail(`selection.itemIds must be a list of 1-${DELETE_MAX_ITEMS} item ids.`);
    if (list.some((id) => asItemId(id, wide) === null)) return fail("every itemIds entry must be a positive whole number.");
    return { ok: true, kind, itemIds: list };
  }
  if (selection.all !== true) return fail("selection.all must be true.");
  return { ok: true, kind };
}

function parseDeleteRequest(body) {
  const { target, selection } = body;
  if (body.items !== undefined) return fail("delete takes selection, not items.");
  if (body.asList !== undefined || body.historyScope !== undefined || body.historyFriendly !== undefined) return fail("asList and the history fields are for a player give.");
  if (!target || typeof target !== "object" || Array.isArray(target)) return fail("target is required: { type, ... }.");
  const type = target.type;
  if (type !== "baseContainer" && type !== "vehicle" && type !== "storage" && type !== "player") return fail("target.type must be baseContainer, vehicle, storage or player.");
  if (type !== "storage" && (target.expect !== undefined || target.expectName !== undefined)) return fail("expect and expectName are for a Storage target.");
  const strayKey = Object.keys(body).find((key) => !DELETE_BODY_KEYS.has(key));
  if (strayKey !== undefined) return fail(`delete takes only mode, target, selection and confirmation, not ${JSON.stringify(strayKey)}; it has no dry run.`);
  const strayTargetKey = Object.keys(target).find((key) => !DELETE_TARGET_KEYS[type].has(key));
  if (strayTargetKey !== undefined) return fail(`a ${type} target takes only ${[...DELETE_TARGET_KEYS[type]].join(", ")}, not ${JSON.stringify(strayTargetKey)}.`);

  let ids;
  if (type === "baseContainer") {
    const baseId = asId(target.baseId);
    const placeableId = asId(target.containerId);
    if (baseId === null) return fail("target.baseId must be a positive whole number.");
    if (placeableId === null) return fail("target.containerId must be a positive whole number.");
    ids = { baseId, placeableId };
  } else if (type === "vehicle") {
    const vehicleId = asId(target.vehicleId);
    if (vehicleId === null) return fail("target.vehicleId must be a positive whole number.");
    ids = { vehicleId };
  } else if (type === "storage") {
    const storage = parseStorageTarget(target);
    if (!storage.ok) return storage;
    ids = storage.ids;
  } else {
    const playerId = playerIdOf(target);
    if (playerId === null) return fail(PLAYER_ID_MESSAGE);
    ids = { playerId };
  }

  const picked = parseDeleteSelection(selection, type);
  if (!picked.ok) return picked;
  const plan = deletePlan(type, picked.kind);
  const confirmation = body.confirmation === undefined ? {} : { confirmation: body.confirmation };
  // The body the existing route would have read: its own keys, and the request's own phrase.
  let innerBody;
  if (picked.kind === "several") innerBody = { itemIds: picked.itemIds, ...confirmation };
  else if (picked.kind === "one" && picked.count !== undefined) innerBody = { count: picked.count, ...confirmation };
  else innerBody = { ...confirmation };
  return { ok: true, mode: "delete", targetType: type, ...ids, selection: picked.kind, itemId: picked.itemId, innerBody, ...plan };
}

// A player target: give only, one to 25 items, and the route the player routes would have taken for this shape of request:
// a list goes through Give Multiple Items; one item goes through Give Item (by name) or Give Item by id.
// The Admin Tools page records its give in the admin history: the list route reads historyScope (only "admin-tools" does anything)
// and historyFriendly (the label) from its body. They are carried on to it, and a request that names a scope always runs as a list
// (of one if need be), because only the list route records the history. A label alone, with one item, has nothing to label (the
// single routes record no admin history) and is dropped.
const HISTORY_SCOPE = "admin-tools";
const HISTORY_FRIENDLY_MAX = 80;
function parseHistoryFields(body) {
  const { historyScope, historyFriendly } = body;
  if (historyScope !== undefined && historyScope !== HISTORY_SCOPE) return fail(`historyScope must be ${HISTORY_SCOPE}.`);
  // Control characters are cut (a label goes into the admin history file and the log), then the label must still be 1-80 characters.
  const label = typeof historyFriendly === "string" ? historyFriendly.replace(CONTROL_CHARACTERS, " ").replace(/\s+/g, " ").trim() : historyFriendly;
  if (historyFriendly !== undefined && (typeof label !== "string" || label === "" || label.length > HISTORY_FRIENDLY_MAX)) {
    return fail(`historyFriendly must be a label of 1-${HISTORY_FRIENDLY_MAX} characters.`);
  }
  const fields = {};
  if (historyScope !== undefined) fields.historyScope = historyScope;
  if (historyFriendly !== undefined) fields.historyFriendly = label;
  return { ok: true, fields };
}

// A Storage target is an actor id, typed (actorId, or the older name storageId for the same thing), with an optional expectation.
function parseStorageTarget(target) {
  // actorId is the typed name; storageId is the older name for the same thing. Both may be sent if they agree.
  const named = [["actorId", target.actorId], ["storageId", target.storageId]].filter(([, value]) => value !== undefined);
  if (named.length === 0) return fail("target.actorId (the older name storageId also works) must be a positive whole number.");
  const parsed = named.map(([name, value]) => [name, asId(value)]);
  const bad = parsed.find(([, value]) => value === null);
  if (bad) return fail(`target.${bad[0]} must be a positive whole number.`);
  if (new Set(parsed.map(([, value]) => value)).size > 1) return fail("target.actorId and target.storageId must be the same actor.");
  const actorId = String(parsed[0][1]);
  if (target.expect !== undefined && !STORAGE_KINDS.has(target.expect)) return fail("target.expect must be placeable or vehicle.");
  if (target.expectName !== undefined && (typeof target.expectName !== "string" || target.expectName.trim() === "" || target.expectName.length > 200)) return fail("target.expectName must be a name of 1-200 characters.");
  return { ok: true, ids: { storageId: actorId, actorId, expect: target.expect, expectName: target.expectName } };
}

// The player id as a string, or null: any 1-256 characters with a visible one and no control character (see PLAYER_ID).
const playerIdOf = (target) => {
  const rawId = typeof target.playerId === "number" ? (Number.isSafeInteger(target.playerId) && target.playerId > 0 ? String(target.playerId) : null) : target.playerId;
  return typeof rawId === "string" && PLAYER_ID.test(rawId) ? rawId : null;
};
const PLAYER_ID_MESSAGE = "target.playerId must be the player's id (1 to 256 characters, no control characters).";

function parsePlayerRequest(mode, target, items, body = {}) {
  if (mode !== "give") return fail("A player target takes give only; fill and add are for containers.");
  const rawId = playerIdOf(target);
  if (rawId === null) return fail(PLAYER_ID_MESSAGE);
  if (!Array.isArray(items) || items.length < 1) return fail("items must be a list with at least one item.");
  if (items.some((item) => !item || typeof item !== "object" || Array.isArray(item))) return fail("each item must be an object.");
  if (items.length > PLAYER_GIVE_MAX_ITEMS) return fail(`Give to a player takes 1-${PLAYER_GIVE_MAX_ITEMS} items.`);
  // The request's own phrase rules: none. A "confirmation" key inside an item is dropped so it can never travel on.
  const cleaned = items.map(({ confirmation: _confirmation, ...item }) => item);
  const history = parseHistoryFields(body);
  if (!history.ok) return history;
  // asList: a caller that sends one item but wants the list route's rules and answer (a list of one entry) asks for them with
  // asList. Without it, one item is a single give (queued or by id), as it always was.
  if (body.asList !== undefined && typeof body.asList !== "boolean") return fail("asList must be true or false.");
  const asList = cleaned.length > 1 || body.asList === true || history.fields.historyScope !== undefined;
  const playerRoute = asList ? "give-items" : (cleaned[0].itemId ? "give-item-id" : "give-item");
  const innerBody = asList ? { items: cleaned, ...history.fields } : cleaned[0];
  return { ok: true, mode: "give", targetType: "player", playerId: rawId, items: cleaned, playerRoute, innerBody, action: PLAYER_GIVE_ACTION, phrase: null, audit: `players.${playerRoute}` };
}

export function parseUnifiedGiveRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("The request body must be a JSON object.");
  const { mode, target, items } = body;
  if (mode !== "give" && mode !== "fill" && mode !== "add" && mode !== "delete") return fail("mode must be give, fill, add or delete.");
  if (mode === "delete") return parseDeleteRequest(body);
  if (body.selection !== undefined) return fail("selection is for delete.");
  if (!target || typeof target !== "object" || Array.isArray(target)) return fail("target is required: { type, ... }.");
  if (target.type !== "baseContainer" && target.type !== "storage" && target.type !== "player") return fail("target.type must be baseContainer, storage or player.");
  if (target.type !== "storage" && (target.expect !== undefined || target.expectName !== undefined)) return fail("expect and expectName are for a Storage target.");
  if (target.type !== "player" && (body.historyScope !== undefined || body.historyFriendly !== undefined)) return fail("historyScope and historyFriendly are for a player target.");
  if (target.type !== "player" && body.asList !== undefined) return fail("asList is for a player target.");
  if (target.type === "player") return parsePlayerRequest(mode, target, items, body);

  let ids;
  if (target.type === "baseContainer") {
    const baseId = asId(target.baseId);
    const placeableId = asId(target.containerId);
    if (baseId === null) return fail("target.baseId must be a positive whole number.");
    if (placeableId === null) return fail("target.containerId must be a positive whole number.");
    ids = { baseId, placeableId };
  } else {
    if (mode === "add") return fail("add is for base containers; a Storage target takes give and fill.");
    const storage = parseStorageTarget(target);
    if (!storage.ok) return storage;
    ids = storage.ids;
  }

  if (!Array.isArray(items) || items.length < 1) return fail("items must be a list with at least one item.");
  if (items.some((item) => !item || typeof item !== "object" || Array.isArray(item))) return fail("each item must be an object.");
  if (mode === "give" && target.type === "baseContainer" && items.length > GIVE_MAX_ITEMS) return fail(`Give takes 1-${GIVE_MAX_ITEMS} items.`);
  if (mode === "give" && target.type === "storage" && items.length !== 1) return fail("Storage give takes one item per call in this version.");
  if (mode !== "give" && items.length !== 1) return fail(`${mode} takes exactly one item.`);

  const plan = (target.type === "baseContainer" ? BASE_PLAN : STORAGE_PLAN)[mode];
  const confirmation = body.confirmation === undefined ? {} : { confirmation: body.confirmation };
  // The inner body is what the matching existing route would have read: a batch for a base container give, one item otherwise.
  // The phrase is the request's own: a "confirmation" key inside an item is dropped, so it can never stand in for it.
  const withoutConfirmation = items.map(({ confirmation: _itemConfirmation, ...item }) => item);
  const innerBody = mode === "give" && target.type === "baseContainer"
    ? { items: withoutConfirmation, ...confirmation }
    : { ...withoutConfirmation[0], ...confirmation };
  return { ok: true, mode, targetType: target.type, ...ids, items, innerBody, ...plan };
}
