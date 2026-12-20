// The one host-detail engine (src/hostScrub.js), through both of its views. This
// file is shared by the two pull request stacks that use the engine and must stay
// byte-identical in both. It imports nothing but the engine.
import assert from "node:assert/strict";
import test from "node:test";
import {
  ADAPTER_VIEW, DATA_VIEW, HIDDEN, MAX_DEPTH, hideAddresses, hideHostDetails, hideHostText, hideHostValue,
  scrubHostText, scrubHostValue, scrubText, setHostRoots, markOwnerActor, isOwnerActorBody
} from "../src/hostScrub.js";
import * as engine from "../src/hostScrub.js";

const DATA_MARK = "[address hidden]";
const both = (text) => [["adapter", hideHostText(text)], ["data", scrubHostText(text)]];
const absent = (text, needles, label = "") => {
  for (const [view, out] of both(text)) {
    for (const needle of needles) assert.ok(!out.includes(needle), `${label}${view}: "${needle}" survived in "${text}" -> "${out}"`);
  }
};

// ---- host names, URLs, userinfo, file://, zone ids (finding a) ----------------------------------

test("URL hosts, single-label hosts, .local names, userinfo, ports and file:// are hidden in both views", () => {
  absent("GET http://myhost/path ok", ["myhost"]);
  absent("see srv.local now", ["srv.local"]);
  absent("open file:///home/u/x now", ["home", "/u/"]);
  absent("db http://user:pw@host.internal:8080/x", ["user", "pw", "host.internal", "8080"]);
  absent("db postgres://dune:s3cret@10.0.0.5:5432/dune", ["dune:s3cret", "10.0.0.5"]);
  absent("zone fe80::1ff:fe23:4567:890a%eth0 up", ["fe80", "eth0", "890a"]);
  absent("zone fe80::1%en0 up", ["fe80", "en0"]);
  absent("v6 url http://[2001:db8::1]:8080/x", ["2001", "8080"]);
  assert.equal(scrubHostText("GET http://myhost/path ok"), `GET http://${DATA_MARK}/path ok`);
  assert.equal(scrubHostText("see file:///home/u/x now"), "see file://x now");
  assert.equal(scrubHostText("http://user:pw@host.internal:8080/a?b=1"), `http://${DATA_MARK}/a?b=1`);
  assert.equal(hideHostText("GET http://myhost/path ok"), "GET http://<hidden> ok");
  assert.equal(hideHostText("see file:///home/u/x now"), "see file://<hidden> now");
});

test("the address-only adapter step keeps the port of a URL; the data view does not", () => {
  assert.equal(hideAddresses("see https://admin.example.com:8443/panel?x=1 now"), "see https://<hidden>:8443/panel?x=1 now");
  assert.equal(hideAddresses("postgres://user:pw@db.internal:5432/dune"), "postgres://<hidden>:5432/dune");
  assert.equal(hideAddresses("http://[2001:db8::1]:8080/x"), "http://<hidden>:8080/x");
  assert.equal(scrubHostText("http://[2001:db8::1]:8080/x"), `http://${DATA_MARK}/x`);
});

test("the data view keeps the third-party services the console links to; the adapter keeps none", () => {
  const text = "open https://github.com/some/long/path.html and https://discord.com/oauth2/authorize?x=1";
  assert.equal(scrubHostText(text), text);
  assert.ok(!hideHostText(text).includes("github.com"));
  // A public name does not excuse credentials in the URL.
  assert.ok(!scrubHostText("https://user:pw@github.com/x").includes("pw"));
});

test("the data view hides dotted host names by their last label; file names, versions and one-letter labels stay", () => {
  for (const kept of ["Foo::bar", "a.b", "readme.md", "x.test.js", "v1.2.3", "node 18.17.1"]) {
    assert.equal(scrubHostText(kept), kept, kept);
  }
  for (const hidden of ["db.internal.example.com", "nas.lan", "box.corp", "srv.local", "x.example.invalid"]) {
    assert.ok(!scrubHostText(`at ${hidden} up`).includes(hidden), hidden);
  }
});

// ---- paths (finding b) -------------------------------------------------------------------------------

test("a Windows path with spaces is hidden whole, and relative paths without ./ are hidden", () => {
  assert.equal(hideHostText("wrote C:\\Program Files\\Dune\\x now"), "wrote <hidden> now");
  assert.equal(scrubHostText("wrote C:\\Program Files\\Dune\\x now"), "wrote x now");
  assert.equal(hideHostText("see relative/path/file.log now"), "see <hidden> now");
  assert.equal(scrubHostText("see relative/path/file.log now"), "see file.log now");
  absent("tail C:\\Program Files\\Dune\\secret.txt", ["Files", "Dune", "Program"]);
});

test("object keys are scrubbed by both views, and keys that collide survive", () => {
  const body = { "/srv/dune/runtime/a.log": 1, "10.1.2.3": 2, "/opt/x/a.log": 3, plain: 4 };
  for (const shown of [hideHostValue(body), scrubHostValue(body)]) {
    const keys = Object.keys(shown);
    assert.ok(!keys.some((key) => key.includes("/srv") || key.includes("10.1.2.3")), keys.join());
    assert.equal(Object.values(shown).length, 4);
    assert.equal(shown.plain, 4);
  }
});

test("a key called __proto__ is data, not a prototype", () => {
  const body = JSON.parse('{"__proto__": {"polluted": "10.0.0.5"}, "ok": 1}');
  for (const shown of [hideHostValue(body), scrubHostValue(body)]) {
    assert.equal(Object.getPrototypeOf(shown), Object.prototype);
    assert.equal({}.polluted, undefined);
    assert.ok(!JSON.stringify(shown).includes("10.0.0.5"));
  }
});

