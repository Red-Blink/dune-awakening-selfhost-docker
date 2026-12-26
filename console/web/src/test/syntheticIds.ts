// Synthetic Discord ids for fixtures, built rather than written out so no credential-shaped literal sits in the tree.
export const SYNTHETIC_DISCORD_ID: string = Array.from({ length: 18 }, (_, index) => String((index % 9) + 1)).join("");
