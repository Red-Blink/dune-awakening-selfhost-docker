// Console IAM — AWS IAM-style policy evaluation engine.
//
// Implements: Deny > Allow > default Deny with wildcard matching.
// Policies are loaded from runtime/generated/iam-policies.json at
// startup; if the file is missing, hardcoded defaults (equivalent to the
// current CAPABILITY_BY_TIER model) are used. For a file that does not pass
// validation see loadReadableParts().
//
// Policy document format (per tier):
//   { "version": 1, "tier": "moderator",
//     "statements": [
//       { "Effect": "Deny",  "Action": ["bases:delete"] },
//       { "Effect": "Allow", "Action": ["bases:*", "server:read"] }
//     ]}
//
// Every Action must be a REAL action, or a wildcard matching at least one; a
// name matching nothing denies nothing while reading like a restriction.
// setPolicies refuses those (unknownActions). A name the catalog USED to have
// is a separate case: REMOVED_ACTION_ALIASES keeps its old meaning at
// evaluation time, and setPolicies refuses it on save so the operator migrates.
//
// Evaluation: for each statement in order,
//   if action matches statement AND Effect=Deny  → DENY immediately
//   if action matches statement AND Effect=Allow → mark ALLOWED
//   if no statement matched                        → DENY (default)

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { ROUTE_ACTIONS, REGEX_ACTIONS, REGEX_ACTIONS_BY_METHOD, REGEX_ACTIONS_BY_METHOD_PATTERN, CONTENT_CONDITIONAL_ACTIONS, REMOVED_ACTION_ALIASES } from "./actions.js";
import { writeJsonAtomic } from "./jsonStore.js";
import { keepOriginalCopy } from "./originalCopy.js";

// ---- Policy evaluation ----

export const WILDCARD = "*";

export function matchAction(pattern, action) {
  if (pattern === WILDCARD) return true;
  if (pattern.endsWith(":*")) {
    const ns = pattern.slice(0, -2);
    return action === ns || action.startsWith(ns + ":");
  }
  if (pattern.endsWith("-*")) {
    const prefix = pattern.slice(0, -1);
    return action.startsWith(prefix);
  }
  // Exact match or wildcard segment
  if (pattern === action) return true;
  if (pattern.includes("*")) {
    // Only `*` is special. Every other character is matched literally -- a
    // pattern like "players:(*" must never reach RegExp unescaped, where it
    // throws SyntaxError on every evaluate() for that tier (a persisted policy
    // would turn every request by that tier into a 500 until hand-edited).
    // validPolicyStore() refuses such patterns at save time; this is the
    // second line of defence for a hand-edited iam-policies.json.
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    const regex = new RegExp("^" + escaped + "$");
    return regex.test(action);
  }
  // A name this catalog used to have. Checked LAST so it can never shadow a
  // live action. See REMOVED_ACTION_ALIASES in actions.js for why a split
  // cannot simply delete the old name.
  const successors = Object.hasOwn(REMOVED_ACTION_ALIASES, pattern) ? REMOVED_ACTION_ALIASES[pattern] : null;
  if (successors) return successors.includes(action);
  return false;
}

// Patterns naming an action the catalog used to have. Unlike unknownActions
// these still mean something, but a save should name the successors explicitly.
export function deprecatedActions(docs) {
  const found = [];
  for (const [tier, document] of Object.entries(docs || {})) {
    for (const statement of document?.statements || []) {
      const patterns = Array.isArray(statement.Action) ? statement.Action : [statement.Action];
      for (const pattern of patterns) {
        if (typeof pattern !== "string") continue;
        if (Object.hasOwn(REMOVED_ACTION_ALIASES, pattern)) found.push({ tier, pattern, successors: [...REMOVED_ACTION_ALIASES[pattern]] });
      }
    }
  }
  return found;
}

// The IAM action vocabulary: lowercase letters, digits, ':' namespace
// separators, '-' inside a segment, and '*' as the only wildcard. Anything
// else is refused at save time -- see matchAction() for why.
export const ACTION_PATTERN = /^[a-z0-9:*-]+$/;

// First action pattern in the store that is not a valid IAM action pattern,
// or null. Reported by name so the operator is told which string to fix
// instead of a generic "invalid policies".
export function invalidActionPattern(value) {
  if (!value || typeof value !== "object") return null;
  for (const document of Object.values(value)) {
    for (const statement of document?.statements || []) {
      const actions = Array.isArray(statement?.Action) ? statement.Action : [statement?.Action];
      for (const action of actions) {
        if (typeof action === "string" && action.trim().length > 0 && !ACTION_PATTERN.test(action)) return action;
      }
    }
  }
  return null;
}

// Backup files can replace the whole installation. A stored wildcard or a key
// using the owner tier internally must never delegate this operation.
export const OWNER_BACKUP_ACTIONS = new Set([
  "backups:import", "backups:restore", "backups:import-system", "backups:restore-system"
]);

export function evaluate(session, action, policies = null) {
  // A wildcard in an existing policy must not override a prior read denial.
  if (action === "backups:download-database" && !evaluate(session, "backups:read", policies)) return false;
  // No action to check — public route
  if (!action) return true;

  const tier = resolveSessionTier(session);
  if (!tier) return false;
  if (OWNER_BACKUP_ACTIONS.has(action) && (tier !== "owner" || session.apiKeyId)) return false;
  // Older delegated policies can contain backups:* or *. A database download
  // needs a deliberate grant in addition to the existing read permission.
  const requireExactGrant = action === "backups:download-database" && tier !== "owner";

  const policy = getPolicy(tier, policies);
  if (!policy) return false;

  let allowed = false;

  for (const stmt of policy.statements || []) {
    const actions = Array.isArray(stmt.Action) ? stmt.Action : [stmt.Action];
    const effect = stmt.Effect;

    for (const pattern of actions) {
      if (matchAction(pattern, action)) {
        if (effect === "Deny") return false;
        if (effect === "Allow" && (!requireExactGrant || pattern === action)) allowed = true;
      }
    }
  }

  return allowed;
}

