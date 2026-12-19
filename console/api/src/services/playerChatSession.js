import { isValidHexFlsId, isValidWhisperIdentity } from "../rmq.js";

// Map transfers can briefly remove players from the online roster and change
// their login timestamps. Treat short gaps as part of the same session.
export const CHAT_SESSION_CONTINUATION_GRACE_MS = 5 * 60_000;

export function normalizeChatPlayer(player = {}) {
  const rawFlsId = String(player.fls_id || player.flsId || player.recipientFlsId || "").trim();
  const rawFuncomId = String(player.funcom_id || player.funcomId || player.recipientFuncomId || "").trim();
  const flsId = isValidHexFlsId(rawFlsId) ? rawFlsId : "";
  const funcomId = isValidWhisperIdentity(rawFuncomId) ? rawFuncomId : "";
  const characterName = String(player.character_name || player.characterName || player.recipientCharacterName || "").trim();
  const key = String(flsId || funcomId || player.action_player_id || player.actor_id || player.player_pawn_id || "").trim();
  const sessionKey = String(player.login_session || player.loginSession || player.last_login_time || player.lastLoginTime || "").trim();
  const map = String(player.partition_map || player.partitionMap || player.map || "").trim();
  const partitionId = String(player.partition_id ?? player.partitionId ?? "").trim();
  const locationKey = map || partitionId ? `${map}:${partitionId}` : "";
  const onlineStatus = String(player.online_status || player.onlineStatus || "").trim().toLowerCase();
  return { key, flsId, funcomId, characterName, online: onlineStatus === "online", sessionKey, locationKey, queue: flsId ? `${flsId}_queue` : "" };
}

export function onlineChatPlayers(players = []) {
  const unique = new Map();
  for (const player of players.map(normalizeChatPlayer).filter((entry) => entry.key && entry.funcomId && entry.characterName && entry.online)) {
    const current = unique.get(player.key);
    if (!current || sessionTime(player.sessionKey) >= sessionTime(current.sessionKey)) unique.set(player.key, player);
  }
  return [...unique.values()];
}

export function isChatSessionMature(player = {}, now = new Date()) {
  const startedAt = parseChatSessionTime(player.sessionKey);
  // The timestamp can advance before the character and chat UI finish loading.
  return !startedAt || now.getTime() - startedAt.getTime() >= 30_000;
}

export function parseChatSessionTime(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const withDateSeparator = raw.includes(" ") && !raw.includes("T") ? raw.replace(" ", "T") : raw;
  const millis = Date.parse(withDateSeparator.replace(/([+-]\d{2})$/, "$1:00"));
  return Number.isFinite(millis) ? new Date(millis) : null;
}

function sessionTime(value) {
  return parseChatSessionTime(value)?.getTime() ?? 0;
}
