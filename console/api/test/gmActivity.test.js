import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activityResponse, collectGmActivity, deriveActivity, mergeEvents, parseGateLine, readStore } from "../src/gmActivity.js";

const FLS = "372E084875362EE5";
const OTHER = "78304A1B2C3DF856";
const C = "dune-server-survival-1";

const line = (at, text) => `${at} [FLS-GM-Gate] ${text}`;
const exec = (at, cmd, { fls = FLS, allowed = 1, priv = "ff", cheats = "" } = {}) =>
  parseGateLine(line(at, `EXEC allowed=${allowed} FLS=${fls} priv=0x${priv} cheats=${cheats} cmd=${cmd}`), C);
const granted = (at, fls = FLS, container = C) =>
  parseGateLine(line(at, `GRANTED privileges (0xff) for whitelisted FLS=${fls}`), container);

test("parses each gate line the page uses", () => {
  assert.deepEqual(exec("2026-12-13T15:53:00.1Z", "AddItemToInventory Spice 100", { cheats: "3,5" }), {
    at: "2026-12-13T15:53:00.1Z", map: "survival-1", type: "exec", allowed: true, fls: FLS,
    priv: 255, cheats: [3, 5], command: "AddItemToInventory Spice 100",
  });
  assert.equal(granted("2026-12-13T15:52:00Z").type, "granted");
  assert.deepEqual(parseGateLine(line("2026-12-13T15:52:00Z", `SWITCH FLS=${FLS} name=SetStaminaConsumption value=1`), "dune-server-deepdesert-1-59"),
    { at: "2026-12-13T15:52:00Z", map: "deepdesert-1-59", type: "switch", fls: FLS, name: "SetStaminaConsumption", value: true });
  assert.equal(parseGateLine(line("2026-12-13T15:40:00Z", `DENIED elevation for FLS=${OTHER}`), C).type, "denied");
  assert.equal(parseGateLine(line("2026-12-13T15:40:00Z", `REVOKED privileges (0xff) for FLS=${FLS}: not on the whitelist`), C).type, "revoked");
  assert.equal(parseGateLine(line("2026-12-13T15:40:00Z", "EXEC-SUPPRESSED count=12"), C).count, 12);
});

test("ignores other gate lines, other output and untimed lines", () => {
  assert.equal(parseGateLine(line("2026-12-13T15:40:00Z", "Source=builtin | Build=2201293-0-shipping"), C), null);
  assert.equal(parseGateLine("2026-12-13T15:40:00Z LogNet: player joined", C), null);
  assert.equal(parseGateLine(`[FLS-GM-Gate] GRANTED privileges (0xff) for whitelisted FLS=${FLS}`, C), null);
});

test("merge skips the line repeated at the cursor and keeps order", () => {
  const store = { cursors: {}, events: [] };
  mergeEvents(store, C, [granted("2026-12-13T15:52:00Z"), exec("2026-12-13T15:53:00Z", "God")]);
  mergeEvents(store, C, [exec("2026-12-13T15:53:00Z", "God"), exec("2026-12-13T15:54:00Z", "Fly")]);
  assert.equal(store.events.length, 3);
  assert.equal(store.cursors[C], "2026-12-13T15:54:00Z");
});

test("the game's second check of one command is kept once, a later repeat twice", () => {
  const store = { cursors: {}, events: [] };
  mergeEvents(store, C, [
    granted("2026-12-13T17:38:34.659779340Z"),
    exec("2026-12-13T17:39:51.003009909Z", "God"),
    exec("2026-12-13T17:39:51.003030970Z", "God"),
  ]);
  assert.equal(store.events.filter((e) => e.type === "exec").length, 1);
  assert.deepEqual(deriveActivity(store.events)[0].lastSet, ["god"]);

  // Across two reads, and a second press a second later, still counts.
  mergeEvents(store, C, [exec("2026-12-13T17:39:51.010000000Z", "God")]);
  mergeEvents(store, C, [exec("2026-12-13T17:39:52.100000000Z", "God"), exec("2026-12-13T17:39:52.100020000Z", "God")]);
  assert.equal(store.events.filter((e) => e.type === "exec").length, 2);
  assert.deepEqual(deriveActivity(store.events)[0].lastSet, []);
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
    exec("2026-12-13T15:55:00Z", "WeaponInfiniteAmmoReload 1", { cheats: "3" }),
    parseGateLine(line("2026-12-13T15:55:00Z", `SWITCH FLS=${FLS} name=WeaponInfiniteAmmoReload value=1`), C),
    exec("2026-12-13T15:56:00Z", "WeaponInfiniteAmmo 1", { cheats: "3,6" }),
    parseGateLine(line("2026-12-13T15:56:00Z", `SWITCH FLS=${FLS} name=WeaponInfiniteAmmo value=1`), C),
  ];
  const [player] = deriveActivity(events);
  assert.equal(player.elevated, true);
  assert.equal(player.map, "survival-1");
  assert.deepEqual(player.lastSet, ["fly", "god", "noInventoryLimits"]);
  assert.deepEqual(player.live, { checkedAt: "2026-12-13T15:56:00Z", cheats: [3, 5] });

  const walked = deriveActivity([...events, exec("2026-12-13T15:57:00Z", "Walk")]);
  assert.deepEqual(walked[0].lastSet, ["god", "noInventoryLimits"]);
});

