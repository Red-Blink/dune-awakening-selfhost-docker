import { describe, expect, it } from "vitest";
import { buildResearchCards, groupConfirmMessage, groupLockedNamesLine, groupResultLines, researchCardSections, isResearchTabValue, researchTabValue, type ResearchCardRow, type ResearchTabEntry } from "./researchTabCards";

// The tab as the listing describes it: its name and its sections in the game's order.
const TAB = { name: "Water Discipline", sections: ["Water Discipline", "Combat", "Construction", "Exploration", "Vehicles"] };
const build = (rows: ResearchCardRow[], entries: ResearchTabEntry[]) => buildResearchCards(rows, entries, TAB.name);
const sectionsOf = (cards: ReturnType<typeof build>, terms: string[]) => researchCardSections(cards, terms, TAB.sections);

// Rows and entries are made from a name by a function, so that no research key sits next to a key-named field in this file.
const row = (id: string, over: Partial<ResearchCardRow> = {}): ResearchCardRow => ({
  itemKey: id, displayName: id, category: "Construction", type: "Building", tab: "Water Discipline", stackOf: "",
  unlocked: false, researchPurchased: false, unlockKind: "building", locked: false, actionable: true, needsUnlockRepair: false, ...over
});
const bought = { unlocked: true, researchPurchased: true };
const entryOf = (id: string, category: string, type: string, stackOf = ""): ResearchTabEntry => ({ itemKey: id, displayName: id, category, type, stackOf });
const groupId = "GroupA";
const pieces = ["PieceA", "PieceB", "PieceC"];
const stackEntries = [entryOf(groupId, "Combat", "Group"), ...pieces.map((id) => entryOf(id, "Combat", "Recipe", groupId))];
const marker = (over: Partial<ResearchCardRow> = {}) => row(groupId, { category: "Combat", type: "Group", unlockKind: "", actionable: false, ...over });
const piece = (id: string, over: Partial<ResearchCardRow> = {}) => row(id, { category: "Combat", type: "Recipe", unlockKind: "recipe", stackOf: groupId, ...over });

