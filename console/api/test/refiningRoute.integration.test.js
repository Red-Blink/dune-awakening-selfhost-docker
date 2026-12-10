import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { createApiKeyStore } from "../src/apiKeys.js";
import { withConsole } from "../test-support/refiningConsole.js";

// The refining route over real HTTP: absent data, shipped data, the items read scope, GET only.

const REAL_DATA = resolve(import.meta.dirname, "../../../runtime/data");
const FIXTURE = {
  source: "game build test",
  recipes: [
    { row: "ZetaRecipe", stations: ["LargeOreRefinery"], craftingTimeSec: 3, waterIn: 0, waterOut: 0, ingredients: [{ item: "AzuriteOre", amount: 2 }], outcome: [{ item: "CopperBar", amount: 1 }] },
    { row: "AlphaRecipe", stations: ["MediumOreRefinery"], craftingTimeSec: 30, waterIn: 150, waterOut: 0, ingredients: [{ item: "BauxiteOre", amount: 7 }], outcome: [{ item: "AluminiumBar", amount: 1 }] }
  ]
};

// The harness links runtime/data to the real data directory; a test that wants its own refining file
// replaces the link with a directory that has the real catalog and the fixture.
function withRefiningFile({ root }, file = FIXTURE) {
  const data = join(root, "runtime/data");
  rmSync(data, { recursive: true, force: true });
  mkdirSync(data, { recursive: true });
  copyFileSync(join(REAL_DATA, "admin-items.json"), join(data, "admin-items.json"));
  writeFileSync(join(data, "refining-recipes.json"), JSON.stringify(file));
}

// A data directory that has the real catalog and no refining file.
function withoutRefiningFile({ root }) {
  const data = join(root, "runtime/data");
  rmSync(data, { recursive: true, force: true });
  mkdirSync(data, { recursive: true });
  copyFileSync(join(REAL_DATA, "admin-items.json"), join(data, "admin-items.json"));
}

test("real HTTP, no refining file installed: GET answers 404 with a plain message, not a 500", { timeout: 90000 }, async (t) => {
  await withConsole(t, { beforeStart: withoutRefiningFile }, async ({ call, logs }) => {
    const response = await call("GET", "/api/admin/items/refining");
    assert.equal(response.status, 404, `${response.text}\n${logs()}`);
    assert.deepEqual(response.body, { error: "No refining data is installed on this Console." });
    assert.equal(response.headers.get("cache-control"), "no-store");
  });
});

test("real HTTP, an invalid refining file: GET answers 500 with a fixed message, no-store, and nothing from the file", { timeout: 90000 }, async (t) => {
  const bad = { ...FIXTURE, recipes: [{ ...FIXTURE.recipes[0], ingredients: [{ item: "NoSuchItemAnywhere", amount: 2 }] }] };
  await withConsole(t, { beforeStart: (context) => withRefiningFile(context, bad) }, async ({ call, logs }) => {
    const response = await call("GET", "/api/admin/items/refining");
    assert.equal(response.status, 500, `${response.text}
${logs()}`);
    assert.deepEqual(response.body, { error: "Refining data is unavailable." });
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.text.includes("NoSuchItemAnywhere"), false, "the client is not told which id failed");
    await call("GET", "/api/admin/items/refining");
    await call("GET", "/api/admin/items/refining");
    const warnings = logs().split("\n").filter((line) => line.includes("Refining data could not be served:"));
    assert.equal(warnings.length, 1, `three requests, one log line:\n${logs()}`);
  });
});

test("real HTTP, the refining file is there but the catalog file is missing or unreadable: GET answers the fixed 500 and nothing from the error", { timeout: 90000 }, async (t) => {
  for (const [label, prepare] of [["missing", (data) => rmSync(join(data, "admin-items.json"))], ["unreadable", (data) => writeFileSync(join(data, "admin-items.json"), "{ not json")]]) {
    await withConsole(t, { beforeStart: (context) => { withRefiningFile(context); prepare(join(context.root, "runtime/data")); } }, async ({ call, logs }) => {
      const response = await call("GET", "/api/admin/items/refining");
      assert.equal(response.status, 500, `${label}: ${response.text}\n${logs()}`);
      assert.deepEqual(response.body, { error: "Refining data is unavailable." }, label);
      assert.equal(response.headers.get("cache-control"), "no-store", label);
      await call("GET", "/api/admin/items/refining");
      await call("GET", "/api/admin/items/refining");
      const warnings = logs().split("\n").filter((line) => line.includes("Refining data could not be served:"));
      assert.equal(warnings.length, 1, `${label}: three requests, one log line\n${logs()}`);
    });
  }
});

