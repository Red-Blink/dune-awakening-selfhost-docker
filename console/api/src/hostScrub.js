// Hiding host details in text and data: the one engine, used by every caller.
//
// Command output, log lines and response bodies carry things only the Owner may
// see: network addresses and host names, paths, contact addresses and secrets.
// This file finds them and replaces them. It is pure text in, text out (and
// value in, value out); the callers decide who gets the raw text:
//
//   src/integrations/discord/infraView.js   the Discord adapter, by the actor's tier
//   src/hostDataView.js                     every response body of the Console, by the session
//
// A caller picks a VIEW, which only chooses how a match is written (the marker,
// a path cut to its last name or hidden whole) and a few exceptions that belong
// to one surface (loopback addresses and the Console's own web paths stay in a
// response body, nothing stays in an adapter reply). The rules are the same.
//
//   ADAPTER VIEW   hideAddresses, hideHostDetails, hideHostText, hideHostValue
//   DATA VIEW      scrubHostText, scrubHostValue, setHostRoots
//
// What is found (every rule is pinned by test/hostScrubEngine.test.js):
//   addresses   IPv4 in every written form (dotted decimal, leading zeros and
//               octal, 0x hex, decimal and hex integers after "ip"/"host" or in a
//               URL), with a /prefix; IPv6 in every form, with a zone id and a
//               /prefix, found anywhere in a run of hex digits and colons.
//   host names  dotted names, and the host of every URL (user and password,
//               port and IPv6 brackets included); file:// URLs. BOTH views hide
//               any dotted name whose last label is letters (any script) or
//               punycode, unless the name is a known file (an extension on the
//               allow-list), a version, or, in the data view only, the value
//               of a known name field (see "The tradeoff" below).
//   contacts    e-mail addresses, found by walking out from each "@".
//   paths       absolute, relative (./x, ../x, ~/x, a/b/c.log), home, Windows
//               (with spaces), UNC, quoted, the Console's own directories.
//   secrets     through redact().
//
// Design rules:
//   - Deny by default for values: every string and every object key is scrubbed;
//     a value nested deeper than MAX_DEPTH is replaced, not passed through;
//     Buffers and typed arrays are decoded and scrubbed, not copied as numbers.
//   - Explicit boundaries (look-behind and look-ahead on named classes), never \b.
//   - Every quantifier is bounded and nothing re-scans a long run from each
//     start, so a megabyte of one character is scanned once.
//   - When unsure, hide: a false hide costs a few characters, a miss leaks. The
//     exceptions (versions, clock times, ports, file names) are written out.
//
// This file is shared by two pull request stacks and must stay byte-identical in
// both; test/hostScrubEngine.test.js is shared the same way.

import { isIPv6 } from "node:net";
import { redact } from "./redact.js";

export const HIDDEN = "<hidden>";
export const MAX_DEPTH = 24;

const EMPTY = Object.freeze(new Set());

export const ADAPTER_VIEW = Object.freeze({
  name: "adapter",
  address: HIDDEN,
  email: HIDDEN,
  path: HIDDEN,
  depth: HIDDEN,
  pathName: false,
  strictPaths: true,
  keepLoopback: false,
  gameAssets: false,
  nameFields: EMPTY,
  identifiers: false,
  publicHosts: false,
  urlPort: "keep",
  urlRest: "hide",
  secrets: true,
  dropFields: EMPTY
});

// The marker texts of the data view are read by pages and tests: do not change them.
export const DATA_VIEW = Object.freeze({
  name: "data",
  address: "[address hidden]",
  email: "[email hidden]",
  path: "",
  depth: "[hidden]",
  pathName: true,
  strictPaths: false,
  keepLoopback: true,
  gameAssets: true,
  // Keys whose string value is a player, guild or character name: the product shows them
  // to every tier. Only the dotted-name rule is lifted there (see "The tradeoff").
  nameFields: new Set(["name", "displayname", "charactername", "playername", "guildname", "ownername", "actorname", "leadername",
    "membername", "username", "charname", "clanname", "nickname"]),
  identifiers: true,
  publicHosts: true,
  urlPort: "hide",
  urlRest: "keep",
  secrets: true,
  // Fields that only name where the console is installed: a caller below the
  // Owner does not receive them at all, whatever the value.
  dropFields: new Set(["repoRoot", "installDir", "installDirectory"])
});

// ---- small helpers ----------------------------------------------------------

const isDigitCode = (code) => code >= 48 && code <= 57;
const isHexCode = (code) => (code >= 48 && code <= 57) || (code >= 97 && code <= 102) || (code >= 65 && code <= 70);

function lastName(path) {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.split(/[\\/]/).pop() || "";
}

const pathText = (path, view) => (view.pathName ? lastName(path) : view.path);

// ---- registered directories --------------------------------------------------

let installRoots = [];

// The console's own directories are host paths whatever they are called. Called
// once at start-up with the configured roots (absolute paths, any characters).
export function setHostRoots(roots) {
  installRoots = [...new Set((roots || [])
    .filter((root) => typeof root === "string" && root.length > 3 && /^(?:\/|[A-Za-z]:[\\/])/.test(root))
    .map((root) => root.replace(/[\\/]+$/, "")))]
    .sort((a, b) => b.length - a.length);
}

// `root`, and what follows it up to the end of the path, replaced. Plain string
// search, so a root with any characters in it is safe.
function cutInstallRoot(text, root, view) {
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
    const replacement = pathText(out.slice(at, end), view);
    out = out.slice(0, at) + replacement + out.slice(end);
    from = at + replacement.length;
  }
}

// ---- IPv4 -------------------------------------------------------------------

