import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSecondFactorStore, SecondFactorCorruptError, RECOVERY_WINDOW_MS } from "../src/auth/secondFactorStore.js";
import { totpCode } from "../src/auth/totp.js";

const SECRET = Buffer.from("12345678901234567890", "utf8"); // 20 bytes
const T = 1700000000;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "sfs-recovery-"));
  const filePath = join(dir, "console-second-factor.json");
  const clock = { ms: T * 1000 };
  const open = () => createSecondFactorStore({ filePath, now: () => clock.ms });
  const stores = [open()];
  t.after(() => {
    stores.forEach((store) => store.close());
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    store: stores[0],
    filePath,
    clock,
    reopen() {
      stores.at(-1).close();
      stores.push(open());
      return stores.at(-1);
    },
  };
}

test("the code that started a pending recovery restarts it, also after a reopen, without extending it", async (t) => {
  const { store, clock, reopen } = fixture(t);
  const { codes } = await store.commit(SECRET);
  const started = await store.consumeRecoveryCode(codes[0]);
  assert.equal(started.resumed, false);
  assert.equal(started.expiresAt, clock.ms + RECOVERY_WINDOW_MS);

  clock.ms += RECOVERY_WINDOW_MS - 1000;
  const resumed = await reopen().consumeRecoveryCode(codes[0]);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.expiresAt, started.expiresAt);
  assert.equal(resumed.factorVersion, started.factorVersion);
});

test("while pending, the authenticator, other codes and regeneration stay refused", async (t) => {
  const { store, clock } = fixture(t);
  const { codes } = await store.commit(SECRET);
  await store.consumeRecoveryCode(codes[0]);
  clock.ms += RECOVERY_WINDOW_MS - 1000;

  assert.deepEqual(await store.verifyTotpToken(totpCode(SECRET, T), T), { ok: false, reason: "recovery_pending", retryAfterSeconds: 1 });
  assert.equal((await store.consumeRecoveryCode(codes[1])).reason, "recovery_pending");
  assert.deepEqual(await store.regenerateRecoveryCodes(), { ok: false, reason: "recovery_pending" });
  assert.equal(await store.remainingRecoveryCodes(), 0);
});

test("after the window the previous authenticator and the unused codes work again", async (t) => {
  const { store, filePath, clock, reopen } = fixture(t);
  const { codes } = await store.commit(SECRET);
  await store.consumeRecoveryCode(codes[0]);
  clock.ms += RECOVERY_WINDOW_MS;

  const later = reopen();
  assert.equal(await later.remainingRecoveryCodes(), 9);
  assert.deepEqual(await later.verifyTotpToken(totpCode(SECRET, T), T), { ok: true });
  const onDisk = JSON.parse(readFileSync(filePath, "utf8"));
  assert.equal(onDisk.recoveryPending, false);
  assert.equal(onDisk.recovery, undefined);
  // The code that started the abandoned recovery stays spent.
  assert.deepEqual(await later.consumeRecoveryCode(codes[0]), { ok: false, reason: "unknown" });
  assert.equal((await later.consumeRecoveryCode(codes[1])).resumed, false);
});

test("an expired recovery that used the only remaining code gives that code back", async (t) => {
  const { store, clock } = fixture(t);
  const { codes } = await store.commit(SECRET, { count: 1 });
  await store.consumeRecoveryCode(codes[0]);
  clock.ms += RECOVERY_WINDOW_MS;

  assert.equal(await store.remainingRecoveryCodes(), 1);
  assert.equal((await store.consumeRecoveryCode(codes[0])).resumed, false);
});

test("a completed re-setup discards the set-aside codes", async (t) => {
  const { store, filePath, clock } = fixture(t);
  const { codes } = await store.commit(SECRET);
  const { factorVersion } = await store.consumeRecoveryCode(codes[0]);
  await store.commit(Buffer.alloc(20, 0x5a), { expectedFactorVersion: factorVersion });
  clock.ms += RECOVERY_WINDOW_MS;

  assert.equal(JSON.parse(readFileSync(filePath, "utf8")).recovery, undefined);
  for (const code of codes.slice(0, 2)) {
    assert.deepEqual(await store.consumeRecoveryCode(code), { ok: false, reason: "unknown" });
  }
});

test("a pending mark stored without an expiry counts as expired", async (t) => {
  const { store, filePath } = fixture(t);
  writeFileSync(filePath, JSON.stringify({
    version: 1, totp: { secret: SECRET.toString("base64"), lastUsedCounter: -1 },
    recoveryCodes: [], recoveryPending: true, epoch: 1, factorVersion: 0,
  }), { mode: 0o600 });

  assert.deepEqual(await store.verifyTotpToken(totpCode(SECRET, T), T), { ok: true });
  assert.equal((await store.regenerateRecoveryCodes()).ok, true);
});

test("a recovery recorded under a clock that was far ahead does not stay pending", async (t) => {
  const { store, clock } = fixture(t);
  const { codes } = await store.commit(SECRET);
  const realNow = clock.ms;
  clock.ms += 365 * 24 * 60 * 60 * 1000;
  await store.consumeRecoveryCode(codes[0]);
  clock.ms = realNow;

  assert.deepEqual(await store.verifyTotpToken(totpCode(SECRET, T), T), { ok: true });
});

test("a small backwards clock correction does not end a pending recovery", async (t) => {
  const { store, clock } = fixture(t);
  const { codes } = await store.commit(SECRET);
  await store.consumeRecoveryCode(codes[0]);
  clock.ms -= 60_000;

  assert.equal((await store.verifyTotpToken(totpCode(SECRET, T), T)).reason, "recovery_pending");
});

test("a restored older file with a pending recovery brings no code back", async (t) => {
  const { store, filePath, clock } = fixture(t);
  const { codes } = await store.commit(SECRET);
  await store.consumeRecoveryCode(codes[0]);
  const pendingBackup = readFileSync(filePath, "utf8");
  clock.ms += RECOVERY_WINDOW_MS;
  await store.regenerateRecoveryCodes(); // moves past the backup
  clock.ms -= RECOVERY_WINDOW_MS; // the restored recovery has not expired yet
  writeFileSync(filePath, pendingBackup, { mode: 0o600 });

  assert.equal((await store.consumeRecoveryCode(codes[0])).reason, "reset_detected");
  assert.equal((await store.consumeRecoveryCode(codes[0])).reason, "recovery_pending");
  clock.ms += RECOVERY_WINDOW_MS;
  assert.equal(await store.remainingRecoveryCodes(), 0);
});

test("a malformed recovery section fails closed", async (t) => {
  const { store, filePath } = fixture(t);
  await store.commit(SECRET);
  const state = JSON.parse(readFileSync(filePath, "utf8"));
  for (const recovery of [null, {}, { expiresAt: "soon", startedWith: null, setAside: [] }, { expiresAt: 1, startedWith: 7, setAside: [] }, { expiresAt: 1, startedWith: null, setAside: [7] }]) {
    writeFileSync(filePath, JSON.stringify({ ...state, recoveryPending: true, recovery }), { mode: 0o600 });
    await assert.rejects(() => store.isConfigured(), SecondFactorCorruptError, JSON.stringify(recovery));
  }
});