// ---- IPv6 anywhere in a run (finding c) --------------------------------------------------------------------

test("IPv6 is found wherever it sits in a run of hex digits, colons and dots", () => {
  const hex60 = "abcdef0123456789".repeat(4).slice(0, 60);
  const probes = [
    `2001:db8::1${hex60}`,
    `${hex60}2001:db8::1`,
    "2001:db8::1.2001:db8::2",
    `${hex60}2001:db8::1.${hex60}2001:db8::2`,
    "ip:2001:db8::7", "addr2001:db8::7", "[2001:db8::7]:8080", "::ffff:192.168.1.9", "x::ffff:c0a8:0109",
    "v6:2001:0db8:0000:0000:0000:0000:0000:0007", "from 2001:db8:abcd:12::", "64:ff9b::198.51.100.1", "2001:db8::1/64"
  ];
  for (const probe of probes) {
    absent(probe, ["2001:db8", "2001:0db8", "c0a8", "192.168", "198.51", "abcd:12", "ff9b"], "ipv6: ");
  }
  assert.equal(scrubHostText("2001:db8::1.2001:db8::2"), `${DATA_MARK}.${DATA_MARK}`);
  assert.equal(hideHostText("2001:db8::1.2001:db8::2"), "<hidden>.<hidden>");
  assert.equal(hideHostText("net 2001:db8::/32 and 2001:db8::1/128 done"), "net <hidden> and <hidden> done");
});

test("random IPv6 addresses in random company are always hidden, and clock times and MACs never are", () => {
  let seed = 20261219;
  const next = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const hextet = () => next(65536).toString(16).padStart(1 + next(4), "0").slice(-4);
  const address = () => {
    const groups = Array.from({ length: 8 }, hextet);
    const cut = next(6);
    if (next(2)) return groups.join(":");
    return `${groups.slice(0, 1 + cut).join(":")}::${groups.slice(1 + cut + 2).join(":")}`.replace(/:::+/g, "::");
  };
  const wraps = [(v) => v, (v) => `[${v}]:80`, (v) => `ip=${v};`, (v) => `x${v}`, (v) => `(${v}).`, (v) => `${v}%eth0`, (v) => `peer ${v} and ${v}`];
  for (let n = 0; n < 400; n += 1) {
    const value = address();
    const wrapped = wraps[n % wraps.length](value);
    const text = `row ${n} ${wrapped} end`;
    for (const [view, out] of both(text)) {
      assert.ok(!out.includes(value), `${view}: ${value} survived in ${text} -> ${out}`);
      assert.match(out, /^row \d+ /);
      assert.ok(out.endsWith(" end"));
    }
  }
  for (const kept of ["tick 10:20:30.123Z done", "at 10:15:30", "mac aa:bb:cc:dd:ee:ff", "mac 00:1a:2b:3c:4d:5e", "key=a:b", "std::string and Dead::Beef", "Foo::bar app::module::run"]) {
    for (const [view, out] of both(kept)) assert.equal(out, kept, `${view}: ${kept}`);
  }
});

// ---- Buffers and typed arrays (finding d) -------------------------------------------------------------------------

test("a Buffer or typed array in a body is decoded and scrubbed, not copied as numbers", () => {
  const secret = "203.0.113.7 /home/canary/dune";
  const shapes = {
    buffer: Buffer.from(secret),
    uint8: new Uint8Array(Buffer.from(secret)),
    arrayBuffer: new Uint8Array(Buffer.from(secret)).buffer,
    view: new DataView(new Uint8Array(Buffer.from(secret)).buffer)
  };
  for (const [name, value] of Object.entries(shapes)) {
    for (const shown of [hideHostValue({ file: value }), scrubHostValue({ file: value })]) {
      assert.equal(typeof shown.file, "string", name);
      assert.ok(!JSON.stringify(shown).includes("203.0.113.7") && !JSON.stringify(shown).includes("canary"), `${name}: ${JSON.stringify(shown)}`);
    }
  }
  // JSON.stringify of a Buffer is { type, data: [numbers] }: the numbers must not be what is left.
  assert.ok(!JSON.stringify(scrubHostValue(Buffer.from("10.0.0.5"))).includes('"data"'));
});

// ---- IPv4 in every form (findings e, f, g) ------------------------------------------------------------------------------

test("IPv4 in leading-zero, octal, hex and integer forms is hidden", () => {
  for (const text of ["host 012.0.0.1 up", "0300.0250.0.1", "0x0A.0.0.5", "0xC0.0xA8.0x01.0x01", "ip 2130706433", "host=0x7f000001", "http://2130706433/x", "http://0x7f000001/x",
    "http://0177.0.0.1/x", "addr=3232235777;", "a10.0.0.5b", "x=10.0.0.5,", "203.0.113.7:7777"]) {
    absent(text, ["012.0", "0177", "0300", "0x0A", "0x7f", "0xC0", "2130706433", "0x7f000001", "3232235777", "10.0.0.5", "203.0.113.7"], "ipv4: ");
  }
  assert.equal(hideAddresses("203.0.113.7:7777"), "<hidden>:7777");
});

test("a decimal that is not an address is left alone", () => {
  for (const kept of ["version 2026.12.19", "build 2026.12.19.4", "ratio 3/4 on 12/31", "id 1766000000", "ts 1766000000123", "1.2.3", "1.2.3.4.5", "7777/udp", "0x1F and 0xDEADBEEF"]) {
    for (const [view, out] of both(kept)) assert.equal(out, kept, `${view}: ${kept}`);
  }
});

