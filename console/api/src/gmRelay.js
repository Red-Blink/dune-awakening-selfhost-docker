// GM Ingame Console -- command relay (console -> player's client mod).
//
// The console queues a safelisted GM command for one authorized player (or for
// every authorized player). The player's own client mod (DuneGmRelay.dll +
// DuneDevModMenu main.lua) polls /api/gm-relay/poll with a per-player token,
// runs the command through the same ServerExecRPC path the in-game GM overlay
// uses, and reports the outcome to /api/gm-relay/ack.
//
// Why through the client: the game's GM cheats (God, Demigod, Fly, ...) act on
// the player who issues them. The server-side FLS gate only lets whitelisted,
// F8-elevated players issue them. So a relayed command can only ever reach a
// player who is on the GM allow-list, runs the client mod and is online.
//
// Only command KEYS, an on/off action and typed parameter values cross the
// admin API; gmRelayCatalog.js validates them and builds the console commands
// the client receives.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getRelayCatalog, resolveRelayCommand } from "./gmRelayCatalog.js";
import { writeJsonAtomic } from "./jsonStore.js";

export { getRelayCatalog, publicCatalog, resolveRelayCommand } from "./gmRelayCatalog.js";

export const GM_RELAY_TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 100;
const QUEUE_FILE = "runtime/generated/gm-relay-queue.json";
// A new file on purpose: earlier packages shipped the old token file's value,
// so it must never become the HMAC key.
const SECRET_FILE = "runtime/secrets/gm-relay-secret.txt";
const WHITELIST_FILE = "runtime/container/fls-gm-whitelist.txt";

export function normalizeFls(value) {
  const fls = String(value || "").trim().toUpperCase();
  return /^[0-9A-F]{16}$/.test(fls) ? fls : null;
}

export function readWhitelist(repoRoot) {
  try {
    const text = readFileSync(join(repoRoot, WHITELIST_FILE), "utf8");
    return new Set(text.split(/\r?\n/).map(normalizeFls).filter(Boolean));
  } catch {
    return new Set();
  }
}

// --- token ------------------------------------------------------------------
// The server keeps one random secret that never leaves it. Each downloaded
// client package carries a token bound to ONE player: "<FLS>.<HMAC(secret, FLS)>".
// The relay takes the player's identity from that token, never from what the
// client claims, so a package cannot pick up or acknowledge another player's
// commands. Deleting the secret file invalidates every package at once.
function relaySecret(repoRoot) {
  const file = join(repoRoot, SECRET_FILE);
  try {
    const existing = readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(existing)) return existing;
  } catch { /* create below */ }
  const secret = randomBytes(32).toString("hex");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${secret}\n`, { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* best effort */ }
  return secret;
}

function playerMac(repoRoot, fls) {
  return createHmac("sha256", relaySecret(repoRoot)).update(`gm-relay:${fls}`).digest("hex");
}

export function playerRelayToken(repoRoot, fls) {
  const id = normalizeFls(fls);
  if (!id) throw new Error("A valid FLS ID is required.");
  return `${id}.${playerMac(repoRoot, id)}`;
}

// Returns the FLS id a relay token was issued for, or null.
export function relayFlsFromToken(repoRoot, provided) {
  const match = /^([0-9A-Fa-f]{16})\.([0-9a-f]{64})$/.exec(String(provided || "").trim());
  if (!match) return null;
  const fls = match[1].toUpperCase();
  const expected = Buffer.from(playerMac(repoRoot, fls));
  const given = Buffer.from(match[2]);
  return given.length === expected.length && timingSafeEqual(given, expected) ? fls : null;
}

// The console URL a downloaded client package must call: the address the
// package was downloaded from. Behind the stack's own TLS front (a proxy on
// this host) the forwarded protocol and host are used; their headers are only
// trusted from a loopback peer. Returns null when no usable host is known.
const HOST_RE = /^(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;
export function relayUrlFromRequest({ host, encrypted = false, forwardedProto = "", forwardedHost = "", remoteAddress = "" } = {}) {
  const fromLocalProxy = /^(127\.|::1$|::ffff:127\.)/.test(String(remoteAddress || ""));
  const first = (value) => String(value || "").split(",")[0].trim();
  let scheme = encrypted ? "https" : "http";
  let chosenHost = String(host || "").trim();
  if (fromLocalProxy) {
    const proto = first(forwardedProto).toLowerCase();
    if (proto === "https" || proto === "http") scheme = proto;
    if (first(forwardedHost)) chosenHost = first(forwardedHost);
  }
  if (!HOST_RE.test(chosenHost)) return null;
  const bareHost = chosenHost.replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  if (bareHost === "localhost" || bareHost.startsWith("127.") || bareHost === "::1" || bareHost === "0.0.0.0") return null;
  return `${scheme}://${chosenHost}`;
}

