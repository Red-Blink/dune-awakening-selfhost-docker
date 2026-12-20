import test from "node:test";
import assert from "node:assert/strict";
import { createDeviceCookies, DEVICE_COOKIE_NAME } from "../src/deviceCookie.js";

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
