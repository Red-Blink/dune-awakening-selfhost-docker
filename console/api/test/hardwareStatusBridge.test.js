import test from "node:test";
import { startTestConsole } from "../test-support/consoleHttp.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";


function writeAddon(repoRoot, id, approvedPermissions) {
  const addonDir = join(repoRoot, "runtime/addons/installed", id);
  mkdirSync(join(addonDir, "web"), { recursive: true });
  writeFileSync(join(addonDir, "web/index.html"), "<!doctype html><title>Test</title>");
  writeFileSync(join(addonDir, "addon.json"), JSON.stringify({
    schemaVersion: 1,
    id,
    name: id,
    description: "Hardware bridge test addon",
    author: "Test",
    version: "1.0.0",
    type: "ui",
    entry: { navigation: "Test", path: "web/index.html" },
    permissions: { server: ["status"] }
  }));
  return { enabled: true, approvedPermissions };
}

function makeRepoRoot() {
  const repoRoot = mkdtempSync(join(tmpdir(), "dune-hardware-bridge-http-"));
  mkdirSync(join(repoRoot, "console/web/dist"), { recursive: true });
  const state = {
    "hardware-allowed": writeAddon(repoRoot, "hardware-allowed", ["server:status"]),
    "hardware-unapproved": writeAddon(repoRoot, "hardware-unapproved", [])
  };
  writeFileSync(join(repoRoot, "runtime/addons/state.json"), JSON.stringify(state));
  return repoRoot;
}

function startServer(repoRoot) {
  return startTestConsole({
    DUNE_DOCKER_DIR: repoRoot,
    ADMIN_AUTH_DISABLED: "1",
    ADMIN_MOCK_MODE: "1",
    ADMIN_AUTO_START_STACK_ON_BOOT: "0",
    ADMIN_STATIC_DIR: join(repoRoot, "console/web/dist")
  });
}

async function bridge(base, addonId, action) {
  const response = await fetch(`${base}/api/addons/installed/${addonId}/bridge`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action })
  });
  return { status: response.status, body: await response.json() };
}

test("server.hardware.status bridge is core-owned and permission gated", async (t) => {
  const repoRoot = makeRepoRoot();
  const { ready, stop } = startServer(repoRoot);
  try {
    const base = await ready;

    await t.test("returns the stable hardware status contract", async () => {
      const { status, body } = await bridge(base, "hardware-allowed", "server.hardware.status");
      assert.equal(status, 200);
      assert.equal(body.ok, true);
      assert.equal(body.result.version, 3);
      assert.equal(typeof body.result.sampled_at, "string");
      assert.ok(Array.isArray(body.result.temperatures));
      assert.ok(Array.isArray(body.result.fans));
      assert.equal(typeof body.result.cpu, "object");
      assert.ok(Array.isArray(body.result.storage));
      assert.ok(Array.isArray(body.result.filesystems));
      assert.ok(Array.isArray(body.result.network));
      assert.equal(typeof body.result.memory.total_kb, "number");
      assert.equal(typeof body.result.swap.total_kb, "number");
      assert.equal(typeof body.result.load.one, "number");
      assert.equal(typeof body.result.uptime_seconds, "number");
    });

    await t.test("refuses an addon without approved server status access", async () => {
      const { status, body } = await bridge(base, "hardware-unapproved", "server.hardware.status");
      assert.equal(status, 500);
      assert.match(body.error, /not approved for server:status/i);
    });

    await t.test("does not add a vendor-specific shell action", async () => {
      const { status, body } = await bridge(base, "hardware-allowed", "fluffyfox.sensors.read");
      assert.equal(status, 400);
      assert.match(body.error, /Unsupported addon action/);
    });
  } finally {
    await stop();
    rmSync(repoRoot, { recursive: true, force: true });
  }
});
