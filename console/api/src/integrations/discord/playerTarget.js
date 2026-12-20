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
import { createAuditLimiter, discordAuditEvent, discordBlockedAuditEvent } from "./audit.js";
import { requireLinkedPlayer } from "./linkProvider.js";
import { DISCORD_CAPABILITIES, discordActorCan, policyError } from "./policy.js";

const MAX_TARGET_LENGTH = 64;

// Anyone below Admin can send a named target and anyone at Admin can send one
// that matches nothing, so those two refusals are audited per actor but bounded:
// a script cannot grow the audit log by repeating them. Rows over the bound are
// counted and reported on the actor's next row (see createAuditLimiter).
export const DENIED_LOOKUP_ROWS_PER_MINUTE = 5;
export const FAILED_LOOKUP_ROWS_PER_MINUTE = 10;
export const deniedLookupAuditLimiter = createAuditLimiter({ limit: DENIED_LOOKUP_ROWS_PER_MINUTE });
export const failedLookupAuditLimiter = createAuditLimiter({ limit: FAILED_LOOKUP_ROWS_PER_MINUTE });

function auditBlockedLookup(limiter, { config, req, actor, route, reason }) {
  const verdict = limiter.admit(String(actor?.userId || ""));
  if (!verdict.write) return;
  const detail = { route };
  if (verdict.suppressedBefore) detail.suppressedBefore = verdict.suppressedBefore;
  if (verdict.lastInWindow) detail.furtherRowsSuppressedThisMinute = true;
  audit(config, req, "discord.player.lookup", discordBlockedAuditEvent({
    actor, action: "discord.player.lookup", capability: DISCORD_CAPABILITIES.PLAYERS_LOOKUP, reason, detail
  }));
}

// A named target is refused for every tier that may not look others up, before
// anything is looked up. Used by routes that take no target at all.
export function refuseUnlessLookupTier({ config, req, actor, mapping, route }) {
  if (discordActorCan(actor, mapping, DISCORD_CAPABILITIES.PLAYERS_LOOKUP)) return;
  auditBlockedLookup(deniedLookupAuditLimiter, { config, req, actor, route, reason: "tier_too_low" });
  throw policyError("lookup_not_allowed", "Looking up another player needs the Admin role.", 403);
}

// Guild routes read the caller's own guild and have no target. A named target is
// never ignored: a tier that cannot look players up is refused exactly as on the
// player routes, and one that can is told to use the player route.
export function refuseNamedTargetOnGuildRoute({ config, req, actor, mapping, target, route }) {
  if (!targetWasNamed(target)) return;
  refuseUnlessLookupTier({ config, req, actor, mapping, route });
  throw policyError("target_not_supported", "This route reads your own guild and takes no player. Use players/storage or players/find with scope guild to look at another player's guild.", 400);
}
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

  refuseUnlessLookupTier({ config, req, actor, mapping, route });

  if (typeof target !== "string") throw policyError("invalid_request", "player must be a character name or a player id.");
  const wanted = target.trim();
  if (wanted.length > MAX_TARGET_LENGTH) throw policyError("invalid_request", "player is too long.");

  let matches = await resolvePlayerByName(db, wanted);
  if (matches.length === 0 && CONTROLLER_ID.test(wanted)) matches = await resolvePlayerByControllerId(db, wanted);
  // A failed lookup is audited like a successful one (bounded per actor), still
  // before any of the player's data is read.
  if (matches.length === 0) {
    auditBlockedLookup(failedLookupAuditLimiter, { config, req, actor, route, reason: "player_not_found" });
    throw policyError("player_not_found", "No player found with that character name or player id.", 404);
  }
  if (matches.length > 1) {
    auditBlockedLookup(failedLookupAuditLimiter, { config, req, actor, route, reason: "player_ambiguous" });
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
