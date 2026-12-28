import test from "node:test";
import assert from "node:assert/strict";
import { createDb } from "../src/db.js";
import { ResearchLockedError } from "../src/duneDb/researchLock.js";
import { withIsolatedDatabase } from "../test-support/pgIntegrationDb.js";

// Review of PR 512, finding 1. The production transaction adapter hands the caller a sanitized copy of whatever its
// callback threw. The copy has to keep what the application said about its own refusals (conflict, and the machine code
// that goes with it), or the route turns a conflict into a plain 400. It must not carry that over for a database error.
test("real PostgreSQL: the transaction adapter keeps an application conflict and its code, and rolls back", async (t) => {
  await withIsolatedDatabase(t, { namePrefix: "dune_transaction_conflict", unavailableLabel: "transaction conflict regression" }, async (pool, database) => {
    const keys = ["DUNE_DB_NAME", "ADMIN_DATABASE_URL"];
    const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    process.env.DUNE_DB_NAME = database;
    if (process.env.ADMIN_DATABASE_URL) {
      const url = new URL(process.env.ADMIN_DATABASE_URL);
      url.pathname = `/${database}`;
      process.env.ADMIN_DATABASE_URL = url.toString();
    }
    await pool.query("create table public.conflict_probe (id integer primary key)");
    const db = createDb({ repoRoot: process.cwd() });
    try {
      await assert.rejects(db.transaction(async (tx) => {
        await tx.query("insert into public.conflict_probe values (1)");
        const refusal = new Error("This base has a pending delete queued and cannot be modified. Cancel the delete first.");
        refusal.conflict = true;
        refusal.code = "base_delete_queued";
        throw refusal;
      }), (error) => error.conflict === true && error.code === "base_delete_queued" && /pending delete queued/.test(error.message));
      assert.equal((await pool.query("select count(*)::int as n from public.conflict_probe")).rows[0].n, 0, "rolled back");

      await assert.rejects(db.transaction(async (tx) => {
        await tx.query("insert into public.conflict_probe values (1)");
        await tx.query("insert into public.conflict_probe values (1)");
      }), (error) => error.conflict === undefined && error.code === undefined, "a database error carries neither the flag nor its SQLSTATE");

      // The research-unlock routes throw this from inside their transaction. Through the real adapter it used to lose its
      // flag and code (400); it keeps both now (409 with research_locked_by_game, as docs/console/API-REFERENCE.md says).
      await assert.rejects(db.transaction(async () => { throw new ResearchLockedError("The game keeps this entry locked."); }),
        (error) => error.conflict === true && error.code === "research_locked_by_game");

      await assert.rejects(db.transaction(async () => { throw new Error("plain failure"); }), (error) => error.conflict === undefined && /plain failure/.test(error.message));
    } finally {
      await db.close();
      for (const key of keys) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    }
  });
});
