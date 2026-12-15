import { pgTransactionalDb } from "./pgIntegrationDb.js";

// A database whose statement after the Nth `insert into dune.items` fails: the failure lands in the middle of a give
// (or of a batch), with N inserts already run in the transaction. `seen` says whether the failure really fired, so a
// path that issues fewer inserts cannot pass without being tested. The rollback itself is done by the transaction
// helper of pgIntegrationDb: tests built on this show that every write of a give goes through the transaction handle
// and that its error propagates, not that the production transaction wrapper rolls back.
export const INJECTED = "injected failure after an inserted row";

export function failingOnInsert(pool, nth) {
  const real = pgTransactionalDb(pool);
  const seen = { inserts: 0, fired: false };
  const db = {
    query: real.query,
    transaction: (fn) => real.transaction(async (tx) => fn({
      query: async (text, values) => {
        if (seen.fired) throw new Error(INJECTED);
        const result = await tx.query(text, values);
        if (/insert\s+into\s+dune\.items/i.test(String(text))) {
          seen.inserts += 1;
          if (seen.inserts === nth) { seen.fired = true; throw new Error(INJECTED); }
        }
        return result;
      }
    }))
  };
  return { db, seen };
}
