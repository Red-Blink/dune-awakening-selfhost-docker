import test from "node:test";
import assert from "node:assert/strict";

import { bodyForHostView, jsonTextForViewer, MAX_DEPTH, scrubHostText, seesHostDetails, setHostRoots, sseFrameForViewer, textForViewer } from "../src/hostDataView.js";

const OWNER = { tier: "owner" };
const ADMIN = { tier: "admin" };
const MODERATOR = { tier: "moderator" };
const PLAYER = { tier: "player" };
// An API key carries the owner tier so the policy engine accepts it.
const API_KEY = { tier: "owner", apiKeyId: "key-1" };

test("only the Owner's own session sees host details", () => {
  assert.equal(seesHostDetails(OWNER), true);
  for (const session of [ADMIN, MODERATOR, PLAYER, API_KEY]) assert.equal(seesHostDetails(session), false);
});

test("addresses, contact addresses and host directories are replaced in text", () => {
  const text = [
    "Public mode advertises 45.33.77.99 while game UDP is bound on private host IP 192.168.77.88",
    "Backup file: /home/dune/dune-server/runtime/backups/base-1.dump",
    "Contact: ops.person@example.invalid",
    "link-local fe80::1ff:fe23:4567:890a and 2001:db8:0:0:0:0:0:7"
  ].join("\n");
  const shown = scrubHostText(text);
  for (const value of ["45.33.77.99", "192.168.77.88", "/home/dune", "ops.person@example.invalid", "fe80::1ff", "2001:db8"]) {
    assert.ok(!shown.includes(value), `${value} survived: ${shown}`);
  }
  assert.match(shown, /Backup file: base-1\.dump/);
  assert.match(shown, /\[address hidden\]/);
  assert.match(shown, /\[email hidden\]/);
});

test("text the pages parse is left alone", () => {
  const text = [
    "OK   Game server listening 7782/udp",
    "OK   Director 443/tcp  2026/12/19 10:15:30",
    "Listening on 127.0.0.1 and 0.0.0.0 and ::1",
    "GET /api/server/status 200",
    "see /homepage and /datasheet",
    "AUTO_UPDATE_TIME=04:30"
  ].join("\n");
  assert.equal(scrubHostText(text), text);
});

test("the install directory is hidden wherever it sits", () => {
  setHostRoots(["/dune-stack"]);
  try {
    assert.equal(scrubHostText("config in /dune-stack/runtime/generated/battlegroup.env"), "config in battlegroup.env");
    assert.equal(scrubHostText("C:\\Users\\ops\\dune\\runtime"), "runtime");
  } finally {
    setHostRoots([]);
  }
});

test("a command result keeps its shape: stdout, stderr and exit code, with the text scrubbed", () => {
  const body = { operation: "ports", stdout: "bound on 192.168.1.20\nOK 7782/udp", stderr: "see /var/log/dune/x.log", exitCode: 0 };
  for (const session of [ADMIN, MODERATOR, API_KEY]) {
    assert.deepEqual(bodyForHostView(session, body), {
      operation: "ports", stdout: "bound on [address hidden]\nOK 7782/udp", stderr: "see x.log", exitCode: 0
    });
  }
});

test("only the Owner gets the same object back; a request with no session is scrubbed like a non-Owner", () => {
  const body = { stdout: "bound on 192.168.1.20", exitCode: 0 };
  assert.equal(bodyForHostView(OWNER, body), body);
  for (const session of [undefined, null, {}, { tier: "" }, { tier: "owner", apiKeyId: "k" }, ADMIN]) {
    assert.equal(bodyForHostView(session, body).stdout, "bound on [address hidden]");
  }
});

test("the typed data parsed from the output is scrubbed too, and keeps its shape", () => {
  const body = {
    stdout: "Server IP: 45.33.77.99", stderr: "", exitCode: 0, schemaVersion: 1, ok: true,
    data: { summary: { overall: "RUNNING", serverIp: "45.33.77.99", population: { current: 3, capacity: 40 } }, containers: [{ name: "game", status: "Up" }] }
  };
  const shown = bodyForHostView(ADMIN, body);
  assert.equal(shown.data.summary.serverIp, "[address hidden]");
  assert.equal(shown.data.summary.overall, "RUNNING");
  assert.deepEqual(shown.data.summary.population, { current: 3, capacity: 40 });
  assert.deepEqual(shown.data.containers, body.data.containers);
});

test("nested command results (map status) and their data are scrubbed", () => {
  const body = {
    maps: { stdout: "host 10.1.2.3", exitCode: 0 }, services: { stdout: "ok", exitCode: 0 },
    data: { maps: [{ map: "Survival_1", note: "10.1.2.3" }] }
  };
  const shown = bodyForHostView(MODERATOR, body);
  assert.equal(shown.maps.stdout, "host [address hidden]");
  assert.equal(shown.data.maps[0].note, "[address hidden]");
  assert.equal(shown.data.maps[0].map, "Survival_1");
});

