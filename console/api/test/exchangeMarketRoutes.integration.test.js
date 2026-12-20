import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createApiKeyStore } from "../src/apiKeys.js";
import { withConsole } from "../test-support/refiningConsole.js";

test("real HTTP authorizes market controls", { timeout: 120000 }, async t => {
  const keys = {};
  await withConsole(t, {
    env: {
      ADMIN_AUTH_DISABLED: "0",
      ADMIN_PASSWORD: randomBytes(24).toString("base64url"),
      ADMIN_ALLOWED_IPS: "",
      DUNE_CONFIGURED_ADMIN_ALLOWED_IPS: "",
      ADMIN_SECURE_COOKIES: "0"
    },
    prepare: async pool => {
      await pool.query(`
        create schema dune;
        create table dune.actors (id bigint primary key, class text, owner_account_id bigint);
        create table dune.items (id bigint);
        create table dune.dune_exchange_orders (id bigint);
        create table dune.dune_exchange_sell_orders (id bigint);
        create table dune.dune_exchange_accesspoints (id bigint);
      `);
    },
    beforeStart: async ({ root }) => {
      mkdirSync(join(root, "runtime/secrets"), { recursive: true });
      const store = createApiKeyStore({ file: join(root, "runtime/secrets/api-keys.json") });
      keys.read = (await store.create({ name: "Exchange reader", scopes: { exchange: "read" } })).secret;
      keys.write = (await store.create({ name: "Exchange editor", scopes: { exchange: "write" } })).secret;
    }
  }, async ({ port, call }) => {
    const as = key => ({ headers: { authorization: `Bearer ${key}` } });
    const config = "/api/exchange/config";
    const market = "/api/exchange/market";
    const items = market + "/items";
    // Market Bot writes are owner-only in this tier model (exchange:market-write is a crown-jewel
    // action), so an API key never reaches them, whatever its exchange scope. Config writes follow the scope.
    for (const [key, canConfigure] of [[keys.read, false], [keys.write, true]]) {
      const filter = await call("GET", config, as(key));
      const status = await call("GET", market, as(key));
      assert.equal(filter.status, 200);
      assert.equal(filter.body.canConfigure, canConfigure);
      assert.equal(status.status, 200);
      assert.equal(status.body.canWrite, false);
    }
    assert.equal((await call("POST", config, as(keys.read))).status, 403);
    assert.equal((await call("POST", items, as(keys.read))).status, 403);
    assert.equal((await call("POST", items, as(keys.write))).status, 403);
  });
});

test("real HTTP rejects stale market editor revisions without saving", { timeout: 120000 }, async t => {
  await withConsole(t, {
    prepare: async pool => {
      await pool.query(`
        create schema dune;
        create table dune.actors (id bigint primary key, class text, owner_account_id bigint);
        create table dune.items (id bigint);
        create table dune.dune_exchange_orders (id bigint);
        create table dune.dune_exchange_sell_orders (id bigint);
        create table dune.dune_exchange_accesspoints (id bigint);
      `);
    }
  }, async ({ port, call }) => {
    const items = "/api/exchange/market/items";
    const status = await call("GET", "/api/exchange/market");
    assert.equal(status.status, 200);
    assert.equal(status.body.canWrite, true);
    const before = await call("GET", items);
    assert.equal(before.status, 200);
    assert.ok(before.body.revision);
    const row = before.body.rows.find(item => !item.unsafe && !item.isNew && item.price < 999999998);
    assert.ok(row);
    async function save(price, revision) {
      return fetch(`http://127.0.0.1:${port}${items}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revision, overrides: { [row.templateId]: { [row.qualityLevel]: { price } } } })
      });
    }
    assert.equal((await save(row.price + 1, before.body.revision)).status, 200);
    assert.equal((await save(row.price + 2, before.body.revision)).status, 409);
    const after = await call("GET", items);
    assert.equal(after.status, 200);
    assert.notEqual(after.body.revision, before.body.revision);
    assert.equal(after.body.rows.find(item => item.templateId === row.templateId && item.qualityLevel === row.qualityLevel).price, row.price + 1);
  });
});
