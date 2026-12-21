import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { parseCookies } from "./auth.js";

// A "known browser" cookie, set when the admin password sign-in succeeds (#1791).
//
// It exists so the sign-in limiter can tell the owner's own browser from everyone
// else sharing the same address (a plain router port forward makes every visitor
// look like one client). A request that carries a valid cookie is counted in a
// bucket of its own, so failures from anyone else cannot lock it out; a request
// without one stays in the shared per-address bucket exactly as before.
//
// It is not a credential and grants nothing: it only picks which bucket a sign-in
// attempt is counted in. The id is random and signed with the session secret, so
// an attacker cannot mint one, and a stolen cookie is still limited to its own
// eight failures per 15 minutes.
//
// It lives 30 days (the owner signs in again about monthly anyway, and a lost or stolen
// browser profile stops mattering sooner) and it is bound to the console's security
// generation (#1787): the generation is part of what is signed, so a restart, a password
// change, a second-factor change or any other security change retires every cookie, and
// the next password sign-in issues a fresh one.
export const DEVICE_COOKIE_NAME = "asc_device";
export const DEVICE_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const MAX_AGE_SECONDS = DEVICE_COOKIE_MAX_AGE_SECONDS;

// `generation` returns the current security generation (auth.securityGeneration).
export function createDeviceCookies(secret, { generation = () => 0 } = {}) {
  const sign = (id) => createHmac("sha256", String(secret || "")).update("dune-known-browser-v2").update(String(generation())).update("|").update(id).digest("base64url");

  // The id carried by a valid cookie, or null.
  function verify(req) {
    const raw = parseCookies(req?.headers?.cookie || "").get(DEVICE_COOKIE_NAME);
    if (!raw) return null;
    const [id, signature] = raw.split(".");
    if (!id || !signature || id.length > 64) return null;
    const expected = Buffer.from(sign(id));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given) ? id : null;
  }

  // Set-Cookie value for a known browser; keeps the id of an already-known one.
  function issue(knownId, { secure = false } = {}) {
    const id = knownId || randomBytes(18).toString("base64url");
    return `${DEVICE_COOKIE_NAME}=${id}.${sign(id)}; HttpOnly; SameSite=Strict; Path=/api/auth; Max-Age=${MAX_AGE_SECONDS}${secure ? "; Secure" : ""}`;
  }

  return { verify, issue };
}

// Adds a cookie next to whatever the response already sets.
export function appendSetCookie(res, cookie) {
  const existing = res.getHeader("Set-Cookie");
  res.setHeader("Set-Cookie", existing ? [...[].concat(existing), cookie] : cookie);
}
