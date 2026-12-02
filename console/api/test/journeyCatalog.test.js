import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { tagsForJourneyNodeSubtree } from "../src/duneDb/presentation.js";

const cards = JSON.parse(readFileSync(
  new URL("../src/duneDb/journey-cards.json", import.meta.url),
  "utf8"
));
const catalog = JSON.parse(readFileSync(
  new URL("../../../runtime/data/journey-tags.json", import.meta.url),
  "utf8"
));

test("new quest contracts keep their native completion tags and tagless contracts remain distinguishable", () => {
  assert.deepEqual(catalog.contract_tags.DA_CT_Chapter3_DeliverSpiceToElara,
    ["Contract.Tracking.Completed.Elara.DeliveredSpiceBribe"]);
  assert.deepEqual(catalog.contract_tags.DA_CT_Fac_Atre_Rep01_01_Arms, []);
  assert.equal(catalog.contract_aliases.Halloween_Day01, "DA_CT_Halloween_Day01");
  assert.ok(catalog.contract_remove_tags.DA_CT_Halloween_Day01.length > 0);
  assert.equal(catalog.contract_aliases.AAAdebug_AbilitiesCondition, undefined);
});

test("journey catalog contains the verified official display names", () => {
  assert.equal(Object.keys(catalog.journey_aliases).length, 1330);
  assert.equal(catalog.journey_aliases.DA_MQ_NPEAutocompleted, "The Fall of the Proteus");
  assert.equal(catalog.journey_aliases.DA_FQ_ClimbTheRanks, "The War of Assassins");
  assert.equal(catalog.journey_aliases.DA_SQ_OverlandMap, "Greater Arrakis");
});

test("every ordered journey child has an official display name", () => {
  for (const [parent, children] of Object.entries(catalog.journey_children)) {
    assert.equal(new Set(children).size, children.length, `${parent} contains duplicate children`);
    for (const child of children) {
      assert.equal(typeof catalog.journey_aliases[child], "string", `${child} has no display name`);
      assert.equal(catalog.journey_aliases[child], catalog.journey_aliases[child].trim(), `${child} has surrounding whitespace`);
    }
  }
});

test("top-level journeys retain the reference website order", () => {
  assert.deepEqual(catalog.journey_children[""], [
    "DA_MQ_ANewBeginning",
    "DA_SQ_DeepDesert",
    "DA_MQ_FindTheFremen",
    "DA_SQ_OverlandMap",
    "DA_SQ_JabalEifrit",
    "DA_DLC_LostHarvest",
    "DA_SQ_Taxation",
    "DA_SQ_Oodham",
    "DA_MQ_AssassinsHandbook",
    "DA_MQ_NPEAutocompleted",
    "DA_MQ_TheGreatConvention",
    "DA_MQ_TheGreatConventionPt2",
    "DA_SQ_Sheol",
    "DA_FQ_ClimbTheRanks",
    "DA_SQ_VermiliusGap",
    "DA_SQ_WaterWars",
    "DA_SQ_PolarCap"
  ]);
});

test("Moving On objectives use official names and reference order", () => {
  const parent = "DA_SQ_VermiliusGap.Relocate.RelocateOutsideHBS";
  const expected = [
    [`${parent}.Drive north to the Vermilius Gap`, "Drive north to the Vermillius Gap"],
    [`${parent}.ResearchAdvTotem`, "Research the Advanced Construction Kit"],
    [`${parent}.ConstructAdvTotem`, "Construct or interact with an Advanced Sub-Fief Console"],
    [`${parent}.DestroyYourBase`, "Open the map and abandon your base(s) in Hagga Basin South"]
  ];
  assert.equal(catalog.journey_aliases[parent], "Move your base to a new area");
  assert.deepEqual(catalog.journey_children[parent], expected.map(([id]) => id));
  for (const [id, name] of expected) assert.equal(catalog.journey_aliases[id], name);
});

test("journey catalog includes Sietch interaction completion metadata", () => {
  assert.deepEqual(
    catalog.journey_node_tags["DA_MQ_FindTheFremen.TheSietch.SietchLocationParent.SietchInteractions"],
    [
      "Journey.TheSietch.Interactions.Lesson1Completed",
      "Journey.TheSietch.Interactions.Lesson2Completed",
      "Journey.TheSietch.Interactions.Lesson3Completed",
      "Journey.TheSietch.Interactions.DeathStillInteracted",
      "Journey.TheSietch.Interactions.SafeInteracted"
    ]
  );
});

