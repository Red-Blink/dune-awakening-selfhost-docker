import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BATTLEYE_MESSAGE, createVoiceRelay, parseVoiceRelayEnv, VoiceRelayError } from "../src/services/voiceRelay.js";
import { actionForRoute } from "../src/actions.js";
import { DEFAULT_POLICIES, evaluate } from "../src/policy.js";
import { selectableNamespaces } from "../src/apiKeyScopes.js";
import { redact, redactValue } from "../src/redact.js";

const FP = "00112233445566778899aabbccddeeff";

function installation({ env = "", compose = true, script = true, stampAt = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "voicerelay-"));
  mkdirSync(join(root, "runtime", "scripts"), { recursive: true });
  mkdirSync(join(root, "runtime", "generated"), { recursive: true });
  mkdirSync(join(root, "runtime", "secrets"), { recursive: true });
  mkdirSync(join(root, "runtime", "director", "config"), { recursive: true });
  if (compose) writeFileSync(join(root, "docker-compose.voice-relay.yml"), "name: x\n");
  if (script) writeFileSync(join(root, "runtime", "scripts", "voice-relay.sh"), "#!/bin/sh\n");
  if (env) writeFileSync(join(root, "runtime", "generated", "voice-relay.env"), env);
  writeFileSync(join(root, "runtime", "secrets", "gme-appkey.txt"), "SECRETAPPKEY1234");
  writeFileSync(join(root, "runtime", "secrets", "voice-relay-identity.txt"), "aa".repeat(32));
  writeFileSync(join(root, "runtime", "director", "config", "director_config.ini"), "[GmeSettings]\nGmeAppKey=SECRETAPPKEY1234\n");
  if (stampAt) {
    const stamp = join(root, "runtime", "generated", "voice-relay.director-stamp");
    writeFileSync(stamp, "");
    utimesSync(stamp, stampAt, stampAt);
  }
  return root;
}

// A fake `run`: answers docker inspect/exec for the relay and the Director, records every call.
function fakeRun({ relay = "running", health = "healthy", started = "2026-11-28T01:00:00Z", director = "2026-11-28T02:00:00Z",
  fingerprint = FP, scriptFails = false, battleye = "off", enableExit = 0, signed = true, directorUp = "true" } = {}) {
  const calls = [];
  const run = async (file, args, options) => {
    calls.push({ file, args, cwd: options?.cwd });
    if (file === "docker" && args[0] === "inspect" && args.at(-1) === "dune-voice-relay") {
      if (!relay) throw new Error("No such container");
      return `${relay}\t${health}\t${started}\n`;
    }
    if (file === "docker" && args[0] === "inspect" && args.at(-1) === "dune-director") {
      if (!director) throw new Error("No such container");
      const lib = signed ? "/Tools/Battlegroups/Director/BattlegroupDirector/libAuthbuffer.so " : "";
      return `${directorUp}\t${director}\t/opt/dune-director-bundle ${lib}\n`;
    }
    if (file === "docker" && args[0] === "exec") return `${fingerprint}\n`;
    if (file.endsWith("voice-relay.sh")) {
      if (args[0] === "battleye") return `${battleye}\n`;
      if (["enable", "configure"].includes(args[0]) && enableExit) throw Object.assign(new Error("refused"), { code: enableExit, stderr: "BattlEye is on" });
      if (scriptFails) throw Object.assign(new Error("boom"), { stderr: "GmeAppKey=SECRETAPPKEY1234 build failed" });
      return "";
    }
    throw new Error(`unexpected ${file} ${args.join(" ")}`);
  };
  return { run, calls };
}

const ENV_ON = "DUNE_VOICE_RELAY_ENABLED=true\nVOICE_RELAY_PORT=19790\nVOICE_RELAY_APPID=1000000001\nVOICE_RELAY_MAX_RANGE=15000\nVOICE_RELAY_LOG_PINGS=0\n";

test("env parsing falls back to safe defaults", () => {
  assert.deepEqual(parseVoiceRelayEnv(ENV_ON), { configured: true, enabled: true, port: 19790, maxRange: 15000, stoppedReason: "", paused: false, tokenTtlHours: 24 });
  assert.deepEqual(parseVoiceRelayEnv("DUNE_VOICE_RELAY_ENABLED=yes\nVOICE_RELAY_PORT=80\nVOICE_RELAY_MAX_RANGE=999999\nVOICE_RELAY_STOPPED_REASON=weird\n"),
    { configured: true, enabled: false, port: 19790, maxRange: 10000, stoppedReason: "", paused: false, tokenTtlHours: 24 });
  assert.deepEqual(parseVoiceRelayEnv("DUNE_VOICE_RELAY_ENABLED=false\nVOICE_RELAY_STOPPED_REASON=battleye\n").stoppedReason, "battleye");
  assert.deepEqual(parseVoiceRelayEnv("garbage; rm -rf /\n"), { configured: false, enabled: false, port: 19790, maxRange: 10000, stoppedReason: "", paused: false, tokenTtlHours: 24 });
});

