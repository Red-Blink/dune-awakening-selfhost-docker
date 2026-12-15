import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EXCLUSION_DECISIONS, findCoverageGaps } from "../src/services/marketSeedCoverage.js";

// Issue #440: nothing recorded which catalog items the bundled Market Bot seed
// plan leaves out or why, so a game build could lose items from the Exchange
// unnoticed. This is the completeness check: every catalog item is a plan row,
// is covered by a whole-source rule, or is listed with a reason.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const readJson = (path) => JSON.parse(readFileSync(resolve(REPO_ROOT, path), "utf8"));

const catalog = readJson("runtime/data/admin-items.json");
const plan = readJson("runtime/data/market-seed-plan.json");
const exclusions = readJson("runtime/data/market-seed-exclusions.json");

function describe(gaps) {
  const lines = [];
  if (gaps.missing.length) {
    lines.push(`${gaps.missing.length} catalog item(s) are neither a plan row nor in market-seed-exclusions.json: ${gaps.missing.slice(0, 40).join(", ")}${gaps.missing.length > 40 ? ", ..." : ""}`);
    lines.push("Add each to the plan (regenerate it), or list it under a reason in runtime/data/market-seed-exclusions.json. See docs/console/market-seed-coverage.md.");
  }
  lines.push(...gaps.stale, ...gaps.problems);
  if (gaps.planNotInCatalog.length) lines.push(`plan rows with no catalog item: ${gaps.planNotInCatalog.join(", ")}`);
  return lines.join("\n");
}

test("every catalog item is a plan row, covered by a source rule, or listed with a reason", () => {
  const gaps = findCoverageGaps({ catalog, plan, exclusions });
  assert.deepEqual(
    { missing: gaps.missing, stale: gaps.stale, planNotInCatalog: gaps.planNotInCatalog, problems: gaps.problems },
    { missing: [], stale: [], planNotInCatalog: [], problems: [] },
    describe(gaps)
  );
});

test("every exclusion group has a decision and a reason text, and no item sits in two groups", () => {
  assert.ok(Object.keys(exclusions.items).length > 0);
  for (const [code, list] of Object.entries(exclusions.items)) {
    assert.ok(EXCLUSION_DECISIONS.includes(exclusions.reasons[code]?.decision), `group ${code} has a decision`);
    assert.ok(String(exclusions.reasons[code]?.text || "").length > 30, `group ${code} has a real reason`);
    assert.ok(list.length > 0, `group ${code} is not empty`);
    assert.deepEqual([...list].sort(), list, `group ${code} is sorted, so a diff shows what changed`);
  }
  for (const code of Object.keys(exclusions.reasons)) {
    assert.ok(Array.isArray(exclusions.items[code]), `reason ${code} has a list`);
  }
});

const ITEM_EXCLUSIONS = {
  "exchange-category": ["AmmoContainer_Patent", "ComponentsContainer_Patent", "FastRefinery_Patent", "IsotopeGenerator_Patent", "MedicalContainer_Patent", "OreContainer_Patent", "SandContainer_Patent", "SchematicContainer_Patent", "SuperCooler_Patent"],
  "no-source": ["BuggyMining_Polarcap_6_Schematic", "BuggyWaterStorage_1_Schematic", "OrnithopterLightWaterStorage_1_Schematic", "OrnithopterMediumWaterStorage_1_Schematic"],
  "ended-event": ["Halloween_Consumable"]
};

test("building patents, unsourced schematics, and the ended event consumable have explicit exclusions", () => {
  for (const [code, wanted] of Object.entries(ITEM_EXCLUSIONS)) {
    assert.equal(exclusions.reasons[code].decision, "excluded");
    for (const id of wanted) {
      assert.ok(exclusions.items[code].includes(id), `${id} is recorded under ${code}`);
      assert.ok(catalog.some((row) => row.id === id), `${id} is a catalog item`);
      assert.ok(!plan.rows.some((row) => row.template_id === id), `${id} is not a plan row`);
    }
  }
  assert.deepEqual(exclusions.items["ice-buyback-loop"], ["GlacialIce", "ProcessedIce"]);
});

test("the three Polar Cap consumables use their native category and stock grade under the opt-in pack", () => {
  const expected = new Map([
    ["B1C4_ThermalNeutralizer", 15000],
    ["B1C4_Unique_Consumable_T2", 7500],
    ["HeatConsumable", 1000]
  ]);
  const rows = plan.rows.filter((row) => expected.has(row.template_id));
  assert.equal(new Set(rows.map((row) => row.template_id)).size, expected.size);
  assert.equal(rows.length, expected.size);
  for (const row of rows) {
    assert.equal(row.content, "1.6.0");
    assert.equal(row.kind, "consumable");
    assert.equal(row.stack_size, 20);
    assert.equal(row.category_mask, 0x03060200);
    assert.equal(row.category_depth, 3);
    assert.equal(row.quality_level, 0);
    assert.equal(row.price, expected.get(row.template_id));
  }
  assert.deepEqual(
    plan.vendor_pricing.solari_prices.filter(([id]) => expected.has(id)),
    [["B1C4_Unique_Consumable_T2", 0, 1500], ["HeatConsumable", 0, 200]]
  );
});

