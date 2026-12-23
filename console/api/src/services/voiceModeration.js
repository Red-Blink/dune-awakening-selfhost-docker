// Voice blocks: an admin stops a player from speaking over the voice relay. Like bans they follow
// the account (FLS ID), not the character. The relay enforces them: blocks and bans are written to
// rules.tsv, which the presence feed joins with the game database (runtime/voice-relay/feed.go).
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { writeJsonAtomic } from "../jsonStore.js";
import { redact } from "../redact.js";
import { MIN_WHISPER_SESSION_AGE_MS, whisperTarget } from "./serverWhisper.js";
import { normalizeBanFlsId, readPlayerBanStateStrict } from "./playerBans.js";

const BLOCKS_PATH = "runtime/generated/voice-blocks.json";
const RULES_DIR = "runtime/generated/voice-moderation";
const MAX_BLOCKS = 2000;
export const MAX_REASON_LENGTH = 200;
export const VOICE_BLOCK_MINUTES = Object.freeze([15, 60, 1440, 10080]);
// A notice nobody was online to receive isn't worth sending weeks later.
const NOTICE_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

const fail = (message, statusCode) => Object.assign(new Error(message), { statusCode });

function text(value, limit) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, limit);
}

function iso(value) {
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
}

function normalizeBlock(entry) {
  const flsId = normalizeBanFlsId(entry?.flsId);
  const until = entry.until === "" || entry.until === null || entry.until === undefined ? "" : iso(entry.until);
  if (!until && entry.until) throw new Error("bad block end");
  return {
    flsId,
    characterName: text(entry.characterName, 180),
    funcomId: text(entry.funcomId, 180),
    reason: text(entry.reason, MAX_REASON_LENGTH),
    by: text(entry.by, 80),
    createdAt: iso(entry.createdAt),
    until
  };
}

export function voiceBlockMessage(block) {
  const end = block.until ? `until ${block.until.slice(0, 16).replace("T", " ")} UTC` : "until an admin removes the block";
  return `Your voice chat is blocked on this server ${end}. Others can't hear you; you can still hear them.${block.reason ? ` Reason: ${block.reason}` : ""}`;
}

export const VOICE_UNBLOCK_MESSAGE = "Your voice chat block on this server has ended. Players nearby can hear you again.";