// Four dotted parts, each decimal (leading zeros are octal to a resolver), or 0x
// hex; an optional /prefix. Look-around instead of \b, so an address glued to a
// letter or an underscore is found; "1.2.3.4.5" and "2026.12.19" are not addresses.
const PART = "(?:0[xX][0-9a-fA-F]{1,8}|[0-9]{1,10})";
const IPV4 = new RegExp(`(?<![0-9.])${PART}(?:\\.${PART}){3}(?![0-9]|\\.[0-9])(?:/(?:3[0-2]|[12]?[0-9])(?![0-9]))?`, "g");
// A whole address written as one number, only where the text says it is an address.
const IPV4_INTEGER = /(?<![A-Za-z0-9_])(ip|addr|address|host|bind|listen|server)(\s{0,3}[:=]\s{0,3}|\s{1,3})(0[xX][0-9a-fA-F]{1,8}|[0-9]{8,10})(?![0-9A-Za-z.])/gi;
// A version string reads like an address ("v1.2.3.4"); only that spelling, an
// explicit "v" right before the number, is exempt, never an address in a private
// range, and never one whose first part is above 99: a version's major number is
// small, a public address ("v203.0.113.9") is not. The words "version", "ver" and
// "release" are not a label: "release: 51.38.1.1" is a public address, and a
// version written after a word ("version 5.15.0.1") is hidden, which is cosmetic.
// The tradeoff: "v34.1.2.3" is a version here and could be an address.
const VERSION_BEFORE = /(?:^|[^A-Za-z0-9])[vV]$/;

// True when the text just before `offset` is a "v". A window that starts inside
// a word never counts ("dev1.2.3.4" is not "v1.2.3.4").
function versionLabelBefore(whole, offset) {
  const from = Math.max(0, offset - 2);
  return VERSION_BEFORE.test((from === 0 ? "" : " ") + whole.slice(from, offset));
}

// Three-part private forms ("192.168.1", "172.16.5", "169.254.7"): a resolver reads
// the last part as the low 16 bits. The 10/8 form ("10.1.2") reads as a version
// and is left alone, and a version label spares none of these.
const IPV4_SHORT = /(?<![0-9.])(?:192\.168|169\.254|172\.(?:1[6-9]|2[0-9]|3[01]))\.[0-9]{1,3}(?![0-9]|\.[0-9])/g;
// "127.1" and "127.0.1" are loopback, but a bare "127.5" is a number: only after an address word.
const IPV4_SHORT_LOOPBACK = /(?<![A-Za-z0-9_])(ip|addr|address|host|bind|listen|server)(\s{0,3}[:=]\s{0,3}|\s{1,3})(127\.[0-9]{1,3}(?:\.[0-9]{1,3})?)(?![0-9A-Za-z.])/gi;

function partValue(part) {
  if (/^0[xX]/.test(part)) return parseInt(part, 16);
  if (/^0[0-7]+$/.test(part)) return parseInt(part, 8);
  return parseInt(part, 10);
}

function ipv4Values(parts) {
  const values = parts.map(partValue);
  return values.every((value) => Number.isFinite(value) && value >= 0 && value <= 255) ? values : null;
}