test("the check itself: a new tradeable item missing from the plan fails, and passes once added or excluded with a reason", () => {
  const baseCatalog = [{ id: "Sword", source: "Weapons" }, { id: "Spice", source: "Resources" }];
  const basePlan = { rows: [{ template_id: "Sword" }, { template_id: "Spice" }] };
  const none = { sources: {}, reasons: {}, items: {} };
  assert.deepEqual(findCoverageGaps({ catalog: baseCatalog, plan: basePlan, exclusions: none }).missing, []);

  const grown = [...baseCatalog, { id: "NewPolarGadget", source: "Weapons" }];
  const failing = findCoverageGaps({ catalog: grown, plan: basePlan, exclusions: none });
  assert.deepEqual(failing.missing, ["NewPolarGadget"], "the new, unexplained item is reported");

  const addedToPlan = findCoverageGaps({ catalog: grown, plan: { rows: [...basePlan.rows, { template_id: "NewPolarGadget" }] }, exclusions: none });
  assert.deepEqual(addedToPlan.missing, []);

  const excluded = findCoverageGaps({
    catalog: grown, plan: basePlan,
    exclusions: { sources: {}, reasons: { why: { decision: "excluded", text: "A recorded reason." } }, items: { why: ["NewPolarGadget"] } }
  });
  assert.deepEqual(excluded.missing, []);
  assert.deepEqual(excluded.problems, []);
});

test("the check itself: an exclusion without a reason or a valid decision is a problem", () => {
  const catalogRows = [{ id: "A", source: "Weapons" }];
  const noText = findCoverageGaps({ catalog: catalogRows, plan: { rows: [] }, exclusions: { sources: {}, reasons: { why: { decision: "excluded", text: " " } }, items: { why: ["A"] } } });
  assert.match(noText.problems.join("\n"), /no reason text/);
  const noGroup = findCoverageGaps({ catalog: catalogRows, plan: { rows: [] }, exclusions: { sources: {}, reasons: {}, items: { why: ["A"] } } });
  assert.match(noGroup.problems.join("\n"), /no reason text/);
  const badDecision = findCoverageGaps({ catalog: catalogRows, plan: { rows: [] }, exclusions: { sources: {}, reasons: { why: { decision: "maybe", text: "Some reason." } }, items: { why: ["A"] } } });
  assert.match(badDecision.problems.join("\n"), /unknown decision/);
  const badSource = findCoverageGaps({ catalog: catalogRows, plan: { rows: [] }, exclusions: { sources: { Weapons: { decision: "excluded", reason: "" } }, reasons: {}, items: {} } });
  assert.match(badSource.problems.join("\n"), /source rule "Weapons" has no reason text/);
});

test("the check itself: a whole-source rule covers its source and nothing else", () => {
  const rows = [{ id: "Emote1", source: "Emotes" }, { id: "Sword", source: "Weapons" }];
  const gaps = findCoverageGaps({
    catalog: rows, plan: { rows: [] },
    exclusions: { sources: { Emotes: { decision: "unverified", reason: "Emotes are left out." } }, reasons: {}, items: {} }
  });
  assert.deepEqual(gaps.missing, ["Sword"]);
});

test("the check itself: stale, duplicated and dangling entries are reported", () => {
  const rows = [{ id: "A", source: "Weapons" }, { id: "B", source: "Weapons" }];
  const reasons = { one: { decision: "excluded", text: "First reason." }, two: { decision: "excluded", text: "Second reason." } };
  const gaps = findCoverageGaps({
    catalog: rows,
    plan: { rows: [{ template_id: "A" }, { template_id: "Ghost" }] },
    exclusions: { sources: {}, reasons, items: { one: ["A", "B", "Gone"], two: ["B"] } }
  });
  assert.match(gaps.stale.join("\n"), /A \(one\) is now a plan row/);
  assert.match(gaps.stale.join("\n"), /Gone \(one\) is not in the catalog/);
  assert.match(gaps.problems.join("\n"), /B is listed twice/);
  assert.deepEqual(gaps.planNotInCatalog, ["Ghost"]);
});

test("the check itself: duplicate catalog ids, a rule over nothing, a rule beside a plan row and a reason without a list are reported", () => {
  const dup = findCoverageGaps({ catalog: [{ id: "A", source: "X" }, { id: "A", source: "Y" }], plan: { rows: [{ template_id: "A" }] }, exclusions: { sources: {}, reasons: {}, items: {} } });
  assert.match(dup.problems.join("\n"), /catalog id A appears more than once/);

  const noRows = findCoverageGaps({ catalog: [{ id: "A", source: "X" }], plan: { rows: [{ template_id: "A" }] }, exclusions: { sources: { Ghost: { decision: "excluded", reason: "A reason." } }, reasons: {}, items: {} } });
  assert.match(noRows.problems.join("\n"), /source rule "Ghost" matches no catalog item/);

  const overlap = findCoverageGaps({
    catalog: [{ id: "E1", source: "Emotes" }, { id: "E2", source: "Emotes" }],
    plan: { rows: [{ template_id: "E1" }] },
    exclusions: { sources: { Emotes: { decision: "unverified", reason: "A reason." } }, reasons: { why: { decision: "excluded", text: "A recorded reason." } }, items: { why: ["E2"] } }
  });
  assert.match(overlap.stale.join("\n"), /E1 is a plan row in source Emotes/);
  assert.match(overlap.stale.join("\n"), /E2 \(why\) is already covered by the Emotes source rule/);

  const noList = findCoverageGaps({ catalog: [{ id: "A", source: "X" }], plan: { rows: [{ template_id: "A" }] }, exclusions: { sources: {}, reasons: { orphan: { decision: "excluded", text: "A reason." } }, items: {} } });
  assert.match(noList.problems.join("\n"), /reason "orphan" has no list of items/);

  const notAList = findCoverageGaps({ catalog: [{ id: "A", source: "X" }], plan: { rows: [] }, exclusions: { sources: {}, reasons: { why: { decision: "excluded", text: "A reason." } }, items: { why: "A" } } });
  assert.match(notAList.problems.join("\n"), /exclusion group "why" is not a list/);
});
