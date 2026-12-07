import test from "node:test";
import assert from "node:assert/strict";
import { closeSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// Item pictures are the bulk of the Console's static files, so they are kept as 256-colour palette PNGs (the game's
// icons look the same at thumbnail size; see images/items/ATTRIBUTION.md, "Picture size"). This test fails a new full-colour
// picture, so a later art refresh cannot quietly bring the size back.
const ITEMS = fileURLToPath(new URL("../../web/public/images/items", import.meta.url));
const PALETTE = 3; // PNG colour type 3
const SMALL_BYTES = 8192; // a picture this small is not worth a palette (the 4-colour swatch tiles are 6 KB)
const MAX_BYTES = 300_000;
// Named exceptions: the game texture this picture is checked against is not in the extracted set, so a palette copy could not be
// measured against it; the file is kept as extracted.
const KEPT_FULL_COLOUR = new Set(["PortableLight.png"]);

function pngFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...pngFiles(path));
    else if (entry.name.endsWith(".png")) out.push(path);
  }
  return out;
}

function colourType(path) {
  const header = Buffer.alloc(26);
  const fd = openSync(path, "r");
  try {
    readSync(fd, header, 0, 26, 0);
  } finally {
    closeSync(fd);
  }
  return header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? header[25] : null;
}

test("every item picture is a palette PNG, a tiny file, or a named exception", () => {
  const files = pngFiles(ITEMS);
  assert.ok(files.length > 100, "the item pictures were not found");
  const full = files
    .map((path) => ({ name: relative(ITEMS, path).split("\\").join("/"), size: statSync(path).size, type: colourType(path) }))
    .filter((f) => f.type !== PALETTE && f.size > SMALL_BYTES && !KEPT_FULL_COLOUR.has(f.name));
  assert.deepEqual(full.map((f) => `${f.name} (${f.size} bytes, colour type ${f.type})`), [], "full-colour pictures must be written as 256-colour palette PNGs");
});

test("no item picture is larger than 300 KB", () => {
  const big = pngFiles(ITEMS).filter((path) => statSync(path).size > MAX_BYTES).map((path) => relative(ITEMS, path));
  assert.deepEqual(big, []);
});
