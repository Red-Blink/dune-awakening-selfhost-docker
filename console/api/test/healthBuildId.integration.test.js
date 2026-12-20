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
