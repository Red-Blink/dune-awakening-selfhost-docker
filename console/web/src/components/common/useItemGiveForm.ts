import { useCallback, useMemo, useRef, useState } from "react";
import type { CatalogItem } from "./ItemCatalog";
import { itemDefaultGrade, itemDefaultQuantity, parseGiveQuantity, quantityNeedsConfirm } from "./itemGiveRules";

// The state of one give/add/fill form: the chosen item, its quantity and its
// grade (issue #435). The rules live here once instead of in every panel:
//   - setItem(item) always replaces quantity and grade with that item's
//     defaults, so a value typed for one item never reaches another.
//   - submit(run) runs one request at a time; when run() resolves true the
//     form resets unless resetOnSuccess is false. When it resolves false or
//     the request throws, the values stay so the user can fix or retry.
//     The reset happens only if the draft is still the one the request was
//     started with: an item, quantity or grade chosen while the request was
//     running is the user's next entry and is kept. run() gets isCurrent()
//     for the same question about the panel's own parts of the draft (a
//     typed name, a queued list); touch() marks such a part as changed.
//   - needsConfirm says the quantity is above the item's confirmation
//     threshold (see itemGiveRules.ts); the panel asks before it sends.
export function useItemGiveForm(options: { defaultQuantity?: string; maxQuantity?: number; resetOnSuccess?: boolean } = {}) {
  const defaultQuantity = options.defaultQuantity ?? itemDefaultQuantity();
  const resetOnSuccess = options.resetOnSuccess ?? true;
  const [item, setItemState] = useState<CatalogItem | null>(null);
  const [quantity, setQuantityState] = useState(defaultQuantity);
  const [grade, setGradeState] = useState(itemDefaultGrade(null));
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  // Counts every change to the draft; a request that finds the count moved knows the user went on.
  const draftRevision = useRef(0);
  const touch = useCallback(() => { draftRevision.current += 1; }, []);

  const setItem = useCallback((next: CatalogItem | null) => {
    draftRevision.current += 1;
    setItemState(next);
    setQuantityState(defaultQuantity);
    setGradeState(itemDefaultGrade(next));
  }, [defaultQuantity]);
  const setQuantity = useCallback((text: string) => { draftRevision.current += 1; setQuantityState(text); }, []);
  const setGrade = useCallback((text: string) => { draftRevision.current += 1; setGradeState(text); }, []);

  const reset = useCallback(() => setItem(null), [setItem]);

  const maxQuantity = options.maxQuantity;
  const parsed = useMemo(() => parseGiveQuantity(quantity, maxQuantity), [quantity, maxQuantity]);
  const needsConfirm = Boolean(item) && parsed.ok && quantityNeedsConfirm(item, parsed.value);

  // Returns whether run() succeeded. A second call while one is running does nothing.
  const submit = useCallback(async (run: (isCurrent: () => boolean) => Promise<boolean>): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setSubmitting(true);
    const startedAt = draftRevision.current;
    const isCurrent = () => draftRevision.current === startedAt;
    try {
      const succeeded = await run(isCurrent);
      if (succeeded && resetOnSuccess && isCurrent()) reset();
      return succeeded;
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }, [reset, resetOnSuccess]);

  function submitQuantity(run: (quantity: number, isCurrent: () => boolean) => Promise<boolean>) {
    if (!parsed.ok) return Promise.resolve(false);
    const quantity = parsed.value;
    return submit((isCurrent) => run(quantity, isCurrent));
  }

  return {
    item,
    quantity,
    grade,
    setItem,
    setQuantity,
    setGrade,
    reset,
    touch,
    quantityValue: parsed.ok ? parsed.value : null,
    quantityError: parsed.ok ? "" : parsed.message,
    needsConfirm,
    submitting,
    submit,
    submitQuantity
  };
}
