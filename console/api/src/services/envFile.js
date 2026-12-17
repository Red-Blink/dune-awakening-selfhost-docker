import { existsSync, readFileSync, writeFileSync, renameSync, chmodSync, chownSync, statSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";

// Every writer of .env (the wizard's per-field save, the manual Discord OAuth
// form, port changes, DB password rotation, always-on tuning, the public
// directory toggle, and -- once shipped -- Settings' Discord OAuth
// disable/enable/forget) shares this one module. Without serialization, two
// concurrent requests each do read -> mutate -> write independently; whichever
// write lands second silently discards the first. A single in-process queue is
// sufficient: every writer runs in this same Node process, there is no
// multi-process/multi-host contention to solve, only interleaved requests
// within one event loop.
let writeQueue = Promise.resolve();

function enqueue(fn) {
  const result = writeQueue.then(fn, fn);
  // Swallow so one failed write doesn't wedge the queue for every writer
  // after it -- each caller still sees its own rejection via the returned
  // promise, this is only about keeping the chain alive.
  writeQueue = result.then(() => undefined, () => undefined);
  return result;
}

// Writes exactly the given key/value pairs, as ONE read-modify-write
// transaction under the shared queue. A caller writing N related keys (the
// wizard's per-field loop, the manual form's changed-fields loop) MUST use
// this instead of N separate updateEnvFileValue calls -- looping single-key
// calls still races against a different request's write landing between
// iterations, even with each individual call serialized.
export function updateEnvFileValues(repoRoot, entries) {
  const normalizedEntries = Object.entries(entries).map(([key, value]) => [String(key || "").trim(), String(value)]);
  // Setting names are validated before anything is queued or written: a name
  // with `=` or a newline would inject extra lines into .env.
  for (const [key] of normalizedEntries) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error("Invalid setting name.");
  }
  return enqueue(() => {
    const envPath = resolve(repoRoot, ".env");
    const current = existsSync(envPath) ? readFileSync(envPath, "utf8").split(/\r?\n/) : [];
    // A normally-newline-terminated file splits into a trailing "" entry (the
    // position right before EOF). Appending a new key pushed it AFTER that
    // entry instead of dropping it first, preserving a blank line in front of
    // every newly-added key -- and on a sequential per-key loop (e.g. the
    // guided Discord setup wizard writing one field per call), each call saw
    // the previous call's freshly blank-line-prefixed file and repeated the
    // mistake, producing a blank line before every field but the first. Only
    // trailing blanks are stripped here -- a deliberate blank line between two
    // existing keys elsewhere in the file is untouched.
    while (current.length && current[current.length - 1] === "") current.pop();
    const updates = new Map(normalizedEntries);
    const present = new Set();
    // Every line carrying an updated key is rewritten: when a key appears more
    // than once, the later line is the one that takes effect.
    const next = current.map((existing) => {
      const key = envLineKey(existing);
      if (!updates.has(key)) return existing;
      present.add(key);
      return `${key}=${quoteEnv(updates.get(key))}`;
    });
    for (const [key, value] of updates) {
      if (!present.has(key)) next.push(`${key}=${quoteEnv(value)}`);
    }
    // writeFileSync truncates its target before writing, so a kill, OOM or power
    // loss mid-write would leave .env corrupted with no fallback (a truncated
    // write can drop DUNE_DB_PASSWORD and leave a dangling key). Write to a
    // uniquely-named temp file in the same directory and rename it over the
    // target instead, matching writeJsonAtomic in jsonStore.js: a same-filesystem
    // rename is atomic, so .env is never observed partially written.
    const tempPath = `${envPath}.${process.pid}.tmp`;
    // An existing file keeps whatever mode and owner the operator gave it (for
    // example a tighter 0600); only a newly created file gets the default mode.
    // If an existing file cannot be examined, fall back to the tight mode
    // rather than widening a file that holds secrets.
    let mode = 0o644;
    let owner = null;
    try {
      const stat = statSync(envPath);
      mode = stat.mode & 0o777;
      owner = { uid: stat.uid, gid: stat.gid };
    } catch (error) {
      // No file yet means a new file; any other failure means the file exists
      // but cannot be examined.
      if (error?.code !== "ENOENT") mode = 0o600;
    }
    try {
      writeFileSync(tempPath, `${next.join("\n")}\n`, { mode });
      // The temp file is created with `mode`, but the process umask can mask
      // that at creation time (chmod is not masked), so re-assert it. This is
      // best-effort: a chmod failure on a restrictive filesystem or container
      // mount must not abort the write. An abort here would reject BEFORE the
      // rename, so a caller whose write follows an already-completed side effect
      // (the database password route rotates the live password first) could
      // return an error with .env never updated, breaking reconnection after
      // the next restart.
      try { chmodSync(tempPath, mode); } catch { /* best-effort re-assert; the write still completes */ }
      // A console running as root would otherwise turn an operator-owned .env
      // into a root-owned one; give the new file the old file's owner. Also
      // best-effort (an unprivileged process may not be allowed to); a failure
      // is logged once, with the error code only.
      if (owner) {
        try {
          chownSync(tempPath, owner.uid, owner.gid);
        } catch (error) {
          console.warn(`.env write: could not copy the file owner (chown, ${error?.code || "unknown error"}); the new file keeps the console's owner.`);
        }
      }
      renameSync(tempPath, envPath);
    } catch (error) {
      // Do not leave the temp file (which holds secrets) behind when the write
      // or the rename fails. A failure to remove it is logged, code only.
      try {
        unlinkSync(tempPath);
      } catch (unlinkError) {
        if (unlinkError?.code !== "ENOENT") {
          console.warn(`.env write: could not remove the temporary file (unlink, ${unlinkError?.code || "unknown error"}).`);
        }
      }
      throw error;
    }
  });
}

export function updateEnvFileValue(repoRoot, key, value) {
  return updateEnvFileValues(repoRoot, { [key]: value });
}

// .env is sourced by bash (runtime/scripts/dune and the other helpers), and a
// double-quoted value still expands "$(...)", backticks and "${...}". A redirect
// URI is written from a settings request, so it must carry only characters that
// are inert there. This is the allowlist for the characters of a URL a person
// would legitimately register with Discord; anything else is refused, not escaped.
const SAFE_REDIRECT_URI_CHARS = /^[A-Za-z0-9._~:/?#@&=%+-]+$/;

export function isSafeRedirectUri(value) {
  const text = String(value ?? "");
  if (!text || text.length > 2048 || !SAFE_REDIRECT_URI_CHARS.test(text)) return false;
  let url;
  try { url = new URL(text); } catch { return false; }
  return (url.protocol === "https:" || url.protocol === "http:") && Boolean(url.hostname) && !url.username && !url.password;
}

export function quoteEnv(value) {
  if (/^[A-Za-z0-9_.:-]+$/.test(value)) return value;
  if (/[\x00-\x1f\x7f]/.test(value)) throw new Error("Settings must fit on one line.");
  return JSON.stringify(value).replaceAll("$", "\\$");
}

export function unquoteEnv(value) {
  if (value.length < 2) return value;
  if (value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1).replace(/\\(["\\$])/g, "$1");
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  return value;
}

function envLineKey(line) {
  const text = String(line || "").trimStart();
  if (!text || text.startsWith("#")) return "";
  const index = text.indexOf("=");
  return index > 0 ? text.slice(0, index).trim() : "";
}
