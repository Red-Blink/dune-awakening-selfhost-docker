import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVoiceNotices, DEFAULT_TIP, OPTED_IN_MESSAGE, OPTED_OUT_MESSAGE, DEFAULT_URL, joinedMessage, normalizeNoticeSettings, parseVoiceSessions, renderTip } from "../src/services/voiceNotices.js";

const A = "254A06043E9F0B16";
const START = Date.parse("2026-11-29T18:00:00Z");
const MIN = 60_000;
const base = { joined: "first", tipEnabled: false, tipText: DEFAULT_TIP, url: DEFAULT_URL };

function rig({ settings = base, whisper, block = null, reply = false } = {}) {
  const repoRoot = mkdtempSync(join(tmpdir(), "dune-voice-notices-"));
  const r = { repoRoot, at: START, sent: [], block, reply, session: "joined", reliable: true, online: true, login: "2026-11-29 18:00:00+00" };
  r.file = join(repoRoot, "runtime/generated/voice-notices.json");
  r.make = () => createVoiceNotices({
    repoRoot, now: () => r.at, log: { error: () => {} }, blockFor: () => r.block, canReply: () => r.reply,
    whisper: whisper || (async (target, message) => { r.sent.push(message); return "sent"; })
  });
  r.notices = r.make();
  r.notices.save(settings);
  r.row = () => ({ fls_id: A, funcom_id: "Vixen#1234", character_name: "Vixen", online_status: "Online", login_session: r.login });
  r.scan = async (advance = 0) => {
    r.at += advance;
    return r.notices.scan({
      players: r.online ? [r.row()] : [], voiceIds: new Map([[A, ["10005"]]]), range: 15000, reliable: r.reliable,
      sessions: new Map(r.session ? [["10005", r.session]] : [])
    });
  };
  // Log out for a while, then in again.
  r.relog = async (session) => {
    r.online = false;
    await r.scan(1);
    r.at += 10 * MIN;
    r.online = true;
    r.session = session;
    r.login = new Date(r.at).toISOString().replace("T", " ").replace(/\.\d+Z$/, "+00");
  };
  return r;
}

test("first join: told once, after the chat is ready, and not again on map changes or later logins", async () => {
  const r = rig();
  await r.scan(10_000);
  assert.deepEqual(r.sent, []);
  await r.scan(20_000);
  assert.deepEqual(r.sent, ["Voice chat is connected. The server sees you, and players within 150 m can hear you. Hold V to talk."]);
  r.login = "2026-11-29 18:00:40+00"; // map travel rewrites the login time
  r.session = null;
  await r.scan(MIN);
  r.session = "joined";
  await r.scan(MIN);
  await r.relog("joined");
  await r.scan(MIN);
  await r.scan(MIN);
  assert.equal(r.sent.length, 1);
});

test("recovery: told again on the first login that works after one that didn't", async () => {
  const r = rig();
  await r.scan(MIN);
  await r.relog(null); // a whole login without voice
  await r.scan(MIN);
  await r.scan(3 * MIN);
  await r.relog("joined");
  await r.scan(MIN);
  await r.scan(MIN);
  assert.equal(r.sent.length, 2);
  // A login the relay couldn't vouch for doesn't count as one that didn't work.
  await r.relog(null);
  r.reliable = false;
  await r.scan(MIN);
  await r.scan(3 * MIN);
  r.reliable = true;
  await r.relog("joined");
  await r.scan(MIN);
  assert.equal(r.sent.length, 2);
});

test("every login, and off", async () => {
  const every = rig({ settings: { ...base, joined: "every" } });
  await every.scan(MIN);
  await every.scan(MIN);
  await every.relog("joined");
  await every.scan(MIN);
  assert.equal(every.sent.length, 2);
  const off = rig({ settings: { ...base, joined: "off" } });
  await off.scan(MIN);
  assert.equal(off.sent.length, 0);
  assert.equal(off.notices.active(), false);
});

test("a blocked player is told that, not that others can hear them", async () => {
  const r = rig({ block: { until: "2026-11-29T19:00:00.000Z" } });
  await r.scan(MIN);
  assert.match(r.sent[0], /voice is blocked until 2026-11-29 19:00 UTC/);
  assert.doesNotMatch(r.sent[0], /can hear you\. Hold V/);
  assert.match(joinedMessage({ block: { until: "" } }), /until an admin removes the block/);
});

