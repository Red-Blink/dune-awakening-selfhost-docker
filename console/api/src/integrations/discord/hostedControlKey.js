// The control key: what this console signs its control requests to the hosted
// bot service with (hostedControlClient.js). The console mints one for each
// registration and sends it once, inside that registration.
//
// Two files under runtime/secrets, both mode 0600. They are the only copies: a
// key is never in .env, in process.env, in an answer to the browser or in a log.
//
//   ...-control-key.json          the key of the current connection
//   ...-control-key-pending.json  keys that were sent, but whose registration is
//                                 not known to be in force
//
// A key becomes current together with the connection it was sent for. With an
// auto-invite that is when the owner has confirmed; until then the service still
// accepts the old key. After an answer that got lost the service may hold either,
// so a pending key is kept until its attempt is known to have failed or the
// connection ends.
//
// With each key goes what a signed request needs or its validity depends on: the
// console URL exactly as registered, and a hash of the adapter token that was
// registered with it.
//
// The functions that write are called by adapterSettings.js, inside its queue.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { chmodSync, chownSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { readHostedConnection, tokenHash } from "./hostedConnection.js";
import { readDiscordBotApiToken } from "./routes.js";
import { hostedControlConfigured, isProtectedUrl, newControlKey, parseControlKey } from "./hostedControlClient.js";

const ACTIVE_FILE = "runtime/secrets/discord-hosted-bot-control-key.json";
const PENDING_FILE = "runtime/secrets/discord-hosted-bot-control-key-pending.json";
const FILE_VERSION = 1;
const MAX_PENDING = 4;
const MAX_SETTLED = 4;

const pathOf = (config, file) => resolve(config.repoRoot, file);
export const connectedGuildId = (config) => readHostedConnection(readDiscordBotApiToken(config)).guildId;

function warn(action, file, error) {
  console.warn(`[discord] WARNING: ${file} could not be ${action} (${error.code || "invalid content"}).`);
}

function readFile(config, file) {
  try {
    const value = JSON.parse(readFileSync(pathOf(config, file), "utf8"));
    if (value?.version === FILE_VERSION) return value;
    warn("read", file, {});
  } catch (error) {
    if (error.code !== "ENOENT") warn("read", file, error);
  }
  return null;
}

// Written beside the file and renamed over it, so a failure keeps the old one.
function writeFile(config, file, value) {
  const path = pathOf(config, file);
  mkdirSync(dirname(path), { recursive: true });
  const staged = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(staged, `${JSON.stringify({ version: FILE_VERSION, ...value })}\n`, { mode: 0o600, flag: "wx" });
    chmodSync(staged, 0o600);
    // Keep the existing file's owner: a rename would otherwise change it.
    try { const current = statSync(path); chownSync(staged, current.uid, current.gid); } catch {}
    renameSync(staged, path);
  } finally {
    rmSync(staged, { force: true });
  }
}

function removeFile(config, file) {
  try {
    rmSync(pathOf(config, file), { force: true });
  } catch (error) {
    warn("deleted", file, error);
  }
}

function readActive(config) {
  const active = readFile(config, ACTIVE_FILE);
  return active && parseControlKey(active.key) && Array.isArray(active.settled) ? active : null;
}

// The active key, if it belongs to the connection as it is now. Another adapter
// token means that the server was registered again without this key, for example by
// an older release that does not know this file.
function currentActive(config) {
  const active = readActive(config);
  return active && active.guildId === connectedGuildId(config) && active.tokenHash === tokenHash(readDiscordBotApiToken(config)) ? active : null;
}

function readPending(config) {
  const entries = readFile(config, PENDING_FILE)?.entries;
  return Array.isArray(entries) ? entries.filter((entry) => typeof entry?.ref === "string" && parseControlKey(entry.key)) : [];
}

function writePending(config, entries) {
  if (entries.length) writeFile(config, PENDING_FILE, { entries: entries.slice(-MAX_PENDING) });
  else removeFile(config, PENDING_FILE);
}

// For changes whose failure must not stop the caller: at worst a key is listed
// that is no longer needed, or one is not found later, which reads as "register
// again".
function replacePending(config, entries) {
  try {
    writePending(config, entries);
  } catch (error) {
    warn("written", PENDING_FILE, error);
  }
}

