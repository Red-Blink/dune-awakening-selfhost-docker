// Optional content packs in the bundled seed plan. A row tagged
// `content: "<id>"` belongs to a pack, and the whole template is left out of
// reseeds and buyback until an admin turns that pack on. Packs default off so
// a server still on an older game version never lists items it does not know.
export const MARKET_CONTENT_PACKS = Object.freeze([
  Object.freeze({ id: "1.6.0", label: "Polar Cap (1.6.0)" })
]);

const PACK_IDS = new Set(MARKET_CONTENT_PACKS.map((pack) => pack.id));

// Fails closed: anything but a known id in an array is treated as off.
export function readEnabledContentPacks(value) {
  if (!Array.isArray(value)) return [];
  const wanted = new Set(value);
  return MARKET_CONTENT_PACKS.filter((pack) => wanted.has(pack.id)).map((pack) => pack.id);
}

export function validateContentPacks(value) {
  if (!Array.isArray(value) || value.some((id) => !PACK_IDS.has(id))) {
    throw new Error(`contentPacks must be an array of known content pack ids: ${[...PACK_IDS].join(", ")}.`);
  }
  return readEnabledContentPacks(value);
}