export function resolveSessionTier(session) {
  if (!session) return "";
  const tier = typeof session.tier === "string" ? session.tier : "";
  const VALID_TIERS = new Set(["owner", "admin", "moderator", "player"]);
  return VALID_TIERS.has(tier) ? tier : "";
}

// Tier names this console used to support but has since retired -- "observer"
// was folded into "player" (Player already covered everything Observer could
// reach). validPolicyStore() rejects an unrecognized tier key, so
// migrateObsoleteTiers() strips the obsolete document before validation and
// every other tier loads as authored.
const OBSOLETE_TIERS = new Set(["observer"]);

// Returns { migrated, removedTiers }: a shallow copy of `value` with any
// obsolete tier document removed (removedTiers lists which), or `value`
// itself unchanged when nothing needed migrating. Never mutates the input.
// Deliberately tolerant of a non-object/array `value` here -- validPolicyStore
// still rejects those; this function only needs to not throw on them so it
// can sit unconditionally in front of that check.
function migrateObsoleteTiers(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { migrated: value, removedTiers: [] };
  const removedTiers = Object.keys(value).filter((tier) => OBSOLETE_TIERS.has(tier));
  if (!removedTiers.length) return { migrated: value, removedTiers };
  const migrated = { ...value };
  for (const tier of removedTiers) delete migrated[tier];
  return { migrated, removedTiers };
}

// ---- Policy store ----

const LOWER_TIERS = ["admin", "moderator", "player"];

let _policies = null;

// Set when the stored policy file could not be examined or read from disk (an
// fs error such as EACCES or EIO, not bad contents, and not a missing file).
// The same fail-closed state is in force as for a malformed file, but a later
// save would overwrite a file nobody has seen, so setPolicies() refuses until a
// load succeeds.
let _storeUnreadable = false;

// The code setPolicies() returns while the store is unreadable. That refusal is
// a server-side fault, not a bad request, so the route answers it with a 5xx.
export const POLICY_STORE_UNREADABLE = "policy_store_unreadable";

// The owner document must keep settings:read and settings:write: without them
// the owner could not open Access Control to repair anything, or save at all.
// setPolicies() refuses such a document, and a stored file is held to the same rule.
function ownerLockedOut(docs) {
  return !evaluate({ tier: "owner" }, "settings:write", docs) || !evaluate({ tier: "owner" }, "settings:read", docs);
}

export function loadPolicies(repoRoot = null) {
  const filePath = repoRoot
    ? resolve(repoRoot, "runtime/generated/iam-policies.json")
    : resolve(process.cwd(), "../..", "runtime/generated/iam-policies.json");

  _allowedActions = {};
  _storeUnreadable = false;

  // existsSync answers false for a file it cannot reach (an unreadable
  // directory), which would fall through to the built-in defaults and let a
  // later save overwrite a stored policy nobody has seen. Only a missing file
  // (ENOENT) means "no stored policy"; any other failure is an unreadable store.
  let fileState = "present";
  let statCode = "";
  try {
    statSync(filePath);
  } catch (err) {
    if (err?.code === "ENOENT") {
      fileState = "missing";
    } else {
      fileState = "unreadable";
      statCode = typeof err?.code === "string" ? err.code : "unknown error";
    }
  }
  if (fileState === "unreadable") {
    _storeUnreadable = true;
    return loadReadableParts(filePath, null, `could not be examined (${statCode}); saving is blocked until it can be read`);
  }

  if (fileState === "present") {
    // Only reading and parsing sit inside a try. Anything that runs after the
    // store is accepted is not wrapped: a bug there must surface, not be
    // reported as an unreadable file.
    let raw;
    try {
      raw = readFileSync(filePath, "utf8");
    } catch (err) {
      _storeUnreadable = true;
      const reason = err instanceof Error ? err.message : "unreadable";
      return loadReadableParts(filePath, null, `could not be read (${reason}); saving is blocked until it can be read`);
    }
    let json;
    try {
      json = JSON.parse(raw);
    } catch (err) {
      const reason = err instanceof Error ? err.message : "malformed";
      return loadReadableParts(filePath, null, `could not be read (${reason})`);
    }
    const { migrated: parsed, removedTiers: migratedTiers } = migrateObsoleteTiers(json);
    if (!validPolicyStore(parsed)) return loadReadableParts(filePath, parsed, "failed validation");
    // A hand-edited file with no owner document passes validation but would
    // lock the owner and every API key out with 403s (an absent tier has no
    // policy). Setting a policy through the API refuses such a store, so only
    // a manual edit gets here.
    if (!Object.hasOwn(parsed, "owner")) return loadReadableParts(filePath, parsed, "has no owner document");
    // Likewise an owner document with no statements, or one that denies
    // settings:read or settings:write, which setPolicies() also refuses.
    if (ownerLockedOut(parsed)) {
      return loadReadableParts(filePath, parsed, "has an owner document that does not allow settings:read and settings:write, which would lock the owner out");
    }
    // setPolicies() refuses to save an owner-only grant to a lower tier, and
    // a stored file is held to the same list: each such tier gets a Deny for
    // exactly those actions and keeps the rest of its document as written.
    const narrowedTiers = denyOwnerOnlyActions(parsed);
    warnNarrowedTiers(filePath, narrowedTiers);
    _policies = parsed;
    if (migratedTiers.length || narrowedTiers.length) {
      // Fixed on disk too, not just in memory -- otherwise the same
      // stale document reappears (and re-logs this notice) on every
      // restart until an operator happens to re-save via Access Control.
      // Best-effort: if the write fails, this boot is still correct
      // (parsed already has the fix applied), just not yet durable.
      try { writePolicyFile(filePath, parsed); } catch (err) {
        console.warn(`Could not persist the fixed IAM policy at ${filePath}: ${err instanceof Error ? err.message : "unknown error"}. It will be re-fixed (harmlessly) on the next restart.`);
      }
    }
    // Dead patterns are reported, not rejected, so the operator's document
    // stays in force. setPolicies refuses them on save, so a stored file can
    // only acquire one by hand-editing. The caller logs this.
    return { source: "file", path: filePath, unknownActions: unknownActions(parsed), deprecatedActions: deprecatedActions(parsed), migratedTiers, narrowedTiers };
  }

  // Hardcoded fallback defaults
  _policies = DEFAULT_POLICIES;
  return { source: "defaults", unknownActions: [], deprecatedActions: [], migratedTiers: [] };
}

