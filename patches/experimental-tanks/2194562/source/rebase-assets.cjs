// Reapply the existing six-preset Tank changes to verified stock 1.6 packages.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const [stock, donorFile, itemsFile, out] = process.argv.slice(2);
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const load = name => read(path.join(stock, `${name}.uasset.json`));
const items = new Set(read(itemsFile));
const presetNames = ['T0', 'T6_CombatFire', 'T6_CombatDart', 'T6_DartInventory', 'T6_RocketInventory', 'T6_FireInventory'];
const rowSize = 293;
// Tagged properties followed by the 11-key module map and its terminator.
const fnameOffsets = [0, 8, 16, 34, 42, 60, 68, 84, 92, ...Array.from({ length: 23 }, (_, i) => 109 + 8 * i)];

function nameIndex(doc, name) {
  assert.equal(typeof name, 'string');
  const index = doc.NameMap.indexOf(name);
  if (index >= 0) return index;
  doc.NameMap.push(name);
  return doc.NameMap.length - 1;
}

function* walk(value) {
  if (!value || typeof value !== 'object') return;
  yield value;
  for (const child of Object.values(value)) yield* walk(child);
}

function property(row, name) {
  const matches = [...walk(row)].filter(entry => entry.Name === name);
  assert.equal(matches.length, 1, `${row.Name}: ${name}`);
  return matches[0];
}

function setName(doc, entry, name) {
  nameIndex(doc, name);
  entry.Value = name;
}

function save(relative, doc) {
  doc.NamesReferencedFromExportDataCount = doc.NameMap.length;
  const target = path.join(out, 'DuneSandbox/Content/Dune/Systems/Vehicles', relative + '.uasset.json');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(doc, null, 2) + '\n');
}

function readTankPresets(doc) {
  const bytes = Buffer.from(doc.Exports[0].Data, 'base64');
  const hits = name => {
    const index = doc.NameMap.indexOf(name);
    assert(index >= 0, name);
    const matches = [];
    for (let p = 0; p <= bytes.length - 8; p++) {
      if (bytes.readInt32LE(p) === index && bytes.readInt32LE(p + 4) === 0) matches.push(p);
    }
    return matches;
  };
  const [fire] = hits('T6_CombatFire');
  const [dart] = hits('T6_CombatDart');
  assert.equal(hits('T6_CombatFire').length, 1);
  assert.equal(hits('T6_CombatDart').length, 1);
  const match = hits('m_Templates').filter(offset => {
    const end = offset + 41 + Number(bytes.readBigInt64LE(offset + 16));
    return offset + 49 < fire && dart + rowSize <= end;
  });
  assert.equal(match.length, 1);
  const [start] = match;
  return { bytes, start, end: start + 41 + Number(bytes.readBigInt64LE(start + 16)), fire, dart };
}

const templates = load('DT_VehicleTemplates');
const donor = read(donorFile);
const old = readTankPresets(donor);
const native = readTankPresets(templates);
assert.equal(old.end - old.start, 49 + 6 * rowSize);
assert.equal(old.bytes.readInt32LE(old.start + 45), 6);
assert.equal(native.bytes.readInt32LE(native.start + 45), 3);
assert.equal(native.dart - native.fire, rowSize);
assert.equal(native.end - native.dart, rowSize);

const rebasedRows = presetNames.map((name, index) => {
  const start = old.start + 49 + index * rowSize;
  const row = Buffer.from(old.bytes.subarray(start, start + rowSize));
  assert.equal(donor.NameMap[row.readInt32LE(0)], name);
  for (const offset of fnameOffsets) {
    row.writeInt32LE(nameIndex(templates, donor.NameMap[row.readInt32LE(offset)]), offset);
  }
  return row;
});