test("real HTTP, authentication off: GET answers the recipes sorted by row with the export's field names", { timeout: 90000 }, async (t) => {
  await withConsole(t, { beforeStart: withRefiningFile }, async ({ call, logs }) => {
    const response = await call("GET", "/api/admin/items/refining");
    assert.equal(response.status, 200, `${response.text}\n${logs()}`);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(response.body, {
      source: "game build test",
      recipes: [FIXTURE.recipes[1], FIXTURE.recipes[0]]
    });
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD"]) {
      const refused = await call(method, "/api/admin/items/refining");
      assert.equal(refused.status, 403, `${method} answered ${refused.status}`);
    }
  });
});

test("real HTTP with authentication on: no credentials 401, a key without the items scope 403, an admin read key 200", { timeout: 120000 }, async (t) => {
  const keys = {};
  await withConsole(t, {
    env: { ADMIN_AUTH_DISABLED: "0", ADMIN_PASSWORD: "Fixture-Refining-Password-123", ADMIN_ALLOWED_IPS: "", DUNE_CONFIGURED_ADMIN_ALLOWED_IPS: "", ADMIN_SECURE_COOKIES: "0" },
    beforeStart: async (context) => {
      withRefiningFile(context);
      mkdirSync(join(context.root, "runtime/secrets"), { recursive: true });
      const store = createApiKeyStore({ file: join(context.root, "runtime/secrets/api-keys.json") });
      keys.read = (await store.create({ name: "admin read", scopes: { admin: "read" } })).secret;
      keys.playersOnly = (await store.create({ name: "players only", scopes: { players: "read" } })).secret;
      keys.itemsOnly = (await store.create({ name: "items action only", scopes: { admin: ["admin:items:read"] } })).secret;
      keys.vehiclesOnly = (await store.create({ name: "vehicles action only", scopes: { admin: ["admin:vehicles:read"] } })).secret;
    }
  }, async ({ call, logs }) => {
    const as = (key) => ({ headers: { authorization: `Bearer ${key}` } });
    const path = "/api/admin/items/refining";
    assert.equal((await call("GET", path)).status, 401, `no credentials\n${logs()}`);
    const ok = await call("GET", path, as(keys.read));
    assert.equal(ok.status, 200, `${ok.text}\n${logs()}`);
    assert.equal(ok.body.recipes.length, 2);
    assert.equal((await call("GET", path, as(keys.playersOnly))).status, 403);
    assert.equal((await call("GET", path, as(keys.vehiclesOnly))).status, 403, "another admin read action is not enough");
    assert.equal((await call("GET", path, as(keys.itemsOnly))).status, 200, "the single action admin:items:read is enough");
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const refused = await call(method, path, as(keys.read));
      assert.equal(refused.status, 403, `${method} with a read key answered ${refused.status}`);
    }
  });
});

// The data folder as the install has it, not a fixture: when this checkout ships the refining file the route serves it.
test("real HTTP, the data folder as installed: GET answers the shipped recipes when the file is there, 404 when it is not", { timeout: 90000 }, async (t) => {
  const shipped = existsSync(join(REAL_DATA, "refining-recipes.json"));
  await withConsole(t, {}, async ({ call, logs }) => {
    const response = await call("GET", "/api/admin/items/refining");
    if (shipped) {
      assert.equal(response.status, 200, `${response.text}\n${logs()}`);
      assert.ok(response.body.recipes.length > 0);
    } else {
      assert.equal(response.status, 404, `${response.text}\n${logs()}`);
    }
  });
});
