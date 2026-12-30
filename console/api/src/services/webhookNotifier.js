// Outgoing webhook notifications (Discord or generic JSON).
//
// Events:
//   serverRestart  -- every row appended to restart-history.jsonl. That journal
//                     is already written by every restart path (Console tasks,
//                     restart-schedule.sh, update.sh, restart-game-farm.sh), so
//                     following it covers manual and automatic restarts alike.
//   mapStarted /   -- every row appended to map-instance-history.jsonl, which
//   mapStopped        spawn-server.sh / despawn-server.sh write when a dynamic
//                     map instance (Landsraad, dungeon, story, Deep Desert ...)
//                     is started, fails to start, or is stopped.
//   gameUpdate     -- the Steam update check reports a new build.
//   consoleUpdate  -- the stack self-update check reports a new release.
//   dailyReport    -- once a day at a time set per webhook.
//
// Generic webhooks get one message per event. Discord webhooks get cards
// (discordCards.js), and some messages are edited instead of repeated: maps
// that start together share one message that also shows their stops
// (webhookDigest.js), and a battlegroup restart is one message from its first
// phase to its result (restartProgress.js).
//
// Each webhook filters further: restart scope, manual vs. automatic trigger,
// failures only, map types; Discord webhooks can mention a role.
//
// Webhook URLs carry their own credential (a Discord webhook token), so they
// are stored 0600 and never returned to the browser; the view exposes a hint.
import { existsSync, readFileSync, statSync } from "node:fs";
import { createHmac, randomUUID } from "node:crypto";
import { BlockList, isIP } from "node:net";
import { lookup } from "node:dns";
import { request as httpsRequest } from "node:https";
import { resolve } from "node:path";
import { readRawBody } from "../httpSafety.js";
import { redact } from "../redact.js";
import { clampInt, writeJsonAtomic } from "../jsonStore.js";
import { formatDuration, readRestartRows, readRestartRowsSince, restartTrigger } from "./restartHistory.js";
import { readRestartProgress } from "./restartProgress.js";
import { readMapInstanceRowsSince } from "./mapInstanceHistory.js";
import { dailyReportEvent } from "./dailyReport.js";
import { localDateParts, nextScheduledRun, validateTime, validateTimezone } from "./localSchedule.js";
import { discordMessage, eventCard, mapsCard, restartProgressCard } from "./discordCards.js";
import { planDigest, storeDigest } from "./webhookDigest.js";
import { MAP_CATEGORIES, MAP_CATEGORY_LABELS, friendlyMapName, mapCategory } from "./mapCatalog.js";

const SETTINGS_PATH = "runtime/generated/webhook-settings.json";
const STATE_PATH = "runtime/generated/webhook-state.json";

const WEBHOOK_EVENTS = ["serverRestart", "mapStarted", "mapStopped", "gameUpdate", "consoleUpdate", "dailyReport"];
// What a webhook gets when no event list was ever saved. Map instances start
// and stop often, so they are opt-in.
const DEFAULT_EVENTS = ["serverRestart", "gameUpdate", "consoleUpdate"];
const RESTART_SCOPES = ["battlegroup", "map", "service"];
const TRIGGER_KINDS = ["manual", "automatic"];
const MENTION_MODES = ["never", "failures", "always"];
const UPDATE_EVENTS = ["gameUpdate", "consoleUpdate"];
const WEBHOOK_TYPES = ["discord", "generic"];
const MAX_WEBHOOKS = 5;
const DAILY_REPORT_TIME_DEFAULT = "09:00";
const UPDATE_CHECK_MINUTES_DEFAULT = 60;
// The game update check result is cached for 30 minutes (config
// updateCheckCacheMs); a shorter interval would only re-read that cache.
const UPDATE_CHECK_MINUTES_MIN = 30;
const UPDATE_CHECK_MINUTES_MAX = 1440;
const FIRST_UPDATE_CHECK_DELAY_MS = 2 * 60_000;

const MAX_URL_LENGTH = 2048;
const SIGNING_SECRET_MIN = 16;
const SIGNING_SECRET_MAX = 256;
// Journal messages (restarts, map instances) that could not be delivered wait
// in a per-webhook queue (oldest dropped beyond the cap) and are retried at
// most once a minute.
const MAX_QUEUED_RESTARTS = 20;
const RESTART_RETRY_MS = 60_000;
const DELIVERY_TIMEOUT_MS = 10_000;
const MAX_RETRY_AFTER_MS = 30_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
// A daily report that could not be sent on time (Console down, webhook
// unreachable) is still sent within this time, then skipped until tomorrow.
const DAILY_REPORT_GRACE_MS = 60 * 60_000;
// A restart that left no journal entry: how long its message keeps waiting
// once the restart is no longer running.
const LOST_RESTART_MS = 10 * 60_000;

function badRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function fileMtime(file) {
  try { return statSync(file).mtimeMs; } catch { return 0; }
}

function readJsonObject(file) {
  if (!existsSync(file)) return {};
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (error) {
    console.warn(`Ignoring unreadable webhook file: ${redact(error?.message || "Unexpected error.")}`);
    return {};
  }
}

// ---- URL validation ----

