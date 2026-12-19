import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { formatChatBodyMessage, listReadyRabbitQueues, publishCarePackageWhisper } from "../rmq.js";
import { ensureMessageOfTheDayPersona, MESSAGE_OF_THE_DAY_PERSONA } from "../carePackage.js";
import { redact } from "../redact.js";
import { renderPlayerMessageTemplate } from "./messageTemplate.js";
import { CHAT_SESSION_CONTINUATION_GRACE_MS, isChatSessionMature, normalizeChatPlayer, onlineChatPlayers, parseChatSessionTime as parseSessionTime } from "./playerChatSession.js";

const DEFAULT_MESSAGE_OF_THE_DAY = {
  enabled: false,
  title: "",
  message: "",
  deliveryMode: "login"
};

const EMPTY_STATUS = { lastAttemptAt: "", lastSent: 0, lastFailed: 0, lastError: "", lastScanAt: "", lastScanError: "" };
const EMPTY_STATE = { delivered: {}, status: EMPTY_STATUS };
const DELIVERED_SESSION_RETENTION_MS = 24 * 60 * 60 * 1000;

export function readMessageOfTheDay(config) {
  const state = readState(config);
  return {
    settings: readSettings(config),
    defaults: { ...DEFAULT_MESSAGE_OF_THE_DAY },
    status: normalizeStatus(state.status)
  };
}

export function saveMessageOfTheDay(config, body = {}) {
  const settings = normalizeSettings(body.settings || body);
  writeJson(settingsPath(config), settings, 0o600);
  return { settings, defaults: { ...DEFAULT_MESSAGE_OF_THE_DAY } };
}

export function restoreMessageOfTheDay(config) {
  const settings = { ...DEFAULT_MESSAGE_OF_THE_DAY };
  writeJson(settingsPath(config), settings, 0o600);
  writeJson(statePath(config), EMPTY_STATE, 0o600);
  return { settings, defaults: { ...DEFAULT_MESSAGE_OF_THE_DAY } };
}

export function primeMessageOfTheDayOnlineState(config, players, now = new Date()) {
  const current = readState(config);
  const delivered = {};
  for (const player of (players || []).map(normalizeChatPlayer).filter((entry) => entry.key && entry.characterName)) {
    delivered[player.key] = {
      deliveredAt: now.toISOString(),
      characterName: player.characterName,
      sessionKey: player.sessionKey,
      locationKey: player.locationKey,
      lastSeenOnlineAt: now.toISOString(),
      offlineSince: "",
      primed: true
    };
  }
  writeJson(statePath(config), { delivered, status: normalizeStatus(current.status) }, 0o600);
  return { delivered: Object.keys(delivered).length };
}

