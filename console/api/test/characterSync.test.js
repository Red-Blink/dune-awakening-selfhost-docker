import test from "node:test";
import assert from "node:assert/strict";
import {
  mergeBalances,
  mergeCustomizations,
  mergeFaction,
  mergeJourneys,
  mergeLessons,
  mergeLoreBits,
  mergeMapAreas,
  mergeRecipes,
  mergeResearch,
  mergeTracks,
  mergeTutorials,
  normalizeSyncCategories,
  planCharacterSync,
  readLedger,
  recordLedger,
  sourceIdentity,
  sourceIsNewer,
  SYNC_CATEGORIES,
  writeCharacterSync
} from "../src/characterSync.js";

const tech = (entries, extra = {}) => ({ m_TechKnowledge: { m_TechKnowledgeData: entries }, m_TechKnowledgePoints: 40, ...extra });

test("research adds missing entries and upgrades only to a higher unlock state", () => {
  const target = tech([
    { ItemKey: "A", UnlockedState: "Purchased" },
    { ItemKey: "B", UnlockedState: "ManuallyLocked" }
  ], { m_NextTechTreeUpgradeIndex: 3 });
  const source = tech([
    { ItemKey: "A", UnlockedState: "ManuallyLocked" },
    { ItemKey: "B", UnlockedState: "Purchased" },
    { ItemKey: "C", UnlockedState: "Purchased" },
    { ItemKey: "D", UnlockedState: "SomethingNew" }
  ], { m_NextTechTreeUpgradeIndex: 2, m_TechKnowledgePoints: 999 });
  const merged = mergeResearch(target, source);
  assert.equal(merged.changed, true);
  assert.deepEqual(merged.summary, { added: 2, updated: 1, kept: 1 });
  const states = Object.fromEntries(merged.component.m_TechKnowledge.m_TechKnowledgeData.map((e) => [e.ItemKey, e.UnlockedState]));
  assert.deepEqual(states, { A: "Purchased", B: "Purchased", C: "Purchased", D: "SomethingNew" });
  // The tree index never goes down and Intel stays with the progression rule.
  assert.equal(merged.component.m_NextTechTreeUpgradeIndex, 3);
  assert.equal(merged.component.m_TechKnowledgePoints, 40);
  // A raised tree index alone is a change.
  const indexOnly = mergeResearch(tech([], { m_NextTechTreeUpgradeIndex: 1 }), tech([], { m_NextTechTreeUpgradeIndex: 2 }));
  assert.equal(indexOnly.changed, true);
  assert.equal(indexOnly.summary.updated, 1);
  // Nothing new: unchanged.
  assert.equal(mergeResearch(merged.component, source).changed, false);
});

test("an unknown research state never replaces a known one", () => {
  const merged = mergeResearch(tech([{ ItemKey: "A", UnlockedState: "ManuallyLocked" }]), tech([{ ItemKey: "A", UnlockedState: "Strange" }]));
  assert.equal(merged.changed, false);
});

test("recipes and customizations are merged by id; limited recipes upgrade to unlimited only", () => {
  const recipe = (name, quality, limited, uses = 0) => ({ BaseRecipeId: { Name: name }, m_QualityLevel: quality, m_bIsLimitedUseRecipe: limited, m_NumberOfRecipeUses: uses });
  const recipes = mergeRecipes(
    { m_KnownItemRecipes: [recipe("Drone", 0, true, 2), recipe("Knife", 0, false)] },
    { m_KnownItemRecipes: [recipe("Drone", 0, false), recipe("Knife", 0, true, 5), recipe("Knife", 1, false)] }
  );
  assert.deepEqual(recipes.summary, { added: 1, updated: 1, kept: 1 });
  assert.equal(recipes.component.m_KnownItemRecipes[0].m_bIsLimitedUseRecipe, false);
  assert.equal(recipes.component.m_KnownItemRecipes[1].m_bIsLimitedUseRecipe, false);

  const ids = (list) => ({ m_UnlockedCustomizationSerializableList: { m_UnlockedCustomizationIds: list.map((id) => ({ m_CustomizationId: id })) } });
  const custom = mergeCustomizations(ids(["A", "B"]), ids(["B", "C"]));
  assert.deepEqual(custom.component.m_UnlockedCustomizationSerializableList.m_UnlockedCustomizationIds.map((e) => e.m_CustomizationId), ["A", "B", "C"]);
  assert.equal(mergeCustomizations(ids(["A"]), ids(["A"])).changed, false);
});

test("journeys: missing nodes are added, a completed node upgrades an open one, Landsraad nodes stay", () => {
  const node = (id, complete, resetGroup = "Default") => ({ story_node_id: id, complete_condition_state: complete ? "true" : "{\"Progress\": 1}", reset_group: resetGroup });
  const merged = mergeJourneys(
    [node("Open", false), node("Done", true)],
    [node("Open", true), node("Done", false), node("New", false), node("Term", true, "LandsraadCycle")]
  );
  assert.deepEqual(merged.summary, { added: 1, updated: 1, kept: 1 });
  assert.deepEqual(merged.changed.map((n) => n.story_node_id), ["Open", "New"]);
});

