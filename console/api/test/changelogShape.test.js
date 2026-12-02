// A script that inserts a CHANGELOG entry with `text.find(marker) + len(marker)` writes at
// offset len(marker) - 1 when the marker is missing (10 for "### Added\n\n"), which split the
// "# Changelog" title across a pasted entry in several commits on 2026-12-01 and 2026-12-02.
// This gate fails such a change before it merges.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const changelog = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../CHANGELOG.md"), "utf8");

test("CHANGELOG.md starts with its own title line, untouched", () => {
  assert.match(changelog, /^# Changelog\r?\n/, "line 1 must be exactly '# Changelog'; an entry was inserted into it");
});

test("no CHANGELOG line is a title fragment followed by an entry", () => {
  const broken = changelog.split(/\r?\n/).filter((line) => /^# Changelo.+/.test(line) && line !== "# Changelog");
  assert.deepEqual(broken, []);
});

test("every entry line sits under a heading", () => {
  const lines = changelog.split(/\r?\n/);
  const firstEntry = lines.findIndex((line) => line.startsWith("- "));
  const firstHeading = lines.findIndex((line, i) => i > 0 && line.startsWith("## "));
  assert.ok(firstEntry === -1 || firstHeading !== -1 && firstHeading < firstEntry, "an entry appears before the first section heading");
});
