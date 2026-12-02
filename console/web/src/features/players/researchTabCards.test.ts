import { describe, expect, it } from "vitest";
import { buildResearchCards, groupConfirmMessage, groupResultLines, researchCardSections, type ResearchCardRow, type ResearchTabEntry } from "./researchTabCards";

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
    const cards = buildResearchCards([marker(), piece("PieceA")], stackEntries);
    expect(cards.map((card) => card.key)).toEqual([groupId]);
    const lone = buildResearchCards([], [entryOf("LoneA", "Exploration", "Building")]);
    expect(lone[0]).toMatchObject({ kind: "miss", label: "Not in the game data yet", unlockKeys: [] });
  });

  it("buys only the pieces that are not purchased and not locked, never the marker", () => {
    const rows = [marker(), piece("PieceA", bought), piece("PieceB"), piece("PieceC", { locked: true, actionable: false })];
    const [card] = buildResearchCards(rows, stackEntries);
    expect(card).toMatchObject({ isGroup: true, learned: false, partial: true, unlockKeys: ["PieceB"], leftOut: 1 });
    expect(card.label).toBe("1 of 3 pieces purchased");
  });

  it("calls a group purchased when its marker is, or when every piece is, and repairs only broken pieces", () => {
    const byMarker = buildResearchCards([marker({ researchPurchased: true, unlocked: true }), piece("PieceA"), piece("PieceB"), piece("PieceC")], stackEntries)[0];
    expect(byMarker).toMatchObject({ kind: "ok", learned: true, label: "Purchased", unlockKeys: [] });
    const byPieces = buildResearchCards([marker(), ...pieces.map((id) => piece(id, bought))], stackEntries)[0];
    expect(byPieces).toMatchObject({ kind: "ok", learned: true, detail: "3 pieces" });
    const broken = buildResearchCards([marker({ researchPurchased: true }), piece("PieceA", bought), piece("PieceB", { researchPurchased: true, needsUnlockRepair: true }), piece("PieceC", bought)], stackEntries)[0];
    expect(broken).toMatchObject({ kind: "fix", learned: true, unlockKeys: ["PieceB"], repairCount: 1 });
  });

  it("counts the pieces a click leaves out from the pieces actually skipped, never below zero", () => {
    const brokenPiece = (id: string) => piece(id, { researchPurchased: true, needsUnlockRepair: true });
    // Two purchased pieces missing their unlock and one the game keeps locked: both broken ones are written, one is left out.
    const [mix] = buildResearchCards([marker({ researchPurchased: true }), brokenPiece("PieceA"), brokenPiece("PieceB"), piece("PieceC", { locked: true, actionable: false })], stackEntries);
    expect(mix).toMatchObject({ kind: "fix", unlockKeys: ["PieceA", "PieceB"], leftOut: 1 });
    // A broken piece and a piece the listing lacks: the missing one is left out, so the count is 1, not 0.
    const [absent] = buildResearchCards([marker({ researchPurchased: true }), brokenPiece("PieceA"), piece("PieceB", bought)], stackEntries);
    expect(absent).toMatchObject({ kind: "fix", unlockKeys: ["PieceA"], leftOut: 1 });
    // Not learned yet: a purchased piece, a broken one, a buyable one and a locked one.
    const [open] = buildResearchCards([marker(), piece("PieceA", bought), brokenPiece("PieceB"), piece("PieceC")], stackEntries);
    expect(open).toMatchObject({ kind: "no", unlockKeys: ["PieceB", "PieceC"], leftOut: 0 });
    const [partlyLocked] = buildResearchCards([marker(), piece("PieceA", bought), piece("PieceB"), piece("PieceC", { locked: true, actionable: false })], stackEntries);
    expect(partlyLocked.leftOut).toBe(1);
    // Nothing is left out when every piece that is not done is written.
    const [all] = buildResearchCards([marker(), piece("PieceA", bought), piece("PieceB"), piece("PieceC")], stackEntries);
    expect(all.leftOut).toBe(0);
  });

  it("shows a locked plain entry as locked with no action, and a purchased one with a missing unlock as a repair", () => {
    const [locked] = buildResearchCards([row("LoneA", { locked: true, actionable: false })], []);
    expect(locked).toMatchObject({ kind: "lock", label: "Locked by the game", unlockKeys: [] });
    const [fix] = buildResearchCards([row("LoneB", { researchPurchased: true, needsUnlockRepair: true })], []);
    expect(fix).toMatchObject({ kind: "fix", unlockKeys: ["LoneB"], label: "Needs repair: purchased, building missing" });
    const [ok] = buildResearchCards([row("LoneC", bought)], []);
    expect(ok).toMatchObject({ kind: "ok", learned: true, label: "Purchased" });
  });

  it("orders the sections as the game does, counts learned over total and drops sections the filter empties", () => {
    const rows = [row("LoneA", { category: "Vehicles", ...bought, displayName: "Alpha" }), row("LoneB", { category: "Vehicles", displayName: "Beta" }), row("LoneC", { category: "Water Discipline", displayName: "Gamma" })];
    const cards = buildResearchCards(rows, []);
    const sections = researchCardSections(cards, []);
    expect(sections.map((section) => [section.category, section.learned, section.cards.length])).toEqual([["Water Discipline", 0, 1], ["Vehicles", 1, 2]]);
    const filtered = researchCardSections(cards, ["beta"]);
    expect(filtered.map((section) => section.category)).toEqual(["Vehicles"]);
    expect(filtered[0].shown.map((card) => card.name)).toEqual(["Beta"]);
    expect(filtered[0]).toMatchObject({ learned: 1 });
  });

  it("words a group result in whole phrases, singular and plural, and counts the pieces left out", () => {
    expect(groupResultLines({ changed: true, unlocked: ["A"], repaired: [], skippedLocked: [], skippedMissing: [], groupMarked: true })).toEqual([
      "Researched 1 piece.", "The group entry is marked purchased.", "The player will see it on next login."
    ]);
    expect(groupResultLines({ changed: true, unlocked: ["A", "B", "C"], repaired: ["D"], skippedLocked: ["E"], skippedMissing: ["F"] })).toEqual([
      "Researched 3 pieces.", "Repaired 1 piece.", "2 pieces were left out: the game keeps them locked, or they are not in the game data yet.", "The player will see it on next login."
    ]);
    expect(groupResultLines({ changed: true, repaired: ["A", "B"], skippedLocked: ["C"] })).toEqual([
      "Repaired 2 pieces.", "1 piece was left out: the game keeps it locked, or it is not in the game data yet.", "The player will see it on next login."
    ]);
    expect(groupResultLines({ changed: false, alreadyUnlocked: ["A"] })).toEqual(["Nothing to unlock: every piece that can be unlocked here is done already."]);
    expect(groupConfirmMessage(4)).toBe("Research 4 pieces of this card for the character? The character must be offline. This writes to the character's save. Either every piece is written or none is.");
  });
});
