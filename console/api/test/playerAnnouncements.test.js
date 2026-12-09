import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  normalizeSettings,
  previewPlayerAnnouncement,
  primePlayerAnnouncementOnlineState,
  readPlayerAnnouncements,
  restorePlayerAnnouncements,
  runPlayerAnnouncementScan,
  savePlayerAnnouncements
} from "../src/services/playerAnnouncements.js";

function config() {
  const root = mkdtempSync(join(tmpdir(), "dune-announcements-test-"));
  return {
    repoRoot: root,
    generatedDir: join(root, "runtime", "generated"),
    mockMode: true
  };
}

function player(name = "John", id = "ABCDEF1234567890", overrides = {}) {
  return {
    actor_id: 6,
    action_player_id: id,
    fls_id: id,
    character_name: name,
    online_status: "Online",
    map: "Survival_1",
    ...overrides
  };
}

test("player announcements default to disabled with official text", () => {
  const result = readPlayerAnnouncements(config());
  assert.equal(result.settings.joinEnabled, false);
  assert.equal(result.settings.leaveEnabled, false);
  assert.equal(result.settings.joinMessage, "{playerName} has entered {mapName}, their trail fresh upon the sands.");
});

test("player announcements validate booleans and templates", () => {
  assert.equal(normalizeSettings({ joinEnabled: true, joinMessage: "{playerName} joined", leaveEnabled: false, leaveMessage: "{playerName} left" }).joinEnabled, true);
  assert.equal(normalizeSettings({ joinEnabled: true, joinMessage: "{playerName}\njoined", leaveEnabled: false, leaveMessage: "{playerName}\nleft" }).joinMessage, "{playerName} joined");
  assert.equal(normalizeSettings({ joinEnabled: true, joinMessage: "{playerName} has entered the sands of Arrakis.", leaveEnabled: true, leaveMessage: "{playerName} has vanished beyond the dunes." }).joinMessage, "{playerName} has entered {mapName}, their trail fresh upon the sands.");
  assert.throws(() => normalizeSettings({ joinEnabled: "true", joinMessage: "joined", leaveEnabled: false, leaveMessage: "left" }), /joinEnabled must be true or false/);
  assert.throws(() => normalizeSettings({ joinEnabled: true, joinMessage: "", leaveEnabled: false, leaveMessage: "left" }), /Join message is required/);
});

test("player announcements save and restore persisted settings", () => {
  const cfg = config();
  const saved = savePlayerAnnouncements(cfg, { joinEnabled: true, joinMessage: "{playerName} arrived", leaveEnabled: true, leaveMessage: "{playerName} left" });
  assert.equal(saved.settings.joinEnabled, true);
  assert.equal(JSON.parse(readFileSync(join(cfg.generatedDir, "player-announcements.json"), "utf8")).leaveEnabled, true);

  const restored = restorePlayerAnnouncements(cfg);
  assert.equal(restored.settings.joinEnabled, false);
  assert.equal(restored.settings.leaveMessage, "{playerName} has vanished from {mapName}, their tracks swallowed by the dunes.");
});

test("player announcements publish join and leave events from online state changes", async () => {
  const cfg = config();
  savePlayerAnnouncements(cfg, { joinEnabled: true, joinMessage: "{playerName} joined", leaveEnabled: true, leaveMessage: "{playerName} left" });

  const joined = await runPlayerAnnouncementScan(cfg, [player("John")], { mockMode: true });
  assert.equal(joined.joined, 1);
  assert.equal(joined.sent, 1);

  const unchanged = await runPlayerAnnouncementScan(cfg, [player("John")], { mockMode: true });
  assert.equal(unchanged.sent, 0);

  const secondJoined = await runPlayerAnnouncementScan(cfg, [player("John"), player("Jane", "1234567890ABCDEF")], { mockMode: true });
  assert.equal(secondJoined.joined, 1);
  assert.equal(secondJoined.sent, 2);

  const left = await runPlayerAnnouncementScan(cfg, [player("Jane", "1234567890ABCDEF")], { mockMode: true });
  assert.equal(left.left, 1);
  assert.equal(left.sent, 1);
});