export function clientIni(url, token) {
  return `; DuneGmRelay -- generated by the Dune Docker Console. Do not share.\nurl=${url}\ntoken=${token}\ninterval_ms=2000\n`;
}

// --- queue ------------------------------------------------------------------
function readQueue(repoRoot) {
  try {
    const parsed = JSON.parse(readFileSync(join(repoRoot, QUEUE_FILE), "utf8"));
    return Array.isArray(parsed?.entries) ? parsed.entries : [];
  } catch {
    return [];
  }
}

function writeQueue(repoRoot, entries) {
  const file = join(repoRoot, QUEUE_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeJsonAtomic(file, { entries: entries.slice(-MAX_ENTRIES) }, 0o600, { pretty: false });
}

function isOpen(entry, now) {
  return now < entry.expiresAt;
}

export function enqueueRelay(repoRoot, { target, key, action, params }, now = Date.now()) {
  const resolved = resolveRelayCommand(getRelayCatalog(repoRoot), key, action, params);
  const whitelist = readWhitelist(repoRoot);
  let normalizedTarget;
  if (String(target || "").trim() === "*") {
    normalizedTarget = "*";
    if (whitelist.size === 0) throw new Error("No players are on the GM allow-list yet.");
  } else {
    normalizedTarget = normalizeFls(target);
    if (!normalizedTarget) throw new Error("Target must be a 16-character FLS id or '*'.");
    if (!whitelist.has(normalizedTarget)) {
      throw new Error("This player is not on the GM allow-list. Relayed commands run through the player's own client mod, which the server only allows for authorized players.");
    }
  }
  const entry = {
    id: randomBytes(6).toString("hex"),
    target: normalizedTarget,
    key: resolved.command.key,
    label: resolved.summary ? `${resolved.command.label} (${resolved.summary})` : resolved.command.label,
    kind: resolved.command.kind,
    action: resolved.action,
    commands: resolved.lines,
    createdAt: now,
    expiresAt: now + GM_RELAY_TTL_MS,
    deliveries: {},
  };
  const entries = readQueue(repoRoot).filter((existing) => now - existing.createdAt < 60 * 60 * 1000);
  entries.push(entry);
  writeQueue(repoRoot, entries);
  return publicEntry(entry, now);
}

// Commands the console runs itself instead of relaying them (see the catalog's
// serverTask). Returns null for every other command. Vehicle spawns go through
// the console's own spawner so the vehicle is owned by the player.
export function serverTaskFor(repoRoot, { target, key, action, params }) {
  const catalog = getRelayCatalog(repoRoot);
  const command = catalog.byKey.get(String(key || ""));
  if (!command || !command.serverTask) return null;
  const resolved = resolveRelayCommand(catalog, key, action, params);
  const fls = normalizeFls(target);
  if (!fls) throw new Error("Vehicles are spawned for one player: pick a player, not everyone.");
  if (!readWhitelist(repoRoot).has(fls)) throw new Error("This player is not on the GM allow-list.");
  if (command.serverTask === "spawnVehicle") {
    const [vehicleId, template] = resolved.lines[0].replace(/^SpawnVehicle\s+/, "").split(/\s+/);
    return { operation: "adminSpawnVehicle", payload: { playerId: fls, vehicleId, template, offset: 1000 }, label: `${command.label} (${resolved.summary})` };
  }
  throw new Error(`Unsupported server task ${command.serverTask}.`);
}

// Called by a client: hand out every open command for this FLS that it has not
// received yet, and record the delivery.
export function pollRelay(repoRoot, fls, now = Date.now()) {
  const id = normalizeFls(fls);
  if (!id || !readWhitelist(repoRoot).has(id)) return [];
  const entries = readQueue(repoRoot);
  const out = [];
  for (const entry of entries) {
    if (!isOpen(entry, now)) continue;
    if (entry.target !== "*" && entry.target !== id) continue;
    if (entry.deliveries[id]) continue;
    entry.deliveries[id] = { status: "delivered", at: now, message: "" };
    for (const line of entry.commands || []) if (line) out.push({ id: entry.id, command: line });
  }
  if (out.length) writeQueue(repoRoot, entries);
  return out;
}

const ACK_STATUSES = new Set(["executed", "denied", "failed"]);

export function ackRelay(repoRoot, fls, acks, now = Date.now()) {
  const id = normalizeFls(fls);
  if (!id || !readWhitelist(repoRoot).has(id)) return 0;
  const entries = readQueue(repoRoot);
  let updated = 0;
  for (const ack of acks) {
    const entry = entries.find((candidate) => candidate.id === ack.id);
    if (!entry || !entry.deliveries[id] || !ACK_STATUSES.has(ack.status)) continue;
    entry.deliveries[id] = { status: ack.status, at: now, message: String(ack.message || "").slice(0, 200) };
    updated += 1;
  }
  if (updated) writeQueue(repoRoot, entries);
  return updated;
}

// "id<TAB>status<TAB>message" per line, as sent by DuneGmRelay.dll.
export function parseAckBody(text) {
  return String(text || "").split(/\r?\n/).map((line) => line.split("\t")).filter((parts) => /^[0-9a-f]{12}$/.test(parts[0] || ""))
    .map(([entryId, status, ...message]) => ({ id: entryId, status: String(status || "").trim(), message: message.join(" ").trim() }));
}

function publicEntry(entry, now) {
  return {
    id: entry.id,
    target: entry.target,
    key: entry.key,
    label: entry.label,
    kind: entry.kind || null,
    action: entry.action,
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
    expired: !isOpen(entry, now),
    deliveries: Object.entries(entry.deliveries).map(([fls, delivery]) => ({ fls, ...delivery })),
  };
}

export function recentRelays(repoRoot, limit = 20, now = Date.now()) {
  return readQueue(repoRoot).slice(-limit).reverse().map((entry) => publicEntry(entry, now));
}

// --- tiny fixed-window limiter for the unauthenticated client routes --------
export function createWindowLimiter(maxPerMinute) {
  const hits = new Map();
  return (key, now = Date.now()) => {
    const windowStart = now - 60_000;
    const list = (hits.get(key) || []).filter((at) => at > windowStart);
    if (list.length >= maxPerMinute) {
      hits.set(key, list);
      return false;
    }
    list.push(now);
    hits.set(key, list);
    if (hits.size > 5000) {
      for (const [entryKey, at] of hits) if (!at.length || at[at.length - 1] <= windowStart) hits.delete(entryKey);
      for (const entryKey of hits.keys()) { if (hits.size <= 5000) break; hits.delete(entryKey); }
    }
    return true;
  };
}

// --- connected clients (in memory, for the "relay connected" indicator) -----
// Every authenticated poll is recorded, including clients whose identity is
// not known yet, so the console can tell "no client at all" apart from
// "client running but player not recognised".
const relayClients = new Map();

export function noteRelayClient({ fls, name, ip, via }, now = Date.now()) {
  const cleanName = String(name || "").trim().slice(0, 64);
  const key = fls ? `fls:${fls}` : cleanName ? `name:${cleanName.toLowerCase()}` : `ip:${ip || "unknown"}`;
  relayClients.set(key, { fls: fls || null, name: cleanName || null, via: via || null, at: now });
  if (relayClients.size > 200) {
    for (const [entryKey, entry] of relayClients) if (now - entry.at > 10 * 60 * 1000) relayClients.delete(entryKey);
  }
}

export function listRelayClients(now = Date.now(), maxAgeMs = 10 * 60 * 1000) {
  return [...relayClients.values()].filter((entry) => now - entry.at <= maxAgeMs)
    .map((entry) => ({ ...entry, secondsAgo: Math.round((now - entry.at) / 1000) }));
}
