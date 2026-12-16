// Items a type-restricted 1.6.0 storage container (Schematic, Ore, Sand,
// Components, Medical, Ammo) refused during Give, Fill or Add. The server
// reports them by name in `skippedNotAccepted` and writes nothing for them.
export type NotAcceptedItem = { templateId: string; name: string; reason?: string };

export const notAcceptedOneMessage = "This container does not accept this item, so it was skipped:";
export const notAcceptedManyMessage = "This container does not accept these items, so they were skipped:";
export const notAcceptedNothingMessage = "Nothing was added to the container.";

// One sentence naming every skipped item; the item names are the only
// variable part, so the fixed phrases above stay translatable.
export const notAcceptedAcceptsLead = "This container accepts only:";

// What a type-restricted container takes: a few example names and the total, so the
// operator sees why the item was refused and what to give instead.
export type ContainerAccepts = { names: string[]; total: number };

export function notAcceptedNotice(skipped: NotAcceptedItem[] | undefined, addedAnything: boolean, accepts?: ContainerAccepts): string {
  if (!skipped || skipped.length === 0) return "";
  const lead = skipped.length === 1 ? notAcceptedOneMessage : notAcceptedManyMessage;
  const names = skipped.map((entry) => entry.name || entry.templateId).join(", ");
  const base = addedAnything ? `${lead} ${names}.` : `${lead} ${names}. ${notAcceptedNothingMessage}`;
  if (!accepts || accepts.names.length === 0) return base;
  const more = accepts.total > accepts.names.length ? `, +${accepts.total - accepts.names.length}` : "";
  return `${base} ${notAcceptedAcceptsLead} ${accepts.names.join(", ")}${more}.`;
}
