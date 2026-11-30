// GET /api/settings/discord-bot returns the role IDs mapped to every tier, the
// token status and the hosted bot connection details, and is read by the owner
// only. No tier below owner and no API key can reach it, whatever a stored
// policy or a key's action list says.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { actionForRoute } from "../src/actions.js";
import { DEFAULT_POLICIES, isCrownJewelAction } from "../src/policy.js";
import { keyAllows } from "../src/apiKeys.js";
import { OWNER_PASSWORD, startDiscordConsole } from "../test-support/discordConsole.js";

const ROUTE = "/api/settings/discord-bot";
const ACTION = "settings:discord-bot-read";
const options = { timeout: 120000 };

async function ownerSession(console_) {
  const response = await fetch(`${console_.base}/api/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: OWNER_PASSWORD })
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.getSetCookie().map((value) => value.split(";")[0]).find((pair) => pair.startsWith("asc_session="));
  const { csrfToken } = await (await console_.get("/api/auth/state", { cookie })).json();
  return { cookie, csrf: csrfToken };
}

async function asTier(console_, tier) {
  console_.discord.tier = tier;
  return console_.signIn();
}

test("the settings read has its own action, held by the owner alone", () => {
  assert.equal(actionForRoute(ROUTE, "GET"), ACTION);
  assert.equal(isCrownJewelAction(ACTION), true);
});

test("only an owner session reads the Discord Bot settings", options, async () => {
  const console_ = await startDiscordConsole();
  try {
    const owner = await ownerSession(console_);
    const allowed = await console_.get(ROUTE, owner);
    assert.equal(allowed.status, 200);
    assert.ok((await allowed.json()).roleIds, "the owner gets the role IDs");

    for (const tier of ["admin", "moderator", "player"]) {
      const session = await asTier(console_, tier);
      const refused = await console_.get(ROUTE, session);
      assert.equal(refused.status, 403, tier);
      assert.doesNotMatch(await refused.text(), /roleIds|tokenConfigured/, tier);
    }
  } finally {
    await console_.stop();
  }
});

test("a stored policy cannot give a lower tier the Discord Bot settings read", options, async () => {
  const dir = mkdtempSync(join(tmpdir(), "discord-bot-read-policy-"));
  mkdirSync(join(dir, "runtime", "generated"), { recursive: true });
  const policies = structuredClone(DEFAULT_POLICIES);
  // The admin document as an operator could write it by hand: every Deny
  // removed, the action allowed.
  policies.admin.statements = [
    ...policies.admin.statements.filter((statement) => statement.Effect === "Allow"),
    { Effect: "Allow", Action: [ACTION] }
  ];
  writeFileSync(join(dir, "runtime", "generated", "iam-policies.json"), JSON.stringify(policies));
  const console_ = await startDiscordConsole({ env: { DUNE_DOCKER_DIR: dir } });
  try {
    const admin = await asTier(console_, "admin");
    assert.equal((await console_.get(ROUTE, admin)).status, 403, "a policy file that allows it is narrowed on load");

    // Saving such a policy is refused outright.
    const owner = await ownerSession(console_);
    const save = await fetch(`${console_.base}/api/settings/iam/policy`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: owner.cookie, "x-csrf-token": owner.csrf },
      body: JSON.stringify(policies)
    });
    assert.equal(save.status, 400);
    assert.match(JSON.stringify(await save.json()), new RegExp(ACTION));
    assert.equal((await console_.get(ROUTE, await asTier(console_, "admin"))).status, 403);
  } finally {
    await console_.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no API key reaches the Discord Bot settings", options, async () => {
  const console_ = await startDiscordConsole();
  try {
    const owner = await ownerSession(console_);
    const create = async (name, scopes) => {
      const response = await console_.post("/api/settings/api-keys", owner, { name, scopes });
      assert.equal(response.status, 200, name);
      return (await response.json()).secret;
    };
    const keys = [
      await create("updates read", { updates: "read" }),
      await create("action list", { updates: ["updates:read", ACTION], players: ["players:read"] })
    ];
    for (const secret of keys) {
      const response = await fetch(`${console_.base}${ROUTE}`, { headers: { authorization: `Bearer ${secret}` } });
      assert.equal(response.status, 403);
    }
  } finally {
    await console_.stop();
  }
});

test("a key file that names the action in a scope still does not reach it", () => {
  for (const scopes of [{ updates: "read" }, { settings: [ACTION] }, { settings: "read" }, { updates: [ACTION] }, { updates: ["updates:read", ACTION] }]) {
    assert.equal(keyAllows({ scopes }, ACTION), false, JSON.stringify(scopes));
  }
});