test("a four-part version string is kept only after an explicit v, and nothing else is", () => {
  for (const kept of ["v1.2.3.4", "running v2.0.5.1 now", "V5.15.0.1"]) {
    for (const [view, out] of both(kept)) assert.equal(out, kept, `${view}: ${kept}`);
  }
  for (const hidden of ["1.2.3.4", "ip 1.2.3.4", "xversion 1.2.3.4", "dev1.2.3.4", "the version is 1.2.3.4", "version 1.2.3.4", "Version: 5.15.0.1", "ver 3.4.5.6", "release 4.5.6.7"]) {
    for (const [view, out] of both(hidden)) assert.ok(!out.includes(hidden.split(" ").pop()), `${view}: ${hidden} -> ${out}`);
  }
  // A word in front is not a version label: a public address after "release:" or "version" is hidden.
  for (const hidden of ["release: 51.38.1.1", "release 51.38.1.1", "version 51.38.1.1", "ver: 8.8.4.4"]) {
    absent(hidden, ["51.38.1.1", "8.8.4.4"], "version word: ");
  }
  // No bypass: a private or loopback address stays hidden under a version label, and so does a leading-zero form.
  for (const hidden of ["v10.0.0.1", "version 192.168.1.1", "version: 172.16.0.9", "v169.254.1.1", "version 012.0.0.1", "ver 100.64.0.1"]) {
    absent(hidden, ["10.0.0.1", "192.168.1.1", "172.16.0.9", "169.254", "012.0.0.1", "100.64.0.1"], "version bypass: ");
  }
});

test("a /prefix after an address is one marker", () => {
  assert.equal(hideHostText("net 10.0.0.1/24 up"), "net <hidden> up");
  assert.equal(scrubHostText("net 10.0.0.1/24 up"), `net ${DATA_MARK} up`);
  assert.equal(hideHostText("route 203.0.113.0/24 via 203.0.113.1"), "route <hidden> via <hidden>");
});

test("the data view keeps loopback and any-address text; the adapter hides it", () => {
  const text = "Listening on 127.0.0.1 and 0.0.0.0 and ::1 and [::]:80";
  assert.equal(scrubHostText(text), text);
  assert.ok(!hideHostText("Listening on 127.0.0.1").includes("127.0.0.1"));
  assert.ok(!hideHostText("Listening on ::1").includes("::1"));
});

// ---- the rest of both rule sets ---------------------------------------------------------------------------------------------

test("contact addresses, secrets and registered directories", () => {
  for (const email of ["jürgen.müller@example.invalid", "用户@例子.广告", "\"john doe\"@example.invalid", "root@localhost", "a+b@sub.example.invalid", "x@y"]) {
    assert.equal(scrubHostText(`mail ${email} now`), "mail [email hidden] now", email);
    assert.equal(hideHostText(`mail ${email} now`), "mail <hidden> now", email);
  }
  assert.equal(scrubHostText("@everyone and a @ b"), "@everyone and a @ b");
  assert.ok(!hideHostText("client_secret=canary-client-secret-7d3e9b1a5c20f8e4").includes("canary-client-secret"));
  assert.ok(!scrubHostText("client_secret=canary-client-secret-7d3e9b1a5c20f8e4").includes("canary-client-secret"));
  setHostRoots(["/odd place/stack-x"]);
  try {
    assert.equal(scrubHostText("config in /odd place/stack-x/runtime/generated/b.env now"), "config in b.env now");
    assert.equal(hideHostText("config in /odd place/stack-x/runtime/b.env now"), "config in <hidden> now");
  } finally {
    setHostRoots([]);
  }
});

test("text the pages and the bot parse is left alone, in both views", () => {
  for (const kept of [
    "OK   Game server listening 7782/udp", "OK   Director 443/tcp  2026/12/19 10:15:30", "Overmap game  7777/udp  TCP/UDP", "OK   TCP 5432 postgres",
    "AUTO_UPDATE_TIME=04:30", "Hagga_1 Current: always-on", "dune-postgres is up", "see readme.md and run.sh", "a/b and/or n/a", "ratio 3/4 on 12/31",
    "version 1.2.3 build 2026.12.19", "application/json"
  ]) {
    for (const [view, out] of both(kept)) assert.equal(out, kept, `${view}: ${kept}`);
  }
  assert.equal(scrubHostText("GET /api/server/status 200 /Game/Items/Weapons/Rifle.Rifle"), "GET /api/server/status 200 /Game/Items/Weapons/Rifle.Rifle");
  assert.equal(hideHostDetails("/data/x 7777/udp"), "<hidden> 7777/udp");
});

test("values: arrays and objects are walked, other values stay, and nothing the caller holds is changed", () => {
  const body = { a: "ip 203.0.113.7", b: ["/home/canary", 3, null, { c: "x@y.example.invalid" }], d: true };
  const copy = structuredClone(body);
  assert.deepEqual(hideHostValue(body), { a: "ip <hidden>", b: ["<hidden>", 3, null, { c: "<hidden>" }], d: true });
  assert.deepEqual(body, copy);
  const clean = { a: 1, b: ["x", { c: "y" }] };
  assert.equal(scrubHostValue(clean), clean);
  assert.equal(scrubHostValue(null), null);
  assert.equal(scrubHostValue(7), 7);
  assert.deepEqual(scrubHostValue([1, 2, 3]), [1, 2, 3]);
});

