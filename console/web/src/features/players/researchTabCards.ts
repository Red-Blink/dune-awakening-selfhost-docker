// The Water Discipline tab of the game's Research screen (game 1.6.0.0), drawn as the Tau editor draws it: one section per
// game category (Water Discipline, Combat, Construction, Exploration, Vehicles) with a "learned / total" count, each a grid of
// cards with a name and a state. A group is one card and its member recipes are the stack on it; the page draws the group and
// leaves its members out. The decisions here are copied from Tau's Research tab (internal/web/static/app.js, rsCards and
// rsTabSections); the game writes research entries lazily, so the sections, cards and totals come from the table of the tab
// that the API lists (tabEntries), and an entry the listing lacks is drawn as not in the game data yet and cannot be unlocked.
// Display only: nothing here decides a write, and every piece is bought through the same single-entry unlock as a table row.

export const RESEARCH_TAB_NAME = "Water Discipline";
// The value of the tab's button in the category rail. It is never a category name: the main category button of the same name stays.
export const RESEARCH_TAB_VALUE = "tab:Water Discipline";
// The sections of the tab, in the game's order.
export const RESEARCH_TAB_SECTIONS = ["Water Discipline", "Combat", "Construction", "Exploration", "Vehicles"];

export type ResearchCardRow = {
  itemKey: string;
  displayName: string;
  category: string;
  type: string;
  tab?: string;
  stackOf?: string;
  unlocked: boolean;
  researchPurchased: boolean;
  unlockKind: string;
  locked?: boolean;
  actionable: boolean;
  needsUnlockRepair: boolean;
  // True for a made-up row of an entry the listing does not have; it is never sent anywhere.
  notInSave?: boolean;
};

export type ResearchTabEntry = { itemKey: string; displayName: string; category: string; type: string; stackOf: string };

export type ResearchCardKind = "ok" | "no" | "lock" | "fix" | "miss";

export type ResearchCard = {
  key: string;
  name: string;
  category: string;
  kind: ResearchCardKind;
  label: string;
  detail: string;
  title: string;
  // The entries a click unlocks, in order: the entry itself, or the pieces of a group that are not purchased (or are broken).
  // Empty when the card has no action.
  unlockKeys: string[];
  isGroup: boolean;
  partial: boolean;
  learned: boolean;
  repairCount: number;
  // For a group: how many pieces that are not purchased a click leaves out (locked by the game, or not in the listing).
  leftOut: number;
  searchText: string;
};

// The rows of the tab: those the listing has, and one made-up row for each entry of the table that the listing lacks.
export function researchTabRows(rows: ResearchCardRow[], tabEntries: ResearchTabEntry[]): ResearchCardRow[] {
  const have = new Set(rows.map((row) => row.itemKey));
  const absent: ResearchCardRow[] = tabEntries
    .filter((entry) => !have.has(entry.itemKey))
    .map((entry) => ({
      itemKey: entry.itemKey,
      displayName: entry.displayName,
      category: entry.category,
      type: entry.type,
      tab: RESEARCH_TAB_NAME,
      stackOf: entry.stackOf,
      unlocked: false,
      researchPurchased: false,
      unlockKind: "",
      locked: false,
      actionable: false,
      needsUnlockRepair: false,
      notInSave: true
    }));
  return rows.filter((row) => row.tab === RESEARCH_TAB_NAME).concat(absent);
}

const groupLearned = (group: ResearchCardRow, pieces: ResearchCardRow[]) => group.researchPurchased || !pieces.some((piece) => !piece.researchPurchased);

function lockedCard(card: ResearchCard): ResearchCard {
  return { ...card, kind: "lock", label: "Locked by the game", detail: "The game keeps this entry locked.", title: "The game keeps this entry locked" };
}