test("the setup tip: once per account, 90 seconds in, only to players not on the relay", async () => {
  const r = rig({ settings: { ...base, tipEnabled: true } });
  r.session = null;
  await r.scan(89_000);
  assert.equal(r.sent.length, 0);
  await r.scan(1_000);
  assert.equal(r.sent.length, 1);
  assert.ok(r.sent[0].includes(DEFAULT_URL) && r.sent[0].includes("never official ones") && !r.sent[0].includes("{"));
  for (let i = 0; i < 3; i += 1) {
    await r.relog(null);
    await r.scan(MIN);
    await r.scan(4 * MIN);
  }
  assert.equal(r.sent.length, 1, "never repeated");
  r.notices = r.make(); // and a restart doesn't repeat it
  await r.relog(null);
  await r.scan(5 * MIN);
  assert.equal(r.sent.length, 1);
  // Reset sends it once more, to logins after the reset.
  r.notices.resetTips();
  await r.scan(MIN);
  assert.equal(r.sent.length, 1);
  await r.relog(null);
  await r.scan(MIN);
  await r.scan(3 * MIN);
  assert.equal(r.sent.length, 2);
});

test("while players can reply, the tip comes every login until they say stop", async () => {
  const r = rig({ settings: { ...base, tipEnabled: true }, reply: true });
  const login = async () => { await r.scan(MIN); await r.scan(3 * MIN); await r.scan(MIN); };
  r.session = null;
  await login();
  assert.equal(r.sent.length, 1);
  assert.ok(r.sent[0].endsWith(" To stop this message, reply: voice off"));
  await r.relog(null);
  await login();
  assert.equal(r.sent.length, 2);
  // Stop: confirmed once, however often it is said, and kept over a restart.
  assert.equal(await r.notices.setOptOut(A, true, r.row()), true);
  assert.equal(await r.notices.setOptOut(A, true, r.row()), false);
  assert.deepEqual(r.sent.slice(2), [OPTED_OUT_MESSAGE]);
  assert.equal(r.notices.read().optedOut, 1);
  r.notices = r.make();
  await r.relog(null);
  await login();
  assert.equal(r.sent.length, 3);
  // And back.
  assert.equal(await r.notices.setOptOut(A, false, r.row()), true);
  assert.equal(r.sent.at(-1), OPTED_IN_MESSAGE);
  await r.relog(null);
  await login();
  assert.equal(r.sent.length, 5);
  // The owner can clear everyone's answer.
  await r.notices.setOptOut(A, true, null);
  assert.equal(r.notices.clearOptOuts().optedOut, 0);
  // Replies stop working: back to at most once ever.
  r.reply = false;
  await r.relog(null);
  await login();
  assert.equal(r.sent.length, 5);
});

test("a player who had voice before and lost the client gets the tip too", async () => {
  // A game update or a file check puts the game's own file back.
  const r = rig({ settings: { ...base, joined: "off", tipEnabled: true }, reply: true });
  await r.scan(MIN);
  await r.relog(null);
  await r.scan(MIN);
  await r.scan(3 * MIN);
  assert.equal(r.sent.length, 1);
  assert.ok(r.sent[0].endsWith("reply: voice off"));
});

test("a player nobody has scanned yet can opt out, and an offline one isn't whispered", async () => {
  const r = rig({ settings: { ...base, tipEnabled: true }, reply: true });
  assert.equal(await r.notices.setOptOut("ABCDEF1234567890", true, undefined), true);
  assert.equal(r.sent.length, 0);
  assert.equal(r.notices.read().optedOut, 1);
});

test("a confirmation that fails doesn't undo the opt-out", async () => {
  const r = rig({ settings: { ...base, tipEnabled: true }, reply: true, whisper: async () => { throw new Error("rmq down"); } });
  assert.equal(await r.notices.setOptOut(A, true, r.row()), true);
  assert.equal(r.notices.read().optedOut, 1);
});

test("the ending always fits", () => {
  const long = renderTip({ ...base, tipText: "{playerName} ".repeat(30).trim() }, { playerName: "N".repeat(60), canReply: true });
  assert.equal(long.length, 500);
  assert.ok(long.endsWith("reply: voice off"));
});

test("no setup tip when it would be wrong or the owner didn't ask", async () => {
  for (const [name, change] of Object.entries({
    joined: (r) => { r.session = "joined"; },
    refused: (r) => { r.session = "refused"; },
    "not reliable": (r) => { r.reliable = false; }
  })) {
    const r = rig({ settings: { ...base, joined: "off", tipEnabled: true } });
    r.session = null;
    change(r);
    await r.scan(MIN);
    await r.scan(5 * MIN);
    assert.equal(r.sent.length, 0, name);
  }
  const off = rig();
  off.session = null;
  await off.scan(10 * MIN);
  assert.equal(off.sent.length, 0);
  // Was on voice earlier in this login.
  const dropped = rig({ settings: { ...base, joined: "off", tipEnabled: true } });
  await dropped.scan(MIN);
  dropped.session = null;
  for (let i = 0; i < 5; i += 1) await dropped.scan(MIN);
  assert.equal(dropped.sent.length, 0);
});

test("turning a notice on says nothing to players already in game", async () => {
  const r = rig({ settings: { ...base, joined: "off" } });
  r.session = null;
  await r.scan(5 * MIN);
  r.notices.save({ ...base, joined: "every", tipEnabled: true });
  await r.scan(MIN);
  r.session = "joined";
  await r.scan(MIN);
  assert.equal(r.sent.length, 0);
  await r.relog("joined");
  await r.scan(MIN);
  assert.equal(r.sent.length, 1);
});

