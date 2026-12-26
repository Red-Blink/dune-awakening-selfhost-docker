import { randomInt } from "node:crypto";
import {
  getLinkedPlayer,
  discordPlayerLink,
  discordPlayerUnlink,
  resolvePlayerByName,
  createPendingLink,
  deletePendingLink,
  consumePendingLink
} from "../../duneDb.js";
import { audit } from "../../audit.js";
import { policyError } from "./policy.js";
import { defaultLinkThrottles } from "./linkThrottle.js";
import { publishCarePackageWhisper } from "../../rmq.js";
import { ensureCarePackageServerPersona } from "../../carePackage.js";

const CODE_LENGTH = 6;
const CODE_EXPIRY_MINUTES = 5;

function generateVerificationCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "ACP-";
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += chars[randomInt(0, chars.length)];
  }
  return code;
}

function expiresAtMinutes(minutes) {
  return new Date(Date.now() + minutes * 60 * 1000).toISOString();
}

// The answer to every link request that is not refused for the caller's own
// rate: the character was found and whispered, or it was not found, was
// ambiguous, was offline, had no identity, or was itself rate-limited. The text
// and fields are identical, so the reply cannot be used to learn which.
const LINK_ACCEPTED_REPLY = Object.freeze({
  ok: true,
  pending: true,
  expiresInSeconds: CODE_EXPIRY_MINUTES * 60,
  message: "If that character is online, a private verification code was sent to them in game. Use /dune player verify followed by that code within five minutes."
});

function linkAcceptedReply() {
  return { ...LINK_ACCEPTED_REPLY };
}

function minutesText(ms) {
  const minutes = Math.max(1, Math.ceil(ms / 60000));
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

export async function linkPlayerProvider(db, config, { discordUserId, characterName }, dependencies = {}) {
  if (!characterName || !String(characterName).trim()) {
    throw policyError("invalid_request", "characterName is required.");
  }

  const throttles = dependencies.throttles || defaultLinkThrottles;
  const trimmedName = String(characterName).trim();
  const nameKey = trimmedName.toLowerCase().slice(0, 128);

  // The caller's own rate. Every request counts, found or not, so it also bounds
  // how many names one user can try. This is the only refusal that is not uniform.
  const userTurn = throttles.user.take(String(discordUserId));
  if (!userTurn.allowed) {
    throw policyError("link_rate_limited", `Too many link requests. Try again in ${minutesText(userTurn.retryAfterMs)}.`, 429);
  }
  // Per-character limits, checked on the typed name before anything is looked
  // up. Keyed by requester and character, never by character alone, so one user
  // cannot use up another's turn (see linkThrottle.js).
  const nameCell = `${discordUserId}\u0000name:${nameKey}`;
  if (!throttles.pair.take(nameCell).allowed) return linkAcceptedReply();
  if (!throttles.burst.take(nameCell).allowed) return linkAcceptedReply();

  const matches = await resolvePlayerByName(db, trimmedName);
  if (matches.length !== 1) return linkAcceptedReply();
  const player = matches[0];
  if (player.online_status !== "Online" || !player.funcom_id) return linkAcceptedReply();

  // The same limits on the resolved character, so a different spelling of the
  // same name does not get around them.
  const idCell = `${discordUserId}\u0000id:${player.player_controller_id}`;
  if (!throttles.pair.take(idCell).allowed) return linkAcceptedReply();
  if (!throttles.burst.take(idCell).allowed) return linkAcceptedReply();

  let code = "";
  const expires = expiresAtMinutes(CODE_EXPIRY_MINUTES);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const candidate = generateVerificationCode();
    let created;
    try {
      created = await createPendingLink(db, discordUserId, player.player_controller_id, player.character_name, candidate, expires);
    } catch (error) {
      // Two requests from one user at once both insert; the pending link of the
      // other one stands. The answer is the same as for any other request.
      if (error?.code === "23505") return linkAcceptedReply();
      throw error;
    }
    if (created) {
      code = candidate;
      break;
    }
  }
  if (!code) return linkAcceptedReply();

  const publishWhisper = dependencies.publishWhisper || publishCarePackageWhisper;
  const ensurePersona = dependencies.ensurePersona || ensureCarePackageServerPersona;
  try {
    const persona = await ensurePersona(db);
    await publishWhisper(config, {
      recipientFuncomId: player.funcom_id,
      recipientCharacterName: player.character_name,
      senderFuncomId: persona.funcomId,
      senderHexFlsId: persona.hexFlsId,
      senderDisplayName: "Dune Docker Console",
      message: `Your Discord verification code is: ${code}. Use /dune player verify followed by this code to link your character.`
    });
  } catch (error) {
    await deletePendingLink(db, discordUserId, code);
    // The caller is not told: a delivery error would confirm the character exists
    // and is online. The failure is recorded for the operator instead.
    (dependencies.onDeliveryFailure || ((failure) => audit(config, null, "discord.player.link", failure)))({
      result: "delivery_failed", discordUserId: String(discordUserId), playerControllerId: String(player.player_controller_id)
    });
  }
  return linkAcceptedReply();
}

export async function verifyPlayerLinkProvider(db, { discordUserId, code }, dependencies = {}) {
  if (!code || !String(code).trim()) {
    throw policyError("invalid_request", "code is required.");
  }

  // Every check is counted before it is made, so checks in flight together
  // cannot get past the limit; a correct code is given back below. A user who
  // has used the limit up waits for the window to pass; the pending request is
  // left alone while they do.
  const throttles = dependencies.throttles || defaultLinkThrottles;
  const userKey = String(discordUserId);
  const turn = throttles.verify.take(userKey);
  if (!turn.allowed) {
    throw policyError("verify_rate_limited", `Too many wrong codes. Try again in ${minutesText(turn.retryAfterMs)}.`, 429);
  }

  let pending;
  try {
    pending = await consumePendingLink(db, discordUserId, String(code).trim().toUpperCase());
  } catch (error) {
    throttles.verify.refund(userKey);
    throw error;
  }

  if (!pending) {
    return { ok: false, error: "Invalid or expired verification code. Use /dune player link <character> to generate a new one." };
  }
  throttles.verify.refund(userKey);

  await discordPlayerLink(db, discordUserId, pending.player_controller_id);
  const linked = await getLinkedPlayer(db, discordUserId);

  return {
    ok: true,
    linked: true,
    characterName: linked.character_name,
    controllerId: pending.player_controller_id,
    pawnId: linked.player_pawn_id,
    message: `Successfully linked as ${linked.character_name}. Use /dune player inventory to view your inventory.`
  };
}

export async function unlinkProvider(db, { discordUserId }) {
  await discordPlayerUnlink(db, discordUserId);
  return { ok: true, message: "Unlinked." };
}

export async function whoamiProvider(db, { discordUserId }) {
  const linked = await getLinkedPlayer(db, discordUserId);
  if (!linked) {
    return { ok: true, linked: false, message: "Not linked. Use /dune player link <character-name>" };
  }
  return {
    ok: true,
    linked: true,
    characterName: linked.character_name,
    controllerId: linked.player_controller_id,
    pawnId: linked.player_pawn_id,
    onlineStatus: linked.online_status
  };
}

export async function requireLinkedPlayer(db, discordUserId) {
  const linked = await getLinkedPlayer(db, discordUserId);
  if (!linked) {
    throw policyError("not_linked", "Not linked to a game character. Use /dune player link <name> first.", 403);
  }
  return linked;
}
