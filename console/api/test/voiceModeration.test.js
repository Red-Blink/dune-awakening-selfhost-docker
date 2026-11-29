import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVoiceModeration, voiceBlockMessage, VOICE_UNBLOCK_MESSAGE } from "../src/services/voiceModeration.js";
import { createServerWhisper, whisperTarget } from "../src/services/serverWhisper.js";
import { banPlayer, unbanPlayer } from "../src/services/playerBans.js";
import { onlineVoiceIds } from "../src/duneDb.js";

const A = "254A06043E9F0B16";
const B = "ABCDEF1234567890";
const START = Date.parse("2026-11-29T18:00:00Z");

function player(over = {}) {
  return { actor_id: "82", account_id: "276", character_name: "Vixen", funcom_id: "Vixen#1234", fls_id: A, online_status: "Online",
    login_session: "2026-11-29 17:00:00+00", ...over };
}

function rig({ online = [], whisper } = {}) {
  const repoRoot = mkdtempSync(join(tmpdir(), "dune-voice-blocks-"));
  const r = { repoRoot, at: START, online, sent: [], logs: [], generated: join(repoRoot, "runtime/generated") };
  r.rules = () => { const f = join(r.generated, "voice-moderation/rules.tsv"); return existsSync(f) ? readFileSync(f, "utf8") : null; };
  r.make = () => createVoiceModeration({
    repoRoot, now: () => r.at, listOnline: async () => r.online, log: { error: (m) => r.logs.push(m) },
    whisper: whisper || (async (target, message) => { r.sent.push([target.key, message]); return "sent"; })
  });
  r.voice = r.make();
  return r;
}

test("an installation that never used voice is left untouched", async () => {
  const r = rig();
  assert.equal(r.voice.syncRules(), true);
  await r.voice.tick();
  assert.equal(existsSync(join(r.generated, "voice-moderation")), false);
  assert.equal(existsSync(join(r.generated, "voice-blocks.json")), false);
  assert.equal(r.voice.presence(), "stopped");
});

test("a block follows the account, writes the rule and whispers the reason", async () => {
  const r = rig({ online: [player()] });
  const result = await r.voice.block(player(), { durationMinutes: 60, reason: "Shouting\n\tslurs", by: "admin" });
  assert.equal(result.block.until, "2026-11-29T19:00:00.000Z");
  assert.equal(result.enforced, true);
  assert.equal(result.notice, "sent");
  assert.equal(r.rules(), `${A}\tmute\t${START / 1000 + 3600}\n`);
  assert.deepEqual(r.sent, [[A, "Your voice chat is blocked on this server until 2026-11-29 19:00 UTC. Others can't hear you; you can still hear them. Reason: Shouting slurs"]]);
  // Another character of the same account is blocked too.
  assert.equal(r.voice.blockFor({ fls_id: A.toLowerCase(), actor_id: "999" }).characterName, "Vixen");
  assert.equal(r.voice.blockFor({ fls_id: B }), null);
  assert.equal(r.voice.list()[0].by, "admin");
  if (process.platform !== "win32") {
    for (const f of ["voice-blocks.json", "voice-moderation/rules.tsv"]) assert.equal(statSync(join(r.generated, f)).mode & 0o777, 0o600, f);
    assert.equal(statSync(join(r.generated, "voice-moderation")).mode & 0o777, 0o700);
  }
  // It survives a restart, without a second whisper.
  r.voice = r.make();
  await r.voice.tick();
  assert.equal(r.voice.blockFor(player()).reason, "Shouting slurs");
  assert.equal(r.sent.length, 1);
});

