// API key scopes — the vocabulary a key is granted against.
//
// A key carries one level per namespace ({ "players": "read" }), not a tier or
// a policy document. "read" grants every read-shaped action in the namespace,
// "write" grants all of them, absent grants nothing. Levels are stored rather
// than expanded action lists so a read route added later is covered without
// re-saving every key — which only holds while isReadAction() stays correct,
// hence the catalog sweep in apiKeyScopes.test.js.

import { allKnownActions, OWNER_BACKUP_ACTIONS } from "./policy.js";

// Never reachable, at any level. keyAllows() checks this BEFORE the scope
// lookup, so a hand-edited api-keys.json cannot grant them: `settings` would
// let a key mint further keys, `database` and `setup` sidestep the scope model
// entirely.
// Community submissions are interactive Console actions, not automation scopes.
export const KEY_DENIED_NAMESPACES = new Set(["settings", "database", "setup", "community"]);

// Never reachable by a key at the ACTION level, regardless of the namespace's
// scope grant. server:write-credentials rewrites the Funcom game-server token
// and the server IP -- credential/identity writes that are owner-only for
// tiered sessions and must not be reachable through an external API key either
// (a key granting `server: write` still cannot rotate the game credential).
//
// This list is the whole key-side deny. policy.js's CROWN_JEWEL_DENY_ACTIONS is the
// owner-only backstop for tiered (Discord) sessions and is NOT applied to keys: a key
// that holds a scope reaches the same actions it reached on upstream main (Market Board
// writes, storage and item grants, Care Package operations, character-transfer settings),
// because the operator hands a key its scopes one by one and a key is not a tiered session.
export const KEY_DENIED_ACTIONS = new Set([
  // Funcom game-server token + server IP -- credential/identity writes.
  "server:write-credentials",
  // Destructive/whole-DB backup operations. `backups: write` is granted for
  // backup CREATION automation, but the namespace-coarse scope would otherwise
  // also grant: restore (overwrite the entire live DB with an attacker-supplied
  // import, and adopt the backup's battlegroup identity), import (stage that
  // untrusted file), and delete/delete-all (destroy the recovery path). These
  // are owner-only for tiered sessions and must not be key-reachable either;
  // backups:create / backups:read / backups:write-config stay reachable.
  "backups:restore",
  "backups:import",
  "backups:delete",
]);
// Backup import and restore replace the whole installation, so they are also
// refused to any API key (OWNER_BACKUP_ACTIONS, from the policy engine).
const INTERACTIVE_ONLY_ACTIONS = new Set([
  ...OWNER_BACKUP_ACTIONS,
  "admin:activity:read", "admin:activity:configure", "admin:restart-history:clear"
]);

// Offered at None/Read only. `updates` because apply/fix/repair/write-config
// self-update the console. `addons` because POST /api/addons/installed/{id}/bridge
// authorizes against the installed addon's manifest, not the caller — so an
// addon declaring `database: write` would reach arbitrary SQL past the denial
// above (server.js refuses the bridge for key principals too).
//
// Enforced twice: the catalog reports supportsWrite: false, and keyAllows()
// reads a stored "write" here as "read".
export const KEY_WRITE_DENIED_NAMESPACES = new Set(["updates", "addons"]);

// Actions no LEVEL ever covers -- they can only be granted by naming them in
// the explicit action-list form of a scope.
//
// Levels deliberately auto-cover actions added later, which is right for a
// namespace whose blast radius is stable. `backups` is not one: it grew from
// "database dumps" to include an archive of runtime/secrets (the console's own
// admin password, the session secret, api-keys.json) and
// runtime/generated/iam-policies.json. Without this, every key already stored
// as { "backups": "write" } -- minted when that meant pg_dump -- silently
// gained whole-host takeover and full credential exfil on upgrade, with no
// re-save and nothing to review.
//
// create-system and delete-system are not here: they neither read an archive
// back nor write one into the host. Same line drawn for the admin tier in
// policy.js.
//
// bases:import-backup creates a whole base -- actors, pieces and every stored
// item in it -- from an uploaded file, bases:edit-backup can hand an existing
// one to another player, bases:export-backup downloads it for import anywhere,
// and bases:delete-backup irreversibly removes the backup and everything in it.
// A key stored as { "bases": "write" } was granted for per-base knobs; it must
// not gain any of these on upgrade.
//
// vehicles:stored-delete deletes a vehicle a player can still recover; a key
// stored as { "vehicles": "write" } predates it. The player login queue
// exposes private messages and can send them under the server identity, so
// it also needs named grants.
export const LEVEL_EXCLUDED_ACTIONS = new Set([
  "backups:download-database",
  "backups:download-system",
  "backups:set-system-passphrase",
  "backups:import-transfer",
  "bases:import-backup",
  "bases:edit-backup",
  "bases:export-backup",
  "bases:delete-backup",
  "vehicles:stored-delete",
  // Editing a PSU can stop a live game map and disconnect other players.
  "vehicles:augment",
  "admin:player-login-messages:read",
  "admin:player-login-messages:write"
]);

