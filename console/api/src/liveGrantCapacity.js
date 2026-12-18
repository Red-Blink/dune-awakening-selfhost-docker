// The capacity check a live grant makes.
//
// A live grant is a game command that puts an item in a player's backpack; the game, not the Console, writes the row. The
// Console therefore cannot hold the backpack lock across that write, and the check below is best effort: the game can add or
// remove items between this read and the delivery. It is the same decision the database grant makes (checkPlayerGrantCapacity,
// which refuses with the same texts), so a full backpack is refused up front instead of being handed to the game.
//
// Best effort also means it only refuses for a reason it knows: a full backpack (the decision marks its refusals with
// `capacity: true`). An error in READING the backpack (no backpack row, a database error, a schema without the volume
// column) is logged and the grant goes on, as it did before this check existed.
//
// Scope: the Care Package and the add-on's admin.items.grant, the two live paths that had no check. It is deliberately NOT part
// of grantPlayerItem: add-on reward deliveries and the operator unlock routes also end there and are unchanged. A refused
// reward would be recorded failed for good, and an unlock item is not shown to occupy a backpack slot.
//
// `check` is duneDb.checkPlayerGrantCapacity, passed in so a test can spy on it.

// `items` (optional): a list of { templateId, quantity } checked as one demand; without it the single templateId and quantity are used.
export async function checkLiveGrantCapacity({ check, db, mockMode, target, templateId, quantity, items, warn = (line) => console.warn(line) }) {
  if (mockMode) return;
  const actorId = target?.actorId;
  // No backpack actor known (a player the database has not seen): nothing to read, so nothing to refuse.
  if (!actorId) return;
  const amount = Number(quantity);
  try {
    const demand = Array.isArray(items) && items.length ? items : [{ templateId, quantity: Number.isFinite(amount) && amount > 0 ? amount : 1 }];
    await check(db, actorId, demand);
  } catch (error) {
    if (error?.capacity === true) throw error;
    try { warn(`live grant capacity check skipped: ${error?.message || "unreadable backpack"}`); } catch { /* a broken logger must not break a grant */ }
  }
}
