// Which adapter token the hosted bot service was given, and the Discord server that
// token is connected to.
//
// The shared marker, the hash and the connected server are written in .env, the token
// in its own file, so they cannot change in one step. The hash ties them together: once
// the token in force is another one, the marker and the server no longer count,
// whatever is still written there.
import { createHash } from "node:crypto";
import { MANAGED_ENV_KEYS } from "./managedEnv.js";

// Not reversible for a token this console minted (256 random bits).
export const tokenHash = (token) => createHash("sha256").update(`hosted-bot-control\n${token}`).digest("hex");

// shared   the token in force was given to the service. Versions before the hash
//          stored the marker alone; it then counts for whatever token is in force
// guildId  the connected server, or ""
export function readHostedConnection(token, env = process.env) {
  const marked = env[MANAGED_ENV_KEYS.hostedBotTokenShared] === "true";
  const sharedHash = env[MANAGED_ENV_KEYS.hostedBotTokenSharedHash] || "";
  if (marked && sharedHash && sharedHash !== tokenHash(token)) return { shared: false, guildId: "", guildName: "" };
  return {
    shared: marked,
    guildId: String(env[MANAGED_ENV_KEYS.hostedBotConnectedGuildId] || "").trim(),
    guildName: env[MANAGED_ENV_KEYS.hostedBotConnectedGuildName] || ""
  };
}
