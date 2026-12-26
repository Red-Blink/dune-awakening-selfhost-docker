// Ends a hosted connection on both sides (#1773), and the registration that a
// connection attempt may have left behind (#1770).
//
// The order is: ask the service, then change this console. The service's answer never
// stops the local change. What it did not confirm stays on file (hostedRemovals.js) and
// is tried again, also after a restart, until it is confirmed, the server is connected
// again, the owner stops it, or the time is up.
//
// "removed" needs two things: the unregister was answered with every part removed, and
// a registration read signed with the same key then says "unregistered".
import { fetchJsonWithTimeoutAndRetry } from "../../services/httpWithRetry.js";
import { beginHostedRemoval, disableDiscordBotAdapter, keepKeysOfConnection, noteOtherInvites, regenerateDiscordBotToken, setDeploymentChoice } from "./adapterSettings.js";
import { createHostedControlClient, hostedControlConfigured, newIdempotencyKey } from "./hostedControlClient.js";
import { connectedGuildId } from "./hostedControlKey.js";
import { MANAGED_ENV_KEYS, savedDiscordSettingsUnreadable } from "./managedEnv.js";
import { ATTEMPT_WINDOW_MS, FIRST_RETRY_MS, isOpen, readRemovals, removalView, REMOVAL_RETRY_WINDOW_MS, updateRemoval } from "./hostedRemovals.js";

const MINUTE_MS = 60 * 1000;
const RETRY_MS = [FIRST_RETRY_MS, 5 * MINUTE_MS, 30 * MINUTE_MS, 120 * MINUTE_MS];
const LAST_RETRY_MS = 360 * MINUTE_MS;
const ATTEMPT_RETRY_MS = 5 * MINUTE_MS;
// The service says for 5 minutes what became of an invite, and then no longer knows it.
// Asked this often, one request may fail without a confirmation being missed.
export const INVITE_POLL_MS = 2 * MINUTE_MS;
const INVITE_REMEMBERED_MS = 5 * MINUTE_MS;
// Before a removal expires. The clock alone could be wrong.
const MIN_TRIES = 8;
const MIN_TIMER_MS = 1000;
// The owner waits for this. The bot may take 5 s to leave.
const CLIENT_LIMITS = { attemptTimeoutMs: 10_000, budgetMs: 21_000 };
// After this no further key is tried.
const OVERALL_MS = 30_000;

const REASONS = { disable: "console_disable", self_hosted: "switch_self_hosted", rotate: "token_rotation" };
// No usable answer, or one that says to try later. Everything else is a refusal.
const PASSING = new Set(["timeout", "unreachable", "service_error", "unavailable", "rate_limited", "unregister_in_progress"]);
const GONE = new Set(["revoked", "already_absent"]);
const BOT_RESULTS = new Set(["left", "already_absent", "failed", "kept"]);
// The invite is over and nobody can confirm it any more.
const INVITE_ENDED = new Set(["denied", "owner_changed", "timed_out", "failed", "expired"]);
// The owner has 15 minutes. The console learns of the invite a little after they begin.
const INVITE_OPEN_MS = 14 * MINUTE_MS;
// The service replaces an invite a moment before the console hears of the newer one.
const REPLACED_WITHIN_MS = 30_000;
// What the service says about an invite, and what is known about it
// (renamePendingControlKey): "confirmed", "pending", "ended", "gone", or "unknown".
//
// The service also forgets invites when it restarts, and then does not know one that the
// owner has confirmed. So "not found" soon after "pending" is the end only when the time was
// up or a newer invite may have replaced it. Otherwise it is "gone": ask again. Later than
// that it is "unknown": the owner may have confirmed it without this console hearing of it.
// An invite that had gone before the newer one was not replaced by it. A confirmation in its last minutes that a
// restart wiped out cannot be told from one that ran out: that counts as the end.
export function inviteOutcome(status, { heardAt = 0, openedAt = 0, newerAt, goneAt }, now) {
  if (INVITE_ENDED.has(status)) return "ended";
  if (status !== "not_found") return status === "confirmed" ? "confirmed" : "pending";
  if (Math.abs(now - heardAt) >= INVITE_REMEMBERED_MS) return "unknown";
  // Without openedAt (an older version's entry) its time is not known to be up.
  const timeUp = openedAt > 0 && (goneAt || now) - openedAt >= INVITE_OPEN_MS;
  const replaced = newerAt >= heardAt && !(newerAt - goneAt > REPLACED_WITHIN_MS);
  return replaced || timeUp ? "ended" : "gone";
}

