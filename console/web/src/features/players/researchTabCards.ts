// A tab of the game's Research screen (today only Water Discipline, game 1.6.0), drawn as one section per game category with a
// "learned / total" count, each a grid of cards with a name and a state. A group is one card and its member recipes are the
// stack on it; the page draws the group and leaves its members out. The game writes research entries lazily, so the sections,
// cards and totals come from the table of the tab that the API lists (tabEntries), and an entry the listing lacks is drawn as
// not in the game data yet and cannot be unlocked. The tab's name and the order of its sections come from the same listing
// (tabInfo), so the page keeps no copy of them.
// Display only: nothing here decides a write, and a single piece is bought through the same single-entry unlock as a table row.

// The tab as the listing describes it: its name (the value of each row's tab field) and its sections in the game's order.
export type ResearchTabInfo = { name: string; sections: string[] };

// The value of the tab's button in the category rail. It is never a category name: the main category button of the same name stays.
export const researchTabValue = (tabName: string) => `tab:${tabName}`;
export const isResearchTabValue = (value: string) => value.startsWith("tab:");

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
  // The entries a click writes, in order: the entry itself, or the pieces of a group that the group unlock will write (not
  // purchased, or purchased with the unlock missing, and not locked by the game). Empty when the card has no action.
  unlockKeys: string[];
  isGroup: boolean;
  partial: boolean;
  learned: boolean;
  repairCount: number;
  // For a group: how many pieces a click leaves as they are because they cannot be unlocked: locked by the game, or not in the
  // listing. Pieces that are done already are not counted.
  leftOut: number;
  searchText: string;
};

// The rows of the tab: those the listing has, and one made-up row for each entry of the table that the listing lacks.
export function researchTabRows(rows: ResearchCardRow[], tabEntries: ResearchTabEntry[], tabName: string): ResearchCardRow[] {
  const have = new Set(rows.map((row) => row.itemKey));
  const absent: ResearchCardRow[] = tabEntries
    .filter((entry) => !have.has(entry.itemKey))
    .map((entry) => ({
      itemKey: entry.itemKey,
      displayName: entry.displayName,
      category: entry.category,
      type: entry.type,
      tab: tabName,
      stackOf: entry.stackOf,
      unlocked: false,
      researchPurchased: false,
      unlockKind: "",
      locked: false,
      actionable: false,
      needsUnlockRepair: false,
      notInSave: true
    }));
  return rows.filter((row) => row.tab === tabName).concat(absent);
}

const groupLearned = (group: ResearchCardRow, pieces: ResearchCardRow[]) => group.researchPurchased || !pieces.some((piece) => !piece.researchPurchased);

function lockedCard(card: ResearchCard): ResearchCard {
  return { ...card, kind: "lock", label: "Locked by the game", detail: "The game keeps this entry locked.", title: "The game keeps this entry locked" };
}

function groupCard(card: ResearchCard, group: ResearchCardRow, pieces: ResearchCardRow[]): ResearchCard {
  const bought = pieces.filter((piece) => piece.researchPurchased);
  const left = pieces.filter((piece) => !piece.researchPurchased);
  // What the group unlock writes: every piece that is not done and that the game does not lock. A piece that is purchased but
  // missing its unlock is in it (a repair), and so is a piece that is not purchased.
  const canBuy = pieces.filter((piece) => piece.actionable && !piece.unlocked);
  // The pieces the click leaves as they are: not done, and not written (locked by the game, or not in the listing).
  const leftOut = pieces.filter((piece) => !piece.unlocked && !canBuy.includes(piece)).length;
  const held = left.filter((piece) => !piece.notInSave && !piece.actionable);
  const total = pieces.length;
  const named = { ...card, searchText: [card.searchText, ...pieces.map((piece) => piece.displayName)].join(" ") };
  if (!group.notInSave && group.locked) return lockedCard(named);
  if (groupLearned(group, pieces)) {
    const broken = pieces.filter((piece) => piece.needsUnlockRepair);
    const count = broken.length;
    if (count) {
      return {
        ...named, kind: "fix", learned: true, repairCount: count, unlockKeys: canBuy.map((piece) => piece.itemKey), leftOut,
        label: count === 1 ? "Needs repair: purchased, 1 piece is missing its unlock" : `Needs repair: purchased, ${count} pieces are missing their unlock`,
        detail: "Select to repair",
        title: "Select to repair the unlock of the pieces that are missing it"
      };
    }
    const all = bought.length === total;
    return {
      ...named, kind: "ok", learned: true,
      label: "Purchased",
      // The entry itself is marked purchased while some pieces are not: say so on the card, not only in the hover text.
      detail: all ? `${total} pieces` : `Entry purchased; ${bought.length} of ${total} pieces`,
      title: all ? "Every piece of this entry is purchased" : "The entry itself is marked purchased"
    };
  }
  if (canBuy.length) {
    const partial = bought.length > 0;
    const count = bought.length;
    return {
      ...named, partial, unlockKeys: canBuy.map((piece) => piece.itemKey), leftOut,
      label: partial ? `${count} of ${total} pieces purchased` : "Not purchased",
      detail: !partial && canBuy.length === left.length ? `Select to unlock all ${total} pieces` : "Select to unlock the pieces left",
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
    ...named, kind: "lock", partial, leftOut,
    label: partial ? `Locked: ${count} of ${total} pieces purchased` : held.some((piece) => piece.locked) ? "Locked by the game" : "Cannot be unlocked here",
    detail: "The pieces left cannot be unlocked here.",
    title: "The console cannot unlock the pieces left"
  };
}

// One card per entry of the tab, except that a group is one card and its member recipes are the stack on it.
export function buildResearchCards(rows: ResearchCardRow[], tabEntries: ResearchTabEntry[], tabName: string): ResearchCard[] {
  const tabRows = researchTabRows(rows, tabEntries, tabName);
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
        detail: "Select to repair",
        title: building ? "Select to repair the unlock: the building this entry gives is missing" : "Select to repair the unlock: the recipe this entry gives is missing"
      };
    }
    if (row.actionable) return { ...card, unlockKeys: [row.itemKey], detail: "Select to unlock", title: "Select to unlock" };
    return { ...card, kind: "miss", detail: "It cannot be unlocked here.", title: "There is nothing to unlock for this entry here" };
  });
}

