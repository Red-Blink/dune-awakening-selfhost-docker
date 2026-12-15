import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// Which items the six type-restricted 1.6.0 storage containers accept, read
// from runtime/data/typed-container-rules.json (ids and tag names only; see
// the file's own description). Give, Fill and Add Item to Container consult
// this so the Console does not write an item into a container that the game
// would refuse by hand.
//
// Fail open on purpose, wherever the Console cannot prove the game refuses an
// item: a tag with no tagMembers entry is unresolved, an item id outside the
// catalog on a container that lists a tag may carry a tag the file does not
// know unless the rule requires a verified match, and an unreadable data file leaves every container open (the
// behaviour before this check).
let rulesCache = null;

function rulesPath() {
  return [
    resolve(process.cwd(), "runtime/data/typed-container-rules.json"),
    resolve(process.cwd(), "../../runtime/data/typed-container-rules.json")
  ].find((candidate) => existsSync(candidate)) || resolve(process.cwd(), "runtime/data/typed-container-rules.json");
}

// The game ships these placeables as DA_BLD_C4<Name>_Placeable while the
// placement data drops the C4, so either spelling names the same container.
export function normalizeContainerType(buildingType) {
  return String(buildingType || "").trim().toLowerCase().replace(/^c4(?=\w*container_placeable$)/, "");
}

export function buildTypedContainerRules(data) {
  const rules = new Map();
  const tagMembers = new Map();
  for (const [tag, members] of Object.entries(data?.tagMembers || {})) {
    tagMembers.set(tag, new Set((Array.isArray(members) ? members : []).map((id) => String(id).toLowerCase())));
  }
  for (const [type, entry] of Object.entries(data?.containers || {})) {
    const ids = new Set((Array.isArray(entry?.ids) ? entry.ids : []).map((id) => String(id).toLowerCase()));
    const tags = Array.isArray(entry?.tags) ? entry.tags.map(String) : [];
    for (const tag of tags) {
      if (tagMembers.has(tag)) for (const id of tagMembers.get(tag)) ids.add(id);
    }
    rules.set(normalizeContainerType(type), {
      ids,
      allowUnknownItems: tags.length > 0 && entry?.allowUnknownItems !== false,
      unresolvedTags: tags.filter((tag) => !tagMembers.has(tag))
    });
  }
  return rules;
}

function typedContainerRules() {
  if (rulesCache) return rulesCache;
  try {
    rulesCache = buildTypedContainerRules(JSON.parse(readFileSync(rulesPath(), "utf8")));
  } catch (error) {
    console.warn(`typed-container-rules.json could not be loaded -- typed storage containers accept every item: ${error?.message || "unknown error"}`);
    rulesCache = new Map();
  }
  return rulesCache;
}

// { accepted: true } when the item may go in; { accepted: false } only when
// the container has a rule, every tag of it is resolved, and the id is not
// allowed. Ids compare case-insensitively like the engine's template ids.
// unknownItem marks an id the item catalog does not carry; the tag member
// lists only cover catalog items. Each tagged container can require a verified match.
export function containerAcceptsItem(buildingType, templateId, rules = typedContainerRules(), { unknownItem = false } = {}) {
  const rule = rules.get(normalizeContainerType(buildingType));
  if (!rule) return { accepted: true };
  if (rule.ids.has(String(templateId || "").toLowerCase())) return { accepted: true };
  if (rule.unresolvedTags.length > 0) return { accepted: true, failOpen: true };
  if (unknownItem && rule.allowUnknownItems) return { accepted: true, failOpen: true };
  return { accepted: false };
}

export function _resetTypedContainerRulesForTests() {
  rulesCache = null;
}
