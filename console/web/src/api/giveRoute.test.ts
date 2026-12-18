import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, post } from "./client";
import { basesApi } from "./bases";
import { playersApi } from "./players";
import { vehiclesApi } from "./vehicles";
import { worldDataApi } from "./worldData";

// The pages move their give, fill, add and delete calls onto POST /api/give. Every function keeps its name and arguments, so these
// tests pin what each one now puts on the wire: one body for the one route, in the shape the route's parser reads. The single-item
// base container give keeps its own route (it clamps to what fits; the unified give is all or nothing).
vi.mock("./client", () => ({ api: vi.fn(), post: vi.fn() }));

// What goes on the wire is JSON: an undefined key is not sent, so compare after the same round trip.
const sent = (call = 0) => {
  const [path, body] = vi.mocked(post).mock.calls[call];
  return { path, body: JSON.parse(JSON.stringify(body)) as Record<string, unknown> };
};

const BASE = { type: "baseContainer", baseId: "12", containerId: "345" };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("base container give, fill and add", () => {
  it("gives a list with one body to /api/give", () => {
    basesApi.giveContainerItems("12", "345", [{ itemId: "AzuriteOre", quantity: 20 }, { itemName: "Plant Fiber", quantity: 5 }], "GIVE ITEMS TO STORAGE");
    expect(sent()).toEqual({
      path: "/api/give",
      body: {
        mode: "give",
        target: BASE,
        items: [{ itemId: "AzuriteOre", quantity: 20 }, { itemName: "Plant Fiber", quantity: 5 }],
        confirmation: "GIVE ITEMS TO STORAGE"
      }
    });
    expect(api).not.toHaveBeenCalled();
  });

  it("fills one item, with the phrase beside the items and not inside the item", () => {
    basesApi.fillContainerItem("12", "345", { itemId: "AzuriteOre", quantity: 0, confirmation: "FILL ITEM TO STORAGE" });
    expect(sent().body).toEqual({ mode: "fill", target: BASE, items: [{ itemId: "AzuriteOre", quantity: 0 }], confirmation: "FILL ITEM TO STORAGE" });
    expect(sent().path).toBe("/api/give");
  });

  it("adds one item with its quality and augments", () => {
    basesApi.addContainerItem("12", "345", { itemId: "Rifle", quantity: 1, quality: 3, augments: ["A", "B"], augmentQuality: 2 }, "ADD ITEM TO CONTAINER");
    expect(sent().body).toEqual({
      mode: "add",
      target: BASE,
      items: [{ itemId: "Rifle", quantity: 1, quality: 3, augments: ["A", "B"], augmentQuality: 2 }],
      confirmation: "ADD ITEM TO CONTAINER"
    });
  });

  it("keeps the single give on its own route: it clamps to what fits, which the unified give does not", () => {
    basesApi.giveContainerItem("12", "345", { itemId: "AzuriteOre", quantity: 500, confirmation: "GIVE ITEM TO STORAGE" });
    expect(post).not.toHaveBeenCalled();
    expect(api).toHaveBeenCalledWith("/api/bases/12/containers/345/give-item", { method: "POST", body: JSON.stringify({ itemId: "AzuriteOre", quantity: 500, confirmation: "GIVE ITEM TO STORAGE" }) });
  });
});

describe("base container delete", () => {
  it("deletes one stack without a count key when none is given", () => {
    basesApi.deleteContainerItem("12", "345", "9001", "DELETE ITEM");
    const { path, body } = sent();
    expect(path).toBe("/api/give");
    expect(body).toEqual({ mode: "delete", target: BASE, selection: { itemId: "9001" }, confirmation: "DELETE ITEM" });
    expect("count" in (body.selection as object)).toBe(false);
    expect(api).not.toHaveBeenCalled();
  });

  it("sends the count of a partial delete", () => {
    basesApi.deleteContainerItem("12", "345", "9001", "DELETE ITEM", 4);
    expect(sent().body).toEqual({ mode: "delete", target: BASE, selection: { itemId: "9001", count: 4 }, confirmation: "DELETE ITEM" });
  });

  it("deletes a list, and deletes all", () => {
    basesApi.deleteContainerItems("12", "345", ["9001", "9002"], "DELETE ITEMS");
    expect(sent(0).body).toEqual({ mode: "delete", target: BASE, selection: { itemIds: ["9001", "9002"] }, confirmation: "DELETE ITEMS" });
    basesApi.deleteAllContainerItems("12", "345", "DELETE ALL ITEMS");
    expect(sent(1).body).toEqual({ mode: "delete", target: BASE, selection: { all: true }, confirmation: "DELETE ALL ITEMS" });
  });
});