function groupCard(card: ResearchCard, group: ResearchCardRow, pieces: ResearchCardRow[]): ResearchCard {
  const bought = pieces.filter((piece) => piece.researchPurchased);
  const left = pieces.filter((piece) => !piece.researchPurchased);
  const canBuy = pieces.filter((piece) => piece.actionable && !piece.unlocked);
  const held = left.filter((piece) => !piece.notInSave && !piece.actionable);
  const total = pieces.length;
  const named = { ...card, searchText: [card.searchText, ...pieces.map((piece) => piece.displayName)].join(" ") };
  if (!group.notInSave && group.locked) return lockedCard(named);
  if (groupLearned(group, pieces)) {
    const broken = pieces.filter((piece) => piece.needsUnlockRepair);
    const count = broken.length;
    if (count) {
      return {
        ...named, kind: "fix", learned: true, repairCount: count, unlockKeys: broken.map((piece) => piece.itemKey),
        label: count === 1 ? "Needs repair: purchased, 1 piece is missing its unlock" : `Needs repair: purchased, ${count} pieces are missing their unlock`,
        detail: "Click to repair",
        title: "Click to repair the unlock of the pieces that are missing it"
      };
    }
    const all = bought.length === total;
    return {
      ...named, kind: "ok", learned: true,
      label: "Purchased",
      detail: all ? `${total} pieces` : `${bought.length} of ${total} pieces`,
      title: all ? "Every piece of this entry is purchased" : "The entry itself is marked purchased"
    };
  }
  if (canBuy.length) {
    const partial = bought.length > 0;
    const count = bought.length;
    return {
      ...named, partial, unlockKeys: canBuy.map((piece) => piece.itemKey), leftOut: left.length - canBuy.length,
      label: partial ? `${count} of ${total} pieces purchased` : "Not purchased",
      detail: !partial && canBuy.length === left.length ? `Click to unlock all ${total} pieces` : "Click to unlock the pieces left",
      title: "Unlocks every piece of this entry that is not purchased yet"
    };
  }
  if (!held.length) {
    return {
      ...named, kind: "miss",
      label: group.notInSave ? "Not in the game data yet" : "Not purchased",
      detail: "Its pieces are not in the game data yet, so they cannot be unlocked here.",
      title: "The game has not written these entries yet"
    };
  }
  const partial = bought.length > 0;
  const count = bought.length;
  return {
    ...named, kind: "lock", partial,
    label: partial ? `Locked: ${count} of ${total} pieces purchased` : held.some((piece) => piece.locked) ? "Locked by the game" : "Cannot be unlocked here",
    detail: "The pieces left cannot be unlocked here.",
    title: "The console cannot unlock the pieces left"
  };
}

// One card per entry of the tab, except that a group is one card and its member recipes are the stack on it.
export function buildResearchCards(rows: ResearchCardRow[], tabEntries: ResearchTabEntry[]): ResearchCard[] {
  const tabRows = researchTabRows(rows, tabEntries);
  const keys = new Set(tabRows.map((row) => row.itemKey));
  const stacks = new Map<string, ResearchCardRow[]>();
  for (const row of tabRows) {
    if (row.stackOf && keys.has(row.stackOf)) stacks.set(row.stackOf, [...(stacks.get(row.stackOf) || []), row]);
  }
  return tabRows.filter((row) => !(row.stackOf && keys.has(row.stackOf))).map((row): ResearchCard => {
    const card: ResearchCard = {
      key: row.itemKey, name: row.displayName, category: row.category, kind: "no",
      label: "Not purchased", detail: "", title: "", unlockKeys: [], isGroup: false, partial: false, learned: false, repairCount: 0, leftOut: 0,
      searchText: [row.displayName, row.itemKey, row.category].join(" ")
    };
    const pieces = stacks.get(row.itemKey) || [];
    if (row.type === "Group" && pieces.length) return groupCard({ ...card, isGroup: true }, row, pieces);
    if (row.notInSave) {
      return { ...card, kind: "miss", label: "Not in the game data yet", detail: "It cannot be unlocked here until the game writes it.", title: "The game has not written this entry yet" };
    }
    if (row.type === "Group") {
      // A group marker with no piece in the table or the listing: nothing to unlock.
      if (row.locked) return lockedCard(card);
      if (row.researchPurchased) return { ...card, kind: "ok", learned: true, label: "Purchased", title: "Purchased" };
      return { ...card, kind: "miss", detail: "It has no pieces to unlock here.", title: "A group marker with no pieces in the listing" };
    }
    if (row.locked) return lockedCard(card);
    if (row.unlocked) return { ...card, kind: "ok", learned: true, label: "Purchased", title: "Purchased" };
    if (row.researchPurchased) {
      const building = row.unlockKind === "building";
      return {
        ...card, kind: "fix", learned: true, repairCount: 1, unlockKeys: [row.itemKey],
        label: building ? "Needs repair: purchased, building missing" : "Needs repair: purchased, recipe missing",
        detail: "Click to repair",
        title: building ? "Click to repair the unlock: the building this entry gives is missing" : "Click to repair the unlock: the recipe this entry gives is missing"
      };
    }
    if (row.actionable) return { ...card, unlockKeys: [row.itemKey], detail: "Click to unlock", title: "Click to unlock" };
    return { ...card, kind: "miss", detail: "It cannot be unlocked here.", title: "There is nothing to unlock for this entry here" };
  });
}

export type ResearchCardSection = { category: string; cards: ResearchCard[]; shown: ResearchCard[]; learned: number };

// The sections in the game's order (a category the table does not know follows, sorted), each with the cards the filter lets
// through and the "learned / total" count of all its cards. A section with no card, or none left by the filter, is left out.
export function researchCardSections(cards: ResearchCard[], filterTerms: string[]): ResearchCardSection[] {
  const extra = [...new Set(cards.map((card) => card.category))].filter((category) => !RESEARCH_TAB_SECTIONS.includes(category)).sort();
  return [...RESEARCH_TAB_SECTIONS, ...extra]
    .map((category) => {
      const all = cards.filter((card) => card.category === category);
      const shown = all
        .filter((card) => filterTerms.every((term) => card.searchText.toLowerCase().includes(term)))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { category, cards: all, shown, learned: all.filter((card) => card.learned).length };
    })
    .filter((section) => section.cards.length && (!filterTerms.length || section.shown.length));
}
