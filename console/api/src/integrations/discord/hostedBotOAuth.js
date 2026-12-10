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

// Discord calls are bounded like oauth.js's near-identical discordJsonRequest():
// a discord.com brownout or an operator's egress-drop firewall would otherwise
// hang the request for undici's multi-minute default, a DoS on the auth path.
// This flow's /users/@me and /users/@me/guilds calls during the hosted-bot
// OAuth callback have the same exposure, so they use the same 5s bound and
// AbortController pattern (with this file's simpler Error+code/statusCode
// convention rather than oauth.js's oauthError() helper).
const DISCORD_HTTP_TIMEOUT_MS = 5_000;
// The timer and controller stay live across the full request and are cleared
// once in `finally`, after the body read: clearing them as soon as
// fetchImpl() resolves headers would leave response.json() unbounded.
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
// A single, unpaginated call caps out at Discord's own 200-guild default/max
// `limit`, so a user who owns a guild past the first 200 would be missing from
// the hosted-bot wizard's own-guild picker (as in oauth.js's
// fetchDiscordIdentity). See oauth.js's fetchAllDiscordGuilds for the
// pagination mechanics.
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

// createPendingRegistrationStore: keeps the live Discord access token out of
// the browser. Modeled directly on oauth.js's own createPendingStateStore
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
// Like oauth.js's own oauthStateCookie(), these two functions set Secure
// unconditionally and take no `secure` parameter. docker-compose.web.yml's
// default, ADMIN_SECURE_COOKIES:-0, makes config.secureCookies false on a
// default install, and a SameSite=None cookie without Secure is not merely
// weaker: browsers reject it outright, so the state cookie would never survive
// the Discord->console redirect.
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
// The list is handed to the SPA through `sessionStorage`, not a property on
// `window`: `window.location.replace("/")` is a full document navigation, so
// the SPA loads into a brand-new `window` and a property set on this one would
// be gone before the SPA reads it, while `sessionStorage` is keyed by origin
// and survives a same-origin navigation. It never carries the Discord access
// token or the registration handle, only the safe {id,name,owner} list. The
// list travels in a JSON data block, and the script parses it and
// re-serializes it with the browser's own JSON.stringify before handing it to
// sessionStorage.setItem. The script is a constant so that the response can
// permit exactly it by hash (http/inlineScriptPolicy.js).
//
// The sessionStorage.setItem call is wrapped in try/catch, matching the guard
// readOwnedGuilds() (the read side, discordHostedBotApi.ts) has. Where storage
// access throws (blocked or partitioned storage, private-browsing modes,
// quota), an unguarded setItem would throw INSIDE this inline script, abort it
// before window.location.replace("/"), and strand the operator on a blank
// callback page (the <noscript> fallback link only helps when JS is disabled
// entirely). The navigation must happen whether or not the stash succeeded;
// readOwnedGuilds() degrades to [] on a missing or malformed value, so a failed
// stash just means an empty guild picker on the other side.
export const HOSTED_BOT_OAUTH_RETURN_SCRIPT = 'try { var data = document.getElementById("hosted-bot-owned-guilds"); sessionStorage.setItem("hostedBotOwnedGuilds", JSON.stringify(JSON.parse(data.textContent))); } catch (e) {} window.location.replace("/");';

export function hostedBotOAuthReturnPage(ownedGuilds) {
  const safeJson = JSON.stringify(ownedGuilds || []).replace(/</g, "\\u003c");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Connect to hosted bot</title></head><body><noscript><a href="/">Return to the console</a></noscript><script type="application/json" id="hosted-bot-owned-guilds">${safeJson}</script><script>${HOSTED_BOT_OAUTH_RETURN_SCRIPT}</script></body></html>`;
}
