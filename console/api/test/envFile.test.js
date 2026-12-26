import assert from "node:assert/strict";
import test from "node:test";
import * as fsModule from "node:fs";
import { chmodSync, mkdtempSync, mkdirSync, statSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isSafeRedirectUri, updateEnvFileValue, updateEnvFileValues } from "../src/services/envFile.js";
import { SYNTHETIC_DISCORD_ID } from "../test-support/syntheticIds.js";

// A live install's .env once showed a blank line before every Discord OAuth key the guided setup wizard writes, except the first.
// discordSetupFinalize (server.js) calls updateEnvFileValue once per key in a
// loop -- each call reads the current file, splits on newline, and appends
// the new key. A normally-newline-terminated file splits into a trailing ""
// entry (the position right before EOF); the new key was pushed AFTER that
// entry instead of replacing it, so the write preserved a blank line in front
// of every newly-added key, and the NEXT sequential call saw the freshly
// blank-line-prefixed file and repeated the same mistake.
//
// updateEnvFileValue/updateEnvFileValues are now async, backed by a shared
// in-process write queue -- every test below awaits the write before
// reading the file back.

function readEnvLines(path) {
  return readFileSync(path, "utf8").split("\n");
}

test("updateEnvFileValue: appending a new key to a normally-newline-terminated file adds no blank line before it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "envfile-"));
  writeFileSync(join(dir, ".env"), "EXISTING_KEY=1\n"); // the normal case: ends in a single trailing newline
  await updateEnvFileValue(dir, "NEW_KEY", "2");
  const lines = readEnvLines(join(dir, ".env"));
  assert.deepEqual(lines, ["EXISTING_KEY=1", "NEW_KEY=2", ""]);
  rmSync(dir, { recursive: true, force: true });
});

test("updateEnvFileValue: sequential calls (a legacy per-key loop shape) never insert a blank line between keys", async () => {
  const dir = mkdtempSync(join(tmpdir(), "envfile-"));
  writeFileSync(join(dir, ".env"), "DISCORD_OAUTH_CLIENT_ID=abc\n");
  await updateEnvFileValue(dir, "DISCORD_HOME_GUILD_ID", "1");
  await updateEnvFileValue(dir, "DISCORD_CONSOLE_ADMIN_ROLE_IDS", "2");
  await updateEnvFileValue(dir, "DISCORD_CONSOLE_MODERATOR_ROLE_IDS", "3");
  const lines = readEnvLines(join(dir, ".env"));
  assert.deepEqual(lines, [
    "DISCORD_OAUTH_CLIENT_ID=abc",
    "DISCORD_HOME_GUILD_ID=1",
    "DISCORD_CONSOLE_ADMIN_ROLE_IDS=2",
    "DISCORD_CONSOLE_MODERATOR_ROLE_IDS=3",
    "",
  ]);
  rmSync(dir, { recursive: true, force: true });
});

// The guided Discord app-creation flow's connect step: the sequential write of exactly
// the 2 keys it manages is the coldest possible .env state this loop shape will
// ever see -- a brand-new install, before
// ANY Discord config (or .env file at all) exists. Distinct from the test
// above, which starts from a file that already has one key.
test("updateEnvFileValue: the guided setup wizard's connect step (write DISCORD_OAUTH_CLIENT_ID then DISCORD_OAUTH_REDIRECT_URI) against a .env that doesn't exist yet inserts no blank lines", async () => {
  const dir = mkdtempSync(join(tmpdir(), "envfile-"));
  // No writeFileSync at all -- .env genuinely does not exist yet.
  await updateEnvFileValue(dir, "DISCORD_OAUTH_CLIENT_ID", SYNTHETIC_DISCORD_ID);
  await updateEnvFileValue(dir, "DISCORD_OAUTH_REDIRECT_URI", "example-redirect-uri");
  const lines = readEnvLines(join(dir, ".env"));
  assert.deepEqual(lines, [
    `DISCORD_OAUTH_CLIENT_ID=${SYNTHETIC_DISCORD_ID}`,
    "DISCORD_OAUTH_REDIRECT_URI=example-redirect-uri",
    "",
  ]);
  rmSync(dir, { recursive: true, force: true });
});

