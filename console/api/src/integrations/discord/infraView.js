// What an actor may see of host-network diagnostics.
//
// `dune ports` prints the advertised IP, the host's private bind IP and the
// addresses every listener is bound to. Those internal addresses are for
// operators; a member only needs to know which ports and protocols the server
// uses and whether each one is listening. Below ADDRESS_VIEW_MIN_TIER (Owner) the
// output is rebuilt from an allowlist of two line shapes (port rows and
// listener results) rather than redacted line by line, so a line shape this
// file has not seen is dropped, never passed through.

import { isIPv6 } from "node:net";
import { redact } from "../../redact.js";
import { DISCORD_ROLE_TIERS } from "./policy.js";

export const ADDRESS_VIEW_MIN_TIER = "owner";
// Host paths, contact addresses and raw command text are the Owner's.
export const HOST_VIEW_MIN_TIER = "owner";

// Address patterns use explicit boundaries rather than \b or "preceded by a
// letter" rules, so an address glued to letters, digits separators, brackets or
// underscores ("ip10.0.0.5", "10.0.0.5_x", "host:2001:db8::1") is still found.
// Every quantifier is bounded and no group repeats an ambiguous sub-pattern, so
// a long run of word or hex characters is scanned once, not quadratically.
const IPV4 = /(?<![0-9.])(?:[0-9]{1,3}\.){3}[0-9]{1,3}(?![0-9]|\.[0-9])/g;
const H = "[0-9a-f]{1,4}";
const V4 = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(?:\\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}";
// Full, compressed, IPv4-mapped and zone-id forms. A clock time (10:20:30) and
// "host:port" are not IPv6 shapes, so they are left alone. A match that starts
// with "::" must not follow a word character, and a hex run that follows a
// letter counts only when it starts with a digit ("ip2001:db8::1" is an
// address, "module::run" is not).
const IPV6 = new RegExp(
  "(?<![0-9a-f])(?:(?<![a-z_])|(?=[0-9]))(?:" + [
    `(?:${H}:){6}${V4}`,
    `(?<!\\w)::(?:${H}:){0,5}${V4}`,
    `(?:${H}:){1,4}:(?:${H}:){0,2}${V4}`,
    `(?:${H}:){7}${H}`,
    `(?:${H}:){1,6}:${H}`,
    `(?:${H}:){1,5}(?::${H}){1,2}`,
    `(?:${H}:){1,4}(?::${H}){1,3}`,
    `(?:${H}:){1,3}(?::${H}){1,4}`,
    `(?:${H}:){1,2}(?::${H}){1,5}`,
    `${H}:(?::${H}){1,6}`,
    `(?:${H}:){1,7}:`,
    `(?<!\\w):(?::${H}){1,7}`
  ].join("|") + ")(?:%[0-9a-z._~-]{1,32})?(?![0-9a-f])(?!:[0-9a-f:])", "gi");
// scheme://[user:pw@]host: the host (and any credentials) are hidden, the port
// and path stay for the host-detail view to judge.
const URL_HOST = /\b([a-z][a-z0-9+.-]{1,15}:\/\/)(?:[^\s/?#@]{0,256}@)?(?:\[[0-9a-z:.%_-]{2,64}\]|[^\s/?#:[\]]{1,255})/gi;
// A dotted host name (db.internal.example.com). File names and versions are not
// host names: the last label must be letters and not a common file extension.
const LABEL = "[a-z0-9-]{1,63}";
const HOSTNAME = new RegExp(`(?<![\\w@./-])${LABEL}(?:\\.${LABEL}){1,10}(?![a-z0-9-])(?!@)`, "gi");
const FILE_EXTENSIONS = new Set(["js", "mjs", "cjs", "ts", "tsx", "jsx", "json", "log", "md", "txt", "yml", "yaml", "sh", "py", "go", "rb",
  "so", "conf", "cfg", "ini", "toml", "sql", "db", "sqlite", "lock", "pid", "sock", "png", "jpg", "jpeg", "gif", "svg", "html", "css", "xml",
  "csv", "tar", "gz", "zip", "tgz", "bak", "env", "exe", "dll", "bin", "map", "java", "class", "jar", "pak", "ps1", "bat", "cmd", "pem",
  "key", "crt", "csr", "tmp", "out", "err", "diff", "patch", "service", "timer", "socket"]);

function looksLikeHostname(token) {
  const last = token.slice(token.lastIndexOf(".") + 1).toLowerCase();
  return /^[a-z]{2,24}$/.test(last) && !FILE_EXTENSIONS.has(last);
}

// "Overmap game          7777/udp       advertised as ..." (third column dropped).
const PORT_ROW = /^([A-Za-z][A-Za-z0-9_ .-]{0,40}?)\s{2,}(\d{1,5}\/(?:udp|tcp))(?:\s|$)/;
// "OK   Survival_1 game listening on UDP 7778 at 10.0.0.5" (address dropped).
const LISTENER = /^(OK|FAIL)\s+([A-Za-z][A-Za-z0-9_ .-]{0,40}?) (is not listening|listening) on (UDP|TCP) (\d{1,5})(?:\s|$)/;

export function actorMaySeeAddresses(tier) {
  const rank = DISCORD_ROLE_TIERS.indexOf(tier);
  return rank >= 0 && rank >= DISCORD_ROLE_TIERS.indexOf(ADDRESS_VIEW_MIN_TIER);
}

export function actorMaySeeHostDetails(tier) {
  const rank = DISCORD_ROLE_TIERS.indexOf(tier);
  return rank >= 0 && rank >= DISCORD_ROLE_TIERS.indexOf(HOST_VIEW_MIN_TIER);
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
// An absolute path ("/home/x/y"); "7777/udp" and "TCP/UDP" are left alone
// because a word character comes before the slash.
const ABSOLUTE_PATH = /(?<![\w/.:-])\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]*)*/g;

// Hides what only the Owner may see in command text: secrets, contact
// addresses and host paths. It does not touch IP addresses (see stripAddresses).
export function stripHostDetails(text) {
  return redact(String(text ?? ""))
    .replace(EMAIL, "<hidden>")
    .replace(ABSOLUTE_PATH, "<hidden>");
}

export function stripAddresses(text) {
  return String(text ?? "")
    .replace(URL_HOST, (_match, scheme) => `${scheme}<hidden>`)
    .replace(HOSTNAME, (token) => (looksLikeHostname(token) ? "<hidden>" : token))
    .replace(IPV6, "<hidden>")
    .replace(IPV4, "<hidden>");
}

// Everything below the Owner tier loses addresses and host names from free
// text; the Owner's text is untouched. Used by every route that returns raw
// command or log text.
export function scrubTextForTier(text, tier) {
  const value = String(text ?? "");
  return actorMaySeeAddresses(tier) ? value : stripAddresses(value);
}

export function scrubValueForTier(value, tier) {
  if (typeof value === "string") return scrubTextForTier(value, tier);
  if (Array.isArray(value)) return value.map((item) => scrubValueForTier(item, tier));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrubValueForTier(item, tier)]));
  return value;
}

