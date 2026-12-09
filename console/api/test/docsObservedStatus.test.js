import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const docsRoot = join(repoRoot, "docs");

// A doc marked "Observed" describes the closed-source game as one build showed
// it and says "Re-verify after a game update" (docs/README.md). Nothing made that
// happen, so these docs went stale silently. The newest supported game build is
// the newest numbered folder under patches/experimental-tanks/, which gains one
// folder per game build the project supports.
function newestGameBuild() {
  const builds = readdirSync(join(repoRoot, "patches/experimental-tanks"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name))
    .map((entry) => Number(entry.name));
  assert.ok(builds.length > 0, "patches/experimental-tanks has no numbered build folders");
  return Math.max(...builds);
}

function markdownFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "archive" ? [] : markdownFiles(path);
    return entry.name.endsWith(".md") ? [path] : [];
  });
}

function statusLine(file) {
  return readFileSync(file, "utf8").split(/\r?\n/).slice(0, 8).find((line) => line.startsWith("**Status:**")) || "";
}

const OBSERVED = /^\*\*Status:\*\* Observed — verified against game build (\d+)(?:-\d+-shipping)? \([A-Z][a-z]+ \d{4}\)\. Re-verify after a game update\.$/;

test("Observed docs use the documented status format", () => {
  const malformed = markdownFiles(docsRoot)
    .filter((file) => statusLine(file).startsWith("**Status:** Observed") && !OBSERVED.test(statusLine(file)))
    .map((file) => relative(repoRoot, file).replaceAll("\\", "/"));
  assert.deepEqual(malformed, [], "Use: **Status:** Observed — verified against game build <build> (<Month Year>). Re-verify after a game update.");
});

test("Observed docs are verified against the newest supported game build", () => {
  const newest = newestGameBuild();
  const stale = markdownFiles(docsRoot)
    .map((file) => ({ file: relative(repoRoot, file).replaceAll("\\", "/"), match: OBSERVED.exec(statusLine(file)) }))
    .filter(({ match }) => match && Number(match[1]) < newest)
    .map(({ file, match }) => `${file} (verified against ${match[1]})`);
  assert.deepEqual(stale, [], `Re-verify these docs against game build ${newest} and update their Status line`);
});
