// An in-process stand-in for the hosted bot service, for tests of the signed
// control requests and of the registration that delivers the control key.
//
// It implements the service's contract on its own (signature check, console URL
// check, idempotency, tombstone) and shares no code with src/, so a mistake in
// the console's client cannot hide in it. Both are pinned by the golden vectors
// in test/fixtures/console-control-v1.json.
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const SNOWFLAKE = /^\d{17,20}$/;
const REASONS = ["console_disable", "switch_self_hosted", "token_rotation"];
const TIERS = [["player", "playerRoleIds"], ["moderator", "moderatorRoleIds"], ["admin", "adminRoleIds"]];

export function fakeServiceSignature(keyBytes, { method, path, guildId, timestamp, nonce, body = "" }) {
  return createHmac("sha256", keyBytes)
    .update(`v1\n${method}\n${path}\n${guildId}\n${timestamp}\n${nonce}\n${sha256(body)}`)
    .digest("base64url");
}

export function fakeServiceRoleHash(roles) {
  const list = (name) => `[${[...new Set(roles[name])].sort().map((id) => `"${id}"`).join(",")}]`;
  return sha256(`{"adminRoleIds":${list("adminRoleIds")},"moderatorRoleIds":${list("moderatorRoleIds")},"playerRoleIds":${list("playerRoleIds")}}`);
}

const noRoles = () => ({ playerRoleIds: [], moderatorRoleIds: [], adminRoleIds: [] });
// As in the service: an invite waits 15 minutes for the owner, and what became of it can
// be read for 5 more. After that, and after a restart, it is "not_found".
const CONFIRM_MS = 15 * 60_000;
const RESOLVED_MS = 5 * 60_000;
const reply = (status, body, headers = {}) => ({ status, body, headers });
const controlError = (status, code, headers) => reply(status, { error: { code, message: `service text for ${code}` } }, headers);