test("updateEnvFileValue: updating an EXISTING key in place still adds no stray blank line", async () => {
  const dir = mkdtempSync(join(tmpdir(), "envfile-"));
  writeFileSync(join(dir, ".env"), "A=1\nB=2\n");
  await updateEnvFileValue(dir, "B", "22");
  const lines = readEnvLines(join(dir, ".env"));
  assert.deepEqual(lines, ["A=1", "B=22", ""]);
  rmSync(dir, { recursive: true, force: true });
});

test("updateEnvFileValue: a deliberate blank line BETWEEN existing keys (not at EOF) is preserved, not collapsed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "envfile-"));
  writeFileSync(join(dir, ".env"), "# Section one\nA=1\n\n# Section two\nB=2\n");
  await updateEnvFileValue(dir, "C", "3");
  const lines = readEnvLines(join(dir, ".env"));
  assert.deepEqual(lines, ["# Section one", "A=1", "", "# Section two", "B=2", "C=3", ""]);
  rmSync(dir, { recursive: true, force: true });
});

test("updateEnvFileValue: a file with multiple stray trailing blank lines is normalized to exactly one on write", async () => {
  const dir = mkdtempSync(join(tmpdir(), "envfile-"));
  writeFileSync(join(dir, ".env"), "A=1\n\n\n");
  await updateEnvFileValue(dir, "B", "2");
  const lines = readEnvLines(join(dir, ".env"));
  assert.deepEqual(lines, ["A=1", "B=2", ""]);
  rmSync(dir, { recursive: true, force: true });
});

// Two concurrent requests each writing a different key must not race --
// whichever write used to land second silently discarded the first, since
// each did an independent read -> mutate -> write with no serialization.
test("updateEnvFileValue: two concurrent single-key writes (not awaited before the second starts) both survive, in the shared queue's order", async () => {
  const dir = mkdtempSync(join(tmpdir(), "envfile-"));
  writeFileSync(join(dir, ".env"), "EXISTING=1\n");
  // Deliberately not awaited individually -- this is the exact shape of two
  // concurrent HTTP requests each calling updateEnvFileValue without knowing
  // about the other.
  const first = updateEnvFileValue(dir, "FIRST", "a");
  const second = updateEnvFileValue(dir, "SECOND", "b");
  await Promise.all([first, second]);
  const lines = readEnvLines(join(dir, ".env"));
  assert.equal(lines.includes("FIRST=a"), true);
  assert.equal(lines.includes("SECOND=b"), true);
  assert.equal(lines.includes("EXISTING=1"), true);
  rmSync(dir, { recursive: true, force: true });
});

// The write-race's more dangerous shape: a multi-key "transaction" (the
// wizard's role-mapping save, or the Discord OAuth disable/forget) racing
// against a single unrelated key write from a different request. Before
// updateEnvFileValues existed, a caller writing N keys in a loop of
// updateEnvFileValue calls could have another request's write land BETWEEN
// two of its own iterations.
test("updateEnvFileValues: a multi-key bulk write is one atomic operation, immune to an interleaved single-key write from a different caller", async () => {
  const dir = mkdtempSync(join(tmpdir(), "envfile-"));
  writeFileSync(join(dir, ".env"), "EXISTING=1\n");
  const bulk = updateEnvFileValues(dir, {
    DISCORD_HOME_GUILD_ID: "1",
    DISCORD_CONSOLE_ADMIN_ROLE_IDS: "2",
    DISCORD_CONSOLE_MODERATOR_ROLE_IDS: "3",
  });
  const unrelated = updateEnvFileValue(dir, "UNRELATED_KEY", "z");
  await Promise.all([bulk, unrelated]);
  const lines = readEnvLines(join(dir, ".env"));
  assert.equal(lines.includes("DISCORD_HOME_GUILD_ID=1"), true);
  assert.equal(lines.includes("DISCORD_CONSOLE_ADMIN_ROLE_IDS=2"), true);
  assert.equal(lines.includes("DISCORD_CONSOLE_MODERATOR_ROLE_IDS=3"), true);
  assert.equal(lines.includes("UNRELATED_KEY=z"), true);
  assert.equal(lines.includes("EXISTING=1"), true);
  rmSync(dir, { recursive: true, force: true });
});