// Names the attempt a pending key belongs to, first by the auto-invite's state,
// then by its confirmation id. Hashed, so that the file does not hold those too.
export function controlKeyRef(kind, value) {
  return createHash("sha256").update(`${kind}\n${value}`).digest("hex");
}

// Mints and saves the key for one registration, which goes to `registerUrl`. null
// while the feature is off, or when that address would carry the key in the clear:
// the registration is then sent without a key. Throws when it cannot be saved.
// guildId is the server it is for, when that is known already.
export function mintControlKey(config, { registerUrl, consoleUrl, adapterToken, guildId }) {
  if (!hostedControlConfigured(config) || !isProtectedUrl(registerUrl)) return null;
  const pending = readPending(config);
  const newest = Math.max(0, readActive(config)?.seq || 0, ...pending.map(({ seq }) => seq || 0));
  const minted = { ref: randomBytes(16).toString("hex"), seq: newest + 1, key: newControlKey(), consoleUrl, tokenHash: tokenHash(adapterToken), ...(guildId ? { guildId } : {}) };
  writePending(config, [...pending, minted]);
  return { ref: minted.ref, key: minted.key };
}

// The auto-invite goes on under another name. With its confirmation id the console can still
// ask what became of it after it has ended here; that id gives no access to anything.
// What is known about it then (inviteOutcome in hostedUnregister.js reads it):
//   heardAt   when it was last known to wait for the owner: when the console got the
//             confirmation id, then each time that the service says so; 0: not known
//   openedAt  when the console got the confirmation id
//   newerAt   when a newer invite was opened, which may have replaced this one
//   goneAt    when the service first said "not found" after heardAt
export function renamePendingControlKey(config, from, to, confirmationId, at) {
  const entries = readPending(config);
  if (entries.some(({ ref }) => ref === from)) replacePending(config, entries.map((entry) => (entry.ref === from ? { ...entry, ref: to, invite: true, ...(confirmationId ? { confirmationId, heardAt: at, openedAt: at } : {}) } : entry)));
}

// A newer invite has returned: the service may have replaced these.
export function notePendingNewer(config, at) {
  const entries = readPending(config);
  if (entries.some(({ confirmationId }) => confirmationId)) replacePending(config, entries.map((entry) => (entry.confirmationId ? { ...entry, newerAt: at } : entry)));
}

// The fields above, of an entry of either file.
export const inviteOf = ({ confirmationId, heardAt = 0, openedAt, newerAt, goneAt }) => (confirmationId ? { confirmationId, heardAt, openedAt, newerAt, goneAt } : {});

// The invites that went out with the token in force and wait for the owner.
export function pendingInvites(config) {
  const current = tokenHash(readDiscordBotApiToken(config));
  return readPending(config).filter((entry) => entry.confirmationId && entry.tokenHash === current).map(({ ref, ...entry }) => ({ ref, ...inviteOf(entry) }));
}

export function notePendingInvite(config, ref, known) {
  replacePending(config, readPending(config).map((entry) => (entry.ref === ref ? { ...entry, ...known } : entry)));
}

// The hash of the token that the attempt sent, or null when it carried no key.
export function pendingTokenHash(config, ref) {
  return readPending(config).find((entry) => entry.ref === ref)?.tokenHash || null;
}

// The service did not take this key, or its attempt ended.
export function dropPendingControlKey(config, dropped) {
  const entries = readPending(config);
  if (entries.some(({ ref }) => ref === dropped)) replacePending(config, entries.filter(({ ref }) => ref !== dropped));
}

// Whether this registration was recorded before, for the server that is connected or for an
// earlier one.
export const controlKeySettled = (config, ref) => connectedGuildId(config) !== "" && readActive(config)?.settled.includes(ref) === true;

