// Voice relay: the optional proximity voice service (runtime/voice-relay,
// docker-compose.voice-relay.yml, docs/runtime/VOICE-RELAY.md) for players who run the
// gme-voice-shim client file.
//
// Settings shows its state and the relay's identity fingerprint, and turns it on and off through
// runtime/scripts/voice-relay.sh. Nothing here opens runtime/secrets/* or director_config.ini:
// the fingerprint is the public value the relay prints itself, and "does the Director need a
// restart" compares the Director's start time with the mtime of a stamp the script touches.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

export const VOICE_RELAY_CONTAINER = "dune-voice-relay";
export const VOICE_RELAY_DEFAULT_PORT = 19790;
export const VOICE_RELAY_DEFAULT_RANGE = 10000;
export const VOICE_RELAY_PORT_RANGE = [1024, 65535];
export const VOICE_RELAY_RANGE_LIMITS = [1000, 50000];
const DIRECTOR_CONTAINER = "dune-director";
const DIRECTOR_AUTH_LIB = "/Tools/Battlegroups/Director/BattlegroupDirector/libAuthbuffer.so";
const ENV_PATH = ["runtime", "generated", "voice-relay.env"];
const STAMP_PATH = ["runtime", "generated", "voice-relay.director-stamp"];
const SCRIPT_PATH = ["runtime", "scripts", "voice-relay.sh"];
const COMPOSE_FILE = "docker-compose.voice-relay.yml";
const ACTION_TIMEOUT_MS = 15 * 60 * 1000; // enable builds the image
const BATTLEYE_CACHE_MS = 15_000;
const EXIT_BATTLEYE = 3; // voice-relay.sh enable: refused because BattlEye is on
export const BATTLEYE_MESSAGE = "BattlEye is not compatible with the Voice Relay. Disable BattlEye in User Settings > Server Security, then restart the battlegroup, to use it.";

export class VoiceRelayError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.name = "VoiceRelayError";
    this.status = status;
  }
}

function intInRange(value, [lo, hi], fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : fallback;
}

export function parseVoiceRelayEnv(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = /^(DUNE_VOICE_RELAY_[A-Z_]+|VOICE_RELAY_[A-Z_]+|VOICE_TOKEN_[A-Z_]+)=(.*)$/.exec(line.trim());
    if (match) out[match[1]] = match[2].trim();
  }
  return {
    configured: Object.keys(out).length > 0,
    enabled: out.DUNE_VOICE_RELAY_ENABLED === "true",
    port: intInRange(out.VOICE_RELAY_PORT, VOICE_RELAY_PORT_RANGE, VOICE_RELAY_DEFAULT_PORT),
    maxRange: intInRange(out.VOICE_RELAY_MAX_RANGE, VOICE_RELAY_RANGE_LIMITS, VOICE_RELAY_DEFAULT_RANGE),
    stoppedReason: out.VOICE_RELAY_STOPPED_REASON === "battleye" ? "battleye" : "",
    paused: out.VOICE_RELAY_PAUSED === "true",
    tokenTtlHours: intInRange(out.VOICE_TOKEN_TTL_HOURS, [1, 168], 24)
  };
}

// Absent means "keep the current value"; present must be an integer in range.
function optionalInt(value, limits, label) {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value < limits[0] || value > limits[1]) {
    throw new VoiceRelayError(`${label} must be a whole number from ${limits[0]} to ${limits[1]}.`, 400);
  }
  return value;
}