test("updateEnvFileValues: updating an existing key and adding a new one in the same call inserts no stray blank line", async () => {
  const dir = mkdtempSync(join(tmpdir(), "envfile-"));
  writeFileSync(join(dir, ".env"), "A=1\nB=2\n");
  await updateEnvFileValues(dir, { B: "22", C: "3" });
  const lines = readEnvLines(join(dir, ".env"));
  assert.deepEqual(lines, ["A=1", "B=22", "C=3", ""]);
  rmSync(dir, { recursive: true, force: true });
});

// A rejected write (e.g. a filesystem error) must not wedge the shared queue
// for every writer after it.
test("updateEnvFileValue: a failed write does not block a subsequent write from a different caller", async () => {
  const dir = mkdtempSync(join(tmpdir(), "envfile-"));
  const missingDir = join(dir, "does-not-exist");
  await assert.rejects(() => updateEnvFileValue(missingDir, "A", "1"));
  // The queue must still be usable afterward, against a real directory.
  await updateEnvFileValue(dir, "B", "2");
  const lines = readEnvLines(join(dir, ".env"));
  assert.deepEqual(lines, ["B=2", ""]);
  rmSync(dir, { recursive: true, force: true });
});

// The write goes to a uniquely-named temp file that is then renamed over .env,
// so a kill or crash mid-write cannot leave .env truncated. These tests pin
// that guarantee.

test("updateEnvFileValues: writes via a temp file + rename, leaving no leftover temp artifact behind", async () => {
  const dir = mkdtempSync(join(tmpdir(), "envfile-"));
  const envPath = join(dir, ".env");
  writeFileSync(envPath, "EXISTING_KEY=1\n");
  await updateEnvFileValues(dir, { NEW_KEY: "2" });
  const lines = readEnvLines(envPath);
  assert.deepEqual(lines, ["EXISTING_KEY=1", "NEW_KEY=2", ""]);
  const leftoverTempFiles = readdirSync(dir).filter((name) => name.includes(".tmp"));
  assert.deepEqual(leftoverTempFiles, []);
  rmSync(dir, { recursive: true, force: true });
});

test("updateEnvFileValues: a write that fails before the rename step leaves the existing .env completely untouched", async () => {
  const dir = mkdtempSync(join(tmpdir(), "envfile-"));
  const envPath = join(dir, ".env");
  writeFileSync(envPath, "DUNE_DB_PASSWORD=original-secret\n");
  // Force the temp-file write step to fail by pre-creating its exact path as
  // a directory -- writeFileSync throws EISDIR before ever opening the real
  // .env file, standing in for a crash/kill/disk-full mid-write.
  const tempPath = `${envPath}.${process.pid}.tmp`;
  mkdirSync(tempPath);
  await assert.rejects(() => updateEnvFileValues(dir, { DUNE_DB_PASSWORD: "new-secret" }));
  assert.equal(readFileSync(envPath, "utf8"), "DUNE_DB_PASSWORD=original-secret\n");
  rmSync(dir, { recursive: true, force: true });
});