test("player announcements deliver Server messages directly to every recipient queue", async () => {
  const cfg = config();
  cfg.mockMode = false;
  savePlayerAnnouncements(cfg, { joinEnabled: true, joinMessage: "{playerName} joined", leaveEnabled: false, leaveMessage: "{playerName} left" });
  const calls = [];
  const result = await runPlayerAnnouncementScan(cfg, [player("John")], {
    persona: { funcomId: "Server#4242", hexFlsId: "5E121CE000000001" },
    publishMapChat: async (_config, fields) => {
      calls.push(fields);
      return { stdout: "publish=ok" };
    }
  });
  assert.equal(result.sent, 1);
  assert.equal(calls[0].senderFuncomId, "Server#4242");
  assert.equal(calls[0].senderHexFlsId, "5E121CE000000001");
  assert.equal(calls[0].recipientQueue, "ABCDEF1234567890_queue");
});

test("player announcements treat changed login session as a fresh join", async () => {
  const cfg = config();
  savePlayerAnnouncements(cfg, { joinEnabled: true, joinMessage: "{playerName} joined", leaveEnabled: false, leaveMessage: "{playerName} left" });

  const first = await runPlayerAnnouncementScan(cfg, [player("John", "ABCDEF1234567890", { login_session: "2026-06-28 10:00:00+00" })], { mockMode: true });
  assert.equal(first.joined, 1);
  assert.equal(first.sent, 1);

  const sameSession = await runPlayerAnnouncementScan(cfg, [player("John", "ABCDEF1234567890", { login_session: "2026-06-28 10:00:00+00" })], { mockMode: true });
  assert.equal(sameSession.joined, 0);
  assert.equal(sameSession.sent, 0);

  const quickRelog = await runPlayerAnnouncementScan(cfg, [player("John", "ABCDEF1234567890", { login_session: "2026-06-28 10:05:00+00" })], { mockMode: true });
  assert.equal(quickRelog.joined, 1);
  assert.equal(quickRelog.sent, 1);
});

test("player announcements wait for a fresh login session before sending", async () => {
  const cfg = config();
  savePlayerAnnouncements(cfg, { joinEnabled: true, joinMessage: "{playerName} joined", leaveEnabled: false, leaveMessage: "{playerName} left" });
  const freshLogin = player("John", "ABCDEF1234567890", { login_session: "2026-06-30T00:00:00.000Z" });

  const tooEarly = await runPlayerAnnouncementScan(cfg, [freshLogin], { mockMode: true, now: new Date("2026-06-30T00:00:04.000Z") });
  assert.equal(tooEarly.joined, 0);
  assert.equal(tooEarly.sent, 0);

  const mature = await runPlayerAnnouncementScan(cfg, [freshLogin], { mockMode: true, now: new Date("2026-06-30T00:00:06.000Z") });
  assert.equal(mature.joined, 1);
  assert.equal(mature.sent, 1);
});

test("player announcements wait when Postgres session timestamp uses short UTC offset", async () => {
  const cfg = config();
  savePlayerAnnouncements(cfg, { joinEnabled: true, joinMessage: "{playerName} joined", leaveEnabled: false, leaveMessage: "{playerName} left" });
  const freshLogin = player("John", "ABCDEF1234567890", { login_session: "2026-06-30 00:00:00.000000+00" });

  const tooEarly = await runPlayerAnnouncementScan(cfg, [freshLogin], { mockMode: true, now: new Date("2026-06-30T00:00:04.000Z") });
  assert.equal(tooEarly.joined, 0);
  assert.equal(tooEarly.sent, 0);

  const mature = await runPlayerAnnouncementScan(cfg, [freshLogin], { mockMode: true, now: new Date("2026-06-30T00:00:06.000Z") });
  assert.equal(mature.joined, 1);
  assert.equal(mature.sent, 1);
});

