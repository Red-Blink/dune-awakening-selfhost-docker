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
// so a pending key is kept until its attempt is known to have failed.
//
// The functions that write are called by adapterSettings.js, inside its queue.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { chmodSync, chownSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { MANAGED_ENV_KEYS } from "./managedEnv.js";
import { hostedControlConfigured, isProtectedUrl, newControlKey, parseControlKey } from "./hostedControlClient.js";

const ACTIVE_FILE = "runtime/secrets/discord-hosted-bot-control-key.json";
const PENDING_FILE = "runtime/secrets/discord-hosted-bot-control-key-pending.json";
const FILE_VERSION = 1;
const MAX_PENDING = 4;

const pathOf = (config, file) => resolve(config.repoRoot, file);
const connectedGuildId = () => process.env[MANAGED_ENV_KEYS.hostedBotConnectedGuildId] || "";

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
  return active && parseControlKey(active.key) ? active : null;
}

function readPending(config) {
  const entries = readFile(config, PENDING_FILE)?.entries;
  return Array.isArray(entries) ? entries.filter((entry) => typeof entry?.ref === "string" && parseControlKey(entry.key)) : [];
}

function writePending(config, entries) {
  if (entries.length) writeFile(config, PENDING_FILE, { entries: entries.slice(-MAX_PENDING) });
  else removeFile(config, PENDING_FILE);
}

// Names the attempt a pending key belongs to, first by the auto-invite's state,
// then by its confirmation id. Hashed, so that the file does not hold those too.
export function controlKeyRef(kind, value) {
  return createHash("sha256").update(`${kind}\n${value}`).digest("hex");
}

// Mints and saves the key for one registration, which goes to `registerUrl`. null
// while the feature is off, or when that address would carry the key in the clear:
// the registration is then sent without a key. Throws when it cannot be saved.
export function mintControlKey(config, registerUrl) {
  if (!hostedControlConfigured(config) || !isProtectedUrl(registerUrl)) return null;
  const minted = { ref: randomBytes(16).toString("hex"), key: newControlKey() };
  writePending(config, [...readPending(config), minted]);
  return minted;
}

// The attempt goes on under another name. A failed write only means that this
// key will not be found later, which reads as "register again".
export function renamePendingControlKey(config, from, to) {
  const entries = readPending(config);
  if (!entries.some(({ ref }) => ref === from)) return;
  try {
    writePending(config, entries.map((entry) => (entry.ref === from ? { ...entry, ref: to } : entry)));
  } catch (error) {
    warn("written", PENDING_FILE, error);
  }
}

// The service did not take this key, or its attempt ended.
export function dropPendingControlKey(config, dropped) {
  const entries = readPending(config);
  if (!entries.some(({ ref }) => ref === dropped)) return;
  try {
    writePending(config, entries.filter(({ ref }) => ref !== dropped));
  } catch (error) {
    warn("written", PENDING_FILE, error);
  }
}

// A connection was recorded. `ref` names the key that its registration carried.
// Without one, the key of an earlier registration is no longer valid either.
// Returns "stored", "kept" (this connection's key was stored before), "none" or
// "not_stored"; a failure never undoes the connection, which is real.
export function settleControlKey(config, guildId, ref) {
  const active = readActive(config);
  if (ref && active?.ref === ref && active.guildId === guildId) return "kept";
  const accepted = ref ? readPending(config).find((entry) => entry.ref === ref) : undefined;
  if (accepted) {
    try {
      writeFile(config, ACTIVE_FILE, { key: accepted.key, guildId, ref });
      removeFile(config, PENDING_FILE);
      return "stored";
    } catch (error) {
      warn("written", ACTIVE_FILE, error); // the key stays pending
    }
  }
  removeFile(config, ACTIVE_FILE);
  return accepted ? "not_stored" : "none";
}

export function clearControlKeys(config) {
  removeFile(config, ACTIVE_FILE);
  removeFile(config, PENDING_FILE);
}

const fingerprint = (key) => createHmac("sha256", key).update("fingerprint").digest("hex").slice(0, 12);

// The keys to sign with, in the order to try them: the connection's own, then
// pending ones, newest first. Only the fingerprint may be logged or audited.
export function readHostedControlKeys(config) {
  const active = readActive(config);
  const current = active && active.guildId === connectedGuildId() ? [{ key: active.key, state: "active" }] : [];
  const pending = readPending(config).reverse().map(({ key }) => ({ key, state: "pending" }));
  return [...current, ...pending].map((entry) => ({ ...entry, fingerprint: fingerprint(entry.key) }));
}

// "off"             the control address is not configured
// "not_connected"   no hosted connection is recorded
// "registered"      this connection was made with a control key
// "register_again"  it was made without one (before control keys existed, or with
//                   an older service), or the key is lost
export function hostedControlKeyStatus(config) {
  if (!hostedControlConfigured(config)) return "off";
  const guildId = connectedGuildId();
  if (!guildId) return "not_connected";
  return readActive(config)?.guildId === guildId ? "registered" : "register_again";
}
