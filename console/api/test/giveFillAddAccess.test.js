import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { actionForRoute } from "../src/actions.js";
import { DEFAULT_POLICIES, allKnownActions, evaluate } from "../src/policy.js";
import { keyAllows } from "../src/apiKeys.js";

// What each existing Give, Fill and Add route needs, pinned so that moving the three behind one shared implementation
// cannot change who may call them. Every case here passes on the code as it stands and must keep passing: each existing
// route resolves to the action it always did (no new action, no extra gate in front of it), every principal that could
// use a route before still can, and every principal that could not still cannot.
const BASE = "/api/bases/12858/containers/42";
const ROUTES = [
  // [label, method, path, action]
  ["base container Add", "POST", `${BASE}/items`, "bases:add-item"],
  ["base container Give", "POST", `${BASE}/give-item`, "bases:give-item"],
  ["base container Give several", "POST", `${BASE}/give-items`, "bases:give-item"],
  ["base container Fill", "POST", `${BASE}/fill-item`, "bases:fill-item"],
  ["Storage Give (placeable container or vehicle cargo hold)", "POST", "/api/storage/9500/give-item", "storage:mutate"],
  ["player Give by name", "POST", "/api/players/777/give-item", "players:give-item"],
  ["player Give by item id", "POST", "/api/players/777/give-item-id", "players:give-item"],
  ["player Give several", "POST", "/api/players/777/give-items", "players:give-item"]
];

test("each existing Give, Fill and Add route resolves to the action it always has", () => {
  for (const [label, method, path, action] of ROUTES) {
    assert.equal(actionForRoute(path, method), action, label);
  }
});

test("the shared implementation adds no action and no route", () => {
  const known = allKnownActions();
  assert.deepEqual([...known].filter((action) => /unified/.test(action)), [], "no unified-* action exists");
  // The actions that let a principal put an item somewhere are exactly these; sharing the code adds none.
  assert.deepEqual(
    [...known].filter((action) => /^(bases|storage|players):(add-item|give-item|fill-item|mutate)/.test(action)).sort(),
    ["bases:add-item", "bases:fill-item", "bases:give-item", "players:give-item", "storage:mutate"]
  );
  // There is no Storage Fill route and no /api/give route on main; sharing the logic does not add either.
  assert.equal(readFileSync(new URL("../src/server.js", import.meta.url), "utf8").includes("storageFillItemRoute"), false, "no Storage fill-item route");
  assert.equal(readFileSync(new URL("../src/server.js", import.meta.url), "utf8").includes('path === "/api/give"'), false, "no /api/give route");
});

// ---- Console roles (policies): who passes each route's action ----
const only = (...actions) => ({
  version: 1,
  tier: "moderator",
  statements: [{ Effect: "Allow", Action: actions }]
});
const withDeny = (allow, deny) => ({
  version: 1,
  tier: "moderator",
  statements: [{ Effect: "Allow", Action: allow }, { Effect: "Deny", Action: deny }]
});

// [principal, policy, ids of the routes (by action) that principal may call]
const ROLES = [
  ["owner (shipped)", DEFAULT_POLICIES.owner, ["bases:add-item", "bases:give-item", "bases:fill-item", "storage:mutate", "players:give-item"]],
  ["admin (shipped)", DEFAULT_POLICIES.admin, ["bases:add-item", "bases:give-item", "bases:fill-item", "storage:mutate", "players:give-item"]],
  ["moderator (shipped)", DEFAULT_POLICIES.moderator, []],
  ["player (shipped)", DEFAULT_POLICIES.player, []],
  ["observer (shipped)", DEFAULT_POLICIES.observer, []],
  ["custom: storage:mutate only", only("storage:mutate"), ["storage:mutate"]],
  ["custom: players:give-item only", only("players:give-item"), ["players:give-item"]],
  ["custom: bases:give-item only", only("bases:give-item"), ["bases:give-item"]],
  ["custom: bases:fill-item only", only("bases:fill-item"), ["bases:fill-item"]],
  ["custom: bases:add-item only", only("bases:add-item"), ["bases:add-item"]],
  ["custom: bases:mutate only (never covered item creation)", only("bases:mutate"), []],
  ["custom: storage:read and bases:read", only("storage:read", "bases:read", "players:read"), []],
  ["custom: storage:* (namespace wildcard)", only("storage:*"), ["storage:mutate"]],
  ["custom: bases:* (namespace wildcard)", only("bases:*"), ["bases:add-item", "bases:give-item", "bases:fill-item"]],
  ["custom: bases:give-item* (prefix wildcard)", only("bases:give-item*"), ["bases:give-item"]],
  ["custom: bases:* with Deny bases:fill-item", withDeny(["bases:*"], ["bases:fill-item"]), ["bases:add-item", "bases:give-item"]],
  ["custom: storage:* with Deny storage:mutate", withDeny(["storage:*"], ["storage:mutate"]), []],
  ["custom: * with Deny players:give-item", withDeny(["*"], ["players:give-item"]), ["bases:add-item", "bases:give-item", "bases:fill-item", "storage:mutate"]]
];
const ITEM_ACTIONS = ["bases:add-item", "bases:give-item", "bases:fill-item", "storage:mutate", "players:give-item"];