test("deny by default: every string is scrubbed, whatever the field is called (task results, errors, rows)", () => {
  const body = {
    task: { id: "t1", status: "failed", progressMessage: "bound 192.168.5.5", errorMessage: "cannot write /dune/runtime/x.log",
      logLines: ["connect from 203.0.113.9", "mail ops@example.invalid"], stdoutLike: { deep: ["/backup/db/base.dump"] } },
    rows: [{ character_name: "10.0.0.7", note: "/home/x/y" }]
  };
  const shown = JSON.stringify(bodyForHostView(MODERATOR, body));
  for (const value of ["192.168.5.5", "/dune", "203.0.113.9", "ops@example", "/backup", "10.0.0.7", "/home"]) assert.ok(!shown.includes(value), `${value} survived: ${shown}`);
  assert.deepEqual(bodyForHostView(ADMIN, [1, 2, 3]), [1, 2, 3]);
  assert.equal(bodyForHostView(ADMIN, null), null);
  assert.equal(bodyForHostView(ADMIN, 7), 7);
});

test("a value nested beyond the depth limit is replaced, not passed through", () => {
  let body = { leaf: "192.168.1.1" };
  for (let i = 0; i < MAX_DEPTH + 2; i += 1) body = { next: body };
  const shown = JSON.stringify(bodyForHostView(ADMIN, body));
  assert.ok(!shown.includes("192.168.1.1"));
  assert.match(shown, /\[hidden\]/);
});

test("object keys that look like paths or addresses are scrubbed, and colliding keys survive", () => {
  const shown = bodyForHostView(ADMIN, { "/srv/dune/runtime/a.log": 1, "10.1.2.3": 2, "/opt/x/a.log": 3, plain: 4 });
  const keys = Object.keys(shown);
  assert.ok(!keys.some((key) => key.includes("/srv") || key.includes("10.1.2.3")), keys.join());
  assert.equal(Object.values(shown).length, 4);
  assert.equal(shown.plain, 4);
});

test("host paths of every shape are cut to the last name", () => {
  const cases = [
    ["/dune", "dune"], ["see /dune", "see dune"], ["/dune/runtime/x.log", "x.log"], ["/backup/db/base.dump", "base.dump"], ["/app/src/server.js", "server.js"],
    ["/proc/1/cmdline", "cmdline"], ["/home/my user/dune stack/runtime", "runtime"], ["/srv/a/b", "b"], ["at /opt/x then /var/y/z", "at x then z"],
    ["./runtime/generated/battlegroup.env", "battlegroup.env"], ["../secrets/token.txt", "token.txt"], ["~/dune/.env", ".env"],
    ["runtime/generated/battlegroup.env", "battlegroup.env"], ["generated/foo.json", "foo.json"], ["C:\\Program Files\\Dune\\runtime\\x.log", "x.log"],
    ["\\\\nas\\share\\dune", "dune"], ["/mnt/data/dune/x", "x"], ["/custom/place/here", "here"]
  ];
  for (const [text, want] of cases) assert.equal(scrubHostText(text), want, text);
});

test("web paths, asset paths, dates, ports and versions are not host paths", () => {
  for (const text of [
    "GET /api/server/status 200", "open /assets/dune/logo.png", "/Game/Items/Weapons/Rifle.Rifle", "/addon-test-preview/0123456789abcdef/index.html", "redirect /auth/discord/callback",
    "2026/12/19 10:15:30", "OK 7782/udp", "application/json", "and/or", "version 1.2.3", "https://github.com/some/long/path.html"
  ]) assert.equal(scrubHostText(text), text);
});

test("the registered install roots are cut wherever they are", () => {
  setHostRoots(["/odd place/stack-x"]);
  try {
    assert.equal(scrubHostText("config in /odd place/stack-x/runtime/generated/b.env now"), "config in b.env now");
  } finally {
    setHostRoots([]);
  }
});

test("IPv6 addresses are found after a colon, a letter, in brackets, mapped and with a zone", () => {
  for (const text of [
    "ip:2001:db8::7", "addr2001:db8::7", "[2001:db8::7]:8080", "peer=fe80::1ff:fe23:4567:890a%eth0", "::ffff:192.168.1.9", "x::ffff:c0a8:0109",
    "v6:2001:0db8:0000:0000:0000:0000:0000:0007", "from 2001:db8:abcd:12::"
  ]) {
    const shown = scrubHostText(text);
    assert.ok(!/2001|fe80|192\.168|c0a8|abcd/.test(shown), `${text} -> ${shown}`);
    assert.match(shown, /\[address hidden\]/, text);
  }
  for (const text of ["::1", "listen [::]:80", "mac aa:bb:cc:dd:ee:ff", "std::string and UWorld::SpawnActor and Dead::Beef", "time 10:15:30", "key=a:b"]) assert.equal(scrubHostText(text), text, text);
});