test("1.6 journeys have official names, order and contracts", () => {
  const chapters = [
    ["PreludeToWaterWars", "Whispers of Thirst"],
    ["GainAccess", "The Water Crisis"],
    ["FirstContact", "Ripples of War"],
    ["SettlingIn", "A Moat Against the Cold"],
    ["NoMansLand", "Drip-fed directions"],
    ["TheCrash", "A Maelstrom of Trouble"],
    ["TheMansion", "The Summer Mansion"],
    ["TheWall", "The Ice Must Flow"],
    ["TheIceCap", "The Frozen Heart"],
    ["TheFacility", "The Facility"],
    ["TheEnd", "A Crisis Averted"]
  ].map(([id, name]) => [`DA_SQ_WaterWars.${id}`, name]);
  assert.equal(catalog.journey_aliases.DA_SQ_WaterWars, "Blood and Ice");
  assert.deepEqual(catalog.journey_children.DA_SQ_WaterWars, chapters.map(([id]) => id));
  for (const [id, name] of chapters) assert.equal(catalog.journey_aliases[id], name);
  assert.equal(catalog.journey_aliases.DA_SQ_PolarCap, "Polar Cap");
  assert.equal(catalog.journey_aliases["DA_FQ_ClimbTheRanks.Rank10_PolarCap_Atreides"], "The Janus Deception");
  assert.equal(catalog.journey_aliases.DA_LDR_Gathering_ControlledExtraction, "Controlled Extraction");
  assert.equal(Object.keys(catalog.contract_tags).filter((id) => id.startsWith("DA_CT_PolarCap_")).length, 25);
  assert.equal(catalog.contract_aliases.PolarCap_Funnel_ElaraWaterWars, "DA_CT_PolarCap_Funnel_ElaraWaterWars");
});

test("journey cards only reference cards that exist, and every 1.6 card is named", () => {
  const references = (condition) => condition
    ? [...(condition.t === "N" ? [condition.n] : []), ...(condition.c || []).flatMap(references)] : [];
  // The game itself points at this step's old place in the journey.
  const stale = new Set(["DA_SQ_WaterWars.TheIceCap.StopLingar.KillLingar"]);
  for (const [id, card] of Object.entries(cards)) {
    for (const child of card.c || []) assert.ok(cards[child], `${id} lists the missing child ${child}`);
    for (const target of [...references(card.r), ...references(card.k)]) {
      assert.ok(cards[target] || stale.has(target), `${id} depends on the missing card ${target}`);
    }
    if (/^DA_SQ_(WaterWars|PolarCap)|_PolarCap_(Atreides|Harkonnen)/.test(id)) {
      assert.ok(catalog.journey_aliases[id], `${id} has no display name`);
      assert.deepEqual(catalog.journey_node_tags[id], card.ta, `${id} tags differ between catalogs`);
    }
  }
});

// The progress engine adds a card's `ta` tags when a node completes; the subtree
// route reads journey_node_tags instead. Nine nodes (the Great Convention part 3
// chapter and four Landsraad steps) had tags on the card but none in the tag map,
// so completing them through the subtree route skipped the game's own tags.
test("every journey card tag is also in the journey node tag map", () => {
  // The card for CompleteFirstTest carries one extra tag, a deliberate Console patch.
  const cardOnly = new Map([["DA_MQ_FindTheFremen.FirstTest.FirstQuestion.CompleteFirstTest", ["Journey.SpiceDream.Completed1"]]]);
  for (const [id, card] of Object.entries(cards)) {
    if (!card.ta?.length) continue;
    const mapped = catalog.journey_node_tags[id];
    assert.ok(mapped, `${id} has card tags but no journey_node_tags entry`);
    const extra = cardOnly.get(id) || [];
    assert.deepEqual([...mapped].sort(), card.ta.filter((tag) => !extra.includes(tag)).sort(), id);
  }
});

