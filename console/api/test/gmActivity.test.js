import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
    const saved = (map) => { const dir = join(root, "runtime/game", map, "Saved"); mkdirSync(dir, { recursive: true }); return dir; };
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
