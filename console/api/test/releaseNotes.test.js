import assert from "node:assert/strict";
import test from "node:test";
import { parseReleaseNotes, readReleaseNotes } from "../src/services/releaseNotes.js";

test("reads the version and the plain text of each change, without the thanks", () => {
  assert.deepEqual(parseReleaseNotes("# Patch Notes v1.4.60\n\n## Improved\n\n- Faster **maps** on [the site](https://example.com/).\n\n## Community Contributions\n\n- Thanks to someone\n\n## Fixed\n- Second"),
    { version: "v1.4.60", notes: ["Faster maps on the site.", "Second"] });
});

test("an installation without the file reports nothing instead of failing", () => {
  assert.deepEqual(readReleaseNotes("/nonexistent-console-root"), { version: "", notes: [] });
});
