import assert from "node:assert/strict";
import test from "node:test";
import { linkPlayerProvider, verifyPlayerLinkProvider, whoamiProvider, requireLinkedPlayer } from "../src/integrations/discord/linkProvider.js";
import { discordPlayerLink } from "../src/duneDb.js";
import { createLinkThrottles, LINK_PAIR_WINDOW_MS, LINK_TARGET_LIMIT, LINK_USER_LIMIT, LINK_USER_WINDOW_MS, LINK_VERIFY_FAILURE_LIMIT, LINK_VERIFY_WINDOW_MS } from "../src/integrations/discord/linkThrottle.js";

function createLinkDb(playerOverrides = {}) {
  const state = {
    pending: null,
    link: null,
    player: {
      player_controller_id: "42",
      player_pawn_id: "84",
      character_name: "Chani",
      online_status: "Online",
      funcom_id: "Chani#1234",
      fls_id: "A5C0DE5E12A00042",
      ...playerOverrides
    }
  };
  state.players = [state.player];
  const db = {
    state,
    transaction: (fn) => fn(db),
    async query(text, values = []) {
      if (text.includes("from dune.player_state ps") && text.includes("lower(ps.character_name)")) {
        return { rows: state.players, rowCount: state.players.length };
      }
      if (text.includes("delete from dune.discord_pending_links") && text.includes("discord_user_id = $1 and code = $2")) {
        const matches = state.pending?.discordUserId === values[0] && state.pending?.code === values[1];
        if (matches) state.pending = null;
        return { rows: [], rowCount: matches ? 1 : 0 };
      }
      if (text.includes("delete from dune.discord_pending_links") && text.includes("expires_at > now()")) {
        const matches = state.pending?.code === values[0] && state.pending?.discordUserId === values[1];
        const row = matches ? {
          discord_user_id: state.pending.discordUserId,
          player_controller_id: state.pending.playerControllerId,
          character_name: state.pending.characterName
        } : null;
        if (matches) state.pending = null;
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      if (text.includes("delete from dune.discord_pending_links") && text.includes("discord_user_id = $1")) {
        if (state.pending?.discordUserId === values[0]) state.pending = null;
        return { rows: [], rowCount: 1 };
      }
      if (text.includes("insert into dune.discord_pending_links")) {
        state.pending = {
          code: values[0],
          discordUserId: values[1],
          playerControllerId: values[2],
          characterName: values[3]
        };
        return { rows: [], rowCount: 1 };
      }
      if (text.includes("from dune.discord_player_links") && text.includes("for update")) {
        const conflict = state.link && state.link.playerControllerId === values[0] && state.link.discordUserId !== values[1];
        return { rows: conflict ? [{ discord_user_id: state.link.discordUserId }] : [], rowCount: conflict ? 1 : 0 };
      }
      if (text.includes("insert into dune.discord_player_links")) {
        state.link = { discordUserId: values[0], playerControllerId: values[1] };
        return { rows: [], rowCount: 1 };
      }
      if (text.includes("from dune.discord_player_links dpl")) {
        if (!state.link || state.link.discordUserId !== values[0]) return { rows: [], rowCount: 0 };
        return {
          rows: [{
            discord_user_id: state.link.discordUserId,
            player_controller_id: state.link.playerControllerId,
            character_name: state.player.character_name,
            player_pawn_id: state.player.player_pawn_id,
            online_status: state.player.online_status
          }],
          rowCount: 1
        };
      }
      throw new Error(`Unexpected query: ${text}`);
    }
  };
  return db;
}

const persona = { funcomId: "CarePackage#0001", hexFlsId: "A5C0DE5E12A00001" };

// Every call gets its own throttles, so one test's requests never count against another's.
function deps(extra = {}) {
  return { throttles: createLinkThrottles(), ensurePersona: async () => persona, publishWhisper: async () => {}, onDeliveryFailure: () => {}, ...extra };
}

test("link challenge is delivered only in game and is not exposed by the API", async () => {
  const db = createLinkDb();
  let whisper = null;
  const result = await linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" }, deps({
    publishWhisper: async (_config, fields) => { whisper = fields; }
  }));

  assert.equal(result.ok, true);
  assert.equal(result.pending, true);
  assert.equal("code" in result, false);
  assert.doesNotMatch(result.message, /ACP-[A-Z0-9]+/);
  assert.match(whisper.message, /Discord verification code is: ACP-[A-Z0-9]+/);
  assert.equal(whisper.recipientFuncomId, "Chani#1234");
});

