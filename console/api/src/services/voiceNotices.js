// Whispers about voice chat: "you're connected" to players on the relay, and, if the owner turns it
// on, how to set it up to players who aren't. Runs on the Console's 10 s player scan. The setup tip
// repeats every login only while players can answer "voice off" to stop it (voiceReplies.js).
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { writeJsonAtomic } from "../jsonStore.js";
import { formatChatBodyMessage } from "../rmq.js";
import { redact } from "../redact.js";
import { MIN_WHISPER_SESSION_AGE_MS, whisperTarget } from "./serverWhisper.js";

const FILE = "runtime/generated/voice-notices.json";
export const JOINED_MODES = Object.freeze(["off", "first", "every"]);
export const MAX_TIP_LENGTH = 400;
const MAX_URL_LENGTH = 100;
const MAX_ACCOUNTS = 5000;
// The client joins about 10 s after login; this leaves room for a slow first connection.
const TIP_AFTER_MS = 90_000;
// As for Message of the Day: map travel drops a player from the roster briefly, so a shorter
// absence is the same login.
const SAME_LOGIN_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 5;

export const DEFAULT_TIP = "This server has proximity voice chat. It needs a free client file and the -nobattleye launch option, for self-hosted servers only (never official ones). Setup: {url} Already installed? Update it and check your firewall.";
export const DEFAULT_URL = "https://github.com/DuneDocker-app/gme-voice-shim/releases/latest";

const TIP_ENDING = " To stop this message, reply: voice off";
export const OPTED_OUT_MESSAGE = "You won't get the voice chat setup message again. Reply voice on to get it back.";
export const OPTED_IN_MESSAGE = "You'll get the voice chat setup message again while you aren't on voice. Reply voice off to stop it.";

const DEFAULTS = Object.freeze({ joined: "first", tipEnabled: false, tipText: DEFAULT_TIP, url: DEFAULT_URL });
const fail = (message) => Object.assign(new Error(message), { statusCode: 400 });

export function normalizeNoticeSettings(input = {}) {
  if (!JOINED_MODES.includes(input.joined)) throw fail("Choose when players are told they joined: off, first or every.");
  if (typeof input.tipEnabled !== "boolean") throw fail("tipEnabled must be true or false.");
  let tipText;
  try {
    tipText = formatChatBodyMessage(input.tipText);
  } catch {
    throw fail(`Write a setup tip of 1 to ${MAX_TIP_LENGTH} characters.`);
  }
  if (tipText.length > MAX_TIP_LENGTH) throw fail(`Write a setup tip of 1 to ${MAX_TIP_LENGTH} characters.`);
  const url = String(input.url ?? "").trim();
  let parsed = null;
  try { parsed = new URL(url); } catch { /* handled below */ }
  if (!parsed || parsed.protocol !== "https:" || parsed.username || parsed.password || url.length > MAX_URL_LENGTH || !/^[\x21-\x7e]+$/.test(url)) {
    throw fail(`Enter a setup address that starts with https:// and has at most ${MAX_URL_LENGTH} characters.`);
  }
  return { joined: input.joined, tipEnabled: input.tipEnabled, tipText, url };
}

const rangeText = (range) => `${Math.round((Number(range) || 10000) / 100)} m`;

export function renderTip(settings, { playerName = "", range, canReply = false } = {}) {
  const ending = canReply ? TIP_ENDING : "";
  return settings.tipText.replaceAll("{url}", settings.url).replaceAll("{range}", rangeText(range))
    .replaceAll("{playerName}", String(playerName || "Player")).slice(0, 500 - ending.length) + ending;
}

export function joinedMessage({ range, block }) {
  if (block) {
    const end = block.until ? `until ${block.until.slice(0, 16).replace("T", " ")} UTC` : "until an admin removes the block";
    return `Voice chat is connected, but your voice is blocked ${end}. You can hear others; they can't hear you.`;
  }
  return `Voice chat is connected. The server sees you, and players within ${rangeText(range)} can hear you. Hold V to talk.`;
}

