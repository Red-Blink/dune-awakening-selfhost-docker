// What a visitor who is not signed in is told when sign-in fails (#1785).
//
// A signed-out page says what happened and what to do in one plain sentence. It
// carries no identifier, setting name, file path, tier name or administrator
// step, and a short reference code. The detail an administrator needs goes to
// the console log and the audit log under the same reference code, and to the
// Owner's Settings page, so an operator can match what a visitor reports.
import { randomBytes } from "node:crypto";

// Letters only (no look-alike pairs), so a code is never mistaken for an
// identifier or a number: "KQDM-XPTR".
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ";

export function newReferenceCode() {
  const bytes = randomBytes(8);
  let code = "";
  for (let i = 0; i < 8; i++) code += ALPHABET[bytes[i] % ALPHABET.length];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

// One place for every signed-out page's wording. `kind` picks the public text;
// the cause stays in the `reason` and `operator` fields the caller records.
export const SIGNED_OUT_PAGES = Object.freeze({
  unavailable: { title: "Sign In Not Available", message: "Discord sign-in is not available right now. Please try again later, or contact the server administrator." },
  incomplete: { title: "Sign In Could Not Be Completed", message: "Discord sign-in could not be completed. Please try again later, or contact the server administrator." },
  tooMany: { title: "Too Many Attempts", message: "Too many sign-in attempts. Please wait a few minutes, then try again." },
  cancelled: { title: "Discord Sign In Cancelled", message: "Discord sign-in was cancelled. Return to the console to try again." },
  twoFactor: { title: "Two Factor Required", message: "Your Discord account needs two-factor authentication turned on before it can be used here. Turn it on in Discord, then try again." },
  notAuthorized: { title: "Not Authorized", message: "Discord sign-in succeeded, but this account is not authorized to sign in to this console. If you believe it should be, contact this server's administrator." },
  // The Discord connection pages an operator reaches by a browser navigation: the same one plain sentence each, the cause in the log.
  crossSite: { title: "Discord Could Not Connect", message: "This page must be opened from the console. Return to the console and try again." },
  notTurnedOn: { title: "Discord Could Not Connect", message: "This connection is not turned on for this console." },
  notSetUp: { title: "Discord Could Not Connect", message: "This connection is not set up for this console yet. Finish its setup in the console, then try again." },
  requestExpired: { title: "Discord Could Not Connect", message: "This request was invalid or expired. Return to the console and try again." },
  connectFailed: { title: "Discord Could Not Connect", message: "Connecting to Discord failed. Return to the console and try again." },
  busy: { title: "Discord Could Not Connect", message: "Too many connection attempts are in progress. Try again in a moment." },
  setupNotAllowed: { title: "Not Allowed", message: "This account is not allowed to set up Discord. Return to the console and try again." }
});

// Public text of the two-factor refusals at sign-in. The newer-version case
// keeps its meaning (upgrade, never delete) without the file's path.
export const SECOND_FACTOR_PUBLIC = Object.freeze({
  second_factor_version: "Sign-in is not available right now: this console needs to be upgraded to a newer version. Nothing needs to be deleted. Please contact the server administrator.",
  second_factor_unavailable: "Sign-in is not available right now. Please contact the server administrator.",
  second_factor_write_failed: "Sign-in is not available right now. Please contact the server administrator."
});

// The error codes the OAuth 2.0 specification and Discord can return in `?error=`.
// The query value is chosen by whoever opens the callback URL, so anything else
// is recorded as `oauth_error_other`: the audit log, the console log and the
// throttle never see an attacker's text.
const OAUTH_ERROR_CODES = new Set([
  "access_denied", "invalid_request", "unauthorized_client", "unsupported_response_type", "invalid_scope",
  "server_error", "temporarily_unavailable", "login_required", "consent_required", "interaction_required"
]);

export function oauthErrorReason(value) {
  return typeof value === "string" && OAUTH_ERROR_CODES.has(value) ? `oauth_error_${value}` : "oauth_error_other";
}

// Text safe for the console log and an audit field: control characters (line
// breaks, ANSI escapes, NUL, the Unicode line separators) become "?", and the
// length is capped.
export function safeLogText(value, max = 300) {
  const text = String(value ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?");
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

// One logged visit per key per window. Later visits in the window are counted
// and reuse the code of the logged one, so any code a visitor reports is in the
// log, and a flood writes one row a minute per fault instead of one per request.
// The table holds at most `maxKeys` keys: expired ones go first, then the oldest.
export function createFaultThrottle({ windowMs = 60_000, maxKeys = 200 } = {}) {
  const entries = new Map();
  function prune(now) {
    if (entries.size <= maxKeys) return;
    for (const [key, entry] of entries) if (now - entry.at >= windowMs) entries.delete(key);
    while (entries.size > maxKeys) entries.delete(entries.keys().next().value);
  }
  return {
    visit(key, now = Date.now()) {
      const entry = entries.get(key);
      if (entry && now - entry.at < windowMs) {
        entry.suppressed += 1;
        return { logged: false, ref: entry.ref, suppressed: 0, commit() {} };
      }
      return {
        logged: true,
        suppressed: entry ? entry.suppressed : 0,
        ref: "",
        commit(ref) {
          entries.delete(key);
          entries.set(key, { at: now, ref, suppressed: 0 });
          prune(now);
        }
      };
    },
    size: () => entries.size
  };
}

const recent = [];
const RECENT_LIMIT = 20;

// Remembers the last few references (code, kind, time) for the Owner's Settings
// page. The operator detail is not kept here: it is in the log and the audit.
export function rememberReference(entry) {
  recent.unshift({ ref: entry.ref, kind: entry.kind, reason: entry.reason, at: new Date().toISOString() });
  if (recent.length > RECENT_LIMIT) recent.length = RECENT_LIMIT;
}

export function recentReferences() {
  return recent.map((entry) => ({ ...entry }));
}

export function resetRecentReferencesForTests() {
  recent.length = 0;
}

const escapeHtml = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// The page shell shared by every sign-in error page. Same look as the console
// sign-in screen; everything is inline CSS or same-origin images, so it works
// under the console's script-src 'self' policy and needs no script.
export function renderSignInErrorPage(message, title, ref = "") {
  const css = "body{margin:0;min-height:100vh;display:grid;place-items:center;position:relative;background:#0d0f12 url(/assets/dune/login_background.png) center/cover no-repeat fixed;color:#f3efe7;font:16px/1.6 Inter,ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif}"
    + "body::before{content:'';position:absolute;inset:0;background:rgba(0,0,0,.72)}"
    + "main{position:relative;z-index:1;box-sizing:border-box;width:min(440px,calc(100vw - 32px));display:grid;gap:14px;padding:20px;border:1px solid #312a22;border-radius:8px;background:rgba(17,19,22,.84);box-shadow:0 16px 60px rgba(0,0,0,.35);text-align:center}"
    + "img{display:block;width:clamp(100px,24vw,136px);height:auto;margin:0 auto;object-fit:contain}"
    + "h1{margin:0;color:#ffd08a;font-size:clamp(1.35rem,1.1rem + .75vw,2rem);line-height:1.2}"
    + "p{margin:0;overflow-wrap:anywhere}"
    + "p.reference{color:#b9b1a3;font-size:.875rem}"
    + "a{justify-self:center;padding:12px 18px;border-radius:6px;background:#c6a56e;color:#1b1712;font-weight:600;text-decoration:none}"
    + "a:hover{background:#d4b57e}a:focus-visible{outline:2px solid #fff;outline-offset:4px}";
  const reference = ref ? `<p class="reference">Reference: ${escapeHtml(ref)}</p>` : "";
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${css}</style></head><body><main><img src="/dune-docker-logo.png" alt="Dune Docker Console logo"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${reference}<a href="/">Back To Console</a></main></body></html>`;
}