function privateOrLocal(values) {
  const [a, b] = values;
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

function ordinaryIpv4(values) {
  return values[0] === 127 || values.every((value) => value === 0);
}

function scrubIpv4(text, view) {
  if (!/[0-9]/.test(text)) return text;
  let out = text.replace(IPV4, (match, offset, whole) => {
    const slash = match.indexOf("/");
    const parts = (slash < 0 ? match : match.slice(0, slash)).split(".");
    // Up to three plain digits per part is always an address, even above 255
    // (when unsure, hide); longer or hex parts must also be valid bytes.
    const plain = parts.every((part) => /^[0-9]{1,3}$/.test(part));
    const values = ipv4Values(parts);
    if (!plain && !values) return match;
    if (view.keepLoopback && values && ordinaryIpv4(values)) return match;
    if (plain && slash < 0 && values && !privateOrLocal(values) && values[0] <= 99 && parts.every((part) => !/^0[0-9]/.test(part))
      && versionLabelBefore(whole, offset)) return match;
    return view.address;
  });
  out = out.replace(IPV4_SHORT, view.address);
  out = out.replace(IPV4_SHORT_LOOPBACK, (match, word, separator, short) => (view.keepLoopback ? match : `${word}${separator}${view.address}`));
  if (/(?:ip|addr|address|host|bind|listen|server)/i.test(out)) {
    out = out.replace(IPV4_INTEGER, (match, word, separator, number) => (partValue(number) <= 0xFFFFFFFF
      ? `${word}${separator}${view.address}` : match));
  }
  return out;
}

// ---- IPv6 -------------------------------------------------------------------

// `a.b.c.d` at text[i], one to three digits per part: its end, or -1.
function ipv4TailEnd(text, i, limit) {
  let j = i;
  for (let part = 0; part < 4; part += 1) {
    const start = j;
    while (j < limit && j - start < 3 && isDigitCode(text.charCodeAt(j))) j += 1;
    if (j === start) return -1;
    if (part < 3) {
      if (text[j] !== ".") return -1;
      j += 1;
    }
  }
  return j < limit && isDigitCode(text.charCodeAt(j)) ? -1 : j;
}

// The places an address that starts at `start` could end, in order: after each
// group, after "::", after a dotted IPv4 tail. Nothing here decides validity;
// node's own parser does that, on at most a few candidates per start.
function ipv6Ends(text, start, limit) {
  const ends = [];
  let i = start;
  let groups = 0;
  let compressed = false;
  if (text[i] === ":") {
    if (text[i + 1] !== ":") return ends;
    compressed = true;
    i += 2;
    ends.push(i);
  }
  for (;;) {
    let j = i;
    while (j < limit && j - i < 4 && isHexCode(text.charCodeAt(j))) j += 1;
    if (j === i) break;
    if (text[j] === ".") {
      const tail = ipv4TailEnd(text, i, limit);
      if (tail > 0) { ends.push(tail); break; }
    }
    groups += 1;
    ends.push(j);
    i = j;
    if (groups >= 8 || j >= limit) break;
    if (text[i] !== ":") break;
    if (text[i + 1] === ":") {
      if (compressed) break;
      compressed = true;
      i += 2;
      ends.push(i);
    } else {
      i += 1;
    }
  }
  return ends;
}

const ZONE = /^%[0-9A-Za-z._~-]{1,32}/;
const IPV6_PREFIX = /^\/(?:12[0-8]|1[01][0-9]|[1-9]?[0-9])(?![0-9])/;

// Every IPv6 address in `text`, wherever it sits: after a letter, a colon, a
// dot, a bracket, in the middle of a run of hex digits. Each colon is tried as
// the start of at most one candidate.
function scrubIpv6(text, view) {
  if (!text.includes(":")) return text;
  let out = "";
  let copied = 0;
  let pos = 0;
  const length = text.length;
  while (pos < length) {
    const colon = text.indexOf(":", pos);
    if (colon < 0) break;
    pos = colon + 1;
    let start = colon;
    while (start > copied && colon - start < 4 && isHexCode(text.charCodeAt(start - 1))) start -= 1;
    if (text[start] === ":" && text[start + 1] !== ":") continue;
    const limit = Math.min(length, start + 46);
    const ends = ipv6Ends(text, start, limit);
    for (let index = ends.length - 1; index >= 0; index -= 1) {
      const candidate = text.slice(start, ends[index]);
      if (candidate.length < 3 || !/[0-9]/.test(candidate) || !isIPv6(candidate)) continue;
      let end = ends[index];
      // "v6:2001:db8:..." read from the "6" is nine groups long: the address starts
      // at the next colon, so a candidate the text carries on past is not one.
      if (text[end] === ":" && isHexCode(text.charCodeAt(end + 1))) break;
      const rest = text.slice(end, end + 40);
      const zone = ZONE.exec(rest);
      if (zone) end += zone[0].length;
      const prefix = IPV6_PREFIX.exec(text.slice(end, end + 5));
      if (prefix) end += prefix[0].length;
      if (view.keepLoopback && (candidate === "::1" || candidate === "::") && end === ends[index]) { pos = end; break; }
      out += text.slice(copied, start) + view.address;
      copied = end;
      pos = end;
      break;
    }
  }
  return copied === 0 ? text : out + text.slice(copied);
}

// ---- host names and URLs ------------------------------------------------------

// A dotted host name (db.internal.example.com). File names and versions are not
// host names: the last label must be letters and not a common file extension,
// and a name followed by "@" is the local part of a contact address. Labels are
// letters (any script), digits, "-" and, except in the last one, "_" ("my_host",
// "_dmarc"); a name is found after ".", "/", "*" or "=" too ("*.example.org",
// "//cdn.example.com", "Domain=.example.com"), but not inside a longer word.
const LABEL = "[\\p{L}\\p{N}_-]{1,63}";
const LAST_LABEL = "[\\p{L}\\p{N}-]{1,63}";
const HOSTNAME = new RegExp(`(?<![\\p{L}\\p{N}_@-])${LABEL}(?:\\.${LABEL}){0,9}\\.${LAST_LABEL}(?![\\p{L}\\p{N}-])(?!@)`, "giu");
// THE TRADEOFF. Dotted names are the one place where telling a host from anything else
// is a guess: "mc.example.games", "nas.home", "redis.default.svc" and "dune.us" are hosts,
// "main.rs" and "Dockerfile.dev" are files, "Sand.Walker.me" is a player. Any list of
// top-level domains is out of date the day it is written, so there is none. The rule, in
// BOTH views, is deny by default:
//   - a dotted name whose LAST label is letters (any script, 2 to 24 of them) or punycode
//     is HIDDEN, unless it is a known file (the last label is in FILE_EXTENSIONS), a
//     version ("v1.2.beta": at least two numbers, then a release word such as beta or
//     final; "163.com" and "360.cn" are hosts), or (data view) the value of a name field;
//   - a last label that is a host suffix in daily use or names an environment ("ai", "app", "dev", "example",
//     "local", "test", "info", "co", "default", "production", "staging", "development", "core"...) is a file only
//     as one of the FULL names listed in FILE_FULL_NAMES ("Dockerfile.dev", ".env.example", "config.local",
//     "package.info", ".env.production", "docker-compose.override"): "backup-nas.local", "main-pc.local",
//     "build1.dev", "deploy.dev", "redis.default" and "db.production" are hosts, whatever the first word is;
//   - a last label that is a file type and also a top-level domain ("pl", "rs", "md", "sh", "py", "cc", "so", "zip",
//     "mov", "tf", "mk", "pm", "properties", "pid", "map", "java", "data"...) is a file only as "name.ext" with a
//     known file name ("main.rs", "run.sh", "backup.zip"), or for zip, save and data a known stem with a date or a
//     number ("backup-2026-12-01.zip", "save_3.zip"); never alone ("mc.example.pl", "play.md", "nas.sh", "box.zip"
//     are hidden). The cost: "notes.md" or "nas.sh" in free text shows "[address hidden]" below the Owner;
//     a host that shows is a leak;
//   - names with digits or "-" in the last label ("v1.2.3", "x.k8s") are not host names here.
// What it costs, stated plainly: free text and object keys that carry a name like
// "Sand.Walker.me", "Foo.app", "Spice.Co", "player.id", "config.name" or "Rifle.Rifle" show
// "[address hidden]" below the Owner. That is cosmetic; a host that shows is a leak. To keep the
// product readable, the DATA view lifts only this rule for the value of a name field (NAME
// fields below: name, displayName, guildName, characterName and the like, by key), and only for a
// value that is not otherwise an address, a path, a URL or an e-mail address (those are still
// cut). Game asset paths ("/Game/...", "/Script/...", "/Engine/...": Package.Object) stay in
// the data view. A name glued to "_" is a column or field path, not a host, when its last label is a
// field word ("item.is_active") or its first is a one-letter table alias ("p.character_name"); "db.corp_net"
// is hidden (data view only; the adapter hides all of them). A game asset ends at ":" and "=".
// Adding a file type: add it to FILE_EXTENSIONS; a word that is also a top-level domain
// (check the IANA list) goes to FILE_TYPE_TLDS instead (or HOST_SUFFIXES for a host suffix), and its usual file names to FILE_BASENAMES.
const FILE_EXTENSIONS = new Set(["js", "mjs", "cjs", "ts", "tsx", "jsx", "json", "jsonc", "log", "mdx", "txt", "yml", "yaml", "bash", "zsh", "pyc", "go", "rb", "cpp",
  "cxx", "hpp", "hxx", "cs", "kt", "kts", "hs", "ex", "exs", "vb", "hh", "el", "jl", "php", "swift", "scala", "lua", "vue", "svelte", "dylib", "conf", "cfg", "ini",
  "toml", "sql", "psql", "pgdump", "ddl", "db", "sqlite", "sqlite3", "wal", "shm", "lock", "sock", "png", "jpg", "jpeg", "gif", "webp", "ico", "bmp", "psd", "svg",
  "html", "htm", "css", "scss", "sass", "less", "xml", "xsd", "xsl", "rss", "csv", "tsv", "tar", "gz", "tgz", "bz2", "xz", "zst", "rar", "7z", "bak", "env", "exe",
  "dll", "bin", "min", "class", "jar", "war", "pak", "ps1", "psm1", "psd1", "bat", "cmd", "pem", "key", "crt", "csr", "cer", "tmp", "temp", "out", "err", "diff",
  "patch", "service", "timer", "socket", "mount", "automount", "slice", "scope", "swap", "path", "backup", "dump", "sav", "old", "orig", "rej", "swp", "dat", "iso",
  "img", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "uasset", "umap", "ucas", "utoc", "bson", "tfstate", "hcl", "j2", "tpl", "tmpl", "erb", "ejs", "hbs",
  "sample", "template", "dist", "snap", "trace", "dmp", "mp3", "mp4", "webm", "wav",
  "ogg", "woff", "woff2", "ttf", "otf", "eot", "whl", "gem", "rpm", "deb", "msi", "dmg", "apk", "ipa", "pkg", "nupkg", "gradle", "cmake", "proto", "graphql", "gql",
  "wasm", "ipynb", "rst", "adoc", "tex", "bib"]);
// Two kinds of last label are not a file by themselves.
//   HOST_SUFFIXES: words a host ends in every day (local, dev, app, ai, co, info, test, example) and words that name an
//   environment or a namespace ("redis.default", "db.production", "app.staging", "svc.core"). Only a full name listed in
//   FILE_FULL_NAMES is a file: a generic first word ("backup", "main", "build", "deploy") does not make "backup-nas.local",
//   "main-pc.local", "build1.dev" or "deploy.dev" a file.
//   FILE_TYPE_TLDS: file types that are also top-level domains (pl, rs, md, sh, zip, cc, py, so, mov, tf, mk, pm...):
//   a file next to a known file name ("main.rs", "run.sh"), or a known stem and a date or number for an archive
//   ("backup-2026-12-01.zip", "save_3.zip"), and a host everywhere else.
const HOST_SUFFIXES = new Set(["ai", "app", "dev", "example", "local", "test", "info", "co", "default", "defaults", "override", "production", "development",
  "staging", "core"]);
const FILE_TYPE_TLDS = new Set(["md", "sh", "fish", "py", "pl", "pm", "rs", "cc", "so", "properties", "pid", "zip", "map", "java", "target", "save", "data", "tf",
  "prod", "mov", "mk"]);
const FILE_BASENAMES = new Set(["dockerfile", "makefile", "env", "config", "configuration", "settings", "appsettings", "application", "docker-compose", "compose",
  "package", "package-lock", "readme", "license", "changelog", "secrets", "gameusersettings", "caddyfile", "vite", "webpack", "tsconfig", "jest", "eslint",
  "prettier", "babel", "icon", "logo", "favicon", "main", "lib", "mod", "build", "index", "setup", "run", "start", "stop", "restart", "install", "uninstall",
  "update", "upgrade", "deploy", "entrypoint", "init", "boot", "backup", "restore", "save", "saves", "world", "dump", "snapshot", "release", "script", "bundle",
  "manifest", "contributing", "security", "notice", "authors", "user-engine"]);
// Full names (two labels) that are files although the last label is a host suffix. A name not listed here is a host.
const FILE_FULL_NAMES = new Set([
  ...["dockerfile", "docker-compose", "compose", "env", "config", "settings", "appsettings", "secrets", "caddyfile", "gameusersettings", "application"]
    .flatMap((name) => ["example", "local", "dev", "test"].map((suffix) => `${name}.${suffix}`)),
  ...["env", "config", "settings", "appsettings", "application", "docker-compose", "compose", "secrets", "gameusersettings"]
    .flatMap((name) => ["default", "defaults", "override", "production", "development", "staging"].map((suffix) => `${name}.${suffix}`)),
  "package.info", "icon.ai", "logo.ai", "favicon.ai"
]);
// A column or field path glued to "_" that is not a host (data view): a field word as the last label ("item.is_active"),
// or a one-letter table alias ("p.character_name"). "db.corp_net" is neither: it is hidden.
const FIELD_WORDS = new Set(["id", "is", "in", "to", "as", "at", "by", "no", "my", "it", "do", "so", "on", "or", "be", "we", "up", "us", "if", "of", "an", "am"]);
// Game asset paths ("/Game/Items/Rifle.Rifle"): Package.Object, not host names. Data view only.
const GAME_ASSET = "\\/(?:Game|Script|Engine)\\/(?![^\\s\"'`<>|,;:=()\\[\\]{}]{0,1024}\\.\\.)[^\\s\"'`<>|,;:=()\\[\\]{}]{0,1024}";
const HOSTNAME_OR_ASSET = new RegExp(`(${GAME_ASSET})|${HOSTNAME.source}`, "giu");
// Third-party services the Console itself names or links to: not host details.
// Only the data view keeps them; an adapter reply never does.
const PUBLIC_HOSTS = ["discord.com", "discordapp.com", "discord.gg", "github.com", "githubusercontent.com", "tailscale.com",
  "steampowered.com", "steamcommunity.com", "funcom.com", "docker.com", "docker.io", "ghcr.io", "npmjs.com", "nodejs.org"];

function isPublicHost(host) {
  return PUBLIC_HOSTS.some((name) => host === name || host.endsWith(`.${name}`));
}

const NOT_A_HOST_LAST = /^\p{L}{2,24}$/u;

// A known file name, as it is written ("backup", "main"), or for an archive a known stem with a date or a number
// ("backup-2026-12-01", "backup20261201", "save_3"). Anything else after the stem ("backup-nas", "main-pc", "build1")
// is a name somebody chose, and a host looks like that.
const ARCHIVE_LABEL = /^([a-z][a-z-]{0,30}?)[-_]?([0-9]{1,8}(?:[-_][0-9]{1,8}){0,5})$/;
const ARCHIVE_LAST = new Set(["zip", "save", "data"]);
function knownBasename(label, last) {
  if (FILE_BASENAMES.has(label)) return true;
  if (!ARCHIVE_LAST.has(last)) return false;
  const match = ARCHIVE_LABEL.exec(label);
  return match !== null && FILE_BASENAMES.has(match[1]);
}

// A file name: a known extension, a listed full name, or a file-type word that is also a top-level domain right after a
// known file name (two labels only). Words a host is often called ("server", "game", "app", "test", "user") are not file names here.
function fileShaped(labels) {
  const last = labels[labels.length - 1];
  if (FILE_EXTENSIONS.has(last)) return true;
  // Only "name.ext": with three labels or more it is a host ("app.example.dev", "backup.nas.zip").
  if (labels.length !== 2) return false;
  if (HOST_SUFFIXES.has(last)) return FILE_FULL_NAMES.has(labels.join("."));
  return FILE_TYPE_TLDS.has(last) && knownBasename(labels[0], last);
}

// "v1.2.beta", "1.0.0.final": at least two numbers, then one release word. A single number in front
// is a host ("163.com", "360.cn", "1688.com"), and so is any other last label.
const RELEASE_WORDS = new Set(["alpha", "beta", "rc", "final", "snapshot", "stable", "preview", "nightly", "canary", "pre", "release", "ga"]);
function versionShaped(labels) {
  const numbers = labels.slice(0, -1);
  return numbers.length >= 2 && numbers.every((label) => /^v?[0-9]{1,9}$/.test(label)) && RELEASE_WORDS.has(labels[labels.length - 1]);
}

function hostnameHidden(token, view, next) {
  const lower = token.toLowerCase();
  if (view.publicHosts && isPublicHost(lower)) return false;
  const labels = lower.split(".");
  const last = labels[labels.length - 1];
  if (!NOT_A_HOST_LAST.test(last) && !last.startsWith("xn--")) return false;
  if (versionShaped(labels)) return false;
  // "p.character_name", "item.is_active": a field path that runs on into "_", not a host.
  if (view.identifiers && next === "_" && (FIELD_WORDS.has(last) || (labels.length === 2 && labels[0].length === 1))) return false;
  return !fileShaped(labels);
}

function scrubHostnames(text, view, steps) {
  if (!text.includes(".") || steps.names) return text;
  if (!view.gameAssets) {
    return text.replace(HOSTNAME, (token, offset, whole) => (hostnameHidden(token, view, whole[offset + token.length]) ? view.address : token));
  }
  return text.replace(HOSTNAME_OR_ASSET, (token, asset, ...rest) => {
    if (asset) return token;
    const offset = rest[0];
    const whole = rest[1];
    return hostnameHidden(token, view, whole[offset + token.length]) ? view.address : token;
  });
}

// scheme://anything up to a space or quote.
// A marker already written into the text belongs to the URL ("http://<hidden>").
const URL_ANY = /(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]{1,15}:\/\/(?:<hidden>|\[address hidden\]|[^\s"'`<>]){0,2048}/g;
const MARKERS = new Set(["<hidden>", "[address hidden]"]);
const URL_TRAILING = /[.,;:!?)\]}]+$/;

