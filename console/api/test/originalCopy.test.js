// The policy and API key files are copied aside before the console first
// rewrites them in a way that loses content.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApiKeyStore, hashSecret } from "../src/apiKeys.js";
import { DEFAULT_POLICIES, getAllPolicies, loadPolicies, setPolicies } from "../src/policy.js";

const posix = process.platform !== "win32";

const record = (id, scopes) => ({
  id, name: id, scopes, enabled: true, createdAt: "2026-01-01T00:00:00.000Z",
  prefix: `dak_${id}`, hash: hashSecret(id)
});

async function withKeyFile(content, run) {
  const dir = mkdtempSync(join(tmpdir(), "api-key-copy-"));
  const file = join(dir, "api-keys.json");
  if (content !== null) writeFileSync(file, content, { mode: 0o644 });
  const lines = [];
  const { warn, log } = console;
  console.warn = (message) => lines.push(String(message));
  console.log = (message) => lines.push(String(message));
  try {
    await run({ file, copy: `${file}.original`, lines });
  } finally {
    console.warn = warn;
    console.log = log;
    rmSync(dir, { recursive: true, force: true });
  }
}

const stored = (...keys) => JSON.stringify({ version: 1, keys });

for (const [label, content] of [
  ["a listed action", stored(record("aaaaaaaa", { backups: ["backups:delete", "backups:read", "backups:restore"] }))],
  ["a whole namespace", stored(record("aaaaaaaa", { backups: ["backups:restore"] }))],
  ["a level", stored(record("aaaaaaaa", { logs: "write" }))],
  ["a scope map of the wrong shape", stored(record("aaaaaaaa", ["backups:read"]))],
  ["a record", stored(record("aaaaaaaa", { logs: "read" }), { name: "no id" })]
]) {
  test(`the first save that drops ${label} copies the original file first`, () =>
    withKeyFile(content, async ({ file, copy, lines }) => {
      const store = createApiKeyStore({ file });
      assert.equal(readFileSync(file, "utf8"), content);
      assert.equal(existsSync(copy), false, "nothing is copied until a save");

      await store.create({ name: "new", scopes: { logs: "read" } });
      assert.equal(readFileSync(copy, "utf8"), content);
      assert.notEqual(readFileSync(file, "utf8"), content);
      if (posix) assert.equal(statSync(copy).mode & 0o777, 0o600);
      assert.equal(lines.filter((line) => line.includes(copy)).length, 1, "the log says where the copy is");

      // Neither a later save nor a later start replaces it.
      await store.create({ name: "another", scopes: {} });
      writeFileSync(file, stored(record("bbbbbbbb", { backups: ["backups:restore"] })));
      await createApiKeyStore({ file }).create({ name: "after restart", scopes: {} });
      assert.equal(readFileSync(copy, "utf8"), content);
    }));
}

test("a file that loses nothing is not copied, even when a key is revoked", () =>
  withKeyFile(stored(record("aaaaaaaa", { backups: ["backups:read"], players: "write" })), async ({ file, copy }) => {
    const store = createApiKeyStore({ file });
    await store.create({ name: "new", scopes: { logs: "read" } });
    await store.revoke("aaaaaaaa");
    assert.equal(existsSync(copy), false);
  }));

test("a first install has nothing to copy", () =>
  withKeyFile(null, async ({ file, copy }) => {
    await createApiKeyStore({ file }).create({ name: "new", scopes: {} });
    assert.equal(existsSync(copy), false);
  }));

async function withPolicyFile(content, run) {
  const root = mkdtempSync(join(tmpdir(), "policy-copy-"));
  const file = join(root, "runtime", "generated", "iam-policies.json");
  mkdirSync(join(root, "runtime", "generated"), { recursive: true });
  if (content !== null) writeFileSync(file, content, { mode: 0o644 });
  const lines = [];
  const { warn, log } = console;
  console.warn = (message) => lines.push(String(message));
  console.log = (message) => lines.push(String(message));
  try {
    await run({ root, file, copy: `${file}.original`, lines });
  } finally {
    console.warn = warn;
    console.log = log;
    rmSync(root, { recursive: true, force: true });
    loadPolicies(join(tmpdir(), "policy-copy-no-such-dir"));
  }
}

const doc = (tier, ...actions) => ({ version: 1, tier, statements: [{ Effect: "Allow", Action: actions }] });
// Loading this one rewrites it: the admin tier reaches an owner-only action.
const rewritten = JSON.stringify({ owner: doc("owner", "*"), admin: doc("admin", "server:read", "carepackage:scan") });

test("loading a policy file that gets rewritten copies the original first, once", () =>
  withPolicyFile(rewritten, ({ root, file, copy, lines }) => {
    loadPolicies(root);
    assert.notEqual(readFileSync(file, "utf8"), rewritten);
    assert.equal(readFileSync(copy, "utf8"), rewritten);
    if (posix) assert.equal(statSync(copy).mode & 0o777, 0o600);
    assert.equal(lines.filter((line) => line.includes(copy)).length, 1, "the log says where the copy is");

    const edited = { ...getAllPolicies(), player: doc("player", "server:read") };
    assert.equal(setPolicies(edited, root).ok, true);
    // Another rewrite on a later start still leaves the first copy alone.
    writeFileSync(file, JSON.stringify({ owner: doc("owner", "*"), admin: doc("admin", "storage:mutate") }));
    loadPolicies(root);
    assert.equal(readFileSync(copy, "utf8"), rewritten);
  }));

for (const [label, content] of [
  ["a valid file", JSON.stringify({ owner: doc("owner", "*") })],
  ["a file that is not JSON", "{ not json"]
]) {
  test(`the first save over ${label} copies it first`, () =>
    withPolicyFile(content, ({ root, copy }) => {
      loadPolicies(root);
      assert.equal(existsSync(copy), false, "nothing is copied until a rewrite");
      assert.equal(setPolicies(structuredClone(DEFAULT_POLICIES), root).ok, true);
      assert.equal(readFileSync(copy, "utf8"), content);
    }));
}

test("a policy file the console created is never copied as an original", () =>
  withPolicyFile(null, ({ root, file, copy }) => {
    loadPolicies(root);
    assert.equal(setPolicies(structuredClone(DEFAULT_POLICIES), root).ok, true);
    assert.equal(setPolicies(structuredClone(DEFAULT_POLICIES), root).ok, true);
    assert.equal(existsSync(file), true);
    assert.equal(existsSync(copy), false);
    assert.equal(existsSync(`${file}.no-original`), true);
  }));

test("the policy file is not rewritten when its original cannot be copied",
  { skip: !posix || process.getuid() === 0 }, () =>
    withPolicyFile(rewritten, ({ root, file, copy }) => {
      chmodSync(file, 0o000);
      assert.throws(() => setPolicies(structuredClone(DEFAULT_POLICIES), root), { code: "EACCES" });
      chmodSync(file, 0o600);
      assert.equal(readFileSync(file, "utf8"), rewritten);
      assert.equal(existsSync(copy), false);
    }));
