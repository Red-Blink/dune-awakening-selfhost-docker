// GM activity (adapted from drkshrk's dune2 build): what allow-listed players
// ran and have switched on. The FLS GM gate (patches/fls-gm-gate) appends one
// JSON object per event to fls-gm-activity.jsonl in each map's Saved/Logs folder
// (runtime/game/<map>/Saved/Logs; the game process owns Logs), with
// the player's server-side FLS id, so nothing here trusts the client and the
// lines survive a container being recreated.
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

const GAME_DIR = "runtime/game";
const ACTIVITY_FILE = "fls-gm-activity.jsonl";
const GATE_FILE = "runtime/container/libdune_fls_gm_gate.so";
const MAX_EVENTS = 5000;
const EVENT_TYPES = new Set(["exec", "switch", "god", "granted", "denied", "revoked", "suppressed"]);

// Commands whose state the page infers from the command itself ("as last set").
// on/off take the first argument (0/false = off); a toggle flips; fly and ghost
// are movement modes that Walk ends.
const SWITCH_COMMANDS = {
  demigod: "demigod",
  ignoreme: "invisibleToNpcs",
  infinitedurability: "infiniteDurability",
  setnobuildingcostscheat: "freeBuilding",
  setselfcooldownscostcharges: "noCooldowns",
};
const INVERTED_SWITCHES = {
  enabledehydration: "noThirst",
  inventoryenablerestrictions: "noInventoryLimits",
};
const TOGGLE_COMMANDS = { god: "god" };
const MOVEMENT_COMMANDS = { fly: "fly", ghost: "ghost" };

export function gateInstalled(repoRoot) {
  return existsSync(join(repoRoot, GATE_FILE));
}

const text = (value, max = 160) => String(value ?? "").slice(0, max);
const flsOf = (value) => (typeof value === "string" && /^[0-9A-F?]{1,64}$/i.test(value) ? value.toUpperCase() : null);

// Turns one parsed line into an event the page uses, or null.
export function normalizeEvent(row, map) {
  if (!row || typeof row !== "object" || !EVENT_TYPES.has(row.type) || Number.isNaN(Date.parse(row.at))) return null;
  const event = { at: String(row.at), map, type: row.type, fls: flsOf(row.fls) };
  if (row.type === "exec") {
    return {
      ...event,
      allowed: row.allowed === true,
      priv: Number.isInteger(row.priv) ? row.priv : 0,
      cheats: Array.isArray(row.cheats) ? row.cheats.filter(Number.isInteger) : [],
      command: text(row.command),
    };
  }
  if (row.type === "switch") {
    return { ...event, mode: Number(row.mode) || 0, clear: Number.isInteger(row.clear) ? row.clear : -1, value: row.value === true };
  }
  // God read back from the server by the gate: on (cannot be damaged) before and after the command.
  if (row.type === "god") return { ...event, before: row.before === true, after: row.after === true };
  if (row.type === "granted") return { ...event, priv: Number.isInteger(row.priv) ? row.priv : 0 };
  if (row.type === "suppressed") return { ...event, count: Number(row.count) || 0 };
  return event;
}

// Parsed rows per file. A file that only grew is read from where the last read
// stopped; a new file (another inode, as after a rotation) or one that shrank
// is read again from the start.
const fileCache = new Map();

function readFrom(file, offset, size) {
  const length = size - offset;
  if (length <= 0) return "";
  const buffer = Buffer.alloc(length);
  const fd = openSync(file, "r");
  try {
    readSync(fd, buffer, 0, length, offset);
  } finally {
    closeSync(fd);
  }
  return buffer.toString("utf8");
}

function readActivityFile(file, map) {
  let stats;
  try { stats = statSync(file); } catch { fileCache.delete(file); return []; }
  let entry = fileCache.get(file);
  if (!entry || entry.ino !== stats.ino || stats.size < entry.offset) {
    entry = { ino: stats.ino, offset: 0, events: [] };
    fileCache.set(file, entry);
  }
  if (stats.size === entry.offset) return entry.events;
  const chunk = readFrom(file, entry.offset, stats.size);
  // Only whole lines: a line the gate is still writing is read next time.
  const end = chunk.lastIndexOf("\n");
  if (end < 0) return entry.events;
  for (const line of chunk.slice(0, end).split("\n")) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const event = normalizeEvent(row, map);
    if (event) entry.events.push(event);
  }
  entry.offset += Buffer.byteLength(chunk.slice(0, end + 1), "utf8");
  if (entry.events.length > MAX_EVENTS) entry.events.splice(0, entry.events.length - MAX_EVENTS);
  return entry.events;
}

