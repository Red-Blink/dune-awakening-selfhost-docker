import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { researchTabKeys } from "../src/duneDb/researchWaterDisciplineTab.js";

// Every one of the 64 entries of the Research screen's Water Discipline tab has a picture file on the web side, or is on the
// explicit no-picture list with a reason (the card then keeps an empty picture slot). The web test beside the table checks the
// same files from the other side.
const WEB_PUBLIC = new URL("../../web/public/", import.meta.url);
const table = JSON.parse(readFileSync(new URL("../../web/src/features/players/researchTabPictures.json", import.meta.url), "utf8"));
const keys = researchTabKeys();

test("the tab has 64 entries and the picture table names exactly those", () => {
  assert.equal(keys.length, 64);
  const named = new Set([...Object.keys(table.pictures), ...Object.keys(table.noPicture)]);
  assert.deepEqual([...named].sort(), [...keys].sort());
});

test("every entry resolves to a picture file that exists, or has a stated reason for none", () => {
  for (const key of keys) {
    const path = table.pictures[key];
    const reason = table.noPicture[key];
    assert.ok(Boolean(path) !== Boolean(reason), `${key}: needs a picture or a reason, not both and not neither`);
    if (path) {
      assert.match(path, /^\/images\/(items|research)\/[A-Za-z0-9_]+\.png$/, key);
      assert.ok(existsSync(new URL(path.slice(1), WEB_PUBLIC)), `${key}: ${path} is missing`);
    } else {
      assert.ok(String(reason).trim().length > 10, `${key}: the no-picture reason is empty`);
    }
  }
});

test("the tab's rail icon exists in both states", () => {
  for (const name of ["water_discipline_tab_icon.png", "water_discipline_tab_icon_selected.png"]) {
    assert.ok(existsSync(new URL(`assets/dune/${name}`, WEB_PUBLIC)), name);
  }
});