test("a value nested beyond the depth limit is replaced, not passed through", () => {
  let body = { leaf: "192.168.1.1" };
  for (let i = 0; i < MAX_DEPTH + 2; i += 1) body = { next: body };
  for (const [shown, marker] of [[hideHostValue(body), HIDDEN], [scrubHostValue(body), "[hidden]"]]) {
    assert.ok(!JSON.stringify(shown).includes("192.168.1.1"));
    assert.ok(JSON.stringify(shown).includes(marker));
  }
});

test("only the data view drops the console's install directory fields", () => {
  const body = { repoRoot: "/opt/x/dune", installDir: "/opt/y", installDirectory: "C:\\z", host: "0.0.0.0", port: 8080 };
  assert.deepEqual(scrubHostValue(body), { host: "0.0.0.0", port: 8080 });
  assert.equal(Object.keys(hideHostValue(body)).length, 5);
  assert.ok(Object.isFrozen(ADAPTER_VIEW) && Object.isFrozen(DATA_VIEW));
});

test("scrubText takes the view and the steps it is given", () => {
  assert.equal(scrubText("10.0.0.5 /home/x", ADAPTER_VIEW, { addresses: true, details: false }), "<hidden> /home/x");
  assert.equal(scrubText("10.0.0.5 /home/x", ADAPTER_VIEW, { addresses: false, details: true }), "10.0.0.5 <hidden>");
  assert.equal(scrubText("", DATA_VIEW), "");
  assert.equal(scrubText(undefined, DATA_VIEW), undefined);
});

test("scrubbing twice changes nothing more, and the two views do not undo each other", () => {
  const text = "a 10.0.0.5 b /home/x/y.log c ops@example.invalid d http://myhost:81/p e fe80::1%eth0 f C:\\Users\\x\\y";
  const once = scrubHostText(text);
  assert.equal(scrubHostText(once), once);
  const adapter = hideHostText(text);
  assert.equal(hideHostText(adapter), adapter);
  // The data view reads the adapter's markers as text and leaves them be.
  assert.equal(scrubHostText(adapter), adapter);
});

// ---- bounded time ---------------------------------------------------------------------------------------------------------------

test("long runs of every kind of character are scanned in bounded time, in both views", () => {
  const size = 120_000;
  const inputs = {
    word: "a".repeat(size),
    hex: "0123456789abcdef".repeat(size / 16),
    hexColon: "dead:".repeat(size / 5),
    digitColon: "1:".repeat(size / 2),
    colons: ":".repeat(size),
    colonDigit: `1${":".repeat(size)}`,
    doubleColons: "1::".repeat(size / 3),
    dots: "a.".repeat(size / 2),
    digitsDots: "1.".repeat(size / 2),
    slashes: "/a".repeat(size / 2),
    longSegment: `/${"a".repeat(size)}`,
    ats: "x@".repeat(size / 2),
    emailLike: `${"a".repeat(size)}@`,
    spaces: "/a b".repeat(size / 4),
    backslashes: "C:\\a b".repeat(size / 6),
    schemes: "a://".repeat(size / 4),
    urlLong: `http://${"a".repeat(size)}`,
    mixed: "ab:cd/ef.gh@ij ".repeat(size / 15),
    hostLike: "ab.cd.".repeat(size / 6),
    zones: "fe80::1%eth0 ".repeat(size / 13)
  };
  for (const [name, input] of Object.entries(inputs)) {
    for (const [view, run] of [["adapter", hideHostText], ["data", scrubHostText]]) {
      const started = performance.now();
      run(input);
      const elapsed = performance.now() - started;
      assert.ok(elapsed < 10000, `${view} ${name}: ${Math.round(elapsed)} ms for ${input.length} characters`);
    }
  }
});

// The game asset look-ahead is bounded: a long run of asset roots with no delimiter is not quadratic.
test("a megabyte of game asset roots, with and without a parent segment, is scrubbed in time", () => {
  const inputs = {
    roots: "/Game/".repeat(1024 * 1024 / 6),
    rootsParent: "/Game/a".repeat(1024 * 1024 / 7),
    rootsThenParent: `${"/Game/".repeat(1024 * 1024 / 6 - 1)}/../x`,
    scripts: "/Script/Engine".repeat(1024 * 1024 / 14)
  };
  for (const [name, input] of Object.entries(inputs)) {
    for (const [view, run] of [["adapter", hideHostText], ["data", scrubHostText]]) {
      const started = performance.now();
      run(input);
      const elapsed = performance.now() - started;
      assert.ok(elapsed < 15000, `${view} ${name}: ${Math.round(elapsed)} ms for ${input.length} characters`);
    }
  }
});

test("an Owner-actor mark is a symbol on the top-level object: not in the JSON, not copied by a spread, not forgeable from text", () => {
  const original = { ok: true, output: "10.0.0.5" };
  const body = markOwnerActor(original);
  assert.equal(isOwnerActorBody(body), true);
  assert.equal(isOwnerActorBody(original), false, "the object handed in is not marked, so a shared one cannot carry the mark to another caller");
  assert.notEqual(body, original);
  assert.equal(JSON.stringify(body), '{"ok":true,"output":"10.0.0.5"}');
  assert.equal(isOwnerActorBody({ ...body }), false);
  assert.equal(isOwnerActorBody(JSON.parse(JSON.stringify(body))), false);
  assert.equal(isOwnerActorBody({ "host-view: owner-actor": true }), false);
  assert.equal(isOwnerActorBody(Object.freeze({ ok: true })), false);
  assert.equal(isOwnerActorBody(markOwnerActor(Object.freeze({ ok: true }))), true);
  assert.equal(Array.isArray(markOwnerActor([1, 2])), true);
  assert.equal(markOwnerActor(null), null);
  assert.equal(markOwnerActor("text"), "text");
  assert.equal(isOwnerActorBody(null), false);
  assert.equal(isOwnerActorBody("text"), false);
});

