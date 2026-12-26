// autoInvite.js -- Core-side integration for the fully-automated hosted-bot
// auto-invite flow. A sibling to hostedBotOAuth.js's "Connect to hosted bot"
// flow, not a modification of it: both coexist, and this file's routes and
// cookies use distinct names so the two flows can never be confused
// mid-flight, as hostedBotOAuth.js does relative to oauth.js.
import { constantTimeStringEqual } from "./oauth.js";

const AUTO_INVITE_DISCORD_AUTHORIZE_URL = "https://discord.com/oauth2/authorize";

// One consent screen: bot install + applications.commands (matching the
// existing invite link's own scope) PLUS identify+guilds (which lets mentat
// independently re-verify guild ownership after this single consent, the same
// load-bearing security property /register's own flow depends on).
// permissions=128 matches the existing static MENTAT_BOT_INVITE_URL's own
// value exactly, so it is not a new permission grant.
//
// clientId is a caller-supplied parameter, not a bare module constant: pass
// config.autoInviteDiscordClientId, the Discord Application ID of the hosted
// bot service the operator uses. It has no built-in default (see config.js).
export function buildAutoInviteAuthorizeUrl({ redirectUri, state, clientId }) {
  const url = new URL(AUTO_INVITE_DISCORD_AUTHORIZE_URL);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("scope", "bot applications.commands identify guilds");
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("permissions", "128");
  return url.toString();
}

// The hosted bot service is the operator's own choice: its endpoints come from
// config (empty by default). Each hosted route refuses cleanly, before doing
// any other work or any outbound request, when what it needs is empty.
export const HOSTED_SERVICE_NOT_CONFIGURED_REASON = "hosted_service_not_configured";
export const HOSTED_SERVICE_NOT_CONFIGURED_MESSAGE = "The hosted bot service is not configured on this console. Ask the console owner to set it up.";

function hasValue(value) {
  return typeof value === "string" && value.trim() !== "";
}

// The direct registration route needs the register URL.
export function hostedRegisterConfigured(config) {
  return hasValue(config?.mentatBackendRegisterUrl);
}

// The auto-invite start route needs the start URL, the redirect URI and the
// Discord Application ID.
export function hostedAutoInviteStartConfigured(config) {
  return hasValue(config?.mentatLinkAutoInviteStartUrl) && hasValue(config?.autoInviteDiscordRedirectUri) && hasValue(config?.autoInviteDiscordClientId);
}

// The confirmation-status route needs the status URL.
export function hostedConfirmationStatusConfigured(config) {
  return hasValue(config?.mentatLinkConfirmationStatusUrl);
}

// True only when every hosted-service value is set: this is what the settings
// state reports to the web wizard.
export function hostedServiceConfigured(config) {
  return hostedRegisterConfigured(config) && hostedAutoInviteStartConfigured(config) && hostedConfirmationStatusConfigured(config);
}

const AUTO_INVITE_PENDING_TTL_MS = 20 * 60 * 1000;
const AUTO_INVITE_MAX_PENDING = 256;

