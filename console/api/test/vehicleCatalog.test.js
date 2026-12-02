import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const vehicles = JSON.parse(readFileSync(resolve(here, "../../../runtime/data/admin-vehicles.json"), "utf8"));
const byId = new Map(vehicles.map((vehicle) => [vehicle.id, vehicle]));

// Same character set the spawn route accepts (runner.js validateVehicleTemplate).
const SPAWNABLE_TEMPLATE = /^[A-Za-z0-9_./:-]{1,160}$/;

test("game 1.6.0 Polar templates are offered for the five vehicles that gained one", () => {
  for (const id of ["Sandbike", "Buggy", "OrnithopterLight", "OrnithopterMedium", "OrnithopterTransport"]) {
    assert.ok(byId.get(id)?.templates.includes("T6_Polar"), `${id} should offer T6_Polar`);
  }
});

test("the water container vehicle is in the spawn catalog like the plain container vehicle", () => {
  const water = byId.get("WaterContainerVehicle");
  assert.ok(water, "WaterContainerVehicle missing");
  assert.deepEqual(water.templates, ["Container"]);
  assert.match(water.actor_class, /BP_WaterContainerVehicle\.BP_WaterContainerVehicle_C$/);
});

test("every catalogued template is one the spawn route accepts", () => {
  for (const vehicle of vehicles) {
    assert.ok(vehicle.templates.length > 0, `${vehicle.id} has no templates`);
    for (const template of vehicle.templates) assert.match(template, SPAWNABLE_TEMPLATE, `${vehicle.id}: ${template}`);
  }
});

// The game's tread wheel row spells its Polar template "T&_Polar" (a typo in the
// shipped table). The spawn route rejects "&" on purpose, so the template is left
// out rather than loosening the validator. If Funcom corrects the key, add it here.
test("the tread wheel does not list the mistyped T&_Polar template", () => {
  assert.ok(!byId.get("TreadWheel").templates.some((template) => template.includes("&")));
});