test("a different Discord user cannot consume another user's challenge", async () => {
  let message;
  const db = createLinkDb();
  await linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" }, deps({
    publishWhisper: async (_config, fields) => { message = fields.message; }
  }));
  const code = message.match(/ACP-[A-Z0-9]+/)[0];
  const stored = db.state.pending.code;
  assert.match(stored, /^v1:[a-f0-9]{64}$/);
  assert.ok(!stored.includes(code));

  const rejected = await verifyPlayerLinkProvider(db, { discordUserId: "discord-2", code });
  assert.equal(rejected.ok, false);
  assert.equal(db.state.pending.code, stored);

  const accepted = await verifyPlayerLinkProvider(db, { discordUserId: "discord-1", code });
  assert.equal(accepted.ok, true);
  assert.equal(db.state.pending, null);
  assert.deepEqual(db.state.link, { discordUserId: "discord-1", playerControllerId: "42" });
});

test("failed whisper delivery removes the unusable pending challenge, is recorded, and is not told to the caller", async () => {
  const db = createLinkDb();
  const failures = [];
  const result = await linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" }, deps({
    publishWhisper: async () => { throw new Error("RMQ unavailable"); },
    onDeliveryFailure: (failure) => failures.push(failure)
  }));
  assert.deepEqual(result, await foundReply());
  assert.equal(db.state.pending, null);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].result, "delivery_failed");
});

test("offline characters cannot start ownership verification", async () => {
  const db = createLinkDb({ online_status: "Offline" });
  let whispers = 0;
  const result = await linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" }, deps({ publishWhisper: async () => { whispers += 1; } }));
  assert.deepEqual(result, await foundReply());
  assert.equal(whispers, 0);
  assert.equal(db.state.pending, null);
});

// The reply a caller gets when the character was found and whispered.
async function foundReply() {
  return linkPlayerProvider(createLinkDb(), {}, { discordUserId: "reference-user", characterName: "Chani" }, deps());
}

test("the reply is identical whether the character exists, is ambiguous, is offline, has no identity or could not be reached", async () => {
  const reference = await foundReply();
  assert.equal(reference.ok, true);
  assert.equal(reference.pending, true);
  const serialized = JSON.stringify(reference);
  assert.doesNotMatch(serialized, /Chani|Multiple|Funcom|identity|ambiguous|offline|not found/i);

  const cases = {
    missing: createLinkDb(),
    ambiguous: createLinkDb(),
    offline: createLinkDb({ online_status: "Offline" }),
    noIdentity: createLinkDb({ funcom_id: "" }),
    unreachable: createLinkDb()
  };
  cases.missing.state.players = [];
  cases.ambiguous.state.players = [{ ...cases.ambiguous.state.player }, { ...cases.ambiguous.state.player, player_controller_id: "43", funcom_id: "Other#1" }];
  for (const [label, db] of Object.entries(cases)) {
    const whispers = [];
    const result = await linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" }, deps({
      publishWhisper: async (_c, fields) => { if (label === "unreachable") throw new Error("RMQ"); whispers.push(fields); }
    }));
    assert.equal(JSON.stringify(result), serialized, label);
    assert.equal(whispers.length, 0, `${label} must not whisper`);
    assert.equal(db.state.pending, null, `${label} must leave no pending request`);
  }
});

