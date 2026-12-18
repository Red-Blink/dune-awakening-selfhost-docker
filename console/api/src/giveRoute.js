// POST /api/give: the one route to give, fill or add items to a base container, a Storage-tab container (a placeable chest or a
// vehicle) or, for give only, a player. This module only reads and checks the request body and says which action the request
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

// The gate action. A body-dependent route is gated on a fixed action first (handleApi cannot read the body), then on the
// action its mode and target need (requireAction in server.js), so this route can only narrow access. The name shares no
// prefix with bases:give-item, bases:fill-item or bases:add-item, so a "bases:give-item*" style wildcard in a hand-written
// policy does not grant it by accident; the shipped owner and admin policies grant it through "*" and "bases:*".
export const GIVE_ROUTE_ACTION = "bases:unified-give";
// The route's gate lets a principal in with its own action OR with any of the specific actions a mode can narrow to, and the
// specific action is still required afterwards (requireAction). A policy saved before the route existed lists those actions
// one by one and must keep working with the pages and scripts that call the route. An explicit Deny of the route's own action
// still refuses. players:give-item is a player target's action (PLAYER_GIVE_ACTION below).
export const GIVE_ROUTE_ALTERNATIVE_ACTIONS = Object.freeze(["bases:give-item", "bases:fill-item", "bases:add-item", "storage:mutate", "players:give-item"]);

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
  // asList: a page that sends one item but reads the list route's answer (Give Multiple Items with a single entry) asks for the
  // list route's rules and answer. Without it, one item is a single give (queued or by id), as it always was.
  if (body.asList !== undefined && typeof body.asList !== "boolean") return fail("asList must be true or false.");
  const asList = cleaned.length > 1 || body.asList === true || history.fields.historyScope !== undefined;
  const playerRoute = asList ? "give-items" : (cleaned[0].itemId ? "give-item-id" : "give-item");
  const innerBody = asList ? { items: cleaned, ...history.fields } : cleaned[0];
  return { ok: true, mode: "give", targetType: "player", playerId: rawId, items: cleaned, playerRoute, innerBody, action: PLAYER_GIVE_ACTION, phrase: null, audit: `players.${playerRoute}` };
}

export function parseUnifiedGiveRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("The request body must be a JSON object.");
  const { mode, target, items } = body;
  if (mode !== "give" && mode !== "fill" && mode !== "add") return fail("mode must be give, fill or add.");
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
  const { confirmation: _itemConfirmation, ...singleItem } = items[0];
  const innerBody = mode === "give" && target.type === "baseContainer"
    ? { items, ...confirmation }
    : { ...singleItem, ...confirmation };
  return { ok: true, mode, targetType: target.type, ...ids, items, innerBody, ...plan };
}