test("a revoke, a refused command or a new grant ends the earlier state", () => {
  const base = [granted("2026-12-13T15:52:00Z"), exec("2026-12-13T15:53:00Z", "God", { cheats: "3" })];
  const revoked = deriveActivity([...base, parseGateLine(line("2026-12-13T15:54:00Z", `REVOKED privileges (0xff) for FLS=${FLS}: not on the whitelist`), C)]);
  assert.equal(revoked[0].elevated, false);
  assert.deepEqual(revoked[0].lastSet, []);
  assert.equal(revoked[0].live, null);

  const refused = deriveActivity([...base, exec("2026-12-13T15:54:00Z", "Fly", { allowed: 0, priv: "00" })]);
  assert.equal(refused[0].elevated, false);

  const travelled = deriveActivity([...base, granted("2026-12-13T16:00:00Z", FLS, "dune-server-deepdesert-1-59")]);
  assert.equal(travelled[0].map, "deepdesert-1-59");
  assert.deepEqual(travelled[0].lastSet, []);
  assert.equal(travelled[0].live, null);
});

test("commands without a grant are logged but give no player state", () => {
  const store = mergeEvents({ cursors: {}, events: [] }, C, [exec("2026-12-13T15:40:00Z", "God", { fls: OTHER, allowed: 0, priv: "00" })]);
  const response = activityResponse(store);
  assert.deepEqual(response.players, []);
  assert.equal(response.events.length, 1);
  assert.equal(response.events[0].allowed, false);
});

test("collect reads only map containers and resumes from each cursor", async () => {
  const root = mkdtempSync(join(tmpdir(), "gm-activity-"));
  try {
    const calls = [];
    const logs = {
      [C]: [line("2026-12-13T15:52:00Z", `GRANTED privileges (0xff) for whitelisted FLS=${FLS}`), "2026-12-13T15:52:01Z LogNet: noise"],
    };
    const docker = async (args, { onLine } = {}) => {
      calls.push(args);
      if (args[0] === "ps") return `dune-postgres\n${C}\ndune-director\n`;
      for (const entry of logs[args.at(-1)] || []) onLine(entry);
      return "";
    };
    await collectGmActivity(root, { docker, now: Date.parse("2026-12-13T16:00:00Z") });
    assert.deepEqual(calls.filter((a) => a[0] === "logs").map((a) => a.at(-1)), [C]);
    assert.equal(calls[1][3], "2026-12-12T16:00:00.000Z");
    assert.equal(readStore(root).events.length, 1);

    await collectGmActivity(root, { docker, now: Date.parse("2026-12-13T16:01:00Z") });
    assert.equal(calls.at(-1)[3], "2026-12-13T15:59:55.000Z");
    assert.equal(readStore(root).events.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a container with no gate lines still advances its cursor", async () => {
  const root = mkdtempSync(join(tmpdir(), "gm-activity-"));
  try {
    const calls = [];
    const docker = async (args) => {
      calls.push(args);
      return args[0] === "ps" ? `${C}\n` : "";
    };
    await collectGmActivity(root, { docker, now: Date.parse("2026-12-13T16:00:00Z") });
    assert.equal(readStore(root).cursors[C], "2026-12-13T15:59:55.000Z");
    await collectGmActivity(root, { docker, now: Date.parse("2026-12-13T16:01:00Z") });
    assert.equal(calls.at(-1)[3], "2026-12-13T15:59:55.000Z");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("suppressed lines name the player whose budget ran out", () => {
  const line = (text) => `2026-12-13T16:00:00.000000000Z [FLS-GM-Gate] ${text}`;
  assert.deepEqual(parseGateLine(line("EXEC-SUPPRESSED FLS=a1b2c3d4e5f60718 count=7"), "dune-server-survival-1"),
    { at: "2026-12-13T16:00:00.000000000Z", map: "survival-1", type: "suppressed", fls: "A1B2C3D4E5F60718", count: 7 });
  assert.equal(parseGateLine(line("EXEC-SUPPRESSED FLS=? count=3"), "dune-server-survival-1").fls, null);
  assert.equal(parseGateLine(line("EXEC-SUPPRESSED count=2"), "dune-server-survival-1").count, 2);
});