test("status shows state, settings and the fingerprint while running", async () => {
  const root = installation({ env: ENV_ON });
  const { run } = fakeRun();
  const status = await createVoiceRelay({ repoRoot: root, run }).status();
  assert.deepEqual(status, { available: true, enabled: true, running: true, state: "running", health: "healthy", port: 19790,
    maxRange: 15000, fingerprint: FP, directorRunning: true, restartNeeded: false, signedTokens: true, paused: false, tokenTtlHours: 24,
    battleye: false, stoppedReason: "", startedAt: "2026-11-28T01:00:00Z", busy: "" });
});

test("BattlEye: status reports it, enabling is refused with a clear message, a BattlEye stop is reported", async () => {
  const root = installation({ env: "DUNE_VOICE_RELAY_ENABLED=false\nVOICE_RELAY_STOPPED_REASON=battleye\n" });
  const { run } = fakeRun({ battleye: "on", enableExit: 3, relay: null });
  const relay = createVoiceRelay({ repoRoot: root, run });
  const status = await relay.status();
  assert.equal(status.battleye, true);
  assert.equal(status.stoppedReason, "battleye");
  await assert.rejects(relay.configure({ enabled: true }), (e) => e.status === 409 && e.message === BATTLEYE_MESSAGE);
  // Any other failure exit stays the generic 502.
  const other = createVoiceRelay({ repoRoot: root, run: fakeRun({ enableExit: 1 }).run });
  await assert.rejects(other.configure({ enabled: true }), (e) => e.status === 502 && e.message !== BATTLEYE_MESSAGE);
});

test("simultaneous status reads share one BattlEye check", async () => {
  const root = installation({ env: ENV_ON });
  const { run, calls } = fakeRun();
  const relay = createVoiceRelay({ repoRoot: root, run });
  await Promise.all([relay.status(), relay.status(), relay.status()]);
  assert.equal(calls.filter((c) => c.args[0] === "battleye").length, 1);
  await relay.status(); // cached
  assert.equal(calls.filter((c) => c.args[0] === "battleye").length, 1);
});

test("the fingerprint is only fetched while running, and cached per container start", async () => {
  const root = installation({ env: ENV_ON });
  const stopped = fakeRun({ relay: "exited" });
  assert.equal((await createVoiceRelay({ repoRoot: root, run: stopped.run }).status()).fingerprint, "");
  assert.equal(stopped.calls.filter((c) => c.args[0] === "exec").length, 0);

  const running = fakeRun();
  const relay = createVoiceRelay({ repoRoot: root, run: running.run });
  await relay.status();
  await relay.status();
  assert.equal(running.calls.filter((c) => c.args[0] === "exec").length, 1);
  const odd = fakeRun({ fingerprint: "not-a-fingerprint" });
  assert.equal((await createVoiceRelay({ repoRoot: root, run: odd.run }).status()).fingerprint, "");
});

test("restartNeeded: the Director started before the last change it must pick up", async () => {
  const change = new Date("2026-11-28T03:00:00Z");
  const before = installation({ env: ENV_ON, stampAt: change });
  assert.equal((await createVoiceRelay({ repoRoot: before, run: fakeRun({ director: "2026-11-28T02:00:00Z" }).run }).status()).restartNeeded, true);
  assert.equal((await createVoiceRelay({ repoRoot: before, run: fakeRun({ director: "2026-11-28T04:00:00Z" }).run }).status()).restartNeeded, false);
  assert.equal((await createVoiceRelay({ repoRoot: before, run: fakeRun({ director: null }).run }).status()).restartNeeded, false);
  const noStamp = installation({ env: ENV_ON });
  assert.equal((await createVoiceRelay({ repoRoot: noStamp, run: fakeRun().run }).status()).restartNeeded, false);
});