test("an updated Console doesn't whisper players who were already on", async () => {
  const r = rig();
  const fresh = mkdtempSync(join(tmpdir(), "dune-voice-notices-new-"));
  const sent = [];
  const notices = createVoiceNotices({ repoRoot: fresh, now: () => START + 10 * MIN, whisper: async (t, m) => { sent.push(m); return "sent"; } });
  assert.equal(notices.read().settings.joined, "first");
  assert.equal(notices.read().settings.tipEnabled, false);
  await notices.scan({ players: [r.row()], voiceIds: new Map([[A, ["10005"]]]), sessions: new Map([["10005", "joined"]]), reliable: true });
  assert.equal(sent.length, 0);
});

test("a whisper that isn't delivered is tried again, but not forever", async () => {
  let calls = 0;
  const deferred = rig({ whisper: async () => { calls += 1; return calls < 4 ? "deferred" : "sent"; } });
  for (let i = 0; i < 6; i += 1) await deferred.scan(MIN);
  assert.equal(calls, 4);
  calls = 0;
  const failing = rig({ whisper: async () => { calls += 1; throw new Error("rmq down"); } });
  for (let i = 0; i < 9; i += 1) await failing.scan(MIN);
  assert.equal(calls, 5);
});

test("missing or untrusted relay data sends nothing", async () => {
  const r = rig({ settings: { ...base, tipEnabled: true } });
  r.at += 10 * MIN;
  for (const args of [{ sessions: null, voiceIds: new Map() }, { sessions: new Map(), voiceIds: null }]) {
    assert.deepEqual(await r.notices.scan({ players: [r.row()], reliable: true, ...args }), { sent: 0, failed: 0 });
  }
  assert.equal(r.sent.length, 0);
});

test("an unreadable settings file is left alone and sends nothing", async () => {
  const r = rig();
  mkdirSync(join(r.repoRoot, "runtime/generated"), { recursive: true });
  for (const bad of ["oops", "{}", JSON.stringify({ settings: { ...base, url: "http://x" } })]) {
    writeFileSync(r.file, bad);
    const notices = r.make();
    assert.equal(notices.active(), false);
    assert.throws(() => notices.read(), { statusCode: 500 });
    assert.throws(() => notices.save(base), { statusCode: 500 });
    assert.deepEqual(await notices.scan({ players: [r.row()], voiceIds: new Map([[A, ["10005"]]]), sessions: new Map([["10005", "joined"]]) }), { sent: 0, failed: 0 });
    assert.equal(readFileSync(r.file, "utf8"), bad);
  }
  assert.ok(existsSync(r.file));
});

test("settings are validated", () => {
  assert.deepEqual(normalizeNoticeSettings(base), base);
  for (const bad of [{ joined: "always" }, { tipEnabled: "yes" }, { tipText: "" }, { tipText: "   " }, { tipText: "x".repeat(401) }, { tipText: "a\u0000b" },
    { url: "" }, { url: "http://example.com" }, { url: "javascript:alert(1)" }, { url: "https://user:pw@example.com" }, { url: "https://exa mple.com" },
    { url: `https://example.com/${"x".repeat(100)}` }]) {
    assert.throws(() => normalizeNoticeSettings({ ...base, ...bad }), { statusCode: 400 }, JSON.stringify(bad));
  }
  assert.equal(normalizeNoticeSettings({ ...base, tipText: "line one\n line two" }).tipText, "line one line two");
  const long = renderTip({ ...base, tipText: "{playerName} ".repeat(30).trim() }, { playerName: "N".repeat(60) });
  assert.equal(long.length, 500);
  assert.equal(renderTip({ ...base, tipText: "{playerName}: {url} {range}" }, { playerName: "Vixen", range: 20000 }), `Vixen: ${DEFAULT_URL} 200 m`);
  assert.ok(renderTip(base, {}).length <= 500);
});

test("the relay's session list is parsed strictly", () => {
  const ok = `DVS1\t${START / 1000}\n10005\t5\tjoined\n13628\t6\trefused\n13628\t6\tjoined\n`;
  assert.deepEqual([...parseVoiceSessions(ok, START)], [["10005", "joined"], ["13628", "joined"]]);
  assert.deepEqual([...parseVoiceSessions(`DVS1\t${START / 1000}\n`, START)], []);
  for (const bad of ["", "DVS2\t1\n", `DVS1\t${START / 1000 - 31}\n`, `DVS1\t${START / 1000}\n10005\t5\tmaybe\n`, `DVS1\t${START / 1000}\nx\t5\tjoined\n`, "x".repeat(1024 * 1024 + 1)]) {
    assert.equal(parseVoiceSessions(bad, START), null);
  }
});