test("player announcements defer a changed login session without suppressing the later join", async () => {
  const cfg = config();
  savePlayerAnnouncements(cfg, { joinEnabled: true, joinMessage: "{playerName} joined", leaveEnabled: false, leaveMessage: "{playerName} left" });

  const first = await runPlayerAnnouncementScan(cfg, [player("John", "ABCDEF1234567890", { login_session: "2026-06-30T00:00:00.000Z" })], { mockMode: true, now: new Date("2026-06-30T00:02:00.000Z") });
  assert.equal(first.sent, 1);

  const relog = player("John", "ABCDEF1234567890", { login_session: "2026-06-30T00:05:00.000Z" });
  const tooEarly = await runPlayerAnnouncementScan(cfg, [relog], { mockMode: true, now: new Date("2026-06-30T00:05:04.000Z") });
  assert.equal(tooEarly.joined, 0);
  assert.equal(tooEarly.sent, 0);

  const mature = await runPlayerAnnouncementScan(cfg, [relog], { mockMode: true, now: new Date("2026-06-30T00:05:06.000Z") });
  assert.equal(mature.joined, 1);
  assert.equal(mature.sent, 1);
});

test("player announcements publish leave and join events for map changes within the same login", async () => {
  const cfg = config();
  savePlayerAnnouncements(cfg, { joinEnabled: true, joinMessage: "{playerName} joined", leaveEnabled: true, leaveMessage: "{playerName} left" });

  const stableSession = "2026-06-28 10:00:00+00";
  const first = await runPlayerAnnouncementScan(cfg, [
    player("John", "ABCDEF1234567890", { actor_id: 6, map: "Survival_1", login_session: stableSession }),
    player("Jane", "1234567890ABCDEF", { actor_id: 100, map: "Survival_1", login_session: stableSession }),
    player("Paul", "A1234567890BCDEF", { actor_id: 101, map: "Overmap", login_session: stableSession })
  ], { mockMode: true });
  assert.equal(first.joined, 3);
  assert.equal(first.left, 0);

  const mapTravel = await runPlayerAnnouncementScan(cfg, [
    player("John", "ABCDEF1234567890", { action_player_id: "NEW-ACTION-ID", actor_id: 99, map: "Overmap", login_session: stableSession }),
    player("Jane", "1234567890ABCDEF", { actor_id: 100, map: "Survival_1", login_session: stableSession }),
    player("Paul", "A1234567890BCDEF", { actor_id: 101, map: "Overmap", login_session: stableSession })
  ], { mockMode: true });
  assert.equal(mapTravel.joined, 1);
  assert.equal(mapTravel.left, 1);
  assert.equal(mapTravel.sent, 3);
  assert.deepEqual(mapTravel.results.map((result) => result.type), ["leave", "join"]);
});

test("player announcements announce leaving the old map when travel starts a new login session", async () => {
  const cfg = config();
  savePlayerAnnouncements(cfg, { joinEnabled: true, joinMessage: "{playerName} joined {mapName}", leaveEnabled: true, leaveMessage: "{playerName} left {mapName}" });
  const kenny = player("Kenny", "1234567890ABCDEF", { map: "HaggaBasin", login_session: "2026-12-09 02:14:20+00" });
  const keaneId = "ABCDEF1234567890";

  await runPlayerAnnouncementScan(cfg, [
    player("Keane", keaneId, { map: "HaggaBasin", login_session: "2026-12-09 02:09:22+00" }),
    kenny
  ], { mockMode: true, now: new Date("2026-12-09T02:20:00Z") });

  const travel = await runPlayerAnnouncementScan(cfg, [
    player("Keane", keaneId, { map: "Overland", login_session: "2026-12-09 02:29:00+00" }),
    kenny
  ], { mockMode: true, now: new Date("2026-12-09T02:29:10Z") });
  assert.equal(travel.left, 1);
  assert.equal(travel.joined, 1);
  assert.deepEqual(travel.results.map((result) => [result.type, result.recipients]), [["leave", 1], ["join", 1]]);
});