export type ResearchCardSection = { category: string; cards: ResearchCard[]; shown: ResearchCard[]; learned: number };

// The sections in the order the listing gives (a category it does not name follows, sorted), each with the cards the filter lets
// through and the "learned / total" count of all its cards. A section with no card, or none left by the filter, is left out.
export function researchCardSections(cards: ResearchCard[], filterTerms: string[], sectionOrder: string[]): ResearchCardSection[] {
  const extra = [...new Set(cards.map((card) => card.category))].filter((category) => !sectionOrder.includes(category)).sort();
  return [...sectionOrder, ...extra]
    .map((category) => {
      const all = cards.filter((card) => card.category === category);
      const shown = all
        .filter((card) => filterTerms.every((term) => card.searchText.toLowerCase().includes(term)))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { category, cards: all, shown, learned: all.filter((card) => card.learned).length };
    })
    .filter((section) => section.cards.length && (!filterTerms.length || section.shown.length));
}

// A piece the game keeps locked, as the group unlock endpoint names it: the research key and its display name.
export type SkippedLockedEntry = { key: string; name?: string };

// What the group unlock endpoint reports (the fields the page reads).
export type ResearchGroupResult = {
  changed?: boolean;
  unlocked?: string[];
  repaired?: string[];
  alreadyUnlocked?: string[];
  skippedLocked?: SkippedLockedEntry[];
  skippedMissing?: string[];
  leftOut?: number;
  groupMarked?: boolean;
};

// The sentences of a group result. Each is a whole phrase with numeric-only placeholders, singular and plural written out, so
// the translation catalog can hold it; the card the result belongs to is the card it is drawn on, so no name is spliced in.
export function groupConfirmMessage(count: number) {
  return `Research ${count} pieces of this card for the character? The character must be offline. This writes to the character's save. Either every piece is written or none is.`;
}

export function groupResearchedLine(count: number) {
  return count === 1 ? "Researched 1 piece." : `Researched ${count} pieces.`;
}

export function groupRepairedLine(count: number) {
  return count === 1 ? "Repaired 1 piece." : `Repaired ${count} pieces.`;
}

export function groupLeftOutLine(count: number) {
  return count === 1
    ? "1 piece was left out: the game keeps it locked, or it is not in the game data yet."
    : `${count} pieces were left out: the game keeps them locked, or they are not in the game data yet.`;
}

// Leads the line that names the pieces the game keeps locked; the names are game data and follow it unchanged.
export const groupLockedLabel = "Locked by the game:";
const LOCKED_NAMES_SHOWN = 5;

export function groupLockedNamesLine(entries: SkippedLockedEntry[] | undefined) {
  if (!entries?.length) return "";
  const names = entries.slice(0, LOCKED_NAMES_SHOWN).map((entry) => entry.name || entry.key);
  const more = entries.length - names.length;
  return `${groupLockedLabel} ${names.join(", ")}${more > 0 ? `, and ${more} more` : ""}.`;
}

export const groupMarkedMessage = "The group entry is marked purchased.";
export const groupNothingMessage = "Nothing to unlock: every piece that can be unlocked here is done already.";
export const groupNextLoginMessage = "The player will see it on next login.";
export const groupFailedMessage = "No piece of this card was changed.";

// The lines to show after a group unlock succeeded.
export function groupResultLines(result: ResearchGroupResult): string[] {
  const unlocked = result.unlocked?.length || 0;
  const repaired = result.repaired?.length || 0;
  const leftOut = Number(result.leftOut ?? ((result.skippedLocked?.length || 0) + (result.skippedMissing?.length || 0)));
  const lines: string[] = [];
  if (unlocked) lines.push(groupResearchedLine(unlocked));
  if (repaired) lines.push(groupRepairedLine(repaired));
  if (result.groupMarked) lines.push(groupMarkedMessage);
  if (!unlocked && !repaired && !result.groupMarked) lines.push(groupNothingMessage);
  if (leftOut) lines.push(groupLeftOutLine(leftOut));
  const lockedNames = groupLockedNamesLine(result.skippedLocked);
  if (lockedNames) lines.push(lockedNames);
  if (result.changed) lines.push(groupNextLoginMessage);
  return lines;
}
