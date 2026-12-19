import data from "./researchTabPictures.json";

// The game's picture for each entry of the Research screen's Water Discipline tab, by entry key (a recipe, a building patent or a
// group). The pictures are the ones the game draws for the entry: the item picture the console already ships
// (public/images/items) where the entry is an item, otherwise a picture copied from the game files into public/images/research.
// A group has the picture of its first member where that is an item, otherwise the game's picture for the group. An entry the game
// has no picture for would be listed under noPicture with the reason (none today); the card then keeps an empty picture slot.
const pictures: Record<string, string> = data.pictures;

export const researchTabNoPicture: Record<string, string> = data.noPicture;

export function researchPictureFor(key: string): string {
  return Object.prototype.hasOwnProperty.call(pictures, key) ? pictures[key] : "";
}

export function researchPictureKeys(): string[] {
  return Object.keys(pictures);
}