test("player announcements announce the travel leave once while the new-session join waits", async () => {
  const cfg = config();
  savePlayerAnnouncements(cfg, { joinEnabled: true, joinMessage: "{playerName} joined", leaveEnabled: true, leaveMessage: "{playerName} left" });
  const kenny = player("Kenny", "1234567890ABCDEF", { map: "HaggaBasin", login_session: "2026-12-09 02:14:20+00" });
  const keaneId = "ABCDEF1234567890";

  await runPlayerAnnouncementScan(cfg, [
    player("Keane", keaneId, { map: "HaggaBasin", login_session: "2026-12-09 02:09:22+00" }),
    kenny
  ], { mockMode: true, now: new Date("2026-12-09T02:20:00Z") });

  const travelled = player("Keane", keaneId, { map: "Overland", login_session: "2026-12-09T02:29:00Z" });
  const tooEarly = await runPlayerAnnouncementScan(cfg, [travelled, kenny], { mockMode: true, now: new Date("2026-12-09T02:29:02Z") });
  assert.equal(tooEarly.left, 1);
  assert.equal(tooEarly.joined, 0);
  assert.equal(tooEarly.sent, 1);

  const mature = await runPlayerAnnouncementScan(cfg, [travelled, kenny], { mockMode: true, now: new Date("2026-12-09T02:29:12Z") });
  assert.equal(mature.left, 0);
  assert.equal(mature.joined, 1);

  const settled = await runPlayerAnnouncementScan(cfg, [travelled, kenny], { mockMode: true, now: new Date("2026-12-09T02:29:22Z") });
  assert.equal(settled.left, 0);
  assert.equal(settled.joined, 0);
});

test("a new session with an unknown source map does not broadcast a leave", async () => {
  const cfg = config();
  savePlayerAnnouncements(cfg, { joinEnabled: true, joinMessage: "{playerName} joined", leaveEnabled: true, leaveMessage: "{playerName} left" });
  const id = "ABCDEF1234567890";
  const observer = player("Jane", "1234567890ABCDEF");
  primePlayerAnnouncementOnlineState(cfg, [player("John", id, { map: "", login_session: "2026-06-28T10:00:00Z" }), observer]);

  const result = await runPlayerAnnouncementScan(cfg, [
    player("John", id, { map: "Overmap", login_session: "2026-06-28T10:05:00Z" }),
    observer
  ], { mockMode: true, now: new Date("2026-06-28T10:05:10Z") });
  assert.deepEqual(result.results.map(({ type, recipients }) => [type, recipients]), [["join", 1]]);
});

test("player announcements do not announce a leave for a relog on the same map", async () => {
  const cfg = config();
  savePlayerAnnouncements(cfg, { joinEnabled: true, joinMessage: "{playerName} joined", leaveEnabled: true, leaveMessage: "{playerName} left" });

  await runPlayerAnnouncementScan(cfg, [player("John", "ABCDEF1234567890", { login_session: "2026-06-28 10:00:00+00" })], { mockMode: true });
  const relog = await runPlayerAnnouncementScan(cfg, [player("John", "ABCDEF1234567890", { login_session: "2026-06-28 10:05:00+00" })], { mockMode: true });
  assert.equal(relog.left, 0);
  assert.equal(relog.joined, 1);
});

test("player announcements report leave events even when nobody remains online", async () => {
  const cfg = config();
  savePlayerAnnouncements(cfg, { joinEnabled: false, joinMessage: "{playerName} joined", leaveEnabled: true, leaveMessage: "{playerName} left" });
  primePlayerAnnouncementOnlineState(cfg, [player("John")]);

  const left = await runPlayerAnnouncementScan(cfg, [], { mockMode: true });
  assert.equal(left.left, 1);
  assert.equal(left.sent, 0);
  assert.equal(left.skippedNoRecipients, 1);
  assert.equal(left.results[0].reason, "no_online_recipients");
});

