import assert from "node:assert/strict";
import test from "node:test";
import { linkPlayerProvider, verifyPlayerLinkProvider, whoamiProvider, requireLinkedPlayer } from "../src/integrations/discord/linkProvider.js";
import { discordPlayerLink } from "../src/duneDb.js";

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
  const db = {
    state,
    transaction: (fn) => fn(db),
    async query(text, values = []) {
      if (text.includes("from dune.player_state ps") && text.includes("lower(ps.character_name)")) {
        return { rows: [state.player], rowCount: 1 };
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

test("link challenge is delivered only in game and is not exposed by the API", async () => {
  const db = createLinkDb();
  let whisper = null;
  const result = await linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" }, {
    ensurePersona: async () => persona,
    publishWhisper: async (_config, fields) => { whisper = fields; }
  });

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
  await linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" }, {
    ensurePersona: async () => persona,
    publishWhisper: async (_config, fields) => { message = fields.message; }
  });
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

test("failed whisper delivery removes the unusable pending challenge", async () => {
  const db = createLinkDb();
  await assert.rejects(() => linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" }, {
    ensurePersona: async () => persona,
    publishWhisper: async () => { throw new Error("RMQ unavailable"); }
  }), /could not be delivered/);
  assert.equal(db.state.pending, null);
});

test("offline characters cannot start ownership verification", async () => {
  const db = createLinkDb({ online_status: "Offline" });
  const result = await linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" });
  assert.equal(result.ok, false);
  assert.match(result.error, /must be online/);
  assert.equal(db.state.pending, null);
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
  const linkResult = await linkPlayerProvider(db, {}, { discordUserId: "discord-1", characterName: "Chani" }, {
    ensurePersona: async () => persona,
    publishWhisper: async (_config, fields) => { whisper = fields; }
  });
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
