// Give Multiple Items: plan every item before the first grant, then grant.
//
// planPlayerItemGrant holds every refusal that can be known before a write: the item cannot be resolved or is
// ambiguous, an event cosmetic, a grade 0 physical schematic for an offline player, a graded or augmented item with no
// actor id, a bad item or augment grade, and an augmented item for an online player. runGiveItemsSet plans each item
// in order, checks its augments against the item, and only when all of them pass grants them one at a time. A refusal
// at any position answers 400 with failedIndex and no results, and nothing is granted.
//
// A refusal that only the write can find (a full inventory, a database error) still happens after the items before it
// were granted: the set then answers 207 with one result per item. Those are the only partial sets left.
import { isDirectCustomizationUnlock, itemIsRankedSchematic, itemIsSchematic, itemRequiresDatabaseGrant, resolveCatalogItem } from "./adminCatalog.js";
import { preflightItemAugments } from "./duneDb.js";

export function validateGrantGrade(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || Math.trunc(n) !== n || n < 0 || n > 5) throw new Error("Expected item grade 0-5");
  return n;
}

export function validateAugmentGrantGrade(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || Math.trunc(n) !== n || n < 1 || n > 5) throw new Error("Expected augment grade 1-5");
  return n;
}

// ctx: { repoRoot, mockMode }. Throws on any refusal; returns what the grant needs.
export function planPlayerItemGrant(ctx, playerId, item, target) {
  const resolved = item.itemId ? resolveCatalogItem(ctx.repoRoot, { itemId: item.itemId }) : resolveCatalogItem(ctx.repoRoot, item);
  if (isDirectCustomizationUnlock(resolved)) throw new Error("Event cosmetics must be unlocked from Customizations while the player is offline.");
  // The write refuses these too (quantity 1-1000000, a plain item id or name); finding them here keeps the set whole.
  const quantity = Number(item.quantity ?? 1);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000000) throw new Error("Expected quantity as an integer 1-1000000");
  if (resolved.itemId ? !/^[A-Za-z0-9_./:&-]{1,240}$/.test(String(resolved.itemId).trim()) : !String(item.itemName || "").trim() || String(item.itemName).length > 200 || /[\r\n]/.test(String(item.itemName))) {
    throw new Error(resolved.itemId ? "Invalid item id" : "Invalid item name");
  }
  const operation = resolved.itemId ? "adminGiveItemId" : "adminGiveItem";
  const hasExplicitGrade = item.quality !== undefined || item.grade !== undefined;
  const selectedGrade = hasExplicitGrade ? validateGrantGrade(item.quality ?? item.grade) : undefined;
  const selectedAugmentGrade = item.augmentQuality === undefined ? 1 : validateAugmentGrantGrade(item.augmentQuality);
  const schematic = itemIsSchematic(resolved);
  const rankedSchematic = itemIsRankedSchematic(resolved, selectedGrade);
  const usesDatabaseGrant = rankedSchematic || (!schematic && (!target.online || (selectedGrade !== undefined && selectedGrade > 0) || itemRequiresDatabaseGrant(resolved) || (item.augments && item.augments.length > 0)));
  const databaseGrade = hasExplicitGrade ? selectedGrade : 0;
  const payload = {
    playerId: target.actionId || playerId,
    itemId: resolved.itemId,
    itemName: item.itemName,
    quantity: item.quantity ?? 1,
    quality: hasExplicitGrade ? selectedGrade : undefined,
    durability: 1,
    augments: item.augments || [],
    augmentQuality: selectedAugmentGrade
  };
  if (schematic && !rankedSchematic && !ctx.mockMode && !target.online) {
    throw new Error("Grade 0 physical schematic grants require the player to be online so delivery can be verified by the game server. Grades 1-5 use the database grant path.");
  }
  if (usesDatabaseGrant) {
    if (!ctx.mockMode && !target.actorId) throw new Error("A database actor ID is required to grant graded items, schematics, and augments");
    if (!ctx.mockMode && payload.augments.length > 0 && target.online) {
      throw new Error("Pre-augmented item grants require the player to be offline. Grade 0 items with no augments can be granted while the player is online. Item Grades 1-5 or Augment Grades 1-5 require the player to be offline.");
    }
  }
  return { resolved, operation, hasExplicitGrade, selectedGrade, selectedAugmentGrade, schematic, rankedSchematic, usesDatabaseGrant, databaseGrade, payload };
}