describe("vehicle cargo hold delete", () => {
  const VEHICLE = { type: "vehicle", vehicleId: "2008" };

  it("deletes one stack, with and without a count", () => {
    vehiclesApi.deleteStorageItem("2008", "501", "DELETE ITEM");
    expect(sent(0).body).toEqual({ mode: "delete", target: VEHICLE, selection: { itemId: "501" }, confirmation: "DELETE ITEM" });
    expect("count" in (sent(0).body.selection as object)).toBe(false);
    vehiclesApi.deleteStorageItem("2008", "501", "DELETE ITEM", 100);
    expect(sent(1).body).toEqual({ mode: "delete", target: VEHICLE, selection: { itemId: "501", count: 100 }, confirmation: "DELETE ITEM" });
    expect(sent(0).path).toBe("/api/give");
  });

  it("deletes a list, and deletes all", () => {
    vehiclesApi.deleteStorageItems("2008", ["501", "503"], "DELETE ITEMS");
    expect(sent(0).body).toEqual({ mode: "delete", target: VEHICLE, selection: { itemIds: ["501", "503"] }, confirmation: "DELETE ITEMS" });
    vehiclesApi.deleteAllStorageItems("2008", "DELETE ALL ITEMS");
    expect(sent(1).body).toEqual({ mode: "delete", target: VEHICLE, selection: { all: true }, confirmation: "DELETE ALL ITEMS" });
  });
});

describe("player give and delete", () => {
  const PLAYER = { type: "player", playerId: "71001" };

  it("gives a list through the list rules, so the answer keeps its shape (asList), with no history fields unless asked", () => {
    playersApi.giveItems("71001", [{ itemId: "Stone", quantity: 3 }]);
    expect(sent().body).toEqual({ mode: "give", target: PLAYER, items: [{ itemId: "Stone", quantity: 3 }], asList: true });
    expect(sent().path).toBe("/api/give");
  });

  it("carries the Admin Tools history scope and label", () => {
    playersApi.giveItems("71001", [{ itemId: "Stone", quantity: 3 }, { itemName: "Spice", quantity: 1 }], { historyScope: "admin-tools", historyFriendly: "Starter kit" });
    expect(sent().body).toEqual({
      mode: "give",
      target: PLAYER,
      items: [{ itemId: "Stone", quantity: 3 }, { itemName: "Spice", quantity: 1 }],
      asList: true,
      historyScope: "admin-tools",
      historyFriendly: "Starter kit"
    });
  });

  it("gives one item by id as a single give (no asList), as the id route did", () => {
    playersApi.giveItemId("71001", { itemId: "ProcessedIce", quantity: 50 });
    expect(sent().body).toEqual({ mode: "give", target: PLAYER, items: [{ itemId: "ProcessedIce", quantity: 50 }] });
  });

  it("deletes one inventory item", () => {
    playersApi.deleteInventoryItem("71001", "9001", "DELETE ITEM");
    expect(sent().body).toEqual({ mode: "delete", target: PLAYER, selection: { itemId: "9001" }, confirmation: "DELETE ITEM" });
    expect(sent().path).toBe("/api/give");
    expect(api).not.toHaveBeenCalled();
  });
});

describe("Storage tab give", () => {
  it("gives one item to a Storage container by its actor id", () => {
    worldDataApi.storageGiveItem("678", { itemName: "Stone", quantity: 1, confirmation: "GIVE ITEM TO STORAGE" });
    expect(sent()).toEqual({
      path: "/api/give",
      body: { mode: "give", target: { type: "storage", actorId: "678" }, items: [{ itemName: "Stone", quantity: 1 }], confirmation: "GIVE ITEM TO STORAGE" }
    });
  });
});
