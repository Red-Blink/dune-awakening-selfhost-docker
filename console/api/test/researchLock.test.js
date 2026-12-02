import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  findResearchLock,
  researchGroupMembers,
  researchGroupsOfKey,
  researchKeyAliases,
  researchKeysForUnlockId,
  researchLockCandidates,
  researchLockError,
  researchLockMessage,
  RESEARCH_LOCKED_CODE,
  ResearchLockedError
} from "../src/duneDb/researchLock.js";

const stored = (entries) => entries.map(([key, state]) => ({ ItemKey: key, bIsNewEntry: false, UnlockedState: state }));

test("aliases: BLD_X and BLD_X_Patent name each other, other keys have none", () => {
  assert.deepEqual(researchKeyAliases("BLD_AmmoContainer_Patent"), ["BLD_AmmoContainer"]);
  assert.deepEqual(researchKeyAliases("BLD_AmmoContainer"), ["BLD_AmmoContainer_Patent"]);
  assert.deepEqual(researchKeyAliases("BLD_AmmoContainer_patent"), ["BLD_AmmoContainer"]);
  assert.deepEqual(researchKeyAliases("RCP_HealthPackRecipe"), []);
  assert.deepEqual(researchKeyAliases("DA_GRP_ChromiumBuggy"), []);
  assert.deepEqual(researchKeyAliases(""), []);
});

test("an unlock id stands for its recipe key and both spellings of its building key", () => {
  assert.deepEqual(researchKeysForUnlockId("AmmoContainer_Patent"), ["RCP_AmmoContainer_Patent", "BLD_AmmoContainer", "BLD_AmmoContainer_Patent"]);
  assert.deepEqual(researchKeysForUnlockId("BuggyEngine_4_Recipe"), ["RCP_BuggyEngine_4_Recipe", "BLD_BuggyEngine_4_Recipe", "BLD_BuggyEngine_4_Recipe_Patent"]);
  assert.deepEqual(researchKeysForUnlockId("  "), []);
});

test("groups: the tab's five group cards list their members, extra groups can be added", () => {
  const groups = researchGroupMembers();
  assert.equal(groups.size, 5);
  assert.deepEqual(researchGroupsOfKey("RCP_BuggyEngine_7_Recipe", groups), ["DA_GRP_ChromiumBuggy"]);
  assert.deepEqual(researchGroupsOfKey("rcp_buggyengine_7_recipe", groups), ["DA_GRP_ChromiumBuggy"], "case does not matter");
  assert.deepEqual(researchGroupsOfKey("RCP_HealthPackRecipe", groups), []);
  assert.deepEqual(researchGroupsOfKey("DA_GRP_ChromiumBuggy", groups), [], "a group is not a member of itself");
  const extended = researchGroupMembers({ DA_GRP_CrudeStillsuit: ["RCP_LeakyStillsuit_Top_Recipe"] });
  assert.deepEqual(researchGroupsOfKey("RCP_LeakyStillsuit_Top_Recipe", extended), ["DA_GRP_CrudeStillsuit"]);
  assert.deepEqual(researchGroupsOfKey("RCP_LeakyStillsuit_Top_Recipe", groups), []);
});

test("candidates are the keys, their aliases and their groups, lower case and without duplicates", () => {
  const candidates = researchLockCandidates(["BLD_AmmoContainer_Patent", "RCP_SandbikeHull_7_Recipe"]);
  assert.deepEqual([...candidates].sort(), ["bld_ammocontainer", "bld_ammocontainer_patent", "da_grp_chromiumsandbike", "rcp_sandbikehull_7_recipe"]);
});

test("findResearchLock: nothing is locked when no row says so", () => {
  assert.equal(findResearchLock(["RCP_HealthPackRecipe"], { items: stored([["RCP_HealthPackRecipe", "NotPurchased"]]) }), null);
  assert.equal(findResearchLock(["RCP_HealthPackRecipe"]), null);
  assert.equal(findResearchLock([], { items: stored([["RCP_X", "ManuallyLocked"]]) }), null);
});

test("findResearchLock: this character's own row, another character's row, an alias and a group each count", () => {
  assert.deepEqual(
    findResearchLock(["RCP_A"], { items: stored([["RCP_A", "ManuallyLocked"]]) }),
    { key: "RCP_A", lockedKey: "RCP_A", via: "entry", source: "character" }
  );
  assert.deepEqual(
    findResearchLock(["RCP_A"], { lockedElsewhere: new Set(["rcp_a"]) }),
    { key: "RCP_A", lockedKey: "RCP_A", via: "entry", source: "other-character" }
  );
  assert.deepEqual(
    findResearchLock(["BLD_Chest"], { items: stored([["BLD_Chest_Patent", "ManuallyLocked"]]) }),
    { key: "BLD_Chest", lockedKey: "BLD_Chest_Patent", via: "alias", source: "character" }
  );
  assert.deepEqual(
    findResearchLock(["RCP_SandbikeHull_7_Recipe"], { lockedElsewhere: new Set(["DA_GRP_ChromiumSandbike"]) }),
    { key: "RCP_SandbikeHull_7_Recipe", lockedKey: "DA_GRP_ChromiumSandbike", via: "group", source: "other-character" }
  );
});