const nonPublic = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]
]) nonPublic.addSubnet(network, bits, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [network, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) {
  nonPublic.addSubnet(network, bits, "ipv6");
}

function isPrivateAddress(host) {
  // WHATWG URL keeps a trailing dot ("localhost."), which still resolves.
  const bare = host.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  const version = isIP(bare);
  if (version === 4) {
    return nonPublic.check(bare, "ipv4");
  }
  if (version === 6) {
    return !globalV6.check(bare, "ipv6") || nonPublic.check(bare, "ipv6");
  }
  return bare === "localhost" || bare.endsWith(".localhost") || bare.endsWith(".local") || bare.endsWith(".internal");
}

// Reject nonpublic literals at save time. Check DNS answers on the actual TLS connection.
export function validateWebhookUrl(value, type) {
  const text = String(value || "").trim();
  if (!text) throw badRequest("Webhook URL is required.");
  if (text.length > MAX_URL_LENGTH) throw badRequest("Webhook URL is too long.");
  let url;
  try { url = new URL(text); } catch { throw badRequest("Webhook URL is not a valid URL."); }
  if (url.protocol !== "https:") throw badRequest("Webhook URL must start with https://.");
  if (url.username || url.password) throw badRequest("Webhook URL must not contain a user name or password.");
  if (isPrivateAddress(url.hostname)) throw badRequest("Webhook URL must point to a public host.");
  if (type === "discord") {
    const discordHost = /(^|\.)(discord\.com|discordapp\.com)$/i.test(url.hostname);
    if (!discordHost || !/^\/api(\/v\d+)?\/webhooks\/\d+\/[\w-]+\/?$/.test(url.pathname)) {
      throw badRequest("Discord webhook URL must look like https://discord.com/api/webhooks/<id>/<token>.");
    }
  }
  return url.toString();
}

function urlHint(value) {
  try {
    const url = new URL(value);
    return `${url.hostname}/…${url.pathname.replace(/\/$/, "").slice(-4)}`;
  } catch {
    return "";
  }
}

// ---- Settings ----

// Keeps the allowed values of `value` in their canonical order; `fallback`
// when nothing was ever stored (a missing key, not an empty list).
function subset(value, allowed, fallback) {
  return Array.isArray(value) ? allowed.filter((entry) => value.includes(entry)) : [...fallback];
}

// A stored value that is no longer valid falls back instead of failing.
function validOr(validate, value, fallback) {
  try { return validate(value); } catch { return fallback; }
}

function normalizeWebhook(raw) {
  if (!raw || typeof raw !== "object") return null;
  const type = WEBHOOK_TYPES.includes(raw.type) ? raw.type : "discord";
  const roleId = typeof raw.discordMentionRoleId === "string" && /^\d{5,25}$/.test(raw.discordMentionRoleId) ? raw.discordMentionRoleId : "";
  return {
    id: typeof raw.id === "string" && /^[\w-]{1,64}$/.test(raw.id) ? raw.id : randomUUID(),
    name: String(raw.name || "").replace(/[\r\n\t]/g, " ").trim().slice(0, 60) || "Webhook",
    type,
    url: typeof raw.url === "string" ? raw.url : "",
    enabled: raw.enabled !== false,
    events: subset(raw.events, WEBHOOK_EVENTS, DEFAULT_EVENTS),
    // Settings saved before these filters existed had one includeMapRestarts
    // switch: off meant Battlegroup restarts only, on meant everything.
    restartScopes: subset(raw.restartScopes, RESTART_SCOPES, raw.includeMapRestarts === true ? RESTART_SCOPES : ["battlegroup"]),
    restartTriggers: subset(raw.restartTriggers, TRIGGER_KINDS, TRIGGER_KINDS),
    restartFailuresOnly: raw.restartFailuresOnly === true,
    mapCategories: subset(raw.mapCategories, MAP_CATEGORIES, MAP_CATEGORIES),
    mapTriggers: subset(raw.mapTriggers, TRIGGER_KINDS, TRIGGER_KINDS),
    dailyReportTime: validOr(validateTime, raw.dailyReportTime, DAILY_REPORT_TIME_DEFAULT),
    dailyReportTimezone: validOr(validateTimezone, raw.dailyReportTimezone, ""),
    discordMentionRoleId: type === "discord" ? roleId : "",
    discordMentionOn: type === "discord" && roleId && MENTION_MODES.includes(raw.discordMentionOn) ? raw.discordMentionOn : "never",
    signingSecret: typeof raw.signingSecret === "string" ? raw.signingSecret : ""
  };
}

function normalizeSettings(stored) {
  return {
    updateCheckMinutes: clampInt(stored.updateCheckMinutes, UPDATE_CHECK_MINUTES_DEFAULT, UPDATE_CHECK_MINUTES_MIN, UPDATE_CHECK_MINUTES_MAX),
    webhooks: Array.isArray(stored.webhooks) ? stored.webhooks.map(normalizeWebhook).filter(Boolean).slice(0, MAX_WEBHOOKS) : []
  };
}

function settingsView(settings, deliveries) {
  return {
    updateCheckMinutes: settings.updateCheckMinutes,
    webhooks: settings.webhooks.map(({ url, signingSecret, ...hook }) => ({
      ...hook,
      hasUrl: Boolean(url),
      hasSigningSecret: Boolean(signingSecret),
      urlHint: urlHint(url),
      lastDelivery: deliveries[hook.id] || null
    })),
    limits: {
      maxWebhooks: MAX_WEBHOOKS,
      updateCheckMinutes: { min: UPDATE_CHECK_MINUTES_MIN, max: UPDATE_CHECK_MINUTES_MAX }
    },
    // The map types the server recognises, in display order with labels.
    mapCategories: MAP_CATEGORIES.map((id) => ({ id, label: MAP_CATEGORY_LABELS[id] }))
  };
}

// The browser never sees stored URLs or signing secrets, so an existing webhook
// saved without `url` / `signingSecret` keeps the stored value. A non-empty
// value replaces it; `signingSecret: ""` removes the secret.
function validateSettings(payload, current) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw badRequest("Webhook settings must be an object.");
  if (!Array.isArray(payload.webhooks)) throw badRequest("webhooks must be a list.");
  if (payload.webhooks.length > MAX_WEBHOOKS) throw badRequest(`At most ${MAX_WEBHOOKS} webhooks can be configured.`);
  const minutes = Number(payload.updateCheckMinutes ?? UPDATE_CHECK_MINUTES_DEFAULT);
  if (!Number.isInteger(minutes) || minutes < UPDATE_CHECK_MINUTES_MIN || minutes > UPDATE_CHECK_MINUTES_MAX) {
    throw badRequest(`updateCheckMinutes must be a whole number between ${UPDATE_CHECK_MINUTES_MIN} and ${UPDATE_CHECK_MINUTES_MAX}.`);
  }
  const existing = new Map(current.webhooks.map((hook) => [hook.id, hook]));
  const seen = new Set();
  const webhooks = payload.webhooks.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw badRequest("Each webhook must be an object.");
    if (raw.type !== undefined && !WEBHOOK_TYPES.includes(raw.type)) throw badRequest("Webhook type must be discord or generic.");
    for (const [key, allowed] of [["events", WEBHOOK_EVENTS], ["restartScopes", RESTART_SCOPES], ["restartTriggers", TRIGGER_KINDS],
      ["mapCategories", MAP_CATEGORIES], ["mapTriggers", TRIGGER_KINDS]]) {
      if (raw[key] !== undefined && (!Array.isArray(raw[key]) || raw[key].some((value) => !allowed.includes(value)))) {
        throw badRequest(`Webhook ${key} must be any of: ${allowed.join(", ")}.`);
      }
    }
    if (raw.discordMentionOn !== undefined && !MENTION_MODES.includes(raw.discordMentionOn)) {
      throw badRequest(`discordMentionOn must be one of: ${MENTION_MODES.join(", ")}.`);
    }
    for (const [key, validate] of [["dailyReportTime", validateTime], ["dailyReportTimezone", validateTimezone]]) {
      // An empty timezone means none was chosen yet (UTC).
      if (raw[key] === undefined || (key === "dailyReportTimezone" && raw[key] === "")) continue;
      try { validate(raw[key]); } catch (error) { throw badRequest(`Daily report: ${error.message}`); }
    }
    if (raw.discordMentionRoleId !== undefined && raw.discordMentionRoleId !== "" && !/^\d{5,25}$/.test(String(raw.discordMentionRoleId))) {
      throw badRequest("Discord role ID must be the numeric ID of the role (Server Settings → Roles → Copy Role ID).");
    }
    const previous = typeof raw.id === "string" ? existing.get(raw.id) : undefined;
    const hook = normalizeWebhook({ ...raw, id: previous?.id });
    if (seen.has(hook.id)) throw badRequest("Webhook ids must be unique.");
    seen.add(hook.id);
    const newUrl = typeof raw.url === "string" ? raw.url.trim() : "";
    if (!newUrl && !previous?.url) throw badRequest(`Webhook "${hook.name}" needs a URL.`);
    // Re-validated even when kept: a type change must satisfy the Discord check.
    hook.url = validateWebhookUrl(newUrl || previous.url, hook.type);
    if (raw.signingSecret !== undefined && typeof raw.signingSecret !== "string") throw badRequest("signingSecret must be a string.");
    // Discord ignores custom headers, so a Discord webhook never has a secret:
    // one sent along is ignored and switching to Discord removes the stored one.
    let secret = "";
    if (hook.type === "generic") secret = raw.signingSecret === undefined ? previous?.signingSecret || "" : raw.signingSecret;
    // Not trimmed: the receiver signs with exactly what was entered, so a
    // silently trimmed secret would make every signature mismatch.
    if (secret !== secret.trim()) throw badRequest("Signing secret must not start or end with spaces.");
    if (secret && (secret.length < SIGNING_SECRET_MIN || secret.length > SIGNING_SECRET_MAX)) {
      throw badRequest(`Signing secret must be ${SIGNING_SECRET_MIN} to ${SIGNING_SECRET_MAX} characters.`);
    }
    hook.signingSecret = secret;
    return hook;
  });
  return { updateCheckMinutes: minutes, webhooks };
}

