import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Optional content packs in the bundled seed plan. A row tagged
// `content: "<id>"` belongs to a pack, and the whole template is left out of
// reseeds and buyback until an admin turns that pack on. Packs default off so
// a server still on an older game version never lists items it does not know.
export const MARKET_CONTENT_PACKS = Object.freeze([
  Object.freeze({ id: "1.6.0", label: "Polar Cap (1.6.0)" })
]);

const PACK_IDS = new Set(MARKET_CONTENT_PACKS.map((pack) => pack.id));

export function marketSupportsBloodAndIce(repoRoot) {
  try {
    const tags = readFileSync(resolve(repoRoot, "runtime/generated/image-tags.env"), "utf8");
    const match = tags.match(/^DUNE_WORLD_IMAGE_TAG=(\d+)-\d+-shipping[ \t]*$/m);
    return Boolean(match && Number(match[1]) >= 2194562);
  } catch {
    return false;
  }
}

export function marketCategoryMaskForBuild(templateId, kind, mask, supportsBloodAndIce) {
  if (supportsBloodAndIce || !/^T\d+_Augment_/i.test(templateId)) return mask;
  if (kind === "schematic" && mask === 0x04060000) return 0x04040000;
  if (kind === "equippable" && mask === 0x04050000) return 0x04030000;
  return mask;
}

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
