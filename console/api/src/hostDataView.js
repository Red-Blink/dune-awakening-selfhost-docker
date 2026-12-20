// What a caller below the Owner may see of the host.
//
// Many read routes return the output of the `dune` command as
// { stdout, stderr, exitCode }, next to the typed `data` parsed from it. That
// text names the host: its LAN and public addresses, the directories it keeps
// the stack and its backups in, a contact address. The Owner owns the host and
// reads it unchanged. Every other caller (Admin, Moderator and an API key, which
// is scoped automation, not the Owner) gets the same body with those details
// replaced, so the pages that read `stdout` keep working and `data` keeps its
// shape.
//
// One function, applied where every JSON response is written (auth.js json()),
// so a route added later is covered without being listed here. The Player tier
// is limited by its own route allowlist and views (playerScope.js); this runs
// for it too, as a second layer.
//
// Replaced in a body that carries command output, in every field of it:
//   IPv4 and IPv6 addresses (loopback and "any" addresses stay)  -> [address hidden]
//   e-mail addresses                                              -> [email hidden]
//   absolute host paths (home, var, opt, tmp, the install dir ...) -> the last name only

const ADDRESS_NOTICE = "[address hidden]";
const EMAIL_NOTICE = "[email hidden]";
const OUTPUT_KEYS = new Set(["stdout", "stderr"]);
const MAX_DEPTH = 8;

const IPV4 = /(?<![\w.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\w])/g;
const IPV6 = /(?<![\w:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,7}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?|::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6}))(?![\w:])/gi;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
// Paths under the usual system roots, and Windows drive paths (a console started
// on Windows hosts). The console's own install directory is handled by name below.
const PATH_STOP = /[\s"'`<>|,;()[\]{}]/;
const SYSTEM_PATH = /(?<![\w.~-])(?:\/(?:home|root|opt|srv|var|mnt|media|data|tmp|usr|etc|run|Users|volume\d*|storage)(?![\w-])(?:\/[^\s"'`<>|,;()[\]{}]*)?|[A-Za-z]:[\\/][^\s"'`<>|,;()[\]{}]*)/g;

let installRoots = [];

// The console's own install directory is a host path whatever it is called.
// Called once at start-up with the configured roots.
export function setHostRoots(roots) {
  installRoots = [...new Set((roots || []).filter((root) => typeof root === "string" && root.length > 3 && root.startsWith("/")).map((root) => root.replace(/\/+$/, "")))]
    .sort((a, b) => b.length - a.length);
}

function lastName(path) {
  const trimmed = path.replace(/[\\/]+$/, "");
  const name = trimmed.split(/[\\/]/).pop() || "";
  return name;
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
    if (out[end] === "/") while (end < out.length && !PATH_STOP.test(out[end])) end += 1;
    const name = lastName(out.slice(at, end));
    out = out.slice(0, at) + name + out.slice(end);
    from = at + name.length;
  }
}

function isOrdinaryAddress(text) {
  return /^(?:127\.|0\.0\.0\.0$)/.test(text) || text === "::1" || text === "::";
}

// The text with host addresses, e-mail addresses and directories replaced.
export function scrubHostText(text) {
  if (typeof text !== "string" || text === "") return text;
  const withoutRoots = installRoots.reduce(cutInstallRoot, text);
  return withoutRoots
    .replace(EMAIL, EMAIL_NOTICE)
    .replace(SYSTEM_PATH, (path) => lastName(path))
    .replace(IPV4, (match) => (isOrdinaryAddress(match) ? match : ADDRESS_NOTICE))
    .replace(IPV6, (match) => (isOrdinaryAddress(match) ? match : ADDRESS_NOTICE));
}

// Every string inside `value`, scrubbed; arrays and objects are copied only
// where something changed, so a cached body is never altered.
function scrubStrings(value, depth = 0) {
  if (typeof value === "string") return scrubHostText(value);
  if (!value || typeof value !== "object" || depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) {
    let copy = null;
    value.forEach((item, index) => {
      const next = scrubStrings(item, depth + 1);
      if (next !== item) { copy ||= value.slice(); copy[index] = next; }
    });
    return copy || value;
  }
  let copy = null;
  for (const [key, item] of Object.entries(value)) {
    const next = scrubStrings(item, depth + 1);
    if (next !== item) { copy ||= { ...value }; copy[key] = next; }
  }
  return copy || value;
}

// Whether the body carries command output anywhere: an object with a string
// `stdout` or `stderr`, at any depth.
function carriesCommandOutput(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > MAX_DEPTH) return false;
  if (Array.isArray(value)) return value.some((item) => carriesCommandOutput(item, depth + 1));
  return Object.entries(value).some(([key, item]) => (OUTPUT_KEYS.has(key) && typeof item === "string") || carriesCommandOutput(item, depth + 1));
}

// True for the Owner's own session. An API key carries the owner tier so the
// policy engine accepts it, but it is a scoped credential, not the Owner.
export function seesHostDetails(session) {
  return session?.tier === "owner" && !session.apiKeyId;
}

// The body `session` may be sent. The Owner (and a request with no session, such
// as a public route) gets it unchanged. A body that carries command output has
// every string in it scrubbed, not only `stdout` and `stderr`: the fields built
// from that output (`data`, `status`, `rows`) hold the same addresses and paths.
// A body with no command output, such as a list read from the database, is not
// rewritten.
export function bodyForHostView(session, body) {
  if (!session || seesHostDetails(session) || !body || typeof body !== "object") return body;
  return carriesCommandOutput(body) ? scrubStrings(body) : body;
}
