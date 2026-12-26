import test from "node:test";
import assert from "node:assert/strict";
import { createRestartTokens, CONSOLE_RESTART_TOKEN_TTL_MS } from "../src/restartToken.js";

// #1786: the one-time token that asks for one Console restart. Expiry, spending,
// rotation and revocation are what keep a leaked or stale token harmless.
const clock = (start = 1_000_000) => { let at = start; return { now: () => at, advance: (ms) => { at += ms; } }; };

test("a token is valid once, and says who it was issued to", () => {
  const c = clock();
  const tokens = createRestartTokens({ now: c.now });
  const token = tokens.issue({ tier: "owner", userId: "u1" });
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(tokens.outstanding(), true);
  assert.deepEqual(tokens.consume(token), { tier: "owner", userId: "u1" });
  assert.equal(tokens.consume(token), null, "spent");
  assert.equal(tokens.outstanding(), false);
});

test("a token expires after 15 minutes and not before", () => {
  const c = clock();
  const tokens = createRestartTokens({ now: c.now });
  assert.equal(CONSOLE_RESTART_TOKEN_TTL_MS, 15 * 60 * 1000);
  const early = tokens.issue({ tier: "owner" });
  c.advance(CONSOLE_RESTART_TOKEN_TTL_MS - 1);
  assert.ok(tokens.consume(early), "still valid just inside the window");
  const late = tokens.issue({ tier: "owner" });
  c.advance(CONSOLE_RESTART_TOKEN_TTL_MS + 1);
  assert.equal(tokens.outstanding(), false);
  assert.equal(tokens.consume(late), null, "expired");
});

test("a new token replaces the old one (rotation): only the latest works", () => {
  const tokens = createRestartTokens({ now: clock().now });
  const first = tokens.issue({ tier: "owner", userId: "a" });
  const second = tokens.issue({ tier: "owner", userId: "b" });
  assert.equal(tokens.consume(first), null);
  assert.deepEqual(tokens.consume(second), { tier: "owner", userId: "b" });
});

test("revoking (an actor who may not restart) leaves nobody holding a token, including an earlier one", () => {
  const tokens = createRestartTokens({ now: clock().now });
  const earlier = tokens.issue({ tier: "owner" });
  tokens.revoke();
  assert.equal(tokens.consume(earlier), null);
  assert.equal(tokens.outstanding(), false);
});

test("a wrong, empty, truncated or missing token is refused and does not spend the real one", () => {
  const tokens = createRestartTokens({ now: clock().now });
  assert.equal(tokens.consume("anything"), null, "nothing issued yet");
  const token = tokens.issue({ tier: "owner" });
  for (const bad of ["", undefined, null, "0".repeat(64), token.slice(0, 63), `${token}0`]) assert.equal(tokens.consume(bad), null);
  assert.ok(tokens.consume(token));
});

test("a principal without a tier or user id is recorded as the local owner, never as nobody", () => {
  const tokens = createRestartTokens({ now: clock().now });
  assert.deepEqual(tokens.consume(tokens.issue(undefined)), { tier: "owner", userId: "local-owner" });
});
