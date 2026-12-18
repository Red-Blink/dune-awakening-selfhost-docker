import test from "node:test";
import assert from "node:assert/strict";
import { parseUnifiedGiveRequest } from "../src/giveRoute.js";

// The Console's web pages build these bodies (console/web/src/api/giveRoute.test.ts pins them on the wire). This file reads the same
// bodies with the route's parser, so a change to either side that the other does not follow fails here, on the API side: ids are
// the strings the pages hold, a delete's count is left out when there is none, a list is a list, a fill's phrase sits beside the item.
const BASE = { type: "baseContainer", baseId: "12", containerId: "345" };

const cases = [
  ["give a list to a base container", { mode: "give", target: BASE, items: [{ itemId: "AzuriteOre", quantity: 20 }, { itemName: "Plant Fiber", quantity: 5 }], confirmation: "GIVE ITEMS TO STORAGE" },
    { action: "bases:give-item", targetType: "baseContainer", innerBody: { items: [{ itemId: "AzuriteOre", quantity: 20 }, { itemName: "Plant Fiber", quantity: 5 }], confirmation: "GIVE ITEMS TO STORAGE" } }],
  ["fill a base container", { mode: "fill", target: BASE, items: [{ itemId: "AzuriteOre", quantity: 0 }], confirmation: "FILL ITEM TO STORAGE" },
    { action: "bases:fill-item", innerBody: { itemId: "AzuriteOre", quantity: 0, confirmation: "FILL ITEM TO STORAGE" } }],
  ["add to a base container", { mode: "add", target: BASE, items: [{ itemId: "Rifle", quantity: 1, quality: 3, augments: ["A", "B"], augmentQuality: 2 }], confirmation: "ADD ITEM TO CONTAINER" },
    { action: "bases:add-item", innerBody: { itemId: "Rifle", quantity: 1, quality: 3, augments: ["A", "B"], augmentQuality: 2, confirmation: "ADD ITEM TO CONTAINER" } }],
  ["delete one stack from a base container", { mode: "delete", target: BASE, selection: { itemId: "9001" }, confirmation: "DELETE ITEM" },
    { action: "bases:delete-item", selection: "one", itemId: "9001", innerBody: { confirmation: "DELETE ITEM" } }],
  ["delete part of a stack from a base container", { mode: "delete", target: BASE, selection: { itemId: "9001", count: 4 }, confirmation: "DELETE ITEM" },
    { action: "bases:delete-item", selection: "one", innerBody: { count: 4, confirmation: "DELETE ITEM" } }],
  ["delete a list from a base container", { mode: "delete", target: BASE, selection: { itemIds: ["9001", "9002"] }, confirmation: "DELETE ITEMS" },
    { action: "bases:bulk-delete-items", selection: "several", innerBody: { itemIds: ["9001", "9002"], confirmation: "DELETE ITEMS" } }],
  ["delete all from a base container", { mode: "delete", target: BASE, selection: { all: true }, confirmation: "DELETE ALL ITEMS" },
    { action: "bases:bulk-delete-items", selection: "all", innerBody: { confirmation: "DELETE ALL ITEMS" } }],
  ["delete one stack from a vehicle", { mode: "delete", target: { type: "vehicle", vehicleId: "2008" }, selection: { itemId: "501", count: 100 }, confirmation: "DELETE ITEM" },
    { action: "vehicles:delete-item", targetType: "vehicle", innerBody: { count: 100, confirmation: "DELETE ITEM" } }],
  ["delete a list from a vehicle", { mode: "delete", target: { type: "vehicle", vehicleId: "2008" }, selection: { itemIds: ["501", "503"] }, confirmation: "DELETE ITEMS" },
    { action: "vehicles:bulk-delete-items", selection: "several" }],
  ["delete all from a vehicle", { mode: "delete", target: { type: "vehicle", vehicleId: "2008" }, selection: { all: true }, confirmation: "DELETE ALL ITEMS" },
    { action: "vehicles:bulk-delete-items", selection: "all" }],
  ["give a list to a player, as the list route (asList), no history fields", { mode: "give", target: { type: "player", playerId: "71001" }, items: [{ itemId: "Stone", quantity: 3 }], asList: true },
    { action: "players:give-item", playerRoute: "give-items", innerBody: { items: [{ itemId: "Stone", quantity: 3 }] } }],
  ["give a list to a player with the Admin Tools history", { mode: "give", target: { type: "player", playerId: "71001" }, items: [{ itemId: "Stone", quantity: 3 }, { itemName: "Spice", quantity: 1 }], asList: true, historyScope: "admin-tools", historyFriendly: "Starter kit" },
    { action: "players:give-item", playerRoute: "give-items", innerBody: { items: [{ itemId: "Stone", quantity: 3 }, { itemName: "Spice", quantity: 1 }], historyScope: "admin-tools", historyFriendly: "Starter kit" } }],
  ["give one item by id to a player", { mode: "give", target: { type: "player", playerId: "71001" }, items: [{ itemId: "ProcessedIce", quantity: 50 }] },
    { action: "players:give-item", playerRoute: "give-item-id", innerBody: { itemId: "ProcessedIce", quantity: 50 } }],
  ["delete one item from a player", { mode: "delete", target: { type: "player", playerId: "71001" }, selection: { itemId: "9001" }, confirmation: "DELETE ITEM" },
    { action: "players:delete-item", targetType: "player", innerBody: { confirmation: "DELETE ITEM" } }],
  ["give one item to a Storage container", { mode: "give", target: { type: "storage", actorId: "678" }, items: [{ itemName: "Stone", quantity: 1 }], confirmation: "GIVE ITEM TO STORAGE" },
    { action: "storage:mutate", targetType: "storage", actorId: "678", innerBody: { itemName: "Stone", quantity: 1, confirmation: "GIVE ITEM TO STORAGE" } }]
];

for (const [label, body, expected] of cases) {
  test(`the pages' body is read by the route's parser: ${label}`, () => {
    const request = parseUnifiedGiveRequest(JSON.parse(JSON.stringify(body)));
    assert.equal(request.ok, true, JSON.stringify(request));
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(request[key], value, key);
  });
}

test("the pages send a whole-stack delete with no count key, and a body with a count of undefined would not reach the wire", () => {
  const withCount = JSON.stringify({ mode: "delete", target: BASE, selection: { itemId: "9001", count: undefined }, confirmation: "DELETE ITEM" });
  assert.equal(JSON.parse(withCount).selection.count, undefined);
  assert.equal("count" in JSON.parse(withCount).selection, false);
  assert.equal(parseUnifiedGiveRequest(JSON.parse(withCount)).ok, true);
});