export async function runMessageOfTheDayScan(config, players, context = {}) {
  const settings = readSettings(config);
  if (!settings.enabled) return { ok: true, skipped: true, reason: "disabled", sent: 0, failed: 0 };
  if (!settings.message.trim()) return { ok: true, skipped: true, reason: "empty", sent: 0, failed: 0 };

  const onlinePlayers = onlineChatPlayers(players);
  const now = context.now instanceof Date ? context.now : new Date();
  const state = readState(config);
  const delivered = {};
  for (const [key, entry] of Object.entries(state.delivered || {})) {
    const player = onlinePlayers.find((player) => player.key === key);
    if (player) {
      if (deliveryStillApplies(settings, entry, player, now)) delivered[key] = onlineDeliveryEntry(entry, player, now);
    } else if (shouldRetainDeliveredSession(entry, now)) {
      delivered[key] = offlineDeliveryEntry(entry, now);
    }
  }

  const pendingPlayers = onlinePlayers.filter((player) => !delivered[player.key] && isChatSessionMature(player, now));
  if (!pendingPlayers.length) {
    writeJson(statePath(config), { delivered, status: healthyScanStatus(state.status, now) }, 0o600);
    return { ok: true, skipped: false, sent: 0, failed: 0 };
  }

  const results = [];
  let sent = 0;
  let failed = 0;
  let deferred = 0;
  const mockMode = Boolean(context.mockMode || config.mockMode);
  const playersWithDirectQueues = pendingPlayers.filter((player) => player.queue);
  const readyRecipientQueues = context.readyRecipientQueues instanceof Set
    ? context.readyRecipientQueues
    : !mockMode && playersWithDirectQueues.length
      ? await listReadyRabbitQueues(config)
      : null;
  const persona = (context.mockMode || config.mockMode)
    ? (context.persona || MESSAGE_OF_THE_DAY_PERSONA)
    : await ensureMessageOfTheDayPersona(context.db);
  for (const player of pendingPlayers) {
    try {
      if (player.queue && readyRecipientQueues && !readyRecipientQueues.has(player.queue)) {
        deferred += 1;
        results.push({ player: player.characterName, ok: true, deferred: true, reason: "Player message queue is not ready" });
        continue;
      }
      if (mockMode) {
        results.push({ player: player.characterName, ok: true, mock: true, senderName: persona.displayName });
      } else {
        const result = await publishCarePackageWhisper(config, {
          message: renderMessageOfTheDay(settings.message, player.characterName),
          senderFuncomId: persona.funcomId,
          senderHexFlsId: persona.hexFlsId,
          recipientFuncomId: player.funcomId,
          recipientCharacterName: player.characterName,
          recipientQueue: player.queue
        });
        results.push({ player: player.characterName, ok: true, senderName: persona.displayName, stdout: result.stdout });
      }
      sent += 1;
      delivered[player.key] = {
        deliveredAt: now.toISOString(),
        characterName: player.characterName,
        sessionKey: player.sessionKey,
        locationKey: player.locationKey,
        lastSeenOnlineAt: now.toISOString(),
        offlineSince: ""
      };
    } catch (error) {
      failed += 1;
      results.push({ player: player.characterName, ok: false, error: String(error?.message || "Unexpected error.") });
    }
  }

  const firstFailure = results.find((result) => !result.ok)?.error || "";
  const status = {
    lastAttemptAt: now.toISOString(),
    lastSent: sent,
    lastFailed: failed,
    lastError: firstFailure ? redact(firstFailure) : "",
    lastScanAt: now.toISOString(),
    lastScanError: ""
  };
  writeJson(statePath(config), { delivered, status }, 0o600);
  return { ok: failed === 0, skipped: false, sent, failed, deferred, results };
}

export function recordMessageOfTheDayScanFailure(config, error, now = new Date()) {
  const state = readState(config);
  const status = normalizeStatus({
    ...state.status,
    lastScanAt: now.toISOString(),
    lastScanError: redact(String(error?.message || "Unexpected error." || "Unknown scan failure"))
  });
  writeJson(statePath(config), { delivered: state.delivered || {}, status }, 0o600);
  return status;
}

export function normalizeSettings(input = {}) {
  return {
    enabled: normalizeBoolean(input.enabled, "enabled"),
    title: "",
    message: normalizeMessage(input.message ?? input.body ?? ""),
    deliveryMode: normalizeDeliveryMode(input.deliveryMode)
  };
}

export function renderMessageOfTheDay(template, playerName) {
  return renderPlayerMessageTemplate(template, playerName);
}

export function messageOfTheDayDeliveryPlan(settings, players, state = EMPTY_STATE) {
  const normalizedSettings = normalizeSettings(settings);
  const onlinePlayers = onlineChatPlayers(players);
  const delivered = {};
  for (const [key, entry] of Object.entries(state.delivered || {})) {
    const player = onlinePlayers.find((player) => player.key === key);
    if (player && deliveryStillApplies(normalizedSettings, entry, player, new Date())) delivered[key] = entry;
  }
  const pending = normalizedSettings.enabled && normalizedSettings.message
    ? onlinePlayers.filter((player) => !delivered[player.key])
    : [];
  return { pending, delivered };
}

function readSettings(config) {
  try {
    return normalizeSettings(JSON.parse(readFileSync(settingsPath(config), "utf8")));
  } catch {
    return { ...DEFAULT_MESSAGE_OF_THE_DAY };
  }
}

function readState(config) {
  try {
    const state = JSON.parse(readFileSync(statePath(config), "utf8"));
    return state && typeof state === "object" && state.delivered && typeof state.delivered === "object"
      ? { delivered: state.delivered, status: normalizeStatus(state.status) }
      : EMPTY_STATE;
  } catch {
    return EMPTY_STATE;
  }
}

