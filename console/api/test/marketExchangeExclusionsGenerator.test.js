// The generator that writes runtime/data/market-exchange-exclusions.json from the game's private item table (#1649).
// It runs as a command, so these tests run it as one, with temporary input and output files.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../../scripts/market-exchange-exclusions.mjs", import.meta.url));

function withFiles(run) {
  const dir = mkdtempSync(join(tmpdir(), "market-exclusions-gen-"));
  try {
    const game = [
      { id: "Tagged_01", tags: ["Items.ExcludeFromExchange"] },
      { id: "GrantX_02", tags: ["Items.HideFromExchange", "Other"] },
      { id: "Plain", tags: ["Items.Something"] },
      { id: "GameOnly", tags: ["Items.ExcludeFromExchange"] }
    ];
    const catalog = [{ id: "Tagged_01" }, { id: "GrantX2", grantId: "GrantX_02" }, { id: "Plain" }, { id: "NotInGame" }];
    writeFileSync(join(dir, "game.json"), JSON.stringify(game));
    writeFileSync(join(dir, "catalog.json"), JSON.stringify(catalog));
    writeFileSync(join(dir, "out.json"), JSON.stringify({ consoleAdditions: [{ id: "ProcessedIce", reason: "Console addition: currency" }] }));
    const generate = (...extra) => spawnSync(process.execPath, [SCRIPT, "--items", join(dir, "game.json"), "--catalog", join(dir, "catalog.json"), "--out", join(dir, "out.json"), "--build", "9.9.9", ...extra], { encoding: "utf8" });
    return run({ dir, generate, read: () => JSON.parse(readFileSync(join(dir, "out.json"), "utf8")) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the generator keeps catalog ids only, records the grant id of an item it matched through one, and keeps the Console additions", () => {
  withFiles(({ generate, read }) => {
    const run = generate();
    assert.equal(run.status, 0, run.stderr);
    const out = read();
    assert.deepEqual(out.game, ["GrantX2", "Tagged_01"], "catalog ids, sorted; the game-only id is not a catalog id");
    assert.deepEqual(out.gameGrantIds, ["GrantX_02"], "the game id that matched through a grant id is recorded separately");
    assert.equal(out.provenance.gameBuild, "9.9.9");
    assert.equal(out.provenance.gameCount, 2);
    assert.deepEqual(out.consoleAdditions.map((entry) => entry.id), ["ProcessedIce"]);
  });
});

test("the generator writes atomically and --check reports a stale or a current file", () => {
  withFiles(({ dir, generate }) => {
    assert.equal(generate("--check").status, 1, "a file that was never generated is stale");
    assert.equal(generate().status, 0);
    assert.deepEqual(readdirSync(dir).sort(), ["catalog.json", "game.json", "out.json"], "no temporary file is left behind");
    assert.equal(generate("--check").status, 0);
    writeFileSync(join(dir, "game.json"), JSON.stringify([{ id: "Tagged_01", tags: [] }]));
    assert.equal(generate("--check").status, 1, "a changed game table makes the file stale");
  });
});
