import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createSecondFactorStore, SecondFactorCorruptError,
  TOTP_ATTEMPT_LIMIT, TOTP_LOCK_BASE_MS, TOTP_LOCK_MAX_MS,
} from "../src/auth/secondFactorStore.js";
import { totpCode, TOTP_PERIOD_SECONDS } from "../src/auth/totp.js";

const SECRET = Buffer.from("12345678901234567890", "utf8"); // 20 bytes
const T = 1700000000;
const GOOD = totpCode(SECRET, T);
// A code that matches none of the steps accepted at T.
const accepted = new Set([-1, 0, 1].map((step) => totpCode(SECRET, T + step * TOTP_PERIOD_SECONDS)));
const BAD = ["000000", "000001", "000002", "000003"].find((code) => !accepted.has(code));

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "sfs-attempts-"));
  const filePath = join(dir, "console-second-factor.json");
  const clock = { ms: T * 1000 };
  const open = () => createSecondFactorStore({ filePath, now: () => clock.ms });
  const stores = [open()];
  t.after(() => {
    stores.forEach((store) => store.close());
    rmSync(dir, { recursive: true, force: true });
  });
  const { codes } = await stores[0].commit(SECRET);
  return {
    store: stores[0],
    codes,
    filePath,
    clock,
    reopen() {
      stores.at(-1).close();
      stores.push(open());
      return stores.at(-1);
    },
    totp: () => JSON.parse(readFileSync(filePath, "utf8")).totp,
  };
}

async function reachLimit(store) {
  for (let i = 0; i < TOTP_ATTEMPT_LIMIT; i++) {
    assert.deepEqual(await store.verifyTotpToken(BAD, T), { ok: false, reason: "invalid" });
  }
}

test("after the limit, even a correct code is not checked until the lock ends", async (t) => {
  const { store, clock } = await fixture(t);
  await reachLimit(store);

  assert.deepEqual(await store.verifyTotpToken(GOOD, T), { ok: false, reason: "locked", retryAfterSeconds: TOTP_LOCK_BASE_MS / 1000 });
  clock.ms += TOTP_LOCK_BASE_MS;
  assert.deepEqual(await store.verifyTotpToken(GOOD, T), { ok: true });
});

test("CONCURRENCY: simultaneous verifications check no more codes than the limit", async (t) => {
  const { store, totp } = await fixture(t);
  const results = await Promise.all(Array.from({ length: 50 }, () => store.verifyTotpToken(BAD, T)));

  assert.equal(results.filter((r) => r.reason === "invalid").length, TOTP_ATTEMPT_LIMIT);
  assert.equal(results.filter((r) => r.reason === "locked").length, 50 - TOTP_ATTEMPT_LIMIT);
  assert.equal(totp().failedAttempts, TOTP_ATTEMPT_LIMIT, "unchecked attempts are not counted");
});

test("the count and the lock persist across a reopen", async (t) => {
  const { store, reopen } = await fixture(t);
  await reachLimit(store);

  assert.equal((await reopen().verifyTotpToken(GOOD, T)).reason, "locked");
});

test("each further wrong code doubles the lock, up to the maximum", async (t) => {
  const { store, clock, totp } = await fixture(t);
  await reachLimit(store);
  const waits = [];
  for (let i = 0; i < 8; i++) {
    waits.push(totp().lockedUntil - clock.ms);
    clock.ms = totp().lockedUntil;
    assert.equal((await store.verifyTotpToken(BAD, T)).reason, "invalid");
  }

  assert.deepEqual(waits.slice(0, 4), [1, 2, 4, 8].map((factor) => factor * TOTP_LOCK_BASE_MS));
  assert.equal(waits.at(-1), TOTP_LOCK_MAX_MS);
});

test("attempts made while locked do not lengthen the lock", async (t) => {
  const { store, totp } = await fixture(t);
  await reachLimit(store);
  const before = totp();
  await store.verifyTotpToken(BAD, T);

  assert.deepEqual(totp(), before);
});

test("a correct code, or a new factor, clears the count", async (t) => {
  const { store, totp } = await fixture(t);
  await store.verifyTotpToken(BAD, T);
  assert.equal(totp().failedAttempts, 1);
  await store.verifyTotpToken(GOOD, T);
  assert.equal(totp().failedAttempts, undefined);

  await reachLimit(store);
  await store.commit(SECRET);
  assert.deepEqual(await store.verifyTotpToken(GOOD, T), { ok: true });
});

test("an already-used code does not count as a wrong one", async (t) => {
  const { store, totp } = await fixture(t);
  await store.verifyTotpToken(GOOD, T);
  for (let i = 0; i < TOTP_ATTEMPT_LIMIT + 1; i++) {
    assert.equal((await store.verifyTotpToken(GOOD, T)).reason, "replay");
  }
  assert.equal(totp().failedAttempts, undefined);
});

test("recovery codes still work while authenticator codes are locked", async (t) => {
  const { store, codes } = await fixture(t);
  await reachLimit(store);

  assert.equal((await store.consumeRecoveryCode(codes[0])).ok, true);
});

test("a lock recorded under a clock that was far ahead is cut to the maximum", async (t) => {
  const { store, clock } = await fixture(t);
  const realNow = clock.ms;
  clock.ms += 365 * 24 * 60 * 60 * 1000;
  await reachLimit(store);
  clock.ms = realNow;

  assert.deepEqual(await store.verifyTotpToken(GOOD, T), { ok: false, reason: "locked", retryAfterSeconds: TOTP_LOCK_MAX_MS / 1000 });
  clock.ms += TOTP_LOCK_MAX_MS;
  assert.deepEqual(await store.verifyTotpToken(GOOD, T), { ok: true });
});

test("malformed attempt state fails closed", async (t) => {
  const { store, filePath } = await fixture(t);
  const state = JSON.parse(readFileSync(filePath, "utf8"));
  for (const extra of [{ failedAttempts: -1 }, { failedAttempts: "0" }, { lockedUntil: 1.5 }, { lockedUntil: null }]) {
    writeFileSync(filePath, JSON.stringify({ ...state, totp: { ...state.totp, ...extra } }), { mode: 0o600 });
    await assert.rejects(() => store.isConfigured(), SecondFactorCorruptError, JSON.stringify(extra));
  }
});