// createAutoInvitePendingStateStore: Core's OWN copy of "this state was
// issued by this console, still pending" -- consumed exactly once by
// /auto-invite/complete (hostedBotAutoInvitePendingStates).
// Deliberately NOT oauth.js's createPendingStateStore() reused as-is: this
// store never needs PKCE (Core itself never exchanges a code in this flow;
// that happens entirely on mentat's side, so state alone is enough on the
// mentat leg), and a dedicated, simpler shape avoids carrying unused
// challenge/verifier fields through code that never reads them.
//
// TTL is deliberately generous (20 minutes, not the shorter windows elsewhere
// in this flow): this store must survive the FULL owner-confirmation wait
// (mentat's own pendingOwnerConfirmations store uses 15 minutes) plus slack
// for this console's own return-leg processing, not the much shorter 2-minute
// autoInviteSessions TTL that bounds mentat's OWN first-leg window.
// issue() takes MENTAT's own state value as input (returned by mentat-link's
// /auto-invite/start proxy call), rather than generating a fresh one of its
// own. Unlike the registration flow's PKCE-based store, this state value is
// the SAME string that round-trips all the way through Discord's own
// consent screen and back through mentat's signed redirect (it is the state
// in the authorize URL the popup opens). Recording THAT exact value as the
// double-submit-cookie pair (rather than minting an unrelated second
// value Core would then need to separately correlate with mentat's) is
// simpler and no less secure: an attacker would need to forge a cookie
// matching a state value that ALSO exists as a genuine entry in this
// store, which only happens for a state this route itself actually
// issued via a real call to the hosted bot service.
export function createAutoInvitePendingStateStore({
  now = () => Date.now(),
  ttlMs = AUTO_INVITE_PENDING_TTL_MS,
  maxEntries = AUTO_INVITE_MAX_PENDING
} = {}) {
  const pending = new Map();

  function issue(state) {
    if (typeof state !== "string" || state.length === 0) return null;
    const timestamp = now();
    // Abandoned callbacks must not exhaust capacity after their TTL expires.
    for (const [key, entry] of pending) {
      if (timestamp - entry.createdAt > ttlMs) pending.delete(key);
    }
    if (pending.size >= maxEntries) return null;
    pending.set(state, { createdAt: timestamp, used: false });
    return { state };
  }

  function consume(state, cookieValue, timestamp = now()) {
    if (typeof state !== "string" || state.length === 0 || state.length > 128) {
      return { ok: false, reason: "invalid_state" };
    }
    if (typeof cookieValue !== "string" || cookieValue.length === 0) {
      return { ok: false, reason: "missing_state_cookie" };
    }
    const entry = pending.get(state);
    pending.delete(state);
    if (!entry || entry.used) return { ok: false, reason: "missing_or_reused_state" };
    if (!constantTimeStringEqual(state, cookieValue)) return { ok: false, reason: "state_cookie_mismatch" };
    if (timestamp - entry.createdAt > ttlMs) return { ok: false, reason: "stale_state" };
    entry.used = true;
    return { ok: true };
  }

  // Whether the state is still pending (issued, not consumed, not expired). Does not consume it.
  function has(state, timestamp = now()) {
    if (typeof state !== "string" || state.length === 0 || state.length > 128) return false;
    const entry = pending.get(state);
    return Boolean(entry) && !entry.used && timestamp - entry.createdAt <= ttlMs;
  }

  // The token these attempts sent has been replaced: none may be completed any more.
  const open = (timestamp = now()) => [...pending.values()].filter(({ createdAt }) => timestamp - createdAt <= ttlMs).length;
  return { issue, consume, has, open, clear: () => pending.clear(), size: () => pending.size };
}

// Distinct cookie name/path from hostedBotOAuthStateCookie() (the manual
// registration flow's own state cookie) -- same reasoning as this file's own
// header comment: the two flows must never be confusable mid-flight.
// SameSite=Lax (not None, unlike the manual flow's cookie): this cookie is
// read back on /auto-invite/complete, reached via a normal top-level browser
// navigation FROM mentat-link's bounce page (a client-side window.location
// assignment, the same category of navigation as clicking a same-site link)
// -- not a direct cross-site redirect from Discord itself the way the manual
// flow's /oauth/callback is, so Lax is sufficient here.
export function autoInviteStateCookie(value, secure = true) {
  const securePart = secure ? "; Secure" : "";
  return `auto_invite_state=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/api/integrations/discord/hosted-bot/auto-invite; Max-Age=1200${securePart}`;
}

export function clearAutoInviteStateCookie(secure = true) {
  const securePart = secure ? "; Secure" : "";
  return `auto_invite_state=; HttpOnly; SameSite=Lax; Path=/api/integrations/discord/hosted-bot/auto-invite; Max-Age=0${securePart}`;
}