// Puts in force what can safely be read from a stored file that does not pass
// validation (`value` is null when nothing could be parsed). A lower tier never
// gets more than its own readable statements (readableTier()); owner gets the
// built-in owner policy, so the file can be repaired from Access Control. The
// file itself is left as it is until an operator saves.
function loadReadableParts(filePath, value, problem) {
  const docs = { owner: DEFAULT_POLICIES.owner };
  const notes = [];
  for (const tier of LOWER_TIERS) {
    const { statements, note } = readableTier(value?.[tier], tier);
    docs[tier] = { version: 1, tier, statements };
    if (note) notes.push(`"${tier}" ${note}`);
  }
  const names = value && !Array.isArray(value) ? Object.keys(value) : [];
  for (const name of names.filter((name) => name !== "owner" && !LOWER_TIERS.includes(name))) {
    notes.push(`"${name}" is not a recognised tier and was ignored`);
  }
  const narrowedTiers = denyOwnerOnlyActions(docs);
  const report = { unknownActions: unknownActions(docs), deprecatedActions: deprecatedActions(docs) };
  console.warn(
    `Stored IAM policy at ${filePath} ${problem}. Owner uses the built-in owner policy. ` +
    "Every other tier has only what could be read from its own stored document, and nothing if it has none. " +
    `${notes.length ? `Details: ${notes.join("; ")}. ` : ""}` +
    (_storeUnreadable
      ? "The file has not been changed, and saving is blocked until it can be read: fix the file or its permissions, then restart the console."
      : "The file has not been changed. Sign in as owner, then review and save Access Control.")
  );
  warnNarrowedTiers(filePath, narrowedTiers);
  _policies = docs;
  return { source: "partial", path: filePath, invalid: true, unreadable: _storeUnreadable, problem, ...report, migratedTiers: [], narrowedTiers };
}

// The statements of one lower tier's stored document that can be honoured
// without guessing, plus a note for the log when something was left out. An
// unreadable Allow pattern is dropped. A malformed document, or a statement
// that might restrict the tier and cannot be read (any effect other than Allow
// or Deny, or a Deny with an unreadable pattern), leaves the tier with nothing.
function readableTier(document, tier) {
  if (document === undefined) return { statements: [] };
  const nothing = { statements: [], note: "has no permissions because its document or one of its restrictions is unreadable" };
  if (!document || document.tier !== tier || !Array.isArray(document.statements)) return nothing;
  const statements = [];
  const dropped = [];
  for (const statement of document.statements) {
    const effect = statement?.Effect;
    if (effect !== "Allow" && effect !== "Deny") return nothing;
    const patterns = Array.isArray(statement.Action) ? statement.Action : [statement.Action];
    const readable = patterns.filter(isActionPattern);
    const unreadable = patterns.filter((pattern) => !isActionPattern(pattern));
    if (effect === "Deny" && unreadable.length) return nothing;
    dropped.push(...unreadable);
    if (readable.length) statements.push({ Effect: effect, Action: readable });
  }
  return { statements, note: dropped.length ? `lost these unreadable Allow entries: ${JSON.stringify(dropped)}` : "" };
}

function warnNarrowedTiers(filePath, narrowedTiers) {
  for (const { tier, actions } of narrowedTiers) {
    console.warn(
      `Stored IAM policy at ${filePath} grants "${actions.join('", "')}" to the "${tier}" tier, which is reserved for owner -- ` +
      `added an explicit Deny to the "${tier}" tier. Its other permissions are unchanged.`
    );
  }
}

// The one place the policy file is written. The first rewrite of an existing
// file keeps a copy of it. A file the console itself creates has no earlier
// version, which the marker records so a later save is not mistaken for one.
function writePolicyFile(filePath, docs) {
  const noOriginalMarker = `${filePath}.no-original`;
  if (!existsSync(filePath)) {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(noOriginalMarker, "The console created iam-policies.json; there was no earlier file to copy.\n", { mode: 0o600 });
  } else if (!existsSync(noOriginalMarker)) {
    const copy = keepOriginalCopy(filePath);
    if (copy) console.log(`Kept a copy of the original IAM policy file at ${copy} before rewriting it.`);
  }
  writeJsonAtomic(filePath, docs, 0o600);
}