// Options, all changeable later through `service.options`:
//   olderService      no control routes and no controlKeyAccepted
//   controlAvailable  false: the service cannot store control keys
//   leave             bot_membership result of an unregister ("left", "failed", "already_absent")
//   leaveDelayMs      how long the bot takes to leave; the unregister is stored before it
//   knownRoles        role ids the bot sees; undefined: all
//   cacheStale        true: the bot cannot see the server's roles, so none is checked
//   keepsRoles        true: a role mapping is answered with 200 but not stored
//   withoutFeatures   features that capabilities leaves out and whose route answers 404
//   requestsPerMinute signed requests a guild may make
//   now               the service's clock in milliseconds
export async function startFakeHostedBotService(initial = {}) {
  const options = { olderService: false, controlAvailable: true, leave: "left", leaveDelayMs: 0, knownRoles: undefined, cacheStale: false, keepsRoles: false, withoutFeatures: [], requestsPerMinute: 10, now: Date.now, ...initial };
  const guilds = new Map();       // guildId -> { consoleUrl, adapterToken, controlKey, status, roles, updatedAt, signed }
  const tombstones = new Map();   // guildId -> { controlKey, consoleUrl, result }
  const results = new Map();      // guildId + Idempotency-Key -> { requestHash, body, current }
  const staged = new Map();       // auto-invite state -> registration
  const confirmations = new Map(); // confirmationId -> { status, guildId, guildName, registration }
  const nonces = new Set();
  const leaving = new Set();      // guild ids the bot is leaving right now
  const requests = [];
  const faults = [];
  const held = [];                // requests that got no answer and arrive later

  const iso = () => new Date(options.now()).toISOString();

  function saveRegistration(guildId, { consoleUrl, adapterToken, controlKey }) {
    const before = guilds.get(guildId);
    const same = before && before.consoleUrl === consoleUrl && before.adapterToken === adapterToken;
    guilds.set(guildId, {
      consoleUrl, adapterToken, status: "active", updatedAt: iso(), roles: before?.roles || noRoles(), signed: [],
      controlKey: controlKey === undefined ? (same ? before.controlKey : undefined) : controlKey
    });
    tombstones.delete(guildId);
    for (const stored of results.values()) if (stored.guildId === guildId) stored.current = false;
  }

  // The registration fields of a request, or the refusal to answer with.
  function readRegistration({ consoleUrl, adapterToken, controlKey }) {
    if (options.olderService) return { registration: { consoleUrl, adapterToken }, accepted: {} };
    if (controlKey === undefined) return { registration: { consoleUrl, adapterToken }, accepted: {} };
    const bytes = typeof controlKey === "string" ? Buffer.from(controlKey, "base64url") : Buffer.alloc(0);
    if (bytes.length !== 32 || bytes.toString("base64url") !== controlKey || controlKey === adapterToken) return { refusal: reply(400, { error: "bad controlKey" }) };
    if (!options.controlAvailable) return { refusal: reply(503, { error: "This service cannot store a control key right now." }) };
    return { registration: { consoleUrl, adapterToken, controlKey }, accepted: { controlKeyAccepted: true } };
  }

  function authenticate(request, guildId, allowUnregistered) {
    if (!options.controlAvailable) return { refusal: controlError(503, "unavailable") };
    const unauthorized = { refusal: controlError(401, "unauthorized") };
    const timestamp = request.headers["x-mentat-console-timestamp"] || "";
    const nonce = request.headers["x-mentat-console-nonce"] || "";
    const signature = request.headers["x-mentat-console-signature"] || "";
    if (!SNOWFLAKE.test(guildId) || !/^\d{1,12}$/.test(timestamp) || !/^[A-Za-z0-9_-]{22}$/.test(nonce)) return unauthorized;
    if (request.body && (!/^application\/json\b/.test(request.headers["content-type"] || "") || request.headers["content-encoding"])) return unauthorized;
    const guild = guilds.get(guildId);
    const tombstone = allowUnregistered && !guild ? tombstones.get(guildId) : undefined;
    const controlKey = guild?.controlKey || tombstone?.controlKey;
    if (!controlKey) return unauthorized;
    const expected = fakeServiceSignature(Buffer.from(controlKey, "base64url"), { method: request.method, path: request.url, guildId, timestamp, nonce, body: request.body });
    if (signature !== expected) return unauthorized;
    if (Math.abs(options.now() / 1000 - Number(timestamp)) > 120) return unauthorized;
    const holder = guild || tombstone;
    holder.signed = (holder.signed || []).filter((at) => at > options.now() - 60_000);
    if (holder.signed.length >= options.requestsPerMinute) return { refusal: controlError(429, "rate_limited", { "retry-after": "17" }) };
    if (nonces.has(`${guildId}:${nonce}`)) return unauthorized;
    nonces.add(`${guildId}:${nonce}`);
    holder.signed.push(options.now());
    return { guild, tombstone };
  }

  function registrationRead({ guild, tombstone }, query) {
    const hashes = query.getAll("consoleUrlHash");
    if (hashes.length !== 1 || !/^[0-9a-f]{64}$/.test(hashes[0])) return controlError(400, "invalid_request");
    if (hashes[0] !== sha256((guild || tombstone).consoleUrl)) return controlError(409, "console_mismatch");
    if (tombstone) return reply(200, { status: "unregistered", keyMatches: false, roleMappingHash: null, updatedAt: tombstone.result.unregisteredAt });
    return reply(200, { status: guild.status, keyMatches: true, roleMappingHash: fakeServiceRoleHash(guild.roles), updatedAt: guild.updatedAt });
  }

  function unregister({ guild, tombstone }, guildId, request, body) {
    const { consoleUrl, reason, leaveGuild = true } = body || {};
    const idempotencyKey = request.headers["idempotency-key"] || "";
    if (typeof consoleUrl !== "string" || !consoleUrl || !REASONS.includes(reason) || typeof leaveGuild !== "boolean") return controlError(400, "invalid_request");
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) return controlError(400, "invalid_request");
    if (leaving.has(guildId)) return controlError(409, "unregister_in_progress");
    const requestHash = sha256(JSON.stringify([consoleUrl, reason, leaveGuild]));
    const resultKey = `${guildId}:${idempotencyKey}`;
    const earlier = results.get(resultKey);
    if (earlier && (earlier.requestHash !== requestHash || !earlier.current)) return controlError(409, "idempotency_key_reused");
    if (consoleUrl !== (guild || tombstone).consoleUrl) return controlError(409, "console_mismatch");
    if (earlier) return reply(200, earlier.body);
    if (tombstone) {
      const { items, ...rest } = tombstone.result;
      return reply(200, { ...rest, items: items.map(({ item, result }) => ({ item, result: ["skipped", "kept", "failed"].includes(result) ? result : "already_absent" })) });
    }
    // Auto-invites that carry this console's URL and token must not bring it back.
    const holds = (registration) => registration?.consoleUrl === guild.consoleUrl && registration.adapterToken === guild.adapterToken;
    let dropped = 0;
    for (const [state, registration] of staged) if (holds(registration)) { staged.delete(state); dropped += 1; }
    for (const [id, entry] of confirmations) if (entry.status === "pending" && holds(entry.registration)) { confirmations.delete(id); dropped += 1; }
    const hadRoles = TIERS.some(([, name]) => guild.roles[name].length > 0);
    const result = {
      unregisterId: randomUUID(),
      unregisteredAt: iso(),
      items: [
        { item: "registration", result: "revoked" },
        { item: "adapter_token", result: "revoked" },
        { item: "role_mapping", result: hadRoles ? "revoked" : "already_absent" },
        { item: "pending_sessions", result: dropped ? "revoked" : "already_absent" },
        { item: "stats_push_secret", result: "already_absent" },
        { item: "actor_signing_secret", result: "skipped" },
        { item: "bot_membership", result: leaveGuild ? options.leave : "kept" }
      ]
    };
    tombstones.set(guildId, { controlKey: guild.controlKey, consoleUrl, result, signed: guild.signed });
    guilds.delete(guildId);
    results.set(resultKey, { guildId, requestHash, body: result, current: true });
    if (!leaveGuild || !options.leaveDelayMs) return reply(200, result);
    leaving.add(guildId);
    setTimeout(() => leaving.delete(guildId), options.leaveDelayMs).unref();
    return { ...reply(200, result), delayMs: options.leaveDelayMs };
  }

  function replaceRoles({ guild }, guildId, body) {
    const { consoleUrl } = body || {};
    const valid = TIERS.every(([, name]) => Array.isArray(body?.[name]) && body[name].length <= 250 && body[name].every((id) => typeof id === "string" && SNOWFLAKE.test(id)));
    if (typeof consoleUrl !== "string" || !consoleUrl || !valid) return controlError(400, "invalid_request");
    if (body.moderatorRoleIds.includes(guildId) || body.adminRoleIds.includes(guildId)) return controlError(400, "invalid_request");
    if (consoleUrl !== guild.consoleUrl) return controlError(409, "console_mismatch");
    const lists = TIERS.map(([, name]) => [...new Set(body[name])]);
    if (new Set(lists.flat()).size !== lists.flat().length) return controlError(409, "role_conflict");
    const before = guild.roles;
    if (!options.keepsRoles) guild.roles = Object.fromEntries(TIERS.map(([, name], index) => [name, lists[index]]));
    const items = [
      ...TIERS.flatMap(([tier, name]) => [...guild.roles[name]].sort().map((roleId) => ({ roleId, tier, result: !options.cacheStale && options.knownRoles && !options.knownRoles.includes(roleId) ? "unknown_role" : "applied" }))),
      ...TIERS.flatMap(([tier, name]) => before[name].filter((id) => !guild.roles[name].includes(id)).sort().map((roleId) => ({ roleId, tier, result: "removed" })))
    ];
    return reply(200, { roleMappingHash: fakeServiceRoleHash(guild.roles), items, cacheStale: options.cacheStale });
  }

  function answer(request, url) {
    const path = url.pathname;
    const body = request.body ? JSON.parse(request.body) : undefined;
    if (request.method === "POST" && path === "/api/consoles/register") {
      const { refusal, registration, accepted } = readRegistration(body || {});
      if (refusal) return refusal;
      saveRegistration(body.guildId, registration);
      return reply(200, { ok: true, ...accepted });
    }
    if (request.method === "POST" && path === "/api/consoles/auto-invite/start") {
      const { refusal, registration, accepted } = readRegistration(body || {});
      if (refusal) return refusal;
      const state = randomBytes(24).toString("base64url");
      staged.set(state, registration);
      return reply(200, { state, ...accepted });
    }
    if (request.method === "GET" && path === "/api/consoles/auto-invite/confirmation-status") {
      const id = url.searchParams.get("confirmationId");
      const entry = confirmations.get(id);
      if (entry && (entry.status === "pending" ? options.now() - entry.createdAt > CONFIRM_MS : options.now() - entry.resolvedAt > RESOLVED_MS)) confirmations.delete(id);
      const { status, guildId, guildName } = confirmations.get(id) || { status: "not_found" };
      return reply(200, status === "confirmed" ? { status, guildId, guildName } : { status });
    }
    if (options.olderService) return reply(404, "Not Found");
    if (request.method === "GET" && path === "/api/consoles/capabilities") {
      const available = options.controlAvailable;
      return reply(200, {
        contract: 1,
        features: available ? ["control.v1", "registration.read", "unregister", "roles.v2"].filter((name) => !options.withoutFeatures.includes(name)) : [],
        control: { available, signature: "v1", keyDelivery: "registration", withoutKey: "register_again" }
      });
    }
    const [, guildId, action] = /^\/api\/consoles\/([^/]+)\/(registration|unregister|roles)$/.exec(path) || [];
    const method = { registration: "GET", unregister: "POST", roles: "PUT" }[action];
    if (!method || request.method !== method) return reply(404, "Not Found");
    if (options.withoutFeatures.includes({ roles: "roles.v2", unregister: "unregister" }[action])) return reply(404, "Not Found");
    const auth = authenticate(request, guildId, action !== "roles");
    if (auth.refusal) return auth.refusal;
    if (action === "registration") return registrationRead(auth, url.searchParams);
    if (action === "unregister") return unregister(auth, guildId, request, body);
    return replaceRoles(auth, guildId, body);
  }

  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const url = new URL(req.url, "http://localhost");
      const request = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
      requests.push(request);
      const index = faults.findIndex(({ route }) => url.pathname.endsWith(`/${route}`));
      const fault = index < 0 ? undefined : faults[index];
      if (fault && (fault.times -= 1) <= 0) faults.splice(index, 1);
      const send = ({ status, body, headers = {} }) => {
        const text = typeof body === "string";
        res.writeHead(status, { "content-type": text ? "text/plain" : "application/json", ...headers });
        res.end(text ? body : JSON.stringify(body));
      };
      switch (fault?.kind) {
        case "timeout": return undefined;                                   // no answer, nothing done
        case "late": held.push({ request, url }); return undefined;         // no answer; arrives with deliverLate()
        case "drop": return req.socket.destroy();                           // connection lost, nothing done
        case "lost": answer(request, url); return req.socket.destroy();     // done, but the answer is lost
        case "slow-body": {                                                 // done, headers sent, body never ends
          answer(request, url);
          res.writeHead(200, { "content-type": "application/json" });
          return res.write("{");
        }
        case "proxy-502": return send(reply(502, "Bad Gateway"));           // the proxy's own plain-text page
        case "proxy-502-after-commit": answer(request, url); return send(reply(502, "Bad Gateway"));
        case "cut-body": {                                                  // done, but the connection ends inside the body
          answer(request, url);
          res.writeHead(200, { "content-type": "application/json", "content-length": "500" });
          return res.write("{", () => req.socket.destroy());
        }
        case "answer": setTimeout(() => send(fault.answer), fault.delayMs || 0); return undefined;
        case "delay": setTimeout(() => send(answer(request, url)), fault.delayMs); return undefined;
        default: {
          const result = answer(request, url);
          if (!result.delayMs) return send(result);
          setTimeout(() => send(result), result.delayMs);
          return undefined;
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  return {
    options, guilds, tombstones, requests, origin,
    // The idempotency keys the service has seen for unregisters.
    idempotencyKeys: () => requests.filter(({ url }) => url.endsWith("/unregister")).map(({ headers }) => headers["idempotency-key"]),
    baseUrl: `${origin}/api/consoles`,
    // The environment of a console that uses this service.
    env: () => ({
      MENTAT_BACKEND_REGISTER_URL: `${origin}/api/consoles/register`,
      MENTAT_LINK_AUTO_INVITE_START_URL: `${origin}/api/consoles/auto-invite/start`,
      MENTAT_LINK_CONFIRMATION_STATUS_URL: `${origin}/api/consoles/auto-invite/confirmation-status`,
      MENTAT_LINK_CONSOLES_BASE_URL: `${origin}/api/consoles`,
      AUTO_INVITE_DISCORD_REDIRECT_URI: `${origin}/api/consoles/auto-invite/callback`,
      AUTO_INVITE_DISCORD_CLIENT_ID: Array.from({ length: 18 }, (_, index) => String((index % 9) + 1)).join("")
    }),
    register: (guildId, registration) => saveRegistration(guildId, registration),
    // Makes the next `times` requests whose path ends in /`route` fail as `kind`
    // (see the switch above); `extra` is { answer } or { delayMs }.
    fault: (route, kind, extra = {}) => faults.push({ route, kind, times: 1, ...extra }),
    requestsTo: (route) => requests.filter(({ url }) => new URL(url, "http://localhost").pathname.endsWith(`/${route}`)),
    // The requests held by the fault "late" arrive now. Returns the statuses.
    deliverLate: () => held.splice(0).map(({ request, url }) => answer(request, url).status),
    // The person approves the Discord consent screen: returns the confirmation id.
    consent(state, { guildId, guildName = "Fleetyard" }) {
      const registration = staged.get(state);
      staged.delete(state);
      const confirmationId = randomBytes(16).toString("hex");
      confirmations.set(confirmationId, { status: "pending", guildId, guildName, registration, createdAt: options.now() });
      return confirmationId;
    },
    // The server's owner answers the message from the bot.
    ownerAnswers(confirmationId, status = "confirmed") {
      const entry = confirmations.get(confirmationId);
      entry.status = status;
      entry.resolvedAt = options.now();
      if (status === "confirmed") saveRegistration(entry.guildId, entry.registration);
    },
    // The service keeps one invite for each server: a newer one replaces it.
    dropInvite: (confirmationId) => { confirmations.delete(confirmationId); },
    // A restart of the service: invites are only in its memory.
    forgetInvites: () => { staged.clear(); confirmations.clear(); },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}
