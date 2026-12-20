// What an actor may see of host-network diagnostics.
//
// `dune ports` prints the advertised IP, the host's private bind IP and the
// addresses every listener is bound to. Those internal addresses are for
// operators; a member only needs to know which ports and protocols the server
// uses and whether each one is listening. Below ADDRESS_VIEW_MIN_TIER (Owner) the
// output is rebuilt from an allowlist of two line shapes (port rows and
// listener results) rather than redacted line by line, so a line shape this
// file has not seen is dropped, never passed through.

import { hideAddresses, hideHostDetails, hideHostText, hideHostValue } from "../../hostScrub.js";
import { DISCORD_ROLE_TIERS } from "./policy.js";

export const ADDRESS_VIEW_MIN_TIER = "owner";
// Host paths, contact addresses and raw command text are the Owner's.
export const HOST_VIEW_MIN_TIER = "owner";

// The scrubbing rules (addresses, host names, URLs, contact addresses, secrets,
// paths) live in ../../hostScrub.js; these names are kept for the callers here.
export const stripAddresses = hideAddresses;
export const stripHostDetails = hideHostDetails;

// "Overmap game          7777/udp       advertised as ..." (third column dropped).
const PORT_ROW = /^([A-Za-z][A-Za-z0-9_ .-]{0,40}?)\s{2,}(\d{1,5}\/(?:udp|tcp))(?:\s|$)/;
// "OK   Survival_1 game listening on UDP 7778 at 10.0.0.5" (address dropped).
const LISTENER = /^(OK|FAIL)\s+([A-Za-z][A-Za-z0-9_ .-]{0,40}?) (is not listening|listening) on (UDP|TCP) (\d{1,5})(?:\s|$)/;

export function actorMaySeeAddresses(tier) {
  const rank = DISCORD_ROLE_TIERS.indexOf(tier);
  return rank >= 0 && rank >= DISCORD_ROLE_TIERS.indexOf(ADDRESS_VIEW_MIN_TIER);
}

export function actorMaySeeHostDetails(tier) {
  const rank = DISCORD_ROLE_TIERS.indexOf(tier);
  return rank >= 0 && rank >= DISCORD_ROLE_TIERS.indexOf(HOST_VIEW_MIN_TIER);
}

// Everything below the Owner tier loses addresses, host names and host details
// (secrets, contact addresses, paths, URLs) from free text; the Owner's text is
// untouched. Used by every route that returns raw command or log text.
export function scrubTextForTier(text, tier) {
  const value = String(text ?? "");
  return actorMaySeeAddresses(tier) && actorMaySeeHostDetails(tier) ? value : hideHostText(value);
}

export function scrubValueForTier(value, tier) {
  return actorMaySeeAddresses(tier) && actorMaySeeHostDetails(tier) ? value : hideHostValue(value);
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
  const view = operation === "ports"
    ? portsOutputForTier(output, tier)
    : (actorMaySeeAddresses(tier) ? String(output ?? "") : stripAddresses(output));
  return actorMaySeeHostDetails(tier) ? view : stripHostDetails(view);
}

// "OK   container dune-postgres" / "WAIT TCP 5432 postgres" / "FAIL UDP 7777 game"
const READINESS_ROW = /^(OK|WAIT|FAIL)\s+([A-Za-z0-9][A-Za-z0-9_ .()#-]{0,80}?)\s*$/;
// "Hagga_1   Current: always-on   Partitions: 1   Assigned: 1 Block: host-memory ..."
const MAP_ROW = /^([A-Za-z][A-Za-z0-9_-]{0,40})\s+Current:\s+([a-z-]{1,20})\s+Partitions:\s+(\d{1,4})\s+Assigned:\s+(\d{1,4})(\s+Block: host-memory)?(?:\s|$)/;

// The verdict line `dune ready` ends with ("READY: ...", "WARMING: ...", "NOT READY: ...").
const READINESS_VERDICT = /^(?:Overall: )?(READY|WARMING|NOT READY)(?::|\s*$)/;

const finish = (lines) => stripHostDetails(stripAddresses(lines.join("\n")));

// `dune ready` below Owner: the check rows (state and what was checked) and
// nothing else. Hint lines under a row, container log excerpts and any line
// shape not listed here are dropped, so new text cannot leak by default.
export function readinessOutputForTier(output, tier) {
  if (actorMaySeeHostDetails(tier)) return String(output ?? "");
  const rows = [];
  let verdict = "";
  for (const line of String(output ?? "").split(/\r?\n/)) {
    const row = READINESS_ROW.exec(line);
    if (row) { rows.push(`${row[1].padEnd(4)} ${row[2].trim()}`); continue; }
    const end = READINESS_VERDICT.exec(line);
    if (end) verdict = `Overall: ${end[1]}`;
  }
  if (verdict) rows.push("", verdict);
  return finish(rows.length ? rows : ["No readiness details to show."]);
}

// `dune maps list` below Owner: one row per map with its mode and partition
// counts; the host-memory figures on a blocked row are dropped.
export function mapStateLinesForTier(output, tier) {
  const text = String(output ?? "");
  if (actorMaySeeHostDetails(tier)) return text.split(/\r?\n/).filter(Boolean);
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const row = MAP_ROW.exec(line);
    if (row) rows.push(`${row[1]}  Current: ${row[2]}  Partitions: ${row[3]}  Assigned: ${row[4]}${row[5] ? "  Blocked: host memory" : ""}`);
  }
  return finish(rows).split(/\n/).filter(Boolean);
}
