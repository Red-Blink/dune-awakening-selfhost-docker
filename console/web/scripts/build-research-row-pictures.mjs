// Builds src/features/players/researchRowPictures.json: the item whose picture a Research table row shows, by research key.
//
//   node scripts/build-research-row-pictures.mjs <nodes-map.json>
//
// nodes-map.json is the list of the game's tech-tree nodes (one entry per research key: RCP_<recipe id>, BLD_<building>_Patent or a
// group's DA_GRP_ asset name) with the item each node is for, read from the game's own data tables (DT_BaseItems_*, the crafting
// recipe table and the TechTreeNode assets). The game's data is not in this repository, so the table is generated once per game
// release and committed; the script only reads that file and the shipped item pictures (public/images/items).
//
// Where an entry's item comes from, in this order:
//   1. The node's "from" field names the item it is for ("item <id> (<table>)"): a recipe node is the recipe of that item, and a
//      group node without a picture of its own takes the picture of its first member ("first member ... <- item <id> (...)").
//   2. A building node (BLD_<name>_Patent) is the unlock of the building patent item with the same name, which is how the console
//      already links the two (researchRecipeId in the API, and the Crafting list uses the patent item's id as the recipe id).
// An entry with no such item that has a picture file stays out of "pictures" and is listed under "noPicture" with the reason; the
// table then draws the console's placeholder picture.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, "..");
const itemPictures = resolve(webRoot, "public/images/items");
const output = resolve(webRoot, "src/features/players/researchRowPictures.json");

const source = process.argv[2];
if (!source) {
  console.error("usage: node scripts/build-research-row-pictures.mjs <nodes-map.json>");
  process.exit(2);
}
const nodes = JSON.parse(readFileSync(source, "utf8"));
if (!Array.isArray(nodes)) throw new Error("nodes-map.json must be a list of nodes");

// The file names are listed and compared exactly: the console is served from a case-sensitive file system, and a lookup by path
// would also match a different capitalisation on Windows and macOS.
const pictureFiles = new Set(readdirSync(itemPictures));
const hasPicture = (itemId) => /^[A-Za-z0-9_&.+()-]+$/.test(itemId) && pictureFiles.has(`${itemId}.png`);
const itemOf = (from) => /(?:^|<- )item (\S+) \(/.exec(String(from || ""))?.[1] || "";

// The recipe id the API links a building key to (researchRecipeId in console/api/src/duneDb/presentation.js).
const patentItemOf = (key) => {
  const recipeId = key.slice(4);
  return recipeId.endsWith("_Patent") ? recipeId : `${recipeId}_Patent`;
};

const pictures = {};
const noPicture = {};
const sources = { item: 0, groupFirstMember: 0, buildingPatent: 0 };
for (const node of [...nodes].sort((a, b) => (String(a.key) < String(b.key) ? -1 : String(a.key) > String(b.key) ? 1 : 0))) {
  const key = String(node.key || "");
  if (!/^[A-Za-z0-9_().+-]+$/.test(key)) throw new Error(`unusable research key ${JSON.stringify(key)}`);
  if (key in pictures || key in noPicture) continue; // two nodes can share a key (one recipe); the first decides
  const itemId = itemOf(node.from);
  if (itemId) {
    if (hasPicture(itemId)) {
      pictures[key] = itemId;
      sources[node.kind === "group" ? "groupFirstMember" : "item"] += 1;
    } else noPicture[key] = `the item ${itemId} has no picture in the console`;
    continue;
  }
  if (node.kind === "building") {
    const patent = patentItemOf(key);
    if (hasPicture(patent)) {
      pictures[key] = patent;
      sources.buildingPatent += 1;
    } else noPicture[key] = `the building patent item ${patent} has no picture in the console`;
    continue;
  }
  noPicture[key] = node.kind === "group"
    ? "the group has only the game's own picture for it, and no member names an item with a picture"
    : "the node names no item";
}

const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
writeFileSync(output, `${JSON.stringify({ pictures: sorted(pictures), noPicture: sorted(noPicture) }, null, 2)}\n`, "utf8");
console.log(JSON.stringify({ nodes: nodes.length, keys: Object.keys(pictures).length + Object.keys(noPicture).length, withPicture: Object.keys(pictures).length, placeholder: Object.keys(noPicture).length, sources }));
