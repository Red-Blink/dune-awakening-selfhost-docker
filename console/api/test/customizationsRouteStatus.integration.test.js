import test from "node:test";
import assert from "node:assert/strict";
import { withConsole } from "../test-support/appearanceConsole.js";
import { PLAYER_A } from "../test-support/appearanceFixture.js";

// Issue #437: GET /api/players/{id}/customizations answered 400 with the error text for every failure, so a client
// could not tell a bad request from a missing player or a server fault. Real server, real HTTP, real throwaway Postgres.

const NO_SUCH_PLAYER = 987654;

test("real HTTP: customizations answers 200 for a player, 404 for an unknown one and 400 for a malformed id", { timeout: 90000 }, async (t) => {
  await withConsole(t, {}, async ({ call, logs }) => {
    const ok = await call("GET", `/api/players/${PLAYER_A.pawn}/customizations`);
    assert.equal(ok.status, 200, `${ok.text}\n${logs()}`);
    assert.ok(Array.isArray(ok.body.rows));

    const missing = await call("GET", `/api/players/${NO_SUCH_PLAYER}/customizations`);
    assert.equal(missing.status, 404, missing.text);
    assert.equal(typeof missing.body.error, "string");

    for (const bad of ["abc", "0", "-5", "12abc", "%E0%A4", "1.5", "9007199254740992"]) {
      const response = await call("GET", `/api/players/${bad}/customizations`);
      assert.equal(response.status, 400, `${bad}: ${response.status} ${response.text}`);
      assert.equal(typeof response.body.error, "string", bad);
    }
  });
});

test("real HTTP: customizations answers 5xx, not 400, when the database fails", { timeout: 90000 }, async (t) => {
  await withConsole(t, {}, async ({ call, pool, logs }) => {
    await pool.query("alter table dune.player_state rename to player_state_gone");
    const response = await call("GET", `/api/players/${PLAYER_A.pawn}/customizations`);
    assert.ok(response.status >= 500 && response.status < 600, `${response.status} ${response.text}\n${logs()}`);
    assert.equal(typeof response.body.error, "string");
  });
});