// The lookup the subtree complete and reset routes use (completeJourneyNode and
// resetJourneyNode in duneDb.js), run against the shipped map rather than a
// hand-built one, for entries that did not exist before.
test("the subtree tag lookup returns the tags of the newly mapped Great Convention nodes", () => {
  assert.deepEqual(tagsForJourneyNodeSubtree("DA_MQ_TheGreatConventionPt3", catalog), [
    "Journey.Chapter4.Progression.Completed",
    "Journey.Chapter4.Progression.Awakened",
    "Journey.Chapter4.DangerousAllies.Progression.Completed",
    "Journey.Chapter4.DangerousAllies.Progression.Part1Complete",
    "Journey.Chapter4.DangerousAllies.Events.StabanAnnouncement_1",
    "Journey.Chapter4.DangerousAllies.Events.StabanAnnouncement_2",
    "Journey.Chapter4.DangerousAllies.Events.StabanAnnouncement_3",
    "Journey.Chapter4.DangerousAllies.Progression.Unlocked"
  ]);
  // A sibling branch must not leak into the other one.
  assert.deepEqual(tagsForJourneyNodeSubtree("DA_MQ_TheGreatConventionPt3.FourtyFears", catalog), ["Journey.Chapter4.Progression.Awakened"]);
  assert.deepEqual(tagsForJourneyNodeSubtree("DA_MQ_TheGreatConventionPt3.DangerousAllies.StartDangerousAllies", catalog), ["Journey.Chapter4.DangerousAllies.Progression.Unlocked"]);
});

test("the subtree tag lookup returns the tags of the newly mapped Landsraad steps", () => {
  assert.deepEqual(tagsForJourneyNodeSubtree("DA_LDR_Combat_ClearTheRun", catalog), [
    "Contract.Target.Interaction.Landsraad.ClearTheRun.SecondCampAmbush",
    "Contract.Target.Interaction.Landsraad.ClearTheRun.ThirdCampAmbush",
    "Contract.Target.Interaction.Landsraad.ClearTheRun.FirstCampAmbush"
  ]);
  assert.deepEqual(tagsForJourneyNodeSubtree("DA_LDR_Exploration_SampleRecovery.Recover the final sample container", catalog),
    ["Contract.Location.Landsraad.SampleRecovery.CanScanForTracks"]);
  // A node name that only shares a prefix is not part of the subtree.
  assert.deepEqual(tagsForJourneyNodeSubtree("DA_LDR_Combat_ClearTh", catalog), []);
});

// One source for a node's tags: the tag map. A node the map has no entry for falls back to the tags on its card, so the two
// hand-kept places cannot silently disagree for a card whose entry was never copied. The drift tests above read the two files
// directly, so they still fail when the files differ, whatever the lookup does.
test("the subtree tag lookup falls back to the card tags for a node the tag map lacks", () => {
  const node = "DA_MQ_TheGreatConventionPt3.FourtyFears.Awakening.Awaken";
  assert.deepEqual(cards[node].ta, ["Journey.Chapter4.Progression.Awakened"]);
  const withoutNode = { ...catalog, journey_node_tags: { ...catalog.journey_node_tags } };
  delete withoutNode.journey_node_tags[node];
  assert.deepEqual(tagsForJourneyNodeSubtree(node, withoutNode), cards[node].ta);
  // The map alone has nothing for it, so the card is where these tags come from.
  assert.deepEqual(tagsForJourneyNodeSubtree(node, withoutNode, {}), []);
  // A parent still gets this node's tags from its card and the other branches' from the map.
  assert.deepEqual(
    tagsForJourneyNodeSubtree("DA_MQ_TheGreatConventionPt3", withoutNode).sort(),
    tagsForJourneyNodeSubtree("DA_MQ_TheGreatConventionPt3", catalog).sort()
  );
});

test("the subtree tag lookup uses the tag map's entry when it has one, even an empty one, and never doubles a tag", () => {
  const fakeCards = { "Root.A": { ta: ["Card.Tag"] }, "Root.B": { ta: ["Card.Other"] }, "Root.C": { ta: ["Card.Same"] }, Other: { ta: ["Card.Elsewhere"] } };
  const data = { journey_node_tags: { "Root.A": ["Map.Tag"], "Root.B": [], "Root.C": ["Card.Same"] } };
  assert.deepEqual(tagsForJourneyNodeSubtree("Root", data, fakeCards), ["Map.Tag", "Card.Same"]);
  assert.deepEqual(tagsForJourneyNodeSubtree("Root", { journey_node_tags: {} }, fakeCards), ["Card.Tag", "Card.Other", "Card.Same"]);
  // A card that only shares a prefix is not under the node.
  assert.deepEqual(tagsForJourneyNodeSubtree("Roo", { journey_node_tags: {} }, fakeCards), []);
  assert.deepEqual(tagsForJourneyNodeSubtree("Root.A", { journey_node_tags: {} }, fakeCards), ["Card.Tag"]);
});
