import { describe, expect, it } from "vitest";
import { buildResearchCards, researchCardSections, type ResearchCardRow, type ResearchTabEntry } from "./researchTabCards";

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
});
