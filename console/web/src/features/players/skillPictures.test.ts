import { describe, expect, it } from "vitest";
import { PLAYER_ADMIN_SKILL_TREES } from "./CharacterAdminUI";
import { SCHOOL_PICTURE_TEXTURES, SKILL_PICTURE_ENTRIES, schoolPicturePath, skillPicturePath } from "./skillPictures";
import data from "./skillPictures.json";
import provenance from "../../../public/images/skills/provenance.json";
import catalog from "../../../../../runtime/data/admin-skill-modules.json";

// The picture map is keyed by the game's skill ids; the Skills tab cards are keyed by school and name. These tests tie the two
// together through the admin skill catalog, so a card cannot lose its picture, or silently have none, without a failing test.
// (The file hashes are checked by console/api/test/skillPictures.test.js: the web package has no node types.)
const normalize = (value: string) => value.toLowerCase().replace(/^ability:\s*/, "").replace(/[^a-z0-9]/g, "");
const catalogByKey = new Map(catalog.map((row) => [`${normalize(row.category)}:${normalize(row.name)}`, row]));
const catalogById = new Map(catalog.map((row) => [row.id, row]));
const cards = Object.entries(PLAYER_ADMIN_SKILL_TREES).flatMap(([school, trees]) =>
  trees.flatMap((tree) => tree.cards.map((card) => ({ school, tree: tree.tree, name: card.name })))
);
const entryByCard = new Map(SKILL_PICTURE_ENTRIES.map((entry) => [`${normalize(entry.school)}:${normalize(entry.name)}`, entry]));
const skillTextures = provenance.skill_textures as Record<string, unknown>;
const schoolTextures = provenance.school_textures as Record<string, unknown>;

describe("skill picture map is tied to the Skills tab cards and the skill catalog", () => {
  it("has cards to check", () => {
    expect(cards.length).toBe(108);
  });

  it.each(cards)("$school / $tree / $name has a picture entry that matches the catalog", ({ school, tree, name }) => {
    const entry = entryByCard.get(`${normalize(school)}:${normalize(name)}`);
    expect(entry, `no picture entry for "${name}" in ${school}`).toBeDefined();
    expect(entry?.tree).toBe(tree);
    const row = catalogByKey.get(`${normalize(school)}:${normalize(name)}`);
    expect(entry?.id, `catalog id of "${name}" in ${school}`).toBe(row?.id);
  });

  it("gives every entry a shipped, listed texture or an explicit no-picture reason", () => {
    const noPicture: string[] = [];
    for (const entry of SKILL_PICTURE_ENTRIES) {
      if (entry.texture === null) {
        noPicture.push(entry.id);
        expect((entry as { reason?: string }).reason, `${entry.id} has no picture and no reason`).toMatch(/\S/);
      } else {
        expect(skillTextures[entry.texture], `${entry.id}: texture ${entry.texture} is not in provenance.json`).toBeDefined();
      }
    }
    expect(noPicture).toEqual([]); // today every card has a picture
  });

  it("lists no entry for an id the catalog does not know, no duplicate id, and no unused texture", () => {
    const ids = SKILL_PICTURE_ENTRIES.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of SKILL_PICTURE_ENTRIES) expect(catalogById.has(entry.id), `${entry.id} is not in the catalog`).toBe(true);
    const used = new Set(SKILL_PICTURE_ENTRIES.map((entry) => entry.texture).filter(Boolean));
    expect([...Object.keys(skillTextures)].filter((texture) => !used.has(texture))).toEqual([]);
  });

  it("has one school picture per school the tab lists", () => {
    expect(Object.keys(SCHOOL_PICTURE_TEXTURES).sort()).toEqual(Object.keys(PLAYER_ADMIN_SKILL_TREES).sort());
    for (const texture of Object.values(SCHOOL_PICTURE_TEXTURES)) expect(schoolTextures[texture]).toBeDefined();
    expect(Object.keys(data.schools).length).toBe(5);
  });
});

describe("skill picture lookup", () => {
  it("finds a picture by school and name, and by id when the live catalog gave one", () => {
    expect(skillPicturePath("Trooper", "Energy Capsule")).toBe("/images/skills/T_UI_IconAbilityEnergyCapsule_D.png");
    expect(skillPicturePath("Trooper", "Energy Capsule", "Skills.Ability.EnergyCapsule")).toBe("/images/skills/T_UI_IconAbilityEnergyCapsule_D.png");
    expect(skillPicturePath("Bene Gesserit", "Weirding Step")).toMatch(/^\/images\/skills\/T_UI_.*_D\.png$/);
  });

  it("returns null for a skill without a picture and for unknown names", () => {
    expect(skillPicturePath("Trooper", "No Such Skill")).toBeNull();
    expect(skillPicturePath("Nobody", "Energy Capsule")).toBeNull();
  });

  it("finds the school picture and none for an unknown school", () => {
    expect(schoolPicturePath("Mentat")).toBe("/images/skills/schools/T_UI_SkilltreeNavMentat_D.png");
    expect(schoolPicturePath("Sukdoctor")).toBeNull();
  });
});