export function createVoiceModeration({ repoRoot, whisper, listOnline, now = () => Date.now(), log = console, readBans = readPlayerBanStateStrict }) {
  const blocksFile = resolve(repoRoot, BLOCKS_PATH);
  const rulesDir = resolve(repoRoot, RULES_DIR);
  const rulesFile = resolve(rulesDir, "rules.tsv");
  let lastProblem = "";
  let ticking = false;

  // Throws on a file it can't read, so an unreadable list is never mistaken for an empty one.
  function load() {
    if (!existsSync(blocksFile)) return { blocks: {}, notices: {} };
    const saved = JSON.parse(readFileSync(blocksFile, "utf8"));
    if (!saved || typeof saved.blocks !== "object" || Array.isArray(saved.blocks)) throw new Error("not a voice block list");
    const blocks = {};
    for (const entry of Object.values(saved.blocks)) {
      const block = normalizeBlock(entry);
      blocks[block.flsId] = block;
    }
    const notices = {};
    for (const [flsId, notice] of Object.entries(saved.notices || {})) {
      if (["blocked", "ended"].includes(notice?.kind) && iso(notice.at)) notices[normalizeBanFlsId(flsId)] = { kind: notice.kind, at: iso(notice.at) };
    }
    return { blocks, notices };
  }

  function read() {
    try {
      return load();
    } catch {
      throw fail("The voice block list could not be read. Check runtime/generated/voice-blocks.json.", 500);
    }
  }

  function save(state) {
    writeJsonAtomic(blocksFile, { schemaVersion: 1, ...state }, 0o600);
  }

  const active = (block) => !block.until || Date.parse(block.until) > now();

  // Rewrites rules.tsv from the blocks and bans. If either can't be read, the rules in force stay.
  function syncRules() {
    let state, bans;
    try {
      state = load();
      bans = readBans(repoRoot);
    } catch (error) {
      const problem = redact(error?.message || "Unexpected error.");
      if (problem !== lastProblem) log.error(`Voice rules were not updated: ${problem}`);
      lastProblem = problem;
      return false;
    }
    lastProblem = "";
    const lines = [];
    for (const block of Object.values(state.blocks)) {
      if (active(block)) lines.push(`${block.flsId}\tmute\t${block.until ? Math.ceil(Date.parse(block.until) / 1000) : 0}`);
    }
    for (const flsId of Object.keys(bans.bans)) lines.push(`${flsId}\tdeny\t0`);
    lines.sort();
    const body = lines.map((line) => `${line}\n`).join("");
    try {
      const current = existsSync(rulesFile) ? readFileSync(rulesFile, "utf8") : null;
      // Nothing to say and never was: leave an installation without voice untouched.
      if (current === body || (current === null && !body)) return true;
      mkdirSync(rulesDir, { recursive: true, mode: 0o700 });
      chmodSync(rulesDir, 0o700);
      const temporary = `${rulesFile}.${process.pid}.tmp`;
      writeFileSync(temporary, body, { mode: 0o600 });
      renameSync(temporary, rulesFile);
      return true;
    } catch (error) {
      log.error(`Voice rules could not be written: ${redact(error?.message || "Unexpected error.")}`);
      return false;
    }
  }

  // Ended blocks leave the list, with a notice to send.
  function expire(state) {
    let changed = false;
    for (const block of Object.values(state.blocks)) {
      if (active(block)) continue;
      delete state.blocks[block.flsId];
      state.notices[block.flsId] = { kind: "ended", at: new Date(now()).toISOString() };
      changed = true;
    }
    for (const [flsId, notice] of Object.entries(state.notices)) {
      if (now() - Date.parse(notice.at) <= NOTICE_KEEP_MS) continue;
      delete state.notices[flsId];
      changed = true;
    }
    return changed;
  }

  // Tries every unsent notice for players online now. The state is read again around each send, so
  // a change made meanwhile wins.
  async function deliver(only = "") {
    const pending = Object.keys(read().notices).filter((flsId) => !only || flsId === only);
    if (!pending.length) return "none";
    let outcome = "offline";
    const rows = (await listOnline()) || [];
    for (const flsId of pending) {
      const row = rows.find((entry) => whisperTarget(entry)?.key === flsId);
      if (!row) continue;
      const started = Date.parse(String(row.login_session || "").replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"));
      if (Number.isFinite(started) && now() - started < MIN_WHISPER_SESSION_AGE_MS) { outcome = "deferred"; continue; }
      const state = read();
      const notice = state.notices[flsId];
      const block = state.blocks[flsId];
      if (!notice || (notice.kind === "blocked") !== Boolean(block)) continue;
      try {
        outcome = await whisper(whisperTarget(row), block ? voiceBlockMessage(block) : VOICE_UNBLOCK_MESSAGE);
      } catch (error) {
        outcome = "failed";
        log.error(`Voice block whisper failed: ${redact(error?.message || "Unexpected error.")}`);
      }
      if (outcome !== "sent") continue;
      const latest = read();
      if (latest.notices[flsId]?.at === notice.at && latest.notices[flsId].kind === notice.kind) {
        delete latest.notices[flsId];
        save(latest);
      }
    }
    return outcome;
  }

  return {
    syncRules,

    list() {
      return Object.values(read().blocks).filter(active).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    blockFor(player = {}) {
      const flsId = String(player.fls_id || player.flsId || "").trim().toUpperCase();
      const block = flsId ? read().blocks[flsId] : null;
      return block && active(block) ? block : null;
    },

    async block(player, { durationMinutes, reason, by } = {}) {
      if (durationMinutes !== null && !VOICE_BLOCK_MINUTES.includes(durationMinutes)) {
        throw fail("Choose how long the voice block lasts: 15 minutes, 1 hour, 24 hours, 7 days or until removed.", 400);
      }
      const flsId = normalizeBanFlsId(player.fls_id);
      const state = read();
      if (!state.blocks[flsId] && Object.keys(state.blocks).length >= MAX_BLOCKS) throw fail(`The voice block list already holds its maximum of ${MAX_BLOCKS} players.`, 409);
      const at = new Date(now()).toISOString();
      const block = normalizeBlock({
        flsId, characterName: player.character_name, funcomId: player.funcom_id, reason, by, createdAt: at,
        until: durationMinutes === null ? "" : new Date(now() + durationMinutes * 60_000).toISOString()
      });
      state.blocks[flsId] = block;
      state.notices[flsId] = { kind: "blocked", at };
      save(state);
      const enforced = syncRules();
      return { block, enforced, notice: await deliver(flsId).catch(() => "failed") };
    },

    async unblock(flsIdValue) {
      const flsId = normalizeBanFlsId(flsIdValue);
      const state = read();
      const block = state.blocks[flsId] || null;
      if (!block) return { wasBlocked: false, enforced: syncRules(), notice: "none" };
      delete state.blocks[flsId];
      state.notices[flsId] = { kind: "ended", at: new Date(now()).toISOString() };
      save(state);
      const enforced = syncRules();
      return { wasBlocked: true, block, enforced, notice: await deliver(flsId).catch(() => "failed") };
    },

    // Every 10 s: ends timed blocks, repairs the rules after a restore, sends waiting whispers.
    async tick() {
      if (ticking) return;
      ticking = true;
      try {
        let waiting = false;
        if (existsSync(blocksFile)) {
          let state;
          try {
            state = load();
          } catch {
            syncRules(); // logs it once
            return;
          }
          if (expire(state)) save(state);
          waiting = Object.keys(state.notices).length > 0;
        }
        syncRules();
        if (waiting) await deliver();
      } finally {
        ticking = false;
      }
    },

    // The presence feed's state file: live, stale or stopped (no file yet).
    presence() {
      try {
        const file = resolve(repoRoot, "runtime/generated/voice-presence/state.tsv");
        if (statSync(file).size > 4 * 1024 * 1024) return "stale";
        const match = /^DVP1\t(\d{1,10})\n/.exec(readFileSync(file, "utf8"));
        return match && now() / 1000 - Number(match[1]) <= 30 ? "live" : "stale";
      } catch {
        return "stopped";
      }
    }
  };
}
