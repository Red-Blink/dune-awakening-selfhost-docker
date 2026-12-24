import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { codeFor, enroll, getFreePort, nextTotpCode, startConsole, stopProcess, waitForHealth } from "../test-support/consoleHarness.js";

// QA T22 (#1839): the sign-in rate limit behind a reverse proxy, with and without
// CONSOLE_TRUSTED_PROXY_IPS. loginRateLimitProxyIp.integration.test.js writes X-Forwarded-For from the
// test client; here a separate proxy PROCESS sits in front of the real console server and appends the
// address that connected to it, as nginx's proxy_add_x_forwarded_for does. The visitors are real distinct
// source addresses on the loopback range (127.0.0.2, 127.0.0.3, 127.0.0.9), not made-up header values.
//
// This is a stand-in proxy (test-support/forwardProxy.js), not nginx.

const PROXY_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "test-support", "forwardProxy.js");
const CLIENT_A = "127.0.0.2";
const CLIENT_B = "127.0.0.3";
const STRANGER = "127.0.0.9"; // reaches the console directly, so it is not the trusted proxy
// maxAttempts is 8: the check runs before the failure is recorded, so the ninth request is the first refused.
const TO_TRIP = 9;

function post(port, from, body, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({
      host: "127.0.0.1", port, path: "/api/auth/login", method: "POST", localAddress: from,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(data), ...extraHeaders },
    }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
    req.on("error", reject);
    req.end(data);
  });
}

async function startProxy(listenPort, upstreamPort) {
  const child = spawn(process.execPath, [PROXY_SCRIPT, String(listenPort), String(upstreamPort)], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (c) => { out += c; });
  child.stderr.on("data", (c) => { out += c; });
  const deadline = Date.now() + 10000;
  while (!out.includes("listening")) {
    if (Date.now() > deadline || child.exitCode !== null) throw new Error(`proxy did not start: ${out}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  return child;
}

async function stack(t, env) {
  const dir = mkdtempSync(join(tmpdir(), "rl-reverse-proxy-"));
  const consolePort = await getFreePort();
  const proxyPort = await getFreePort();
  const proc = startConsole(consolePort, dir, env);
  let proxy;
  t.after(async () => { await stopProcess(proxy); await stopProcess(proc.child); rmSync(dir, { recursive: true, force: true }); });
  await waitForHealth(consolePort, 20000, proc.logs);
  proxy = await startProxy(proxyPort, consolePort);
  return { dir, consolePort, proxyPort };
}

async function failTimes(port, from, n, body, headers) {
  let last;
  for (let i = 0; i < n; i += 1) last = await post(port, from, body(i), headers);
  return last;
}

test("T22 unset: CONSOLE_TRUSTED_PROXY_IPS not set -- every visitor behind the proxy shares one limiter key", async (t) => {
  const { dir, proxyPort } = await stack(t, { ADMIN_PASSWORD: "t22-unset-password" });
  assert.equal(await failTimes(proxyPort, CLIENT_A, TO_TRIP, (i) => ({ password: `wrong-${i}` })), 429, "client A trips the limiter through the proxy");
  assert.equal(await post(proxyPort, CLIENT_B, { password: "wrong-b" }), 429, "client B, a different address, is locked with A: both look like the proxy");
  assert.equal(await post(proxyPort, CLIENT_B, { password: "t22-unset-password" }), 429, "even the right password from B is refused");
  void dir;
});

test("T22 set: proxy trusted -- A's wrong codes and passwords lock A only; B signs in; forged headers are ignored", async (t) => {
  const { dir, consolePort, proxyPort } = await stack(t, { CONSOLE_TOTP_ENABLED: "1", CONSOLE_TRUSTED_PROXY_IPS: "127.0.0.1" });
  const { password, secret, step } = await enroll(consolePort, dir, { assert });
  const wrongCode = ["000000", "000001", "000002", "000003", "000004", "000005"].find((c) => ![-2, -1, 0, 1, 2].map((o) => codeFor(secret, o)).includes(c));

  // Client A, through the proxy: four wrong codes with the right password (under the account's own
  // five-code limit, so only the address limiter counts them), then wrong passwords until it trips.
  for (let i = 0; i < 4; i += 1) assert.equal(await post(proxyPort, CLIENT_A, { password, totpCode: wrongCode }), 401, "wrong code is refused, not yet blocked");
  assert.equal(await failTimes(proxyPort, CLIENT_A, TO_TRIP - 4, (i) => ({ password: `wrong-${i}`, totpCode: wrongCode })), 429, "A is locked after nine failures");
  assert.equal(await post(proxyPort, CLIENT_A, { password, totpCode: (await nextTotpCode(secret, step)).code }), 429, "A stays locked even with the right password and code");

  // Client B, through the same proxy, is not locked and signs in with its password and code.
  const next = await nextTotpCode(secret, step);
  assert.equal(await post(proxyPort, CLIENT_B, { password, totpCode: next.code }), 200, "B signs in while A is locked");

  // A forged leftmost X-Forwarded-For through the proxy is ignored: the proxy appends the real peer on the right.
  assert.equal(await post(proxyPort, CLIENT_A, { password: "wrong-forged" }, { "x-forwarded-for": CLIENT_B }), 429, "A claiming to be B is still A");

  // A forged header sent straight to the console from an untrusted peer is ignored, and does not frame B.
  assert.equal(await failTimes(consolePort, STRANGER, TO_TRIP, (i) => ({ password: `wrong-${i}` }), { "x-forwarded-for": `${CLIENT_B}, ${CLIENT_B}` }), 429, "the stranger is keyed on its own address and locks itself");
  assert.equal(await post(consolePort, "127.0.0.8", { password: "wrong-fresh" }, { "x-forwarded-for": "198.51.100.77" }), 401, "a new untrusted peer is not locked by the stranger's failures, and its forged address buys nothing");
  const again = await nextTotpCode(secret, next.step);
  assert.equal(await post(proxyPort, CLIENT_B, { password, totpCode: again.code }), 200, "B is still not locked after the forged-header traffic");
});