// The native Fire preset is identical after remapping. Dart differs only in
// the reviewed spawner flag and two utility-module references.
assert.deepEqual(rebasedRows[1], native.bytes.subarray(native.fire, native.dart));
const nativeDart = Buffer.from(native.bytes.subarray(native.dart, native.end));
assert.equal(nativeDart[58], 0);
assert.equal(rebasedRows[2][58], 1);
nativeDart[58] = 1;
for (const [offset, previous, replacement] of [[261, 'TankInventory', 'BuggyLauncher'], [277, 'TankDart', 'TankBoost']]) {
  assert.equal(templates.NameMap[nativeDart.readInt32LE(offset)], previous);
  assert.equal(templates.NameMap[rebasedRows[2].readInt32LE(offset)], replacement);
  nativeDart.writeInt32LE(rebasedRows[2].readInt32LE(offset), offset);
}
assert.deepEqual(rebasedRows[2], nativeDart);
const header = Buffer.from(native.bytes.subarray(native.start, native.start + 49));
header.writeBigInt64LE(BigInt(8 + rebasedRows.length * rowSize), 16);
header.writeInt32LE(rebasedRows.length, 45);
templates.Exports[0].Data = Buffer.concat([
  native.bytes.subarray(0, native.start), header, ...rebasedRows, native.bytes.subarray(native.end),
]).toString('base64');
save('DT_VehicleTemplates', templates);

const modules = load('DT_Tank_Modules');
const nativeZero = new Set(['TankChassis_0', 'TankDart_0', 'TankEngine_0', 'TankGenerator_0', 'TankHull_0',
  'TankHullFront_0', 'TankLocomotionFrontLeft_0', 'TankLocomotionFrontRight_0', 'TankLocomotionBackLeft_0', 'TankLocomotionBackRight_0']);
const itemChanges = [];
for (const row of modules.Exports[0].Table.Data) {
  if (!nativeZero.has(row.Name) && !row.Name.endsWith('_6')) continue;
  const item = property(row, 'm_ItemTemplate');
  const raw = Buffer.from(item.Value, 'base64');
  assert.equal(raw.length, 8, row.Name);
  const original = modules.NameMap[raw.readInt32LE(0)];
  const name = { TankGenerator: 'TreadwheelGenerator', TankLocomotion: 'TreadwheelLocomotion' }[original] ?? original;
  assert(items.has(`${name}_6`), `${row.Name}: stock item ${name}_6 missing`);
  itemChanges.push({ module: row.Name, item: `${name}_6` });
  raw.writeInt32LE(nameIndex(modules, name), 0);
  raw.writeInt32LE(7, 4);
  item.Value = raw.toString('base64');
  setName(modules, property(row, 'SwatchId'), 'GVehDyePackHark01');
}
assert.equal(itemChanges.length, 23);
save('Modules/DT_Tank_Modules', modules);

const buggy = load('DT_Buggy_Modules');
const launchers = buggy.Exports[0].Table.Data.filter(row => row.Name === 'BuggyLauncher_6');
assert.equal(launchers.length, 1);
const [launcher] = launchers;
assert.equal(property(launcher, 'm_MeshComponentName').Value, 'Rockets Module');
assert.equal(property(launcher, 'VehicleModel').Value, 'EVehicleModel::Buggy');
assert.equal(property(launcher, 'SwatchId').Value, 'None');
setName(buggy, property(launcher, 'm_MeshComponentName'), 'TurretModule');
setName(buggy, property(launcher, 'VehicleModel'), 'EVehicleModel::Tank');
setName(buggy, property(launcher, 'SwatchId'), 'GVehDyePackHark01');
save('Modules/DT_Buggy_Modules', buggy);

const blueprint = load('BP_Tank_CHOAM');
for (const [name, field] of [['Default__BP_Tank_CHOAM_C', 'm_bIsDeprecated'],
  ['DriverSeat_GEN_VARIABLEAbilityShortcuts', 'SkipSaving']]) {
  const entries = blueprint.Exports.filter(exp => exp.ObjectName === name);
  assert.equal(entries.length, 1, name);
  const flag = property(entries[0], field);
  assert.equal(flag.Value, true);
  flag.Value = false;
}
save('Blueprints/GroundVehicles/BP_Tank_CHOAM', blueprint);
console.log(JSON.stringify({ presetNames, itemChanges, stockItemRows: items.size }, null, 2));