test("e-mail addresses: Unicode local parts, quoted local parts, hosts without a dot", () => {
  for (const email of ["jürgen.müller@example.invalid", "用户@例子.广告", "\"john doe\"@example.invalid", "root@localhost", "a+b@sub.example.invalid", "x@y"]) {
    const shown = scrubHostText(`mail ${email} now`);
    assert.equal(shown, "mail [email hidden] now", email);
  }
  assert.equal(scrubHostText("@everyone and a @ b"), "@everyone and a @ b");
});

test("long inputs are scrubbed in bounded time (no quadratic backtracking)", () => {
  const inputs = [
    "a".repeat(200000), `${"a.".repeat(100000)}@`, `${"a".repeat(100000)}@${"b".repeat(100000)}`, "@".repeat(100000), ":".repeat(100000), "1.".repeat(100000),
    "/".repeat(100000), `/home/${"a ".repeat(50000)}`, "0123456789abcdef:".repeat(10000), `${"x".repeat(5000)}/`.repeat(40)
  ];
  const started = performance.now();
  for (const input of inputs) scrubHostText(input);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 4000, `scrubbing long inputs took ${Math.round(elapsed)} ms`);
});

test("plain text, an SSE frame and JSON text for a viewer", () => {
  assert.equal(textForViewer(OWNER, "a 10.0.0.9"), "a 10.0.0.9");
  assert.equal(textForViewer(undefined, "a 10.0.0.9"), "a [address hidden]");
  const frame = `data: ${JSON.stringify({ task: { logLines: [{ line: "C:\\Users\\ops\\dune\\x.log 10.0.0.9" }] } })}\n\n`;
  assert.equal(sseFrameForViewer(OWNER, frame), frame);
  const shown = sseFrameForViewer(ADMIN, frame);
  assert.ok(!shown.includes("10.0.0.9") && !shown.includes("Users"), shown);
  assert.ok(shown.startsWith("data: ") && shown.endsWith("\n\n"));
  assert.equal(JSON.parse(shown.slice(6)).task.logLines[0].line, "x.log [address hidden]");
  const exported = jsonTextForViewer(ADMIN, JSON.stringify({ a: "10.0.0.9", b: "C:\\x\\y" }, null, 2));
  assert.deepEqual(JSON.parse(exported), { a: "[address hidden]", b: "y" });
});

test("the input is never changed, so a cached command result stays raw for the Owner", () => {
  const body = { stdout: "bound on 192.168.1.20", exitCode: 0, data: { ip: "192.168.1.20" } };
  const copy = structuredClone(body);
  bodyForHostView(ADMIN, body);
  assert.deepEqual(body, copy);
});

test("fields built from the output beside it (status, rows) are scrubbed too", () => {
  const body = {
    stdout: "Backup directory: /srv/dune/runtime/backups/db", stderr: "", exitCode: 0,
    status: { enabled: true, backupDirectory: "/srv/dune/runtime/backups/db", timer: "dune-backup.timer" },
    rows: [{ name: "base-1.dump", path: "/srv/dune/runtime/backups/db/base-1.dump", size: "1.2 MB" }]
  };
  const shown = bodyForHostView(ADMIN, body);
  assert.equal(shown.status.backupDirectory, "db");
  assert.equal(shown.status.timer, "dune-backup.timer");
  assert.deepEqual(shown.rows, [{ name: "base-1.dump", path: "base-1.dump", size: "1.2 MB" }]);
});

test("an install directory with pattern characters in its name matches only itself", () => {
  setHostRoots(["/stack/d.ne+x"]);
  try {
    assert.equal(scrubHostText("log in /stack/d.ne+x/runtime/out.log"), "log in out.log");
    // Not the registered root, but still a host path: the general path rule cuts it too.
    assert.equal(scrubHostText("log in /stack/dXnee/runtime/out.log"), "log in out.log");
    assert.equal(scrubHostText("see /stack/d.ne+xtra/file"), "see file");
  } finally {
    setHostRoots([]);
  }
});

// An adapter reply carries no session. The adapter route handler marks a reply built for an Owner
// actor, and only that is passed raw; every other adapter body (unmarked) is scrubbed as non-Owner.
test("a body marked as an Owner-actor adapter reply is passed raw; an unmarked one is scrubbed, whatever it claims", async () => {
  const { markOwnerActor } = await import("../src/hostScrub.js");
  const body = { ok: true, output: "listening on 192.168.77.88 in /home/canaryhost/runtime" };
  assert.deepEqual(bodyForHostView(undefined, markOwnerActor(body)), body);
  assert.equal(JSON.stringify(bodyForHostView(undefined, body)).includes("192.168.77.88"), false);
  assert.equal(JSON.stringify(bodyForHostView({ tier: "admin" }, body)).includes("canaryhost/runtime"), false);
  // A client cannot send the mark: it is a symbol, not text.
  const forged = JSON.parse('{"ok":true,"output":"192.168.77.88","host-view: owner-actor":true}');
  assert.equal(JSON.stringify(bodyForHostView(undefined, forged)).includes("192.168.77.88"), false);
});
