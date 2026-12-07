import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { portalVehicleDisplayName } from "../src/duneDb.js";
import { validateVehicleTemplate } from "../src/runner.js";

const here = dirname(fileURLToPath(import.meta.url));
const vehicles = JSON.parse(readFileSync(resolve(here, "../../../runtime/data/admin-vehicles.json"), "utf8"));
const byId = new Map(vehicles.map((vehicle) => [vehicle.id, vehicle]));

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
    for (const template of vehicle.templates) assert.equal(validateVehicleTemplate(template), template, `${vehicle.id}: ${template}`);
  }
});

// The game's tread wheel row spells its Polar template "T&_Polar" (a typo in the
// shipped table). The spawn route rejects "&" on purpose, so the template is left
// out rather than loosening the validator. If Funcom corrects the key, add it here.
test("the tread wheel does not list the mistyped T&_Polar template", () => {
  const treadWheel = byId.get("TreadWheel");
  assert.ok(treadWheel, "TreadWheel missing from the vehicle catalog");
  assert.ok(!treadWheel.templates.some((template) => template.includes("&")));
  assert.throws(() => validateVehicleTemplate("T&_Polar"), /Invalid vehicle template/);
});

// The Vehicles page shows the type the vehicle list derives from the actor class (the friendly label
// of VEHICLE_TYPE_MAP, else the class name without its path) and picks the vehicle's game picture by it.
test("every vehicle in the spawn catalog has a game picture under the type the Vehicles page shows", () => {
  const pictures = JSON.parse(readFileSync(resolve(here, "../../web/src/lib/gamePictures/vehicles.json"), "utf8"));
  for (const vehicle of vehicles) {
    const strippedClass = vehicle.actor_class.replace(/^.*\//, "").replace(/\..*$/, "");
    const type = portalVehicleDisplayName(strippedClass);
    const entry = pictures[type];
    assert.ok(entry, `${vehicle.id}: no picture for type "${type}"`);
    assert.ok(existsSync(resolve(here, "../../web/public/images", entry.file)), `${vehicle.id}: ${entry.file} is not shipped`);
  }
});

// A template the game gained in a later build carries the first server image build that has it (template_min_build); the
// catalog command (runtime/scripts/experimental_tanks.py, tested in tests/test_experimental_tanks.py) leaves it out for older
// builds. 2194562 is the server image of game 1.6.0, the same build the console uses for other 1.6.0 content.
test("each Polar template names the server build that first has it, and a floor names a listed template", () => {
  for (const id of ["Sandbike", "Buggy", "OrnithopterLight", "OrnithopterMedium", "OrnithopterTransport"]) {
    assert.equal(byId.get(id).template_min_build?.T6_Polar, 2194562, `${id} should hide T6_Polar before build 2194562`);
  }
  for (const vehicle of vehicles) {
    for (const [template, build] of Object.entries(vehicle.template_min_build || {})) {
      assert.ok(vehicle.templates.includes(template), `${vehicle.id}: floor for unlisted template ${template}`);
      assert.ok(Number.isInteger(build) && build > 0, `${vehicle.id}: ${template} floor must be a build number`);
    }
  }
});
