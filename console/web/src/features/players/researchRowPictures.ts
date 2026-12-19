import data from "./researchRowPictures.json";
import { researchPictureFor } from "./researchTabPictures";

// The picture of a row of the Research table and of the Crafting list: the picture of the item the research entry or the
// recipe is for. Pictures are the item pictures the console already ships (public/images/items); nothing new is added for them.
//
// Research: researchRowPictures.json gives the item of each research key (RCP_ recipe, BLD_ building patent, DA_GRP_ group). It is
// generated from the game's tech-tree data by scripts/build-research-row-pictures.mjs, which also lists, with the reason, the keys
// that have no item picture (noPicture); those rows show the placeholder. An entry of the Water Discipline tab keeps the picture
// its card already shows (researchTabPictures.ts).
// Crafting: the API sends the item id with each row (the schematic or building patent item the row lists).
export const ITEM_PICTURE_PLACEHOLDER = "/images/items/image-unavailable.png";

const items: Record<string, string> = data.pictures;

export const researchRowNoPicture: Record<string, string> = data.noPicture;

export function itemPictureUrl(itemId: string): string {
  return itemId ? `/images/items/${encodeURIComponent(itemId)}.png` : "";
}

export function researchRowItemId(key: string): string {
  return Object.prototype.hasOwnProperty.call(items, key) ? items[key] : "";
}

export function researchRowItemKeys(): string[] {
  return Object.keys(items);
}

// The picture of a research entry, or "" when it has none (the row then shows the placeholder).
export function researchRowPicture(key: string): string {
  return researchPictureFor(key) || itemPictureUrl(researchRowItemId(key));
}