// ---- Event messages ----

export function restartEvent(row) {
  const ok = row.result === "Succeeded";
  return {
    type: "serverRestart",
    title: ok ? "Server restarted" : "Server restart failed",
    message: `${row.target}: ${row.reason}`,
    failed: !ok,
    fields: [
      { name: "Trigger", value: restartTrigger(row.source) },
      { name: "Scope", value: row.scope === "battlegroup" ? "Battlegroup" : row.scope === "map" ? "Map" : "Service" },
      { name: "Result", value: row.result },
      { name: "Duration", value: formatDuration(row.durationSeconds) }
    ],
    timestamp: row.finishedAt || new Date().toISOString(),
    id: `serverRestart:${row.id}`,
    data: { ...row }
  };
}

// Console actions and shell commands are manual; the schedule, game updates,
// recovery, the autoscaler and the Always On / Deep Desert managers are not.
const MANUAL_SOURCES = new Set(["Console", "Runtime"]);

export function triggerKind(source) {
  return MANUAL_SOURCES.has(source) ? "manual" : "automatic";
}

const MAP_TRIGGERS = {
  Autoscaler: "Automatic (autoscaler)",
  "Map modes": "Automatic (Always On)",
  "Deep Desert": "Automatic (Deep Desert)",
  Console: "Manual (Console)",
  Runtime: "Runtime (CLI or script)"
};

export function mapInstanceEvent(row) {
  const failed = row.action === "start-failed";
  const started = row.action === "started";
  const name = friendlyMapName(row.map);
  const instance = row.label && row.label !== name ? `${name} · ${row.label}` : name;
  return {
    type: row.action === "stopped" ? "mapStopped" : "mapStarted",
    title: failed ? "Map failed to start" : started ? "Map started" : "Map stopped",
    message: row.partitionId ? `${instance} (partition ${row.partitionId})` : instance,
    failed,
    fields: [
      { name: "Map type", value: MAP_CATEGORY_LABELS[mapCategory(row.map)] },
      { name: "Trigger", value: MAP_TRIGGERS[row.source] || row.source || "Unknown" },
      ...(row.reason ? [{ name: "Reason", value: row.reason }] : [])
    ],
    timestamp: row.at || new Date().toISOString(),
    id: `${row.action === "stopped" ? "mapStopped" : "mapStarted"}:${row.id}`,
    data: { ...row, mapName: name, category: mapCategory(row.map) }
  };
}

function lineValue(text, pattern) {
  return String(text || "").match(pattern)?.[1]?.trim() || "";
}

// These read the version lines printed by `update.sh check` and
// `self-update.sh check` (print_versions); test/webhookNotifier.test.js pins
// those echo lines so a wording change there fails a test instead of silently
// announcing "Unknown".
export function parseGameUpdate(stdout) {
  return {
    installed: lineValue(stdout, /^Local build:\s*(\S+)/m),
    latest: lineValue(stdout, /^Remote build:\s*(\S+)/m)
  };
}

