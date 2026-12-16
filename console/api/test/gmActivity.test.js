import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activityResponse, collectGmActivity, deriveActivity, normalizeEvent } from "../src/gmActivity.js";

const FLS = "372E084875362EE5";
const OTHER = "78304A1B2C3DF856";
const MAP = "survival-1";

const exec = (at, command, { fls = FLS, allowed = true, priv = 255, cheats = [] } = {}, map = MAP) =>
  normalizeEvent({ at, type: "exec", allowed, fls, priv, cheats, command }, map);
const granted = (at, fls = FLS, map = MAP) => normalizeEvent({ at, type: "granted", fls, priv: 255 }, map);
const sw = (at, mode, clear, value) => normalizeEvent({ at, type: "switch", fls: FLS, mode, clear, value }, MAP);

test("normalizes each event type the gate writes", () => {
  assert.deepEqual(exec("2026-12-13T15:53:00.100Z", "AddItemToInventory Spice 100", { cheats: [3, 5] }), {
    at: "2026-12-13T15:53:00.100Z", map: MAP, type: "exec", allowed: true, fls: FLS,
    priv: 255, cheats: [3, 5], command: "AddItemToInventory Spice 100",
  });
  assert.equal(granted("2026-12-13T15:52:00Z").type, "granted");
  assert.deepEqual(sw("2026-12-13T15:52:00Z", 3, -1, true),
    { at: "2026-12-13T15:52:00Z", map: MAP, type: "switch", fls: FLS, mode: 3, clear: -1, value: true });
  assert.equal(normalizeEvent({ at: "2026-12-13T15:40:00Z", type: "denied", fls: OTHER }, MAP).type, "denied");
  assert.equal(normalizeEvent({ at: "2026-12-13T15:40:00Z", type: "revoked", fls: FLS }, MAP).type, "revoked");
  assert.deepEqual(normalizeEvent({ at: "2026-12-13T15:40:00Z", type: "suppressed", fls: null, count: 12 }, MAP),
    { at: "2026-12-13T15:40:00Z", map: MAP, type: "suppressed", fls: null, count: 12 });
});

test("ignores unknown types, untimed rows and bad ids", () => {
  assert.equal(normalizeEvent({ at: "2026-12-13T15:40:00Z", type: "other" }, MAP), null);
  assert.equal(normalizeEvent({ type: "granted", fls: FLS }, MAP), null);
  assert.equal(normalizeEvent(null, MAP), null);
  assert.equal(normalizeEvent({ at: "2026-12-13T15:40:00Z", type: "denied", fls: "<script>" }, MAP).fls, null);
  assert.equal(exec("2026-12-13T15:40:00Z", "x".repeat(500)).command.length, 160);
});

test("state since the grant: toggles, movement, switches and live cheats", () => {
  const events = [
    granted("2026-12-13T15:52:00Z"),
    exec("2026-12-13T15:53:00Z", "God"),
    exec("2026-12-13T15:53:10Z", "God"),
    exec("2026-12-13T15:53:20Z", "God"),
    exec("2026-12-13T15:54:00Z", "Fly"),
    exec("2026-12-13T15:54:10Z", "Demigod 1"),
    exec("2026-12-13T15:54:20Z", "Demigod 0"),
    exec("2026-12-13T15:54:30Z", "InventoryEnableRestrictions 0"),
    exec("2026-12-13T15:55:00Z", "WeaponInfiniteAmmoReload 1", { cheats: [3] }),
    sw("2026-12-13T15:55:00Z", 6, 5, true),
    exec("2026-12-13T15:56:00Z", "WeaponInfiniteAmmo 1", { cheats: [3, 6] }),
    sw("2026-12-13T15:56:00Z", 5, 6, true),
  ];
  const [player] = deriveActivity(events);
  assert.equal(player.elevated, true);
  assert.equal(player.map, MAP);
  assert.deepEqual(player.lastSet, ["fly", "god", "noInventoryLimits"]);
  assert.deepEqual(player.live, { checkedAt: "2026-12-13T15:56:00Z", cheats: [3, 5] });

  const walked = deriveActivity([...events, exec("2026-12-13T15:57:00Z", "Walk")]);
  assert.deepEqual(walked[0].lastSet, ["god", "noInventoryLimits"]);
});

