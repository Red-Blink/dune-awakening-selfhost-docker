// Items a type-restricted 1.6.0 storage container (Schematic, Ore, Sand,
// Components, Medical, Ammo) refused during Give, Fill or Add. The server
// reports them by name in `skippedNotAccepted` and writes nothing for them.
export type NotAcceptedItem = { templateId: string; name: string; reason?: string };

export const notAcceptedOneMessage = "This container does not accept this item, so it was skipped:";
export const notAcceptedManyMessage = "This container does not accept these items, so they were skipped:";
export const notAcceptedNothingMessage = "Nothing was added to the container.";

// One sentence naming every skipped item; the item names are the only
// variable part, so the fixed phrases above stay translatable.
export function notAcceptedNotice(skipped: NotAcceptedItem[] | undefined, addedAnything: boolean): string {
  if (!skipped || skipped.length === 0) return "";
  const lead = skipped.length === 1 ? notAcceptedOneMessage : notAcceptedManyMessage;
  const names = skipped.map((entry) => entry.name || entry.templateId).join(", ");
  return addedAnything ? `${lead} ${names}.` : `${lead} ${names}. ${notAcceptedNothingMessage}`;
}
