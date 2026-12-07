import { describe, expect, it } from "vitest";
import data from "./researchTabPictures.json";
import { researchPictureFor, researchPictureKeys, researchTabNoPicture } from "./researchTabPictures";

// Every picture file under public/, found by the build tool without reading any of them.
const files = new Set(Object.keys(import.meta.glob("/public/images/**/*.png", { query: "?url" })).map((path) => path.replace(/^\/public/, "")));

// The tab has 64 entries (the API side of this check, console/api/test/researchTabPictures.test.js, matches the keys against the
// tab's own table). A recipe, a building patent or a group each has a picture or a reason why it has none.
const TAB_ENTRY_COUNT = 64;

describe("research tab pictures", () => {
  it("covers every entry of the tab with a picture or a stated reason", () => {
    const withPicture = researchPictureKeys();
    const without = Object.keys(researchTabNoPicture);
    expect(withPicture.length + without.length).toBe(TAB_ENTRY_COUNT);
    expect(withPicture.filter((key) => without.includes(key))).toEqual([]);
    for (const [key, reason] of Object.entries(researchTabNoPicture)) expect(reason.trim(), key).not.toBe("");
  });

  it("points every entry at a picture file that exists in the shipped assets", () => {
    for (const key of researchPictureKeys()) {
      const path = researchPictureFor(key);
      expect(path, key).toMatch(/^\/images\/(items|research)\/[A-Za-z0-9_]+\.png$/);
      expect(files.has(path), `${key} -> ${path}`).toBe(true);
    }
  });

  it("gives an unknown key no picture and does not read inherited object properties", () => {
    expect(researchPictureFor("NotAnEntry")).toBe("");
    expect(researchPictureFor("constructor")).toBe("");
    expect(researchPictureFor("")).toBe("");
  });

  it("keeps the shipped research pictures to the ones the table uses", () => {
    const own = Object.values(data.pictures).filter((path) => path.startsWith("/images/research/"));
    const shipped = [...files].filter((path) => path.startsWith("/images/research/"));
    expect(shipped.sort()).toEqual([...own].sort());
  });

});
