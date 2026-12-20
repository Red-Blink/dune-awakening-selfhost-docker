// What a caller below the Owner may see of the host.
//
// Many read routes return the output of the `dune` command as
// { stdout, stderr, exitCode }, next to the typed `data` parsed from it, and
// task results, logs and exports carry the same kind of text. That text names the
// host: its LAN and public addresses, the directories it keeps the stack and its
// backups in, a contact address, the public address of a player in a log line.
// The Owner owns the host and reads it unchanged. Every other caller (Admin,
// Moderator, an API key, which is scoped automation and not the Owner, and a
// request with no session at all) gets the same body with those details replaced,
// so the pages that read `stdout` keep working and `data` keeps its shape.
//
// Deny by default. Every string value (and every object key) in a body for a
// non-Owner is scrubbed; nothing decides first that a body "carries command
// output", because a task result (`logLines`, `progressMessage`, `errorMessage`)
// or an error text has none of the usual field names. There is no allowlist of
// keys: the patterns only touch text that looks like an address, an e-mail
// address or a path, and the exceptions are written into the patterns (loopback
// and "any" addresses, web paths of the console, game asset paths).
//
// Failing closed: a missing session is a non-Owner; a value nested deeper than
// MAX_DEPTH is replaced, not passed through.
//
// Every response path that writes a body goes through here (test/responseChoke.test.js
// fails for a write that is not marked):
//   json()                         bodyForHostView   (auth.js)
//   JSON attachments and exports   bodyForHostView   (exportJson, writeJsonAttachment, database export)
//   text downloads                 textForViewer     (logs download, CSV)
//   server-sent events             sseFrameForViewer, and textForViewer per log line
//
// Replaced:
//   IPv4 and IPv6 addresses (loopback and "any" addresses stay)     -> [address hidden]
//   e-mail addresses                                                 -> [email hidden]
//   host paths (absolute, relative, home, Windows, registered roots) -> the last name only

import { isIPv6 } from "node:net";

const ADDRESS_NOTICE = "[address hidden]";
const EMAIL_NOTICE = "[email hidden]";
const DEPTH_NOTICE = "[hidden]";
export const MAX_DEPTH = 24;

const IPV4 = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d])/g;
// A run of characters an IPv6 address is made of. Each run is then tried as an
// address (so "ip:2001:db8::1", "addr2001:db8::1" and "[2001:db8::1]:80" are found)
// with node's own parser instead of a pattern that has to guess the boundaries.
const IPV6_RUN = /[0-9a-f:.]{3,}/gi;
const MAX_IPV6_LENGTH = 45;