test("map areas, tutorials, tracks and lessons only move forward", () => {
  const areas = mergeMapAreas(
    [{ map_name: "Hagga", area_id: 1, time_discovered: null }, { map_name: "Hagga", area_id: 2, time_discovered: "2026-12-01 10:00:00" }],
    [{ map_name: "Hagga", area_id: 1, time_discovered: "2026-11-01 10:00:00" }, { map_name: "Hagga", area_id: 2, time_discovered: null }, { map_name: "Hagga", area_id: 3, time_discovered: null }]
  );
  assert.deepEqual(areas.summary, { added: 1, updated: 1, kept: 1 });

  const tutorials = mergeTutorials(
    [{ name: "Water", tutorial_state: "Active" }, { name: "Fire", tutorial_state: "Completed" }],
    [{ name: "Water", tutorial_state: "Completed" }, { name: "Fire", tutorial_state: "Revealed" }]
  );
  assert.deepEqual(tutorials.summary, { added: 0, updated: 1, kept: 1 });
  assert.equal(mergeTutorials([{ name: "Water", tutorial_state: "Active" }], [{ name: "Water", tutorial_state: "Canceled" }]).changed.length, 0);

  const tracks = mergeTracks([{ track_type: "Combat", xp_amount: 500 }], [{ track_type: "Combat", xp_amount: 400 }, { track_type: "Crafting", xp_amount: 10 }]);
  assert.deepEqual(tracks.summary, { added: 1, updated: 0, kept: 1 });

  const lessons = mergeLessons(
    [{ lesson_id: "L1", lesson_state: "1", lesson_progress: 3 }, { lesson_id: "L2", lesson_state: "2", lesson_progress: 0 }],
    [{ lesson_id: "L1", lesson_state: "1", lesson_progress: 5 }, { lesson_id: "L2", lesson_state: "1", lesson_progress: 9 }]
  );
  assert.deepEqual(lessons.summary, { added: 0, updated: 1, kept: 1 });
});

test("lore bits are combined with OR and only new bits count", () => {
  const merged = mergeLoreBits("1100", "1010");
  assert.equal(merged.bits, "1110");
  assert.equal(merged.summary.added, 1);
  assert.equal(mergeLoreBits("1110", "1010").changed, false);
});

test("faction follows the later change; balances follow the later login", () => {
  assert.equal(mergeFaction({ faction: "Atreides", changed: "2026-12-05 10:00:00" }, { faction: "Harkonnen", changed: "2026-12-01 10:00:00" }).changed, false);
  assert.equal(mergeFaction({ faction: "Atreides", changed: "2026-12-01 10:00:00" }, { faction: "Harkonnen", changed: "2026-12-05 10:00:00" }).changed, true);
  assert.equal(mergeFaction(null, { faction: "Atreides", changed: "2026-12-01 10:00:00" }).summary.added, 1);

  const target = [{ currency_id: "Solaris", balance: "100" }];
  const source = [{ currency_id: "Solaris", balance: "500" }, { currency_id: "HouseCredit", balance: "7" }];
  assert.deepEqual(mergeBalances(target, source, false).summary, { added: 1, updated: 0, kept: 1 });
  assert.deepEqual(mergeBalances(target, source, true).summary, { added: 1, updated: 1, kept: 0 });

  assert.equal(sourceIsNewer("2026-12-10 10:00:00", "2026-12-09 10:00:00"), true);
  assert.equal(sourceIsNewer("2026-12-08 10:00:00", "2026-12-09 10:00:00"), false);
  assert.equal(sourceIsNewer(null, "2026-12-09 10:00:00"), false);
});

const emptyState = () => ({
  items: [], level: null, intel: null, research: null, recipes: null, customizations: null, journeys: [], mapAreas: [], lore: "",
  dialogueNpcs: [], dialogueNodes: [], tutorials: [], faction: null, reputation: [], tags: [], tracks: [], keystones: [],
  buildingSets: [], currency: [], lessons: []
});

