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
import { redact } from "../redact.js";
import { clampInt, writeJsonAtomic } from "../jsonStore.js";
import { readRestartRowsSince } from "./restartHistory.js";
import { readMapInstanceRowsSince } from "./mapInstanceHistory.js";
import { MAP_CATEGORIES, MAP_CATEGORY_LABELS, friendlyMapName, mapCategory } from "./mapCatalog.js";

const SETTINGS_PATH = "runtime/generated/webhook-settings.json";
const STATE_PATH = "runtime/generated/webhook-state.json";

const WEBHOOK_EVENTS = ["serverRestart", "mapStarted", "mapStopped", "gameUpdate", "consoleUpdate"];
// What a webhook gets when no event list was ever saved. Map instances start
// and stop often, so they are opt-in.
const DEFAULT_EVENTS = ["serverRestart", "gameUpdate", "consoleUpdate"];
const RESTART_SCOPES = ["battlegroup", "map", "service"];
const TRIGGER_KINDS = ["manual", "automatic"];
const MENTION_MODES = ["never", "failures", "always"];
const UPDATE_EVENTS = ["gameUpdate", "consoleUpdate"];
const WEBHOOK_TYPES = ["discord", "generic"];
const MAX_WEBHOOKS = 5;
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
const COLORS = { ok: 0x2e9d5b, fail: 0xd64545, update: 0xe0a526, info: 0x4f7fd9, mapUp: 0x3aa6a0, mapDown: 0x8a8f98 };
// Discord fetches this for the webhook avatar and the card thumbnail. It is the
// Console's own logo (console/web/public), served from the public repository.
const DISCORD_LOGO_URL = "https://raw.githubusercontent.com/Red-Blink/dune-awakening-selfhost-docker/main/console/web/public/dune-docker-logo.png";
const IS_COMPONENTS_V2 = 1 << 15;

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

const RESTART_TRIGGERS = {
  Console: "Manual (Console)",
  Scheduled: "Automatic (scheduled restart)",
  Automatic: "Automatic (recovery)",
  "Game Update": "Game update",
  Runtime: "Runtime (CLI or script)"
};

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  return minutes ? `${minutes}m ${total % 60}s` : `${total}s`;
}

