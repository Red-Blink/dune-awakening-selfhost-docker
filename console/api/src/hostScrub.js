// Hiding host details in free text: the one place the rules live.
//
// Command output and log lines carry things only the Owner may see: network
// addresses and host names, absolute and relative paths, contact addresses and
// secrets. These functions replace them with "<hidden>". They are pure text in,
// text out, with no tier logic: the caller decides who gets the raw text.
//
//   hideAddresses(text)    IPv4, IPv6 in every written form, URL hosts (and any
//                          credentials in them) and dotted host names. Ports,
//                          clock times, versions and file names are kept.
//   hideHostDetails(text)  secrets (through redact), URLs (everything after the
//                          scheme), contact addresses and paths (absolute,
//                          "./x", "../x", "~/x", drive letters, UNC, quoted
//                          paths with spaces).
//   hideHostText(text)     both, addresses first.
//   hideHostValue(value)   the same over every string inside an object or array.
//
// Design rules, each pinned by test/hostScrub.test.js:
//   - Explicit boundaries (look-behind and look-ahead on named character
//     classes), never \b, so an address glued to a letter or an underscore is
//     still found.
//   - Every quantifier is bounded and no group repeats an ambiguous
//     sub-pattern, so a long run of word, hex or colon characters is scanned
//     once and never quadratically (the readiness log excerpts can be long).
//   - When unsure, hide: a false hide costs a few characters, a miss leaks.

import { redact } from "./redact.js";

export const HIDDEN = "<hidden>";

// ---- addresses --------------------------------------------------------------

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
// scheme://[user:pw@]host: the host (and any credentials) are hidden; the port
// and path stay for hideHostDetails to judge.
const URL_HOST = /\b([a-z][a-z0-9+.-]{1,15}:\/\/)(?:[^\s/?#@]{0,256}@)?(?:\[[0-9a-z:.%_-]{2,64}\]|[^\s/?#:[\]]{1,255})/gi;
// A dotted host name (db.internal.example.com). File names and versions are not
// host names: the last label must be letters and not a common file extension,
// and a name followed by "@" is the local part of a contact address.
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

export function hideAddresses(text) {
  return String(text ?? "")
    .replace(URL_HOST, (_match, scheme) => `${scheme}${HIDDEN}`)
    .replace(HOSTNAME, (token) => (looksLikeHostname(token) ? HIDDEN : token))
    .replace(IPV6, HIDDEN)
    .replace(IPV4, HIDDEN);
}

// ---- host details -----------------------------------------------------------

// Everything after "scheme://" (host, port, path, query), up to a space or quote.
const URL_ANY = /\b[a-z][a-z0-9+.-]{1,15}:\/\/(?:<hidden>|[^\s"'`<>]){1,2048}/gi;
// A contact address. Starts only at the start of a run of address characters, so
// a long run of word characters with no "@" is scanned once.
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,320}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,10}(?![A-Za-z0-9-])/g;

// Path characters: anything but white space, quotes, brackets and separators,
// so non-ASCII names are kept whole; a backslash-escaped space belongs to the path.
const SEG = "(?:[^\\s\"'`<>|*?,;:()\\[\\]{}\\\\]|\\\\ )";
// One path, then more of it across single spaces while the next word itself
// holds a separator ("/home/a b/c/d" is one path, "/tmp/x and more" is not).
// It is never extended into a port row such as "7777/udp".
const CONTINUE = `(?: (?=[^\\s]{0,256}[\\/\\\\])(?!\\d{1,5}\\/(?:udp|tcp)\\b)${SEG}+)*`;
const ABSOLUTE_PATH = new RegExp(`(?<![\\w/.~\\\\-])\\/(?!\\/)${SEG}+${CONTINUE}`, "g");
// "./x", "../x" and "~/x" ("~user/x" too).
const RELATIVE_PATH = new RegExp(`(?<![\\w/.~\\\\-])(?:\\.{1,2}|~[A-Za-z0-9._-]{0,32})\\/${SEG}+${CONTINUE}`, "g");
// "C:\Users\x", "C:/Users/x", "..\x", "~\x", and UNC "\\server\share\x".
const WINDOWS_SEG = "[^\\s\"'`<>|*?,;:()\\[\\]{}]";
const WINDOWS_PATH = new RegExp(`(?<![\\w\\\\/])(?:[A-Za-z]:[\\\\/]|(?:\\.{1,2}|~)\\\\)${WINDOWS_SEG}+`, "g");
const UNC_PATH = new RegExp(`(?<![\\w\\\\])\\\\\\\\${WINDOWS_SEG}+`, "g");
// A quoted path may hold spaces anywhere in it.
const QUOTED_PATH = /(["'`])(?:\/|~\/|\.{1,2}[/\\]|[A-Za-z]:[\\/]|\\\\)[^"'`\n]{0,512}\1/g;

export function hideHostDetails(text) {
  // URLs first: redact() rewrites a "token=..." in a query, and the result must
  // not cut the URL short.
  return redact(String(text ?? "").replace(URL_ANY, (url) => `${url.slice(0, url.indexOf("://") + 3)}${HIDDEN}`))
    .replace(QUOTED_PATH, (match) => `${match[0]}${HIDDEN}${match[0]}`)
    .replace(EMAIL, HIDDEN)
    .replace(UNC_PATH, HIDDEN)
    .replace(WINDOWS_PATH, HIDDEN)
    .replace(RELATIVE_PATH, HIDDEN)
    .replace(ABSOLUTE_PATH, HIDDEN);
}

export function hideHostText(text) {
  return hideHostDetails(hideAddresses(text));
}

export function hideHostValue(value) {
  if (typeof value === "string") return hideHostText(value);
  if (Array.isArray(value)) return value.map((item) => hideHostValue(item));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, hideHostValue(item)]));
  return value;
}