export function parseConsoleUpdate(stdout) {
  return {
    installed: lineValue(stdout, /^Current stack version:\s*(\S+)/m),
    latest: lineValue(stdout, /^Latest release:\s*(\S+)/m),
    repository: lineValue(stdout, /^GitHub repo:\s*([\w.-]+\/[\w.-]+)/m)
  };
}

function gameUpdateEvent({ installed, latest }) {
  return {
    type: "gameUpdate",
    title: "Game update available",
    message: "A new Dune: Awakening server build is available on Steam.",
    fields: [
      { name: "Installed build", value: installed || "Unknown" },
      { name: "New build", value: latest || "Unknown" }
    ],
    timestamp: new Date().toISOString(),
    id: `gameUpdate:${latest || "unknown"}`,
    data: { installed, latest }
  };
}

function consoleUpdateEvent({ installed, latest, repository }) {
  const releaseUrl = repository && latest ? `https://github.com/${repository}/releases/tag/${encodeURIComponent(latest)}` : "";
  return {
    type: "consoleUpdate",
    title: "Console update available",
    message: "A new Dune Docker release is available.",
    fields: [
      { name: "Installed version", value: installed || "Unknown" },
      { name: "New version", value: latest || "Unknown" }
    ],
    timestamp: new Date().toISOString(),
    id: `consoleUpdate:${latest || "unknown"}`,
    data: { installed, latest, releaseUrl }
  };
}

function testEvent() {
  return {
    type: "test",
    title: "Webhook test",
    message: "Dune Docker can reach this webhook.",
    fields: [],
    timestamp: new Date().toISOString(),
    id: `test:${randomUUID()}`,
    data: {}
  };
}

// `timestamp` is when the event happened (for a restart: when it finished),
// which can be long before a retried delivery. `sentAt` is set on every
// delivery attempt and is covered by the signature, so a receiver can reject
// old (replayed) messages; `id` is stable across retries for deduplication.
export function buildPayload(type, event, footer, sentAt = new Date().toISOString(), { mentionRoleId = "" } = {}) {
  if (type === "discord") return discordMessage(eventCard(event, footer), mentionRoleId);
  return {
    source: "dune-docker",
    id: event.id,
    event: event.type,
    title: event.title,
    message: event.message,
    timestamp: event.timestamp,
    sentAt,
    fields: Object.fromEntries(event.fields.map((field) => [field.name, field.value])),
    data: event.data,
    footer
  };
}

// ---- Delivery ----

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// wait=true: without it Discord answers 204 even when it did not save the
// message (an invalid component, a forum channel without thread_id), so a lost
// message would be reported as delivered. A thread_id in the saved URL is
// kept.
// With a messageId the URL edits that message; Discord confirms edits anyway.
export function discordUrl(url, payload, messageId = "") {
  const target = new URL(url);
  if (messageId) target.pathname = `${target.pathname.replace(/\/$/, "")}/messages/${messageId}`;
  else target.searchParams.set("wait", "true");
  if (payload.components) target.searchParams.set("with_components", "true");
  return target.toString();
}

// Worth retrying: no answer (network error, timeout), 408, 429 and 5xx.
// Any other answer (400 bad message, 401/403/404 webhook deleted or token
// reset, a redirect) will not change by itself, so the message is dropped.
export function isRetryable(result) {
  return !result.ok && (result.status === 0 || result.status === 408 || result.status === 429 || result.status >= 500);
}

// Generic JSON receivers can verify a message with the webhook's optional
// signing secret: HMAC-SHA256 over the exact raw body. The body carries a
// `timestamp`, so a receiver can also reject old (replayed) messages.
export function signatureHeader(secret, body) {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export function publicWebhookLookup(host, options, callback, resolveHost = lookup) {
  resolveHost(host, { ...options, all: true }, (error, records) => {
    if (error) return callback(error);
    if (!records.length || records.some(({address}) => !isIP(address) || isPrivateAddress(address))) {
      return callback(new Error("Webhook destination must resolve to public addresses."));
    }
    if (options.all) return callback(null, records);
    callback(null, records[0].address, records[0].family);
  });
}

function requestWebhook(url, { method, headers, body, signal }) {
  return new Promise((resolveResponse, reject) => {
    const request = httpsRequest(url, { method, headers, signal, agent: false, lookup: publicWebhookLookup }, response => {
      resolveResponse({
        status: response.statusCode,
        headers: { get: name => response.headers[name] },
        text: async () => (await readRawBody(response, MAX_RESPONSE_BYTES)).toString("utf8"),
        body: { cancel: async () => { response.destroy(); } }
      });
    });
    request.on("error", reject);
    request.end(body);
  });
}

// Discord answers with the saved message. Without a readable id the message is
// still delivered; it just cannot be edited later.
async function savedMessageId(response) {
  try {
    const { id } = JSON.parse(await response.text());
    return /^\d{5,25}$/.test(id) ? id : "";
  } catch { return ""; }
}

// The Discord role to ping for this message, if the webhook asks for one.
// Failures are failed restarts and maps that failed to start; a test message
// pings whenever a role is set, so the setting can be checked.
export function mentionFor(hook, event) {
  if (hook.type !== "discord" || !hook.discordMentionRoleId || hook.discordMentionOn === "never") return "";
  if (hook.discordMentionOn === "always" || event.type === "test") return hook.discordMentionRoleId;
  return event.failed ? hook.discordMentionRoleId : "";
}

export function deliverWebhook(hook, event, { footer = "Dune Docker", ...options } = {}) {
  return deliverPayload(hook, buildPayload(hook.type, event, footer, undefined, { mentionRoleId: mentionFor(hook, event) }), options);
}

// Sends a message, or edits the Discord message `messageId`.
async function deliverPayload(hook, payload, { fetchImpl = requestWebhook, wait = sleep, messageId = "" } = {}) {
  const { username, avatar_url, ...edit } = payload;
  const body = JSON.stringify(messageId ? edit : payload);
  let url;
  try {
    const target = validateWebhookUrl(hook.url, hook.type);
    url = hook.type === "discord" ? discordUrl(target, payload, messageId) : target;
  } catch (error) {
    return { ok: false, status: 400, error: error.message };
  }
  const headers = { "content-type": "application/json", "user-agent": "DuneDocker-Webhook" };
  if (hook.type === "generic" && hook.signingSecret) headers["x-dunedocker-signature"] = signatureHeader(hook.signingSecret, body);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: messageId ? "PATCH" : "POST",
        headers,
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS)
      });
    } catch (error) {
      return { ok: false, status: 0, error: redact(error?.name === "TimeoutError" ? "Request timed out." : error?.message || "Request failed.") };
    }
    const ok = response.status >= 200 && response.status < 300;
    const savedId = ok && hook.type === "discord" && !messageId ? await savedMessageId(response) : "";
    // Nothing else of the body is used; release the connection.
    try { await response.body?.cancel(); } catch {}
    if (response.status === 429 && attempt === 0) {
      // A missing header is null, and Number(null) would be 0 (retry at once).
      const header = response.headers?.get?.("retry-after");
      const retryAfter = header ? Number(header) : NaN;
      const waitMs = Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter * 1000 : 2000;
      if (waitMs <= MAX_RETRY_AFTER_MS) { await wait(waitMs); continue; }
    }
    if (ok) return { ok: true, status: response.status, error: "", messageId: savedId || messageId };
    return { ok: false, status: response.status, error: `Webhook answered with HTTP ${response.status}.` };
  }
  return { ok: false, status: 429, error: "Webhook is rate limited." };
}

