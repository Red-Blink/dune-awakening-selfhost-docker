// Binds the adapter to the connected Discord server on a hosted connection.
//
// A hosted bot service serves many Discord servers and holds this console's
// adapter token, so the token alone does not say which server a request is for.
// On a hosted connection the actor's guildId must be the server the
// registration stored; a self-hosted adapter is never bound.

import { createHmac } from "node:crypto";
import { audit } from "../../audit.js";
import { createAuditLimiter } from "./audit.js";
import { MANAGED_ENV_KEYS } from "./managedEnv.js";
import { normalizeDiscordActor, policyError } from "./policy.js";

// One bound for the whole console, not per server: a caller could vary the id.
export const GUILD_MISMATCH_ROWS_PER_MINUTE = 10;
export const guildMismatchAuditLimiter = createAuditLimiter({ limit: GUILD_MISMATCH_ROWS_PER_MINUTE });

// The binding in force now, or null when the adapter is not bound:
//   token shared, server stored        bound to that server
//   token shared, no server            bound to nothing, so every server is refused:
//                                      an attempt is open, or was never confirmed
//   hosted, not shared, server stored  bound to it: versions before the shared marker
//                                      stored the server only
//   hosted, not shared, no server      null: this console has no record of giving the
//                                      token away. The choice is stored as soon as it is
//                                      picked, while the operator's own bot may be in use
//   not hosted, not shared             null: the operator's own bot
// The marker counts whatever the choice. Leaving the hosted bot clears it, but stores
// the choice first and replaces the token last; if that fails in between, the hosted
// service still holds a live token.
// Read it in the same tick as the token check. Replacing the token clears the
// marker and the server, so reading it later could let an old request through.
export function readHostedGuildBinding(env = process.env) {
  const guildId = String(env[MANAGED_ENV_KEYS.hostedBotConnectedGuildId] || "").trim();
  if (env[MANAGED_ENV_KEYS.hostedBotTokenShared] === "true") return { guildId };
  if (env[MANAGED_ENV_KEYS.deploymentChoice] === "hosted" && guildId) return { guildId };
  return null;
}

// Throws unless the actor belongs to the bound server. A missing actor or
// guildId throws the policy's own 400.
export function requireConnectedGuild({ config, req, binding, actorPayload, route, token }) {
  const actor = normalizeDiscordActor(actorPayload);
  if (binding.guildId && actor.guildId === binding.guildId) return;
  auditGuildMismatch({ config, req, route, token, reason: binding.guildId ? "other_guild" : "no_connected_guild" });
  throw policyError("guild_mismatch", "This console is not connected to the Discord server this request came from.", 403);
}

function auditGuildMismatch({ config, req, route, token, reason }) {
  const verdict = guildMismatchAuditLimiter.admit("console");
  if (!verdict.write) return;
  const detail = { ok: false, reason, route, fp: createHmac("sha256", token).update("fingerprint").digest("hex").slice(0, 12) };
  if (verdict.suppressedBefore) detail.suppressedBefore = verdict.suppressedBefore;
  if (verdict.lastInWindow) detail.furtherRowsSuppressedThisMinute = true;
  try {
    audit(config, req, "hosted-bot.adapter.guild-mismatch", detail);
  } catch (error) {
    // The request is refused either way.
    console.warn(`[discord] The audit row hosted-bot.adapter.guild-mismatch could not be written (${error.code || "write failed"}).`);
  }
}
