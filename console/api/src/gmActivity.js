// GM activity (adapted from drkshrk's dune2 build): what allow-listed players
// ran and have switched on, read from
// the FLS GM gate's lines in each map container's log (patches/fls-gm-gate).
// The gate logs every ServerExecRPC command with the player's server-side FLS
// id, so nothing here trusts the client. Map containers are recreated on
// updates and their logs go with them, so parsed events are kept in
// runtime/generated/gm-activity.json.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeJsonAtomic } from "./jsonStore.js";

const STORE_FILE = "runtime/generated/gm-activity.json";
const GATE_FILE = "runtime/container/libdune_fls_gm_gate.so";
const MAX_EVENTS = 5000;
// The first read of a container starts a day back: game server logs are large,
// and `docker logs --since` has to scan them, so a longer window risks the
// read timing out.
const FIRST_READ_WINDOW_MS = 24 * 3600 * 1000;
const MAP_CONTAINER = /^dune-server-[a-z0-9-]+$/i;
const GATE_TAG = "[FLS-GM-Gate] ";

// The gate's own switch commands, by the cheat mode each sets in the
// controller's cheat array.
const GATE_CHEAT_NAMES = {
  3: "SetStaminaConsumption",
  4: "SetPowerConsumption",
  5: "WeaponInfiniteAmmo",
  6: "WeaponInfiniteAmmoReload",
};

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

export function mapLabel(container) {
  return String(container).replace(/^dune-server-/i, "");
}

// Parses one `docker logs --timestamps` line. Returns null for anything that is
// not a gate line the page uses.
export function parseGateLine(line, container) {
  const raw = String(line || "").replace(/\r$/, "");
  const space = raw.indexOf(" ");
  if (space < 0) return null;
  const at = raw.slice(0, space);
  const tagAt = raw.indexOf(GATE_TAG, space);
  if (tagAt < 0 || Number.isNaN(Date.parse(at))) return null;
  const text = raw.slice(tagAt + GATE_TAG.length);
  const base = { at, map: mapLabel(container) };
  let m = text.match(/^EXEC allowed=([01]) FLS=([0-9A-F?]{1,64}) priv=0x([0-9a-f]{2}) cheats=([0-9,]*) cmd=(.*)$/i);
  if (m) {
    return {
      ...base,
      type: "exec",
      allowed: m[1] === "1",
      fls: m[2].toUpperCase(),
      priv: Number.parseInt(m[3], 16),
      cheats: m[4] ? m[4].split(",").filter(Boolean).map(Number) : [],
      command: m[5].slice(0, 160),
    };
  }
  m = text.match(/^SWITCH FLS=([0-9A-F?]{1,64}) name=([A-Za-z]+) value=([01])$/i);
  if (m) return { ...base, type: "switch", fls: m[1].toUpperCase(), name: m[2], value: m[3] === "1" };
  m = text.match(/^GRANTED privileges \(0x([0-9a-f]{2})\) for whitelisted FLS=([0-9A-F]{1,64})$/i);
  if (m) return { ...base, type: "granted", fls: m[2].toUpperCase(), priv: Number.parseInt(m[1], 16) };
  m = text.match(/^DENIED elevation for FLS=([0-9A-F]{1,64})$/i);
  if (m) return { ...base, type: "denied", fls: m[1].toUpperCase() };
  m = text.match(/^REVOKED privileges \(0x[0-9a-f]{2}\) for FLS=([0-9A-F?]{1,64}): /i);
  if (m) return { ...base, type: "revoked", fls: m[1].toUpperCase() };
  m = text.match(/^EXEC-SUPPRESSED (?:FLS=([0-9A-F?]{1,64}) )?count=(\d+)$/i);
  if (m) return { ...base, type: "suppressed", fls: m[1] && m[1] !== "?" ? m[1].toUpperCase() : null, count: Number(m[2]) };
  return null;
}

function eventKey(event) {
  return `${event.map}|${event.at}|${event.type}|${event.fls}|${event.command || event.name || ""}`;
}

export function readStore(repoRoot) {
  try {
    const parsed = JSON.parse(readFileSync(join(repoRoot, STORE_FILE), "utf8"));
    return {
      cursors: parsed && typeof parsed.cursors === "object" && parsed.cursors ? parsed.cursors : {},
      events: Array.isArray(parsed?.events) ? parsed.events : [],
    };
  } catch {
    return { cursors: {}, events: [] };
  }
}