test("a user is limited in how many links they can start, and is told so", async () => {
  let clock = 1_000_000;
  const throttles = createLinkThrottles({ now: () => clock });
  const db = createLinkDb({ online_status: "Offline" });
  for (let i = 0; i < LINK_USER_LIMIT; i += 1) {
    const out = await linkPlayerProvider(db, {}, { discordUserId: "spammer", characterName: `Name${i}` }, deps({ throttles }));
    assert.equal(out.ok, true, `request ${i}`);
  }
  await assert.rejects(
    () => linkPlayerProvider(db, {}, { discordUserId: "spammer", characterName: "OneMore" }, deps({ throttles })),
    (error) => error.code === "link_rate_limited" && error.statusCode === 429 && /Try again in \d+ minutes?\./.test(error.message) && !/OneMore/.test(error.message)
  );
  // Another user is not affected, and the limit lifts when the window passes.
  assert.equal((await linkPlayerProvider(db, {}, { discordUserId: "someone-else", characterName: "OneMore" }, deps({ throttles }))).ok, true);
  clock += LINK_USER_WINDOW_MS + 1;
  assert.equal((await linkPlayerProvider(db, {}, { discordUserId: "spammer", characterName: "OneMore" }, deps({ throttles }))).ok, true);
});

test("the same user cannot whisper the same character twice in a row, even spelled differently", async () => {
  let clock = 5_000_000;
  const throttles = createLinkThrottles({ now: () => clock });
  const db = createLinkDb();
  const whispers = [];
  const options = deps({ throttles, publishWhisper: async (_c, fields) => { whispers.push(fields); } });
  const reply = await linkPlayerProvider(db, {}, { discordUserId: "u1", characterName: "Chani" }, options);
  const again = await linkPlayerProvider(db, {}, { discordUserId: "u1", characterName: " CHANI " }, options);
  const alias = await linkPlayerProvider(db, {}, { discordUserId: "u1", characterName: "Chani the Fremen" }, options); // resolves to the same character
  assert.equal(whispers.length, 1);
  assert.deepEqual(again, reply);
  assert.deepEqual(alias, reply);
  clock += LINK_PAIR_WINDOW_MS + 1;
  await linkPlayerProvider(db, {}, { discordUserId: "u1", characterName: "Chani" }, options);
  assert.equal(whispers.length, 2);
});

test("one character is whispered a bounded number of times across all users, with no sign to the caller", async () => {
  const throttles = createLinkThrottles({ now: () => 9_000_000 });
  const whispers = [];
  const replies = [];
  for (let i = 0; i < LINK_TARGET_LIMIT + 4; i += 1) {
    replies.push(await linkPlayerProvider(createLinkDb(), {}, { discordUserId: `user-${i}`, characterName: "Chani" }, deps({
      throttles, publishWhisper: async (_c, fields) => { whispers.push(fields); }
    })));
  }
  assert.equal(whispers.length, LINK_TARGET_LIMIT);
  for (const reply of replies) assert.deepEqual(reply, replies[0]);
});

test("linking never removes a character's existing Discord owner", async () => {
  const db = createLinkDb();
  db.state.link = { discordUserId: "discord-owner", playerControllerId: "42" };
  await assert.rejects(
    () => discordPlayerLink(db, "discord-attacker", "42"),
    (error) => error.code === "character_already_linked" && error.statusCode === 409
  );
  assert.deepEqual(db.state.link, { discordUserId: "discord-owner", playerControllerId: "42" });
});

