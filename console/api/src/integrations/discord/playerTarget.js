// Whose data a player route reads.
//
// Default and only option for Player and Moderator: the caller's own linked
// character, resolved from the caller's Discord user id and never from a
// request field. Admin and above may instead name another player (character
// name or player id) with the optional `player` field; that lookup needs no
// link of the caller's own and is audited. A target sent by any other tier is
// refused before the player is looked up, so the answer reveals nothing about
// whether that player exists, and is never ignored and never served.

import { audit } from "../../audit.js";
import { resolvePlayerByControllerId, resolvePlayerByName } from "../../duneDb.js";
import { discordAuditEvent, discordBlockedAuditEvent } from "./audit.js";
import { requireLinkedPlayer } from "./linkProvider.js";
import { DISCORD_CAPABILITIES, discordActorCan, policyError } from "./policy.js";

const MAX_TARGET_LENGTH = 64;
const CONTROLLER_ID = /^\d{1,19}$/;

// A target is "named" unless the field is absent, null or blank. Anything
// else, including a non-string, counts as named so it cannot slip through as
// "no target".
export function targetWasNamed(target) {
  if (target === undefined || target === null) return false;
  if (typeof target === "string") return target.trim() !== "";
  return true;
}

export async function resolveSubjectPlayer({ db, config, req, actor, mapping, target, route }) {
  if (!targetWasNamed(target)) return requireLinkedPlayer(db, actor.userId);

  if (!discordActorCan(actor, mapping, DISCORD_CAPABILITIES.PLAYERS_LOOKUP)) {
    audit(config, req, "discord.player.lookup", discordBlockedAuditEvent({
      actor, action: "discord.player.lookup", capability: DISCORD_CAPABILITIES.PLAYERS_LOOKUP,
      reason: "tier_too_low", detail: { route }
    }));
    throw policyError("lookup_not_allowed", "Looking up another player needs the Admin role.", 403);
  }

  if (typeof target !== "string") throw policyError("invalid_request", "player must be a character name or a player id.");
  const wanted = target.trim();
  if (wanted.length > MAX_TARGET_LENGTH) throw policyError("invalid_request", "player is too long.");

  let matches = await resolvePlayerByName(db, wanted);
  if (matches.length === 0 && CONTROLLER_ID.test(wanted)) matches = await resolvePlayerByControllerId(db, wanted);
  if (matches.length === 0) throw policyError("player_not_found", "No player found with that character name or player id.", 404);
  if (matches.length > 1) {
    const list = matches.map((row) => `${row.character_name} (id ${row.player_controller_id})`).join(", ");
    throw policyError("player_ambiguous", `Several players match: ${list}. Use the player id.`, 409);
  }

  const subject = matches[0];
  // Audit before the data is read: if the entry cannot be written, nothing is served.
  audit(config, req, "discord.player.lookup", discordAuditEvent({
    actor, action: "discord.player.lookup", capability: DISCORD_CAPABILITIES.PLAYERS_LOOKUP,
    risk: "medium", targetType: "player", targetId: subject.player_controller_id,
    result: "allowed", detail: { route }
  }));
  return subject;
}