// All maps' events, oldest first (the newest MAX_EVENTS).
export function collectGmActivity(repoRoot) {
  const gameDir = join(repoRoot, GAME_DIR);
  let maps = [];
  try { maps = readdirSync(gameDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name); } catch {}
  const events = [];
  for (const map of maps) {
    const saved = join(gameDir, map, "Saved", "Logs");
    for (const name of [`${ACTIVITY_FILE}.2`, `${ACTIVITY_FILE}.1`, ACTIVITY_FILE]) events.push(...readActivityFile(join(saved, name), map));
  }
  events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return events.slice(-MAX_EVENTS);
}

function applyCommand(state, event) {
  const [word = "", arg = ""] = event.command.trim().split(/\s+/);
  const key = word.toLowerCase();
  const on = !/^(0|false|off)$/i.test(arg);
  if (SWITCH_COMMANDS[key]) state[SWITCH_COMMANDS[key]] = arg ? on : true;
  else if (INVERTED_SWITCHES[key] && arg) state[INVERTED_SWITCHES[key]] = !on;
  else if (TOGGLE_COMMANDS[key]) state[TOGGLE_COMMANDS[key]] = !state[TOGGLE_COMMANDS[key]];
  else if (MOVEMENT_COMMANDS[key]) {
    state.fly = key === "fly";
    state.ghost = key === "ghost";
  } else if (key === "walk") {
    state.fly = false;
    state.ghost = false;
  } else if (key === "togglespeedhax" && arg) {
    state.speedBoost = Number(arg) !== 1;
  }
}

function endGm(player, at) {
  Object.assign(player, { elevated: false, endedAt: at, live: null, lastSet: {}, godRead: null });
}

// Per player, the state since their latest GM grant. "live" comes from the
// server's own cheat array, read at the player's last command; "lastSet" is
// inferred from the commands since the grant and can miss resets the game
// makes by itself (death, travel). A revoke or a refused command ends it.
export function deriveActivity(events) {
  const players = new Map();
  for (const event of events) {
    if (!event.fls || event.fls === "?") continue;
    if (event.type === "granted") {
      players.set(event.fls, {
        fls: event.fls, map: event.map, grantedAt: event.at, elevated: true,
        live: null, lastSet: {}, lastCommandAt: null, godRead: null,
      });
      continue;
    }
    const player = players.get(event.fls);
    if (!player) continue;
    if (event.type === "revoked") {
      endGm(player, event.at);
    } else if (event.type === "exec" && event.map === player.map) {
      player.lastCommandAt = event.at;
      if (!event.allowed || event.priv === 0) {
        endGm(player, event.at);
        continue;
      }
      player.elevated = true;
      player.live = { checkedAt: event.at, cheats: [...event.cheats] };
      applyCommand(player.lastSet, event);
    } else if (event.type === "god" && event.map === player.map && player.elevated) {
      // Read from the server, so it replaces the state inferred from the command.
      player.lastSet.god = event.after;
      player.godRead = { checkedAt: event.at, on: event.after };
    } else if (event.type === "switch" && event.map === player.map && player.live && event.mode) {
      // The gate reports which mode it set and which one it cleared with it.
      const cheats = new Set(player.live.cheats);
      if (event.value) cheats.add(event.mode); else cheats.delete(event.mode);
      if (event.value && event.clear >= 0) cheats.delete(event.clear);
      player.live = { checkedAt: event.at, cheats: [...cheats].sort((a, b) => a - b) };
    }
  }
  return [...players.values()].map((player) => ({
    ...player,
    // God read from the server is shown with the server state, not as inferred.
    lastSet: Object.entries(player.lastSet).filter(([key, on]) => on && !(key === "god" && player.godRead)).map(([key]) => key).sort(),
  }));
}

export function activityResponse(events, { limit = 200 } = {}) {
  const recent = events.filter((event) => event.type !== "switch").slice(-limit).reverse();
  return { players: deriveActivity(events), events: recent };
}
