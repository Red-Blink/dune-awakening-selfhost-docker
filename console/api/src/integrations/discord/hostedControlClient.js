// Signed control requests to the hosted bot service: what this console asks the
// service about its own registration. The contract is the service's ("Console
// control requests", signature v1); both sides are pinned by the golden vectors
// in test/fixtures/console-control-v1.json.
//
// Nothing here logs, and no error carries a key, a signature or text the
// service sent.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { failedBeforeSending } from "../../services/httpWithRetry.js";

const API_PATH = "/api/consoles";
const CONTRACT = 1;
const CONTROL_KEY_BYTES = 32;
const MAX_ANSWER_BYTES = 1024 * 1024;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

const GUILD_ID = /^\d{17,20}$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,128}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

// Fixed texts, so that an error can be logged or shown as it is.
const MESSAGES = Object.freeze({
  not_configured: "The hosted bot service's control address is not configured on this console.",
  no_control_key: "This console has no usable control key. Register it with the hosted bot service again.",
  invalid_request: "The hosted bot service did not accept the request as valid.",
  timeout: "The hosted bot service did not answer in time.",
  unreachable: "The hosted bot service could not be reached.",
  service_error: "The hosted bot service, or the proxy in front of it, failed.",
  unavailable: "The hosted bot service cannot handle control requests right now.",
  unauthorized: "The hosted bot service did not accept this console's signature.",
  proxy_refused: "The proxy in front of the hosted bot service refused the request.",
  unsupported: "The hosted bot service does not support this request.",
  console_mismatch: "The hosted bot service has this server registered with another console.",
  idempotency_key_reused: "The hosted bot service has already used this request's key for another request.",
  unregister_in_progress: "The hosted bot service is still unregistering this server.",
  role_conflict: "The same role is mapped to more than one tier.",
  conflict: "The hosted bot service refused the request because of a conflict.",
  rate_limited: "The hosted bot service is receiving too many requests.",
  bad_response: "The hosted bot service sent an answer this console does not understand."
});

const CONFLICTS = new Set(["console_mismatch", "idempotency_key_reused", "unregister_in_progress", "role_conflict"]);
// Worth trying again later, with the same Idempotency-Key.
const RETRYABLE = new Set(["timeout", "unreachable", "service_error", "unavailable", "rate_limited", "unregister_in_progress"]);

// code             a key of MESSAGES
// status           the HTTP status, or null without an answer
// attempts         how many requests were made
// retryable        the same request may succeed later
// retryAfterSeconds  from the service, or null
// outcomeUnknown   the service may have made the change all the same: check it
//                  with a registration read before telling anyone it failed
export class ControlRequestError extends Error {
  constructor(code, { status = null, retryAfterSeconds = null, outcomeUnknown = false, retryNow = false } = {}) {
    super(MESSAGES[code]);
    this.name = "ControlRequestError";
    this.code = code;
    this.status = status;
    this.attempts = 1;
    this.retryable = RETRYABLE.has(code);
    this.retryAfterSeconds = retryAfterSeconds;
    this.outcomeUnknown = outcomeUnknown;
    Object.defineProperty(this, "retryNow", { value: retryNow }); // for the client's own single retry
  }
}

// https, or plain http on this machine only.
export function isProtectedUrl(value) {
  try {
    const { protocol, hostname } = new URL(value);
    return protocol === "https:" || (protocol === "http:" && LOOPBACK_HOSTS.has(hostname));
  } catch {
    return false;
  }
}

// The service checks the path it receives, so the address has to be the public
// host's /api/consoles itself, without a prefix. Returns the address without a
// trailing slash, or null.
export function parseConsolesBaseUrl(value) {
  const text = String(value ?? "").trim();
  if (!isProtectedUrl(text)) return null;
  const url = new URL(text);
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname.replace(/\/$/, "") !== API_PATH) return null;
  return `${url.origin}${API_PATH}`;
}

// The feature is off while the base URL is empty (config.js empties a bad one).
export function hostedControlConfigured(config) {
  return parseConsolesBaseUrl(config?.mentatLinkConsolesBaseUrl) !== null;
}

export function newControlKey() {
  return randomBytes(CONTROL_KEY_BYTES).toString("base64url");
}

// The key's bytes, or null unless `value` is canonical unpadded base64url of 32 bytes.
export function parseControlKey(value) {
  if (typeof value !== "string") return null;
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === CONTROL_KEY_BYTES && bytes.toString("base64url") === value ? bytes : null;
}

export function newIdempotencyKey() {
  return randomBytes(24).toString("base64url");
}

const sha256Hex = (value) => createHash("sha256").update(value).digest("hex");

