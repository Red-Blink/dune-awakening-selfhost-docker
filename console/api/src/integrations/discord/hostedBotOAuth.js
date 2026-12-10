// hostedBotOAuth.js -- the "Connect to hosted bot" OAuth purpose. Deliberately
// a sibling to oauth.js (console-login OAuth), not a modification of it: this
// flow's callback must keep the `owner` field Discord returns per guild
// (oauth.js's own fetchDiscordIdentity() discards it, since console-login
// only ever needs guild-membership, not ownership), and needs its own cookie
// names/paths so the two flows can never be confused mid-flight.
import { randomBytes } from "node:crypto";
import { constantTimeStringEqual } from "./oauth.js";

export const HOSTED_BOT_DISCORD_API_BASE_URL = "https://discord.com/api/v10";
export const HOSTED_BOT_REGISTRATION_TTL_MS = 10 * 60 * 1000;
export const HOSTED_BOT_MAX_PENDING_REGISTRATIONS = 256;

// Layer 3 audit finding (HIGH): this was a bare `await fetchImpl(...)` with
// no bound at all, unlike oauth.js's near-identical discordJsonRequest()
// (5s timeout, added specifically because a discord.com brownout or an
// operator's egress-drop firewall would otherwise hang the request for
// undici's multi-minute default -- a real DoS on the auth path, per that
// file's own comment). This flow's /users/@me and /users/@me/guilds calls
// during the hosted-bot OAuth callback had the identical exposure. Same
// 5s bound, same AbortController pattern; this file's own simpler
// Error+code/statusCode convention kept rather than switching to oauth.js's
// oauthError() helper.
const DISCORD_HTTP_TIMEOUT_MS = 5_000;
// #1339 (Layer 3 review, same bug as oauth.js's discordJsonRequest): the
// timer/controller used to be cleared right after fetchImpl() resolved
// headers, leaving response.json() -- the body read -- with no bound at all.
// Both stay live across the full request now, cleared once in `finally`
// after the body read, not before it.
async function discordJsonRequest(url, init, { fetchImpl, label }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISCORD_HTTP_TIMEOUT_MS);
  try {
    let response;
    try {
      response = await fetchImpl(url, { ...init, signal: controller.signal });
    } catch {
      throw Object.assign(new Error(`Discord ${label} request failed.`), { code: "discord_unreachable", statusCode: 502 });
    }
    if (!response.ok) {
      throw Object.assign(new Error(`Discord rejected the ${label} request (HTTP ${response.status}).`), { code: "oauth_upstream_error", statusCode: 502 });
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

// fetchOwnedDiscordGuilds: a sibling to oauth.js's fetchDiscordIdentity(),
// kept separate because this one deliberately KEEPS the `owner` field
// Discord's own /users/@me/guilds response carries per guild -- the
// console-login flow's fetchDiscordIdentity() discards it, since login only
// ever needs membership, not ownership. Discord's `owner: true` means the
// literal Discord "Server Owner" for that guild, not merely an admin.
// #1340 (Layer 3 review, same bug as oauth.js's fetchDiscordIdentity): a
// single, unpaginated call caps out at Discord's own 200-guild default/max
// `limit`, so a user who owns a guild past the first 200 would silently be
// missing from the hosted-bot wizard's own-guild picker. See
// oauth.js's fetchAllDiscordGuilds for the pagination mechanics.
const DISCORD_GUILDS_PAGE_LIMIT = 200;
const DISCORD_GUILDS_MAX_PAGES = 50;
async function fetchAllDiscordGuilds({ apiBaseUrl, accessToken, fetchImpl }) {
  const guilds = [];
  let after = "";
  for (let page = 0; page < DISCORD_GUILDS_MAX_PAGES; page++) {
    const qs = after ? `?limit=${DISCORD_GUILDS_PAGE_LIMIT}&after=${encodeURIComponent(after)}` : `?limit=${DISCORD_GUILDS_PAGE_LIMIT}`;
    const pageGuilds = await discordJsonRequest(`${apiBaseUrl}/users/@me/guilds${qs}`, {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" }
    }, { fetchImpl, label: "guilds" });
    const list = Array.isArray(pageGuilds) ? pageGuilds : [];
    guilds.push(...list);
    if (list.length < DISCORD_GUILDS_PAGE_LIMIT) break;
    const lastId = String(list[list.length - 1]?.id || "");
    if (!lastId) break;
    after = lastId;
  }
  return guilds;
}

export async function fetchOwnedDiscordGuilds({ accessToken, apiBaseUrl = HOSTED_BOT_DISCORD_API_BASE_URL, fetchImpl = globalThis.fetch }) {
  const [user, guilds] = await Promise.all([
    discordJsonRequest(`${apiBaseUrl}/users/@me`, {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" }
    }, { fetchImpl, label: "identity" }),
    fetchAllDiscordGuilds({ apiBaseUrl, accessToken, fetchImpl })
  ]);
  const userId = String(user?.id || "");
  const ownedGuilds = Array.isArray(guilds)
    ? guilds
        .filter((guild) => guild && guild.owner === true && /^\d{17,19}$/.test(String(guild.id || "")))
        .map((guild) => ({ id: String(guild.id), name: String(guild.name || "Unknown"), owner: true }))
    : [];
  return { userId, guilds: ownedGuilds };
}

// createPendingRegistrationStore: the token-custody fix from the L1 audit's
// CRITICAL finding. Modeled directly on oauth.js's own createPendingStateStore
// -- same shape (Map, capacity cap, TTL, single-use-on-read), but this store
// holds a live Discord access token + the caller's owned-guild IDs + userId,
// not a PKCE verifier. The browser only ever holds the returned `handle`
// (in a dedicated cookie, via hostedBotRegistrationHandleCookie below) --
// never the token itself.
export function createPendingRegistrationStore({
  now = () => Date.now(),
  ttlMs = HOSTED_BOT_REGISTRATION_TTL_MS,
  maxEntries = HOSTED_BOT_MAX_PENDING_REGISTRATIONS,
  sweepIntervalMs = 0
} = {}) {
  const pending = new Map();

  // Release the access tokens of expired, abandoned registrations.
  function purgeExpired(timestamp = now()) {
    for (const [key, entry] of pending) {
      if (timestamp - entry.createdAt > ttlMs) pending.delete(key);
    }
  }

  // Optional background sweep so an abandoned registration does not keep its
  // Discord token in memory until the next sign-in. The timer is unref'd so it
  // never keeps the process alive; close() stops it.
  let sweepTimer = null;
  if (sweepIntervalMs > 0) {
    sweepTimer = setInterval(() => purgeExpired(), sweepIntervalMs);
    sweepTimer.unref?.();
  }

  function close() {
    if (sweepTimer) clearInterval(sweepTimer);
    sweepTimer = null;
    pending.clear();
  }

  function issue({ accessToken, ownedGuildIds, userId }) {
    const timestamp = now();
    purgeExpired(timestamp);
    if (pending.size >= maxEntries) return null;
    const handle = randomBytes(24).toString("base64url");
    pending.set(handle, { createdAt: timestamp, used: false, accessToken, ownedGuildIds, userId });
    return { handle };
  }

  function consume(handle, cookieValue, timestamp = now()) {
    if (typeof handle !== "string" || handle.length === 0 || handle.length > 128) {
      return { ok: false, reason: "invalid_handle" };
    }
    if (typeof cookieValue !== "string" || cookieValue.length === 0) {
      return { ok: false, reason: "missing_handle_cookie" };
    }
    const entry = pending.get(handle);
    pending.delete(handle);
    purgeExpired(timestamp);
    if (!entry || entry.used) return { ok: false, reason: "missing_or_reused_handle" };
    if (!constantTimeStringEqual(handle, cookieValue)) return { ok: false, reason: "handle_cookie_mismatch" };
    if (timestamp - entry.createdAt > ttlMs) return { ok: false, reason: "stale_handle" };
    entry.used = true;
    return { ok: true, entry };
  }

  return { issue, consume, purgeExpired, close, size: () => pending.size };
}

// Deliberately a distinct name/path from oauth.js's own oauthStateCookie
// (Path=/api/auth/discord/callback) -- the two flows must never be
// confusable mid-flight, and this flow's own callback lives at a different
// path.
//
// Layer 3 audit finding (CRITICAL): unlike oauth.js's own oauthStateCookie()
// (which hardcodes Secure unconditionally, with its own comment explaining
// why), these two functions used to accept a `secure` parameter and gated
// the Secure attribute on it -- and docker-compose.web.yml's own default,
// ADMIN_SECURE_COOKIES:-0, means config.secureCookies (the value every real
// call site passed in) is false on every fresh install using documented
// defaults. SameSite=None without Secure is not just weaker; per the Cookie
// spec (and confirmed in every modern browser) it is REJECTED outright --
// the cookie is never even stored, so this hosted-bot OAuth flow's state
// cookie never survives the Discord->console redirect on any default
// install. Same root-cause class as this org's own documented incident
// (a SameSite=Lax state cookie silently dropped across a cross-site
// redirect, Strict Requirement 19(e)) -- fixed the same way oauth.js
// already was: Secure is no longer conditional for a SameSite=None cookie.
export function hostedBotOAuthStateCookie(value) {
  return `hosted_bot_oauth_state=${encodeURIComponent(value)}; HttpOnly; SameSite=None; Path=/api/integrations/discord/hosted-bot/oauth/callback; Max-Age=600; Secure`;
}

export function clearHostedBotOAuthStateCookie() {
  return `hosted_bot_oauth_state=; HttpOnly; SameSite=None; Path=/api/integrations/discord/hosted-bot/oauth/callback; Max-Age=0; Secure`;
}

// The registration-handle cookie is scoped to the whole /api/integrations/discord/hosted-bot/
// path (not just /callback) since /register (a different route under the
// same prefix) must also be able to read it.
export function hostedBotRegistrationHandleCookie(value, secure = true) {
  const securePart = secure ? "; Secure" : "";
  return `hosted_bot_registration_handle=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/api/integrations/discord/hosted-bot; Max-Age=600${securePart}`;
}

export function clearHostedBotRegistrationHandleCookie(secure = true) {
  const securePart = secure ? "; Secure" : "";
  return `hosted_bot_registration_handle=; HttpOnly; SameSite=Lax; Path=/api/integrations/discord/hosted-bot; Max-Age=0${securePart}`;
}

// hostedBotOAuthReturnPage: a sibling to server.js's own oauthReturnPage(),
// which takes no arguments and embeds nothing. This one MUST embed the
// owned-guilds list (id/name/owner only -- never the token, never the
// handle, which is already in a cookie the SPA doesn't need to read
// directly) so the SPA can render the guild picker without a second round
// trip. JSON.stringify + a basic HTML-escape on the whole blob defends
// against a guild name containing `</script>` (Discord guild names are
// free text, not snowflakes).
//
// Final integration review (CRITICAL): this used to stash the list on a
// plain `window.__hostedBotOwnedGuilds__` property before calling
// `window.location.replace("/")`. That's a full document navigation -- the
// SPA loads into a brand-new `window`, so a property set on THIS window is
// already gone before the SPA's own reader ever runs. `sessionStorage` is
// the fix: it's keyed by origin, not by `window`, so it survives a
// same-origin navigation like this one. It still never carries the Discord
// access token or the registration handle -- only the same safe
// {id,name,owner} list the old mechanism carried. The list travels in a JSON
// data block, and the script parses it and re-serializes it with the
// browser's own JSON.stringify before handing it to sessionStorage.setItem.
// The script is a constant so that the response can permit exactly it by
// hash (http/inlineScriptPolicy.js).
//
// Fix round 2 (Priority 3): the sessionStorage.setItem call itself is
// wrapped in try/catch, matching the guard readOwnedGuilds() (the read
// side, discordHostedBotApi.ts) already has. In any browser context where
// storage access throws (blocked/partitioned third-party-ish storage in
// some private-browsing modes, storage quota, etc.), an unguarded
// sessionStorage.setItem would throw INSIDE this inline script, which
// aborts the script before the following window.location.replace("/") --
// stranding the operator on a blank callback page with no way forward
// except the <noscript> fallback link (which requires JS to be disabled
// entirely, not just storage). The navigation must always happen
// regardless of whether the stash succeeded; readOwnedGuilds() already
// degrades to [] on a missing/malformed value, so a failed stash here just
// means an empty guild picker on the other side, not a stranded page.
export const HOSTED_BOT_OAUTH_RETURN_SCRIPT = 'try { var data = document.getElementById("hosted-bot-owned-guilds"); sessionStorage.setItem("hostedBotOwnedGuilds", JSON.stringify(JSON.parse(data.textContent))); } catch (e) {} window.location.replace("/");';

export function hostedBotOAuthReturnPage(ownedGuilds) {
  const safeJson = JSON.stringify(ownedGuilds || []).replace(/</g, "\\u003c");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Connect to hosted bot</title></head><body><noscript><a href="/">Return to the console</a></noscript><script type="application/json" id="hosted-bot-owned-guilds">${safeJson}</script><script>${HOSTED_BOT_OAUTH_RETURN_SCRIPT}</script></body></html>`;
}
