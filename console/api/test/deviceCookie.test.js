import test from "node:test";
import assert from "node:assert/strict";
import { createDeviceCookies, DEVICE_COOKIE_NAME, DEVICE_COOKIE_MAX_AGE_SECONDS } from "../src/deviceCookie.js";

const reqWith = (value) => ({ headers: { cookie: `${DEVICE_COOKIE_NAME}=${value}` } });
const valueOf = (setCookie) => setCookie.split(";")[0].slice(DEVICE_COOKIE_NAME.length + 1);

test("a known-browser cookie verifies, keeps its id when re-issued, and carries the safe flags", () => {
  const cookies = createDeviceCookies("secret-one");
  const first = cookies.issue(null, { secure: true });
  assert.match(first, /HttpOnly/);
  assert.match(first, /SameSite=Strict/);
  assert.match(first, /Path=\/api\/auth/);
  assert.match(first, /Secure/);
  const id = cookies.verify(reqWith(valueOf(first)));
  assert.ok(id && id.length >= 20);
  assert.equal(cookies.verify(reqWith(valueOf(cookies.issue(id)))), id, "the same browser keeps one id");
});

test("a forged, tampered, empty or other-secret cookie is not a known browser", () => {
  const cookies = createDeviceCookies("secret-one");
  const good = valueOf(cookies.issue(null));
  const [id] = good.split(".");
  for (const bad of ["", "abc", "abc.def", `${id}.`, `.${good.split(".")[1]}`, `${id}.${good.split(".")[1].slice(0, -2)}xx`, `other.${good.split(".")[1]}`]) {
    assert.equal(cookies.verify(reqWith(bad)), null, bad);
  }
  assert.equal(createDeviceCookies("secret-two").verify(reqWith(good)), null, "a rotated session secret retires old cookies");
  assert.equal(cookies.verify({ headers: {} }), null);
});

// #1824 review: the cookie is bound to the console's security generation, so it dies with a
// restart, a password change or any other security change (#1787), and it lives 30 days.
test("a known-browser cookie issued under one security generation is not valid under the next", () => {
  let generation = 7;
  const cookies = createDeviceCookies("secret-one", { generation: () => generation });
  const issued = valueOf(cookies.issue(null));
  assert.ok(cookies.verify(reqWith(issued)), "valid under the generation it was issued in");
  generation = 8;
  assert.equal(cookies.verify(reqWith(issued)), null, "a restart or a security change retires it");
  const reissued = valueOf(cookies.issue(null));
  assert.ok(cookies.verify(reqWith(reissued)), "a new sign-in under the new generation gets a working cookie");
});

test("the known-browser cookie lasts 30 days", () => {
  const cookie = createDeviceCookies("secret-one").issue(null);
  assert.match(cookie, /Max-Age=2592000(;|$)/);
  assert.equal(DEVICE_COOKIE_MAX_AGE_SECONDS, 30 * 24 * 60 * 60);
});