test("player announcements render map names and target the matching map only", async () => {
  const cfg = config();
  savePlayerAnnouncements(cfg, {
    joinEnabled: true,
    joinMessage: "{playerName} entered {mapName}",
    leaveEnabled: true,
    leaveMessage: "{playerName} left {mapName}"
  });
  primePlayerAnnouncementOnlineState(cfg, [player("John")]);

  const jane = player("Jane", "1234567890ABCDEF");
  jane.map = "Overmap";
  const overlandJoin = await runPlayerAnnouncementScan(cfg, [player("John"), jane], { mockMode: true });
  assert.equal(overlandJoin.joined, 1);
  assert.equal(overlandJoin.sent, 1);
  assert.equal(overlandJoin.results[0].recipients, 1);

  const janeLeft = await runPlayerAnnouncementScan(cfg, [player("John")], { mockMode: true });
  assert.equal(janeLeft.left, 1);
  assert.equal(janeLeft.sent, 0);
  assert.equal(janeLeft.skippedNoRecipients, 1);
});

test("player announcements use the patch 1.5 story map names and the 1.6.0 Sietch Tabr", async () => {
  for (const [map, expectedName] of [
    ["CB_Story_DestroyedZanovar", "Arrakeen Spaceport & Zanovar"],
    ["CB_Story_OrbitalMonitor", "Sardaukar Orbital Monitor"],
    ["SietchTabr", "Sietch Tabr"],
    ["Standalone_Story_SietchTabr", "Sietch Tabr"],
    // Not a table entry: must fall through to the generic formatter, not an inherited property.
    ["constructor", "constructor"]
  ]) {
    const cfg = config();
    cfg.mockMode = false;
    savePlayerAnnouncements(cfg, {
      joinEnabled: true,
      joinMessage: "{playerName} entered {mapName}",
      leaveEnabled: false,
      leaveMessage: "{playerName} left {mapName}"
    });
    const calls = [];
    const result = await runPlayerAnnouncementScan(cfg, [player("John", "ABCDEF1234567890", { map })], {
      persona: { funcomId: "Server#4242", hexFlsId: "5E121CE000000001" },
      publishMapChat: async (_config, fields) => {
        calls.push(fields);
        return { stdout: "publish=ok" };
      }
    });

    assert.equal(result.sent, 1);
    assert.equal(calls[0].message, `John entered ${expectedName}`);
  }
});

test("player announcements ignore offline rows", async () => {
  const cfg = config();
  savePlayerAnnouncements(cfg, { joinEnabled: true, joinMessage: "{playerName} joined", leaveEnabled: true, leaveMessage: "{playerName} left" });

  const offline = player("John");
  offline.online_status = "Offline";
  const result = await runPlayerAnnouncementScan(cfg, [offline], { mockMode: true });
  assert.equal(result.joined, 0);
  assert.equal(result.left, 0);
  assert.equal(result.sent, 0);
});

test("player announcements can prime current online players after save", async () => {
  const cfg = config();
  savePlayerAnnouncements(cfg, { joinEnabled: true, joinMessage: "{playerName} joined", leaveEnabled: false, leaveMessage: "{playerName} left" });
  const primed = primePlayerAnnouncementOnlineState(cfg, [player("John")]);
  assert.equal(primed.online, 1);

  const currentSession = await runPlayerAnnouncementScan(cfg, [player("John")], { mockMode: true });
  assert.equal(currentSession.sent, 0);

  await runPlayerAnnouncementScan(cfg, [], { mockMode: true });
  const nextSession = await runPlayerAnnouncementScan(cfg, [player("John")], { mockMode: true });
  assert.equal(nextSession.sent, 1);
});

test("player announcement preview renders the join template", () => {
  assert.equal(previewPlayerAnnouncement({ joinEnabled: true, joinMessage: "{playerName} arrived in {mapName}", leaveEnabled: false, leaveMessage: "{playerName} left" }, "John", "Overland"), "John arrived in Overland");
});