function normalizeStatus(status = {}) {
  const legacyError = String(status?.lastError || "");
  const legacyInfrastructureFailure = !Object.prototype.hasOwnProperty.call(status, "lastScanAt")
    && Math.max(0, Number(status?.lastFailed) || 0) > 0
    && /ECONNRESET|ECONNREFUSED|connection|database|postgres|docker|rabbitmq|container|terminated/i.test(legacyError);
  if (legacyInfrastructureFailure) {
    return {
      lastAttemptAt: "",
      lastSent: 0,
      lastFailed: 0,
      lastError: "",
      lastScanAt: String(status?.lastAttemptAt || ""),
      lastScanError: legacyError
    };
  }
  return {
    lastAttemptAt: String(status?.lastAttemptAt || ""),
    lastSent: Math.max(0, Number(status?.lastSent) || 0),
    lastFailed: Math.max(0, Number(status?.lastFailed) || 0),
    lastError: legacyError,
    lastScanAt: String(status?.lastScanAt || ""),
    lastScanError: String(status?.lastScanError || "")
  };
}

function healthyScanStatus(status, now) {
  return normalizeStatus({
    ...normalizeStatus(status),
    lastScanAt: now.toISOString(),
    lastScanError: ""
  });
}

function sameSession(entry = {}, player = {}) {
  const current = String(player.sessionKey || "").trim();
  if (!current) return true;
  return String(entry.sessionKey || "").trim() === current;
}

function deliveryStillApplies(settings, entry, player, now) {
  if (settings.deliveryMode === "daily") return deliveredWithinDay(entry, now);
  if (settings.deliveryMode === "map" && changedLocation(entry, player)) return false;
  const offlineSince = parseSessionTime(entry.offlineSince);
  if (offlineSince) return now.getTime() - offlineSince.getTime() < CHAT_SESSION_CONTINUATION_GRACE_MS;
  if (sameSession(entry, player)) return true;
  const lastSeenOnlineAt = parseSessionTime(entry.lastSeenOnlineAt);
  if (lastSeenOnlineAt) return now.getTime() - lastSeenOnlineAt.getTime() < CHAT_SESSION_CONTINUATION_GRACE_MS;
  // Legacy state has no presence timestamps. Preserve its delivery once and
  // adopt the current session instead of spamming during an upgrade/map load.
  return true;
}

function onlineDeliveryEntry(entry, player, now) {
  return {
    ...entry,
    characterName: player.characterName,
    sessionKey: player.sessionKey,
    locationKey: player.locationKey,
    lastSeenOnlineAt: now.toISOString(),
    offlineSince: ""
  };
}

function offlineDeliveryEntry(entry, now) {
  return {
    ...entry,
    offlineSince: String(entry.offlineSince || now.toISOString())
  };
}

function deliveredWithinDay(entry, now) {
  const deliveredAt = parseSessionTime(entry.deliveredAt);
  return Boolean(deliveredAt && now.getTime() - deliveredAt.getTime() < DELIVERED_SESSION_RETENTION_MS);
}

function changedLocation(entry = {}, player = {}) {
  const previous = String(entry.locationKey || "").trim();
  const current = String(player.locationKey || "").trim();
  // Adopt location information into legacy state without sending an
  // unexpected duplicate immediately after upgrading.
  return Boolean(previous && current && previous !== current);
}

function shouldRetainDeliveredSession(entry = {}, now = new Date()) {
  const lastObservedAt = parseSessionTime(entry.lastSeenOnlineAt) || parseSessionTime(entry.deliveredAt);
  if (!lastObservedAt) return true;
  return now.getTime() - lastObservedAt.getTime() < DELIVERED_SESSION_RETENTION_MS;
}

function normalizeBoolean(value, field) {
  if (value === true || value === false) return value;
  throw new Error(`${field} must be true or false`);
}

function normalizeDeliveryMode(value) {
  const mode = String(value || "login").trim().toLowerCase();
  if (mode !== "login" && mode !== "daily" && mode !== "map") throw new Error("deliveryMode must be login, daily, or map");
  return mode;
}

function normalizeMessage(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  return formatChatBodyMessage(raw);
}

function settingsPath(config) {
  return resolve(config.generatedDir || resolve(config.repoRoot, "runtime", "generated"), "message-of-the-day.json");
}

function statePath(config) {
  return resolve(config.generatedDir || resolve(config.repoRoot, "runtime", "generated"), "message-of-the-day-state.json");
}

function writeJson(path, value, mode) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  try {
    if (existsSync(path)) chmodSync(path, mode);
  } catch {
    // Best effort only. Some mounted filesystems do not support chmod.
  }
}
