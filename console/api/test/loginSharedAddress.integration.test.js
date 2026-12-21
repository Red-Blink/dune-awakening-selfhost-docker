import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { api, cookieFrom, enroll, getFreePort, nextTotpCode, startConsole, stopProcess, waitForHealth } from "../test-support/consoleHarness.js";
import { OWNER_PASSWORD, startDiscordConsole } from "../test-support/discordConsole.js";

// #1791: behind a plain port forward every visitor shares one address, so failures from
// anyone used to lock the owner out too. A browser that has signed in before carries a
// signed known-browser cookie and is counted on its own; everyone else keeps the
// shared per-address limit, so guessing stays bounded.

const PASSWORD = "shared-address-test-password";
const post = (port, body, cookies = "") => fetch(`http://127.0.0.1:${port}/api/auth/login`, {
  method: "POST", headers: { "content-type": "application/json", ...(cookies ? { cookie: cookies } : {}) }, body: JSON.stringify(body)
});
// Failures from "someone else on the same address": no cookie, wrong password.
async function strangerFails(port, times) {
  let last;
  for (let i = 0; i < times; i += 1) last = await post(port, { password: `wrong-${i}` });
  return last;
}
async function plain(t, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "shared-address-"));
  const port = await getFreePort();
  const proc = startConsole(port, dir, { ADMIN_PASSWORD: PASSWORD, ...env });
  t.after(async () => { await stopProcess(proc.child); rmSync(dir, { recursive: true, force: true }); });
  await waitForHealth(port, 20000, proc.logs);
  return { dir, port };
}
async function ownerSignsInOnce(port) {
  const res = await post(port, { password: PASSWORD });
  assert.equal(res.status, 200);
  const device = cookieFrom(res, "asc_device");
  assert.ok(device, "a successful sign-in marks the browser as known");
  const body = await res.json();
  return { device: `asc_device=${device}`, session: `asc_session=${cookieFrom(res)}`, csrf: body.csrfToken, setCookie: res.headers.getSetCookie() };
}

test("eight bad passwords from one address do not stop the owner's known browser, and the stranger stays blocked", async (t) => {
  const { port } = await plain(t);
  const owner = await ownerSignsInOnce(port);
  const blocked = await strangerFails(port, 9);
  assert.equal(blocked.status, 429, "the shared address bucket trips for people without the cookie");
  const stillBlocked = await post(port, { password: PASSWORD });
  assert.equal(stillBlocked.status, 429, "the right password from an unknown browser is still refused while blocked");
  const again = await post(port, { password: PASSWORD }, owner.device);
  assert.equal(again.status, 200, "the owner's browser signs in during the lockout");
});

test("a known browser's own failures trip only its own bucket", async (t) => {
  const { port } = await plain(t);
  const owner = await ownerSignsInOnce(port);
  let last;
  for (let i = 0; i < 9; i += 1) last = await post(port, { password: `wrong-${i}` }, owner.device);
  assert.equal(last.status, 429, "eight failures from one known browser block that browser");
  const stranger = await post(port, { password: PASSWORD });
  assert.equal(stranger.status, 200, "other people on the address are not blocked by it");
});

test("a forged or tampered known-browser cookie gets no exemption", async (t) => {
  const { port } = await plain(t);
  const owner = await ownerSignsInOnce(port);
  assert.equal((await strangerFails(port, 9)).status, 429);
  const [name, value] = owner.device.split("=");
  const [id, signature] = value.split(".");
  for (const forged of ["asc_device=made-up.value", `${name}=${id}.${signature.slice(0, -3)}abc`, `${name}=${id}x.${signature}`]) {
    assert.equal((await post(port, { password: PASSWORD }, forged)).status, 429, forged);
  }
});

test("a held password session is counted on its own during a lockout", async (t) => {
  const { port } = await plain(t);
  const owner = await ownerSignsInOnce(port);
  assert.equal((await strangerFails(port, 9)).status, 429);
  const res = await post(port, { password: PASSWORD }, owner.session);
  assert.equal(res.status, 200);
});

test("the known-browser cookie is HttpOnly, SameSite=Strict, scoped to the sign-in routes, and not set on a failure", async (t) => {
  const { port } = await plain(t);
  const failure = await post(port, { password: "nope" });
  assert.equal(failure.headers.getSetCookie().some((c) => c.startsWith("asc_device=")), false);
  const owner = await ownerSignsInOnce(port);
  const cookie = owner.setCookie.find((c) => c.startsWith("asc_device="));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Path=\/api\/auth/);
  const reissued = await post(port, { password: PASSWORD }, owner.device);
  assert.equal(cookieFrom(reissued, "asc_device"), owner.device.split("=")[1], "the same browser keeps one id");
});