// A chmodSync failure on the temp file must not abort the write: an abort
// before the rename would leave .env unchanged after a caller's earlier side
// effect (the database password route rotates the live password first) had
// already completed.
//
// node:fs's chmodSync is a non-configurable built-in export -- t.mock.method
// cannot redefine it directly (Node throws "Cannot redefine property"). Uses
// t.mock.module instead, which intercepts resolution of the "node:fs"
// specifier -- so envFile.js must be re-imported (cache-busted) AFTER the
// mock is registered; the module-level import at the top of this file was
// already bound to the real node:fs before this test runs. t.mock.module
// itself only exists behind the (Node >=22.3) --experimental-test-module-
// mocks flag -- CI's api-tests job passes it explicitly (ci.yml); a plain
// local `npm test` (package.json intentionally stays flag-free, matching
// this package's engines: >=18.19.0 promise) skips this one test rather
// than crashing the whole suite on an older/unflagged Node.
test("updateEnvFileValues: a chmodSync failure on the temp file does not prevent the write from completing", async (t) => {
  if (typeof t.mock.module !== "function") {
    t.skip("requires node --experimental-test-module-mocks (Node >=22.3); CI's api-tests job runs it, a plain local `npm test` does not");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "envfile-"));
  const envPath = join(dir, ".env");
  writeFileSync(envPath, "EXISTING=1\n");
  t.mock.module("node:fs", {
    namedExports: {
      ...fsModule,
      chmodSync: () => { throw new Error("EPERM: simulated restrictive filesystem/container mount"); },
    },
  });
  const isolated = await import(`../src/services/envFile.js?chmod-failure-test=${Date.now()}`);
  await isolated.updateEnvFileValues(dir, { NEW_KEY: "2" });
  const lines = readEnvLines(envPath);
  assert.deepEqual(lines, ["EXISTING=1", "NEW_KEY=2", ""]);
  const leftoverTempFiles = readdirSync(dir).filter((name) => name.includes(".tmp"));
  assert.deepEqual(leftoverTempFiles, [], "the rename must still have run, leaving no orphaned temp file");
  rmSync(dir, { recursive: true, force: true });
});

