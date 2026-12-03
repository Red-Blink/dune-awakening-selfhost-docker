// The game keeps some research entries locked: a character's TechKnowledge list stores them as UnlockedState "ManuallyLocked".
// The console refuses to unlock such an entry. This file is the one place that decides whether a research key counts as locked,
// so every write that would give the same recipe or building asks the same question.
//
// A key counts as locked when any of these holds:
//   - this character's own row for the key is ManuallyLocked;
//   - an alias of the key is locked (BLD_X and BLD_X_Patent name the same building set);
//   - a DA_GRP_* group that lists the key as a member is locked.
// The exception is an entry this character already holds as Purchased: that is the game's own state for this character, and
// re-applying its recipe or building (a repair) is not an unlock.
//
// The caller supplies only the target character’s TechKnowledge list.
import { researchStackGroups, researchStackMembers } from "./researchWaterDisciplineTab.js";

export const RESEARCH_LOCKED_CODE = "research_locked_by_game";

// Thrown when a write is refused because the game keeps the entry locked. The API maps it to HTTP 409 with `code`.
export class ResearchLockedError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "ResearchLockedError";
    this.code = RESEARCH_LOCKED_CODE;
    this.conflict = true;
    this.details = details;
  }
}

const fold = (value) => String(value || "").toLowerCase();

// The keys that name the same unlock as `key`: BLD_X and BLD_X_Patent. Any other key has no alias.
export function researchKeyAliases(key) {
  const value = String(key || "");
  if (!value.startsWith("BLD_")) return [];
  const base = value.slice(4).replace(/_Patent$/i, "");
  return [`BLD_${base}`, `BLD_${base}_Patent`].filter((alias) => fold(alias) !== fold(value));
}

// The research keys that a recipe id or a building unlock id (for example "AmmoContainer_Patent") stands for.
export function researchKeysForUnlockId(unlockId) {
  const id = String(unlockId || "").trim();
  if (!id) return [];
  const base = id.replace(/_Patent$/i, "");
  return [`RCP_${id}`, `BLD_${base}`, `BLD_${base}_Patent`];
}

// group key -> member keys. The tab's groups come from the table; callers add other groups (the journey groups, whose members
// are recipe ids without the RCP_ prefix, are passed already prefixed).
export function researchGroupMembers(extraGroups = {}) {
  const groups = new Map();
  for (const group of researchStackGroups()) groups.set(group, [...researchStackMembers(group)]);
  for (const [group, members] of Object.entries(extraGroups)) groups.set(group, [...(groups.get(group) || []), ...members]);
  return groups;
}

// The groups that list `key` as a member.
export function researchGroupsOfKey(key, groupMembers = researchGroupMembers()) {
  const wanted = new Set([fold(key), ...researchKeyAliases(key).map(fold)]);
  return [...groupMembers.entries()]
    .filter(([, members]) => members.some((member) => wanted.has(fold(member))))
    .map(([group]) => group);
}

// Decides whether any of `keys` is locked by the game. Returns null when none is, else { key, lockedKey, via, source }:
//   via    "entry" | "alias" | "group"      which relation made it locked
// `items` is the target character's stored TechKnowledge list.
export function findResearchLock(keys, { items = [], groupMembers = researchGroupMembers() } = {}) {
  const own = { locked: new Set(), purchased: new Set() };
  for (const item of Array.isArray(items) ? items : []) {
    if (!item?.ItemKey) continue;
    if (item.UnlockedState === "ManuallyLocked") own.locked.add(fold(item.ItemKey));
    if (item.UnlockedState === "Purchased") own.purchased.add(fold(item.ItemKey));
  }
  for (const key of keys) {
    if (own.purchased.has(fold(key)) && !own.locked.has(fold(key))) continue;
    const related = [
      { lockedKey: key, via: "entry" },
      ...researchKeyAliases(key).map((lockedKey) => ({ lockedKey, via: "alias" })),
      ...researchGroupsOfKey(key, groupMembers).map((lockedKey) => ({ lockedKey, via: "group" }))
    ];
    for (const { lockedKey, via } of related) {
      if (own.locked.has(fold(lockedKey))) return { key, lockedKey, via, source: "character" };
    }
  }
  return null;
}

// The refusal text for a lock found by findResearchLock.
export function researchLockMessage(lock) {
  const what = lock.via === "group"
    ? `Research entry ${lock.key} belongs to the group ${lock.lockedKey}, which the game keeps locked (ManuallyLocked)`
    : lock.via === "alias"
      ? `Research entry ${lock.key} is the same unlock as ${lock.lockedKey}, which the game keeps locked (ManuallyLocked)`
      : `Research entry ${lock.key} is locked by the game (ManuallyLocked)`;
  return `${what} and cannot be unlocked here. Nothing was changed.`;
}

export function researchLockError(lock) {
  return new ResearchLockedError(researchLockMessage(lock), { key: lock.key, lockedKey: lock.lockedKey, via: lock.via, source: lock.source });
}