// POST-shaped but read-only in effect, so reachable by a "read" grant. Keep
// this tiny: anything unrecognised defaults to "write", which fails closed.
//
//   exchange:market -- GETs plus /buyback/probe, which reads only. Without it
//     `exchange: read` returns almost nothing.
//   updates:check   -- check-game only, and cached. check-stack is a separate
//     write-classified action (see actions.js).
//
// Not carepackage:scan: POST /api/care-package/run runs a real grant cycle.
export const EXTRA_READ_ACTIONS = new Set([
  "exchange:market",
  "updates:check"
]);

export const SCOPE_LEVELS = Object.freeze(["read", "write"]);

// Namespaces the operator sees first. Anything in the catalog but missing
// here still appears, alphabetically, after this list -- a new namespace
// shows up in the UI on its own rather than silently disappearing.
const PREFERRED_ORDER = [
  "players", "bases", "vehicles", "guilds", "storage", "blueprints",
  "exchange", "maps", "realtime", "sietches", "deepdesert", "landsraad",
  "server", "logs", "backups", "updates", "carepackage", "addons",
  "admin"
];

export function namespaceOf(action) {
  if (typeof action !== "string") return "";
  const index = action.indexOf(":");
  return index > 0 ? action.slice(0, index) : "";
}

export function isReadAction(action) {
  if (typeof action !== "string" || !action) return false;
  if (EXTRA_READ_ACTIONS.has(action)) return true;
  const lastSeparator = action.lastIndexOf(":");
  return lastSeparator > 0 && action.slice(lastSeparator + 1) === "read";
}

// { namespace: { read: [...], write: [...] } } over the whole IAM catalog,
// denied namespaces excluded. Computed once -- the catalog is static for the
// life of the process.
let _byNamespace = null;

export function actionsByNamespace() {
  if (_byNamespace) return _byNamespace;
  const grouped = new Map();
  for (const action of allKnownActions()) {
    const namespace = namespaceOf(action);
    if (!namespace || KEY_DENIED_NAMESPACES.has(namespace) || INTERACTIVE_ONLY_ACTIONS.has(action)) continue;
    if (KEY_DENIED_ACTIONS.has(action)) continue; // action-level deny (credential/identity)
    const bucket = isReadAction(action) ? "read" : "write";
    // A write-denied namespace's write actions are not part of what a key can
    // be granted, so they are absent from the catalog rather than listed and
    // unselectable.
    if (bucket === "write" && KEY_WRITE_DENIED_NAMESPACES.has(namespace)) continue;
    if (!grouped.has(namespace)) grouped.set(namespace, { read: [], write: [] });
    grouped.get(namespace)[bucket].push(action);
  }
  for (const entry of grouped.values()) {
    entry.read.sort();
    entry.write.sort();
  }
  _byNamespace = grouped;
  return _byNamespace;
}

export function selectableNamespaces() {
  const present = actionsByNamespace();
  const preferred = PREFERRED_ORDER.filter((namespace) => present.has(namespace));
  const remainder = [...present.keys()].filter((namespace) => !PREFERRED_ORDER.includes(namespace)).sort();
  return [...preferred, ...remainder];
}

// False for `logs`, which has logs:read and nothing else, and for `updates`,
// whose write actions are denied above. The UI renders a two-segment control
// (None / Read) for such a namespace rather than a third option that would
// change nothing. Driven off the catalog, so a future logs:purge route makes
// the third segment appear without a UI edit.
export function namespaceHasWriteActions(namespace) {
  const entry = actionsByNamespace().get(namespace);
  return Boolean(entry && entry.write.length);
}