test("updateEnvFileValues: every line of a duplicated key takes the new value", async () => {
  const dir = mkdtempSync(join(tmpdir(), "envfile-duplicate-"));
  try {
    writeFileSync(join(dir, ".env"), "FLAG=1\nOTHER=x\nFLAG=1\n");
    await updateEnvFileValues(dir, { FLAG: "0", ADDED: "2" });
    assert.equal(readFileSync(join(dir, ".env"), "utf8"), "FLAG=0\nOTHER=x\nFLAG=0\nADDED=2\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("isSafeRedirectUri accepts ordinary redirect URLs", () => {
  for (const uri of [
    "https://console.example.com/api/auth/discord/callback",
    "http://127.0.0.1:8080/api/auth/discord/callback",
    "https://example.com/cb?next=%2Fhome&a=1#frag",
    "https://sub.example.co.uk:8443/a_b-c.d~e/+x"
  ]) assert.equal(isSafeRedirectUri(uri), true, uri);
});

test("isSafeRedirectUri refuses anything the shell would act on when .env is sourced", () => {
  for (const uri of [
    "https://x.example/$(touch pwned)",
    "https://x.example/`id`",
    "https://x.example/${HOME}",
    "https://x.example/$HOME",
    'https://x.example/"; id; "',
    "https://x.example/a b",
    "https://x.example/a\\b",
    "https://x.example/a\nb",
    "https://x.example/a;b",
    "https://x.example/a|b",
    "https://x.example/a'b",
    "javascript:alert(1)",
    "ftp://x.example/",
    "https://user:pass@x.example/",
    "https://",
    "",
    `https://x.example/${"a".repeat(2100)}`
  ]) assert.equal(isSafeRedirectUri(uri), false, JSON.stringify(uri));
});

// File mode bits are not meaningful on Windows.
const posix = process.platform !== "win32";

test("updating an existing .env keeps its file mode", { skip: !posix }, async () => {
  const root = mkdtempSync(join(tmpdir(), "envfile-mode-"));
  try {
    const envPath = join(root, ".env");
    writeFileSync(envPath, "A=1\n");
    chmodSync(envPath, 0o600);
    await updateEnvFileValue(root, "B", "two");
    assert.equal(statSync(envPath).mode & 0o777, 0o600);
    assert.match(readFileSync(envPath, "utf8"), /^A=1\n(?:\n)?B=two\n$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a newly created .env gets the default mode", { skip: !posix }, async () => {
  const root = mkdtempSync(join(tmpdir(), "envfile-mode-new-"));
  try {
    await updateEnvFileValue(root, "A", "1");
    assert.equal(statSync(join(root, ".env")).mode & 0o777, 0o644);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A 0640 .env (group-readable) must also survive a rewrite untouched, not only 0600,
// and the multi-entry path must keep it too.
test("updating an existing 0640 .env keeps 0640", { skip: !posix }, async () => {
  const root = mkdtempSync(join(tmpdir(), "envfile-mode-640-"));
  try {
    const envPath = join(root, ".env");
    writeFileSync(envPath, "A=1\n");
    chmodSync(envPath, 0o640);
    await updateEnvFileValue(root, "B", "two");
    assert.equal(statSync(envPath).mode & 0o777, 0o640);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("updateEnvFileValues with several entries keeps the mode and leaves no temp file", { skip: !posix }, async () => {
  const root = mkdtempSync(join(tmpdir(), "envfile-mode-multi-"));
  try {
    const envPath = join(root, ".env");
    writeFileSync(envPath, "A=1\nB=2\n");
    chmodSync(envPath, 0o600);
    await updateEnvFileValues(root, { A: "10", C: "3", D: "4" });
    assert.equal(statSync(envPath).mode & 0o777, 0o600);
    assert.equal(readFileSync(envPath, "utf8"), "A=10\nB=2\nC=3\nD=4\n");
    assert.deepEqual(readdirSync(root).filter((name) => name.includes(".tmp")), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// These two need node:fs replaced (renameSync cannot be made to fail on a plain
// filesystem for a regular file), so like the chmod test above they need
// --experimental-test-module-mocks and skip without it.
test("updateEnvFileValues: when the rename fails the temp file is removed and .env is untouched", { skip: !posix }, async (t) => {
  if (typeof t.mock.module !== "function") {
    t.skip("requires node --experimental-test-module-mocks (Node >=22.3)");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "envfile-rename-fail-"));
  try {
    const envPath = join(root, ".env");
    writeFileSync(envPath, "SECRET=original\n");
    t.mock.module("node:fs", {
      namedExports: {
        ...fsModule,
        renameSync: () => { throw new Error("EXDEV: simulated rename failure"); },
      },
    });
    const isolated = await import(`../src/services/envFile.js?rename-failure-test=${Date.now()}`);
    await assert.rejects(() => isolated.updateEnvFileValues(root, { SECRET: "new" }), /simulated rename failure/);
    assert.equal(readFileSync(envPath, "utf8"), "SECRET=original\n");
    assert.deepEqual(readdirSync(root).filter((name) => name.includes(".tmp")), [], "the temp file must not be left behind");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("updateEnvFileValues: the new file is given the existing .env's owner, and a chown failure does not abort the write", { skip: !posix }, async (t) => {
  if (typeof t.mock.module !== "function") {
    t.skip("requires node --experimental-test-module-mocks (Node >=22.3)");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "envfile-chown-"));
  try {
    const envPath = join(root, ".env");
    writeFileSync(envPath, "A=1\n");
    const owner = statSync(envPath);
    const calls = [];
    let failChown = false;
    t.mock.module("node:fs", {
      namedExports: {
        ...fsModule,
        chownSync: (path, uid, gid) => {
          calls.push([path, uid, gid]);
          if (failChown) throw new Error("EPERM: simulated");
        },
      },
    });
    const isolated = await import(`../src/services/envFile.js?chown-test=${Date.now()}`);
    await isolated.updateEnvFileValues(root, { B: "2" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0].startsWith(envPath), true, "chown targets the temp file next to .env");
    assert.deepEqual(calls[0].slice(1), [owner.uid, owner.gid]);
    failChown = true;
    await isolated.updateEnvFileValues(root, { C: "3" });
    assert.equal(readFileSync(envPath, "utf8"), "A=1\nB=2\nC=3\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A write that fails part-way (a full disk) must not leave the secrets-bearing
// temp file behind: the write has to sit inside the block that removes it.
test("updateEnvFileValues: a partial write failure (ENOSPC) removes the temp file and leaves .env untouched", { skip: !posix }, async (t) => {
  if (typeof t.mock.module !== "function") {
    t.skip("requires node --experimental-test-module-mocks (Node >=22.3)");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "envfile-enospc-"));
  try {
    const envPath = join(root, ".env");
    writeFileSync(envPath, "SECRET=original\n");
    t.mock.module("node:fs", {
      namedExports: {
        ...fsModule,
        writeFileSync: (path, data, options) => {
          fsModule.writeFileSync(path, "SECRET=par", options);
          const error = new Error("ENOSPC: no space left on device");
          error.code = "ENOSPC";
          throw error;
        },
      },
    });
    const isolated = await import(`../src/services/envFile.js?enospc-test=${Date.now()}`);
    await assert.rejects(() => isolated.updateEnvFileValues(root, { SECRET: "new" }), /ENOSPC/);
    assert.equal(readFileSync(envPath, "utf8"), "SECRET=original\n");
    assert.deepEqual(readdirSync(root).filter((name) => name.includes(".tmp")), [], "the partial temp file must not be left behind");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("updateEnvFileValues: a failed chown logs one warning with the error code only, and no warning when there is no owner to copy", { skip: !posix }, async (t) => {
  if (typeof t.mock.module !== "function") {
    t.skip("requires node --experimental-test-module-mocks (Node >=22.3)");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "envfile-chown-log-"));
  try {
    const envPath = join(root, ".env");
    const warnings = [];
    t.mock.method(console, "warn", (...args) => { warnings.push(args.join(" ")); });
    t.mock.module("node:fs", {
      namedExports: {
        ...fsModule,
        chownSync: () => {
          const error = new Error("EPERM: operation not permitted, secret-value-in-message");
          error.code = "EPERM";
          throw error;
        },
      },
    });
    const isolated = await import(`../src/services/envFile.js?chown-log-test=${Date.now()}`);
    await isolated.updateEnvFileValues(root, { FRESH: "1" });
    assert.deepEqual(warnings, [], "a new file has no owner to copy, so nothing is attempted or logged");
    writeFileSync(envPath, "A=1\n");
    await isolated.updateEnvFileValues(root, { B: "2" });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /chown/);
    assert.match(warnings[0], /EPERM/);
    assert.doesNotMatch(warnings[0], /secret-value-in-message/);
    assert.equal(readFileSync(envPath, "utf8"), "A=1\nB=2\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("updateEnvFileValues: an existing .env that cannot be stat'ed is rewritten as 0600, never widened to 0644", { skip: !posix }, async (t) => {
  if (typeof t.mock.module !== "function") {
    t.skip("requires node --experimental-test-module-mocks (Node >=22.3)");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "envfile-stat-fail-"));
  try {
    const envPath = join(root, ".env");
    writeFileSync(envPath, "A=1\n");
    chmodSync(envPath, 0o600);
    t.mock.module("node:fs", {
      namedExports: {
        ...fsModule,
        statSync: () => {
          const error = new Error("EACCES: simulated");
          error.code = "EACCES";
          throw error;
        },
      },
    });
    const isolated = await import(`../src/services/envFile.js?stat-fail-test=${Date.now()}`);
    await isolated.updateEnvFileValues(root, { B: "2" });
    assert.equal(fsModule.statSync(envPath).mode & 0o777, 0o600);
    assert.equal(readFileSync(envPath, "utf8"), "A=1\nB=2\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("updateEnvFileValues: a failed cleanup unlink is logged by code; a missing temp file is not", { skip: !posix }, async (t) => {
  if (typeof t.mock.module !== "function") {
    t.skip("requires node --experimental-test-module-mocks (Node >=22.3)");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "envfile-unlink-log-"));
  try {
    writeFileSync(join(root, ".env"), "A=1\n");
    const warnings = [];
    t.mock.method(console, "warn", (...args) => { warnings.push(args.join(" ")); });
    let unlinkCode = "EPERM";
    t.mock.module("node:fs", {
      namedExports: {
        ...fsModule,
        renameSync: () => { throw new Error("EXDEV: simulated rename failure"); },
        unlinkSync: () => {
          const error = new Error(`${unlinkCode}: simulated`);
          error.code = unlinkCode;
          throw error;
        },
      },
    });
    const isolated = await import(`../src/services/envFile.js?unlink-log-test=${Date.now()}`);
    await assert.rejects(() => isolated.updateEnvFileValues(root, { B: "2" }), /EXDEV/);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /unlink/);
    assert.match(warnings[0], /EPERM/);
    unlinkCode = "ENOENT";
    await assert.rejects(() => isolated.updateEnvFileValues(root, { B: "2" }), /EXDEV/);
    assert.equal(warnings.length, 1, "ENOENT means the temp file is already gone and is not logged");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