// The confirmation-status poll must be bound to the session/console that
// received its confirmationId from /auto-invite/complete, as every other step
// of this flow double-submit-cookies its own opaque value (state above, the
// handle in hostedBotOAuth.js). It is a GET with no CSRF protection of its
// own, carrying only a valid session cookie (asc_session is SameSite=Lax,
// which DOES ride along on a cross-site top-level navigation such as a
// crafted link or auto-redirecting page, though not on cross-site subresource
// loads). Without the binding, an attacker who staged or knows a
// confirmationId (their own guild's, or one that leaked) could trick a
// logged-in operator's browser into persisting an unrelated guild's
// connection into THIS console via persistHostedBotConnectedGuild(), whose
// precondition is that guildId was already verified against the caller's own
// owned-guild set. The same double-submit-cookie mechanism as
// autoInviteStateCookie above closes this: the cookie is set ONLY by
// /complete, when the browser has just received its own confirmationId, and
// /confirmation-status requires the presented value to match it.
export function autoInviteConfirmationIdCookie(value, secure = true) {
  const securePart = secure ? "; Secure" : "";
  return `auto_invite_confirmation_id=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/api/integrations/discord/hosted-bot/auto-invite; Max-Age=1200${securePart}`;
}

export function clearAutoInviteConfirmationIdCookie(secure = true) {
  const securePart = secure ? "; Secure" : "";
  return `auto_invite_confirmation_id=; HttpOnly; SameSite=Lax; Path=/api/integrations/discord/hosted-bot/auto-invite; Max-Age=0${securePart}`;
}

// autoInviteCompletePage: the popup's own return page, a small page that
// mirrors hostedBotOAuthReturnPage() and closes the popup. Its closing
// behavior is deliberately DIFFERENT from hostedBotOAuthReturnPage(), which
// does a full top-level window.location.replace("/") because the registration
// flow's OAuth round trip is NOT a popup; this flow is a SINGLE popup covering
// bot-invite + ownership verification, so its return leg must close the popup
// and hand the outcome back to the console, not navigate the popup anywhere.
//
// The outcome goes to the console over a BroadcastChannel, which only pages
// of this console's own origin can join. The popup has no window.opener: it
// travels through other sites, which must not be able to reach back into the
// console tab. A channel also reaches the console when the page was opened
// from the click-through link shown for a blocked popup.
//
// The visible on-page text is deliberately a FIXED, generic string (never
// guildName/reason interpolated into raw HTML). The outcome travels in a JSON
// data block, and Core's own React app renders it using JSX's own
// auto-escaping. The script is a constant so that the response can permit
// exactly it by hash (http/inlineScriptPolicy.js).
// The payload includes confirmationId: this popup self-closes ~1.2s after
// loading, so this is the only hop where the console window can pick up the
// value it needs to later poll
// /api/integrations/discord/hosted-bot/auto-invite/confirmation-status.
export const AUTO_INVITE_COMPLETE_SCRIPT = `try {
  var result = JSON.parse(document.getElementById("hosted-bot-auto-invite-result").textContent);
  var channel = new BroadcastChannel("hosted-bot-auto-invite");
  channel.postMessage({ type: "hosted-bot-auto-invite-complete", result: result });
  channel.close();
} catch (e) {}
setTimeout(function () { window.close(); }, 1200);`;

export function autoInviteCompletePage({ ok, guildName = "", reason = "", reclaimed = false, confirmationId = "" }) {
  const payload = { ok: Boolean(ok), guildName: String(guildName), reason: String(reason), reclaimed: Boolean(reclaimed), confirmationId: String(confirmationId) };
  const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  const message = ok ? "Request sent — check Discord to confirm the connection." : "Could not connect. Check the console for details.";
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Connecting…</title></head><body><p>${message}</p><noscript><p>Close this window and return to the console.</p></noscript><script type="application/json" id="hosted-bot-auto-invite-result">${safeJson}</script><script>${AUTO_INVITE_COMPLETE_SCRIPT}</script></body></html>`;
}