function writeStore(repoRoot, store) {
  const file = join(repoRoot, STORE_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeJsonAtomic(file, store, 0o600, { pretty: false });
}

// The game runs CanServerExec twice for one command (measured on 2201293:
// two gate lines 21 µs apart, one LogPlayerController COMMAND line), so an
// identical command from the same player within this window is one command.
// Counted twice, a toggle such as God would read as off.
const REPEAT_CHECK_MS = 50;

function execKey(event) {
  return `${event.map}|${event.fls}|${event.allowed}|${event.command}`;
}

// Adds new events to the store, oldest first, skipping ones already kept
// (`docker logs --since` repeats the line at the cursor itself) and the
// game's second check of the same command.
export function mergeEvents(store, container, events) {
  const known = new Set(store.events.map(eventKey));
  const lastExec = new Map();
  for (const event of store.events) if (event.type === "exec") lastExec.set(execKey(event), Date.parse(event.at));
  let cursor = store.cursors[container] || "";
  for (const event of events) {
    if (known.has(eventKey(event))) continue;
    if (event.type === "exec") {
      const at = Date.parse(event.at);
      const previous = lastExec.get(execKey(event));
      lastExec.set(execKey(event), at);
      if (previous !== undefined && at >= previous && at - previous <= REPEAT_CHECK_MS) continue;
    }
    known.add(eventKey(event));
    store.events.push(event);
    if (event.at > cursor) cursor = event.at;
  }
  if (cursor) store.cursors[container] = cursor;
  store.events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  if (store.events.length > MAX_EVENTS) store.events.splice(0, store.events.length - MAX_EVENTS);
  return store;
}

function runDocker(args, { onLine, timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { shell: false });
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    let stdout = "";
    const buffers = { stdout: "", stderr: "" };
    const feed = (stream, chunk) => {
      const text = buffers[stream] + chunk.toString();
      const lines = text.split("\n");
      buffers[stream] = lines.pop();
      for (const line of lines) onLine ? onLine(line) : (stdout += `${line}\n`);
    };
    child.stdout.on("data", (chunk) => feed("stdout", chunk));
    child.stderr.on("data", (chunk) => feed("stderr", chunk));
    child.on("error", reject);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      for (const rest of Object.values(buffers)) if (rest) onLine ? onLine(rest) : (stdout += rest);
      if (code === 0 || signal === "SIGTERM") resolve(stdout);
      else reject(new Error(`docker ${args[0]} failed with exit ${code}`));
    });
  });
}

export function gateInstalled(repoRoot) {
  return existsSync(join(repoRoot, GATE_FILE));
}

// Reads new gate lines from every running map container into the store.
export async function collectGmActivity(repoRoot, { docker = runDocker, now = Date.now() } = {}) {
  const names = String(await docker(["ps", "--format", "{{.Names}}"]))
    .split(/\r?\n/).map((name) => name.trim()).filter((name) => MAP_CONTAINER.test(name));
  const store = readStore(repoRoot);
  for (const container of names) {
    const since = store.cursors[container] || new Date(now - FIRST_READ_WINDOW_MS).toISOString();
    const events = [];
    try {
      await docker(["logs", "--timestamps", "--since", since, container], {
        onLine: (line) => {
          if (!line.includes(GATE_TAG)) return;
          const event = parseGateLine(line, container);
          if (event) events.push(event);
        },
      });
    } catch {
      continue;
    }
    mergeEvents(store, container, events);
    // Advance past a read with no gate lines too, or each minute would re-read
    // the whole first window. The margin covers lines still being written;
    // mergeEvents drops the repeats.
    const readUpTo = new Date(now - 5000).toISOString();
    if (!store.cursors[container] || Date.parse(store.cursors[container]) < Date.parse(readUpTo)) {
      store.cursors[container] = readUpTo;
    }
  }
  writeStore(repoRoot, store);
  return store;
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
        live: null, lastSet: {}, lastCommandAt: null,
      });
      continue;
    }
    const player = players.get(event.fls);
    if (!player) continue;
    if (event.type === "revoked") {
      Object.assign(player, { elevated: false, endedAt: event.at, live: null, lastSet: {} });
    } else if (event.type === "exec" && event.map === player.map) {
      player.lastCommandAt = event.at;
      if (!event.allowed || event.priv === 0) {
        Object.assign(player, { elevated: false, endedAt: event.at, live: null, lastSet: {} });
        continue;
      }
      player.elevated = true;
      player.live = { checkedAt: event.at, cheats: [...event.cheats] };
      applyCommand(player.lastSet, event);
    } else if (event.type === "switch" && event.map === player.map && player.live) {
      const mode = Number(Object.keys(GATE_CHEAT_NAMES).find((m) => GATE_CHEAT_NAMES[m] === event.name));
      if (!mode) continue;
      const cheats = new Set(player.live.cheats);
      if (event.value) cheats.add(mode); else cheats.delete(mode);
      if (event.value && mode === 5) cheats.delete(6);
      if (event.value && mode === 6) cheats.delete(5);
      player.live = { checkedAt: event.at, cheats: [...cheats].sort((a, b) => a - b) };
    }
  }
  return [...players.values()].map((player) => ({
    ...player,
    lastSet: Object.entries(player.lastSet).filter(([, on]) => on).map(([key]) => key).sort(),
  }));
}

export function activityResponse(store, { limit = 200 } = {}) {
  const recent = store.events.filter((event) => event.type !== "switch").slice(-limit).reverse();
  return { players: deriveActivity(store.events), events: recent };
}
