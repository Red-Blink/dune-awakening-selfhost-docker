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
//   host names with a known top-level domain, and the host, user and port of a URL   -> [address hidden]
//   host paths (absolute, relative, home, Windows, registered roots) -> the last name only

// The scrubbing rules (addresses, host names, URLs, e-mail addresses, paths, objects, buffers)
// live in hostScrub.js, one engine shared with the Discord adapter; this file decides WHO gets
// the raw body. hostScrub.js is the same file, byte for byte, in both stacks.
import { isOwnerActorBody, MAX_DEPTH, scrubHostText, scrubHostValue, setHostRoots } from "./hostScrub.js";

export { MAX_DEPTH, scrubHostText, setHostRoots };

const scrubValue = scrubHostValue;

// True for the Owner's own session. An API key carries the owner tier so the
// policy engine accepts it, but it is a scoped credential, not the Owner.
export function seesHostDetails(session) {
  return session?.tier === "owner" && !session.apiKeyId;
}

// The body `session` may be sent. Only the Owner's own session, or a body marked as an adapter
// reply to an Owner actor, gets it unchanged; everyone else, and a request with no session,
// gets every string scrubbed.
export function bodyForHostView(session, body) {
  if (seesHostDetails(session)) return body;
  // An adapter reply built for an Owner actor carries the mark; it has no session of its own.
  if (isOwnerActorBody(body)) return body;
  return scrubValue(body);
}

// The config object of the setup state, the sign-in state and the settings for `session`. The
// same table as publicConfigForSession in config.js (#1802), checked by one test that runs in both
// trees (test/setupConfigTierContract.test.js): the Owner's own session, with its two-factor
// setup session, gets all of it; Admin, Moderator and an API key get no install directory and no
// bound host, and keep the ports Server Control draws; a Player, an unknown tier and a request
// with no session get neither those nor the port numbers. The two-factor setup session carries the
// literal tier "enroll" (scope "enroll", or "resetup" after a recovery code) and exists only after
// the Owner proved the password; the setup screen reads the ports from its state, so it gets the
// whole object here, as in config.js (#1802). It is still not the Owner for any other body.
export function setupConfigForViewer(session, config) {
  if (seesHostDetails(session) || !config || typeof config !== "object") return config;
  if (session?.tier === "enroll" && !session.apiKeyId) return config;
  const { repoRoot, host, ...staff } = config;
  void repoRoot; void host;
  if (session?.apiKeyId || session?.tier === "admin" || session?.tier === "moderator") return staff;
  const { port, ports, ...forPlayer } = staff;
  void port; void ports;
  return forPlayer;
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

// The status body for an Admin, a Moderator or an API key. They read the same
// health, population, game server and performance fields as the Owner, and
// the text the Home page parses, with the host details already replaced by
// bodyForHostView; the server's own address is not a field they need, so it is
// null here rather than a notice in its place.
// A missing session is treated as a non-Owner (it fails closed).
export function staffServerStatusView(session, body) {
  if (seesHostDetails(session) || !body?.data?.summary || body.data.summary.serverIp == null) return body;
  return { ...body, data: { ...body.data, summary: { ...body.data.summary, serverIp: null } } };
}

// What a backup list row shows below the Owner: the name, when it was made, its
// size and kind. Nothing else about where or how it is stored.
const BACKUP_ROW_FIELDS = ["name", "backupName", "battlegroupId", "created", "createdSort", "size", "sizeBytes", "type", "source"];

// The backups list for a session: below the Owner the entries are reduced to the
// fields above and the command text they were parsed from is left out. The page
// reads `rows` and parses `stdout` only when there are none. A missing session
// is treated as a non-Owner. Every text field kept is scrubbed as well: `name`
// is parsed as a bare file name (letters, digits, dot, dash, underscore), so it
// cannot hold a path, but a name that looks like an address is hidden too.
export function backupListForSession(session, body) {
  if (seesHostDetails(session) || !body) return body;
  const rows = Array.isArray(body.rows)
    ? body.rows.map((row) => Object.fromEntries(BACKUP_ROW_FIELDS.filter((field) => row && field in row).map((field) => [field, typeof row[field] === "string" ? scrubHostText(row[field]) : row[field]])))
    : [];
  return { ...body, stdout: "", stderr: "", rows };
}
