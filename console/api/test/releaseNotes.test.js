import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createShortCache } from "../src/services/shortCache.js";
import { currentReleaseNotes, fetchReleaseNotes, parseReleaseNotes, readReleaseNotes, releaseTag } from "../src/services/releaseNotes.js";

test("reads the version and the plain text of each change, without the thanks", () => {
  assert.deepEqual(parseReleaseNotes("# Patch Notes v1.4.60\n\n## Improved\n\n- Faster **maps** on [the site](https://example.com/).\n\n## Community Contributions\n\n- Thanks to someone\n\n## Fixed\n- Second"),
    { version: "v1.4.60", notes: ["Faster maps on the site.", "Second"] });
});

test("an installation without the file reports nothing instead of failing", () => {
  assert.deepEqual(readReleaseNotes("/nonexistent-console-root"), { version: "", notes: [] });
});

const answer = (tag, body = "## Fixes\n\n- A fix.") => ({ ok: true, text: async () => JSON.stringify({ tag_name: tag, body }) });

test("reads the notes of the asked release and of the latest one from GitHub", async () => {
  const asked = [];
  const github = async (address) => { asked.push(address.split("/releases/")[1]); return answer("v1.4.83"); };
  assert.deepEqual(await fetchReleaseNotes("v1.4.83", github), { version: "v1.4.83", notes: ["A fix."] });
  await fetchReleaseNotes("", github);
  assert.deepEqual(asked, ["tags/v1.4.83", "latest"]);
});

test("asks again as soon as another version is current, and only then", async () => {
  let reads = 0;
  const options = { cache: createShortCache({ ttlMs: 60_000 }), fetchImpl: async (address) => { reads += 1; return answer(address.split("/").pop()); } };
  assert.equal((await currentReleaseNotes("/none", "1.4.83", options)).version, "v1.4.83");
  await currentReleaseNotes("/none", "v1.4.83", options);
  assert.equal(reads, 1);
  assert.equal((await currentReleaseNotes("/none", "v1.4.84", options)).version, "v1.4.84");
});

test("shows no notes instead of those of an older release when GitHub cannot be reached", async () => {
  const root = mkdtempSync(join(tmpdir(), "release-notes-"));
  writeFileSync(join(root, "RELEASE_NOTES.md"), "# Patch Notes v1.4.60\n\n- Old change.\n");
  const offline = () => ({ cache: createShortCache({ ttlMs: 60_000 }), fetchImpl: async () => { throw new Error("offline"); } });
  assert.deepEqual(await currentReleaseNotes(root, "v1.4.83", offline()), { version: "", notes: [] });
  assert.deepEqual((await currentReleaseNotes(root, "v1.4.60", offline())).notes, ["Old change."]);
});

test("a build that is not a release never reaches the address", () => {
  assert.equal(releaseTag("1.4.83"), "v1.4.83");
  for (const value of ["main-ab12cd3", "../../other", "v1.4.83/x", "", null]) assert.equal(releaseTag(value), "");
});