test("findResearchLock: an entry this character already holds as Purchased is repaired, not unlocked", () => {
  const items = stored([["RCP_SandbikeHull_7_Recipe", "Purchased"]]);
  assert.equal(findResearchLock(["RCP_SandbikeHull_7_Recipe"], { items, lockedElsewhere: new Set(["rcp_sandbikehull_7_recipe", "da_grp_chromiumsandbike"]) }), null);
  // The exception is for the exact key only: a purchased alias does not clear a locked one.
  assert.ok(findResearchLock(["BLD_Chest"], { items: stored([["BLD_Chest_Patent", "Purchased"]]), lockedElsewhere: new Set(["bld_chest"]) }));
  // A row that is both (duplicate rows in a damaged list) stays locked.
  assert.ok(findResearchLock(["RCP_A"], { items: stored([["RCP_A", "Purchased"], ["RCP_A", "ManuallyLocked"]]) }));
});

test("findResearchLock: the first locked key of several decides, and a list with odd rows does not throw", () => {
  const lock = findResearchLock(["RCP_A", "RCP_B"], { items: [null, {}, { ItemKey: "RCP_B", UnlockedState: "ManuallyLocked" }, "x"] });
  assert.equal(lock.key, "RCP_B");
  assert.equal(findResearchLock(["RCP_A"], { items: "not a list", lockedElsewhere: new Set() }), null);
});

test("the refusal says what is locked and carries a machine-readable code", () => {
  const entry = researchLockError({ key: "RCP_A", lockedKey: "RCP_A", via: "entry", source: "character" });
  assert.ok(entry instanceof ResearchLockedError);
  assert.equal(entry.code, RESEARCH_LOCKED_CODE);
  assert.equal(entry.code, "research_locked_by_game");
  assert.equal(entry.conflict, true);
  assert.match(entry.message, /^Research entry RCP_A is locked by the game \(ManuallyLocked\) and cannot be unlocked here\. Nothing was changed\.$/);
  assert.deepEqual(entry.details, { key: "RCP_A", lockedKey: "RCP_A", via: "entry", source: "character" });
  assert.match(researchLockMessage({ key: "RCP_A", lockedKey: "DA_GRP_G", via: "group", source: "character" }), /belongs to the group DA_GRP_G, which the game keeps locked/);
  assert.match(researchLockMessage({ key: "BLD_X", lockedKey: "BLD_X_Patent", via: "alias", source: "character" }), /is the same unlock as BLD_X_Patent/);
  assert.match(researchLockMessage({ key: "RCP_A", lockedKey: "RCP_A", via: "entry", source: "other-character" }), /another character's list/);
});

// The two grants that give a building set without the research writers ask the same question first. The routes need a live
// database, so this pins the wiring: in both, the lock check comes before the ownership read and before the grant.
test("both building-set grants (the building-unlocks route and the reward delivery) run the lock check before granting", () => {
  const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  const check = "duneDb.assertResearchUnlockNotGameLocked(db, target.actorId, resolved.itemId)";
  assert.equal(source.split(check).length - 1, 2);
  for (const start of ['if (payload.type === "building-unlock") {', "async function buildingUnlockGrantRoute("]) {
    const from = source.indexOf(start);
    assert.ok(from > 0, start);
    const body = source.slice(from, from + 2500);
    assert.ok(body.indexOf(check) > 0, `${start} has the check`);
    assert.ok(body.indexOf(check) < body.indexOf("playerBuildingUnlockState"), `${start}: the check comes first`);
    assert.ok(body.indexOf(check) < body.indexOf("grantPlayerItem"), `${start}: the check comes before the grant`);
  }
});

// A refusal because the game keeps the entry locked answers 409 with the machine-readable code, not 400. The routes need a live
// database, so this pins the wiring: the shared mutation wrapper (the single unlock, the crafting recipe unlock and the group
// unlock all run through it) and the building-set grant route map a conflict error to 409 and return its code.
test("the mutation wrapper and the building-set grant route answer a game-locked refusal with 409 and the code", () => {
  const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  const wrapper = source.slice(source.indexOf("async function directDbMutation("), source.indexOf("async function giveItemsRoute("));
  assert.match(wrapper, /error\.unsupported \? 501 : error\.conflict \? 409 : 400/);
  assert.match(wrapper, /\.\.\.conflictCode\(error\)/);
  const grant = source.slice(source.indexOf("async function buildingUnlockGrantRoute("), source.indexOf("async function customizationGrantsRoute("));
  assert.match(grant, /json\(res, error\.conflict \? 409 : 400, \{ ok: false, error: redact\(error\?\.message \|\| "Unexpected error\."\), \.\.\.conflictCode\(error\) \}\)/);
  for (const route of ["crafting-recipes/unlock", "research-items/unlock", "research-items/unlock-group"]) {
    const line = source.split("\n").find((candidate) => candidate.includes(`\\/${route.replace("/", "\\/")}$/`));
    assert.ok(line, route);
    assert.match(line, /return playerDbMutation\(/, route);
  }
});

test("only a game-lock refusal is a conflict: no other error of the research writers has the flag", () => {
  const lock = researchLockError({ key: "RCP_A", lockedKey: "RCP_A", via: "entry", source: "character" });
  assert.equal(lock.conflict, true);
  assert.equal(new Error("x").conflict, undefined);
});
