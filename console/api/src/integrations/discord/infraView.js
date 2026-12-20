// What an actor may see of host-network diagnostics.
//
// `dune ports` prints the advertised IP, the host's private bind IP and the
// addresses every listener is bound to. Those internal addresses are for
// operators; a member only needs to know which ports and protocols the server
// uses and whether each one is listening. Below ADDRESS_VIEW_MIN_TIER (Owner) the
// output is rebuilt from an allowlist of two line shapes (port rows and
// listener results) rather than redacted line by line, so a line shape this
// file has not seen is dropped, never passed through.

import { isIPv6 } from "node:net";
import { DISCORD_ROLE_TIERS } from "./policy.js";

export const ADDRESS_VIEW_MIN_TIER = "owner";

const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;
// A run of hex digits and colons is only hidden when it really is an IPv6
// address, so a clock time (10:20:30) or "host:port" is left alone.
const COLON_TOKEN = /(?<![0-9a-z:.])[0-9a-f:]*:[0-9a-f:]*(?![0-9a-z:.])/gi;
// "Overmap game          7777/udp       advertised as ..." (third column dropped).
const PORT_ROW = /^([A-Za-z][A-Za-z0-9_ .-]{0,40}?)\s{2,}(\d{1,5}\/(?:udp|tcp))(?:\s|$)/;
// "OK   Survival_1 game listening on UDP 7778 at 10.0.0.5" (address dropped).
const LISTENER = /^(OK|FAIL)\s+([A-Za-z][A-Za-z0-9_ .-]{0,40}?) (is not listening|listening) on (UDP|TCP) (\d{1,5})(?:\s|$)/;

export function actorMaySeeAddresses(tier) {
  const rank = DISCORD_ROLE_TIERS.indexOf(tier);
  return rank >= 0 && rank >= DISCORD_ROLE_TIERS.indexOf(ADDRESS_VIEW_MIN_TIER);
}

export function stripAddresses(text) {
  return String(text ?? "")
    .replace(COLON_TOKEN, (token) => (isIPv6(token) ? "<hidden>" : token))
    .replace(IPV4, "<hidden>");
}

export function portsOutputForTier(output, tier) {
  if (actorMaySeeAddresses(tier)) return String(output ?? "");
  const rows = [];
  const listeners = [];
  for (const line of String(output ?? "").split(/\r?\n/)) {
    const row = PORT_ROW.exec(line);
    if (row) { rows.push(`${row[1].trim()}  ${row[2]}`); continue; }
    const listener = LISTENER.exec(line);
    if (listener) listeners.push(`${listener[1]}  ${listener[2].trim()} ${listener[3]} on ${listener[4]} ${listener[5]}`);
  }
  const lines = ["Ports (server addresses are shown to the owner only)"];
  if (rows.length) lines.push("", "Endpoints:", ...rows);
  if (listeners.length) lines.push("", "Listeners:", ...listeners);
  // Belt and braces: nothing above should hold an address, but if a label ever
  // did, it must not reach a member.
  return stripAddresses(lines.join("\n"));
}

// `servers` and `db` are not port listings, so they are not rebuilt; any
// address in them is hidden below the address tier.
export function infraOutputForTier(operation, output, tier) {
  if (operation === "ports") return portsOutputForTier(output, tier);
  return actorMaySeeAddresses(tier) ? String(output ?? "") : stripAddresses(output);
}