let _allowedActions = {};

// A parameterized route (e.g. DELETE /api/bases/{baseId}) has no exact
// ROUTE_ACTIONS entry -- actionForRoute resolves it through one of three
// other tiers instead (see actions.js). bases:delete is the reason this
// enumerates all four: it exists only in REGEX_ACTIONS_BY_METHOD_PATTERN, so
// a version of this that only read ROUTE_ACTIONS would never surface it.
//
// CONTENT_CONDITIONAL_ACTIONS is the fifth source and the only one no route
// resolves to: those actions are decided from the request body inside the
// handler, so nothing in the four route tables above mentions them.
export function allKnownActions() {
  const actions = new Set(Object.values(ROUTE_ACTIONS));
  for (const [, action] of REGEX_ACTIONS) actions.add(action);
  for (const action of Object.values(REGEX_ACTIONS_BY_METHOD)) actions.add(action);
  for (const { action } of REGEX_ACTIONS_BY_METHOD_PATTERN) actions.add(action);
  for (const action of CONTENT_CONDITIONAL_ACTIONS) actions.add(action);
  return actions;
}

export function resolveAllowedActions(tier) {
  if (!tier) return [];
  if (_allowedActions[tier]) return _allowedActions[tier];

  const allActions = allKnownActions();
  const mockSession = { tier };
  const allowed = [];

  for (const action of allActions) {
    if (evaluate(mockSession, action)) {
      allowed.push(action);
    }
  }

  _allowedActions[tier] = allowed;
  return allowed;
}

export function getPolicy(tier, policies = null) {
  const store = policies || _policies || DEFAULT_POLICIES;
  return store[tier] || null;
}

export function getAllPolicies(policies = null) {
  const store = policies || _policies || DEFAULT_POLICIES;
  return { ...store };
}

// Every Action pattern that matches NO action in the catalog, as
// [{ tier, pattern }]. Dead weight in an Allow; a silent lie in a Deny.
// "Deny players:reset-progression" is the shape -- no route resolves to it
// (players:reset does), so it withholds nothing while the policy reads as safe.
//
// Removed names are NOT reported here: matchAction still honours them, so they
// are not dead. deprecatedActions() reports those, since the fix is migration
// rather than a typo.
//
// The test is "does this pattern match at least one real action", not "is this
// string in the catalog", so wildcards stay legal -- and it runs through the
// same matchAction the engine uses, so validation and runtime cannot disagree.
export function unknownActions(docs) {
  const known = [...allKnownActions()];
  const dead = [];
  for (const [tier, document] of Object.entries(docs || {})) {
    for (const statement of document?.statements || []) {
      const patterns = Array.isArray(statement.Action) ? statement.Action : [statement.Action];
      for (const pattern of patterns) {
        if (typeof pattern !== "string") continue;
        if (!known.some((action) => matchAction(pattern, action))) dead.push({ tier, pattern });
      }
    }
  }
  return dead;
}

// An area's other actions are only usable by a role that can already open the
// area, so a grant like server:stop without server:read is a dead end: the role
// gets a control on an area whose status it cannot read. The rule is
// mechanical, not a hand-kept table: for every action `<area>:<verb>` (or
// `<area>:<sub>:<verb>`) that is allowed, `<area>:read` must be allowed too
// WHEN that read action exists. Areas with no read action (community,
// admin:broadcast) are unaffected. It runs through the same evaluate() the
// engine uses, so Deny statements and wildcards are honoured.
//
// Checked on SAVE only, like deprecatedActions(): a stored document keeps
// working through an upgrade; the operator fixes it on their next edit.
export function missingPrerequisites(docs) {
  const known = [...allKnownActions()];
  const knownSet = new Set(known);
  const missing = [];
  for (const tier of Object.keys(docs || {})) {
    const byRead = new Map();
    for (const action of known) {
      const cut = action.lastIndexOf(":");
      if (cut < 0) continue;
      const read = `${action.slice(0, cut)}:read`;
      if (read === action || !knownSet.has(read)) continue;
      if (!evaluate({ tier }, action, docs) || evaluate({ tier }, read, docs)) continue;
      if (!byRead.has(read)) byRead.set(read, []);
      byRead.get(read).push(action);
    }
    for (const [read, actions] of byRead) missing.push({ tier, read, actions });
  }
  return missing;
}