describe("research tab cards", () => {
  it("makes one card for a group and its stack, and draws an entry the listing lacks as not available", () => {
    const cards = build([marker(), piece("PieceA")], stackEntries);
    expect(cards.map((card) => card.key)).toEqual([groupId]);
    const lone = build([], [entryOf("LoneA", "Exploration", "Building")]);
    expect(lone[0]).toMatchObject({ kind: "miss", label: "Not in the game data yet", unlockKeys: [] });
  });

  it("buys only the pieces that are not purchased and not locked, never the marker", () => {
    const rows = [marker(), piece("PieceA", bought), piece("PieceB"), piece("PieceC", { locked: true, actionable: false })];
    const [card] = build(rows, stackEntries);
    expect(card).toMatchObject({ isGroup: true, learned: false, partial: true, unlockKeys: ["PieceB"], leftOut: 1 });
    expect(card.label).toBe("1 of 3 pieces purchased");
  });

  it("calls a group purchased when its marker is, or when every piece is, and repairs only broken pieces", () => {
    const byMarker = build([marker({ researchPurchased: true, unlocked: true }), piece("PieceA"), piece("PieceB"), piece("PieceC")], stackEntries)[0];
    expect(byMarker).toMatchObject({ kind: "ok", learned: true, label: "Purchased", detail: "Entry purchased; 0 of 3 pieces", unlockKeys: [] });
    // With some pieces bought the visible text still says the entry is purchased, so it does not look contradictory.
    const byMarkerSome = build([marker({ researchPurchased: true, unlocked: true }), piece("PieceA", bought), piece("PieceB"), piece("PieceC")], stackEntries)[0];
    expect(byMarkerSome).toMatchObject({ kind: "ok", label: "Purchased", detail: "Entry purchased; 1 of 3 pieces" });
    const byPieces = build([marker(), ...pieces.map((id) => piece(id, bought))], stackEntries)[0];
    expect(byPieces).toMatchObject({ kind: "ok", learned: true, detail: "3 pieces" });
    const broken = build([marker({ researchPurchased: true }), piece("PieceA", bought), piece("PieceB", { researchPurchased: true, needsUnlockRepair: true }), piece("PieceC", bought)], stackEntries)[0];
    expect(broken).toMatchObject({ kind: "fix", learned: true, unlockKeys: ["PieceB"], repairCount: 1 });
  });

  it("counts the pieces a click leaves out from the pieces actually skipped, never below zero", () => {
    const brokenPiece = (id: string) => piece(id, { researchPurchased: true, needsUnlockRepair: true });
    // Two purchased pieces missing their unlock and one the game keeps locked: both broken ones are written, one is left out.
    const [mix] = build([marker({ researchPurchased: true }), brokenPiece("PieceA"), brokenPiece("PieceB"), piece("PieceC", { locked: true, actionable: false })], stackEntries);
    expect(mix).toMatchObject({ kind: "fix", unlockKeys: ["PieceA", "PieceB"], leftOut: 1 });
    // A broken piece and a piece the listing lacks: the missing one is left out, so the count is 1, not 0.
    const [absent] = build([marker({ researchPurchased: true }), brokenPiece("PieceA"), piece("PieceB", bought)], stackEntries);
    expect(absent).toMatchObject({ kind: "fix", unlockKeys: ["PieceA"], leftOut: 1 });
    // Not learned yet: a purchased piece, a broken one, a buyable one and a locked one.
    const [open] = build([marker(), piece("PieceA", bought), brokenPiece("PieceB"), piece("PieceC")], stackEntries);
    expect(open).toMatchObject({ kind: "no", unlockKeys: ["PieceB", "PieceC"], leftOut: 0 });
    const [partlyLocked] = build([marker(), piece("PieceA", bought), piece("PieceB"), piece("PieceC", { locked: true, actionable: false })], stackEntries);
    expect(partlyLocked.leftOut).toBe(1);
    // Nothing is left out when every piece that is not done is written.
    const [all] = build([marker(), piece("PieceA", bought), piece("PieceB"), piece("PieceC")], stackEntries);
    expect(all.leftOut).toBe(0);
  });

  it("shows a locked plain entry as locked with no action, and a purchased one with a missing unlock as a repair", () => {
    const [locked] = build([row("LoneA", { locked: true, actionable: false })], []);
    expect(locked).toMatchObject({ kind: "lock", label: "Locked by the game", unlockKeys: [] });
    const [fix] = build([row("LoneB", { researchPurchased: true, needsUnlockRepair: true })], []);
    expect(fix).toMatchObject({ kind: "fix", unlockKeys: ["LoneB"], label: "Needs repair: purchased, building missing" });
    const [ok] = build([row("LoneC", bought)], []);
    expect(ok).toMatchObject({ kind: "ok", learned: true, label: "Purchased" });
  });

  it("orders the sections as the game does, counts learned over total and drops sections the filter empties", () => {
    const rows = [row("LoneA", { category: "Vehicles", ...bought, displayName: "Alpha" }), row("LoneB", { category: "Vehicles", displayName: "Beta" }), row("LoneC", { category: "Water Discipline", displayName: "Gamma" })];
    const cards = build(rows, []);
    const sections = sectionsOf(cards, []);
    expect(sections.map((section) => [section.category, section.learned, section.cards.length])).toEqual([["Water Discipline", 0, 1], ["Vehicles", 1, 2]]);
    const filtered = sectionsOf(cards, ["beta"]);
    expect(filtered.map((section) => section.category)).toEqual(["Vehicles"]);
    expect(filtered[0].shown.map((card) => card.name)).toEqual(["Beta"]);
    expect(filtered[0]).toMatchObject({ learned: 1 });
  });

  it("keeps a group the game locks as one locked card with no action, even when its pieces could be unlocked", () => {
    const rows = [marker({ locked: true }), piece("PieceA"), piece("PieceB"), piece("PieceC")];
    const [card] = build(rows, stackEntries);
    expect(card).toMatchObject({ kind: "lock", label: "Locked by the game", unlockKeys: [], isGroup: true });
    // The pieces stay findable by the filter on the locked card.
    expect(card.searchText).toContain("PieceB");
  });

  it("orders the cards of a section by name, whatever order the listing has them in", () => {
    const names = ["Zulu", "alpha", "Mike", "Bravo"];
    const cards = build(names.map((name) => row(name, { displayName: name })), []);
    const [section] = sectionsOf(cards, []);
    expect(section.shown.map((card) => card.name)).toEqual(["alpha", "Bravo", "Mike", "Zulu"]);
  });

  it("puts a card with no category, or one the table does not know, in a section of its own after the known ones", () => {
    const cards = build([row("LoneA", { category: "Vehicles" }), row("LoneB", { category: "Zebra" }), row("LoneC", { category: "Apple" })], []);
    expect(sectionsOf(cards, []).map((section) => section.category)).toEqual(["Vehicles", "Apple", "Zebra"]);
  });

  it("words a group whose remaining pieces cannot be bought by why they cannot", () => {
    const heldBack = (over: Partial<ResearchCardRow> = {}) => ({ actionable: false, ...over });
    // Nothing bought, one piece locked by the game and none buyable.
    const [byGame] = build([marker(), piece("PieceA", heldBack({ locked: true })), piece("PieceB", heldBack({ locked: true })), piece("PieceC", heldBack({ locked: true }))], stackEntries);
    expect(byGame).toMatchObject({ kind: "lock", label: "Locked by the game", unlockKeys: [], partial: false, leftOut: 3 });
    // Nothing bought and the pieces are in the listing but cannot be unlocked here, and none is locked by the game.
    const [here] = build([marker(), piece("PieceA", heldBack()), piece("PieceB", heldBack()), piece("PieceC", heldBack())], stackEntries);
    expect(here).toMatchObject({ kind: "lock", label: "Cannot be unlocked here", unlockKeys: [] });
    // Some bought: the count is part of the label.
    const [some] = build([marker(), piece("PieceA", bought), piece("PieceB", heldBack({ locked: true })), piece("PieceC", heldBack({ locked: true }))], stackEntries);
    expect(some).toMatchObject({ kind: "lock", label: "Locked: 1 of 3 pieces purchased", partial: true, leftOut: 2 });
    // None of the pieces is in the listing: the game has not written them.
    const [missing] = build([marker()], stackEntries);
    expect(missing).toMatchObject({ kind: "miss", label: "Not purchased", unlockKeys: [] });
    const [absent] = build([], stackEntries);
    expect(absent).toMatchObject({ kind: "miss", label: "Not in the game data yet" });
  });

  it("keeps a card that has no name, sorted first", () => {
    const rows = [row("LoneA", { displayName: "" }), row("LoneB", { displayName: "Beta" })];
    const cards = build(rows, [entryOf("LoneA", "Construction", "Building"), entryOf("LoneB", "Construction", "Building")]);
    expect(cards.map((card) => card.key)).toEqual(["LoneA", "LoneB"]);
    expect(sectionsOf(cards, [])[0].shown.map((card) => card.key)).toEqual(["LoneA", "LoneB"]);
  });

  it("gives the tab's rail button a value that no category name can have", () => {
    expect(researchTabValue("Water Discipline")).toBe("tab:Water Discipline");
    expect(isResearchTabValue(researchTabValue("Water Discipline"))).toBe(true);
    expect(isResearchTabValue("Water Discipline")).toBe(false);
    expect(isResearchTabValue("")).toBe(false);
  });

  it("puts the sections in the order the listing gives and a category it does not name after them", () => {
    const cards = build([row("LoneA", { category: "Vehicles" }), row("LoneB", { category: "Combat" }), row("LoneC", { category: "Other" })], []);
    expect(researchCardSections(cards, [], ["Vehicles", "Combat"]).map((section) => section.category)).toEqual(["Vehicles", "Combat", "Other"]);
    expect(researchCardSections(cards, [], ["Combat", "Vehicles"]).map((section) => section.category)).toEqual(["Combat", "Vehicles", "Other"]);
  });

  it("words a group result in whole phrases, singular and plural, and counts the pieces left out", () => {
    expect(groupResultLines({ changed: true, unlocked: ["A"], repaired: [], skippedLocked: [], skippedMissing: [], groupMarked: true })).toEqual([
      "Researched 1 piece.", "The group entry is marked purchased.", "The player will see it on next login."
    ]);
    expect(groupResultLines({ changed: true, unlocked: ["A", "B", "C"], repaired: ["D"], skippedLocked: [{ key: "E", name: "Boots" }], skippedMissing: ["F"] })).toEqual([
      "Researched 3 pieces.", "Repaired 1 piece.", "2 pieces were left out: the game keeps them locked, or they are not in the game data yet.", "Locked by the game: Boots.", "The player will see it on next login."
    ]);
    expect(groupResultLines({ changed: true, repaired: ["A", "B"], skippedLocked: [{ key: "C" }] })).toEqual([
      "Repaired 2 pieces.", "1 piece was left out: the game keeps it locked, or it is not in the game data yet.", "Locked by the game: C.", "The player will see it on next login."
    ]);
    expect(groupResultLines({ changed: false, alreadyUnlocked: ["A"] })).toEqual(["Nothing to unlock: every piece that can be unlocked here is done already."]);
    const many = ["A", "B", "C", "D", "E", "F", "G"].map((key) => ({ key, name: `Piece ${key}` }));
    expect(groupLockedNamesLine(many)).toBe("Locked by the game: Piece A, Piece B, Piece C, Piece D, Piece E, and 2 more.");
    expect(groupLockedNamesLine([])).toBe("");
    expect(groupConfirmMessage(4)).toBe("Research 4 pieces of this card for the character? The character must be offline. This writes to the character's save. Either every piece is written or none is.");
  });
});
