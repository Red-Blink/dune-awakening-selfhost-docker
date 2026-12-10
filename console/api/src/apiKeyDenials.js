// What happens when an authenticated API key is turned away: by its scope map,
// for calling a route the console does not know, or by its rate limit.
//
// A refused key used to leave no trace -- the operator could not tell which
// action was missing, what the key's grant looked like at the time, or which
// console process said no. Every refusal now writes the response here, and
// a throttled audit row plus a stdout line say who, what and where.
//
// Throttled per key and action, not per request: an automated caller retrying
// a refused route would otherwise append a synchronous audit row every time.
// `suppressed` on the next row counts what the throttle swallowed.

import { hostname } from "node:os";
import { namespaceOf } from "./apiKeyScopes.js";
import { redact } from "./redact.js";

export const SCOPE_REFUSAL_MESSAGE = "This API key is not permitted to use this endpoint.";
export const UNKNOWN_ROUTE_MESSAGE = "This endpoint does not exist or cannot be called with an API key.";
export const DENIAL_NOTE_WINDOW_MS = 60 * 1000;
const MAX_TRACKED_NOTES = 1000;

// Identifies the process that wrote a row: two consoles sharing
// runtime/generated, or a restart, both show up as a change here.
export function processInstance(config, at = Date.now()) {
  let host = "";
  try { host = hostname(); } catch { host = ""; }
  return { host, pid: process.pid, startedAt: new Date(at).toISOString(), version: config?.version || null };
}

// Control characters stripped so neither can forge a second stdout line.
function printable(value) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ");
}

function grantedFor(key, action) {
  const value = key?.scopes?.[namespaceOf(action)];
  if (Array.isArray(value)) return [...value];
  return value ?? null;
}

export function createApiKeyDenialRecorder({
  audit,
  config,
  apiKeys,
  log = (line) => console.warn(line),
  now = () => Date.now(),
  windowMs = DENIAL_NOTE_WINDOW_MS,
  instance = processInstance(config)
} = {}) {
  const notes = new Map();

  // Returns the suppressed count to report when a row is due, or null while
  // the throttle holds. An expired entry is replaced, not reset in place, so
  // the count it carried is reported exactly once.
  function note(throttleKey, at) {
    const entry = notes.get(throttleKey);
    if (entry && at - entry.at < windowMs) {
      entry.suppressed += 1;
      return null;
    }
    if (entry) {
      notes.delete(throttleKey);
    } else if (notes.size >= MAX_TRACKED_NOTES) {
      notes.delete(notes.keys().next().value);
    }
    notes.set(throttleKey, { at, suppressed: 0 });
    return entry ? entry.suppressed : 0;
  }

  function suffix(suppressed) {
    return suppressed ? ` (${suppressed} more suppressed)` : "";
  }

  function auditDecision(req, key, event, detail) {
    // Request targets may include user input or credentials, including in
    // unknown paths. Record the method and the resolved action instead.
    try {
      audit(config, { method: req?.method, socket: req?.socket, authSession: { apiKeyId: key.id } }, event, detail);
    } catch {
      log("Could not write API key diagnostics to the audit log.");
    }
  }

  // Writes the 403. `action` null means the route has no action at all.
  function refuse(req, res, json, key, action) {
    const unknown = !action;
    // Every refusal, throttled or not, so Settings shows the latest one. An
    // unknown route is not a permission the operator could grant, so it is
    // left out of Settings and only logged.
    if (!unknown) apiKeys?.recordDenial?.(key.id, action);

    const suppressed = note(`${key.id}|${unknown ? "unknown-route" : action}`, now());
    if (suppressed !== null) {
      const changedOnDisk = Boolean(apiKeys?.changedOnDisk?.());
      const detail = { keyId: key.id, keyName: key.name, action: action || null };
      if (unknown) detail.reason = "unknown_route";
      else detail.granted = grantedFor(key, action);
      detail.suppressed = suppressed;
      if (changedOnDisk) detail.storeChangedOnDisk = true;
      detail.instance = instance;
      auditDecision(req, key, "auth.api-key-denied", detail);
      const what = unknown ? "an unknown route" : action;
      const hint = changedOnDisk
        ? "; the API key file changed on disk since this console loaded it, restart the console to apply it"
        : "";
      log(`API key "${redact(printable(key.name))}" (${key.id}) refused ${what}${suffix(suppressed)}${hint}`);
    }

    if (unknown) return json(res, 403, { error: UNKNOWN_ROUTE_MESSAGE, code: "api_key_unknown_route" });
    return json(res, 403, { error: SCOPE_REFUSAL_MESSAGE, code: "api_key_scope", action });
  }

  // Notes a 429 from the key rate limiter. The caller writes the response.
  function rateLimited(req, key, rate) {
    const suppressed = note(`${key.id}|rate-limit`, now());
    if (suppressed === null) return;
    const detail = { keyId: key.id, keyName: key.name, limitPerMinute: key.rateLimitPerMinute };
    if (rate?.ceiling) detail.ceiling = rate.ceiling;
    detail.suppressed = suppressed;
    detail.instance = instance;
    auditDecision(req, key, "auth.api-key-rate-limited", detail);
    const which = rate?.ceiling === "global" ? "the shared API key limit" : `its limit of ${key.rateLimitPerMinute}/min`;
    log(`API key "${redact(printable(key.name))}" (${key.id}) hit ${which}${suffix(suppressed)}`);
  }

  return { refuse, rateLimited, instance };
}
