// What the hosted bot service holds for this console's server, as one state that
// can be shown and logged as it is. Reads only: nothing changes here or there.
//
//   off              the control address is not configured; nothing is asked
//   not_connected    no hosted connection is recorded; nothing is asked
//   confirmed        the service has the server registered with this console, and
//                    the key that signed belongs to that registration
//   suspended        registered, but the bot was removed from the server
//   unregistered     the service ended the registration
//   register_again   the connection has no key that can be used, and the service
//                    could take a new one
//   older_service    the service, or the proxy in front of it, has no such read
//   unreachable      no answer; `reason` says how it failed
//   refused          answered, but not with a registration; `reason` says why
//
// "confirmed" does not say that the bot can reach this console. The service's
// keyMatches is about the control key and stays true after the adapter token has
// changed here, so only keys that went out with the current token are used.
import { createHostedControlClient } from "./hostedControlClient.js";
import { hostedControlKeyStatus, readHostedControlKeys } from "./hostedControlKey.js";
import { MANAGED_ENV_KEYS } from "./managedEnv.js";
import { createInFlightShare } from "../../inFlightShare.js";

const NO_ANSWER = new Set(["timeout", "unreachable", "service_error"]);
// A page waits for this. Each request gets one retry inside its budget.
const CLIENT_LIMITS = { attemptTimeoutMs: 5000, budgetMs: 10_000 };
// After this no further key is tried.
const OVERALL_MS = 15_000;

const connectedGuildId = () => process.env[MANAGED_ENV_KEYS.hostedBotConnectedGuildId] || "";
// The keys that went out with the token in force now.
export const usableKeys = (config) => readHostedControlKeys(config).filter(({ tokenCurrent }) => tokenCurrent);
// Changes with everything a read depends on: the server, the keys and the token.
const connectionMark = (config) => [connectedGuildId(), ...usableKeys(config).map(({ fingerprint }) => fingerprint)].join(" ");

const reads = createInFlightShare();

// The same read for callers that ask at the same time about the same connection:
// several tabs opened together, for example. `round` separates reads that must not
// share an answer.
export function shareHostedRegistrationRead(config, round = 0, options = {}) {
  return reads.share(`${config.mentatLinkConsolesBaseUrl} ${round} ${connectionMark(config)}`, () => readHostedRegistration(config, options));
}

// Returns { state, checkedAt?, reason?, keyState?, roleMappingHash?, registrationUpdatedAt?, takesRoles? }.
// takesRoles: the service can be sent a role mapping (hostedRoleSync.js).
export async function readHostedRegistration(config, { now = Date.now, client = {}, overallMs = OVERALL_MS } = {}) {
  const status = hostedControlKeyStatus(config);
  if (status === "off" || status === "not_connected") return { state: status };
  const checkedAt = new Date(now()).toISOString();
  const { answer, keyState, features, ...refusal } = await askHostedService(
    config, { feature: "registration.read", client, overallMs }, (service, connection) => service.readRegistration(connection)
  );
  if (!answer) return { ...refusal, checkedAt };
  if (answer.status === "active" && !answer.keyMatches) return { state: "refused", reason: "bad_response", checkedAt };
  return {
    state: answer.status === "active" ? "confirmed" : answer.status, checkedAt,
    keyState, roleMappingHash: answer.roleMappingHash, registrationUpdatedAt: answer.updatedAt, takesRoles: features.includes("roles.v2")
  };
}

// Makes one signed request about the connected server: `request` gets the control
// client and { guildId, key, consoleUrl, fingerprint }. Returns { answer, keyState, features }, or
// { state, reason? } with one of the states above. Call it only while a connection is
// recorded.
export async function askHostedService(config, { feature, client: limits = {}, overallMs = OVERALL_MS }, request) {
  try {
    const client = createHostedControlClient({ baseUrl: config.mentatLinkConsolesBaseUrl, ...CLIENT_LIMITS, ...limits });
    return await ask(config, client, { feature, overallMs }, request);
  } catch (error) {
    if (error.name !== "ControlRequestError") throw error;
    if (error.code === "unsupported") return { state: "older_service" };
    return { state: NO_ANSWER.has(error.code) ? "unreachable" : "refused", reason: error.code };
  }
}

// The connection or its token changed while the service was asked, so the answer
// is about something else.
const CHANGED = Object.freeze({ state: "refused", reason: "changed" });

async function ask(config, client, { feature, overallMs }, request) {
  const startedAt = performance.now();
  const guildId = connectedGuildId();
  const mark = connectionMark(config);
  // Asked first, also without a key: connecting again only helps with a service
  // that can take one.
  const { supported, available, features } = await client.capabilities();
  if (connectionMark(config) !== mark) return CHANGED;
  if (supported && !available) return { state: "refused", reason: "unavailable" };
  if (!features.includes(feature)) return { state: "older_service" };

  // After an answer that got lost the service may hold a pending key instead of
  // the active one, so a key that is not accepted is not the end.
  const keys = usableKeys(config);
  for (const [index, { key, consoleUrl, fingerprint, state: keyState }] of keys.entries()) {
    if (index > 0 && performance.now() - startedAt > overallMs) return { state: "unreachable", reason: "timeout" };
    let answer;
    try {
      answer = await request(client, { guildId, key, consoleUrl, fingerprint });
    } catch (error) {
      if (connectionMark(config) !== mark) return CHANGED;
      if (error.code === "unauthorized") continue;
      // The service says it works, but could not check this server: its stored key
      // or its database. When it lasts, the contract says to connect again.
      if (error.code === "unavailable") return { state: "refused", reason: "server_check_failed" };
      throw error;
    }
    if (connectionMark(config) !== mark) return CHANGED;
    return { answer, keyState, features };
  }
  return keys.length ? { state: "refused", reason: "unauthorized" } : { state: "register_again" };
}