// A connection was recorded. `ref` names the key that its registration carried.
// Without one, the key of an earlier registration is no longer valid either.
// Returns "stored", "kept" (this registration was settled before: the page polls
// again), "none" or "not_stored"; a failure never undoes the connection, which is
// real.
//
// Registrations can overlap, and the service keeps the one it saved last, which
// need not be the one answered last. So the other pending keys stay, and so does
// the active one when it is newer than the key that replaces it.
export function settleControlKey(config, guildId, ref) {
  const active = readActive(config);
  if (ref && active?.settled.includes(ref) && active.guildId === guildId) return "kept";
  const pending = readPending(config);
  const accepted = ref ? pending.find((entry) => entry.ref === ref) : undefined;
  if (accepted) {
    const { ref: _ref, confirmationId: _confirmationId, invite: _invite, heardAt: _heardAt, openedAt: _openedAt, newerAt: _newerAt, goneAt: _goneAt, ...kept } = accepted;
    const settled = [...(active?.settled || []), ref].slice(-MAX_SETTLED);
    const others = pending.filter((entry) => entry !== accepted);
    if (active?.guildId === guildId && active.seq > accepted.seq) {
      others.push({ ref: active.settled.at(-1), seq: active.seq, key: active.key, consoleUrl: active.consoleUrl, tokenHash: active.tokenHash });
    }
    try {
      writeFile(config, ACTIVE_FILE, { ...kept, guildId, settled });
    } catch (error) {
      warn("written", ACTIVE_FILE, error); // the key stays pending
      removeFile(config, ACTIVE_FILE);
      return "not_stored";
    }
    replacePending(config, others);
    return "stored";
  }
  removeFile(config, ACTIVE_FILE);
  return "none";
}

// The service may hold this key, from an earlier invite, instead of the connection's own.
// It is tried after that one. Throws when it cannot be saved.
export function addKeyOfConnection(config, guildId, { key, consoleUrl }) {
  writePending(config, [...readPending(config), { ref: randomBytes(16).toString("hex"), seq: 0, key, consoleUrl, tokenHash: "", guildId }]);
}

export function dropPendingKeys(config, keys) {
  const dropped = new Set(keys.map(({ key }) => key));
  if (dropped.size) replacePending(config, readPending(config).filter(({ key }) => !dropped.has(key)));
}

export function clearControlKeys(config, { keepPending = false } = {}) {
  removeFile(config, ACTIVE_FILE);
  if (!keepPending) removeFile(config, PENDING_FILE);
}

const fingerprint = (key) => createHmac("sha256", key).update("fingerprint").digest("hex").slice(0, 12);

// Every key this console has, for ending what it was sent for: those that can belong to
// the registration of `guildId`, in the order to try them, and those of other attempts.
export function controlKeysToEnd(config, guildId) {
  const active = readActive(config);
  const current = active !== null && active.tokenHash === tokenHash(readDiscordBotApiToken(config));
  const entry = ({ ref, key, consoleUrl, guildId: target, invite, ...rest }) => ({
    key, consoleUrl, fingerprint: fingerprint(key), ...(target ? { guildId: target } : {}), ...(invite ? { ref } : {}), ...inviteOf(rest)
  });
  const pending = readPending(config).reverse();
  const mine = guildId ? pending.filter((item) => (item.guildId ? item.guildId === guildId : !item.invite)).map(entry) : [];
  const own = active && active.guildId === guildId ? [entry(active)] : [];
  // Left out: a key whose request to start an invite was not answered. Nobody can open it.
  const others = pending.filter((item) => (item.guildId ? item.guildId !== guildId : item.invite)).map(entry);
  return { connection: current ? [...own, ...mine] : [...mine, ...own], others };
}

// The keys to sign with, in the order to try them: the connection's own ("active"),
// then "pending" ones, newest first. Last a "stale" one: the connection's, but the
// adapter token has changed since, so the service may no longer take it. Each comes with the console URL to send with it.
// tokenCurrent: the registration it went out with carried the adapter token that is
// in force now. Only the fingerprint may be logged or audited.
export function readHostedControlKeys(config) {
  const active = readActive(config);
  const connection = active && active.guildId === connectedGuildId(config) ? [active] : [];
  const current = currentActive(config) !== null;
  const currentToken = tokenHash(readDiscordBotApiToken(config));
  const describe = (state) => ({ key, consoleUrl, tokenHash: sentWith }) => ({ key, consoleUrl, state, tokenCurrent: sentWith === currentToken, fingerprint: fingerprint(key) });
  const pending = readPending(config).reverse().map(describe("pending"));
  return current ? [...connection.map(describe("active")), ...pending] : [...pending, ...connection.map(describe("stale"))];
}

// "off"             the control address is not configured
// "not_connected"   no hosted connection is recorded
// "registered"      this connection was made with a control key
// "register_again"  it was made without one (before control keys existed, or with
//                   an older service), the adapter token has changed since, or the
//                   key is lost
export function hostedControlKeyStatus(config) {
  if (!hostedControlConfigured(config)) return "off";
  if (!connectedGuildId(config)) return "not_connected";
  return currentActive(config) ? "registered" : "register_again";
}
