import { describe, expect, it } from "vitest";
import { ITEM_PICTURE_PLACEHOLDER, itemPictureUrl, researchRowItemId, researchRowItemKeys, researchRowNoPicture, researchRowPicture } from "./researchRowPictures";
import { researchPictureFor } from "./researchTabPictures";

// Every picture file under public/, found by the build tool without reading any of them.
const files = new Set(Object.keys(import.meta.glob("/public/images/items/*.png", { query: "?url" })).map((path) => path.replace(/^\/public/, "")));

// The research keys of the game's tech tree at 1.6.0 (1,185 nodes, two of which share one recipe key).
const RESEARCH_KEY_COUNT = 1184;

describe("research row pictures", () => {
  it("covers every research key with an item picture or a stated reason, never both", () => {
    const withPicture = researchRowItemKeys();
    const without = Object.keys(researchRowNoPicture);
    expect(withPicture.length + without.length).toBe(RESEARCH_KEY_COUNT);
    expect(withPicture.filter((key) => without.includes(key))).toEqual([]);
    for (const [key, reason] of Object.entries(researchRowNoPicture)) expect(reason.trim(), key).not.toBe("");
  });

  it("points every key at an item whose picture file exists in the shipped assets (exact file name)", () => {
    for (const key of researchRowItemKeys()) {
      const itemId = researchRowItemId(key);
      expect(itemId, key).toMatch(/^[A-Za-z0-9_&.+()-]+$/);
      const path = itemPictureUrl(itemId);
      expect(files.has(decodeURIComponent(path)), `${key} -> ${path}`).toBe(true);
    }
  });

  it("keeps the keys in the three shapes the game uses", () => {
    for (const key of [...researchRowItemKeys(), ...Object.keys(researchRowNoPicture)]) expect(key, key).toMatch(/^(RCP_|BLD_|DA_GRP_)[A-Za-z0-9_().+-]+$/);
  });

  it("gives most of the tree a picture", () => {
    expect(researchRowItemKeys().length).toBeGreaterThan(1050);
  });

  it("uses the Water Discipline tab's own picture for an entry of that tab, and the item picture otherwise", () => {
    expect(researchRowPicture("BLD_WaterTower_Patent")).toBe(researchPictureFor("BLD_WaterTower_Patent"));
    expect(researchRowPicture("BLD_WaterTower_Patent")).toMatch(/^\/images\/(research|items)\//);
    expect(researchRowPicture("RCP_HarkAr5_Recipe")).toBe("/images/items/HarkAr5.png");
  });

  it("gives a key without an item picture, an unknown key and an inherited property no picture", () => {
    const missing = Object.keys(researchRowNoPicture).find((key) => !researchPictureFor(key));
    expect(missing).toBeDefined();
    expect(researchRowPicture(missing as string)).toBe("");
    expect(researchRowPicture("RCP_NotAnEntry_Recipe")).toBe("");
    expect(researchRowPicture("constructor")).toBe("");
    expect(researchRowPicture("")).toBe("");
    expect(itemPictureUrl("")).toBe("");
  });

  it("escapes an item id that needs it", () => {
    expect(itemPictureUrl("A&B")).toBe("/images/items/A%26B.png");
    expect(files.has(ITEM_PICTURE_PLACEHOLDER)).toBe(true);
  });
});
