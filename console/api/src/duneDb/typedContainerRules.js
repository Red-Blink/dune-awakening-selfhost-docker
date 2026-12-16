import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// Which items the six type-restricted 1.6.0 storage containers accept, read
// from runtime/data/typed-container-rules.json (ids and tag names only; see
// the file's own description). Give, Fill and Add Item to Container consult
// this so the Console does not write an item into a container that the game
// would refuse by hand.
//
// Fail open only where the Console cannot prove the game refuses an item: a
// tag with no tagMembers entry is unresolved, and an unreadable data file leaves
// every container open (the behaviour before this check). An item id the item
// catalog does not carry is NOT such a case: a typed container takes it only
// when its own list names it, so a mistyped or invented id is refused.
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
    tagMembers.set(tag, (Array.isArray(members) ? members : []).map((id) => String(id)));
  }
  for (const [type, entry] of Object.entries(data?.containers || {})) {
    const listed = new Map();
    for (const id of Array.isArray(entry?.ids) ? entry.ids : []) listed.set(String(id).toLowerCase(), String(id));
    const tags = Array.isArray(entry?.tags) ? entry.tags.map(String) : [];
    for (const tag of tags) {
      if (tagMembers.has(tag)) for (const id of tagMembers.get(tag)) listed.set(id.toLowerCase(), id);
    }
    rules.set(normalizeContainerType(type), {
      ids: new Set(listed.keys()),
      // The ids as the data file spells them, for the picker that offers only what the container takes.
      idList: [...listed.values()].sort((a, b) => a.localeCompare(b)),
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
// allowed. Ids compare case-insensitively like the engine's template ids. An id
// outside the item catalog is no exception: the container takes it only if its
// own list names it.
export function containerAcceptsItem(buildingType, templateId, rules = typedContainerRules()) {
  const rule = rules.get(normalizeContainerType(buildingType));
  if (!rule) return { accepted: true };
  if (rule.ids.has(String(templateId || "").toLowerCase())) return { accepted: true };
  if (rule.unresolvedTags.length > 0) return { accepted: true, failOpen: true };
  return { accepted: false };
}

// True when the container type has a rule (one of the type-restricted 1.6.0 containers).
export function isTypedContainerType(buildingType, rules = typedContainerRules()) {
  return rules.has(normalizeContainerType(buildingType));
}

// The ids a typed container takes, or null for a container without a rule (and for a
// rule with an unresolved tag, whose list is incomplete). The web picker offers only these.
export function typedContainerAcceptedIds(buildingType, rules = typedContainerRules()) {
  const rule = rules.get(normalizeContainerType(buildingType));
  if (!rule || rule.unresolvedTags.length > 0) return null;
  return rule.idList;
}

// True when any typed container's own list names the id.
export function typedContainerListsItem(templateId, rules = typedContainerRules()) {
  const key = String(templateId || "").toLowerCase();
  for (const rule of rules.values()) if (rule.ids.has(key)) return true;
  return false;
}

export function _resetTypedContainerRulesForTests() {
  rulesCache = null;
}