test("backup and dump file names are not host names", () => {
  for (const name of ["dune-db-test-20260809-123400.backup", "world.dump", "slot1.sav", "state.old"]) {
    for (const [view, out] of both(`2026-08-09 12:34 ${name}`)) assert.ok(out.includes(name), `${view}: ${out}`);
  }
});

test("a URL whose scheme names no network host keeps its first segment in the data view (an authenticator link)", () => {
  const link = "otpauth://totp/Dune%20Docker%20Console:console-admin?secret=<redacted>";
  assert.equal(scrubHostText(link), link);
  assert.equal(scrubHostText("steam://run/12345"), "steam://run/12345");
  assert.ok(!scrubHostText("see otpauth://totp/x?ip=203.0.113.9 now").includes("203.0.113.9"));
  assert.ok(!scrubHostText("http://canary-panel.internal:8080/admin").includes("canary-panel"));
  assert.ok(!scrubHostText("postgres://user:pw@db.internal:5432/dune").includes("db.internal"));
});

// ---- third review round: paths after a colon, host names by rule, leading characters, short forms -------------------

test("a path after a colon is hidden: host:/path, user@host:/path, drive-less scp and mount forms", () => {
  assert.equal(scrubHostText("mount 10.0.0.5:/export/dune now"), `mount ${DATA_MARK}:dune now`);
  assert.equal(scrubHostText("copy root@srv.local:/opt/dune/backups now"), "copy [email hidden]:backups now");
  absent("nas:/volume1/dune/saves", ["volume1", "/dune"]);
  absent("10.0.0.5:/export/dune", ["/export", "export/dune"]);
  assert.equal(hideHostText("mount 10.0.0.5:/export/dune now"), "mount <hidden>:<hidden> now");
  assert.equal(hideHostText("copy root@srv.local:/opt/dune/backups now"), "copy <hidden>:<hidden> now");
  // A time or a web path after a colon is not a host path.
  assert.equal(scrubHostText("at 10:15 GET:/api/server/status"), "at 10:15 GET:/api/server/status");
});

test("both views hide a dotted name unless it is a known file or a version: no list of top-level domains", () => {
  const hosts = ["play.example.de", "dune.example.co.uk", "shop.example.dev", "my.example.app", "x.example.me", "a.b.example.fr", "example.de",
    "mysite.dev", "mysite.app", "example.me", "cdn.example.site", "xn--bcher-kva.example.com", "host.example.рф", "play.example.nl", "srv.example.com.au",
    "play.example.id", "a.b.example.in", "nas.home", "fritz.box", "foo.test", "mc.example.games", "play.example.live", "x.example.top", "srv.example.host",
    "redis.default.svc", "x.example.pro", "a.fun", "dune.us", "dune.id", "dune.in", "dune.is", "mc.to", "x.it", "x.my", "x.at", "srv.local", "nas.lan", "box.corp",
    "x.example.invalid", "player.id", "john.doe", "mc.zone", "x.example.network", "xn--p1ai.xn--p1ai", "x.pl"];
  for (const host of hosts) {
    assert.equal(scrubHostText(`at ${host} up`), `at ${DATA_MARK} up`, host);
    assert.equal(hideHostText(`at ${host} up`), "at <hidden> up", host);
  }
  const files = ["log.txt", "backup.tar.gz", "x.test.js", "main.rs", "main.cc", "lib.so", "Program.cs", "app.kt", "icon.ai", "package.info", ".env.example",
    "config.local", "Dockerfile.dev", "docker-compose.override", "app.sample", "run.sh", "main.py", "readme.md", "a.b", "v1.2.3", "v1.2.beta", "1.0.0.final", "Class.c", "image.png", "icon.ico"];
  for (const kept of files) {
    for (const [view, out] of both(`see ${kept} ok`)) assert.equal(out, `see ${kept} ok`, `${view}: ${kept}`);
  }
});

test("a word that is also a top-level domain is a file only beside a known file name", () => {
  for (const hidden of ["mysite.dev", "mysite.app", "srv.local", "nas.example", "foo.test", "mc.ai", "play.co", "x.info"]) {
    for (const [view, out] of both(`at ${hidden} up`)) assert.ok(!out.includes(hidden), `${view}: ${hidden} -> ${out}`);
  }
});