export function portsOutputForTier(output, tier) {
  if (actorMaySeeAddresses(tier)) return String(output ?? "");
  const rows = [];
  const listeners = [];
  for (const line of String(output ?? "").split(/\r?\n/)) {
    const row = PORT_ROW.exec(line);
    if (row) { rows.push(`${row[1].trim()}  ${row[2]}`); continue; }
    const listener = LISTENER.exec(line);
    if (listener) listeners.push(`${listener[1]}  ${listener[2].trim()} ${listener[3]} on ${listener[4]} ${listener[5]}`);
  }
  const lines = ["Ports (server addresses are shown to the owner only)"];
  if (rows.length) lines.push("", "Endpoints:", ...rows);
  if (listeners.length) lines.push("", "Listeners:", ...listeners);
  // Belt and braces: nothing above should hold an address, but if a label ever
  // did, it must not reach a member.
  return stripAddresses(lines.join("\n"));
}

// `servers` and `db` are not port listings, so they are not rebuilt; any
// address in them is hidden below the address tier.
export function infraOutputForTier(operation, output, tier) {
  const view = operation === "ports"
    ? portsOutputForTier(output, tier)
    : (actorMaySeeAddresses(tier) ? String(output ?? "") : stripAddresses(output));
  return actorMaySeeHostDetails(tier) ? view : stripHostDetails(view);
}

// "OK   container dune-postgres" / "WAIT TCP 5432 postgres" / "FAIL UDP 7777 game"
const READINESS_ROW = /^(OK|WAIT|FAIL)\s+([A-Za-z0-9][A-Za-z0-9_ .()#-]{0,80}?)\s*$/;
// "Hagga_1   Current: always-on   Partitions: 1   Assigned: 1 Block: host-memory ..."
const MAP_ROW = /^([A-Za-z][A-Za-z0-9_-]{0,40})\s+Current:\s+([a-z-]{1,20})\s+Partitions:\s+(\d{1,4})\s+Assigned:\s+(\d{1,4})(\s+Block: host-memory)?(?:\s|$)/;

// The verdict line `dune ready` ends with ("READY: ...", "WARMING: ...", "NOT READY: ...").
const READINESS_VERDICT = /^(?:Overall: )?(READY|WARMING|NOT READY)(?::|\s*$)/;

const finish = (lines) => stripHostDetails(stripAddresses(lines.join("\n")));

// `dune ready` below Owner: the check rows (state and what was checked) and
// nothing else. Hint lines under a row, container log excerpts and any line
// shape not listed here are dropped, so new text cannot leak by default.
export function readinessOutputForTier(output, tier) {
  if (actorMaySeeHostDetails(tier)) return String(output ?? "");
  const rows = [];
  let verdict = "";
  for (const line of String(output ?? "").split(/\r?\n/)) {
    const row = READINESS_ROW.exec(line);
    if (row) { rows.push(`${row[1].padEnd(4)} ${row[2].trim()}`); continue; }
    const end = READINESS_VERDICT.exec(line);
    if (end) verdict = `Overall: ${end[1]}`;
  }
  if (verdict) rows.push("", verdict);
  return finish(rows.length ? rows : ["No readiness details to show."]);
}

// `dune maps list` below Owner: one row per map with its mode and partition
// counts; the host-memory figures on a blocked row are dropped.
export function mapStateLinesForTier(output, tier) {
  const text = String(output ?? "");
  if (actorMaySeeHostDetails(tier)) return text.split(/\r?\n/).filter(Boolean);
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const row = MAP_ROW.exec(line);
    if (row) rows.push(`${row[1]}  Current: ${row[2]}  Partitions: ${row[3]}  Assigned: ${row[4]}${row[5] ? "  Blocked: host memory" : ""}`);
  }
  return finish(rows).split(/\n/).filter(Boolean);
}
