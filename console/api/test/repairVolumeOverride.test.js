import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const API_DIR = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = join(API_DIR, "scripts/repair-volume-override.mjs");

// A closed port: the script gets as far as querying and fails there, which
// proves its imports (and pg) resolved.
const UNREACHABLE_DB = "postgres://repair:repair@127.0.0.1:1/dune";

function runRepair(script, { repoRoot, appDir }) {
  return spawnSync(process.execPath, [script], {
    encoding: "utf8",
    timeout: 60000,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME || tmpdir(),
      DUNE_DOCKER_DIR: repoRoot,
      ADMIN_DATABASE_URL: UNREACHABLE_DB,
      ...(appDir ? { DUNE_CONSOLE_APP_DIR: appDir } : {})
    }
  });
}

test("the volume repair script runs from a checkout that has its own src and node_modules", () => {
  const result = runRepair(SCRIPT, { repoRoot: join(API_DIR, "../..") });
  const output = `${result.stdout}${result.stderr}`;
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(output, /ERR_MODULE_NOT_FOUND|Cannot find (module|package)/);
  assert.match(output, /ECONNREFUSED|connect/i);
});

test("the volume repair script falls back to the console's own copy of src when the checkout has none (installed server)", () => {
  // The installed server bind-mounts the checkout at /repo without
  // node_modules; the image keeps src and node_modules in /app.
  const repo = mkdtempSync(join(tmpdir(), "repair-volume-"));
  mkdirSync(join(repo, "console/api/scripts"), { recursive: true });
  mkdirSync(join(repo, "runtime/data"), { recursive: true });
  copyFileSync(SCRIPT, join(repo, "console/api/scripts/repair-volume-override.mjs"));
  writeFileSync(join(repo, "runtime/data/admin-items.json"), JSON.stringify([{ id: "T2MuaddibComponent", name: "Muad'Dib Corpse", volume: 0.1 }]));
  const result = runRepair(join(repo, "console/api/scripts/repair-volume-override.mjs"), { repoRoot: repo, appDir: API_DIR });
  const output = `${result.stdout}${result.stderr}`;
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(output, /ERR_MODULE_NOT_FOUND|Cannot find (module|package)/);
  assert.match(output, /ECONNREFUSED|connect/i);
});

test("the volume repair script reports a missing console copy instead of hiding it", () => {
  const repo = mkdtempSync(join(tmpdir(), "repair-volume-"));
  mkdirSync(join(repo, "console/api/scripts"), { recursive: true });
  copyFileSync(SCRIPT, join(repo, "console/api/scripts/repair-volume-override.mjs"));
  const result = runRepair(join(repo, "console/api/scripts/repair-volume-override.mjs"), { repoRoot: repo, appDir: join(repo, "nowhere") });
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /ERR_MODULE_NOT_FOUND|Cannot find/);
});
