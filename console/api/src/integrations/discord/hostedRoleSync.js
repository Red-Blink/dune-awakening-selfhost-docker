// The role mapping at the hosted bot service. The bot decides with the service's own
// copy who may use a command, so Save Roles has to reach it. This module sends the
// whole mapping, and says how the two copies compare:
//
//   (nothing)        off, or no hosted connection
//   synced           the service holds the same roles; no request can still change that
//   pending          `reason` "sending": a request is under way; "unanswered": one got
//                    no answer and may still take effect. Checked again after
//                    recheckInSeconds
//   differs          the service holds other roles
//   unconfirmed      the service could not be asked; `reason` says why
//   conflict         the same role is in more than one tier; not stored there
//   failed           the last request was not sent or not accepted; `reason` says why
//   older_service    the service takes no roles from a console
//   register_again   the connection has no key that can be used
//
// "synced" is about the roles only, not about whether the bot can reach this console.
//
// The service has no order between requests: the last one handled wins. So one is sent
// at a time, and after one without an answer nothing is called synced until it can no
// longer be accepted. Then the service's hash is read and, if it differs, the mapping
// is sent again. That open check is on file, so it survives a restart.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { discordRoleMappingFromEnv } from "./adapter.js";
import { roleMappingHash } from "./hostedControlClient.js";
import { hostedControlKeyStatus } from "./hostedControlKey.js";
import { askHostedService, readHostedRegistration, shareHostedRegistrationRead } from "./hostedRegistration.js";
import { MANAGED_ENV_KEYS } from "./managedEnv.js";

const STATE_FILE = "runtime/generated/discord-hosted-bot-role-sync.json";
const FILE_VERSION = 1;
// From the contract: a request is accepted for 120 s after its time, and the two
// clocks may be 120 s apart.
const LATE_MS = 240_000;
// Longer than all tries of one mapping take.
const SENDING_MS = 45_000;
const SENDING_RECHECK_SECONDS = 5;
// Checks by the console itself. After that the owner can send the roles again.
const MAX_RECHECKS = 5;
const MIN_TIMER_MS = 1_000;
// Save Roles waits for this: at most about 12 s with one key.
const CLIENT_LIMITS = { attemptTimeoutMs: 5000, budgetMs: 6000 };
// Refusals that can pass by themselves.
const PASSING = new Set(["rate_limited", "unavailable", "server_check_failed"]);

const ROLE_ID = /^\d{17,20}$/;
const MAX_ROLES_PER_TIER = 250;

const connectedGuildId = () => process.env[MANAGED_ENV_KEYS.hostedBotConnectedGuildId] || "";

// Without DISCORD_OWNER_ROLE_IDS: the service has no such tier for a console.
function savedMapping() {
  const { playerRoleIds, moderatorRoleIds, adminRoleIds } = discordRoleMappingFromEnv();
  return { playerRoleIds: [...new Set(playerRoleIds)], moderatorRoleIds: [...new Set(moderatorRoleIds)], adminRoleIds: [...new Set(adminRoleIds)] };
}

const roleCount = (mapping) => Object.values(mapping).flat().length;

// True when at least one role is set, so that connecting has something to send.
export function hostedRolesAreSet() {
  return roleCount(savedMapping()) > 0;
}

// What the service would refuse, or null. A server's own id is its @everyone role.
function mappingProblem(mapping, guildId) {
  const lists = Object.values(mapping);
  if (lists.flat().some((id) => !ROLE_ID.test(id))) return { state: "failed", reason: "invalid_role_id" };
  if (lists.some((ids) => ids.length > MAX_ROLES_PER_TIER)) return { state: "failed", reason: "too_many_roles" };
  if (mapping.moderatorRoleIds.includes(guildId) || mapping.adminRoleIds.includes(guildId)) return { state: "failed", reason: "everyone_role" };
  if (new Set(lists.flat()).size !== lists.flat().length) return { state: "conflict" };
  return null;
}