export function restartEvent(row) {
  const ok = row.result === "Succeeded";
  return {
    type: "serverRestart",
    title: ok ? "Server restarted" : "Server restart failed",
    icon: ok ? "🔄" : "⚠️",
    message: `${row.target}: ${row.reason}`,
    color: ok ? COLORS.ok : COLORS.fail,
    failed: !ok,
    fields: [
      { name: "Trigger", value: RESTART_TRIGGERS[row.source] || row.source || "Unknown", icon: "🧭" },
      { name: "Scope", value: row.scope === "battlegroup" ? "Battlegroup" : row.scope === "map" ? "Map" : "Service", icon: "🗺️" },
      { name: "Result", value: row.result, icon: ok ? "✅" : "❌" },
      { name: "Duration", value: formatDuration(row.durationSeconds), icon: "⏱️" }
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
    icon: failed ? "⚠️" : started ? "🟢" : "⚪",
    message: row.partitionId ? `${instance} (partition ${row.partitionId})` : instance,
    color: failed ? COLORS.fail : started ? COLORS.mapUp : COLORS.mapDown,
    failed,
    fields: [
      { name: "Map type", value: MAP_CATEGORY_LABELS[mapCategory(row.map)], icon: "🗺️" },
      { name: "Trigger", value: MAP_TRIGGERS[row.source] || row.source || "Unknown", icon: "🧭" },
      ...(row.reason ? [{ name: "Reason", value: row.reason, icon: failed ? "❌" : "ℹ️" }] : [])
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

// "`v1.4.69` ➜ `v1.4.70`": backticks are stripped from the values so they
// cannot break out of the code span.
function versionChange(installed, latest) {
  const code = (value) => `\`${String(value || "Unknown").replace(/`/g, "").slice(0, 60)}\``;
  return `${code(installed)} ➜ ${code(latest)}`;
}

function gameUpdateEvent({ installed, latest }) {
  return {
    type: "gameUpdate",
    title: "Game update available",
    icon: "🎮",
    message: "A new Dune: Awakening server build is available on Steam.",
    highlight: versionChange(installed, latest),
    color: COLORS.update,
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
    icon: "🚀",
    message: "A new Dune Docker release is available.",
    highlight: versionChange(installed, latest),
    color: COLORS.update,
    url: releaseUrl,
    links: releaseUrl ? [{ label: "View release", url: releaseUrl }] : [],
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
    icon: "🔔",
    message: "Dune Docker can reach this webhook.",
    color: COLORS.info,
    fields: [],
    timestamp: new Date().toISOString(),
    id: `test:${randomUUID()}`,
    data: {}
  };
}

// Values from the journal (map names, reasons) are shown as text, never as
// Discord formatting.
function escapeMarkdown(value) {
  return String(value ?? "").replace(/[\\*_`~|>[\]<]/g, "\\$&");
}

// A Discord "Components V2" card: a container with the event's accent color,
// a section with the heading, text and the logo as thumbnail, the details,
// and a small footer with a Discord timestamp (shown in each reader's own
// time zone). Plain (not application-owned) webhooks may send these
// non-interactive components and link buttons, but only with
// ?with_components=true (see discordUrl). IS_COMPONENTS_V2 replaces
// content/embeds entirely, so everything is a component.
function discordPayload(event, footer, mentionRoleId = "") {
  const header = [
    { type: 10, content: `## ${event.icon ? `${event.icon} ` : ""}${escapeMarkdown(event.title)}`.slice(0, 300) },
    { type: 10, content: escapeMarkdown(event.message).slice(0, 1500) }
  ];
  if (event.highlight) header.push({ type: 10, content: `### ${event.highlight}` });
  const card = [{ type: 9, components: header, accessory: { type: 11, media: { url: DISCORD_LOGO_URL }, description: "Dune Docker" } }];
  // A role mention lives in its own line above the card; only that role may
  // be pinged (allowed_mentions below), never @everyone from journal text.
  const mention = mentionRoleId ? [{ type: 10, content: `<@&${mentionRoleId}>` }] : [];
  // Update messages show the version change as their highlight; listing the
  // same two versions again as fields would only repeat it.
  if (event.fields.length && !event.highlight) {
    card.push({ type: 14, divider: true, spacing: 1 });
    card.push({ type: 10, content: event.fields.map((field) => `${field.icon || "▸"} **${escapeMarkdown(field.name)}:** ${escapeMarkdown(field.value) || "-"}`).join("\n").slice(0, 1500) });
  }
  const seconds = Math.floor(Date.parse(event.timestamp) / 1000);
  card.push({ type: 14, divider: false, spacing: 1 });
  card.push({ type: 10, content: `-# ${escapeMarkdown(footer).slice(0, 200)}${Number.isFinite(seconds) ? ` · <t:${seconds}:f>` : ""}` });
  const links = (event.links || []).filter((link) => /^https:\/\//.test(link.url)).slice(0, 5);
  if (links.length) {
    card.push({ type: 1, components: links.map((link) => ({ type: 2, style: 5, label: link.label.slice(0, 80), url: link.url })) });
  }
  return {
    username: "Dune Docker",
    avatar_url: DISCORD_LOGO_URL,
    flags: IS_COMPONENTS_V2,
    // Mentions are disabled except the configured role: a map name or reason
    // must never ping @everyone.
    allowed_mentions: mentionRoleId ? { parse: [], roles: [mentionRoleId] } : { parse: [] },
    components: [...mention, { type: 17, accent_color: event.color, components: card }]
  };
}

// `timestamp` is when the event happened (for a restart: when it finished),
// which can be long before a retried delivery. `sentAt` is set on every
// delivery attempt and is covered by the signature, so a receiver can reject
// old (replayed) messages; `id` is stable across retries for deduplication.
export function buildPayload(type, event, footer, sentAt = new Date().toISOString(), { mentionRoleId = "" } = {}) {
  if (type === "discord") return discordPayload(event, footer, mentionRoleId);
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
export function discordUrl(url, payload) {
  const target = new URL(url);
  target.searchParams.set("wait", "true");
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

function postWebhook(url, { headers, body, signal }) {
  return new Promise((resolveResponse, reject) => {
    const request = httpsRequest(url, { method: "POST", headers, signal, agent: false, lookup: publicWebhookLookup }, response => {
      resolveResponse({ status: response.statusCode, headers: { get: name => response.headers[name] } });
      response.destroy();
    });
    request.on("error", reject);
    request.end(body);
  });
}

// The Discord role to ping for this message, if the webhook asks for one.
// Failures are failed restarts and maps that failed to start; a test message
// pings whenever a role is set, so the setting can be checked.
export function mentionFor(hook, event) {
  if (hook.type !== "discord" || !hook.discordMentionRoleId || hook.discordMentionOn === "never") return "";
  if (hook.discordMentionOn === "always" || event.type === "test") return hook.discordMentionRoleId;
  return event.failed ? hook.discordMentionRoleId : "";
}

export async function deliverWebhook(hook, event, { fetchImpl = postWebhook, footer = "Dune Docker", wait = sleep } = {}) {
  const payload = buildPayload(hook.type, event, footer, undefined, { mentionRoleId: mentionFor(hook, event) });
  const body = JSON.stringify(payload);
  let url;
  try {
    const target = validateWebhookUrl(hook.url, hook.type);
    url = hook.type === "discord" ? discordUrl(target, payload) : target;
  } catch (error) {
    return { ok: false, status: 400, error: error.message };
  }
  const headers = { "content-type": "application/json", "user-agent": "DuneDocker-Webhook" };
  if (hook.type === "generic" && hook.signingSecret) headers["x-dunedocker-signature"] = signatureHeader(hook.signingSecret, body);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers,
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS)
      });
    } catch (error) {
      return { ok: false, status: 0, error: redact(error?.name === "TimeoutError" ? "Request timed out." : error?.message || "Request failed.") };
    }
    // Only the status is used; release the body so the connection returns
    // to the pool instead of waiting for garbage collection.
    try { await response.body?.cancel(); } catch {}
    if (response.status === 429 && attempt === 0) {
      // A missing header is null, and Number(null) would be 0 (retry at once).
      const header = response.headers?.get?.("retry-after");
      const retryAfter = header ? Number(header) : NaN;
      const waitMs = Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter * 1000 : 2000;
      if (waitMs <= MAX_RETRY_AFTER_MS) { await wait(waitMs); continue; }
    }
    if (response.status >= 200 && response.status < 300) return { ok: true, status: response.status, error: "" };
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
  const fetchImpl = options.fetchImpl || postWebhook;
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
  let mapJournalReadFailed = false;
  let restartHistoryReadFailed = false;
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
    const result = await deliverWebhook(hook, event, { fetchImpl, footer });
    deliveries[hook.id] = { at: new Date(now()).toISOString(), event: event.type, ...result };
    if (!result.ok) console.warn(`Webhook "${hook.name}" (${event.type}) failed: ${result.error}`);
    return result;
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
      if (!isActive(hook)) continue; // queues of removed or disabled hooks are dropped
      const queued = queues[hook.id] || { items: [], retryAt: 0 };
      const pending = [...queued.items, ...items.filter((item) => wants(hook, item))].slice(-MAX_QUEUED_RESTARTS);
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
      if (!wants(hook, item)) {
        queue.items.shift();
        persistState();
        continue;
      }
      const result = await send(hook, eventFor(item));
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
      live.items.shift();
      live.retryAt = 0;
      persistState();
    }
  }

  async function journalPass() {
    if (journalPassRunning) return;
    journalPassRunning = true;
    try {
      // The cursors advance even with no webhook configured, so enabling one
      // later announces only what happens from then on.
      let restarts = { rows: [], cursor: state.restart };
      try {
        restarts = readRestartRowsSince(restartHistoryFile, state.restart);
        restartHistoryReadFailed = false;
      } catch (error) {
        // Same as the map journal below: an unreadable restart history (for
        // example root-owned) keeps its cursor and must not stop map webhooks
        // or the queue draining.
        if (!restartHistoryReadFailed) console.warn(`Restart history could not be read: ${redact(error?.message || "Unexpected error.")}`);
        restartHistoryReadFailed = true;
      }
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
      enqueue(items);
      state.restart = restarts.cursor;
      state.mapInstances = maps.cursor;
      persistState();
      await Promise.all(Object.keys(state.journalQueue).map((id) => drainQueue(id)));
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

  async function tick() {
    reloadChangedFiles();
    await Promise.all([journalPass(), startUpdatePass()]);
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
    // drop its queued restart messages, which were meant for the old one.
    const previous = new Map(settings.webhooks.map((hook) => [hook.id, hook]));
    let newDestination = false;
    for (const hook of next.webhooks) {
      const before = previous.get(hook.id);
      if (!before || sameDestination(before, hook)) continue;
      for (const kind of UPDATE_EVENTS) delete state[kind]?.notified?.[hook.id];
      delete state.journalQueue?.[hook.id];
      delete state.restartQueue?.[hook.id];
      newDestination = true;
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