// The local change for each trigger, also used to finish one that was interrupted.
const LOCAL = {
  disable: (config) => disableDiscordBotAdapter(config),
  self_hosted: (config) => setDeploymentChoice(config, "self-hosted"),
  rotate: (config) => regenerateDiscordBotToken(config)
};

const GUILD_ID = /^\d{17,20}$/;
const recordedGuildId = () => process.env[MANAGED_ENV_KEYS.hostedBotConnectedGuildId] || "";

// onResult gets { source, trigger, outcome, req } for each try. connecting() says whether a
// server is just being connected: it may be the one that a removal is about, and until the
// owner has confirmed, the service still takes the old key. So nothing is removed then.
export function createHostedUnregister(config, { now = Date.now, client: limits = {}, setTimer = setTimeout, clearTimer = clearTimeout, onResult = () => {}, connecting = () => false } = {}) {
  let ending = 0;                       // changes under way or waiting
  let endings = Promise.resolve();
  let asking = false;                   // a try is asking the service to remove a server
  let sweep = null;                     // the background tries under way
  let timer = null;
  let notBefore = 0;                    // while the file cannot be written

  const client = () => createHostedControlClient({ baseUrl: config.mentatLinkConsolesBaseUrl, ...CLIENT_LIMITS, now, ...limits });

  function report(source, { trigger }, outcome, req = null) {
    try {
      onResult({ source, trigger, outcome, req });
    } catch (error) {
      console.warn(`[discord] The result of removing a server from the hosted bot service could not be recorded (${error.code || "write failed"}).`);
    }
  }

  // ---- One try ----

  const unconfirmed = ({ code, retryAfterSeconds }) => ({ state: PASSING.has(code) ? "pending" : "failed", reason: code, ...(retryAfterSeconds ? { retryAfterSeconds } : {}) });

  async function askWith(service, removal, { key, consoleUrl }) {
    const request = { guildId: removal.guildId, key, consoleUrl, reason: REASONS[removal.trigger] || REASONS.disable, leaveGuild: true, idempotencyKey: removal.idempotencyKey };
    const { items } = await service.unregister(request);
    const results = new Map(items.map(({ item, result }) => [item, result]));
    const bot = results.get("bot_membership");
    if (!results.has("registration") || !results.has("adapter_token") || !BOT_RESULTS.has(bot)) return { state: "failed", reason: "bad_response" };
    if (items.some(({ item, result }) => item !== "bot_membership" && result !== "skipped" && !GONE.has(result))) return { state: "failed", reason: "not_all_removed" };
    try {
      const { status } = await service.readRegistration({ guildId: removal.guildId, key, consoleUrl });
      return status === "unregistered" ? { state: "removed", bot } : { state: "failed", reason: "still_registered" };
    } catch (error) {
      if (error.name !== "ControlRequestError") throw error;
      return { state: "pending", reason: "not_verified" };
    }
  }

  // Returns the outcome: { state, reason?, bot?, retryAfterSeconds?, idempotencyKey? }.
  async function ask(removal) {
    if (!hostedControlConfigured(config)) return { state: "pending", reason: "not_configured" };
    const startedAt = performance.now();
    const service = client();
    let current = removal;
    // After an answer that got lost the service may hold any of the keys, so one that
    // is not accepted is not the end.
    for (const [index, key] of removal.keys.entries()) {
      if (index > 0 && performance.now() - startedAt > OVERALL_MS) return { state: "pending", reason: "timeout" };
      for (let renewed = false; ;) {
        try {
          const outcome = await askWith(service, current, key);
          return current === removal ? outcome : { ...outcome, idempotencyKey: current.idempotencyKey };
        } catch (error) {
          if (error.name !== "ControlRequestError") throw error;
          if (error.code === "unauthorized") break;
          if (error.code !== "idempotency_key_reused" || renewed) return { ...unconfirmed(error), idempotencyKey: current.idempotencyKey };
          // The key belongs to an earlier registration of this server.
          renewed = true;
          current = { ...current, idempotencyKey: newIdempotencyKey() };
        }
      }
    }
    return { state: "failed", reason: "unauthorized" };
  }

  // Whether the owner has confirmed an invite after its attempt had ended here.
  // Returns the server, null when it was not confirmed and cannot be, or a state: "pending",
  // or "unknown" when the service no longer knows and may have completed it.
  async function findServer({ confirmationId, ...invite }) {
    // The Discord window has not come back (inviteReturned).
    if (!confirmationId) return { state: "pending" };
    const askedAt = now();
    try {
      const { response, json } = await fetchJsonWithTimeoutAndRetry(`${config.mentatLinkConfirmationStatusUrl}?confirmationId=${encodeURIComponent(confirmationId)}`, { method: "GET" }, { timeoutMs: limits.attemptTimeoutMs || CLIENT_LIMITS.attemptTimeoutMs });
      const status = String(json?.status || "");
      if (!response.ok || !status) return { state: "pending" };
      if (status === "confirmed" && GUILD_ID.test(String(json.guildId || ""))) return { guildId: String(json.guildId), guildName: String(json.guildName || "").slice(0, 100) };
      if (status === "pending") return { state: "pending", heardAt: askedAt, goneAt: undefined };
      const outcome = inviteOutcome(status, invite, now());
      if (outcome === "gone") return { state: "pending", goneAt: invite.goneAt || now() };
      return outcome === "ended" ? null : { state: outcome === "unknown" ? "unknown" : "pending" };
    } catch {
      return { state: "pending" };
    }
  }

  const waitAfter = ({ kind, guildId, tries, createdAt }, { retryAfterSeconds = 0 }) => Math.max(
    !guildId ? INVITE_POLL_MS : kind === "attempt" && now() < createdAt + ATTEMPT_WINDOW_MS ? ATTEMPT_RETRY_MS : RETRY_MS[tries] ?? LAST_RETRY_MS,
    retryAfterSeconds * 1000
  );

  // Tries one open removal and stores what came of it. Returns it, or null when it has
  // gone from the file.
  async function attempt(removal, source, req) {
    let current = removal;
    if (!current.guildId) {
      const server = await findServer(current);
      if (server === null) return updateRemoval(config, current.id, null);
      if (server.state) return settle(current, server, source, req);
      // An invite from before that connection. The service holds whichever came last.
      if (server.guildId === connectedGuildId(config)) {
        await keepKeysOfConnection(config, server.guildId, current.keys);
        return updateRemoval(config, current.id, null);
      }
      // Registered for certain: from here on it is a connection to end like any other.
      current = updateRemoval(config, current.id, { ...server, kind: "connection", tries: 0, until: now() + REMOVAL_RETRY_WINDOW_MS });
      if (!current) return null;
    }
    if (source !== "request" && connecting()) return updateRemoval(config, current.id, { nextAt: now() + FIRST_RETRY_MS });
    asking = true;
    try {
      return settle(current, await ask(current), source, req);
    } finally {
      asking = false;
    }
  }

  function settle(removal, outcome, source, req) {
    const at = now();
    // The owner may have stopped it during the try. Only the service's word still counts then.
    const onFile = readRemovals(config).find(({ id }) => id === removal.id);
    if (onFile && !isOpen(onFile) && outcome.state !== "removed") return onFile;
    const { retryAfterSeconds: _wait, ...stored } = outcome;
    const enough = removal.tries + 1 >= MIN_TRIES;
    // An attempt whose registration the service does not know after this long never got there.
    if (removal.kind === "attempt" && outcome.reason === "unauthorized" && enough && at >= removal.createdAt + ATTEMPT_WINDOW_MS) return updateRemoval(config, removal.id, null);
    const over = isOpen(outcome) && enough && at >= removal.until;
    // Most invites whose window never comes back were closed by the operator.
    if (over && !removal.guildId && !removal.confirmationId) return updateRemoval(config, removal.id, null);
    const final = over ? { state: removal.guildId ? "expired" : "unknown" } : stored;
    // Shown from now on: the attempt left a registration behind, or may have.
    const known = isOpen(final) ? {} : { kind: "connection" };
    const change = { reason: undefined, ...final, ...known, lastTryAt: at, tries: removal.tries + 1, nextAt: at + waitAfter(removal, outcome) };
    const saved = updateRemoval(config, removal.id, change);
    // An attempt that the service does not know is not worth a line each time.
    if (source && saved && (removal.kind === "connection" || !isOpen(final))) report(source, removal, final, req);
    return saved;
  }

  // ---- Later ----

  // Finishes a local change that was interrupted. It is only due while this console
  // still has the connection it was meant to end.
  async function finishLocal(removal) {
    if (!removal.local) return;
    // Which connection there is cannot be told now.
    if (savedDiscordSettingsUnreadable()) throw Object.assign(new Error("The saved settings could not be read."), { code: "settings_unreadable" });
    if (recordedGuildId() === removal.guildId) {
      await LOCAL[removal.local](config);
      report("local", removal, { state: removal.state });
    }
    updateRemoval(config, removal.id, { local: undefined });
  }

  const unfinished = () => readRemovals(config).filter((removal) => isOpen(removal) || removal.local);

  // Tries what `isDue` accepts, one after the other. Never rejects.
  function trySome(isDue, source, req) {
    const work = (sweep || Promise.resolve()).then(async () => {
      // Which server is connected cannot be told now.
      if (savedDiscordSettingsUnreadable()) return;
      for (const { id } of unfinished().filter(isDue)) {
        const removal = readRemovals(config).find((entry) => entry.id === id);
        if (!removal || ending) continue; // a change by the owner goes first
        try {
          await finishLocal(removal);
        } catch (error) {
          console.warn(`[discord] WARNING: a change of the Discord Bot settings that was interrupted could not be finished (${error.code || "write failed"}); trying again.`);
          updateRemoval(config, id, { nextAt: now() + FIRST_RETRY_MS });
          continue;
        }
        if (isOpen(removal)) await attempt(removal, source, req);
      }
    }).catch((error) => {
      console.warn(`[discord] WARNING: a server could not be removed from the hosted bot service (${error.code || "internal error"}).`);
    }).finally(() => {
      if (sweep === work) sweep = null;
      // Still due after it was tried: the result could not be stored. Do not hurry.
      notBefore = !ending && unfinished().some((removal) => isDue(removal) && removal.nextAt <= now()) ? now() + FIRST_RETRY_MS : 0;
      arm();
    });
    sweep = work;
    return work;
  }

  // Starts the time of removals that were put on file without one, and of those that a
  // clock set back since would hold for too long.
  function stamp() {
    const at = now();
    for (const { id, createdAt, until } of unfinished()) {
      if (createdAt === 0 || createdAt > at) updateRemoval(config, id, { createdAt: at, until: at + (until - createdAt), nextAt: at + FIRST_RETRY_MS });
    }
  }

  function arm() {
    clearTimer(timer);
    timer = null;
    stamp();
    const waiting = unfinished();
    if (!waiting.length) return;
    const latest = now() + LAST_RETRY_MS;
    const next = Math.min(...waiting.map(({ nextAt }) => nextAt), latest);
    timer = setTimer(() => trySome((removal) => removal.nextAt <= now() || removal.nextAt > now() + LAST_RETRY_MS, "retry"), Math.max(next - now(), notBefore - now(), MIN_TIMER_MS));
    timer?.unref?.();
  }

  // ---- The owner's change ----

  async function endNow({ trigger, localOnly = false, req = null, change = () => LOCAL[trigger](config) }) {
    const begun = await beginHostedRemoval(config, { trigger, localOnly, now: now() });
    let removal = begun.removal;
    if (removal) {
      if (isOpen(removal)) {
        const outcome = begun.saved ? null : await ask(removal);
        if (outcome) {
          removal = { ...removal, ...(isOpen(outcome) ? { state: "failed", reason: "not_saved" } : outcome) };
          report("request", removal, { state: removal.state, reason: removal.reason, bot: removal.bot }, req);
        } else {
          removal = await attempt(removal, "request", req) || removal;
        }
      } else {
        report("request", removal, { state: removal.state, reason: removal.reason }, req);
      }
    }
    const result = await change();
    if (removal && begun.saved) removal = updateRemoval(config, removal.id, { local: undefined }) || removal;
    if (!removal) return { result, removal: null };
    const view = removalView({ ...removal, local: undefined });
    if (!begun.saved) { delete view.nextTryAt; delete view.until; }
    return { result, removal: view };
  }

  return {
    // Ends the hosted connection, if there is one, and makes the local `change`, whose
    // result is returned with the removal as the page sees it, or null. Rejects only
    // when the local change fails; it is then tried again by itself.
    end(options) {
      ending += 1;
      const turn = endings.then(() => endNow(options)).finally(() => { ending -= 1; arm(); });
      endings = turn.catch(() => {});
      return turn;
    },

    // True while a connection is being ended: no new one may start.
    busy: () => ending > 0 || asking,

    // Finishes what was interrupted here, before any request is served, and goes on
    // with the rest.
    async start() {
      for (const removal of unfinished()) {
        try {
          await finishLocal(removal);
        } catch (error) {
          console.warn(`[discord] WARNING: a change of the Discord Bot settings that was interrupted could not be finished (${error.code || "write failed"}); trying again.`);
        }
      }
      arm();
    },

    // Looks at the file again: a connection attempt has just ended.
    arm,

    // The Discord window of an invite has come back after its attempt had ended here.
    // `ref` names the invite; without a confirmation id it was cancelled in Discord.
    inviteReturned(ref, confirmationId) {
      stamp();
      const removal = readRemovals(config).find((entry) => entry.ref === ref && !entry.guildId && !entry.confirmationId);
      if (!removal) return;
      if (confirmationId) noteOtherInvites(config, now());
      updateRemoval(config, removal.id, confirmationId ? { confirmationId, heardAt: 0, openedAt: now(), nextAt: now() } : null);
      arm();
    },

    // An attempt that ended here turned out to be registered there.
    kick({ confirmationId, guildId }) {
      stamp();
      for (const removal of unfinished()) {
        if ((confirmationId && removal.confirmationId === confirmationId) || (guildId && removal.guildId === guildId)) updateRemoval(config, removal.id, { nextAt: now() });
      }
      arm();
    },

    // Tries one now. False when there is no such open removal, "connecting" when it has to
    // wait for a new connection.
    async retryNow(id, req = null) {
      if (!unfinished().some((removal) => removal.id === id)) return false;
      if (connecting()) return "connecting";
      await trySome((removal) => removal.id === id, "owner", req);
      return true;
    },

    // Stops an open removal, or takes away the message about a finished one.
    forget(id) {
      const removal = readRemovals(config).find((entry) => entry.id === id && entry.kind === "connection");
      if (!removal) return false;
      updateRemoval(config, id, isOpen(removal) ? { state: "local_only", reason: undefined } : null);
      arm();
      return { trigger: removal.trigger, stopped: isOpen(removal) };
    }
  };
}
