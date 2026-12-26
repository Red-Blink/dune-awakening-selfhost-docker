// Binds the adapter to the connected Discord server on a hosted connection.
//
// A hosted bot service serves many Discord servers and holds this console's
// adapter token, so the token alone does not say which server a request is for.
// On a hosted connection the actor's guildId must be the server the
// registration stored; a self-hosted adapter is never bound.

import { createHmac } from "node:crypto";
import { audit } from "../../audit.js";
import { createAuditLimiter } from "./audit.js";
import { readHostedConnection } from "./hostedConnection.js";
import { MANAGED_ENV_KEYS, savedDiscordSettingsUnreadable } from "./managedEnv.js";
import { normalizeDiscordActor, policyError } from "./policy.js";

// One bound for the whole console, not per server: a caller could vary the id.
export const GUILD_MISMATCH_ROWS_PER_MINUTE = 10;
export const guildMismatchAuditLimiter = createAuditLimiter({ limit: GUILD_MISMATCH_ROWS_PER_MINUTE });

// The binding of a request made with `token`, or null when the adapter is not bound:
//   a server is connected, hosted chosen   bound to it
//   a server is connected, token shared    bound to it, whatever the choice
//   no server, token shared                bound to nothing: an attempt is open, or was
//                                          never confirmed
//   no server, hosted chosen               bound to nothing. A token entered by hand at
//                                          the service looks the same from here
//   not hosted, not shared                 null: the operator's own bot
// "Shared" and "connected" count only for the token they were recorded with
// (hostedConnection.js).
// Read it in the same tick as the token check. Replacing the token ends both, so
// reading it later could let an old request through.
export function readHostedGuildBinding(token, env = process.env) {
  const { shared, guildId } = readHostedConnection(token, env);
  return shared || env[MANAGED_ENV_KEYS.deploymentChoice] === "hosted" ? { guildId } : null;
}

// Throws when the adapter may not answer anybody, before a route does anything. That
// includes the routes without an actor: health, version and the catalog.
export function requireOpenAdapter({ config, req, binding, route, token }) {
  if (savedDiscordSettingsUnreadable()) throw policyError("settings_unreadable", "This console could not read its saved settings, so its Discord adapter is closed.", 503);
  if (binding && !binding.guildId) refuse({ config, req, route, token, reason: "no_connected_guild" });
}

// Throws unless the actor belongs to the bound server. A missing actor or
// guildId throws the policy's own 400.
export function requireConnectedGuild({ config, req, binding, actorPayload, route, token }) {
  const actor = normalizeDiscordActor(actorPayload);
  if (actor.guildId === binding.guildId) return;
  refuse({ config, req, route, token, reason: "other_guild" });
}

function refuse({ config, req, route, token, reason }) {
  auditGuildMismatch({ config, req, route, token, reason });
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
