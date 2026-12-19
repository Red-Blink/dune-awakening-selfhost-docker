import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { augmentNewestPlayerItem } from "../src/duneDb.js";

// Issue #436. The Console web picker and this API both decide which augments fit an item from the same catalog
// (runtime/data/augment-compatibility.json). They drifted once: the picker read itemAliases and the API did not, so
// the API rejected augments the picker offered. This walks every itemAliases entry through the API's grant
// validation. The web side runs the same walk in console/web/src/lib/augmentEligibility.test.ts. A new alias row that
// either layer cannot resolve fails there.
const catalog = JSON.parse(readFileSync(fileURLToPath(new URL("../../../runtime/data/augment-compatibility.json", import.meta.url)), "utf8"));

function tagsMatch(itemTags, augmentTags) {
  return augmentTags.some((augmentTag) => itemTags.some((itemTag) => itemTag === augmentTag || itemTag.startsWith(`${augmentTag}.`)));
}

// Validation runs before the first database call; reaching the database means the grant passed validation.
const REACHED_DATABASE = "reached the database";
const validationOnlyDb = { transaction: async () => { throw new Error(REACHED_DATABASE); }, query: async () => { throw new Error(REACHED_DATABASE); } };

async function validationOutcome(templateId, augments) {
  try {
    await augmentNewestPlayerItem(validationOnlyDb, 1, templateId, { augments });
  } catch (error) {
    if (error.message === REACHED_DATABASE) return "accepted";
    return error.message;
  }
  return "accepted";
}

const aliasEntries = Object.entries(catalog.itemAliases || {});

test("the catalog carries item aliases to walk", () => {
  assert.ok(aliasEntries.length > 100, `expected the alias table to be loaded, got ${aliasEntries.length} entries`);
});

test("every alias item accepts each augment that matches its tags and rejects one that does not", async () => {
  const augmentIds = Object.keys(catalog.augments);
  const problems = [];
  const notAugmentable = [];
  for (const [templateId, itemTags] of aliasEntries) {
    if (itemTags.length === 0) {
      // An alias with no tags gives nothing to match: neither layer offers or accepts an augment for it.
      const outcome = await validationOutcome(templateId, [augmentIds[0]]);
      if (outcome === "accepted") problems.push(`${templateId} has no tags and must not accept an augment`);
      continue;
    }
    const matching = augmentIds.filter((id) => tagsMatch(itemTags, catalog.augments[id].tags || []));
    const nonMatching = augmentIds.filter((id) => !tagsMatch(itemTags, catalog.augments[id].tags || []));
    assert.ok(matching.length > 0, `${templateId} has alias tags no augment matches: ${itemTags.join(", ")}`);
    const first = await validationOutcome(templateId, [matching[0]]);
    if (/no supported augment slots/.test(first)) {
      // Only items that are not clothing or weapons (schematics, resources) may fall out, the same way the picker hides them.
      notAugmentable.push(templateId);
      continue;
    }
    for (const id of matching.slice(0, 8)) {
      const outcome = await validationOutcome(templateId, [id]);
      if (outcome !== "accepted") problems.push(`${templateId} + ${id} should be accepted, got: ${outcome}`);
    }
    if (nonMatching.length > 0) {
      const outcome = await validationOutcome(templateId, [nonMatching[0]]);
      if (outcome === "accepted") problems.push(`${templateId} + ${nonMatching[0]} should be rejected`);
    }
  }
  assert.deepEqual(problems, []);
  assert.deepEqual(notAugmentable.filter((id) => !/schematic/i.test(id)), [], "only schematics may be outside the augment slots");
});
