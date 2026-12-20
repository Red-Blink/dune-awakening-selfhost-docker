import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConsoleBuildId } from "../src/config.js";
import { startTestConsole } from "../test-support/consoleHttp.js";

// #1790: /api/health names the build that answers, so `dune console restart` can
// tell the build it just started from an older one holding the port.
test("/api/health reports the build id of the static build the process serves", { timeout: 30000 }, async () => {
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
    const first = await fetch(`${base}/api/health`).then(r => r.json());
    assert.equal(first.ok, true);
    assert.equal(first.buildId, readConsoleBuildId(staticDir));
    assert.match(first.buildId, /^[0-9a-f]{16}$/);
    // A different build (another index.html) reports a different id, live.
    await writeFile(join(staticDir, "index.html"), '<script src="/assets/index-def456.js"></script>');
    const second = await fetch(`${base}/api/health`).then(r => r.json());
    assert.notEqual(second.buildId, first.buildId);
    const state = await fetch(`${base}/api/auth/state`).then(r => r.json());
    assert.equal(state.config.buildId, second.buildId, "health and auth state publish the same build id");
  } finally {
    await stop();
    await rm(root, { recursive: true, force: true });
  }
});