export function setPolicies(docs, repoRoot = null) {
  if (_storeUnreadable) {
    return { ok: false, code: POLICY_STORE_UNREADABLE, error: "The stored policy file could not be read; fix the file or its permissions and restart before saving." };
  }
  const badPattern = invalidActionPattern(docs);
  if (badPattern !== null) {
    return { ok: false, error: `Action pattern "${badPattern}" is not valid: use lowercase letters, digits, ':' and '-', with '*' as the only wildcard.` };
  }
  // Checked BEFORE validPolicyStore(): loadPolicies() migrates an obsolete tier
  // out of a STORED file automatically (an operator never asked for that
  // load to happen, so silently dropping the dead document is the least
  // surprising behavior) -- but setPolicies() is a deliberate, operator-
  // initiated SAVE, most plausibly reached by pasting raw JSON from an old
  // export/backup into the IAM editor's JSON tab. Silently stripping data
  // out from under an explicit save would be its own surprise; instead,
  // refuse with a specific, actionable message -- mirroring the existing
  // deprecatedActions() pattern below -- instead of validPolicyStore()'s
  // generic "must contain valid tier documents", which names nothing an
  // operator could act on.
  const obsoleteTiers = docs && typeof docs === "object" && !Array.isArray(docs)
    ? Object.keys(docs).filter((tier) => OBSOLETE_TIERS.has(tier))
    : [];
  if (obsoleteTiers.length) {
    return {
      ok: false,
      error: `The "${obsoleteTiers.join('", "')}" tier is no longer recognized (folded into "player"). Remove it from the document before saving.`,
      obsoleteTiers,
    };
  }
  if (!validPolicyStore(docs)) {
    return { ok: false, error: "Policies must contain valid tier documents and Allow/Deny statements." };
  }
  // settings:read gates GET /api/settings and GET /api/settings/iam/policies --
  // an owner document that kept settings:write but lost settings:read would
  // pass a settings:write check alone yet be unable to load the IAM editor or
  // Settings panel at all to fix its own mistake.
  if (ownerLockedOut(docs)) {
    return { ok: false, error: "The owner policy must retain settings:read and settings:write access." };
  }
  // Both checks REFUSE rather than warn. A save that "succeeded with warnings"
  // is how an operator ends up believing a restriction is in force when it is
  // not.
  //
  // Deprecated names are refused on save even though matchAction still honours
  // them at evaluation time. That asymmetry is deliberate: a stored document
  // keeps its meaning through an upgrade, and the operator migrates on their
  // next edit instead of the console refusing to start. The message names the
  // successors so the edit is mechanical.
  const deprecated = deprecatedActions(docs);
  if (deprecated.length) {
    const listed = deprecated
      .map(({ tier, pattern, successors }) => `${tier}: ${pattern} (now ${successors.join(", ")})`)
      .join("; ");
    return {
      ok: false,
      error: `These actions were split and no longer exist. Name the actions you actually want instead: ${listed}.`,
      deprecatedActions: deprecated
    };
  }

  const dead = unknownActions(docs);
  if (dead.length) {
    const listed = dead.map(({ tier, pattern }) => `${tier}: ${pattern}`).join(", ");
    return {
      ok: false,
      error: `These actions do not exist and would have no effect: ${listed}. The Permissions tab lists every valid action.`,
      unknownActions: dead
    };
  }

  const unmet = missingPrerequisites(docs);
  if (unmet.length) {
    const listed = unmet
      .map(({ tier, read, actions }) => `${tier}: grant ${read} first, or remove ${actions.slice(0, 4).join(", ")}${actions.length > 4 ? ` and ${actions.length - 4} more` : ""}`)
      .join("; ");
    return {
      ok: false,
      error: `A role cannot be given actions in an area it cannot open. ${listed}.`,
      missingPrerequisites: unmet
    };
  }

  // Crown-jewel actions (settings:*, database mutation/export, updates:apply,
  // backups:restore/import, addons:install/update, players:mutate, the
  // economy actions, etc. -- see CROWN_JEWEL_DENY_ACTIONS) must never resolve
  // to allowed for any tier but owner, except the ones the shipped Admin tier
  // holds (ADMIN_HELD_CROWN_ACTIONS, checked for Admin only), no matter how the JSON got there --
  // an Allow that reaches one, a removed Deny, or both at once. Only owner
  // can save policies at all (settings:write is itself a crown jewel), so
  // this is specifically a backstop against an owner *accidentally* granting
  // one to a lower tier while hand-editing the JSON tab.
  //
  // CROWN_JEWEL_DENY_ACTIONS entries are PATTERNS (one of them, "settings:*",
  // is a wildcard), not necessarily real, concrete actions -- evaluate()
  // expects a concrete action to test against a tier's own patterns, so
  // calling evaluate({tier}, "settings:*", docs) directly checks whether the
  // tier's OWN statements contain a pattern matching the literal string
  // "settings:*" (they never do), not whether the tier can reach any real
  // settings:* action. That silently let a tier through if it was granted a
  // specific concrete action under a wildcard crown-jewel entry (e.g. a bare
  // "settings:write" Allow, with no wildcard anywhere in sight).
  // Fix: expand every crown-jewel PATTERN against the real action catalog
  // first, then evaluate() each matched CONCRETE action -- mirroring the
  // same expand-then-evaluate shape resolveAllowedActions() already uses.
  const leak = crownJewelLeak(docs);
  if (leak) {
    return { ok: false, error: `The ${leak.tier} policy would grant "${leak.action}", a crown-jewel action reserved for owner. Add an explicit Deny for it, or remove the Allow that reaches it.` };
  }
  if (repoRoot) writePolicyFile(resolve(repoRoot, "runtime/generated/iam-policies.json"), docs);
  _policies = docs;
  _allowedActions = {};
  return { ok: true, policies: getAllPolicies() };
}

function validPolicyStore(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const tiers = Object.keys(value);
  if (!tiers.length || tiers.some((tier) => tier !== "owner" && !LOWER_TIERS.includes(tier))) return false;
  return tiers.every((tier) => {
    const document = value[tier];
    if (!document || document.tier !== tier || !Array.isArray(document.statements)) return false;
    return document.statements.every((statement) => {
      if (!statement || !["Allow", "Deny"].includes(statement.Effect)) return false;
      const actions = Array.isArray(statement.Action) ? statement.Action : [statement.Action];
      return actions.length > 0 && actions.every(isActionPattern);
    });
  });
}

function isActionPattern(value) {
  return typeof value === "string" && ACTION_PATTERN.test(value);
}