// dune-voice-relay -sessions: "DVS1 <now>" then "<voice ID> <since> joined|refused". null if it
// can't be trusted.
export function parseVoiceSessions(output, now = Date.now()) {
  const body = String(output ?? "");
  if (body.length > 1024 * 1024) return null;
  const lines = body.split("\n");
  const head = /^DVS1\t(\d{1,10})$/.exec(lines[0]);
  if (!head || Math.abs(now / 1000 - Number(head[1])) > 30) return null;
  const sessions = new Map();
  for (const line of lines.slice(1)) {
    if (!line) continue;
    const match = /^(\d{1,20})\t(\d{1,10})\t(joined|refused)$/.exec(line);
    if (!match) return null;
    if (sessions.get(match[1]) !== "joined") sessions.set(match[1], match[3]);
  }
  return sessions;
}

const newAccount = () => ({ joinedEver: false, missed: false, tipSent: false, optOut: false, lastSeen: 0, login: null });

export function createVoiceNotices({ repoRoot, whisper, blockFor = () => null, canReply = () => false, now = () => Date.now(), log = console }) {
  const file = resolve(repoRoot, FILE);
  let state = null;
  let broken = false;

  function load() {
    if (state || broken) return;
    try {
      if (!existsSync(file)) {
        // Nobody already in game is whispered because the Console was updated.
        state = { settings: { ...DEFAULTS }, primedAt: now(), accounts: {} };
        return;
      }
      const saved = JSON.parse(readFileSync(file, "utf8"));
      const accounts = {};
      for (const [key, entry] of Object.entries(saved.accounts || {})) {
        if (!/^[A-F0-9]{15,64}$/.test(key) || !entry || typeof entry !== "object") continue;
        accounts[key] = {
          joinedEver: entry.joinedEver === true, missed: entry.missed === true, tipSent: entry.tipSent === true, optOut: entry.optOut === true,
          lastSeen: Number(entry.lastSeen) || 0, login: entry.login && typeof entry.login === "object" ? {
            startedAt: Number(entry.login.startedAt) || 0, joined: entry.login.joined === true,
            pending: entry.login.pending === true, tipped: entry.login.tipped === true, unseen: entry.login.unseen === true, attempts: Number(entry.login.attempts) || 0
          } : null
        };
      }
      state = { settings: normalizeNoticeSettings(saved.settings), primedAt: Number(saved.primedAt) || 0, accounts };
    } catch {
      // Not overwritten, and nothing is sent: an unreadable list could whisper everyone again.
      broken = true;
    }
  }

  function persist() {
    const keep = Object.entries(state.accounts).sort((a, b) => b[1].lastSeen - a[1].lastSeen).slice(0, MAX_ACCOUNTS);
    state.accounts = Object.fromEntries(keep);
    writeJsonAtomic(file, { version: 1, ...state }, 0o600, { pretty: false });
    chmodSync(file, 0o600);
  }

  const view = () => ({ settings: { ...state.settings }, defaults: { ...DEFAULTS }, maxTipLength: MAX_TIP_LENGTH,
    canReply: canReply(), optedOut: Object.values(state.accounts).filter((account) => account.optOut).length,
    tipsSent: Object.values(state.accounts).filter((account) => account.tipSent).length });

  function requireState() {
    load();
    if (broken) throw Object.assign(new Error("The voice notice settings could not be read. Check runtime/generated/voice-notices.json."), { statusCode: 500 });
  }

  return {
    read() { requireState(); return view(); },

    // true when a scan has anything to do.
    active() {
      load();
      return !broken && (state.settings.joined !== "off" || state.settings.tipEnabled);
    },

    save(input) {
      requireState();
      const next = normalizeNoticeSettings(input);
      // Turning one on says nothing to players already in game.
      if ((next.tipEnabled && !state.settings.tipEnabled) || (next.joined !== "off" && state.settings.joined === "off")) state.primedAt = now();
      state.settings = next;
      persist();
      return view();
    },

    // Sends the setup tip to everyone once more.
    resetTips() {
      requireState();
      for (const account of Object.values(state.accounts)) account.tipSent = false;
      state.primedAt = now();
      persist();
      return view();
    },

    tipEnabled() { load(); return !broken && state.settings.tipEnabled; },

    clearOptOuts() {
      requireState();
      for (const account of Object.values(state.accounts)) account.optOut = false;
      state.primedAt = now();
      persist();
      return view();
    },

    // A player's "voice off" or "voice on". Confirmed only when it changes something, so repeating it
    // can't make the server whisper.
    async setOptOut(flsId, optOut, row) {
      load();
      if (broken) return false;
      const account = state.accounts[flsId] ||= newAccount();
      if (account.optOut === optOut) return false;
      account.optOut = optOut;
      account.lastSeen ||= now();
      persist();
      const target = row && whisperTarget(row);
      if (target) {
        try {
          await whisper(target, optOut ? OPTED_OUT_MESSAGE : OPTED_IN_MESSAGE);
        } catch (error) {
          log.error(`Voice opt-out confirmation failed: ${redact(error?.message || "Unexpected error.")}`);
        }
      }
      return true;
    },

    // players: listAllPlayers rows. voiceIds: FLS ID -> voice IDs. sessions: parseVoiceSessions.
    // reliable: the relay has been up and open long enough that "not joined" means something.
    async scan({ players = [], voiceIds, sessions, reliable = false, range }) {
      load();
      if (broken || !sessions || !voiceIds) return { sent: 0, failed: 0 };
      const at = now();
      let sent = 0, failed = 0;
      for (const row of players) {
        const target = whisperTarget(row);
        if (!target || String(row.actual_online_status || row.online_status || "").toLowerCase() !== "online") continue;
        const account = state.accounts[target.key] ||= newAccount();
        if (!account.login || at - account.lastSeen >= SAME_LOGIN_MS) {
          if (account.login?.unseen) account.missed = true;
          const session = Date.parse(String(row.login_session || "").replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"));
          account.login = { startedAt: Number.isFinite(session) ? Math.min(session, at) : at, joined: false, pending: false, tipped: false, unseen: false, attempts: 0 };
        }
        account.lastSeen = at;
        const login = account.login;
        const states = (voiceIds.get(target.key) || []).map((id) => sessions.get(String(id)));
        const joined = states.includes("joined");
        const age = at - login.startedAt;
        const primed = login.startedAt < state.primedAt;
        if (joined && !login.joined) {
          login.joined = true;
          login.unseen = false;
          const { joined: mode } = state.settings;
          login.pending = !primed && (mode === "every" || (mode === "first" && (!account.joinedEver || account.missed)));
          account.joinedEver = true;
          account.missed = false;
        }
        const tipDue = !login.joined && !joined && !states.includes("refused") && reliable && age >= TIP_AFTER_MS;
        if (tipDue && account.joinedEver) login.unseen = true;
        if (age < MIN_WHISPER_SESSION_AGE_MS || login.attempts >= MAX_ATTEMPTS) continue;
        // Without a working way to stop it, the tip is sent once, ever.
        const reply = canReply();
        const tip = tipDue && state.settings.tipEnabled && !account.optOut && !primed
          && (reply ? !login.tipped : !account.tipSent);
        // Told only while still connected, so it's true when it's read.
        const notice = login.pending && joined && state.settings.joined !== "off";
        if (!tip && !notice) continue;
        try {
          const outcome = await whisper(target, notice
            ? joinedMessage({ range, block: blockFor({ fls_id: target.flsId }) })
            : renderTip(state.settings, { playerName: target.characterName, range, canReply: reply }));
          if (outcome !== "sent") continue; // not ready yet: tried again next scan
          sent += 1;
          if (notice) login.pending = false;
          else { account.tipSent = true; login.tipped = true; }
        } catch (error) {
          failed += 1;
          login.attempts += 1;
          log.error(`Voice notice failed: ${redact(error?.message || "Unexpected error.")}`);
        }
      }
      persist();
      return { sent, failed };
    }
  };
}
