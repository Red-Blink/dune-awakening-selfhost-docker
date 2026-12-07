import decrees from "./decrees.json";
import houses from "./houses.json";
import placeables from "./placeables.json";
import specializations from "./specializations.json";
import vehicles from "./vehicles.json";

// Game textures shown next to rows in the Vehicles, Bases (inventory containers), Landsraad
// and Specialization views. Each JSON file maps the key the API sends for a row to the
// game texture it was exported from and the picture file under /images. The files are
// generated (see docs/console/game-pictures.md); do not edit them by hand.
export type GamePictureEntry = { texture: string; file: string; source: string };
export type GamePictureMap = Record<string, GamePictureEntry>;

// Own-property lookup so a key like "constructor" can never resolve through the prototype.
function pictureUrl(map: GamePictureMap, key: unknown): string | null {
  const name = typeof key === "string" ? key.trim() : "";
  if (!name || !Object.prototype.hasOwnProperty.call(map, name)) return null;
  return `/images/${map[name].file}`;
}

export const vehiclePictureMap: GamePictureMap = vehicles;
// Keyed by VehicleRow.type (the label the API derives from the actor class).
export function vehiclePicture(type: unknown): string | null {
  return pictureUrl(vehiclePictureMap, type);
}

export const housePictureMap: GamePictureMap = houses;
// Keyed by the saved Landsraad house id (LandsraadTask.house_name, e.g. "DA_HouseAlexin").
export function housePicture(houseName: unknown): string | null {
  return pictureUrl(housePictureMap, houseName);
}

export const decreePictureMap: GamePictureMap = decrees;
// Keyed by the saved decree id (landsraad_decrees.decree_name, e.g. "ExperienceRateIncrease").
export function decreePicture(decreeName: unknown): string | null {
  return pictureUrl(decreePictureMap, decreeName);
}

export const specializationPictureMap: GamePictureMap = specializations;
// Keyed by the specialization track type (dune.specialization_tracks.track_type).
export function specializationPicture(trackType: unknown): string | null {
  return pictureUrl(specializationPictureMap, trackType);
}

export const placeablePictureMap: GamePictureMap = placeables;
// Keyed by the lowercase dune.placeables.building_type the Bases inventory sends as
// container.buildingType (both the plain and the C4-prefixed spelling of a 1.6.0 building).
export function placeablePicture(buildingType: unknown): string | null {
  return pictureUrl(placeablePictureMap, typeof buildingType === "string" ? buildingType.toLowerCase() : buildingType);
}
