// The role mapping at the hosted bot service. The bot decides with the service's own
// copy who may use a command, so Save Roles has to reach it. This module sends the
// whole mapping, and says how the two copies compare:
//
//   (nothing)        off, or no hosted connection
//   synced           the service holds the same roles; no request can still change that
//   pending          `reason` "sending": a request is under way; "unanswered": one got
//                    no answer and may still take effect. Checked again after
//                    recheckInSeconds
//   differs          the service holds other roles; `noRoles`: none are set here
//   unconfirmed      the service could not be asked; `reason` says why
//   conflict         the same role is in more than one tier; not stored there
//   failed           the last request was not sent, or the service did not confirm that it
//                    took the roles; `reason` says why. It may still hold the same ones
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
import { askHostedService, readHostedRegistration, shareHostedRegistrationRead, usableKeys } from "./hostedRegistration.js";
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
// With one key at most about 12 s. A caller such as Save Roles may also have to wait
// for the request before its own, so it is told "sending" after MAX_WAIT_MS.
const CLIENT_LIMITS = { attemptTimeoutMs: 5000, budgetMs: 6000 };
const MAX_WAIT_MS = 15_000;
// Reasons that can pass by themselves.
const PASSING = new Set(["timeout", "unreachable", "service_error", "rate_limited", "unavailable", "server_check_failed"]);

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
  now = Date.now, client = {}, overallMs, waitMs = MAX_WAIT_MS, setTimer = setTimeout, clearTimer = clearTimeout, onResult = () => {}
} = {}) {
  const limits = { ...CLIENT_LIMITS, now, ...client };
  const path = resolve(config.repoRoot, STATE_FILE);
  let queue = Promise.resolve();
  let waiting = null;   // a push that has not started: it will send what is saved then
  let busy = false;
  let round = 0;        // changes when a request to the service starts and ends
  let timer = null;
  let last = null;      // { guildId, hash, result, details, round } of the newest attempt or check that has a result
  // The open check: { guildId, key, until, nextAt, rechecks }. `key` is the fingerprint
  // of the control key that signed the request: once this console no longer has it, the
  // connection was ended or made anew and the check is void. Until `until` a request
  // without an answer may still be accepted; at `nextAt` this console looks again.
  let open = load();

  function load() {
    try {
      const saved = JSON.parse(readFileSync(path, "utf8"));
      const valid = saved?.version === FILE_VERSION && typeof saved.guildId === "string" && typeof saved.key === "string" && [saved.until, saved.nextAt, saved.rechecks].every(Number.isFinite);
      if (!valid) return null;
      return { guildId: saved.guildId, key: saved.key, until: saved.until, nextAt: saved.nextAt, rechecks: saved.rechecks };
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

  // A clock that was set back must not hold the check for longer than it can take.
  function checkClock() {
    const latest = now() + SENDING_MS + LATE_MS;
    if (open && (open.until > latest || open.nextAt > latest)) setOpen({ ...open, until: Math.min(open.until, latest), nextAt: Math.min(open.nextAt, latest) });
  }
  const sameConnection = ({ guildId, key }) => guildId === connectedGuildId() && usableKeys(config).some(({ fingerprint }) => fingerprint === key);
  function mayStillArrive() {
    checkClock();
    return open !== null && now() < open.until && sameConnection(open);
  }
  const sending = () => ({ state: "pending", reason: "sending", recheckInSeconds: SENDING_RECHECK_SECONDS });
  const pending = () => ({ state: "pending", reason: "unanswered", recheckInSeconds: Math.max(SENDING_RECHECK_SECONDS, Math.ceil((open.nextAt - now()) / 1000)) });

  function arm() {
    clearTimer(timer);
    timer = null;
    checkClock();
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
    let key = "";
    const { answer, keyState: control, state, reason } = await askHostedService(config, { feature: "roles.v2", client: limits, overallMs }, async (service, { fingerprint, ...connection }) => {
      // On file before it is sent: this console may stop before the answer comes.
      asked = true;
      key = fingerprint;
      const until = now() + SENDING_MS + LATE_MS;
      setOpen({ guildId, key, until, nextAt: until, rechecks: 0 });
      try {
        const stored = await service.replaceRoles({ ...connection, ...mapping });
        unanswered ||= stored.unanswered;
        return stored;
      } catch (error) {
        unanswered ||= error.outcomeUnknown === true;
        throw error;
      }
    });
    if (unanswered) setOpen({ guildId, key, until: now() + LATE_MS, nextAt: now() + LATE_MS, rechecks: 0 });
    else if (asked) setOpen(before);

    if (!answer) {
      if (unanswered && guildId === connectedGuildId()) return note(pending());
      if (state === "older_service" || state === "register_again") return note({ state, checkedAt });
      if (reason === "role_conflict") return note({ state: "conflict", checkedAt });
      // The connection changed meanwhile: the service may have taken them.
      if (reason === "changed") return note({ state: "unconfirmed", reason, recheckInSeconds: SENDING_RECHECK_SECONDS, checkedAt });
      return note({ state: "failed", reason, checkedAt });
    }
    if (answer.roleMappingHash !== hash) return note({ state: "failed", reason: "hash_mismatch", checkedAt }, { control });
    const unknownRoles = answer.items.filter((item) => item.result === "unknown_role").length;
    const details = { ...(unknownRoles ? { unknownRoles } : {}), ...(answer.cacheStale ? { rolesNotChecked: true } : {}) };
    last = { guildId, hash, details };
    return note(mayStillArrive() ? pending() : { ...syncedResult(guildId, hash, mapping), checkedAt }, { control, details });
  }

  async function recheck() {
    checkClock();
    if (!open || now() < open.nextAt) return undefined;
    const { guildId, key, rechecks } = open;
    if (!sameConnection(open) || rechecks >= MAX_RECHECKS) return setOpen(null);
    // Looks once more later, unless it has done so often enough.
    const later = () => setOpen(rechecks + 1 < MAX_RECHECKS ? { guildId, key, until: open?.until ?? now(), nextAt: now() + LATE_MS, rechecks: rechecks + 1 } : null);
    const read = await readHostedRegistration(config, { now, client: limits, overallMs });
    if (read.state === "off" || read.state === "not_connected") return setOpen(null);
    if (read.roleMappingHash && sameConnection({ guildId, key })) {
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
      else if (PASSING.has(sent.result.reason)) later();
      return report("recheck", sent);
    }
    if (PASSING.has(read.reason)) later();
    else setOpen(null);
    return report("recheck", { result: { state: "unconfirmed", reason: read.reason || read.state } });
  }

  // The state for the page, from a registration read.
  function compare(read) {
    if (read.state === "off" || read.state === "not_connected") return undefined;
    if (busy) return sending();
    const guildId = connectedGuildId();
    const mapping = savedMapping();
    const problem = mappingProblem(mapping, guildId);
    if (problem) return problem;
    if (mayStillArrive()) return pending();
    if (read.state === "older_service" || read.state === "register_again") return { state: read.state };
    if (!read.roleMappingHash) return { state: "unconfirmed", reason: read.reason || read.state };
    const hash = roleMappingHash(mapping);
    if (read.roleMappingHash === hash) return { ...syncedResult(guildId, hash, mapping), checkedAt: read.checkedAt };
    if (!read.takesRoles) return { state: "older_service" };
    return { state: "differs", ...(roleCount(mapping) ? {} : { noRoles: true }) };
  }

  // The answer, or "sending" when it takes too long. The work itself goes on.
  function withinWait(turn) {
    let limit;
    const waited = new Promise((done) => { limit = setTimeout(() => done(sending()), waitMs); });
    return Promise.race([turn, waited]).finally(() => clearTimeout(limit));
  }

  return {
    // Checks a request that was open when the console stopped.
    start: arm,

    // Sends the saved roles and returns the state, or { state } "off" or
    // "not_connected" when there is nothing to send to. Never rejects.
    push(trigger, req = null) {
      if (waiting) return withinWait(waiting);
      const turn = inTurn(async () => {
        waiting = null;
        const sent = await send();
        return sent.result.state === "off" || sent.result.state === "not_connected" ? sent.result : report(trigger, sent, req);
      });
      waiting = turn;
      return withinWait(turn);
    },

    // The registration read (hostedRegistration.js) with the state of the roles added
    // as roleSync. Sends nothing.
    async readRegistration() {
      const started = round;
      const { takesRoles, ...read } = await shareHostedRegistrationRead(config, started, { now, client: { now, ...client }, overallMs });
      // Roles were sent meanwhile, so the hash that was read may be the one before.
      const overtaken = !busy && last?.round >= started && last.guildId === connectedGuildId() && last.hash === roleMappingHash(savedMapping());
      const roleSync = overtaken ? (mayStillArrive() ? pending() : last.result) : compare({ ...read, takesRoles });
      return roleSync ? { ...read, roleSync } : read;
    }
  };
}