test("signedTokens and paused: the Director mount and the env file", async () => {
  const root = installation({ env: ENV_ON + "VOICE_RELAY_PAUSED=true\nVOICE_TOKEN_TTL_HOURS=12\n" });
  const signed = await createVoiceRelay({ repoRoot: root, run: fakeRun().run }).status();
  assert.equal(signed.signedTokens, true);
  assert.equal(signed.paused, true);
  assert.equal(signed.tokenTtlHours, 12);
  assert.equal((await createVoiceRelay({ repoRoot: root, run: fakeRun({ signed: false }).run }).status()).signedTokens, false);
  assert.equal((await createVoiceRelay({ repoRoot: root, run: fakeRun({ director: null }).run }).status()).signedTokens, false);
  assert.equal(parseVoiceRelayEnv("VOICE_TOKEN_TTL_HOURS=500\n").tokenTtlHours, 24);
});

test("restartNeeded: a running Director without the token library needs one; a stopped one doesn't", async () => {
  const root = installation({ env: ENV_ON });
  const unsigned = await createVoiceRelay({ repoRoot: root, run: fakeRun({ signed: false }).run }).status();
  assert.equal(unsigned.directorRunning, true);
  assert.equal(unsigned.restartNeeded, true);
  const stopped = await createVoiceRelay({ repoRoot: root, run: fakeRun({ directorUp: "false", signed: false }).run }).status();
  assert.equal(stopped.directorRunning, false);
  assert.equal(stopped.restartNeeded, false);
  const missing = await createVoiceRelay({ repoRoot: root, run: fakeRun({ director: null }).run }).status();
  assert.equal(missing.directorRunning, false);
  assert.equal(missing.restartNeeded, false);
  // Paused or off: tokens don't matter, so no restart is asked for.
  const paused = installation({ env: ENV_ON + "VOICE_RELAY_PAUSED=true\n" });
  assert.equal((await createVoiceRelay({ repoRoot: paused, run: fakeRun({ signed: false }).run }).status()).restartNeeded, false);
  const off = installation({ env: "DUNE_VOICE_RELAY_ENABLED=false\n" });
  assert.equal((await createVoiceRelay({ repoRoot: off, run: fakeRun({ signed: false }).run }).status()).restartNeeded, false);
});

test("nothing secret is ever read or returned", async () => {
  const root = installation({ env: ENV_ON, stampAt: new Date() });
  const reads = [];
  const read = (path, enc) => { reads.push(String(path)); return readFileSync(path, enc); };
  const stats = [];
  const stat = (path) => { stats.push(String(path)); return statSync(path); };
  const relay = createVoiceRelay({ repoRoot: root, run: fakeRun().run, read, stat });
  const status = await relay.status();
  assert.ok(!JSON.stringify(status).includes("SECRET"));
  assert.ok(!JSON.stringify(status).includes("aaaa"));
  for (const path of [...reads, ...stats]) {
    assert.ok(!path.includes(join("runtime", "secrets")), `read ${path}`);
    assert.ok(!path.endsWith("director_config.ini"), `read ${path}`);
  }
});

test("configure passes only validated integers, as separate arguments", async () => {
  const root = installation({ env: ENV_ON });
  const { run, calls } = fakeRun();
  const relay = createVoiceRelay({ repoRoot: root, run });
  const script = resolve(root, "runtime", "scripts", "voice-relay.sh");
  await relay.configure({ enabled: true, port: 19795, maxRange: 20000 });
  await relay.configure({ enabled: true });
  await relay.configure({ enabled: false, port: 19795 });
  const scriptCalls = calls.filter((c) => c.file === script && c.args[0] !== "battleye").map((c) => [c.args, c.cwd]);
  assert.deepEqual(scriptCalls, [
    [["configure", "--port", "19795", "--max-range", "20000"], root],
    [["configure"], root],
    [["disable"], root]
  ]);
});

test("turning it on runs enable; saving while it is on (or paused) runs configure, which never resumes it", async () => {
  const script = (calls) => calls.filter((c) => c.file.endsWith("voice-relay.sh") && c.args[0] !== "battleye").map((c) => c.args);
  const off = fakeRun();
  await createVoiceRelay({ repoRoot: installation({ env: "DUNE_VOICE_RELAY_ENABLED=false\n" }), run: off.run }).configure({ enabled: true, port: 19795 });
  const fresh = fakeRun();
  await createVoiceRelay({ repoRoot: installation(), run: fresh.run }).configure({ enabled: true, port: 19795 });
  for (const calls of [off.calls, fresh.calls]) assert.deepEqual(script(calls), [["enable", "--port", "19795"]]);
  const paused = fakeRun();
  await createVoiceRelay({ repoRoot: installation({ env: ENV_ON + "VOICE_RELAY_PAUSED=true\n" }), run: paused.run }).configure({ enabled: true, maxRange: 20000 });
  assert.deepEqual(script(paused.calls), [["configure", "--max-range", "20000"]]);
  // BattlEye refuses either way with the same message.
  const refused = createVoiceRelay({ repoRoot: installation({ env: ENV_ON }), run: fakeRun({ enableExit: 3 }).run });
  await assert.rejects(refused.configure({ enabled: true }), (e) => e.status === 409 && e.message === BATTLEYE_MESSAGE);
});