// A last label that is also a top-level domain ("pl", "rs", "md", "sh", "zip", "cc", "py", "so", "mov", "tf", "mk", "pm"...)
// is a file only beside a known file name or its stem ("main.rs", "run.sh", "backup-2026-12-01.zip"); alone it is a host.
// The cost: a file such as "nas.sh" or "notes.md" in free text is hidden below the Owner. A host that shows is a leak.
test("a word that is both a file type and a top-level domain hides a host, and stays on a known file name", () => {
  for (const hidden of ["mc.example.pl", "dune.cc", "play.md", "nas.sh", "box.zip", "srv.rs", "x.example.py", "my.so", "dune.tf", "mc.mov", "nas.mk", "x.example.pm",
    "play.example.fish", "home.pid", "db.data", "a.b.map", "srv.example.java", "gate.target", "dune.save", "x.prod", "nas.properties", "box-1.zip"]) {
    for (const [view, out] of both(`at ${hidden} up`)) assert.ok(!out.includes(hidden), `${view}: ${hidden} -> ${out}`);
  }
  for (const kept of ["main.rs", "lib.rs", "mod.rs", "build.rs", "run.sh", "install.sh", "start.sh", "setup.py", "main.py", "index.md", "README.md", "CHANGELOG.md",
    "application.properties", "config.pid", "backup.zip", "backup-2026-12-01.zip", "save_3.zip", "world.save", "Main.java", "main.map", "bundle.map", "entrypoint.sh", "main.pl", "dockerfile.dev", "makefile.mk", "user-engine.py", "package.info", "env.example", "config.local"]) {
    for (const [view, out] of both(`see ${kept} ok`)) assert.equal(out, `see ${kept} ok`, `${view}: ${kept}`);
  }
  // A host-like first word is not a file name, and a name with three or more labels is a host
  // whatever its first label is: only "name.ext" can be a file for a last label that is also a domain.
  for (const hidden of ["server.local", "test.local", "app.example.dev", "game.example.pl", "build.corp.ai", "backup.nas.zip", "run.sh.example.pl", "user.example.app",
    "server.dev", "game.pl", "user.md", "app.cc", "nginx.local"]) {
    for (const [view, out] of both(`at ${hidden} up`)) assert.ok(!out.includes(hidden), `${view}: ${hidden} -> ${out}`);
  }
  // The stem is the part before a dash, underscore or digit; a host-like stem is not one.
  for (const hidden of ["web-01.zip", "nas2.sh", "mc_1.md"]) {
    for (const [view, out] of both(`at ${hidden} up`)) assert.ok(!out.includes(hidden), `${view}: ${hidden} -> ${out}`);
  }
});

// A name with a number first is a version only when the words after the numbers are release words; "163.com" is a host.
test("a host whose first label is a number is hidden; a version with a release word stays", () => {
  for (const hidden of ["163.com", "360.cn", "1688.com", "12.34.com", "2.example.de", "7.me", "51.38.fr", "1.2.zip", "99.example.co"]) {
    for (const [view, out] of both(`at ${hidden} up`)) assert.ok(!out.includes(hidden), `${view}: ${hidden} -> ${out}`);
  }
  for (const kept of ["v1.2.beta", "1.0.0.final", "2.0.rc", "1.2.3.snapshot", "3.1.alpha", "v2.0.stable"]) {
    for (const [view, out] of both(`see ${kept} ok`)) assert.equal(out, `see ${kept} ok`, `${view}: ${kept}`);
  }
});

// A game asset path stays only when it is plain: a ".." segment makes it a host path walking out of the game folder.
test("a game asset path with a parent segment is not kept", () => {
  for (const hidden of ["/Game/../home/ron/x", "/Game/Items/../../etc/passwd", "/Script/../root/.ssh/id", "/Engine/..\\..\\x", "/Game/a/../srv.example.com/x"]) {
    absent(`see ${hidden} ok`, ["home", "ron", "etc/passwd", "/root", ".ssh", "srv.example.com"], "asset parent: ");
  }
  assert.equal(scrubHostText("item /Game/Items/Rifle.Rifle ok"), "item /Game/Items/Rifle.Rifle ok");
});

test("the data view keeps a player, guild or character name in a name field, and nothing else of the rule", () => {
  const body = {
    name: "Sand.Walker.me", displayName: "Foo.app", guildName: "Spice.Co", character_name: "Fremen.Ai", players: [{ characterName: "x.pl.us" }],
    note: "Sand.Walker.me", host: "nas.home", label: "nas.home", name_of_host: "nas.home"
  };
  const shown = scrubHostValue(body);
  assert.equal(shown.name, "Sand.Walker.me");
  assert.equal(shown.displayName, "Foo.app");
  assert.equal(shown.guildName, "Spice.Co");
  assert.equal(shown.character_name, "Fremen.Ai");
  assert.equal(shown.players[0].characterName, "x.pl.us");
  assert.equal(shown.note, DATA_MARK, "outside a name field the name is hidden");
  assert.equal(shown.host, DATA_MARK);
  assert.equal(shown.label, DATA_MARK);
  assert.equal(shown.name_of_host, DATA_MARK);
  // A name field still gives up an address, a path, a URL, an e-mail address and a secret.
  const inName = scrubHostValue({ name: "10.0.0.5", displayName: "/home/u/x.log", guildName: "http://nas.home/x", characterName: "a@b.example.me", username: "fe80::1" });
  assert.equal(inName.name, DATA_MARK);
  assert.equal(inName.displayName, "x.log");
  assert.equal(inName.guildName, `http://${DATA_MARK}/x`);
  assert.equal(inName.characterName, "[email hidden]");
  assert.equal(inName.username, DATA_MARK);
  // The adapter has no name fields: its replies hide the same name.
  assert.equal(hideHostValue({ name: "Sand.Walker.me" }).name, "<hidden>");
});

test("a game asset path keeps its Package.Object name in the data view", () => {
  assert.equal(scrubHostText("item /Game/Items/Weapons/Rifle.Rifle and /Script/Engine.Actor ok"), "item /Game/Items/Weapons/Rifle.Rifle and /Script/Engine.Actor ok");
  assert.ok(!scrubHostText("item /Game/Items/Rifle.Rifle at nas.home").includes("nas.home"));
});

test("a host name is hidden whole after a dot, a slash or an underscore, and with letters outside ASCII", () => {
  const cases = {
    "cert *.play.example.org ok": `cert *.${DATA_MARK} ok`,
    "Domain=.example.com": `Domain=.${DATA_MARK}`,
    "src //cdn.example.com ok": `src //${DATA_MARK} ok`,
    "see my_host.example.com ok": `see ${DATA_MARK} ok`,
    "see bücher.example.com ok": `see ${DATA_MARK} ok`,
    "see _dmarc.example.com ok": `see ${DATA_MARK} ok`,
    "see app.example.com_backup ok": `see ${DATA_MARK}_backup ok`
  };
  for (const [text, expected] of Object.entries(cases)) {
    assert.equal(scrubHostText(text), expected, text);
    for (const fragment of ["example", "bücher", "my_host", "cdn", "_dmarc"]) assert.ok(!hideHostText(text).includes(fragment), `adapter ${text} -> ${hideHostText(text)}`);
  }
});