// Any absolute or relative path, without whitespace in its last segment. Segments
// before the last may hold single spaces ("/home/my user/dune"), but never end
// with one, so "see /home/x then /var/y" is two paths.
const SEG_STOP = "\\s\"'`<>|,;()\\[\\]{}";
const INNER_SEGMENT = `[^/\\\\\\n\\r"'\`<>|;()\\[\\]{}]{0,120}[^/\\\\${SEG_STOP}]`;
const LAST_SEGMENT = `[^${SEG_STOP}]*`;
// Web paths of the console and game asset paths are not host paths.
const NOT_HOST_PATH = "(?!(?:api|assets|auth|static|addon-test-preview|Game|Script|Engine)(?:/|$))";
// Roots that are host paths even as a single segment ("/dune", "/proc").
const SINGLE_ROOTS = "home|root|opt|srv|var|mnt|media|data|tmp|usr|etc|run|Users|volume\\d*|storage|dune|backup|backups|app|proc|sys|dev|bin|sbin|lib|lib64|boot|snap|nix|workspace|work|code|runtime|docker|games|steam|secrets|scripts";
const POSIX_PATH = new RegExp(
  `(?<![\\w.~:/\\\\$%-])(?:/(?:${SINGLE_ROOTS})(?![\\w-])(?:/(?:(?:${INNER_SEGMENT})/)*${LAST_SEGMENT})?|/${NOT_HOST_PATH}[^/\\\\${SEG_STOP}]+/(?:(?:${INNER_SEGMENT})/)*${LAST_SEGMENT})`,
  "g"
);
const WINDOWS_PATH = new RegExp(`(?<![\\w])[A-Za-z]:[\\\\/](?:(?:${INNER_SEGMENT})[\\\\/])*${LAST_SEGMENT}|\\\\\\\\[\\w.-]+\\\\[^${SEG_STOP}]*`, "g");
// ~/dune, ./runtime/x, ../x, and the stack's own relative layout.
const RELATIVE_PATH = /(?<![\w./~:\\-])(?:~|\.{1,2})\/[^\s"'`<>|,;()[\]{}]+|(?<![\w./~:\\-])(?:runtime|scripts|secrets|generated|backups?|config|logs?|data|console)\/[^\s"'`<>|,;()[\]{}]+/g;
const FILE_PATH = /(?<![\w./~:\\-])[\w.-]+(?:\/[\w.-]+)+\.[A-Za-z][A-Za-z0-9]{0,7}(?![\w/.-])/g;

let installRoots = [];

// The console's own directories are host paths whatever they are called. Called
// once at start-up with the configured roots (absolute paths, any characters).
export function setHostRoots(roots) {
  installRoots = [...new Set((roots || [])
    .filter((root) => typeof root === "string" && root.length > 3 && /^(?:\/|[A-Za-z]:[\\/])/.test(root))
    .map((root) => root.replace(/[\\/]+$/, "")))]
    .sort((a, b) => b.length - a.length);
}

function lastName(path) {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.split(/[\\/]/).pop() || "";
}

// `root`, and what follows it up to the end of the path, cut to the last name.
// Plain string search, so a root with any characters in it is safe.
function cutInstallRoot(text, root) {
  let out = text;
  let from = 0;
  for (;;) {
    const at = out.indexOf(root, from);
    if (at < 0) return out;
    const before = at === 0 ? "" : out[at - 1];
    const after = out[at + root.length] ?? "";
    if ((before && /[\w.~-]/.test(before)) || (after && /[\w-]/.test(after))) { from = at + root.length; continue; }
    let end = at + root.length;
    if (out[end] === "/" || out[end] === "\\") while (end < out.length && !/[\s"'`<>|,;()[\]{}]/.test(out[end])) end += 1;
    const name = lastName(out.slice(at, end));
    out = out.slice(0, at) + name + out.slice(end);
    from = at + name.length;
  }
}

function isOrdinaryAddress(text) {
  return /^(?:127\.|0\.0\.0\.0$)/.test(text) || text === "::1" || text === "::";
}

function scrubIpv6(text) {
  if (!text.includes(":")) return text;
  return text.replace(IPV6_RUN, (run) => {
    // Needs two colons and a digit: "std::string" and "Class::Method" are code, not addresses.
    if ((run.match(/:/g) || []).length < 2 || !/\d/.test(run)) return run;
    const start = Math.max(0, run.length - MAX_IPV6_LENGTH - 8);
    // The longest tail of the run that parses as an address, after dropping a few
    // leading characters (a word that ends in hex digits) and trailing dots/colons.
    for (let from = start; from < Math.min(run.length, start + 12); from += 1) {
      for (let to = run.length; to > from + 2; to -= 1) {
        const candidate = run.slice(from, to);
        if (candidate.length > MAX_IPV6_LENGTH) break;
        if (candidate.length >= 4 && /\d/.test(candidate) && isIPv6(candidate)) return run.slice(0, from) + (isOrdinaryAddress(candidate) ? candidate : ADDRESS_NOTICE) + run.slice(to);
      }
    }
    return run;
  });
}

const EMAIL_LOCAL = /[\p{L}\p{N}._%+'=&*/!#$?^`{|}~-]/u;
const EMAIL_DOMAIN = /[\p{L}\p{N}.-]/u;

// E-mail addresses, found by walking out from each "@" (bounded, linear): Unicode
// letters in the local part, a quoted local part, and a domain with no dot
// ("user@localhost"). No pattern backtracks over a long run of word characters.
function scrubEmails(text) {
  if (!text.includes("@")) return text;
  let out = "";
  let copied = 0;
  let from = 0;
  for (;;) {
    const at = text.indexOf("@", from);
    if (at < 0) break;
    from = at + 1;
    let right = at + 1;
    while (right < text.length && right - at <= 255 && EMAIL_DOMAIN.test(text[right])) right += 1;
    while (right > at + 1 && /[.-]/.test(text[right - 1])) right -= 1;
    if (right === at + 1) continue;
    let left = at;
    if (text[at - 1] === '"') {
      const open = text.lastIndexOf('"', at - 2);
      if (open >= 0 && open >= copied && at - open <= 66 && !/[\r\n]/.test(text.slice(open, at))) left = open;
    }
    if (left === at) {
      while (left > copied && at - left < 254 && EMAIL_LOCAL.test(text[left - 1])) left -= 1;
      if (left === at) continue;
    }
    out += text.slice(copied, left) + EMAIL_NOTICE;
    copied = right;
    from = right;
  }
  return copied === 0 ? text : out + text.slice(copied);
}

// The text with host addresses, e-mail addresses and directories replaced.
export function scrubHostText(text) {
  if (typeof text !== "string" || text === "") return text;
  let out = installRoots.length ? installRoots.reduce(cutInstallRoot, text) : text;
  out = scrubEmails(out);
  if (out.includes("/") || out.includes("\\")) {
    out = out
      .replace(WINDOWS_PATH, (path) => lastName(path))
      .replace(POSIX_PATH, (path) => lastName(path))
      .replace(RELATIVE_PATH, (path) => lastName(path))
      .replace(FILE_PATH, (path) => lastName(path));
  }
  out = scrubIpv6(out);
  if (out.includes(".")) out = out.replace(IPV4, (match) => (isOrdinaryAddress(match) ? match : ADDRESS_NOTICE));
  return out;
}

// Every string (and key) inside `value`, scrubbed; arrays and objects are copied
// only where something changed, so a cached body is never altered. Past
// MAX_DEPTH the subtree is replaced.
function scrubValue(value, depth = 0) {
  if (typeof value === "string") return scrubHostText(value);
  if (!value || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return DEPTH_NOTICE;
  if (Array.isArray(value)) {
    let copy = null;
    value.forEach((item, index) => {
      const next = scrubValue(item, depth + 1);
      if (next !== item) { copy ||= value.slice(); copy[index] = next; }
    });
    return copy || value;
  }
  if (typeof value.toJSON === "function") return scrubValue(value.toJSON(), depth + 1);
  const entries = Object.entries(value);
  const pairs = entries.map(([key, item]) => [scrubHostText(key), scrubValue(item, depth + 1)]);
  if (pairs.every(([key, item], index) => key === entries[index][0] && item === entries[index][1])) return value;
  const copy = {};
  for (const [key, item] of pairs) {
    // Two keys that scrub to the same name must not overwrite each other.
    let target = key;
    for (let n = 2; Object.hasOwn(copy, target); n += 1) target = `${key}#${n}`;
    copy[target] = item;
  }
  return copy;
}

// True for the Owner's own session. An API key carries the owner tier so the
// policy engine accepts it, but it is a scoped credential, not the Owner.
export function seesHostDetails(session) {
  return session?.tier === "owner" && !session.apiKeyId;
}

// The body `session` may be sent. Only the Owner's own session gets it unchanged;
// everyone else, and a request with no session, gets every string scrubbed.
export function bodyForHostView(session, body) {
  if (seesHostDetails(session)) return body;
  return scrubValue(body);
}

// Plain text (a log download, a CSV, one log line of a stream).
export function textForViewer(session, text) {
  return seesHostDetails(session) ? text : scrubHostText(text);
}

// JSON text (a query export): parsed, scrubbed as a body and written again with
// the same indent, so the file stays valid JSON. Text that is not JSON is scrubbed as text.
export function jsonTextForViewer(session, text) {
  if (seesHostDetails(session) || typeof text !== "string") return text;
  try {
    return JSON.stringify(scrubValue(JSON.parse(text)), null, /^\s*[\[{]\s*\n/.test(text) ? 2 : 0);
  } catch {
    return scrubHostText(text);
  }
}

// One server-sent-events chunk: "data: <json>" lines are parsed and scrubbed as
// a body (so JSON escaping, e.g. a Windows path, is handled), any other line as text.
export function sseFrameForViewer(session, frame) {
  if (seesHostDetails(session) || typeof frame !== "string") return frame;
  return frame.split("\n").map((line) => {
    if (!line.startsWith("data: ")) return scrubHostText(line);
    const raw = line.slice(6);
    try {
      return `data: ${JSON.stringify(scrubValue(JSON.parse(raw)))}`;
    } catch {
      return `data: ${scrubHostText(raw)}`;
    }
  }).join("\n");
}
