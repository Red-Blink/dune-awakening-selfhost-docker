// The bulk unlock routes leave out every entry the game keeps locked and name them in `skippedLocked`, a list of { key, name }.
// The result line of a bulk action ends with this note so the operator sees which entries the game refused.
import type { SkippedLockedEntry } from "../../api/players";

const SHOWN = 5;

export function skippedLockedNote(entries: SkippedLockedEntry[] | undefined): string {
  if (!entries?.length) return "";
  const names = entries.slice(0, SHOWN).map((entry) => entry.name || entry.key);
  const more = entries.length - names.length;
  const lead = entries.length === 1 ? "1 entry is locked by the game and was left out" : `${entries.length} entries are locked by the game and were left out`;
  return ` ${lead}: ${names.join(", ")}${more > 0 ? `, and ${more} more` : ""}.`;
}
