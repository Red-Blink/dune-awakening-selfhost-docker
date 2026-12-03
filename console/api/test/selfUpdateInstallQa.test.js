import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (name) => readFileSync(join(repoRoot, "runtime/scripts", name), "utf8").replace(/\r\n/g, "\n");

// Runs the install-qa branch as the script would, with every function the script
// (or the library it sources) defines replaced by one that only prints its name.
// A name nobody defines stays undefined, as it would in a real run.
function replayInstallQa(extraStubs = []) {
  const source = read("self-update.sh");
  const branch = /\n {2}install-qa\)\n([\s\S]*?)\n {4};;\n/.exec(source)?.[1];
  assert.ok(branch, "install-qa branch found");
  const defined = [source, read("compose-project.sh")]
    .flatMap((text) => [...text.matchAll(/^([A-Za-z_]\w*)\(\) \{/gm)].map((match) => match[1]));
  const stubs = [...defined, ...extraStubs].map((name) => `${name}() { echo ${name}; }`).join("\n");
  const script = `set -euo pipefail\nROOT_DIR=. DUNE_COMPOSE_PROJECT_NAME=test tag=${"a".repeat(40)}\n${stubs}\n${branch}\n`;
  const result = spawnSync("bash", ["-s"], { input: script, encoding: "utf8", timeout: 15000 });
  return { ...result, called: result.stdout.split("\n") };
}

test("install-qa runs through to the success record", () => {
  const result = replayInstallQa();

  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.called.includes("rebuild_web_console_after_update"));
  assert.ok(result.called.includes("self_update_finish_success"));
});

test("install-qa runs the role ID migration when the script defines it", () => {
  const result = replayInstallQa(["migrate_discord_role_ids_env"]);

  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.called.includes("migrate_discord_role_ids_env"));
});
