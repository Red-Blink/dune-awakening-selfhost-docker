import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConsoleBuildId } from "../src/config.js";
import { startTestConsole } from "../test-support/consoleHttp.js";

// #1790: `dune console restart` asks whether the answering build is the one it just started. /api/health is
// unauthenticated, so it never names a version or build id (the signed-out auth state does not either);
// it only answers whether the id the caller sends matches.
test("/api/health answers only whether the sent build id matches and never names a build", { timeout: 30000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "dune-console-health-"));
  const staticDir = join(root, "dist");
  await mkdir(staticDir);
  await writeFile(join(staticDir, "index.html"), '<script src="/assets/index-abc123.js"></script>');
  const { ready, stop } = startTestConsole({
    NODE_ENV: "test", DUNE_DOCKER_DIR: root, ADMIN_MOCK_MODE: "1", ADMIN_PASSWORD: "Dummy-Console-Password-123",
    ADMIN_AUTH_DISABLED: "0", ADMIN_ALLOWED_IPS: "", ADMIN_SECURE_COOKIES: "0", ADMIN_STATIC_DIR: staticDir
  });
  try {
    const base = await ready;
    const id = readConsoleBuildId(staticDir);
    assert.match(id, /^[0-9a-f]{16}$/);
    const plain = await fetch(`${base}/api/health`).then(r => r.json());
    assert.equal(plain.ok, true);
    assert.equal("match" in plain, false);
    for (const body of [plain, await fetch(`${base}/api/health?build=${id}`).then(r => r.json()), await fetch(`${base}/api/health?build=0000000000000000`).then(r => r.json())]) {
      assert.equal("version" in body, false, "no version in the unauthenticated body");
      assert.equal("buildId" in body, false, "no build id in the unauthenticated body");
      assert.equal(JSON.stringify(body).includes(id), false);
    }
    assert.equal((await fetch(`${base}/api/health?build=${id}`).then(r => r.json())).match, true);
    assert.equal((await fetch(`${base}/api/health?build=0000000000000000`).then(r => r.json())).match, false);
    assert.equal((await fetch(`${base}/api/health?build=${"a".repeat(500)}`).then(r => r.json())).match, false);
    // A different build (another index.html) is a different id, live.
    await writeFile(join(staticDir, "index.html"), '<script src="/assets/index-def456.js"></script>');
    assert.equal((await fetch(`${base}/api/health?build=${id}`).then(r => r.json())).match, false);
    assert.equal((await fetch(`${base}/api/health?build=${readConsoleBuildId(staticDir)}`).then(r => r.json())).match, true);
  } finally {
    await stop();
    await rm(root, { recursive: true, force: true });
  }
});

// Each ?build= answer hashes index.html, and the route is unauthenticated: one address gets a bounded number of
// those a minute. Past it the route still answers {ok:true} (a liveness probe keeps working) without `match`.
test("/api/health bounds the build comparison per address and keeps answering liveness", { timeout: 60000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "dune-console-health-limit-"));
  const staticDir = join(root, "dist");
  await mkdir(staticDir);
  await writeFile(join(staticDir, "index.html"), '<script src="/assets/index-abc123.js"></script>');
  const { ready, stop } = startTestConsole({
    NODE_ENV: "test", DUNE_DOCKER_DIR: root, ADMIN_MOCK_MODE: "1", ADMIN_PASSWORD: "Dummy-Console-Password-123",
    ADMIN_AUTH_DISABLED: "0", ADMIN_ALLOWED_IPS: "", ADMIN_SECURE_COOKIES: "0", ADMIN_STATIC_DIR: staticDir
  });
  try {
    const base = await ready;
    const id = readConsoleBuildId(staticDir);
    let withMatch = 0;
    let withoutMatch = 0;
    for (let i = 0; i < 140; i += 1) {
      const res = await fetch(`${base}/api/health?build=${id}`);
      assert.equal(res.status, 200, "always a liveness answer");
      const body = await res.json();
      assert.equal(body.ok, true);
      if ("match" in body) withMatch += 1; else withoutMatch += 1;
    }
    assert.equal(withMatch, 120, "the first 120 a minute are compared");
    assert.equal(withoutMatch, 20, "the rest only say the console is up");
  } finally {
    await stop();
    await rm(root, { recursive: true, force: true });
  }
});