// ---- Notifier ----

function isActive(hook) {
  return hook.enabled && Boolean(hook.url);
}

// What decides whether an update check is due: a change here (new interval,
// an update event switched on) runs the next check right away.
function updateScheduleKey(settings) {
  const subscriptions = settings.webhooks.filter(isActive)
    .map((hook) => `${hook.id}:${hook.events.filter((event) => UPDATE_EVENTS.includes(event)).join(",")}`);
  return `${settings.updateCheckMinutes}|${subscriptions.join(";")}`;
}

export function createWebhookNotifier(options) {
  const settingsFile = resolve(options.repoRoot || "", SETTINGS_PATH);
  const stateFile = resolve(options.repoRoot || "", STATE_PATH);
  const restartHistoryFile = options.restartHistoryFile;
  const mapInstanceHistoryFile = options.mapInstanceHistoryFile || resolve(options.repoRoot || "", "runtime/generated/map-instance-history.jsonl");
  const fetchImpl = options.fetchImpl || requestWebhook;
  const now = options.now || Date.now;
  const footer = options.version ? `Dune Docker ${options.version}` : "Dune Docker";
  const updateKinds = {
    gameUpdate: { read: options.readGameUpdate, parse: parseGameUpdate, event: gameUpdateEvent },
    consoleUpdate: { read: options.readConsoleUpdate, parse: parseConsoleUpdate, event: consoleUpdateEvent }
  };
  const deliveries = {};
  // Both files are normally written only by this notifier, so they are kept
  // in memory. Their mtimes are remembered after each own write: a different
  // mtime means something else replaced them (a system backup restore), and
  // the next tick reloads them.
  let settings;
  let settingsMtime;
  let state;
  let persistedState;
  let stateMtime;
  let nextUpdateCheckAt = now() + (options.firstUpdateCheckDelayMs ?? FIRST_UPDATE_CHECK_DELAY_MS);
  let journalPassRunning = false;
  let checkedRestart = "";
  let restartFinished = false;
  let dailyReportRunning = false;
  let dailyReport = null;
  let mapJournalReadFailed = false;
  let updatePass = null;

  function loadSettings() {
    settings = normalizeSettings(readJsonObject(settingsFile));
    settingsMtime = fileMtime(settingsFile);
  }

  function loadState() {
    state = readJsonObject(stateFile);
    persistedState = JSON.stringify(state);
    stateMtime = fileMtime(stateFile);
  }

  function reloadChangedFiles() {
    if (fileMtime(settingsFile) !== settingsMtime) loadSettings();
    if (fileMtime(stateFile) !== stateMtime) loadState();
  }

  loadSettings();
  loadState();

  function persistState() {
    const text = JSON.stringify(state);
    if (text === persistedState) return;
    try {
      writeJsonAtomic(stateFile, state, 0o600);
      persistedState = text;
      stateMtime = fileMtime(stateFile);
    } catch (error) {
      console.warn(`Webhook state could not be saved: ${redact(error?.message || "Unexpected error.")}`);
    }
  }

  async function send(hook, event) {
    return delivered(hook, event.type, await deliverWebhook(hook, event, { fetchImpl, footer }));
  }

  // Sends a Discord card, or edits the message `messageId`.
  async function sendCard(hook, type, card, messageId = "") {
    const payload = discordMessage(card, mentionFor(hook, { type }));
    return delivered(hook, type, await deliverPayload(hook, payload, { fetchImpl, messageId }));
  }

  function delivered(hook, type, { messageId, ...result }) {
    deliveries[hook.id] = { at: new Date(now()).toISOString(), event: type, ...result };
    if (!result.ok) console.warn(`Webhook "${hook.name}" (${type}) failed: ${result.error}`);
    return { ...result, messageId };
  }

  // Deliveries can take a while (a slow endpoint, a 429 wait, a minutes-long
  // update check), and the settings may be saved meanwhile. Every message is
  // therefore sent to the webhook as it is configured *now*, looked up by id
  // right before sending; a webhook that was removed, disabled or no longer
  // subscribes to the event gets nothing.
  function currentHook(id, event) {
    const hook = settings.webhooks.find((entry) => entry.id === id);
    return hook && isActive(hook) && hook.events.includes(event) ? hook : null;
  }

  function sameDestination(a, b) {
    return Boolean(a && b) && a.url === b.url && a.type === b.type;
  }

  // ---- Journal events (restarts, map instances) ----
  //
  // New journal rows become queue items ({ event, row }) for every webhook
  // whose filters want them, and the cursors and queues are saved together
  // (state.journalQueue[id]) before anything is sent. After each settled
  // message the queue is saved again. A Console stop mid-delivery therefore
  // loses nothing; at worst the one message in flight is sent twice, which
  // beats losing it.

  function activeHook(id) {
    const hook = settings.webhooks.find((entry) => entry.id === id);
    return hook && isActive(hook) ? hook : null;
  }

  // A webhook's filters for one journal item, checked when queued and again
  // right before sending (the settings may have changed in between).
  function wants(hook, item) {
    if (!hook || !hook.events.includes(item.event)) return false;
    if (item.event === "serverRestart") {
      return hook.restartScopes.includes(item.row.scope)
        && hook.restartTriggers.includes(triggerKind(item.row.source))
        && (!hook.restartFailuresOnly || item.row.result !== "Succeeded");
    }
    return hook.mapCategories.includes(mapCategory(item.row.map)) && hook.mapTriggers.includes(triggerKind(item.row.source));
  }

  function eventFor(item) {
    return item.event === "serverRestart" ? restartEvent(item.row) : mapInstanceEvent(item.row);
  }

  // Before map events, the queue held restart rows only (state.restartQueue).
  function migrateLegacyQueue() {
    if (!state.restartQueue) return;
    state.journalQueue ||= {};
    for (const [id, queue] of Object.entries(state.restartQueue)) {
      const items = (queue?.rows || []).map((row) => ({ event: "serverRestart", row, at: row.finishedAt }));
      if (items.length && !state.journalQueue[id]) state.journalQueue[id] = { items, retryAt: queue.retryAt || 0 };
    }
    delete state.restartQueue;
  }

  function enqueue(items) {
    migrateLegacyQueue();
    const queues = state.journalQueue || {};
    const next = {};
    for (const hook of settings.webhooks) {
      if (!isActive(hook)) { // queues of removed or disabled hooks are dropped
        delete state.restartMessages?.[hook.id];
        continue;
      }
      const queued = queues[hook.id] || { items: [], retryAt: 0 };
      const pending = [...queued.items, ...items.filter((item) => wants(hook, item) || finishesRestartMessage(hook, item))].slice(-MAX_QUEUED_RESTARTS);
      if (pending.length) next[hook.id] = { items: pending, retryAt: queued.retryAt || 0 };
    }
    state.journalQueue = next;
  }

  // Each webhook's queue is drained in journal order; webhooks run in
  // parallel so one slow endpoint cannot hold up the others. The live queue
  // is re-read before every message, because save() drops it when the
  // webhook's URL or type changes.
  async function drainQueue(id) {
    while (true) {
      const queue = state.journalQueue?.[id];
      const hook = activeHook(id);
      if (!hook || !queue?.items.length) {
        if (state.journalQueue) delete state.journalQueue[id];
        persistState();
        return;
      }
      if (now() < (queue.retryAt || 0)) return;
      const item = queue.items[0];
      // Filters changed since it was queued (event switched off, map type
      // deselected ...): the message is no longer wanted.
      if (!wants(hook, item) && !finishesRestartMessage(hook, item)) {
        queue.items.shift();
        persistState();
        continue;
      }
      const message = messageFor(hook, queue.items);
      const result = await message.send();
      const live = state.journalQueue?.[id];
      // Settings changed while sending (new URL/type dropped the queue, or
      // the hook was disabled): the next loop pass sorts that out.
      if (!live || live.items[0] !== item) continue;
      if (isRetryable(result)) {
        live.retryAt = now() + RESTART_RETRY_MS;
        persistState();
        return;
      }
      // Delivered, or a permanent error (e.g. 404 for a deleted Discord
      // webhook): either way the message is done and must not block the
      // ones behind it. send() has logged the warning.
      live.items.splice(0, message.settled(result));
      live.retryAt = 0;
      persistState();
    }
  }

  // How the first item of a queue is sent. settled() records the outcome of a
  // final answer and returns how many items are done with it; 0 means the
  // message to edit is gone and the item is sent again as a new message.
  function messageFor(hook, items) {
    const [item] = items;
    const single = { send: () => send(hook, eventFor(item)), settled: () => 1 };
    if (hook.type !== "discord") return single;

    if (item.event === "serverRestart") {
      if (!finishesRestartMessage(hook, item)) return single;
      const restart = state.restartMessages[hook.id];
      return {
        send: () => sendCard(hook, item.event, restartProgressCard({ ...restart, ...item.row, updatedAt: item.row.finishedAt }), restart.messageId),
        settled(result) {
          delete state.restartMessages[hook.id];
          // Discord does not notify about edits, so a failure is also sent as a message.
          return result.ok && item.row.result === "Succeeded" ? 1 : 0;
        }
      };
    }

    if (!isDigestItem(item)) return single;
    // A battlegroup restart removes all maps without journaling their stops,
    // so later maps never go into a message from before it.
    const beforeRestart = (at) => Date.parse(at) < (state.mapsClearedAt || 0);
    const early = beforeRestart(item.row.at);
    const digests = (state.mapMessages?.[hook.id] || []).filter((digest) => early || !beforeRestart(digest.updatedAt));
    const other = items.findIndex((entry) => !isDigestItem(entry) || !wants(hook, entry) || beforeRestart(entry.row.at) !== early);
    const rows = (other < 0 ? items : items.slice(0, other)).map((entry) => entry.row);
    const { digest, count } = planDigest(digests, rows, now());
    return {
      send: () => sendCard(hook, item.event, mapsCard(digest.maps, digest.updatedAt), digest.messageId),
      settled(result) {
        state.mapMessages ||= {};
        if (result.ok && result.messageId) state.mapMessages[hook.id] = storeDigest(digests, { ...digest, messageId: result.messageId }, now());
        else if (digest.messageId) state.mapMessages[hook.id] = digests.filter((entry) => entry.id !== digest.id);
        return result.ok || !digest.messageId ? count : 0;
      }
    };
  }

  // The result of the restart whose progress message this webhook got. It is
  // written there even if the filters have changed since.
  function finishesRestartMessage(hook, item) {
    const restart = state.restartMessages?.[hook.id];
    return Boolean(restart?.messageId) && item.event === "serverRestart" && item.row.scope === "battlegroup" && item.row.startedAt === restart.startedAt;
  }

  function isDigestItem(item) {
    return item.event === "mapStopped" || (item.event === "mapStarted" && item.row.action === "started");
  }

  // ---- Running battlegroup restart ----
  //
  // state.restartMessages[id] is the Discord message of the restart that is
  // running ({ startedAt, messageId, phase, reason, missingSince }). Its result
  // arrives through the journal queue (messageFor).
  async function updateRestartMessage(hook, progress) {
    const current = state.restartMessages?.[hook.id];
    if (current && progress?.startedAt !== current.startedAt) {
      // The restart ended. Its result normally arrives through the queue; give
      // it at least one more tick, because it may have been journaled just now.
      if (state.journalQueue?.[hook.id]?.items.some((item) => finishesRestartMessage(hook, item))) return;
      current.missingSince ||= now();
      if (now() === current.missingSince || (!progress && now() - current.missingSince < LOST_RESTART_MS)) return;
      if (!await editRestartMessage(hook, current, { result: "Unknown" })) return;
      delete state.restartMessages[hook.id];
    } else if (current) {
      if (progress.phase === current.phase) return;
      const next = { ...current, phase: progress.phase };
      if (await editRestartMessage(hook, current, next)) state.restartMessages[hook.id] = next;
      return;
    }
    if (progress) await announceRestart(hook, progress);
  }

  async function announceRestart(hook, progress) {
    // As if it had already succeeded: "Only failed restarts" wants no progress.
    if (!wants(hook, { event: "serverRestart", row: { scope: "battlegroup", source: progress.source, result: "Succeeded" } })) return;
    const result = await sendCard(hook, "serverRestart", restartProgressCard({ ...progress, updatedAt: new Date(now()).toISOString() }));
    if (isRetryable(result) || !sameDestination(activeHook(hook.id), hook)) return;
    // Also remembered without a messageId (refused, or an unreadable answer),
    // so the restart is not announced again on the next tick.
    state.restartMessages = { ...state.restartMessages, [hook.id]: { ...progress, messageId: result.messageId || "" } };
  }

  // Whether `current` is settled with this edit; false to try again later.
  async function editRestartMessage(hook, current, changes) {
    if (!current.messageId) return true;
    const card = restartProgressCard({ ...current, ...changes, updatedAt: new Date(now()).toISOString() });
    const result = await sendCard(hook, "serverRestart", card, current.messageId);
    return state.restartMessages?.[hook.id] === current && !isRetryable(result);
  }

  async function journalPass() {
    if (journalPassRunning) return;
    journalPassRunning = true;
    try {
      // The cursors advance even with no webhook configured, so enabling one
      // later announces only what happens from then on.
      const restarts = readRestartRowsSince(restartHistoryFile, state.restart);
      let maps = { rows: [], cursor: state.mapInstances };
      try {
        maps = readMapInstanceRowsSince(mapInstanceHistoryFile, state.mapInstances);
        mapJournalReadFailed = false;
      } catch (error) {
        // The runtime writes this file independently. A permissions problem
        // or a replacement during restore must not hold up restart webhooks.
        if (!mapJournalReadFailed) console.warn(`Map instance journal could not be read: ${redact(error?.message || "Unexpected error.")}`);
        mapJournalReadFailed = true;
      }
      const items = [
        ...restarts.rows.map((row) => ({ event: "serverRestart", row, at: row.finishedAt })),
        ...maps.rows.map((row) => ({ event: row.action === "stopped" ? "mapStopped" : "mapStarted", row, at: row.at }))
      ].sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
      // The writer appends the result before removing the progress marker.
      // If the marker lingers, the result wins, including across Console restarts.
      const marker = readRestartProgress(restartHistoryFile, now());
      if (marker) {
        const completed = (row) => row.scope === "battlegroup" && row.startedAt === marker.startedAt;
        if (checkedRestart !== marker.startedAt) {
          checkedRestart = marker.startedAt;
          restartFinished = readRestartRows(restartHistoryFile).some(completed);
        } else if (restarts.rows.some(completed)) restartFinished = true;
      }
      const progress = restartFinished ? null : marker;
      state.mapsClearedAt = Math.max(state.mapsClearedAt || 0, ...[progress, ...restarts.rows.filter((row) => row.scope === "battlegroup")]
        .map((restart) => Date.parse(restart?.startedAt) || 0));
      enqueue(items);
      state.restart = restarts.cursor;
      state.mapInstances = maps.cursor;
      persistState();
      await Promise.all(settings.webhooks.filter(isActive).map(async ({ id }) => {
        await drainQueue(id);
        const hook = activeHook(id);
        if (hook?.type === "discord") await updateRestartMessage(hook, progress);
      }));
      persistState();
    } finally {
      journalPassRunning = false;
    }
  }

  // ---- Updates ----
  //
  // Deduplicated per webhook in state[kind].notified (webhook id -> version).
  // A version is recorded only after it was delivered to the webhook's
  // destination as it still is: a failed delivery, temporary or permanent,
  // is tried again at the next check (updates block nothing), and a
  // delivery to a URL that was replaced meanwhile does not count for the
  // new one. Targets are taken from the settings after the (slow) check.
  async function checkUpdate(kind) {
    if (!settings.webhooks.some((hook) => currentHook(hook.id, kind))) return;
    const spec = updateKinds[kind];
    let result;
    try { result = await spec.read(); } catch (error) {
      console.warn(`Webhook ${kind} check failed: ${redact(error?.message || "Unexpected error.")}`);
      return;
    }
    if (result?.code !== 100) {
      state[kind] = { notified: {} };
      return;
    }
    const details = spec.parse(result.stdout);
    const key = details.latest || "unknown";
    const event = spec.event(details);
    const targets = settings.webhooks.map((hook) => currentHook(hook.id, kind))
      .filter((hook) => hook && state[kind]?.notified?.[hook.id] !== key);
    await Promise.all(targets.map(async (target) => {
      const outcome = await send(target, event);
      if (!outcome.ok || !sameDestination(currentHook(target.id, kind), target)) return;
      state[kind] ||= { notified: {} };
      state[kind].notified ||= {};
      state[kind].notified[target.id] = key;
    }));
    // Drop webhooks that no longer exist so the state cannot grow unbounded.
    const known = new Set(settings.webhooks.map((hook) => hook.id));
    const notified = state[kind]?.notified || {};
    state[kind] = { notified: Object.fromEntries(Object.entries(notified).filter(([id]) => known.has(id))) };
  }

  // Update checks can take minutes (steamcmd, GitHub). They run beside the
  // restart pass, with their own in-flight guard, so a slow check never
  // delays restart announcements on the following ticks.
  function startUpdatePass() {
    if (updatePass || now() < nextUpdateCheckAt) return null;
    if (!settings.webhooks.some((hook) => UPDATE_EVENTS.some((kind) => currentHook(hook.id, kind)))) return null;
    nextUpdateCheckAt = now() + settings.updateCheckMinutes * 60_000;
    updatePass = Promise.all(UPDATE_EVENTS.map((kind) => checkUpdate(kind)))
      .then(() => persistState())
      .finally(() => { updatePass = null; });
    return updatePass;
  }

  // ---- Daily report ----
  //
  // state.dailyReports[id] = { time, timezone, nextAt, retryAt }. A webhook that
  // subscribes, or changes its time, starts with the next occurrence.
  // Webhooks with the same time, and retries, share one report.
  function dailyReportAt(until) {
    if (dailyReport?.data.to !== new Date(until).toISOString()) dailyReport = dailyReportEvent({ restartHistoryFile, mapInstanceHistoryFile, until });
    return dailyReport;
  }

  function scheduleReport(hook, excludedDate, after = now()) {
    const time = hook.dailyReportTime;
    const timezone = hook.dailyReportTimezone || "UTC";
    const nextAt = Date.parse(nextScheduledRun({ time, timezone }, new Date(after), excludedDate));
    state.dailyReports ||= {};
    return state.dailyReports[hook.id] = { time, timezone, retryAt: 0, nextAt };
  }

  function ensureReport(hook) {
    const plan = state.dailyReports?.[hook.id];
    if (plan?.time === hook.dailyReportTime && plan.timezone === (hook.dailyReportTimezone || "UTC")) return plan;
    return scheduleReport(hook);
  }

  async function sendDailyReport(hook) {
    let plan = ensureReport(hook);
    if (now() < plan.nextAt || now() < plan.retryAt) return;
    // After a long outage the saved occurrence can be days old. Look only
    // inside the grace window and never replay the intervening reports.
    if (now() - plan.nextAt > DAILY_REPORT_GRACE_MS) {
      const skippedDate = localDateParts(new Date(plan.nextAt), plan.timezone).date;
      // nextScheduledRun is exclusive. Include exactly the grace boundary.
      plan = scheduleReport(hook, skippedDate, now() - DAILY_REPORT_GRACE_MS - 1);
      if (now() < plan.nextAt) return;
    }
    let result;
    try {
      result = await send(hook, dailyReportAt(plan.nextAt));
    } catch (error) {
      console.warn(`Daily report could not be created: ${redact(error?.message || "Unexpected error.")}`);
    }
    if (state.dailyReports?.[hook.id] !== plan) return;
    if (!result || isRetryable(result)) {
      plan.retryAt = now() + RESTART_RETRY_MS;
      return;
    }
    // The date is excluded because a time can occur twice when clocks go back.
    scheduleReport(hook, localDateParts(new Date(plan.nextAt), plan.timezone).date);
  }

  async function dailyReportPass() {
    if (dailyReportRunning) return;
    dailyReportRunning = true;
    try {
      const hooks = settings.webhooks.map((hook) => currentHook(hook.id, "dailyReport")).filter(Boolean);
      await Promise.all(hooks.map(sendDailyReport));
      const subscribed = new Set(settings.webhooks.filter((hook) => currentHook(hook.id, "dailyReport")).map((hook) => hook.id));
      state.dailyReports = Object.fromEntries(Object.entries(state.dailyReports || {}).filter(([id]) => subscribed.has(id)));
      persistState();
    } finally {
      dailyReportRunning = false;
    }
  }

  async function tick() {
    reloadChangedFiles();
    await Promise.all([journalPass(), startUpdatePass(), dailyReportPass()]);
  }

  function view() {
    return settingsView(settings, deliveries);
  }

  function save(payload) {
    reloadChangedFiles();
    const next = validateSettings(payload, settings);
    writeJsonAtomic(settingsFile, next, 0o600);
    // A webhook pointed at a new URL or type is a new destination: forget
    // which updates it was told about, so a pending update reaches it, and
    // drop its queued messages and the ones it would edit, which belong to
    // the old one. The same goes for a removed webhook.
    const saved = new Map(next.webhooks.map((hook) => [hook.id, hook]));
    let newDestination = false;
    for (const before of settings.webhooks) {
      const after = saved.get(before.id);
      const unchanged = sameDestination(before, after);
      if (!unchanged || !after.enabled || !after.events.includes("dailyReport")) delete state.dailyReports?.[before.id];
      if (unchanged) continue;
      delete deliveries[before.id];
      for (const kind of UPDATE_EVENTS) delete state[kind]?.notified?.[before.id];
      for (const perHook of [state.journalQueue, state.restartQueue, state.mapMessages, state.restartMessages]) delete perHook?.[before.id];
      if (saved.has(before.id)) newDestination = true;
    }
    // Arm the schedule at save time, even when the next poll is after the
    // scheduled minute. Keep the plan of an unchanged subscription intact.
    for (const hook of next.webhooks) {
      if (isActive(hook) && hook.events.includes("dailyReport")) ensureReport(hook);
    }
    persistState();
    if (newDestination || updateScheduleKey(next) !== updateScheduleKey(settings)) nextUpdateCheckAt = 0;
    settings = next;
    settingsMtime = fileMtime(settingsFile);
    return view();
  }

  async function sendTest(id) {
    const hook = settings.webhooks.find((entry) => entry.id === id);
    if (!hook) throw Object.assign(new Error("Webhook not found. Save it before sending a test."), { statusCode: 404 });
    return send(hook, testEvent());
  }

  return { tick, view, save, sendTest };
}