test("short address forms and a share without a scheme are hidden", () => {
  assert.equal(hideHostText("ping 192.168.1 now"), "ping <hidden> now");
  assert.equal(scrubHostText("ping 192.168.1 now"), `ping ${DATA_MARK} now`);
  for (const text of ["gw 172.16.5 up", "gw 169.254.7 up", "version 192.168.1", "host 127.1 up", "bind 127.0.1 up"]) {
    assert.ok(!hideHostText(text).match(/\d+\.\d+/), `adapter ${text} -> ${hideHostText(text)}`);
  }
  assert.equal(scrubHostText("host 127.1 up"), "host 127.1 up", "the data view keeps loopback");
  // Numbers and versions that look similar stay.
  for (const kept of ["took 127.5 ms", "v10.1.2", "10.1.2", "node 18.17.1", "Chrome/127.0.6533", "ratio 12.5", "1.2.3", "load 0.52 0.58 0.59"]) {
    for (const [view, out] of both(kept)) assert.equal(out, kept, `${view}: ${kept}`);
  }
  assert.equal(scrubHostText("share //nas/share/dune now"), "share dune now");
  assert.equal(hideHostText("share //nas/share/dune now"), "share <hidden> now");
  assert.equal(scrubHostText("// a comment and http://x.example.com/y"), `// a comment and http://${DATA_MARK}/y`);
  assert.equal(scrubHostText("see volumes/pg/data now"), "see data now");
  assert.equal(hideHostText("see volumes/pg/data now"), "see <hidden> now");
  absent("mounted pgdata/base/16384", ["pgdata/base"]);
});

test("a URL with a port in its authority is a network address whatever the scheme", () => {
  for (const url of ["grpc://dune-host:50051", "grpcs://dune-host:50051/svc.Method", "imaps://mail-box:993", "custom://worker-3:9000/x"]) {
    assert.ok(!scrubHostText(`call ${url} now`).includes("dune-host") && !scrubHostText(`call ${url} now`).includes("mail-box") && !scrubHostText(`call ${url} now`).includes("worker-3"), url);
    assert.ok(!hideHostText(`call ${url} now`).includes("dune-host"), url);
  }
  assert.equal(scrubHostText("steam://run/12345"), "steam://run/12345");
});

test("a version label spares a four-part version, not an address with a large first part", () => {
  for (const hidden of ["v203.0.113.9", "version 203.0.113.9", "release 198.51.100.4", "ver 100.2.3.4", "v100.2.3.4"]) {
    absent(hidden, ["203.0.113.9", "198.51.100.4", "100.2.3.4"], "version label: ");
  }
  for (const kept of ["v1.2.3.4", "v5.15.0.1", "v99.1.2.3"]) {
    for (const [view, out] of both(kept)) assert.equal(out, kept, `${view}: ${kept}`);
  }
});

test("the Owner mark is private to the engine: no exported symbol, not read through the prototype", () => {
  assert.equal("OWNER_ACTOR_VIEW" in engine, false);
  const body = markOwnerActor({ ok: true });
  assert.equal(isOwnerActorBody(Object.create(body)), false);
  assert.equal(isOwnerActorBody(Object.setPrototypeOf({ ok: true }, body)), false);
  assert.equal(isOwnerActorBody(markOwnerActor({ ok: true })), true);
  assert.equal(Symbol.for("host-view: owner-actor") in Object.assign({}, body), false);
  const registry = Object.defineProperty({ ok: true }, Symbol.for("host-view: owner-actor"), { value: true });
  assert.equal(isOwnerActorBody(registry), false, "a symbol from the global registry is not the mark");
});

test("a relative path after a colon (scp, rsync, mount) is hidden", () => {
  assert.equal(scrubHostText("copy root@srv:~/dune/backups now"), "copy [email hidden]:backups now");
  assert.equal(scrubHostText("copy srv:./runtime/x now"), `copy srv:x now`);
  assert.equal(scrubHostText("copy srv:runtime/x.log now"), "copy srv:x.log now");
  assert.equal(scrubHostText("copy srv:a/b/c.log now"), "copy srv:c.log now");
  assert.equal(hideHostText("copy root@srv:~/dune/backups now"), "copy <hidden>:<hidden> now");
  for (const text of ["srv:./runtime/x", "srv:runtime/x.log", "root@srv:~/dune/backups", "nas:../dune/saves", "srv:a/b/c.log"]) {
    for (const needle of ["runtime", "dune", "a/b"]) assert.ok(!hideHostText(text).includes(needle), `adapter ${text} -> ${hideHostText(text)}`);
  }
  assert.ok(!scrubHostText("root@srv:~/dune/backups").includes("dune"));
  // Times, ratios, web paths and a scope operator are not paths.
  for (const kept of ["at 10:15 ok", "GET:/api/server/status", "ratio 3:4/5", "Foo::bar/baz", "id:42"]) assert.equal(scrubHostText(kept), kept, kept);
});

// ---- eighth round: a generic word in front of a domain-like last label is a host ---------------------------------------------