// Regression: every user-facing message here previously said "/dune data
// ..." -- the actually-registered slash command is "player", not "data"
// (mentat/src/commands.js registers link/verify/unlink/whoami under the
// "player" subcommand group, moved out of "data" 2026-07-26 per that file's
// own comment). A player following the old text verbatim hit an unknown
// command. Pin the real command name everywhere it's surfaced so this can't
// silently drift again.
test("every user-facing message names the real /dune player subcommand, not the stale /dune data one", async () => {
  const db = createLinkDb();
  let whisper = null;
  const linkResult = await linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" }, deps({
    publishWhisper: async (_config, fields) => { whisper = fields; }
  }));
  assert.match(whisper.message, /\/dune player verify/);
  assert.doesNotMatch(whisper.message, /\/dune data/);
  assert.match(linkResult.message, /\/dune player verify/);
  assert.doesNotMatch(linkResult.message, /\/dune data/);

  // The stored challenge is a keyed digest, so the code to verify is the one
  // delivered in game.
  const code = whisper.message.match(/ACP-[A-Z0-9]+/)[0];
  const badVerify = await verifyPlayerLinkProvider(db, { discordUserId: "discord-1", code: "wrong-code" });
  assert.match(badVerify.error, /\/dune player link/);
  assert.doesNotMatch(badVerify.error, /\/dune data/);

  const verifyResult = await verifyPlayerLinkProvider(db, { discordUserId: "discord-1", code });
  assert.match(verifyResult.message, /\/dune player inventory/);
  assert.doesNotMatch(verifyResult.message, /\/dune data/);

  const unlinkedDb = createLinkDb();
  const whoami = await whoamiProvider(unlinkedDb, { discordUserId: "discord-2" });
  assert.match(whoami.message, /\/dune player link/);
  assert.doesNotMatch(whoami.message, /\/dune data/);

  await assert.rejects(
    () => requireLinkedPlayer(unlinkedDb, "discord-2"),
    (error) => /\/dune player link/.test(error.message) && !/\/dune data/.test(error.message)
  );
});

