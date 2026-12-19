import data from "./skillPictures.json";

// The game's own pictures for the Skills tab: one icon per skill and one icon per school. Every entry names a game texture; the files
// are in public/images/skills (skills) and public/images/skills/schools (schools), with their hashes in public/images/skills/provenance.json.
// A skill with texture null has no picture and shows today's text card. The game has no picture for a skill tree, so trees get none.
export type SkillPictureEntry = { id: string; school: string; tree: string; name: string; texture: string | null };

const SKILL_PICTURE_DIR = "/images/skills";
const normalize = (value: string) => value.toLowerCase().replace(/^ability:\s*/, "").replace(/[^a-z0-9]/g, "");
const entries: SkillPictureEntry[] = data.skills;
const bySchoolAndName = new Map(entries.map((entry) => [`${normalize(entry.school)}:${normalize(entry.name)}`, entry]));
const byId = new Map(entries.map((entry) => [entry.id, entry]));

export const SKILL_PICTURE_ENTRIES: readonly SkillPictureEntry[] = entries;
export const SCHOOL_PICTURE_TEXTURES: Readonly<Record<string, string>> = data.schools;

// The picture URL for a skill card: by skill id when the live catalog gave one, else by school and name. null = no picture.
export function skillPicturePath(school: string, name: string, moduleId?: string): string | null {
  const entry = (moduleId ? byId.get(moduleId) : undefined) || bySchoolAndName.get(`${normalize(school)}:${normalize(name)}`);
  return entry?.texture ? `${SKILL_PICTURE_DIR}/${entry.texture}.png` : null;
}

export function schoolPicturePath(school: string): string | null {
  const texture = SCHOOL_PICTURE_TEXTURES[school];
  return texture ? `${SKILL_PICTURE_DIR}/schools/${texture}.png` : null;
}