// "backup-nas.local", "main-pc.local", "build1.dev": the first label is a word a host is named after too. For a last label that
// is a host suffix in daily use (local, dev, app, ai, co, info, test, example) only a full name listed as a whole is a file.
test("a generic word, with or without a suffix, in front of local, dev, app, ai, co, info, test or example is a host", () => {
  for (const hidden of ["backup-nas.local", "main-pc.local", "build1.dev", "world-1.local", "release-eu.app", "deploy-prod.example", "backup.local",
    "run.local", "boot.dev", "deploy.dev", "index.dev", "main.test", "update.app", "setup.info", "install.ai", "security.co", "start.local", "bundle.dev"]) {
    for (const [view, out] of both(`at ${hidden} up`)) assert.ok(!out.includes(hidden), `${view}: ${hidden} -> ${out}`);
  }
  // A stem followed by something other than a date or a number is not an archive name either.
  for (const hidden of ["backup-nas.zip", "main-pc.sh", "build1.rs", "release-eu.md"]) {
    for (const [view, out] of both(`at ${hidden} up`)) assert.ok(!out.includes(hidden), `${view}: ${hidden} -> ${out}`);
  }
  for (const kept of ["dockerfile.dev", "Dockerfile.dev", ".env.example", "env.example", "config.local", "env.local", "config.example", "settings.local", "package.info",
    "icon.ai", "docker-compose.dev", "compose.local", "appsettings.test", ".env.test", "main.rs", "run.sh", "readme.md", "backup.zip",
    "backup-2026-12-01.zip", "backup-2026-12-01-0430.zip", "backup20261201.zip", "save_3.zip"]) {
    for (const [view, out] of both(`see ${kept} ok`)) assert.equal(out, `see ${kept} ok`, `${view}: ${kept}`);
  }
});

// A last label that names an environment or a namespace ("default", "production", "staging", "development", "core") is a file
// only as part of a listed full name (".env.production", "appsettings.staging", "docker-compose.override").
test("a namespace-style name (service.default, db.production, app.staging) is hidden below the Owner", () => {
  for (const hidden of ["redis.default", "db.production", "app.staging", "api.development", "svc.core", "db.defaults", "kube-dns.kube-system.default"]) {
    for (const [view, out] of both(`at ${hidden} up`)) assert.ok(!out.includes(hidden), `${view}: ${hidden} -> ${out}`);
  }
  for (const kept of [".env.production", "config.production", "appsettings.development", "appsettings.staging", "docker-compose.override", "compose.override", ".env.development"]) {
    for (const [view, out] of both(`see ${kept} ok`)) assert.equal(out, `see ${kept} ok`, `${view}: ${kept}`);
  }
});

// The data view keeps a field path glued to "_": a table alias ("p.character_name") or a field word ("item.is_active").
// "db.corp_net" is neither: a name of two labels is not kept just because an underscore follows.
test("the data view hides db.corp_net and keeps a field path with a one-letter alias or a field word", () => {
  for (const hidden of ["db.corp_net", "nas.lan_zone", "srv.local_x"]) {
    assert.ok(!scrubHostText(`at ${hidden} up`).includes(hidden.split("_")[0]), hidden);
    assert.ok(!hideHostText(`at ${hidden} up`).includes(hidden.split("_")[0]), hidden);
  }
  for (const kept of ["p.character_name", "item.is_active", "t.created_at", "a.account_id"]) assert.equal(scrubHostText(`SELECT ${kept} FROM x`), `SELECT ${kept} FROM x`, kept);
  for (const hidden of ["p.character_name", "item.is_active"]) assert.ok(!hideHostText(`SELECT ${hidden} FROM x`).includes(hidden), hidden);
});

// A game asset ends at ":" and "=" ("/Game/Maps/Arrakis.Arrakis:PersistentLevel", "path=/Game/x"): what follows is read as text.
test("a game asset match does not run past a colon or an equals sign to exempt a host name", () => {
  for (const text of ["/Game/x:db.internal.corp", "/Game/x=db.internal.corp", "/Script/Engine.Actor:srv.example.com ok", "/Engine/a=nas.home"]) {
    for (const needle of ["db.internal", "srv.example", "nas.home"]) assert.ok(!scrubHostText(text).includes(needle), `${text} -> ${scrubHostText(text)}`);
  }
  assert.equal(scrubHostText("see /Game/Maps/Arrakis.Arrakis:PersistentLevel ok"), "see /Game/Maps/Arrakis.Arrakis:PersistentLevel ok");
  assert.equal(scrubHostText("see /Game/Items/Rifle.Rifle ok"), "see /Game/Items/Rifle.Rifle ok");
});

// The Console links to a few public sites. The host stays; the query and fragment are scrubbed like any other text.
test("the data view scrubs the query string of a public URL, and keeps a plain one", () => {
  const dirty = scrubHostText("see https://github.com/x?ip=10.0.0.5&mail=a@b.co now");
  assert.ok(dirty.startsWith("see https://github.com/x"), dirty);
  for (const needle of ["10.0.0.5", "a@b.co"]) assert.ok(!dirty.includes(needle), `${needle} survived: ${dirty}`);
  assert.ok(!scrubHostText("https://github.com/x?host=db.internal.corp").includes("db.internal"));
  assert.ok(!scrubHostText("https://discord.com/api/x?next=http://10.0.0.5:8080/a").includes("10.0.0.5"));
  assert.ok(!scrubHostText("https://github.com/x#ip=10.0.0.5").includes("10.0.0.5"));
  for (const kept of ["https://github.com/x/y/issues?page=2&q=bug", "https://github.com/x/y#readme", "https://discord.com/channels/1/2", "https://github.com/x/y/releases/tag/v1.2.3"]) {
    assert.equal(scrubHostText(`see ${kept} now`), `see ${kept} now`, kept);
  }
});