test("until removed, replacing and removing a block", async () => {
  const r = rig({ online: [player()] });
  await r.voice.block(player(), { durationMinutes: null });
  assert.equal(r.rules(), `${A}\tmute\t0\n`);
  assert.match(r.sent[0][1], /until an admin removes the block\. Others can't hear you; you can still hear them\.$/);
  await r.voice.block(player(), { durationMinutes: 15, reason: "shorter" });
  assert.equal(r.rules(), `${A}\tmute\t${START / 1000 + 900}\n`);
  assert.equal(r.voice.list().length, 1);
  const removed = await r.voice.unblock(A.toLowerCase());
  assert.equal(removed.wasBlocked, true);
  assert.equal(r.rules(), "");
  assert.deepEqual(r.sent.at(-1), [A, VOICE_UNBLOCK_MESSAGE]);
  assert.equal((await r.voice.unblock(A)).wasBlocked, false);
  assert.equal(r.sent.length, 3);
});

test("a timed block ends by itself and says so", async () => {
  const r = rig({ online: [player()] });
  await r.voice.block(player(), { durationMinutes: 15 });
  r.at += 15 * 60_000 - 1;
  await r.voice.tick();
  assert.ok(r.voice.blockFor(player()));
  r.at += 1;
  assert.equal(r.voice.blockFor(player()), null);
  await r.voice.tick();
  assert.equal(r.rules(), "");
  assert.deepEqual(r.sent.at(-1), [A, VOICE_UNBLOCK_MESSAGE]);
  await r.voice.tick();
  assert.equal(r.sent.length, 2);
});

test("a whisper waits for the player, and the latest state decides what it says", async () => {
  const r = rig();
  assert.equal((await r.voice.block(player(), { durationMinutes: null })).notice, "offline");
  await r.voice.tick();
  // Just logged in: the chat isn't ready.
  r.online = [player({ login_session: "2026-11-29 17:59:45+00" })];
  await r.voice.tick();
  assert.equal(r.sent.length, 0);
  r.at += 20_000;
  await r.voice.tick();
  await r.voice.tick();
  assert.equal(r.sent.length, 1);
  // Blocked and unblocked while away: only the end is told.
  r.online = [];
  await r.voice.block(player(), { durationMinutes: 15, reason: "x" });
  await r.voice.unblock(A);
  r.online = [player()];
  await r.voice.tick();
  assert.deepEqual(r.sent.slice(1).map((s) => s[1]), [VOICE_UNBLOCK_MESSAGE]);
  // A notice nobody came back for is dropped after a week.
  r.online = [];
  await r.voice.block(player(), { durationMinutes: null });
  r.at += 8 * 86_400_000;
  await r.voice.tick();
  r.online = [player()];
  await r.voice.tick();
  assert.equal(r.sent.length, 2);
  assert.ok(r.voice.blockFor(player()));
});

test("a failed or deferred whisper never undoes the block, and is tried again", async () => {
  const answers = [() => { throw new Error("rmq down"); }, () => "deferred", () => "sent"];
  let calls = 0;
  const r = rig({ online: [player()], whisper: async () => answers[calls++]() });
  const result = await r.voice.block(player(), { durationMinutes: 60 });
  assert.equal(result.notice, "failed");
  assert.equal(result.enforced, true);
  await r.voice.tick();
  await r.voice.tick();
  await r.voice.tick();
  assert.equal(calls, 3);
});

test("bans refuse voice for as long as they last", async () => {
  const r = rig();
  banPlayer(r.repoRoot, player({ fls_id: B }));
  await r.voice.block(player(), { durationMinutes: null });
  assert.equal(r.rules(), `${A}\tmute\t0\n${B}\tdeny\t0\n`);
  unbanPlayer(r.repoRoot, B);
  await r.voice.tick();
  assert.equal(r.rules(), `${A}\tmute\t0\n`);
});

test("an unreadable list or ban registry leaves the rules in force and is never overwritten", async () => {
  const r = rig();
  banPlayer(r.repoRoot, player({ fls_id: B }));
  await r.voice.block(player(), { durationMinutes: null });
  const before = r.rules();
  const bans = join(r.generated, "player-bans.json");
  const goodBans = readFileSync(bans, "utf8");
  for (const bad of ["not-json", "{}", "{\"bans\":null}", "{\"bans\":[]}"]) {
    writeFileSync(bans, bad);
    assert.equal(r.voice.syncRules(), false, bad);
    assert.equal(r.rules(), before);
  }
  writeFileSync(bans, goodBans);
  const blocks = join(r.generated, "voice-blocks.json");
  for (const bad of ["oops", "{\"blocks\":[]}", `{"blocks":{"x":{"flsId":"nope"}}}`, `{"blocks":{"${A}":{"flsId":"${A}","until":"soon"}}}`]) {
    writeFileSync(blocks, bad);
    await r.voice.tick();
    await r.voice.tick();
    assert.equal(r.rules(), before, bad);
    assert.equal(readFileSync(blocks, "utf8"), bad);
    assert.throws(() => r.voice.list(), { statusCode: 500 });
    await assert.rejects(r.voice.block(player(), { durationMinutes: 60 }), { statusCode: 500 });
    await assert.rejects(r.voice.unblock(A), { statusCode: 500 });
  }
  assert.ok(r.logs.length >= 1 && r.logs.length < 12, "logged once per problem, not every tick");
});

test("rules that went missing or were changed come back on the next tick", async () => {
  const r = rig();
  await r.voice.block(player(), { durationMinutes: null });
  writeFileSync(join(r.generated, "voice-moderation/rules.tsv"), "");
  await r.voice.tick();
  assert.equal(r.rules(), `${A}\tmute\t0\n`);
});

test("bad durations, identities and a full list are refused", async () => {
  const r = rig();
  for (const durationMinutes of [undefined, 0, 1, 30, "60", -15, 1e9, NaN]) {
    await assert.rejects(r.voice.block(player(), { durationMinutes }), { statusCode: 400 }, String(durationMinutes));
  }
  await assert.rejects(r.voice.block(player({ fls_id: "276" }), { durationMinutes: 60 }), { statusCode: 409 });
  await assert.rejects(r.voice.unblock("../x"), { statusCode: 409 });
  const blocks = {};
  for (let i = 0; i < 2000; i += 1) {
    const flsId = i.toString(16).toUpperCase().padStart(16, "0");
    blocks[flsId] = { flsId, until: "" };
  }
  mkdirSync(r.generated, { recursive: true });
  writeFileSync(join(r.generated, "voice-blocks.json"), JSON.stringify({ blocks }));
  await assert.rejects(r.voice.block(player(), { durationMinutes: 60 }), { statusCode: 409 });
});

test("the longest block whisper fits the game's limit", () => {
  assert.ok(voiceBlockMessage({ until: "2026-11-29T19:00:00.000Z", reason: "x".repeat(200) }).length <= 500);
});

test("presence reads the feed's header only", () => {
  const r = rig();
  const dir = join(r.generated, "voice-presence");
  mkdirSync(dir, { recursive: true });
  const write = (text) => writeFileSync(join(dir, "state.tsv"), text);
  write(`DVP1\t${START / 1000 - 30}\n`);
  assert.equal(r.voice.presence(), "live");
  write(`DVP1\t${START / 1000 - 31}\n`);
  assert.equal(r.voice.presence(), "stale");
  write("junk");
  assert.equal(r.voice.presence(), "stale");
});

test("server whispers need a full identity, a ready queue, and are cut to the limit", async () => {
  assert.equal(whisperTarget(player({ fls_id: "nope" })), null);
  assert.equal(whisperTarget(player({ funcom_id: "" })), null);
  const published = [];
  const make = (ready) => createServerWhisper({
    config: {}, getDb: () => ({}), readyQueues: async () => new Set(ready), ensurePersona: async () => ({ funcomId: "Server#4242", hexFlsId: "5E121CE000000001" }),
    publish: async (_config, fields) => published.push(fields)
  });
  assert.equal(await make([])(whisperTarget(player()), "hi"), "deferred");
  assert.equal(await make([`${A}_queue`])(whisperTarget(player()), "y".repeat(600)), "sent");
  assert.equal(published.length, 1);
  assert.equal(published[0].message.length, 500);
  assert.equal(published[0].recipientQueue, `${A}_queue`);
});

test("online voice IDs need every column, and group an account's characters", async () => {
  const columns = { player_state: ["account_id", "player_state_id", "player_pawn_id", "online_status"], accounts: ["id", "user"] };
  const db = (over = {}) => ({
    query: async (sql, params) => {
      const all = { ...columns, ...over };
      if (/information_schema\.columns/.test(sql)) return { rows: (all[params.at(-1)] || []).map((name) => ({ name, column_name: name })) };
      if (/to_regclass|information_schema\.tables|pg_class/.test(sql)) return { rows: [{ exists: Boolean(all[String(params?.at(-1) || "").replace(/^dune\./, "")]), count: 1 }] };
      return { rows: [{ fls_id: A, voice_id: "10005" }, { fls_id: A, voice_id: "10006" }, { fls_id: B, voice_id: "13628" }] };
    }
  });
  assert.deepEqual([...await onlineVoiceIds(db())], [[A, ["10005", "10006"]], [B, ["13628"]]]);
  assert.equal(await onlineVoiceIds(db({ player_state: ["account_id", "online_status"] })), null);
  assert.equal(await onlineVoiceIds(db({ accounts: ["id"] })), null);
});
