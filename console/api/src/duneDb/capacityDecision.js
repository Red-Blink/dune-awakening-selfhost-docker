// The shared capacity decision for a player's backpack.
//
// Every grant that puts items into a backpack (a database give, a list give, a Care Package, an add-on reward, a live game
// command) works out the free slots and the free volume the same way: this module. The caller reads the backpack's limits and
// contents under its own lock and passes plain numbers in; the answer is one stack plan per item, or a refusal whose message
// carries the numbers (the slots the item needs, the slots and volume that are free). Nothing here touches the database, so
// each rule is testable on its own, and the real-PostgreSQL tests prove that every caller asks it.
//
// The stack-planning and volume arithmetic were moved here unchanged from duneDb.js, which imports them (and still exports
// quantityThatFitsByVolume).

// Runaway backstop, NOT an operational limit (revised per explicit operator
// direction, 2026-08-20): a give/fill computes full stacks plus one final
// remainder stack and completes in ONE action, bounded only by the
// container's real capacity (slots/volume) -- stopping partway and telling
// the operator to rerun is bad UX. This backstop exists solely to protect
// the database from a pathological transaction (e.g. 1,000,000 units of a
// 1-per-stack item = a million-row insert); realistic operations never
// reach it (1,000 rows = 500,000 units of a 500-per-stack item).
export const MAX_STACK_ROWS_PER_OPERATION = 1000;

// Splits a total quantity into per-row stack sizes of at most maxStack each,
// bounded by the container's remaining slots (Infinity when uncapped) and
// MAX_STACK_ROWS_PER_OPERATION. maxStack <= 0 means "no catalogued stack
// data": a single row carrying the full quantity, the pre-existing behavior.
// clamped reports whether the plan's total fell short of the requested one.
// clampReason distinguishes WHY a plan fell short (L2 audit, Architect/UI
// hats): "slots" means the container's real remaining slot capacity bound
// it (final -- retrying cannot help), "stack-rows" means only the
// per-operation row cap did (the container has room -- repeating the action
// adds more). Callers fold their own pre-plan volume clamp in as "volume".
// rowCap exists so the batch path can pass its shared remaining budget.
export function planStackRows(totalQuantity, maxStack, slotsAvailable, rowCap = MAX_STACK_ROWS_PER_OPERATION) {
  if (!(maxStack > 0)) return { stacks: [totalQuantity], total: totalQuantity, clamped: false, clampReason: null };
  const slotBudget = Number.isFinite(slotsAvailable) ? Math.max(0, Math.trunc(slotsAvailable)) : Infinity;
  const rowBudget = Math.min(slotBudget, rowCap);
  const total = Math.min(totalQuantity, maxStack * rowBudget);
  const stacks = [];
  let remaining = total;
  while (remaining > 0) {
    const stack = Math.min(maxStack, remaining);
    stacks.push(stack);
    remaining -= stack;
  }
  const clamped = total < totalQuantity;
  return { stacks, total, clamped, clampReason: clamped ? (slotBudget < rowCap ? "slots" : "stack-rows") : null };
}

// Volumes originate in PostgreSQL REAL columns, so a mathematically exact
// final unit can arrive as 0.999999999999 of a unit. Compare fixed micro-units
// to avoid rejecting that valid last item while still never exceeding capacity.
export function quantityThatFitsByVolume(maxVolume, currentVolume, unitVolume) {
  const scale = 1_000_000;
  const max = Math.round(maxVolume * scale);
  const current = Math.round(currentVolume * scale);
  const unit = Math.round(unitVolume * scale);
  if (unit <= 0) return Number.MAX_SAFE_INTEGER;
  return Math.max(0, Math.floor(Math.max(0, max - current) / unit));
}

// The limits of a player's backpack, settled in one place. A backpack row whose stored limit is 0 or missing carries no limit
// the Console can read: the check does not enforce it (the game may size the pack by something the database does not hold, and
// inventing a limit would refuse grants the game accepts). `slotsEnforced` and `volumeEnforced` say which kind a limit is.
export function effectiveBackpackLimits(row) {
  const slots = Number(row?.max_item_count);
  const volume = Number(row?.max_item_volume);
  const slotsEnforced = slots > 0;
  const volumeEnforced = volume > 0;
  return {
    maxSlots: slotsEnforced ? slots : 0,
    maxVolume: volumeEnforced ? volume : 0,
    slotsEnforced,
    volumeEnforced
  };
}

// A refusal because the backpack is full, as opposed to an error in reading it. A live grant refuses on the first kind and
// carries on past the second (liveGrantCapacity.js).
const capacityRefusal = (message) => Object.assign(new Error(message), { capacity: true });

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const amount = (value) => String(Number(Number(value).toFixed(2)));

// A grant creates new rows; it never tops up an existing stack. `items` are checked in order against the slots and volume the
// earlier items of the same grant already use. Refuses (throws) at the first item that does not fit whole, with the numbers;
// returns one stack plan per item otherwise.
export function decideBackpackGrant({ limits, usedSlots, usedVolume, items }) {
  const maxSlots = Number(limits?.maxSlots) || 0;
  const maxVolume = Number(limits?.maxVolume) || 0;
  let slots = maxSlots > 0 ? maxSlots - Number(usedSlots || 0) : Infinity;
  let slotsUsed = Number(usedSlots || 0);
  let volumeUsed = Number(usedVolume || 0);
  return items.map(({ templateId, quantity, stackSize, unitVolume }) => {
    const plan = planStackRows(quantity, stackSize, slots);
    if (plan.clampReason === "stack-rows") throw capacityRefusal("This grant exceeds the " + MAX_STACK_ROWS_PER_OPERATION + " stack limit. Try a smaller quantity.");
    if (slots < 1 || plan.clamped) {
      const needed = stackSize > 0 ? Math.ceil(quantity / stackSize) : 1;
      const free = Math.max(0, slots);
      throw capacityRefusal(`Not enough free backpack slots for ${templateId}: it needs ${plural(needed, "slot")} and ${free} ${free === 1 ? "is" : "are"} free (${slotsUsed} of ${maxSlots} used).`);
    }
    slots -= plan.stacks.length;
    slotsUsed += plan.stacks.length;
    const unit = Number(unitVolume);
    if (maxVolume > 0 && unit > 0) {
      if (quantity > quantityThatFitsByVolume(maxVolume, volumeUsed, unit)) {
        throw capacityRefusal(`Not enough backpack volume for ${templateId}: it needs ${amount(quantity * unit)} and ${amount(Math.max(0, maxVolume - volumeUsed))} is free (${amount(volumeUsed)} of ${amount(maxVolume)} used).`);
      }
      volumeUsed += quantity * unit;
    }
    return plan;
  });
}
