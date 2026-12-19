import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// Which items the six type-restricted 1.6.0 storage containers accept, read
// from runtime/data/typed-container-rules.json (ids and tag names only; see
// the file's own description). Give, Fill and Add Item to Container consult
// this so the Console does not write an item into a container that the game
// would refuse by hand.
//
// Missing data must not turn a specialized container into ordinary storage.
// Keep these identities available even when the data file cannot be read.
const specialized = new Set(["schematic", "ore", "sand", "components", "medical", "ammo"]
  .map((type) => type + "container_placeable"));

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
      ids: listed,
      // The ids as the data file spells them, for the picker that offers only what the container takes.
      idList: [...listed.values()].sort((a, b) => a.localeCompare(b))
    });
  }
  return rules;
}

function typedContainerRules() {
  if (rulesCache) return rulesCache;
  try {
    rulesCache = buildTypedContainerRules(JSON.parse(readFileSync(rulesPath(), "utf8")));
  } catch (error) {
    console.warn(`typed-container-rules.json could not be loaded -- specialized storage writes are disabled: ${error?.message || "unknown error"}`);
    rulesCache = new Map();
  }
  return rulesCache;
}

// Only positively identified members can be written. An unresolved tag
// contributes no IDs, while explicit IDs and resolved tags remain usable.
export function containerAcceptsItem(buildingType, templateId, rules = typedContainerRules()) {
  const ids = rules.get(normalizeContainerType(buildingType))?.ids;
  return { accepted: ids ? ids.has(String(templateId || "").toLowerCase()) : !isTypedContainerType(buildingType, rules) };
}

export function isTypedContainerType(buildingType, rules = typedContainerRules()) {
  const type = normalizeContainerType(buildingType);
  return specialized.has(type) || rules.has(type);
}

// null means ordinary storage. An empty list disables the picker.
export function typedContainerAcceptedIds(buildingType, rules = typedContainerRules()) {
  return rules.get(normalizeContainerType(buildingType))?.idList ?? (isTypedContainerType(buildingType, rules) ? [] : null);
}

// Spelling only. Authorization always uses the locked destination's own rule.
export function listedTemplateId(templateId, rules = typedContainerRules()) {
  const key = String(templateId || "").toLowerCase();
  for (const rule of rules.values()) {
    const id = rule.ids.get(key);
    if (id) return id;
  }
  return null;
}

export function _resetTypedContainerRulesForTests() {
  rulesCache = null;
}