test("with two-factor on, password plus code from the known browser signs in during a lockout; an unknown browser stays blocked", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "shared-address-2fa-"));
  const port = await getFreePort();
  const proc = startConsole(port, dir, { CONSOLE_TOTP_ENABLED: "1" });
  t.after(async () => { await stopProcess(proc.child); rmSync(dir, { recursive: true, force: true }); });
  await waitForHealth(port, 20000, proc.logs);
  const { password, secret, step } = await enroll(port, dir, { assert });
  const first = await nextTotpCode(secret, step);
  const signIn = await post(port, { password, totpCode: first.code });
  assert.equal(signIn.status, 200);
  const device = `asc_device=${cookieFrom(signIn, "asc_device")}`;
  assert.ok(device.length > 15);
  assert.equal((await strangerFails(port, 9)).status, 429);
  const second = await nextTotpCode(secret, first.step);
  assert.equal((await post(port, { password, totpCode: second.code })).status, 429, "unknown browser: blocked even with a valid code");
  const known = await post(port, { password, totpCode: second.code }, device);
  assert.equal(known.status, 200, "known browser: password plus code signs in");
});

test("eight bad passwords from one address do not stop a Discord sign-in, and a Discord session does not exempt password guessing", async (t) => {
  const d = await startDiscordConsole();
  t.after(() => d.stop());
  const port = Number(new URL(d.base).port);
  d.discord.tier = "admin";
  assert.equal((await strangerFails(port, 9)).status, 429, "password sign-in is blocked for the address");
  const discord = await d.signIn();
  assert.equal((await d.get("/api/auth/me", discord)).status, 200, "Discord sign-in still works");
  const guess = await post(port, { password: OWNER_PASSWORD }, discord.cookie);
  assert.equal(guess.status, 429, "holding a Discord session does not bypass the password limit");
});

// #1824 review: a device bucket and the shared per-address bucket are separate. A known
// browser's success must never relieve the address bucket, or the owner could keep a
// stranger's lockout from ever tripping (or reset it for them).
test("a known browser's success does not reset or relieve the shared per-address bucket", async (t) => {
  const { port } = await plain(t);
  const owner = await ownerSignsInOnce(port);
  assert.equal((await strangerFails(port, 7)).status, 401, "seven strangers' failures are counted against the address");
  assert.equal((await post(port, { password: PASSWORD }, owner.device)).status, 200, "the known browser signs in");
  assert.equal((await post(port, { password: PASSWORD }, owner.device)).status, 200, "and again");
  // One more stranger failure is the eighth for the address: it must trip now. Had the known
  // browser's successes reset or relieved the address bucket, this would still be allowed.
  assert.equal((await post(port, { password: "wrong-8" })).status, 401);
  assert.equal((await post(port, { password: PASSWORD })).status, 429, "the address bucket tripped on its eighth failure");
});

test("a known browser's failures never count against the shared per-address bucket", async (t) => {
  const { port } = await plain(t);
  const owner = await ownerSignsInOnce(port);
  for (let i = 0; i < 7; i += 1) assert.equal((await post(port, { password: `wrong-${i}` }, owner.device)).status, 401);
  assert.equal((await post(port, { password: PASSWORD })).status, 200, "a stranger is not blocked by the device's failures");
});

test("a stolen known-browser cookie yields at most its own eight failures per window, and nothing more from other buckets", async (t) => {
  const { port } = await plain(t);
  const owner = await ownerSignsInOnce(port);
  const stolen = owner.device; // the attacker holds the cookie but not the password
  let accepted = 0;
  let blockedAt = 0;
  for (let i = 0; i < 20; i += 1) {
    const res = await post(port, { password: `guess-${i}` }, stolen);
    if (res.status === 401) accepted += 1; else if (res.status === 429 && !blockedAt) blockedAt = i + 1;
  }
  assert.equal(accepted, 8, "eight guesses and no more per 15 minutes");
  assert.equal(blockedAt, 9, "blocked from the ninth");
  assert.equal((await post(port, { password: PASSWORD }, stolen)).status, 429, "even the right password is refused for the blocked cookie");
  // Another browser (its own bucket) and the address bucket are untouched by the stolen cookie's failures.
  assert.equal((await post(port, { password: PASSWORD })).status, 200);
});

test("a restart retires every known-browser cookie: the old one no longer sits outside a lockout", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "shared-address-restart-"));
  const port = await getFreePort();
  let proc = startConsole(port, dir, { ADMIN_PASSWORD: PASSWORD });
  t.after(async () => { await stopProcess(proc.child); rmSync(dir, { recursive: true, force: true }); });
  await waitForHealth(port, 20000, proc.logs);
  const owner = await ownerSignsInOnce(port);
  await stopProcess(proc.child);
  proc = startConsole(port, dir, { ADMIN_PASSWORD: PASSWORD });
  await waitForHealth(port, 20000, proc.logs);
  assert.equal((await strangerFails(port, 9)).status, 429);
  assert.equal((await post(port, { password: PASSWORD }, owner.device)).status, 429, "the cookie from before the restart is not a known browser any more");
});

test("the known-browser cookie lasts 30 days and is only Secure when the console uses secure cookies", async (t) => {
  const { port } = await plain(t);
  const owner = await ownerSignsInOnce(port);
  const cookie = owner.setCookie.find((c) => c.startsWith("asc_device="));
  assert.match(cookie, /Max-Age=2592000(;|$)/);
  assert.doesNotMatch(cookie, /Secure/, "the test console runs with secure cookies off");
});