// ---- Default policies (mirror the CAPABILITY_BY_TIER ladder) ----

// "Crown jewel" actions that must stay unreachable by every tier below Owner,
// except the ones the shipped Admin tier holds (ADMIN_HELD_CROWN_ACTIONS, which
// Admin's own Deny block leaves out), even if that tier's own Allow list is edited/widened later via the Access
// Control UI. Originally only Admin carried this Deny block (Admin's own Allow
// list is broad enough that a future widening edit is plausible); Moderator/
// Player's Allow lists don't touch any of these today either, but
// nothing stops an operator from widening THEIR Allow list too -- and unlike
// Admin, they had no backstop if that happened. Every non-owner tier now
// carries the identical Deny, purely as defense-in-depth: a no-op today
// against each tier's current Allow list, protective if one is ever widened.
const CROWN_JEWEL_DENY_ACTIONS = [
  "settings:*",                                     // IAM policies, admin password, port, recovery codes
  "server:write-credentials",                       // Funcom game-server token + server IP change
  "database:write-config", "database:mutate",       // DB password + direct table edits
  // The raw SQL console, POST /api/database/query. database:execute is its
  // write half: without that denial the two above are decorative, since the
  // route takes UPDATE/DELETE/DROP as readily as SELECT. database:query is
  // the route itself; lower tiers get the table browser (database:read).
  //
  // Redundant against the shipped Allow lists, which name neither. They are
  // here for the plausible tidy-up that widens an Allow to database:*.
  // Pinned by "the deny survives a widened allow list" in
  // databaseQueryAuthz.test.js.
  "database:query", "database:execute",
  // The add-on bridge acts with the installed add-on's approved permissions,
  // which include item grants and database writes.
  "addons:bridge",
  // Putting items into the world by way of a storage container or a base, and
  // running a care-package grant cycle: the same outcome as players:give-item
  // and carepackage:grant below.
  "storage:mutate",
  "bases:give-item", "bases:fill-item", "bases:add-item",
  "carepackage:scan",
  // A system backup is not a bigger database backup. The archive holds
  // runtime/secrets (the console's own admin password, the session
  // secret, api-keys.json) and runtime/generated/iam-policies.json, and
  // a restore overwrites both wholesale. Without these three, "backups:*"
  // above quietly hands every non-owner tier every credential owner has:
  //   download-system  -- create with a passphrase you chose, download,
  //                       decrypt at leisure.
  //   import-system    -- upload an archive with a rewritten
  //   restore-system      iam-policies.json, then apply it.
  // That defeats the settings:* and database:* denials in this very
  // list, so it has to be denied here rather than left to the wildcard.
  //
  // create-system and delete-system stay grantable: taking and pruning
  // archives is ordinary custodial work, and neither reads an archive
  // back nor writes one into the host.
  "backups:download-system",
  "backups:import-system",
  "backups:restore-system",
  // Choosing the key for every future scheduled archive is the same
  // custody decision as the three above, even though it is never read back.
  "backups:set-system-passphrase",
  // Connects to a database host of the caller's choosing and rewrites
  // characters and bases: owner custody, like the system archive above.
  "backups:import-transfer",
  "database:export",                                // full DB dump = whole-database exfiltration
  "admin:transfer-settings:write",                  // character/server-transfer policy (identity + economy)
  "updates:apply", "updates:fix", "updates:repair", // deploying / altering the running code
  "backups:restore", "backups:import",              // irreversible DB overwrite / untrusted import
  "addons:install", "addons:update",                // third-party code into the console process
  "setup:write",                                    // first-run provisioning
  // The economy/progression successors of the old players:mutate bucket --
  // NOT the bare "players:mutate" alias itself, which would also catch
  // players:moderate/players:teleport via REMOVED_ACTION_ALIASES successor
  // matching (matchAction()) and deny admin/moderator the individual-player
  // moderation both are explicitly granted above.
  "players:give-item", "players:grant", "players:reset",
  "players:delete-item", "players:edit-item", "players:repair", "players:recover",
  // The fail-closed catch-all sentinel itself (see actions.js's *:unclassified
  // sentinels) -- also a crown jewel: an unnamed future players route must
  // stay owner-only even if a lower tier's Allow is later widened.
  "players:unclassified",
  "carepackage:grant", "carepackage:write-config",  // minting in-game value
  // The bare "exchange:market" pattern is deliberately NOT listed: it is
  // read-only (actions.js: every route it resolves is a GET, plus one
  // explicitly read-only POST .../buyback/probe; apiKeyScopes.js's own
  // EXTRA_READ_ACTIONS documents this and grants it to a key's exchange:"read"
  // scope), and enforcing the crown-jewel check on it would break that
  // read-reachable design. Only the write/economy-seeding half stays
  // owner-only.
  "exchange:market-write",
  // #711 follow-up: omitted despite apiKeyScopes.js's parallel KEY_DENIED_ACTIONS
  // already treating backups:restore/import/delete as owner-only-equivalent for
  // API keys. Without it, an owner who later widens a non-owner tier's Allow to
  // "backups:*" (a plausible tidy-up this file's own comments warn against for
  // other entries) would silently gain mass-deletion of every backup.
  "backups:delete",
];