// The authority of a URL: user and password, host, port.
function splitAuthority(rest) {
  const stop = rest.search(/[/?#]/);
  const end = stop < 0 ? rest.length : stop;
  const at = rest.slice(0, end).lastIndexOf("@");
  const hostPort = rest.slice(at + 1, end);
  let host = hostPort;
  let port = "";
  const bracket = /^\[[^\]]{0,64}\]/.exec(hostPort);
  if (bracket) {
    host = bracket[0];
    port = hostPort.slice(host.length);
  } else {
    const colon = hostPort.lastIndexOf(":");
    if (colon >= 0 && /^:[0-9]{0,5}$/.test(hostPort.slice(colon))) { host = hostPort.slice(0, colon); port = hostPort.slice(colon); }
  }
  return { host, port, userinfo: at >= 0, tail: rest.slice(end) };
}

// Schemes whose "authority" is a host on a network. Others ("otpauth://totp/...", "steam://...")
// put a name or a verb there; the data view, which keeps the rest of a URL, leaves those alone.
const NETWORK_SCHEMES = new Set(["http", "https", "ws", "wss", "ftp", "ftps", "sftp", "ssh", "git", "smb", "ldap", "ldaps", "rtsp", "rtmp",
  "tcp", "udp", "postgres", "postgresql", "mysql", "mariadb", "mongodb", "redis", "rediss", "amqp", "amqps", "nats", "kafka", "mqtt", "mqtts",
  "jdbc", "file", "telnet", "vnc", "rdp", "grpc", "grpcs", "imap", "imaps", "pop3", "pop3s", "smtp", "smtps", "nfs", "cifs", "ntp", "syslog",
  "dns", "rsync", "scp", "zmq", "etcd", "consul", "couchdb", "memcached", "clickhouse", "influx", "cassandra", "tls", "ssl", "quic", "h2"]);
// Any other scheme with a numeric port in its authority ("custom://worker-3:9000/x") names a network host too.
const PORT_AUTHORITY = /^(?:[^@/?#\s]*@)?(?:\[[^\]]{1,64}\]|[^@/?#\s:]{1,255}):[0-9]{1,5}(?=[/?#]|$)/;

function scrubUrl(url, view, steps) {
  const separator = url.indexOf("://");
  const scheme = url.slice(0, separator + 3);
  const rest = url.slice(separator + 3);
  if (view.urlRest === "keep" && !NETWORK_SCHEMES.has(scheme.slice(0, -3).toLowerCase()) && !PORT_AUTHORITY.test(rest)) {
    return `${scheme}${scrubPlain(rest, view, { details: steps.details, addresses: steps.addresses })}`;
  }
  if (steps.details && view.urlRest === "hide") return `${scheme}${view.address}`;
  if (!steps.addresses) return url;
  const { host, port, userinfo, tail } = splitAuthority(rest);
  const secrets = steps.details && view.secrets;
  if (host && !userinfo && MARKERS.has(host)) return secrets ? redact(url) : url;
  if (host && !userinfo && view.publicHosts && isPublicHost(host.toLowerCase())) {
    // The host is the Console's own link target and stays; the query and the fragment are text like any other.
    const cut = tail.search(/[?#]/);
    const kept = cut < 0 ? url : url.slice(0, url.length - tail.length + cut) + scrubPlain(tail.slice(cut), view, steps);
    return secrets ? redact(kept) : kept;
  }
  // A file: URL names a path on the host: it is cut like any other path.
  const file = scheme.toLowerCase() === "file://";
  let keptTail = scrubPlain(tail, view, { details: file && steps.details, addresses: true });
  if (secrets && !file) keptTail = redact(keptTail);
  const keptPort = view.urlPort === "keep" ? port : "";
  return `${scheme}${host || userinfo ? view.address : ""}${keptPort}${keptTail}`;
}

// ---- contact addresses ----------------------------------------------------------

const EMAIL_LOCAL = /[\p{L}\p{N}._%+'=&*/!#$?^`{|}~-]/u;
const EMAIL_DOMAIN = /[\p{L}\p{N}.-]/u;

// E-mail addresses, found by walking out from each "@" (bounded, linear): Unicode
// letters in the local part, a quoted local part, and a domain with no dot
// ("user@localhost"). No pattern backtracks over a long run of word characters.
function scrubEmails(text, view) {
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
    out += text.slice(copied, left) + view.email;
    copied = right;
    from = right;
  }
  return copied === 0 ? text : out + text.slice(copied);
}

// ---- paths ------------------------------------------------------------------------

// Any absolute or relative path, without whitespace in its last segment. Segments
// before the last may hold single spaces ("/home/my user/dune"), but never end
// with one, so "see /home/x then /var/y" is two paths.
const SEG_STOP = "\\s\"'`<>|,;()\\[\\]{}";
const INNER_SEGMENT = `[^/\\\\\\n\\r"'\`<>|;()\\[\\]{}]{0,120}[^/\\\\${SEG_STOP}]`;
const LAST_SEGMENT = `[^${SEG_STOP}]{0,1024}`;
// Web paths of the console and game asset paths are not host paths (data view).
// A game asset path with a ".." anywhere in it is not one: "/Game/../home/x" walks out of the game folder.
const NOT_HOST_PATH = `(?!(?:api|assets|auth|static|addon-test-preview)(?:/|$))(?!(?:Game|Script|Engine)(?:/|$)(?![^${SEG_STOP}]{0,1024}\\.\\.))`;
// Roots that are host paths even as a single segment ("/dune", "/proc").
const SINGLE_ROOTS = "home|root|opt|srv|var|mnt|media|data|tmp|usr|etc|run|Users|volume\\d*|storage|dune|backup|backups|app|proc|sys|dev|bin|sbin|lib|lib64|boot|snap|nix|workspace|work|code|runtime|docker|games|steam|secrets|scripts";
const POSIX_PATH = new RegExp(
  `(?<![\\w.~/\\\\$%-])(?:/(?:${SINGLE_ROOTS})(?![\\w-])(?:/(?:(?:${INNER_SEGMENT})/){0,64}${LAST_SEGMENT})?|/${NOT_HOST_PATH}[^/\\\\${SEG_STOP}]{1,255}/(?:(?:${INNER_SEGMENT})/){0,64}${LAST_SEGMENT})`,
  "g"
);
// Adapter replies: any "/x" is a host path, and a path continues across single
// spaces while the next word itself holds a separator ("/home/a b/c/d" is one
// path, "/tmp/x and more" is not). Never extended into a port row ("7777/udp").
const STRICT_SEG = "(?:[^\\s\"'`<>|*?,;:()\\[\\]{}\\\\]|\\\\ )";
const STRICT_CONTINUE = `(?: (?=[^\\s]{0,256}[\\/\\\\])(?!\\d{1,5}\\/(?:udp|tcp)\\b)${STRICT_SEG}{1,1024}){0,64}`;
const STRICT_ABSOLUTE = new RegExp(`(?<![\\w/.~\\\\-])\\/(?!\\/)${STRICT_SEG}{1,1024}${STRICT_CONTINUE}`, "g");
const STRICT_RELATIVE = new RegExp(`(?<![\\w/.~\\\\-])(?:\\.{1,2}|~[A-Za-z0-9._-]{0,32})\\/${STRICT_SEG}{1,1024}${STRICT_CONTINUE}`, "g");
// "C:\Program Files\Dune\x" (spaces in the folders), "C:/Users/x".
const WINDOWS_PATH = new RegExp(`(?<![\\w])[A-Za-z]:[\\\\/](?:(?:${INNER_SEGMENT})[\\\\/]){0,64}${LAST_SEGMENT}`, "g");
// "..\x" and "~\x", and UNC "\\server\share\x".
const WINDOWS_SEG = "[^\\s\"'`<>|*?,;:()\\[\\]{}]";
const WINDOWS_RELATIVE = new RegExp(`(?<![\\w\\\\/])(?:\\.{1,2}|~)\\\\${WINDOWS_SEG}{1,1024}`, "g");
const UNC_PATH = new RegExp(`(?<![\\w\\\\])\\\\\\\\${WINDOWS_SEG}{1,1024}`, "g");
// "//nas/share/dir": a share written with forward slashes. "//cdn.example.com" (no share) is a host name, and "// text" a comment.
const SLASH_UNC = new RegExp(`(?<![\\w/.~:\\\\-])//[^\\s/\\\\"'\`<>|,;()\\[\\]{}]{1,255}/${LAST_SEGMENT}`, "g");
// "~/dune", "~user/x", "./runtime/x", "../x", and the stack's own relative layout.
// After a ":" the path is the part of "host:path" and "user@host:~/dir" (scp, rsync): a "~/", "./" or "../" prefix, or a
// directory of the stack's layout, right behind a word character, a dot or a "-" and the colon.
const RELATIVE_PATH = /(?<![\w./~\\-]|::)(?:~[A-Za-z0-9._-]{0,32}|\.{1,2})\/[^\s"'`<>|,;()[\]{}]{1,1024}|(?<![\w./~\\-]|::)(?:runtime|scripts|secrets|generated|backups?|config|logs?|data|console|volumes|pgdata)\/[^\s"'`<>|,;()[\]{}]{1,1024}/g;
// "relative/path/file.log": segments, then a file name with an extension.
const FILE_PATH = /(?<![\w./~\\-]|::)[\w.-]{1,255}(?:\/[\w.-]{1,255}){1,64}\.[A-Za-z][A-Za-z0-9]{0,7}(?![\w/.-])/g;
// A quoted path may hold spaces anywhere in it.
const QUOTED_PATH = /(["'`])(?:\/|~\/|\.{1,2}[/\\]|[A-Za-z]:[\\/]|\\\\)[^"'`\n]{0,512}\1/g;

function scrubPaths(text, view) {
  if (!text.includes("/") && !text.includes("\\")) return text;
  const sub = (path) => pathText(path, view);
  let out = text;
  // Adapter replies: a quoted path may hold spaces anywhere, and every "/x" is a path.
  if (view.strictPaths) out = out.replace(QUOTED_PATH, (match) => `${match[0]}${pathText(match.slice(1, -1), view)}${match[0]}`);
  out = out.replace(UNC_PATH, sub).replace(SLASH_UNC, sub).replace(WINDOWS_PATH, sub).replace(WINDOWS_RELATIVE, sub);
  if (view.strictPaths) out = out.replace(STRICT_RELATIVE, sub).replace(STRICT_ABSOLUTE, sub);
  return out.replace(POSIX_PATH, sub).replace(RELATIVE_PATH, sub).replace(FILE_PATH, sub);
}

// ---- the pipeline -------------------------------------------------------------------

// A text piece with no URL in it. IPv6 addresses first (a "/64" after one is
// theirs, not a path), then directories, contact addresses and paths (a path is
// cut whole before an address inside it is looked at), then host names and IPv4.
function scrubPlain(text, view, steps) {
  if (text === "") return text;
  let out = text;
  if (steps.addresses) out = scrubIpv6(out, view);
  if (steps.details) {
    if (view.secrets) out = redact(out);
    if (installRoots.length) out = installRoots.reduce((acc, root) => cutInstallRoot(acc, root, view), out);
    out = scrubEmails(out, view);
    out = scrubPaths(out, view);
  }
  if (steps.addresses) {
    out = scrubHostnames(out, view, steps);
    out = scrubIpv4(out, view);
  }
  return out;
}

// `steps` says what to do: { addresses, details }. URLs are cut out first and
// written by scrubUrl, so a path rule never reads into a URL and a secret in a
// query cannot cut the URL short.
export function scrubText(text, view, steps = { addresses: true, details: true }) {
  if (typeof text !== "string" || text === "") return text;
  if (!text.includes("://")) return scrubPlain(text, view, steps);
  let out = "";
  let copied = 0;
  for (const match of text.matchAll(URL_ANY)) {
    const trailing = URL_TRAILING.exec(match[0]);
    const url = trailing ? match[0].slice(0, trailing.index) : match[0];
    out += scrubPlain(text.slice(copied, match.index), view, steps) + scrubUrl(url, view, steps);
    copied = match.index + url.length;
  }
  return out + scrubPlain(text.slice(copied), view, steps);
}

// ---- values -----------------------------------------------------------------------------

function bytesAsText(value) {
  return value instanceof ArrayBuffer
    ? Buffer.from(value).toString("utf8")
    : Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("utf8");
}

// A string under a known name field ("displayName", "guild_name"): the dotted-name rule is lifted for it.
function isNameField(view, key, item) {
  return view.nameFields.size > 0 && typeof item === "string" && view.nameFields.has(key.toLowerCase().replace(/[_\s-]/g, ""));
}

// Every string (and key) inside `value`, scrubbed. Arrays and objects are copied
// only where something changed, so a cached body is never altered. Past
// MAX_DEPTH the subtree is replaced. Buffers and typed arrays become scrubbed text.
export function scrubValue(value, view, steps = { addresses: true, details: true }, depth = 0) {
  if (typeof value === "string") return scrubText(value, view, steps);
  if (!value || typeof value !== "object") return value;
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return scrubText(bytesAsText(value), view, steps);
  if (depth >= MAX_DEPTH) return view.depth;
  if (Array.isArray(value)) {
    let copy = null;
    value.forEach((item, index) => {
      const next = scrubValue(item, view, steps, depth + 1);
      if (next !== item) { copy ||= value.slice(); copy[index] = next; }
    });
    return copy || value;
  }
  if (typeof value.toJSON === "function") return scrubValue(value.toJSON(), view, steps, depth + 1);
  const entries = Object.entries(value).filter(([key, item]) => !(view.dropFields.has(key) && typeof item === "string"));
  const dropped = entries.length !== Object.keys(value).length;
  const pairs = entries.map(([key, item]) => [scrubText(key, view, steps), scrubValue(item, view, isNameField(view, key, item) ? { ...steps, names: true } : steps, depth + 1)]);
  if (!dropped && pairs.every(([key, item], index) => key === entries[index][0] && item === entries[index][1])) return value;
  const copy = {};
  for (const [key, item] of pairs) {
    // Two keys that scrub to the same name must not overwrite each other, and a
    // key called "__proto__" is data, not a prototype.
    let target = key;
    for (let n = 2; Object.hasOwn(copy, target); n += 1) target = `${key}#${n}`;
    Object.defineProperty(copy, target, { value: item, enumerable: true, writable: true, configurable: true });
  }
  return copy;
}

// ---- the adapter's names ----------------------------------------------------------------------

const ADDRESSES = Object.freeze({ addresses: true, details: false });
const DETAILS = Object.freeze({ addresses: false, details: true });
const BOTH = Object.freeze({ addresses: true, details: true });

// IPv4, IPv6 in every written form, URL hosts (and any credentials in them) and
// dotted host names. Ports, clock times, versions and file names are kept.
export const hideAddresses = (text) => scrubText(String(text ?? ""), ADAPTER_VIEW, ADDRESSES);
// Secrets (through redact), URLs (everything after the scheme), contact addresses
// and paths (absolute, "./x", "../x", "~/x", drive letters, UNC, quoted paths).
export const hideHostDetails = (text) => scrubText(String(text ?? ""), ADAPTER_VIEW, DETAILS);
export const hideHostText = (text) => scrubText(String(text ?? ""), ADAPTER_VIEW, BOTH);
export const hideHostValue = (value) => scrubValue(value, ADAPTER_VIEW, BOTH);

// ---- the data view's names ------------------------------------------------------------------------

export const scrubHostText = (text) => scrubText(text, DATA_VIEW, BOTH);
export const scrubHostValue = (value) => scrubValue(value, DATA_VIEW, BOTH);

// ---- the Owner's own view of an adapter reply ---------------------------------------------
//
// The response choke scrubs every body for everyone but the Owner's browser session, and an
// adapter reply carries no session. A reply built for an Owner ACTOR is marked here by the one
// place that knows the actor's tier (the adapter route handler); the choke passes a marked body
// as it is. The mark is a private symbol (not Symbol.for, not exported) on the top-level object,
// so it is not part of the JSON text and no client or other module can name it: anything
// unmarked is scrubbed as a non-Owner body.
const OWNER_ACTOR_VIEW = Symbol("host-view: owner-actor");

export function markOwnerActor(body) {
  if (body === null || typeof body !== "object") return body;
  // A marked shallow copy, never the object itself: a provider may hand out the same object to
  // every caller, and a mark left on it would reach the next, lower-tier caller.
  const marked = Array.isArray(body) ? [...body] : { ...body };
  Object.defineProperty(marked, OWNER_ACTOR_VIEW, { value: true, enumerable: false, configurable: false });
  return marked;
}

// An OWN property is required, so an object that only inherits from a marked body is not one.
export function isOwnerActorBody(body) {
  return body !== null && typeof body === "object" && Object.getOwnPropertyDescriptor(body, OWNER_ACTOR_VIEW)?.value === true;
}