test("a revoke, a refused command or a new grant ends the earlier state", () => {
  const base = [granted("2026-12-13T15:52:00Z"), exec("2026-12-13T15:53:00Z", "God", { cheats: [3] })];
  const revoked = deriveActivity([...base, normalizeEvent({ at: "2026-12-13T15:54:00Z", type: "revoked", fls: FLS }, MAP)]);
  assert.equal(revoked[0].elevated, false);
  assert.deepEqual(revoked[0].lastSet, []);
  assert.equal(revoked[0].live, null);

  const refused = deriveActivity([...base, exec("2026-12-13T15:54:00Z", "Fly", { allowed: false, priv: 0 })]);
  assert.equal(refused[0].elevated, false);

  const travelled = deriveActivity([...base, granted("2026-12-13T16:00:00Z", FLS, "deepdesert-1-59")]);
  assert.equal(travelled[0].map, "deepdesert-1-59");
  assert.deepEqual(travelled[0].lastSet, []);
  assert.equal(travelled[0].live, null);
});

test("commands without a grant are logged but give no player state", () => {
  const response = activityResponse([exec("2026-12-13T15:40:00Z", "God", { fls: OTHER, allowed: false, priv: 0 })]);
  assert.deepEqual(response.players, []);
  assert.equal(response.events.length, 1);
  assert.equal(response.events[0].allowed, false);
});

