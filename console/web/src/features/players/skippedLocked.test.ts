import { describe, expect, it } from "vitest";
import { skippedLockedNote } from "./skippedLocked";

describe("skippedLockedNote", () => {
  it("adds nothing when the game locked no entry", () => {
    expect(skippedLockedNote(undefined)).toBe("");
    expect(skippedLockedNote([])).toBe("");
  });

  it("names a single entry by its display name, or by its key when it has no name", () => {
    expect(skippedLockedNote([{ key: "RCP_A", name: "Suit Boots" }])).toBe(" 1 entry is locked by the game and was left out: Suit Boots.");
    expect(skippedLockedNote([{ key: "RCP_A" }])).toBe(" 1 entry is locked by the game and was left out: RCP_A.");
  });

  it("names the first five entries and counts the rest", () => {
    const entries = Array.from({ length: 8 }, (_, index) => ({ key: `K${index}`, name: `Name ${index}` }));
    expect(skippedLockedNote(entries)).toBe(" 8 entries are locked by the game and were left out: Name 0, Name 1, Name 2, Name 3, Name 4, and 3 more.");
  });
});