test("the sync plan skips ledgered items and keeps higher XP here", () => {
  const source = {
    ...emptyState(),
    items: [{ id: "1" }, { id: "2" }, { id: "3" }],
    level: [0, { TotalXPEarned: 100 }],
    intel: 50,
    tags: ["A", "B"],
    buildingSets: ["Set1"]
  };
  const target = { ...emptyState(), level: [0, { TotalXPEarned: 900 }], intel: 10, tags: ["A"] };
  const plan = planCharacterSync(source, target, SYNC_CATEGORIES, { ledgerItems: new Set(["1", "3"]), sourceNewer: false });
  assert.deepEqual(plan.writes.items.map((i) => i.id), ["2"]);
  assert.equal(plan.writes.progression, undefined);
  assert.deepEqual(plan.writes.factions.tags, ["B"]);
  assert.deepEqual(plan.writes.buildingSets, ["Set1"]);
  assert.equal(plan.changes, 3);

  // A newer source login moves the Intel balance; higher source XP moves the level.
  const newer = planCharacterSync({ ...source, level: [0, { TotalXPEarned: 1000 }] }, target, ["progression"], { sourceNewer: true });
  assert.deepEqual(newer.writes.progression, { level: [0, { TotalXPEarned: 1000 }], intel: 50 });

  // A second sync of an identical state changes nothing.
  assert.equal(planCharacterSync(target, target, SYNC_CATEGORIES).changes, 0);
});

test("sync categories are validated and kept in canonical order", () => {
  assert.deepEqual(normalizeSyncCategories(undefined), SYNC_CATEGORIES.filter((category) => category !== "items"));
  assert.deepEqual(normalizeSyncCategories(["lore", "items"]), ["items", "lore"]);
  assert.equal(normalizeSyncCategories(["guilds"]), null);
  assert.equal(normalizeSyncCategories("items"), null);
});

test("only planned categories are written, with enum casts and conflict handling", async () => {
  const calls = [];
  const tx = { query: async (sql, values) => { calls.push({ sql, values }); return { rows: [{ tutorial_id: 1 }], rowCount: 1 }; } };
  const ids = { characterId: "4", controllerId: "5", pawnId: "6" };
  const plan = planCharacterSync({ ...emptyState(), journeys: [{ story_node_id: "N", complete_condition_state: "true", reset_group: "Default" }], lore: "01" }, { ...emptyState(), lore: "10" }, ["journeys", "lore", "tags"]);
  await writeCharacterSync(tx, ids, plan);
  assert.equal(calls.length, 2);
  assert.match(calls[0].sql, /insert into dune\.journey_story_node[\s\S]*journeystoryresetgroup[\s\S]*on conflict \(character_id, story_node_id\)/);
  assert.deepEqual(calls[0].values[0], "4");
  assert.match(calls[1].sql, /consumed_per_player_lore/);
  assert.deepEqual(calls[1].values, ["5", "11"]);
});

test("unknown tutorials on this server are reported, not failed", async () => {
  const tx = { query: async () => ({ rows: [], rowCount: 0 }) };
  const plan = planCharacterSync({ ...emptyState(), tutorials: [{ name: "Gone", tutorial_state: "Completed" }] }, emptyState(), ["tutorials"]);
  const result = await writeCharacterSync(tx, { characterId: "4", controllerId: "5", pawnId: "6" }, plan);
  assert.match(result.notes[0], /1 tutorial\(s\) are unknown/);
});

test("the ledger reads runs, items and bases, and a missing table means no history", async () => {
  const none = await readLedger({ query: async () => ({ rows: [{ present: false }] }) }, "pg:1");
  assert.equal(none.runs.size + none.items.size + none.bases.size, 0);

  const db = {
    query: async (sql, values) => {
      if (sql.includes("to_regclass")) return { rows: [{ present: true }] };
      assert.deepEqual(values, ["pg:1"]);
      return { rows: [
        { fls: "ABC", kind: "run", source_ref: "last", transferred_at: "2026-12-10", details: { mode: "sync" } },
        { fls: "ABC", kind: "item", source_ref: "11" },
        { fls: "ABC", kind: "item", source_ref: "12" },
        { fls: "ABC", kind: "base", source_ref: "900", transferred_at: "2026-12-10", target_ref: "77" }
      ] };
    }
  };
  const ledger = await readLedger(db, "pg:1");
  assert.equal(ledger.runs.get("ABC").mode, "sync");
  assert.deepEqual([...ledger.items.get("ABC")], ["11", "12"]);
  assert.equal(ledger.bases.get("900").targetRef, "77");

  const writes = [];
  await recordLedger({ query: async (sql, values) => writes.push(values) }, "pg:1", []);
  assert.equal(writes.length, 0);
  await recordLedger({ query: async (sql, values) => writes.push(values) }, "pg:1", [{ fls: "ABC", kind: "item", source_ref: "13" }]);
  assert.deepEqual(JSON.parse(writes[0][1]), [{ fls: "ABC", kind: "item", source_ref: "13", target_ref: null, details: {} }]);
});

test("the source identity prefers the cluster id and falls back to the accounts", async () => {
  assert.equal(await sourceIdentity({ query: async () => ({ rows: [{ id: "7715" }] }) }), "pg:7715");
  const fallback = await sourceIdentity({
    query: async (sql) => {
      if (sql.includes("pg_control_system")) throw new Error("permission denied");
      return { rows: [{ id: "abc" }] };
    }
  });
  assert.equal(fallback, "accounts:abc");
});