// Crown-jewel actions the shipped Admin tier still holds because upstream main's
// Admin held them and main's tests pin it: owner and admin reach every players:
// action (actionSplits.test.js), the base container Give, Fill and Add routes and
// the Storage Give (giveFillAddAccess.test.js), the SQL console and database
// export (databaseQueryAuthz.test.js). Moderator and Player never hold them, and
// the other crown-jewel actions (settings, credentials, updates, system
// backups, add-on deployment, care package, market and transfer settings,
// database writes) stay owner-only for Admin as well. Admin is the only tier
// this applies to: the save-time backstop and the on-load Deny below leave
// these alone for Admin and for no other tier.
const ADMIN_HELD_CROWN_ACTIONS = [
  "storage:mutate",
  "bases:give-item", "bases:fill-item", "bases:add-item",
  "players:give-item", "players:grant", "players:reset",
  "players:delete-item", "players:edit-item", "players:repair", "players:recover",
  "players:unclassified",
  "database:query", "database:export",
];

// Whether `tier` may not hold `action` (a crown-jewel action, less what Admin holds).
export function isOwnerOnlyAction(tier, action) {
  return crownJewelActionSet().has(action) && !(tier === "admin" && ADMIN_HELD_CROWN_ACTIONS.includes(action));
}

// The crown-jewel actions that tier may not hold: all of them, less the ones
// the shipped Admin tier holds.
function ownerOnlyActionsFor(tier) {
  const all = crownJewelActionSet();
  return tier === "admin" ? [...all].filter((action) => !ADMIN_HELD_CROWN_ACTIONS.includes(action)) : [...all];
}

let _crownJewelActionSet = null;

// The real, concrete actions from the catalog that CROWN_JEWEL_DENY_ACTIONS'
// patterns match. Memoized like apiKeyScopes.js's actionsByNamespace() cache
// -- the catalog is static for the life of the process, and every caller
// below needs this same expand-then-evaluate result (see setPolicies()'s own
// comment for why a pattern cannot be checked directly).
function crownJewelActionSet() {
  if (_crownJewelActionSet) return _crownJewelActionSet;
  _crownJewelActionSet = new Set(
    [...allKnownActions()].filter((action) =>
      CROWN_JEWEL_DENY_ACTIONS.some((pattern) => matchAction(pattern, action))
    )
  );
  return _crownJewelActionSet;
}

// Whether `action` is in the crown-jewel set. Nothing in src calls this: API keys
// do not use it (apiKeyScopes.js's KEY_DENIED_ACTIONS is the whole key-side deny),
// and tiered sessions are decided by the tier policies and the backstop above. It
// stays exported for tests that pin the set. The set is owner-only for Moderator
// and Player; Admin holds the ADMIN_HELD_CROWN_ACTIONS part of it.
export function isCrownJewelAction(action) {
  return crownJewelActionSet().has(action);
}

// Appends a Deny to each lower tier of `docs` (in place) that reaches an
// owner-only action, naming exactly the actions it reaches, and returns
// [{ tier, actions }] for the tiers it changed. Used on load; a save is refused
// instead (crownJewelLeak()).
function denyOwnerOnlyActions(docs) {
  const changed = [];
  for (const tier of LOWER_TIERS) {
    if (!docs[tier]) continue;
    const actions = ownerOnlyActionsFor(tier).filter((action) => evaluate({ tier }, action, docs));
    if (!actions.length) continue;
    docs[tier] = { ...docs[tier], statements: [...docs[tier].statements, { Effect: "Deny", Action: actions }] };
    changed.push({ tier, actions });
  }
  return changed;
}

// The first crown-jewel action a non-owner tier's OWN statements resolve to
// allowed, or null. setPolicies() refuses such a save.
function crownJewelLeak(docs) {
  for (const tier of LOWER_TIERS) {
    if (!docs[tier]) continue;
    for (const action of ownerOnlyActionsFor(tier)) {
      if (evaluate({ tier }, action, docs)) return { tier, action };
    }
  }
  return null;
}