// onResult gets { trigger, result, control, req } after each attempt and each check.
export function createHostedRoleSync(config, {
  now = Date.now, client = {}, overallMs, setTimer = setTimeout, clearTimer = clearTimeout, onResult = () => {}
} = {}) {
  const limits = { ...CLIENT_LIMITS, now, ...client };
  const path = resolve(config.repoRoot, STATE_FILE);
  let queue = Promise.resolve();
  let waiting = null;   // a push that has not started: it will send what is saved then
  let busy = false;
  let round = 0;        // changes when a request to the service starts and ends
  let timer = null;
  let last = null;      // { guildId, hash, result, details, round } of the newest attempt or check that has a result
  // The open check: { guildId, until, nextAt, rechecks }. Until `until` a request
  // without an answer may still be accepted; at `nextAt` this console looks again.
  let open = load();

  function load() {
    try {
      const saved = JSON.parse(readFileSync(path, "utf8"));
      const valid = saved?.version === FILE_VERSION && typeof saved.guildId === "string" && [saved.until, saved.nextAt, saved.rechecks].every(Number.isFinite);
      if (!valid) return null;
      // A clock that was set back must not hold the check for longer than it can take.
      const latest = now() + SENDING_MS + LATE_MS;
      return { guildId: saved.guildId, until: Math.min(saved.until, latest), nextAt: Math.min(saved.nextAt, latest), rechecks: saved.rechecks };
    } catch (error) {
      if (error.code !== "ENOENT") console.warn(`[discord] WARNING: ${STATE_FILE} could not be read (${error.code || "invalid content"}).`);
      return null;
    }
  }

  function setOpen(value) {
    open = value;
    const staged = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      if (!open) return rmSync(path, { force: true });
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(staged, `${JSON.stringify({ version: FILE_VERSION, ...open })}\n`, { mode: 0o600, flag: "wx" });
      renameSync(staged, path);
    } catch (error) {
      // The running console still knows it; only a restart would forget it.
      console.warn(`[discord] WARNING: ${STATE_FILE} could not be written (${error.code || "write failed"}).`);
      rmSync(staged, { force: true });
    }
    return undefined;
  }

  const mayStillArrive = () => open !== null && open.guildId === connectedGuildId() && now() < open.until;
  const pending = () => ({ state: "pending", reason: "unanswered", recheckInSeconds: Math.max(SENDING_RECHECK_SECONDS, Math.ceil((open.nextAt - now()) / 1000)) });

  function arm() {
    clearTimer(timer);
    timer = null;
    if (!open) return;
    timer = setTimer(() => inTurn(recheck), Math.max(open.nextAt - now(), MIN_TIMER_MS));
    timer.unref?.();
  }

  // One at a time. Never rejects.
  function inTurn(work) {
    const turn = queue.then(async () => {
      busy = true;
      round += 1;
      try {
        return await work();
      } catch (error) {
        console.warn(`[discord] WARNING: the roles could not be compared with the hosted bot service (${error.code || "internal error"}).`);
        return { state: "failed", reason: "internal" };
      } finally {
        busy = false;
        round += 1;
        arm();
      }
    });
    queue = turn;
    return turn;
  }

  function report(trigger, { result, control }, req) {
    try {
      onResult({ trigger, result, control, req });
    } catch (error) {
      console.warn(`[discord] The result of sending the roles could not be recorded (${error.code || "write failed"}).`);
    }
    return result;
  }

  function syncedResult(guildId, hash, mapping) {
    const details = last?.guildId === guildId && last.hash === hash ? last.details : {};
    return { state: "synced", ...(roleCount(mapping) ? {} : { noRoles: true }), ...details };
  }

  // Sends what is saved now. Returns { result, control }.
  async function send() {
    const status = hostedControlKeyStatus(config);
    if (status === "off" || status === "not_connected") return { result: { state: status } };
    const guildId = connectedGuildId();
    const mapping = savedMapping();
    const hash = roleMappingHash(mapping);
    const note = (result, { control, details = {} } = {}) => {
      last = { guildId, hash, result, details, round };
      return { result, control };
    };
    const problem = mappingProblem(mapping, guildId);
    if (problem) return note(problem);

    const checkedAt = new Date(now()).toISOString();
    const before = mayStillArrive() ? open : null;
    let asked = false;
    let unanswered = false;
    const { answer, keyState: control, state, reason } = await askHostedService(config, { feature: "roles.v2", client: limits, overallMs }, async (service, connection) => {
      // On file before it is sent: this console may stop before the answer comes.
      asked = true;
      const until = now() + SENDING_MS + LATE_MS;
      setOpen({ guildId, until, nextAt: until, rechecks: 0 });
      try {
        const stored = await service.replaceRoles({ ...connection, ...mapping });
        unanswered ||= stored.unanswered;
        return stored;
      } catch (error) {
        unanswered ||= error.outcomeUnknown === true;
        throw error;
      }
    });
    if (unanswered) setOpen({ guildId, until: now() + LATE_MS, nextAt: now() + LATE_MS, rechecks: 0 });
    else if (asked) setOpen(before);

    if (!answer) {
      if (unanswered && guildId === connectedGuildId()) return note(pending());
      if (state === "older_service" || state === "register_again") return note({ state, checkedAt });
      if (reason === "role_conflict") return note({ state: "conflict", checkedAt });
      return note({ state: "failed", reason, checkedAt });
    }
    if (answer.roleMappingHash !== hash) return note({ state: "failed", reason: "hash_mismatch", checkedAt }, { control });
    const unknownRoles = answer.items.filter((item) => item.result === "unknown_role").length;
    const details = { ...(unknownRoles ? { unknownRoles } : {}), ...(answer.cacheStale ? { rolesNotChecked: true } : {}) };
    last = { guildId, hash, details };
    return note(mayStillArrive() ? pending() : { ...syncedResult(guildId, hash, mapping), checkedAt }, { control, details });
  }

  async function recheck() {
    if (!open || now() < open.nextAt) return undefined;
    const { guildId, rechecks } = open;
    if (guildId !== connectedGuildId() || rechecks >= MAX_RECHECKS) return setOpen(null);
    const read = await readHostedRegistration(config, { now, client: limits, overallMs });
    if (read.roleMappingHash && guildId === connectedGuildId()) {
      const mapping = savedMapping();
      const hash = roleMappingHash(mapping);
      setOpen(null);
      if (read.roleMappingHash === hash) {
        const result = { ...syncedResult(guildId, hash, mapping), checkedAt: read.checkedAt };
        last = { guildId, hash, result, details: last?.hash === hash ? last.details : {}, round };
        return report("recheck", { result, control: read.keyState });
      }
      const sent = await send();
      if (open) setOpen({ ...open, rechecks: rechecks + 1 });
      return report("recheck", sent);
    }
    const passing = read.state === "unreachable" || PASSING.has(read.reason);
    setOpen(passing && rechecks + 1 < MAX_RECHECKS ? { ...open, nextAt: now() + LATE_MS, rechecks: rechecks + 1 } : null);
    return report("recheck", { result: { state: "unconfirmed", reason: read.reason || read.state } });
  }

  // The state for the page, from a registration read.
  function compare(read) {
    if (read.state === "off" || read.state === "not_connected") return undefined;
    if (busy) return { state: "pending", reason: "sending", recheckInSeconds: SENDING_RECHECK_SECONDS };
    const guildId = connectedGuildId();
    const mapping = savedMapping();
    const problem = mappingProblem(mapping, guildId);
    if (problem) return problem;
    if (mayStillArrive()) return pending();
    if (read.state === "older_service" || read.state === "register_again") return { state: read.state };
    if (!read.roleMappingHash) return { state: "unconfirmed", reason: read.reason || read.state };
    const hash = roleMappingHash(mapping);
    if (read.roleMappingHash === hash) return { ...syncedResult(guildId, hash, mapping), checkedAt: read.checkedAt };
    return { state: read.takesRoles ? "differs" : "older_service" };
  }

  return {
    // Checks a request that was open when the console stopped.
    start: arm,

    // Sends the saved roles and returns the state, or { state } "off" or
    // "not_connected" when there is nothing to send to. Never rejects.
    push(trigger, req = null) {
      if (waiting) return waiting;
      const turn = inTurn(async () => {
        waiting = null;
        const sent = await send();
        return sent.result.state === "off" || sent.result.state === "not_connected" ? sent.result : report(trigger, sent, req);
      });
      waiting = turn;
      return turn;
    },

    // The registration read (hostedRegistration.js) with the state of the roles added
    // as roleSync. Sends nothing.
    async readRegistration() {
      const started = round;
      const { takesRoles, ...read } = await shareHostedRegistrationRead(config, started, { now, client: { now, ...client }, overallMs });
      // Roles were sent meanwhile, so the hash that was read may be the one before.
      const overtaken = !busy && last?.round > started && last.guildId === connectedGuildId();
      const roleSync = overtaken ? (mayStillArrive() ? pending() : last.result) : compare({ ...read, takesRoles });
      return roleSync ? { ...read, roleSync } : read;
    }
  };
}