// The catalog the Settings UI renders its scope grid from.
export function scopeCatalog() {
  const byNamespace = actionsByNamespace();
  return selectableNamespaces().map((namespace) => {
    const entry = byNamespace.get(namespace);
    return {
      namespace,
      readActions: entry.read,
      writeActions: entry.write,
      explicitActions: entry.write.filter((action) => LEVEL_EXCLUDED_ACTIONS.has(action)),
      supportsWrite: entry.write.length > 0
    };
  });
}

// Every namespace defaults to None. This drops -- never coerces -- anything
// it does not recognise: an unknown namespace, a denied namespace, and a
// misspelled level ("readonly") all become None rather than falling back to
// read. There is no default level and no merge with a previous value; the
// caller passes the complete desired map, so removing a namespace revokes it.
// Every action a namespace can be granted, read and write buckets together.
// Write-denied namespaces contribute no write actions, because
// actionsByNamespace() already omits them from the catalog -- so membership in
// this set is the only check an explicit action list needs.
export function grantableActions(namespace) {
  const entry = actionsByNamespace().get(namespace);
  if (!entry) return [];
  return [...entry.read, ...entry.write];
}

export function normalizeScopes(input) {
  const scopes = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return scopes;
  const allowed = new Set(selectableNamespaces());
  for (const [namespace, value] of Object.entries(input)) {
    if (!allowed.has(namespace)) continue;

    // An explicit action list -- the precise form. `players: "write"` hands
    // over all twelve player actions at once, which is what the splits exist to
    // avoid; a list can grant exactly players:read and players:moderate.
    //
    // The trade: a level auto-covers actions added in a later release (see the
    // file header), a list does not. A list therefore needs revisiting when the
    // catalog grows, and levels stay the right default for broad, trusted keys.
    if (Array.isArray(value)) {
      const grantable = new Set(grantableActions(namespace));
      const actions = [...new Set(value.filter((action) => grantable.has(action)))].sort();
      // Nothing recognised means None, never a fallback to a level -- same
      // drop-rather-than-coerce rule the level branch below follows.
      if (actions.length) scopes[namespace] = actions;
      continue;
    }

    if (!SCOPE_LEVELS.includes(value)) continue;
    if (value === "write" && !namespaceHasWriteActions(namespace)) {
      // logs has no write action, and updates' writes are denied. In both
      // cases store read rather than a level that resolves to the same thing.
      scopes[namespace] = "read";
      continue;
    }
    scopes[namespace] = value;
  }
  return scopes;
}

// Does this stored scope value reach this action? The single place the two
// scope forms are interpreted, so keyAllows() and any UI preview cannot drift.
export function scopeAllowsAction(namespace, value, action) {
  // The action-level key deny (KEY_DENIED_ACTIONS) also holds for a hand-edited
  // api-keys.json that names such an action in an action list: it bypasses
  // actionsByNamespace()'s catalog filtering (that only stops normalizeScopes() at
  // save time), so this is the one place both callers (keyAllows() and any UI
  // preview) cannot drift.
  if (KEY_DENIED_ACTIONS.has(action)) return false;
  if (INTERACTIVE_ONLY_ACTIONS.has(action)) return false;
  if (Array.isArray(value)) {
    if (!value.includes(action)) return false;
    // Defensive, for a hand-edited api-keys.json that lists a write action in
    // a write-denied namespace: normalizeScopes drops those on save, and this
    // is the check that also covers a file edited behind its back.
    return !KEY_WRITE_DENIED_NAMESPACES.has(namespace) || isReadAction(action);
  }
  if (value !== "read" && value !== "write") return false;
  // Checked before the write branch, which is what a stored "write" would
  // otherwise ride into these actions without the operator ever naming them.
  if (LEVEL_EXCLUDED_ACTIONS.has(action)) return false;
  if (value === "write" && !KEY_WRITE_DENIED_NAMESPACES.has(namespace)) return true;
  return isReadAction(action);
}

export function scopesGrantAnything(scopes) {
  return Boolean(scopes && Object.keys(scopes).length);
}