// Exported so a test can assert what the tier ladder SHIPS, independently of
// whatever a previous test left in the mutable store -- setPolicies(null) is
// rejected rather than a reset, so an assertion that relies on it is vacuous.
export const DEFAULT_POLICIES = {
  owner: {
    version: 1,
    tier: "owner",
    statements: [
      { Effect: "Allow", Action: "*" }
    ]
  },

  // ADMIN -- "operate the live server and moderate players." The shipped
  // defaults match upstream main wherever its tests or documents pin them (every
  // players: and guilds: action, the item Give, Fill and Add routes, base backup
  // files and settings, the SQL console and export); the rest of the owner-only
  // hardening below (settings, credentials, updates, system backups, add-on
  // deployment, care package, market, transfer settings) is this stack's own.
  // Admin does keep a few small stored things, all
  // named below: the MOTD, announcements and login messages, map-chat messages
  // and their schedules (admin:map-chat), the weekly image-cleanup schedule
  // (server:storage-cleanup) and clearing the admin action history
  // (admin:history:clear). Deliberately over-restrictive: admin holds an EXPLICIT allow
  // list, so any capability added to the catalog later defaults to owner-only
  // until an operator grants it; and a Deny block keeps the crown-jewel actions
  // unreachable even if a future edit widens the allow list. Everything an admin
  // lacks -- all *:write-config, credentials, update/addon deployment,
  // destructive backup/data ops, and the economy -- is owner-only by design.
  // Loosen per-deployment via the Access Control editor (tracked for revision).
  admin: {
    version: 1,
    tier: "admin",
    statements: [
      { Effect: "Allow", Action: "community:suggest-translation" },
      { Effect: "Allow", Action: [
        // Server lifecycle -- no config write. server:storage-cleanup also covers
        // saving the weekly cleanup schedule (POST /api/server/storage/cleanup-schedule).
        "server:read", "server:start", "server:stop", "server:restart",
        "server:restart-service", "server:network-fix", "server:storage-cleanup",
        // Player moderation -- act on an individual griefer + mass kick
        // Every players: action, as on upstream main (owner and admin reach all of them).
        "players:*",
        // Live-ops -- bring a map shard up/down + in-world moderation movement
        "maps:read", "maps:spawn", "maps:despawn", "maps:teleport", "maps:restart", "maps:reconcile",
        // Communications / moderation tooling. admin:map-chat also covers the
        // map-chat schedules, and admin:history:clear empties the admin action history.
        "admin:broadcast", "admin:broadcast-shutdown", "admin:map-chat",
        "admin:motd:read", "admin:motd:write",
        "admin:announcements:read", "admin:announcements:write",
        "admin:player-login-messages:read", "admin:player-login-messages:write",
        "admin:history:read", "admin:history:clear",
        "admin:transfer-settings:read", "admin:items:read",
        "admin:vehicles:read", "admin:skills:read",
        // Read-only visibility across the console
        "logs:read", "chat:read",
        "bases:read", "blueprints:read", "carepackage:read", "deepdesert:read", "exchange:read",
        "guilds:*",        // every guilds: action, as on upstream main
        "landsraad:read", "sietches:read", "storage:read", "vehicles:read",
        // Held as on upstream main: base backup files, base settings, and the
        // item Give, Fill and Add routes (container and Storage).
        "bases:import-backup", "bases:edit-backup", "bases:delete-backup", "bases:export-backup",
        "bases:write-config", "bases:give-item", "bases:fill-item", "bases:add-item",
        "storage:mutate",
        "database:read", "database:query", "database:export",  // table browser, SQL console and export; writing SQL (database:execute) stays denied
        "updates:check", "updates:read", "updates:self-check",
        "backups:create", "backups:create-system", "backups:delete-system", "backups:read",
        "setup:read",
        "addons:read",
        "addons:testing",  // Addon Testing is limited to owner and admin browser sessions (canTestAddons in server.js)
        "realtime:read",   // upstream v1.4.51 grants admin the realtime feed; read is its only action
      ]},
      // A database download needs a deliberate grant on top of backup read access;
      // the default admin tier does not hold it (denies win).
      { Effect: "Deny", Action: [...CROWN_JEWEL_DENY_ACTIONS.filter((action) => !ADMIN_HELD_CROWN_ACTIONS.includes(action)), "backups:download-database"] }
    ]
  },

  // MODERATOR -- live moderation only: read everything, talk to players, and act
  // on individual griefers (kick/ban/teleport). No config, no economy, nothing
  // destructive. admin:map-chat also covers creating and editing map-chat
  // schedules, which are stored.
  moderator: {
    version: 1,
    tier: "moderator",
    statements: [
      { Effect: "Allow", Action: "community:suggest-translation" },
      { Effect: "Allow", Action: [
        "server:read", "maps:read", "sietches:read", "deepdesert:read",
        "players:read", "players:kick-all",
        "guilds:read", "bases:read", "storage:read", "blueprints:read",
        "vehicles:read", "exchange:read", "logs:read", "landsraad:read",
        "admin:broadcast", "admin:map-chat",
      ]},
      { Effect: "Deny", Action: CROWN_JEWEL_DENY_ACTIONS }
    ]
  },

  // PLAYER -- a tight read-only self-service view: Home (server health), their
  // own character, their guild and its roster, the bases/vehicles/storage they
  // own (permission rank 1 only). Deliberately does NOT
  // include the broad game-world reads (blueprints/exchange/landsraad/sietches/
  // deepdesert) an operator does not want ordinary players browsing.
  // These grants are tier-wide, so they are NOT the scoping: playerScope.js is a
  // deny-by-default route allowlist applied after this policy, and the handlers
  // it admits scope every result to the caller. Hiding the tabs a player
  // cannot use is cosmetic and lives in the web app.
  player: {
    version: 1,
    tier: "player",
    statements: [
      { Effect: "Allow", Action: "community:suggest-translation" },
      { Effect: "Allow", Action: [
        "server:read",   // Home: performance / readiness / health
        "players:read",  // Players (the handlers return only the caller's own character)
        "guilds:read",   // Guilds (the caller's own guild and its roster)
        "bases:read",    // Bases (rank-1 owned only; playerScope.js allows the list route alone)
        "vehicles:read", // Vehicles (owned only)
        "storage:read",  // Storage (owned only)
      ]},
      { Effect: "Deny", Action: CROWN_JEWEL_DENY_ACTIONS }
    ]
  },
};

// The retired Observer tier's shipped document on upstream main, kept as a read-only reference and nothing else:
// it is not enumerable, so it is not a tier (not in the store, not offered, not saved, not evaluated for any
// session, and "observer" stays an unrecognized tier). Upstream main's tests read DEFAULT_POLICIES.observer to
// check that the old tier holds none of the item Give, Fill and Add actions, so the document stays addressable.
Object.defineProperty(DEFAULT_POLICIES, "observer", {
  enumerable: false,
  value: Object.freeze({
    version: 1,
    tier: "observer",
    statements: Object.freeze([
      Object.freeze({ Effect: "Allow", Action: "community:suggest-translation" }),
      Object.freeze({ Effect: "Allow", Action: Object.freeze([
        "server:read", "maps:read", "sietches:read", "deepdesert:read", "players:read", "guilds:read",
        "bases:read", "storage:read", "blueprints:read", "vehicles:read", "exchange:read", "landsraad:read"
      ]) })
    ])
  })
});
