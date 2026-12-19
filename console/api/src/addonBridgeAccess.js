// An add-on acts for the person who opened it. Each add-on permission used
// through the bridge therefore also needs that person's own matching console
// action(s); the add-on's approval alone is not enough.

import { evaluate } from "./policy.js";

export const BRIDGE_CALLER_ACTIONS = Object.freeze({
  "players:read": ["players:read"],
  "players:message": ["admin:map-chat"],
  "ops:read": ["server:read"],
  "server:status": ["server:read"],
  "realtime:read": ["realtime:read"],
  "admin:grant-items": ["players:give-item"],
  "rewards:grant": ["players:give-item", "players:grant"],
  "database:read": ["database:query"],
  "database:write": ["database:execute"],
  "scheduler:server": ["exchange:market-write"],
  // The add-on's own data folder; no console resource is involved.
  "files:addon-data": []
});

// Throws a 403 error unless `session` holds every console action matching
// `permission`. A permission with no entry above is refused.
export function assertBridgeCaller(session, permission) {
  const actions = Object.hasOwn(BRIDGE_CALLER_ACTIONS, permission) ? BRIDGE_CALLER_ACTIONS[permission] : null;
  if (actions && actions.every((action) => evaluate(session, action))) return;
  const error = new Error("Your account does not have permission to use this add-on action.");
  error.statusCode = 403;
  throw error;
}
