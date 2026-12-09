import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const docsRoot = join(repoRoot, "docs");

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
