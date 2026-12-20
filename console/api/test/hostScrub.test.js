// The one host-detail scrubber: addresses, host names, URLs, contact addresses,
// secrets and paths. Pure text in, text out; no tier logic here.
import assert from "node:assert/strict";
import test from "node:test";
import {
  HIDDEN, hideAddresses, hideHostDetails, hideHostText, hideHostValue
} from "../src/hostScrub.js";
import * as infraView from "../src/integrations/discord/infraView.js";

const leaks = (output, fragments) => fragments.filter((fragment) => output.includes(fragment));

test("paths of every shape are hidden, including ./x, ~/x, Windows, UNC and non-ASCII", () => {
  const cases = [
    ["error reading /home/canary/runtime/.env now", ["/home", "canary", ".env"]],
    ["see ./runtime/secrets/token and ../up/x.json", ["runtime", "secrets", "up/x"]],
    ["config at ~/dune/config.yml", ["dune", "config.yml"]],
    ["config at ~bob/dune/config.yml", ["bob", "dune"]],
    ["wrote C:\\Users\\canary\\Desktop\\dump.sql done", ["Users", "canary", "dump.sql"]],
    ["wrote C:/Users/canary/dump.sql done", ["Users", "canary"]],
    ["share \\\\fileserver\\backups\\canary.dump ok", ["fileserver", "backups", "canary"]],
    ["rel ..\\canary\\x.txt ok", ["canary"]],
    ["file /données/résumé/été-canary.txt ends", ["données", "résumé", "canary"]],
    ["file /home/canary user/projects/x/y.txt ends", ["canary", "user", "projects"]],
    ["file \"/Program Files/Canary Server/x.exe\" ends", ["Program", "Canary", "x.exe"]],
    ["file '/home/canary dir/x' ends", ["canary", "dir"]],
    ["file /tmp/canary\\ dir/x.txt ends", ["canary", "dir"]],
    ["path=/etc/ssl/canary.pem;", ["etc", "canary"]]
  ];
  for (const [input, secrets] of cases) {
    const out = hideHostDetails(input);
    assert.deepEqual(leaks(out, secrets), [], `${input} -> ${out}`);
    assert.ok(out.includes(HIDDEN), `${input} -> ${out}`);
  }
});

test("URLs lose everything after the scheme; contact addresses and secrets are hidden", () => {
  assert.equal(hideHostDetails("GET https://canary.example.com:8443/panel/x?token=1 ok"), "GET https://<hidden> ok");
  assert.equal(hideHostDetails("see file:///etc/canary"), "see file://<hidden>");
  assert.equal(hideHostDetails("mail canary.person+tag@mail.example.invalid now"), "mail <hidden> now");
  assert.ok(!hideHostDetails("client_secret=canary-client-secret-7d3e9b1a5c20f8e4").includes("canary-client-secret"));
  // Addresses first, then details: a URL with an address in it ends as the bare scheme.
  assert.equal(hideHostText("fetch http://10.0.0.5:8080/api/v1 ok"), "fetch http://<hidden> ok");
});

test("ports, protocols, clock times, versions, file names and ordinary words are kept", () => {
  for (const kept of [
    "Overmap game  7777/udp  TCP/UDP", "OK   TCP 5432 postgres", "WAIT UDP 7777 Overmap game", "tick 10:20:30.123Z done",
    "version 1.2.3 build 2026.12.19", "see readme.md and run.sh", "a/b and/or n/a", "dune-postgres is up", "Hagga_1 Current: always-on",
    "ratio 3/4 on 12/31", "Foo::bar app::module::run"
  ]) {
    assert.equal(hideHostText(kept), kept);
  }
  // A port row after a path is not swallowed into the path.
  assert.equal(hideHostDetails("/data/x 7777/udp"), "<hidden> 7777/udp");
});

test("hideHostValue walks objects and arrays and leaves other values alone", () => {
  assert.deepEqual(
    hideHostValue({ a: "ip 203.0.113.7", b: ["/home/canary", 3, null, { c: "x@y.example.invalid" }], d: true }),
    { a: "ip <hidden>", b: ["<hidden>", 3, null, { c: "<hidden>" }], d: true }
  );
});

test("infraView exposes the same helpers, not a second copy", () => {
  assert.equal(infraView.stripAddresses, hideAddresses);
  assert.equal(infraView.stripHostDetails, hideHostDetails);
});

// A readiness excerpt or log can be hundreds of kilobytes of one long token. Each
// input below made the earlier patterns re-scan the whole run from every start.
test("long runs of word, hex, colon, dot, slash and at-sign characters are scanned in linear time", () => {
  const size = 120_000;
  const inputs = {
    word: "a".repeat(size),
    hex: "0123456789abcdef".repeat(size / 16),
    hexColon: "dead:".repeat(size / 5),
    digitColon: "1:".repeat(size / 2),
    colons: ":".repeat(size),
    dots: "a.".repeat(size / 2),
    slashes: "/a".repeat(size / 2),
    longSegment: `/${"a".repeat(size)}`,
    ats: "x@".repeat(size / 2),
    emailLike: `${"a".repeat(size)}@`,
    spaces: "/a b".repeat(size / 4),
    digitsDots: "1.".repeat(size / 2),
    mixed: "ab:cd/ef.gh@ij ".repeat(size / 15)
  };
  for (const [name, input] of Object.entries(inputs)) {
    const started = performance.now();
    hideHostText(input);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 1500, `${name}: ${Math.round(elapsed)} ms for ${input.length} characters`);
  }
});
