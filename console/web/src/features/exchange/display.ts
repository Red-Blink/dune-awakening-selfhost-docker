export const EXCHANGE_CATEGORY_LABELS: Record<string, string> = {
  armor: "Armor",
  augments: "Augments",
  buildings: "Buildings",
  clothing: "Clothing",
  components: "Components",
  consumables: "Consumables",
  contracts: "Contracts",
  customizations: "Customizations",
  emotes: "Emotes",
  gadgets: "Gadgets",
  misc: "Misc",
  resources: "Resources",
  schematics: "Schematics",
  vehicles: "Vehicles",
  weapons: "Weapons"
};

/** Formats raw Exchange text as a human-facing label without changing IDs. */
export function exchangeDisplayLabel(value: unknown, humanizeSeparators = false) {
  const text = String(value ?? "").trim();
  const known = EXCHANGE_CATEGORY_LABELS[text.toLowerCase()];
  if (known) return known;
  const label = humanizeSeparators ? text.replace(/[_-]+/g, " ") : text;
  return label.replace(/(^|[\s-])(\p{L})/gu, (_match, prefix: string, letter: string) => `${prefix}${letter.toLocaleUpperCase()}`);
}

// "HarkoVillage_EX" is shown as "Harko Village (ID 11)".
export function exchangeName({ exchangeId, isGlobal, name = "" }: { exchangeId: string; isGlobal?: boolean; name?: string }) {
  const label = isGlobal ? "Global" : name.replace(/_EX$/i, "").replace(/_/g, " ").replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").trim();
  return label ? `${label} (ID ${exchangeId})` : `Exchange ${exchangeId}`;
}

export function itemMeta(category: string, tier?: number | null) {
  return [exchangeDisplayLabel(category, true), tier ? `Tier ${tier}` : ""].filter(Boolean).join(" · ");
}