test("bad input never reaches the script", async () => {
  const root = installation({ env: ENV_ON });
  const { run, calls } = fakeRun();
  const relay = createVoiceRelay({ repoRoot: root, run });
  const bad = [
    { enabled: "true" }, { enabled: 1 }, {}, { enabled: true, port: 80 }, { enabled: true, port: 70000 },
    { enabled: true, port: "19790" }, { enabled: true, port: 19790.5 }, { enabled: true, maxRange: 999 },
    { enabled: true, maxRange: 50001 }, { enabled: true, port: "1; rm -rf /" }
  ];
  for (const body of bad) {
    await assert.rejects(relay.configure(body), (e) => e instanceof VoiceRelayError && e.status === 400, JSON.stringify(body));
  }
  await assert.rejects(relay.rotateKey({}), { status: 400 });
  await assert.rejects(relay.rotateKey({ confirmed: "true" }), { status: 400 });
  assert.equal(calls.filter((c) => c.file.endsWith("voice-relay.sh")).length, 0);
});

test("rotate-key runs the script and returns the new status", async () => {
  const root = installation({ env: ENV_ON });
  const { run, calls } = fakeRun();
  await createVoiceRelay({ repoRoot: root, run }).rotateKey({ confirmed: true });
  assert.deepEqual(calls.find((c) => c.file.endsWith("voice-relay.sh")).args, ["rotate-key"]);
});

test("a failure gives a fixed message, never the script's output", async () => {
  const root = installation({ env: ENV_ON });
  const relay = createVoiceRelay({ repoRoot: root, run: fakeRun({ scriptFails: true }).run });
  for (const call of [() => relay.configure({ enabled: true }), () => relay.rotateKey({ confirmed: true })]) {
    await assert.rejects(call(), (e) => e.status === 502 && !e.message.includes("SECRET") && !e.message.includes("boom"));
  }
});

test("a second change while the first runs is refused, and a failure frees the lock", async () => {
  const root = installation({ env: ENV_ON });
  let release;
  const gate = new Promise((r) => { release = r; });
  let fail = false;
  const base = fakeRun();
  const run = async (file, args, options) => {
    if (file.endsWith("voice-relay.sh") && args[0] !== "battleye") {
      await gate;
      if (fail) throw new Error("build failed");
      return "";
    }
    return base.run(file, args, options);
  };
  const relay = createVoiceRelay({ repoRoot: root, run });
  const first = relay.configure({ enabled: true });
  assert.equal((await relay.status()).busy, "configure");
  await assert.rejects(relay.rotateKey({ confirmed: true }), { status: 409 });
  fail = true;
  release();
  await assert.rejects(first, { status: 502 });
  fail = false;
  await assert.doesNotReject(relay.configure({ enabled: false }));
});

test("an installation without the relay reports it as not available", async () => {
  const root = installation({ compose: false, script: false });
  const { run, calls } = fakeRun();
  const relay = createVoiceRelay({ repoRoot: root, run });
  const status = await relay.status();
  assert.equal(status.available, false);
  assert.equal(status.enabled, false);
  assert.equal(calls.length, 0);
  await assert.rejects(relay.configure({ enabled: true }), { status: 404 });
});

test("routes are owner-only settings actions that no API key can reach", () => {
  assert.equal(actionForRoute("/api/settings/voice-relay", "GET"), "settings:read");
  assert.equal(actionForRoute("/api/settings/voice-relay", "POST"), "settings:write");
  assert.equal(actionForRoute("/api/settings/voice-relay/rotate-key", "POST"), "settings:write");
  assert.equal(evaluate({ tier: "owner" }, "settings:write", DEFAULT_POLICIES), true);
  for (const tier of ["admin", "moderator", "player", "observer"]) {
    assert.equal(evaluate({ tier }, "settings:write", DEFAULT_POLICIES), false, tier);
    assert.equal(evaluate({ tier }, "settings:read", DEFAULT_POLICIES), false, tier);
  }
  assert.equal(selectableNamespaces().includes("settings"), false);
});

test("a GME AppKey is redacted in text and in audit details", () => {
  assert.equal(redact("GmeAppKey=SECRETAPPKEY1234 ok"), "GmeAppKey=<redacted> ok");
  assert.deepEqual(redactValue({ gmeAppKey: "SECRETAPPKEY1234", port: 19790 }), { gmeAppKey: "<redacted>", port: 19790 });
});

