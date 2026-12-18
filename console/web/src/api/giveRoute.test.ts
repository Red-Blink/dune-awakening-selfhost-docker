import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, post } from "./client";
import { basesApi } from "./bases";
import { playersApi } from "./players";
import { vehiclesApi } from "./vehicles";
import { worldDataApi } from "./worldData";
// The one file of bodies the API test reads too (console/api/test/giveRouteWebBodies.test.js parses each `body` with the route's own
// parser), so what a page sends and what the route reads cannot drift apart without one of the two tests failing. It lives inside the
// web package because the console image builds the web package alone (tsc -b over src); only this test file imports it, so it is not
// part of the app bundle.
import fixture from "./__fixtures__/give-web-bodies.json";

// The pages move their give, fill, add and delete calls onto POST /api/give. Every function keeps its name and arguments; these tests
// pin what each one puts on the wire. The single-item base container give keeps its own route (it clamps to what fits; the unified
// give is all or nothing).
vi.mock("./client", () => ({ api: vi.fn(), post: vi.fn() }));

const functions: Record<string, (...args: unknown[]) => unknown> = {
  "basesApi.giveContainerItems": basesApi.giveContainerItems as never,
  "basesApi.fillContainerItem": basesApi.fillContainerItem as never,
  "basesApi.addContainerItem": basesApi.addContainerItem as never,
  "basesApi.deleteContainerItem": basesApi.deleteContainerItem as never,
  "basesApi.deleteContainerItems": basesApi.deleteContainerItems as never,
  "basesApi.deleteAllContainerItems": basesApi.deleteAllContainerItems as never,
  "vehiclesApi.deleteStorageItem": vehiclesApi.deleteStorageItem as never,
  "vehiclesApi.deleteStorageItems": vehiclesApi.deleteStorageItems as never,
  "vehiclesApi.deleteAllStorageItems": vehiclesApi.deleteAllStorageItems as never,
  "playersApi.giveItems": playersApi.giveItems as never,
  "playersApi.giveItemId": playersApi.giveItemId as never,
  "playersApi.deleteInventoryItem": playersApi.deleteInventoryItem as never,
  "worldDataApi.storageGiveItem": worldDataApi.storageGiveItem as never
};

// What goes on the wire is JSON, so compare after the same round trip.
const wire = (body: unknown) => JSON.parse(JSON.stringify(body)) as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("every page function sends the fixture's body to /api/give", () => {
  it("knows every function the fixture names", () => {
    for (const entry of fixture.cases) expect(functions[entry.call.fn], entry.call.fn).toBeTypeOf("function");
  });

  for (const entry of fixture.cases) {
    it(entry.name, () => {
      functions[entry.call.fn](...(entry.call.args as unknown[]));
      expect(post).toHaveBeenCalledTimes(1);
      const [path, body] = vi.mocked(post).mock.calls[0];
      expect(path).toBe("/api/give");
      expect(wire(body)).toEqual(entry.body);
      expect(api).not.toHaveBeenCalled();
    });
  }
});

describe("details the fixture cannot say", () => {
  it("a delete without a count has no count key at all", () => {
    basesApi.deleteContainerItem("12", "345", "9001", "DELETE ITEM");
    vehiclesApi.deleteStorageItem("2008", "501", "DELETE ITEM");
    for (const call of [0, 1]) expect("count" in (wire(vi.mocked(post).mock.calls[call][1]).selection as object)).toBe(false);
  });

  it("keeps the single give on its own route: it clamps to what fits, which the unified give does not", () => {
    basesApi.giveContainerItem("12", "345", { itemId: "AzuriteOre", quantity: 500, confirmation: "GIVE ITEM TO STORAGE" });
    expect(post).not.toHaveBeenCalled();
    expect(api).toHaveBeenCalledWith("/api/bases/12/containers/345/give-item", { method: "POST", body: JSON.stringify({ itemId: "AzuriteOre", quantity: 500, confirmation: "GIVE ITEM TO STORAGE" }) });
  });
});

describe("a refusal for a missing permission names the actions the route needs", () => {
  const refused = (status: number, message: string) => Object.assign(new Error(message), { status, name: "ApiError" });

  it("a 403 from the route says that a custom role or key needs bases:unified-give (and bases:unified-delete to delete)", async () => {
    vi.mocked(post).mockRejectedValue(refused(403, "Your account does not have permission to access this resource."));
    await expect(Promise.resolve(playersApi.giveItemId("71001", { itemId: "ProcessedIce", quantity: 50 }))).rejects.toThrow(/does not have permission[\s\S]*bases:unified-give[\s\S]*bases:unified-delete/);
    await expect(Promise.resolve(playersApi.deleteInventoryItem("71001", "9001", "DELETE ITEM"))).rejects.toMatchObject({ status: 403, message: expect.stringContaining("bases:unified-delete") });
  });

  it("the hint is added once, and an error that is not a 403 is passed on unchanged", async () => {
    vi.mocked(post).mockRejectedValueOnce(refused(403, "Your account does not have permission to access this resource."));
    const first = await Promise.resolve(playersApi.giveItemId("71001", { itemId: "ProcessedIce", quantity: 50 })).catch((error: Error) => error);
    expect((first as Error).message.match(/bases:unified-give/g)).toHaveLength(1);
    vi.mocked(post).mockRejectedValueOnce(refused(400, "target.baseId must be a positive whole number."));
    await expect(Promise.resolve(playersApi.giveItemId("71001", { itemId: "ProcessedIce", quantity: 50 }))).rejects.toThrow(/^target\.baseId must be a positive whole number\.$/);
  });
});
