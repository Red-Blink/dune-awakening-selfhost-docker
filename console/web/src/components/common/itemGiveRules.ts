import { catalogItemMinimumGrade } from "./ItemCatalog";

// One shared rule for every form that gives, adds or fills items (issue #1580).
// Pure helpers only; the form state itself lives in useItemGiveForm.ts.
//
// - An item's own defaults (quantity, grade) are what a form shows after the
//   item changes or after a successful submit. Values from a previous item are
//   never carried over.
// - A quantity is never changed silently. It is either a whole number of at
//   least 1 or it is an error the user sees; above the confirmation threshold
//   the user is asked first.
// - The threshold is the item's stack size from the item table when the table
//   has one (a stack size of 1 means the item does not stack), and
//   UNKNOWN_STACK_CONFIRM_ABOVE when it has none.

export const UNKNOWN_STACK_CONFIRM_ABOVE = 1000;
export const MAX_GIVE_QUANTITY = 1000000;

// Anything shaped like a catalog row; only the stack size is read.
export type StackSizeSource = { stackSize?: unknown } | null | undefined;
export type GradeSource = { itemId?: string; id?: string; source?: string; category?: string } | null | undefined;

export type GiveQuantity = { ok: true; value: number } | { ok: false; message: string };

export type GiveEntry = { name: string; quantity: number; stackSize?: unknown };

export type GiveConfirm = (message: string, options?: {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  details?: { label: string; value: string; tone?: "accent" | "success" | "danger" }[];
}) => Promise<boolean>;

export function itemDefaultQuantity(): string {
  return "1";
}

export function itemDefaultGrade(item: GradeSource): string {
  return String(catalogItemMinimumGrade(item));
}

// The item table's stack size, or null when it has none (or an unusable one).
export function itemStackSize(item: StackSizeSource): number | null {
  const size = item?.stackSize;
  return typeof size === "number" && Number.isInteger(size) && size > 0 ? size : null;
}

export function quantityConfirmThreshold(item: StackSizeSource): number {
  return itemStackSize(item) ?? UNKNOWN_STACK_CONFIRM_ABOVE;
}

export function parseGiveQuantity(text: string): GiveQuantity {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return { ok: false, message: "Enter a quantity of at least 1." };
  if (!/^\d+$/.test(trimmed)) return { ok: false, message: "Quantity must be a whole number of at least 1." };
  const value = Number(trimmed);
  if (value < 1) return { ok: false, message: "Quantity must be a whole number of at least 1." };
  if (value > MAX_GIVE_QUANTITY) return { ok: false, message: `Quantity cannot be more than ${MAX_GIVE_QUANTITY.toLocaleString()}.` };
  return { ok: true, value };
}

export function quantityNeedsConfirm(item: StackSizeSource, quantity: number): boolean {
  return quantity > quantityConfirmThreshold(item);
}

export function largeQuantityEntries(entries: GiveEntry[]): GiveEntry[] {
  return entries.filter((entry) => quantityNeedsConfirm(entry, entry.quantity));
}

function limitText(entry: GiveEntry): string {
  const size = itemStackSize(entry);
  if (size === 1) return "does not stack";
  if (size) return `one stack is ${size.toLocaleString()}`;
  return `more than ${UNKNOWN_STACK_CONFIRM_ABOVE.toLocaleString()}`;
}

// Opens the shared ConfirmDialog (through the panel's confirmAction) when any
// entry is above its threshold. Resolves true when nothing needs asking or the
// user agrees; the caller sends its request only then.
export async function confirmLargeQuantities(confirm: GiveConfirm, entries: GiveEntry[], verb = "Give"): Promise<boolean> {
  const large = largeQuantityEntries(entries);
  if (!large.length) return true;
  const message = large.length === 1
    ? `${verb} ${large[0].quantity.toLocaleString()} x ${large[0].name}? That is a large amount for this item (${limitText(large[0])}).`
    : `${verb} ${large.length} items in large amounts? Check each quantity below.`;
  return confirm(message, {
    title: "Confirm Large Quantity",
    confirmLabel: `${verb} Anyway`,
    danger: true,
    details: large.map((entry) => ({ label: entry.name, value: `x${entry.quantity.toLocaleString()} (${limitText(entry)})`, tone: "danger" as const }))
  });
}
