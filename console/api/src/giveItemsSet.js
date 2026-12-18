// Plan each item, recheck the player and validate the entire backpack demand
// before sending anything. Database-only sets roll back as a unit. A live
// command cannot be rolled back, so mixed/live failures report per-item results.
import { isDirectCustomizationUnlock, itemIsRankedSchematic, itemIsSchematic, itemRequiresDatabaseGrant, resolveCatalogItem } from "./adminCatalog.js";
import { checkPlayerGrantCapacity, itemTakesGrade, preflightItemAugments } from "./duneDb.js";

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

// ctx: { repoRoot, mockMode, db }. Throws on any refusal; returns what the grant needs.
export function planPlayerItemGrant(ctx, playerId, item, target) {
  const resolved = item.itemId ? resolveCatalogItem(ctx.repoRoot, { itemId: item.itemId }) : resolveCatalogItem(ctx.repoRoot, item);
  if (isDirectCustomizationUnlock(resolved)) throw new Error("Event cosmetics must be unlocked from Customizations while the player is offline.");
  // The write refuses a quantity outside 1-1000000 too; finding it here keeps the set whole. (An item id of a bad form is
  // already refused by resolveCatalogItem.)
  const quantity = Number(item.quantity ?? 1);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000000) throw new Error("Expected quantity as an integer 1-1000000");
  const operation = resolved.itemId ? "adminGiveItemId" : "adminGiveItem";
  const hasExplicitGrade = item.quality !== undefined || item.grade !== undefined;
  const requestedGrade = hasExplicitGrade ? validateGrantGrade(item.quality ?? item.grade) : undefined;
  const gradeIgnored = requestedGrade > 0 && resolved.itemId && !itemTakesGrade(resolved.itemId) ? requestedGrade : undefined;
  const selectedGrade = gradeIgnored ? 0 : requestedGrade;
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
  return { resolved, operation, hasExplicitGrade, gradeIgnored, selectedGrade, selectedAugmentGrade, schematic, rankedSchematic, usesDatabaseGrant, databaseGrade, payload };
}

// grant(playerId, item, target, plan) does one write. redact cleans an error message for the response.
// refreshTarget() (optional) reads the player's grant target again: once after the plan, and again before each
// database grant of an augmented item, because a player who logs in, or whose character is replaced, during a long set must not receive augmented
// items. Items without augments keep the target of the plan (accepted: the window is the length of one set). Items without augments are not re-read: a player who logs in during the set still receives them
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
  const database = !ctx.mockMode && ctx.db;
  // Database-only sets hold the backpack lock through every insert. Never
  // keep that lock open across a game command. Live checks are best effort.
  const deliver = async (transaction) => {
    if (database) {
      await checkPlayerGrantCapacity(transaction || database, current.actorId, plans.map(({ resolved, payload }) => ({
        templateId: resolved.itemId || payload.itemName, quantity: payload.quantity
      })), Boolean(transaction));
    }
    const results = [];
    for (const [index, item] of items.entries()) {
      try {
        let itemTarget = current;
        if (refreshTarget && !ctx.mockMode && plans[index].usesDatabaseGrant && plans[index].payload.augments.length > 0) {
          itemTarget = await refreshTarget();
          if (itemTarget?.online) throw new Error("The player came online while the set was being granted, so this augmented item was not granted.");
          if (String(itemTarget?.actorId ?? "") !== String(current.actorId ?? "")) throw new Error("The player's character changed while the set was being granted, so this augmented item was not granted.");
        }
        const plan = plans[index];
        const outcome = await grant(playerId, item, itemTarget, transaction ? { ...plan, transaction } : plan);
        if (transaction && !outcome.ok) throw new Error(outcome.error || "Database grant failed.");
        results.push({ index, ...outcome });
      } catch (error) {
        if (transaction) throw error;
        results.push({ index, ok: false, item, error: redact(error?.message || "Unexpected error.") });
      }
    }
    return results;
  };
  let results;
  try {
    results = database && plans.every(plan => plan.usesDatabaseGrant)
      ? await database.transaction(deliver)
      : await deliver();
  } catch (error) {
    const message = redact((error?.message || "Cannot verify backpack capacity.") + " Nothing was granted.");
    return { status: 400, refused: true, error: message, body: { ok: false, error: message, results: [] }, results: [] };
  }
  const ok = results.every((result) => result.ok);
  const clampMessages = results
    .map((entry) => (entry?.result?.clamped && entry?.result?.message ? String(entry.result.message) : null))
    .filter(Boolean);
  // deliveries: what each item's plan chose (the console writes the row, or asks the game), so a grant that threw still says how it
  // was going to be delivered.
  const deliveries = plans.map((plan) => (plan.usesDatabaseGrant ? "database" : "live"));
  return { status: ok ? 200 : 207, refused: false, ok, results, deliveries, body: { ok, results, message: clampMessages.length > 0 ? clampMessages.join(" ") : undefined } };
}

// Which way one grant was delivered (the unified give route names it in its answer): "database" when the
// console wrote the row (the player needs a relog for some of these), "live" when it asked the game to give the item. A
// result that carries no operation (the grant threw before it ran) has no delivery.
export function deliveryOfResult(result) {
  if (!result || typeof result !== "object" || typeof result.operation !== "string") return null;
  return result.operation === "dbGiveItemToPlayer" ? "database" : "live";
}

// The set's answer with the delivery of each result and one for the whole set: database, live or mixed. A refusal has no
// results, so it carries none.
export function annotateDelivery(body, deliveries = []) {
  if (!body || !Array.isArray(body.results) || body.results.length === 0) return body;
  const results = body.results.map((result) => ({ ...result, delivery: deliveries[result.index] ?? deliveryOfResult(result) }));
  const seen = new Set(results.map((result) => result.delivery).filter(Boolean));
  return { ...body, results, delivery: seen.size > 1 ? "mixed" : (seen.values().next().value ?? undefined) };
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
  return deps.json(res, outcome.status, deps.annotateDelivery ? annotateDelivery(outcome.body, outcome.deliveries) : outcome.body);
}