// The one unique index on a pending link is the Discord user: two requests from the same user at once
// both delete nothing and both insert, and the second insert is a unique violation.
test("a concurrent link request from the same user answers like any other and does not raise", async () => {
  const db = createLinkDb();
  const unique = Object.assign(new Error("duplicate key value violates unique constraint \"discord_pending_links_discord_user_id_uidx\""), { code: "23505" });
  const original = db.query.bind(db);
  db.query = async (text, values) => {
    if (text.includes("insert into dune.discord_pending_links")) throw unique;
    return original(text, values);
  };
  let whispers = 0;
  const reference = await foundReply();
  const result = await linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" }, deps({ publishWhisper: async () => { whispers += 1; } }));
  assert.equal(JSON.stringify(result), JSON.stringify(reference));
  assert.equal(whispers, 0);
  // Any other database failure is still an error, not a quiet reply.
  db.query = async (text, values) => {
    if (text.includes("insert into dune.discord_pending_links")) throw Object.assign(new Error("connection lost"), { code: "57P01" });
    return original(text, values);
  };
  await assert.rejects(() => linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" }, deps()), /connection lost/);
});

test("link verify stops after a few wrong codes, for that user only, until the window passes", async () => {
  let clock = 9_000_000;
  const throttles = createLinkThrottles({ now: () => clock });
  const db = createLinkDb();
  let message;
  await linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" }, deps({ throttles, publishWhisper: async (_c, fields) => { message = fields.message; } }));
  const code = message.match(/ACP-[A-Z0-9]+/)[0];
  const guess = (n) => `ACP-${String(n).padStart(6, "0").replace(/0/g, "A").replace(/1/g, "B")}`;
  for (let i = 0; i < LINK_VERIFY_FAILURE_LIMIT; i += 1) {
    const out = await verifyPlayerLinkProvider(db, { discordUserId: "discord-1", code: guess(i) }, { throttles });
    assert.equal(out.ok, false, `wrong code ${i}`);
  }
  // The right code no longer counts while the cap holds, and the pending request is not consumed.
  await assert.rejects(
    () => verifyPlayerLinkProvider(db, { discordUserId: "discord-1", code }, { throttles }),
    (error) => error.code === "verify_rate_limited" && error.statusCode === 429 && /Try again in \d+ minutes?\./.test(error.message)
  );
  assert.ok(db.state.pending, "the pending request is still there");
  // Another user is not affected.
  assert.equal((await verifyPlayerLinkProvider(db, { discordUserId: "discord-2", code }, { throttles })).ok, false);
  clock += LINK_VERIFY_WINDOW_MS + 1;
  assert.equal((await verifyPlayerLinkProvider(db, { discordUserId: "discord-1", code }, { throttles })).ok, true);
});

test("a correct verify does not count against the cap", async () => {
  const throttles = createLinkThrottles();
  const db = createLinkDb();
  let message;
  for (let round = 0; round < LINK_VERIFY_FAILURE_LIMIT + 2; round += 1) {
    await linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" }, deps({ publishWhisper: async (_c, fields) => { message = fields.message; } }));
    const out = await verifyPlayerLinkProvider(db, { discordUserId: "discord-1", code: message.match(/ACP-[A-Z0-9]+/)[0] }, { throttles });
    assert.equal(out.ok, true, `round ${round}`);
  }
});

// Third-round review: the cap must hold for requests that are in flight together.
test("N concurrent wrong codes cannot exceed the verify cap", async () => {
  const throttles = createLinkThrottles({ now: () => 12_000_000 });
  const db = createLinkDb();
  let consumes = 0;
  const original = db.query.bind(db);
  db.query = async (text, values) => {
    if (text.includes("delete from dune.discord_pending_links") && text.includes("expires_at > now()")) {
      consumes += 1;
      await new Promise((resolve) => setImmediate(resolve));
    }
    return original(text, values);
  };
  const attempts = await Promise.allSettled(Array.from({ length: 40 }, (_, i) =>
    verifyPlayerLinkProvider(db, { discordUserId: "discord-1", code: `ACP-WRONG${i}` }, { throttles })));
  assert.ok(consumes <= LINK_VERIFY_FAILURE_LIMIT, `${consumes} codes were checked against a cap of ${LINK_VERIFY_FAILURE_LIMIT}`);
  const limited = attempts.filter((a) => a.status === "rejected" && a.reason.code === "verify_rate_limited");
  assert.equal(limited.length, 40 - LINK_VERIFY_FAILURE_LIMIT);
});

test("a correct code is refunded, so concurrent successes and a wrong guess do not exhaust the cap", async () => {
  const throttles = createLinkThrottles({ now: () => 12_000_000 });
  const db = createLinkDb();
  let message;
  await linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" }, deps({ throttles, publishWhisper: async (_c, fields) => { message = fields.message; } }));
  const code = message.match(/ACP-[A-Z0-9]+/)[0];
  const first = await verifyPlayerLinkProvider(db, { discordUserId: "discord-1", code }, { throttles });
  assert.equal(first.ok, true);
  for (let i = 0; i < LINK_VERIFY_FAILURE_LIMIT; i += 1) {
    assert.equal((await verifyPlayerLinkProvider(db, { discordUserId: "discord-1", code: `ACP-NOPE${i}` }, { throttles })).ok, false, `wrong ${i}`);
  }
});

test("other users cannot lock a character's own link by naming it", async () => {
  const throttles = createLinkThrottles({ now: () => 13_000_000 });
  const whispers = [];
  const options = deps({ throttles, publishWhisper: async (_c, fields) => { whispers.push(fields); } });
  for (let i = 0; i < 12; i += 1) {
    await linkPlayerProvider(createLinkDb(), {}, { discordUserId: `attacker-${i}`, characterName: "Chani" }, options);
  }
  const before = whispers.length;
  const reply = await linkPlayerProvider(createLinkDb(), {}, { discordUserId: "victim", characterName: "Chani" }, options);
  assert.equal(reply.ok, true);
  assert.equal(whispers.length, before + 1, "the character's own link request must still be whispered");
});

test("one user is still capped per character over the window, whatever they wait between requests", async () => {
  let clock = 14_000_000;
  const throttles = createLinkThrottles({ now: () => clock });
  const whispers = [];
  const options = deps({ throttles, publishWhisper: async (_c, fields) => { whispers.push(fields); } });
  for (let i = 0; i < 4; i += 1) {
    await linkPlayerProvider(createLinkDb(), {}, { discordUserId: "u1", characterName: "Chani" }, options);
    clock += 31 * 1000;
  }
  assert.equal(whispers.length, 3);
});