// Of the URL exactly as it was sent with the registration.
export function consoleUrlHash(consoleUrl) {
  return sha256Hex(consoleUrl);
}

// The same hash the service computes for a stored mapping: no duplicates, ids
// sorted as text, keys in this order.
export function roleMappingHash({ playerRoleIds, moderatorRoleIds, adminRoleIds }) {
  const list = (ids) => [...new Set(ids)].sort();
  return sha256Hex(JSON.stringify({
    adminRoleIds: list(adminRoleIds), moderatorRoleIds: list(moderatorRoleIds), playerRoleIds: list(playerRoleIds)
  }));
}

export function signControlRequest(keyBytes, { method, path, guildId, timestamp, nonce, body = "" }) {
  const text = ["v1", method.toUpperCase(), path, guildId, timestamp, nonce, sha256Hex(body)].join("\n");
  return createHmac("sha256", keyBytes).update(text).digest("base64url");
}

async function readAnswer(response) {
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body || []) {
    length += chunk.length;
    if (length > MAX_ANSWER_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseObject(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function retryAfter(response) {
  const value = response.headers.get("retry-after") || "";
  return /^\d{1,5}$/.test(value) ? Number(value) : null;
}

// Turns an answer other than 200 into its error. `changes`: the request can
// change something at the service.
function errorOf(response, answer, changes) {
  const { status } = response;
  const code = answer?.error?.code;
  if (status === 400 || status === 413 || status === 415) return new ControlRequestError("invalid_request", { status });
  if (status === 401) return new ControlRequestError("unauthorized", { status });
  if (status === 403) return new ControlRequestError("proxy_refused", { status });
  if (status === 404 || status === 405) return new ControlRequestError("unsupported", { status });
  // "In progress" is only answered once the unregister itself has been stored.
  if (status === 409) return new ControlRequestError(CONFLICTS.has(code) ? code : "conflict", { status, outcomeUnknown: code === "unregister_in_progress" });
  if (status === 429) return new ControlRequestError("rate_limited", { status, retryAfterSeconds: retryAfter(response) });
  // The service's own 503 says that nothing was changed. Any other server error,
  // such as the proxy's plain-text 502, says nothing about it.
  if (status === 503 && code === "unavailable") return new ControlRequestError("unavailable", { status, retryNow: true });
  if (status >= 500) return new ControlRequestError("service_error", { status, retryNow: true, outcomeUnknown: changes });
  return new ControlRequestError("bad_response", { status, outcomeUnknown: changes && status < 300 });
}

const isTime = (value) => typeof value === "string" && !Number.isNaN(Date.parse(value));
const isResultList = (items, names) => Array.isArray(items) && items.every((entry) => names.every((name) => typeof entry?.[name] === "string"));

export function createHostedControlClient({
  baseUrl, fetchImpl = globalThis.fetch, now = Date.now, attemptTimeoutMs = 10_000, budgetMs = 25_000, retryDelayMs = 500, minAttemptMs = 1_000
}) {
  const base = parseConsolesBaseUrl(baseUrl);
  if (!base) throw new ControlRequestError("not_configured");
  const origin = base.slice(0, -API_PATH.length);

  async function attempt({ method, path, guildId, keyBytes, body, idempotencyKey }, timeoutMs) {
    const headers = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
    if (keyBytes) {
      const timestamp = String(Math.floor(now() / 1000));
      const nonce = randomBytes(16).toString("base64url");
      headers["x-mentat-console-timestamp"] = timestamp;
      headers["x-mentat-console-nonce"] = nonce;
      headers["x-mentat-console-signature"] = signControlRequest(keyBytes, { method, path, guildId, timestamp, nonce, body });
    }
    const changes = method !== "GET";
    const controller = new AbortController();
    // Stays armed until the body has been read.
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    let text;
    try {
      // Never follows a redirect: it would carry the signature elsewhere.
      response = await fetchImpl(`${origin}${path}`, { method, headers, body, redirect: "manual", signal: controller.signal });
      text = await readAnswer(response);
    } catch (error) {
      if (controller.signal.aborted) throw new ControlRequestError("timeout", { retryNow: true, outcomeUnknown: changes });
      throw new ControlRequestError("unreachable", { retryNow: true, outcomeUnknown: changes && !failedBeforeSending(error) });
    } finally {
      clearTimeout(timer);
      controller.abort(); // ends an answer that was not read to its end
    }
    const answer = text === null ? null : parseObject(text);
    if (response.status !== 200) throw errorOf(response, answer, changes);
    if (!answer) throw new ControlRequestError("bad_response", { status: 200, retryNow: true, outcomeUnknown: changes });
    return answer;
  }

  // One retry, for failures that say nothing about the request itself, with the
  // same Idempotency-Key and a new nonce. Returns { answer, unanswered }:
  // unanswered says that the first try got no answer and may still arrive.
  async function send(request) {
    const startedAt = performance.now();
    let first;
    try {
      return { answer: await attempt(request, Math.min(attemptTimeoutMs, budgetMs)), unanswered: false };
    } catch (error) {
      if (!error.retryNow) throw error;
      first = error;
    }
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    const left = budgetMs - (performance.now() - startedAt);
    if (left < minAttemptMs) throw first;
    try {
      return { answer: await attempt(request, Math.min(attemptTimeoutMs, left)), unanswered: first.outcomeUnknown };
    } catch (error) {
      error.attempts = 2;
      // The first request may have been handled although the second was refused.
      error.outcomeUnknown = error.outcomeUnknown || first.outcomeUnknown;
      throw error;
    }
  }

  async function signed({ guildId, key, action, query = "", ...request }) {
    if (!GUILD_ID.test(String(guildId))) throw new ControlRequestError("invalid_request");
    const keyBytes = parseControlKey(key);
    if (!keyBytes) throw new ControlRequestError("no_control_key");
    return send({ ...request, guildId, keyBytes, path: `${API_PATH}/${guildId}/${action}${query}` });
  }

  const checked = (answer, valid, changes) => {
    if (!valid) throw new ControlRequestError("bad_response", { status: 200, outcomeUnknown: changes });
    return answer;
  };

  return {
    // What the service can do. supported: false is an older service, or one with
    // a contract this console does not know. available: false is one that cannot
    // handle signed requests now.
    async capabilities() {
      let answer;
      try {
        ({ answer } = await send({ method: "GET", path: `${API_PATH}/capabilities` }));
      } catch (error) {
        if (error.code === "unsupported") return { supported: false, available: false, features: [] };
        throw error;
      }
      if (answer.contract !== CONTRACT) return { supported: false, available: false, features: [] };
      checked(answer, Array.isArray(answer.features) && answer.features.every((name) => typeof name === "string"), false);
      return { supported: true, available: answer.control?.available !== false, features: [...answer.features] };
    },

    async readRegistration({ guildId, key, consoleUrl }) {
      const { answer } = await signed({ method: "GET", guildId, key, action: "registration", query: `?consoleUrlHash=${consoleUrlHash(consoleUrl)}` });
      const { status, keyMatches, roleMappingHash: hash, updatedAt } = answer;
      const valid = ["active", "suspended", "unregistered"].includes(status) && typeof keyMatches === "boolean" && isTime(updatedAt)
        && (status === "unregistered" ? hash === null : typeof hash === "string" && SHA256_HEX.test(hash));
      checked(answer, valid, false);
      return { status, keyMatches, roleMappingHash: hash, updatedAt };
    },

    // idempotencyKey: newIdempotencyKey(), saved by the caller before the call and
    // used again for every later try of the same unregister.
    async unregister({ guildId, key, consoleUrl, reason, leaveGuild = true, idempotencyKey }) {
      if (!IDEMPOTENCY_KEY.test(String(idempotencyKey))) throw new ControlRequestError("invalid_request");
      const { answer } = await signed({ method: "POST", guildId, key, action: "unregister", idempotencyKey, body: JSON.stringify({ consoleUrl, reason, leaveGuild }) });
      const { unregisterId, unregisteredAt, items } = answer;
      checked(answer, typeof unregisterId === "string" && isTime(unregisteredAt) && isResultList(items, ["item", "result"]), true);
      return { unregisterId, unregisteredAt, items: items.map(({ item, result }) => ({ item, result })) };
    },

    // Replaces the whole mapping. unanswered: an earlier try of the same request got
    // no answer. It may still arrive, and would then undo a later mapping.
    async replaceRoles({ guildId, key, consoleUrl, playerRoleIds, moderatorRoleIds, adminRoleIds }) {
      const { answer, unanswered } = await signed({ method: "PUT", guildId, key, action: "roles", body: JSON.stringify({ consoleUrl, playerRoleIds, moderatorRoleIds, adminRoleIds }) });
      const { roleMappingHash: hash, items, cacheStale } = answer;
      checked(answer, typeof hash === "string" && SHA256_HEX.test(hash) && isResultList(items, ["roleId", "tier", "result"]) && typeof cacheStale === "boolean", true);
      return { roleMappingHash: hash, items: items.map(({ roleId, tier, result }) => ({ roleId, tier, result })), cacheStale, unanswered };
    }
  };
}