test("routes: status answers, bad bodies are refused, nothing runs", { timeout: 30_000 }, async () => {
  const apiRoot = resolve(import.meta.dirname, "..");
  const port = await new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const chosen = probe.address().port;
      probe.close((error) => error ? reject(error) : resolvePort(chosen));
    });
  });
  const base = `http://127.0.0.1:${port}`;
  const repoRoot = mkdtempSync(join(tmpdir(), "dune-voice-relay-http-"));
  mkdirSync(join(repoRoot, "console/web/dist"), { recursive: true });
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: apiRoot,
    shell: false,
    stdio: ["ignore", "ignore", "ignore"],
    env: {
      ...process.env,
      DUNE_DOCKER_DIR: repoRoot,
      ADMIN_AUTH_DISABLED: "1",
      ADMIN_MOCK_MODE: "1",
      ADMIN_AUTO_START_STACK_ON_BOOT: "0",
      ADMIN_BIND_HOST: "127.0.0.1",
      ADMIN_BIND_PORT: String(port),
      ADMIN_STATIC_DIR: join(repoRoot, "console/web/dist")
    }
  });
  let spawnError;
  const exited = new Promise((resolveExit) => {
    child.once("exit", resolveExit);
    child.once("error", (error) => { spawnError = error; resolveExit(); });
  });
  try {
    let ready = false;
    for (let i = 0; i < 200; i += 1) {
      try { ready = (await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1000) })).ok; } catch {}
      if (ready || child.exitCode !== null || spawnError) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(ready, true, `Test Console did not start (exit=${child.exitCode}, spawn=${spawnError?.code || "ok"})`);
    const get = await fetch(`${base}/api/settings/voice-relay`);
    assert.equal(get.status, 200);
    assert.equal(get.headers.get("cache-control"), "no-store");
    assert.equal((await get.json()).available, false); // this temp repo ships no relay files

    const post = (path, body) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await post("/api/settings/voice-relay", { enabled: "yes" })).status, 400);
    assert.equal((await post("/api/settings/voice-relay", { enabled: true, port: 80 })).status, 400);
    assert.equal((await post("/api/settings/voice-relay", { enabled: true })).status, 404);
    assert.equal((await post("/api/settings/voice-relay/rotate-key", {})).status, 400);

    // Notices: settings round-trip, bad ones are refused with a reason.
    const notices = await (await fetch(`${base}/api/settings/voice-relay/notices`)).json();
    assert.equal(notices.settings.joined, "first");
    assert.equal(notices.settings.tipEnabled, false);
    const saved = await post("/api/settings/voice-relay/notices", { settings: { ...notices.settings, joined: "every" } });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).settings.joined, "every");
    const refused = await post("/api/settings/voice-relay/notices", { settings: { ...notices.settings, url: "http://example.com" } });
    assert.equal(refused.status, 400);
    assert.match((await refused.json()).error, /https:\/\//);

    const cleared = await post("/api/settings/voice-relay/notices", { clearOptOuts: true });
    assert.equal((await cleared.json()).optedOut, 0);

    // Voice blocks: the list, unblocking by account, and an unreadable list is an error, not empty.
    assert.deepEqual(await (await fetch(`${base}/api/players/voice-blocks`)).json(), { blocks: [] });
    const unblock = (id) => fetch(`${base}/api/players/voice-blocks/${id}`, { method: "DELETE" });
    assert.equal((await (await unblock("ABCDEF1234567890")).json()).wasBlocked, false);
    assert.equal((await unblock("not-an-id")).status, 409);
    assert.equal((await fetch(`${base}/api/players/82/voice-block`, { method: "PATCH" })).status, 405);
    writeFileSync(join(repoRoot, "runtime/generated/voice-blocks.json"), "oops");
    assert.equal((await fetch(`${base}/api/players/voice-blocks`)).status, 500);
    assert.equal((await unblock("ABCDEF1234567890")).status, 500);
    assert.equal((await post("/api/settings/voice-relay/rotate-key", { confirmed: true })).status, 404);
  } finally {
    if (child.exitCode === null && child.signalCode === null && !spawnError) {
      child.kill("SIGTERM");
      const forceKill = setTimeout(() => child.kill("SIGKILL"), 3000);
      try { await exited; } finally { clearTimeout(forceKill); }
    } else {
      await exited;
    }
    rmSync(repoRoot, { recursive: true, force: true });
  }
});