test("every role keeps exactly the Give, Fill and Add access it had", () => {
  for (const [name, policy, allowed] of ROLES) {
    const policies = { [policy.tier]: policy };
    const session = { tier: policy.tier };
    for (const action of ITEM_ACTIONS) {
      assert.equal(evaluate(session, action, policies), allowed.includes(action), `${name}: ${action}`);
    }
    // Each route's own resolved action is the one decided on: the route-level answer follows from the action.
    for (const [label, method, path, action] of ROUTES) {
      assert.equal(evaluate(session, actionForRoute(path, method), policies), allowed.includes(action), `${name}: ${label}`);
    }
  }
});

// ---- Scoped API keys: who passes each route's action ----
const KEYS = [
  ["key: bases write", { bases: "write" }, ["bases:add-item", "bases:give-item", "bases:fill-item"]],
  ["key: bases read", { bases: "read" }, []],
  ["key: storage write", { storage: "write" }, ["storage:mutate"]],
  ["key: storage read", { storage: "read" }, []],
  ["key: players write", { players: "write" }, ["players:give-item"]],
  ["key: players read", { players: "read" }, []],
  ["key: vehicles write", { vehicles: "write" }, []],
  ["key: bases write and storage write", { bases: "write", storage: "write" }, ["bases:add-item", "bases:give-item", "bases:fill-item", "storage:mutate"]],
  ["key: named actions bases:give-item", { bases: ["bases:give-item"] }, ["bases:give-item"]],
  ["key: named actions storage:mutate", { storage: ["storage:mutate"] }, ["storage:mutate"]],
  ["key: named actions players:give-item", { players: ["players:give-item"] }, ["players:give-item"]],
  ["key: named actions bases:read only", { bases: ["bases:read"] }, []],
  ["key: no scopes", {}, []]
];

test("every scoped API key keeps exactly the Give, Fill and Add access it had", () => {
  for (const [name, scopes, allowed] of KEYS) {
    const key = { scopes };
    for (const action of ITEM_ACTIONS) {
      assert.equal(keyAllows(key, action), allowed.includes(action), `${name}: ${action}`);
    }
    for (const [label, method, path, action] of ROUTES) {
      assert.equal(keyAllows(key, actionForRoute(path, method)), allowed.includes(action), `${name}: ${label}`);
    }
  }
});

// ---- The handlers: no extra gate, same confirmation phrase, same audit name ----
const SERVER = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
function handlerSource(name) {
  const start = SERVER.indexOf(`async function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = SERVER.slice(start + 1).search(/\n(async )?function /);
  return SERVER.slice(start, next < 0 ? undefined : start + 1 + next);
}

const HANDLERS = [
  ["baseContainerItemAddRoute", "bases.container-item-add", "ADD ITEM TO CONTAINER"],
  ["baseContainerGiveItemRoute", "bases.container-give-item", "GIVE ITEM TO STORAGE"],
  ["baseContainerGiveItemsRoute", "bases.container-give-items", "GIVE ITEMS TO STORAGE"],
  ["baseContainerFillItemRoute", "bases.container-fill-item", "FILL ITEM TO STORAGE"],
  ["storageGiveItemRoute", "storage.give-item", "GIVE ITEM TO STORAGE"]
];

test("each existing handler keeps its audit name and confirmation phrase and adds no gate of its own", () => {
  for (const [name, audit, phrase] of HANDLERS) {
    const source = handlerSource(name);
    assert.ok(source.includes(`directDbMutation(req, res, "${audit}", "${phrase}"`), `${name}: ${audit} / ${phrase}`);
    assert.equal(/requireAction\(/.test(source), false, `${name} asks for no action of its own; the route's action is decided at the gate`);
  }
});

test("the existing routes are still dispatched to their own handlers by method and path", () => {
  const lines = [
    ['/^\\/api\\/bases\\/[^/]+\\/containers\\/[^/]+\\/items$/) && req.method === "POST") return baseContainerItemAddRoute(req, res, path);'],
    ['/^\\/api\\/bases\\/[^/]+\\/containers\\/[^/]+\\/give-item$/) && req.method === "POST") return baseContainerGiveItemRoute(req, res, path);'],
    ['/^\\/api\\/bases\\/[^/]+\\/containers\\/[^/]+\\/give-items$/) && req.method === "POST") return baseContainerGiveItemsRoute(req, res, path);'],
    ['/^\\/api\\/bases\\/[^/]+\\/containers\\/[^/]+\\/fill-item$/) && req.method === "POST") return baseContainerFillItemRoute(req, res, path);'],
    ['/^\\/api\\/storage\\/[^/]+\\/give-item$/) && req.method === "POST") return storageGiveItemRoute(req, res, path);'],
    ['/^\\/api\\/players\\/[^/]+\\/give-item$/) && req.method === "POST") return giveSingleItemRoute(req, res, path, "adminGiveItem");'],
    ['/^\\/api\\/players\\/[^/]+\\/give-items$/) && req.method === "POST") return giveItemsRoute(req, res, path);'],
    ['/^\\/api\\/players\\/[^/]+\\/give-item-id$/) && req.method === "POST") return giveSingleItemRoute(req, res, path, "adminGiveItemId");']
  ];
  for (const [line] of lines) assert.ok(SERVER.includes(line), line);
});