test("collects every map's activity file, including the rotated one, oldest first", () => {
  const root = mkdtempSync(join(tmpdir(), "gm-activity-"));
  try {
    const saved = (map) => { const dir = join(root, "runtime/game", map, "Saved", "Logs"); mkdirSync(dir, { recursive: true }); return dir; };
    const line = (row) => `${JSON.stringify(row)}\n`;
    writeFileSync(join(saved("survival-1"), "fls-gm-activity.jsonl.1"), line({ at: "2026-12-13T15:00:00.000Z", type: "granted", fls: FLS, priv: 255 }));
    writeFileSync(join(saved("survival-1"), "fls-gm-activity.jsonl"),
      line({ at: "2026-12-13T15:10:00.000Z", type: "exec", allowed: true, fls: FLS, priv: 255, cheats: [], command: "Fly" }) + "not json\n");
    writeFileSync(join(saved("deepdesert-1-8"), "fls-gm-activity.jsonl"), line({ at: "2026-12-13T15:05:00.000Z", type: "denied", fls: OTHER }));
    saved("overmap");

    let events = collectGmActivity(root);
    assert.deepEqual(events.map((e) => [e.map, e.type]), [["survival-1", "granted"], ["deepdesert-1-8", "denied"], ["survival-1", "exec"]]);

    // A changed file is read again; an unchanged one comes from the cache.
    appendFileSync(join(saved("survival-1"), "fls-gm-activity.jsonl"), line({ at: "2026-12-13T15:20:00.000Z", type: "revoked", fls: FLS }));
    events = collectGmActivity(root);
    assert.equal(events.at(-1).type, "revoked");
    assert.equal(events.length, 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("no game folder means no activity", () => {
  const root = mkdtempSync(join(tmpdir(), "gm-activity-"));
  try {
    assert.deepEqual(collectGmActivity(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reads only what was appended, waits for a line still being written, and follows rotation", () => {
  const root = mkdtempSync(join(tmpdir(), "gm-activity-"));
  try {
    const dir = join(root, "runtime/game/survival-1/Saved/Logs");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "fls-gm-activity.jsonl");
    const row = (at, type) => JSON.stringify({ at, type, fls: FLS, priv: 255 });
    writeFileSync(file, `${row("2026-12-13T15:00:00.000Z", "granted")}\n${row("2026-12-13T15:01:00.000Z", "revoked").slice(0, 20)}`);
    assert.equal(collectGmActivity(root).length, 1, "a half-written line is not read yet");
    writeFileSync(file, `${row("2026-12-13T15:00:00.000Z", "granted")}\n${row("2026-12-13T15:01:00.000Z", "revoked")}\n`);
    assert.deepEqual(collectGmActivity(root).map((e) => e.type), ["granted", "revoked"]);

    // Rotation: the old file becomes .1 and a new, smaller file starts.
    renameSync(file, `${file}.1`);
    writeFileSync(file, `${row("2026-12-13T15:02:00.000Z", "granted")}\n`);
    assert.deepEqual(collectGmActivity(root).map((e) => e.at), ["2026-12-13T15:00:00.000Z", "2026-12-13T15:01:00.000Z", "2026-12-13T15:02:00.000Z"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Lines written by the gate's own activity_write (built and run from
// patches/fls-gm-gate/fls_gm_gate.c with a test main), including a command with
// a quote, a backslash and a control character, which the gate replaces.
const GATE_OUTPUT = [
  '{"at":"2026-12-14T08:21:08.428Z","type":"exec","allowed":true,"fls":"A1B2C3D4E5F60718","priv":255,"cheats":[3,5],"command":"Say ?hi? ? ok?"}',
  '{"at":"2026-12-14T08:21:08.429Z","type":"switch","fls":"A1B2C3D4E5F60718","mode":5,"clear":6,"value":true}',
  '{"at":"2026-12-14T08:21:08.429Z","type":"suppressed","fls":null,"count":3}',
  '{"at":"2026-12-14T08:21:08.429Z","type":"granted","fls":"A1B2C3D4E5F60718","priv":255}',
];

test("parses the lines the gate writes", () => {
  const events = GATE_OUTPUT.map((line) => normalizeEvent(JSON.parse(line), MAP));
  assert.deepEqual(events.map((e) => e && e.type), ["exec", "switch", "suppressed", "granted"]);
  assert.equal(events[0].command, "Say ?hi? ? ok?");
  assert.deepEqual(events[0].cheats, [3, 5]);
  assert.deepEqual([events[1].mode, events[1].clear, events[1].value], [5, 6, true]);
  assert.equal(events[2].count, 3);
});

test("the gate source still writes the fields the console reads", () => {
  const source = readFileSync(join(fileURLToPath(new URL("../../../", import.meta.url)), "patches/fls-gm-gate/fls_gm_gate.c"), "utf8");
  for (const field of ['\\"type\\":\\"exec\\"', '\\"allowed\\"', '\\"fls\\"', '\\"priv\\"', '\\"cheats\\"', '\\"command\\"',
    '\\"type\\":\\"switch\\"', '\\"mode\\"', '\\"clear\\"', '\\"value\\"', '\\"type\\":\\"granted\\"', '\\"type\\":\\"denied\\"',
    '\\"type\\":\\"revoked\\"', '\\"type\\":\\"suppressed\\"', '\\"count\\"',
    '\\"type\\":\\"god\\"', '\\"before\\"', '\\"after\\"']) {
    assert.ok(source.includes(field), `fls_gm_gate.c no longer writes ${field}`);
  }
});

test("God read back by the gate replaces the inferred state and shows as server state", () => {
  const god = (at, before, after) => normalizeEvent({ at, type: "god", fls: FLS, before, after }, MAP);
  const events = [granted("2026-12-16T10:00:00Z"), exec("2026-12-16T10:01:00Z", "God"), god("2026-12-16T10:01:00.001Z", false, true)];
  let [player] = deriveActivity(events);
  assert.deepEqual(player.godRead, { checkedAt: "2026-12-16T10:01:00.001Z", on: true });
  assert.deepEqual(player.lastSet, [], "god is not listed as inferred once the server state is known");

  // The command was sent but God did not change: the read-back wins over the toggle.
  [player] = deriveActivity([...events, exec("2026-12-16T10:02:00Z", "God"), god("2026-12-16T10:02:00.001Z", true, true)]);
  assert.equal(player.godRead.on, true);
  assert.equal(activityResponse([...events]).events[0].type, "god");

  // A revoke clears it.
  [player] = deriveActivity([...events, normalizeEvent({ at: "2026-12-16T10:03:00Z", type: "revoked", fls: FLS }, MAP)]);
  assert.equal(player.godRead, null);
});