// grant(playerId, item, target, plan) does one write. redact cleans an error message for the response.
// refreshTarget() (optional) reads the player's grant target again: once after the plan, and again before each
// database grant of an augmented item, because a player who logs in during a long set must not receive augmented
// items while online. Items without augments are not re-read: a player who logs in during the set still receives them
// through the database grant, as before this change. A change of online state or actor id seen after the plan re-plans the whole set, so it is still
// all-or-nothing.
export async function runGiveItemsSet({ ctx, playerId, items, target, grant, redact = (message) => message, refreshTarget = null }) {
  const planAll = (current) => {
    const plans = [];
    for (const [index, item] of items.entries()) {
      try {
        const plan = planPlayerItemGrant(ctx, playerId, item, current);
        // preflightItemAugments also checks the augments against the item; its online check repeats the one in the plan.
        if (plan.payload.augments.length > 0 || plan.hasExplicitGrade) {
          preflightItemAugments([{ index, templateId: plan.resolved.itemId || "", augments: item.augments, quality: item.quality ?? item.grade, augmentQuality: item.augmentQuality }], { targetOnline: !ctx.mockMode && Boolean(current.online) });
        }
        plans.push(plan);
      } catch (error) {
        const message = error?.itemIndex !== undefined
          ? error.message
          : `Item ${index + 1} (${item?.itemId || item?.itemName || "unnamed item"}): ${error?.message || "the item was refused."} Nothing was granted.`;
        return { refusal: { status: 400, refused: true, error: redact(message), body: { ok: false, error: redact(message), failedIndex: index, results: [] }, results: [] } };
      }
    }
    return { plans };
  };
  let current = target;
  let planned = planAll(current);
  if (planned.refusal) return planned.refusal;
  if (refreshTarget) {
    let fresh;
    try {
      fresh = await refreshTarget();
    } catch (error) {
      // Nothing has been granted yet, so the set is refused whole and the caller audits it like any other refusal.
      // A read that failed because the player is gone keeps its own status; any other failure is a server fault.
      const message = redact(`The player's online state could not be read (${error?.message || "database error"}), so the set was refused. Nothing was granted.`);
      const status = Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode <= 599 ? error.statusCode : 503;
      return { status, refused: true, error: message, body: { ok: false, error: message, results: [] }, results: [] };
    }
    if (Boolean(fresh?.online) !== Boolean(current.online) || String(fresh?.actorId ?? "") !== String(current.actorId ?? "")) {
      current = fresh;
      planned = planAll(current);
      if (planned.refusal) return planned.refusal;
    }
  }
  const { plans } = planned;
  const results = [];
  for (const [index, item] of items.entries()) {
    try {
      let itemTarget = current;
      if (refreshTarget && !ctx.mockMode && plans[index].usesDatabaseGrant && plans[index].payload.augments.length > 0) {
        itemTarget = await refreshTarget();
        if (itemTarget?.online) throw new Error("The player came online while the set was being granted, so this augmented item was not granted.");
        if (String(itemTarget?.actorId ?? "") !== String(current.actorId ?? "")) throw new Error("The player's character changed while the set was being granted, so this augmented item was not granted.");
      }
      results.push({ index, ...(await grant(playerId, item, itemTarget, plans[index])) });
    } catch (error) {
      results.push({ index, ok: false, item, error: redact(error?.message || "Unexpected error.") });
    }
  }
  const ok = results.every((result) => result.ok);
  const clampMessages = results
    .map((entry) => (entry?.result?.clamped && entry?.result?.message ? String(entry.result.message) : null))
    .filter(Boolean);
  return { status: ok ? 200 : 207, refused: false, ok, results, body: { ok, results, message: clampMessages.length > 0 ? clampMessages.join(" ") : undefined } };
}

// The give-items route with its dependencies passed in, so a test can run it with a spy grant.
export async function handleGiveItems(deps, req, res, path) {
  const body = await deps.readJson(req);
  const playerId = decodeURIComponent(path.split("/")[3]);
  if (!Array.isArray(body.items)) {
    if (!deps.applyMutationRateLimit(req, res, "players.give-items")) return;
    await deps.resolvePlayerGrantTarget(playerId);
    return deps.task(req, res, "admin", "adminGiveItems", { ...body, playerId });
  }
  if (body.items.length < 1 || body.items.length > 25) return deps.json(res, 400, { error: "Give Multiple Items requires 1-25 items" });
  if (!deps.applyMutationRateLimit(req, res, "players.give-items")) return;
  const target = await deps.resolvePlayerGrantTarget(playerId);
  const outcome = await runGiveItemsSet({
    ctx: deps.grantContext, playerId, items: body.items, target, grant: deps.grant, redact: deps.redact,
    refreshTarget: () => deps.resolvePlayerGrantTarget(playerId)
  });
  const friendly = body.historyFriendly || "Grant Items";
  if (outcome.refused) {
    deps.audit("players.give-items", { playerId, count: body.items.length, ok: false, error: outcome.body.error, failedIndex: outcome.body.failedIndex, items: body.items.map((entry) => entry?.itemId || entry?.itemName || "") });
    if (body.historyScope === "admin-tools") {
      deps.recordAdminHistory({ command: "web-hydrate-all", target: "all", friendly, path: "players.give-items", result: "failed", message: `${friendly} for ${playerId} was refused before anything was granted` });
    }
    return deps.json(res, outcome.status, outcome.body);
  }
  deps.audit("players.give-items", { playerId, count: body.items.length, ok: outcome.ok, results: outcome.results });
  if (body.historyScope === "admin-tools") {
    deps.recordAdminHistory({ command: "web-hydrate-all", target: "all", friendly, path: "players.give-items", result: outcome.ok ? "published" : "failed", message: `${friendly} for ${playerId}` });
  }
  // A clamped grant (per-item stack limit x free-slot budget, issue #430) reaches the operator through body.message.
  return deps.json(res, outcome.status, outcome.body);
}