export function createVoiceRelay({ repoRoot, run = execFileOutput, exists = existsSync, read = readFileSync, stat = statSync } = {}) {
  let busy = "";
  let fingerprintCache = { startedAt: "", value: "" };
  let battleyeCache = { at: 0, value: false };

  const available = () => exists(resolve(repoRoot, COMPOSE_FILE)) && exists(resolve(repoRoot, ...SCRIPT_PATH));

  function settings() {
    try {
      return parseVoiceRelayEnv(read(resolve(repoRoot, ...ENV_PATH), "utf8"));
    } catch {
      return parseVoiceRelayEnv("");
    }
  }

  async function inspect(name, format) {
    try {
      return String(await run("docker", ["inspect", "--format", format, name], { timeout: 10_000 })).trim();
    } catch {
      return null;
    }
  }

  async function relayContainer() {
    const out = await inspect(VOICE_RELAY_CONTAINER, "{{.State.Status}}\t{{if .State.Health}}{{.State.Health.Status}}{{end}}\t{{.State.StartedAt}}");
    if (out === null) return { exists: false, state: "", health: "", startedAt: "" };
    const [state, health, startedAt] = out.split("\t");
    return { exists: true, state: (state || "").toLowerCase(), health: (health || "").toLowerCase(), startedAt: startedAt || "" };
  }

  async function fingerprint(c) {
    if (c.state !== "running") return "";
    if (fingerprintCache.startedAt === c.startedAt && fingerprintCache.value) return fingerprintCache.value;
    try {
      const out = String(await run("docker", ["exec", VOICE_RELAY_CONTAINER, "/usr/local/bin/dune-voice-relay", "-fingerprint"], { timeout: 10_000 })).trim();
      const value = /^[0-9a-f]{32}$/.test(out) ? out : "";
      fingerprintCache = { startedAt: c.startedAt, value };
      return value;
    } catch {
      return "";
    }
  }

  // directorRunning: the Director container is up. restartNeeded: it started before the last
  // change it has to pick up (see STAMP_PATH). signedTokens: it runs with the signed-token
  // library mounted.
  async function director() {
    const out = await inspect(DIRECTOR_CONTAINER,
      "{{.State.Running}}\t{{.State.StartedAt}}\t{{range .Mounts}}{{.Destination}} {{end}}");
    if (out === null) return { directorRunning: false, restartNeeded: false, signedTokens: false };
    const [running, startedAt, mounts = ""] = out.split("\t");
    const directorRunning = running === "true";
    const signedTokens = directorRunning && mounts.split(" ").includes(DIRECTOR_AUTH_LIB);
    let changed;
    try {
      changed = stat(resolve(repoRoot, ...STAMP_PATH)).mtimeMs;
    } catch {
      return { directorRunning, restartNeeded: false, signedTokens };
    }
    const started = Date.parse(startedAt || "");
    return { directorRunning, restartNeeded: directorRunning && Number.isFinite(started) && started < changed, signedTokens };
  }

  // The server's BattlEye setting, as the script reads it (the Console never opens the
  // gameplay profile itself). Cached briefly: status is polled every few seconds.
  // Concurrent polls during a cache miss share one script run.
  let battleyeInFlight = null;
  async function battleye() {
    if (Date.now() - battleyeCache.at < BATTLEYE_CACHE_MS) return battleyeCache.value;
    battleyeInFlight ??= (async () => {
      let value = false;
      try {
        value = String(await run(resolve(repoRoot, ...SCRIPT_PATH), ["battleye"], { cwd: repoRoot, encoding: "utf8", timeout: 10_000 })).trim() === "on";
      } catch {
        value = false;
      }
      battleyeCache = { at: Date.now(), value };
      return value;
    })().finally(() => { battleyeInFlight = null; });
    return battleyeInFlight;
  }

  async function runScript(args, failure) {
    if (!available()) throw new VoiceRelayError("This installation does not include the voice relay.", 404);
    if (busy) throw new VoiceRelayError("The voice relay is being changed. Try again in a moment.", 409);
    busy = args[0];
    try {
      await run(resolve(repoRoot, ...SCRIPT_PATH), args, {
        cwd: repoRoot,
        encoding: "utf8",
        timeout: ACTION_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "pipe"]
      });
    } catch (error) {
      if (error?.code === EXIT_BATTLEYE) {
        battleyeCache = { at: Date.now(), value: true };
        throw new VoiceRelayError(BATTLEYE_MESSAGE, 409);
      }
      throw new VoiceRelayError(failure, 502);
    } finally {
      busy = "";
    }
  }

  return {
    // The saved settings only (no Docker calls).
    settings,

    // Settings section. Contains no secret: the fingerprint is public by design.
    async status() {
      const s = settings();
      const base = { available: false, enabled: s.enabled, running: false, state: "", health: "", port: s.port,
        maxRange: s.maxRange, fingerprint: "", directorRunning: false, restartNeeded: false, signedTokens: false, paused: s.paused,
        tokenTtlHours: s.tokenTtlHours, battleye: false, stoppedReason: s.stoppedReason, startedAt: "", busy };
      if (!available()) return { ...base, enabled: false, paused: false, stoppedReason: "" };
      const c = await relayContainer();
      const d = await director();
      // A running Director without the token library (started before the relay was enabled, or
      // the library went missing) issues tokens the relay refuses: a restart fixes it.
      const unsigned = s.enabled && !s.paused && d.directorRunning && !d.signedTokens;
      return {
        ...base,
        available: true,
        running: c.exists && c.state === "running",
        state: c.state,
        health: c.health,
        startedAt: c.startedAt,
        fingerprint: await fingerprint(c),
        ...d,
        restartNeeded: d.restartNeeded || unsigned,
        battleye: await battleye()
      };
    },

    // The relay's own list of who is connected; "" if it isn't running.
    async sessions() {
      try {
        return String(await run("docker", ["exec", VOICE_RELAY_CONTAINER, "/usr/local/bin/dune-voice-relay", "-sessions"], { timeout: 10_000 }));
      } catch {
        return "";
      }
    },

    // Turns the relay on (builds and starts it, with the given port and range) or off. While it is
    // already on, only changes the settings: a paused or stopped relay stays that way.
    // Serialized: a second call while the first one runs is refused instead of queued.
    async configure(body = {}) {
      const { enabled } = body;
      if (typeof enabled !== "boolean") throw new VoiceRelayError("Send { \"enabled\": true } or { \"enabled\": false }.", 400);
      const port = optionalInt(body.port, VOICE_RELAY_PORT_RANGE, "The UDP port");
      const maxRange = optionalInt(body.maxRange, VOICE_RELAY_RANGE_LIMITS, "The voice range");
      const args = [!enabled ? "disable" : settings().enabled ? "configure" : "enable"];
      if (enabled && port !== undefined) args.push("--port", String(port));
      if (enabled && maxRange !== undefined) args.push("--max-range", String(maxRange));
      await runScript(args, enabled
        ? "The voice relay could not be started. Check the port and the Docker build output with: dune voice-relay enable"
        : "The voice relay could not be stopped.");
      return this.status();
    },

    // Replaces the GME AppKey: every voice token issued so far stops working until the Director
    // restarts and issues new ones.
    async rotateKey(body = {}) {
      if (body.confirmed !== true) throw new VoiceRelayError("Send { \"confirmed\": true } to replace the voice key.", 400);
      await runScript(["rotate-key"], "The voice key could not be replaced. Check: dune voice-relay rotate-key");
      return this.status();
    }
  };
}

function execFileOutput(file, args, options = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(file, args, { maxBuffer: 4 * 1024 * 1024, shell: false, ...options }, (error, stdout) => {
      if (error) rejectPromise(error);
      else resolvePromise(stdout || "");
    });
  });
}
