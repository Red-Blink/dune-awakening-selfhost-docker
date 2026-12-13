import { useCallback, useMemo, useRef, useState } from "react";
import type { CatalogItem } from "./ItemCatalog";
import { itemDefaultGrade, itemDefaultQuantity, parseGiveQuantity, quantityNeedsConfirm } from "./itemGiveRules";

// The state of one give/add/fill form: the chosen item, its quantity and its
// grade (issue #1580). The rules live here once instead of in every panel:
//   - setItem(item) always replaces quantity and grade with that item's
//     defaults, so a value typed for one item never reaches another.
//   - submit(run) runs one request at a time; when run() resolves true the
//     whole form goes back to its defaults, and when it resolves false or
//     the request throws, the values stay so the user can fix or retry.
//   - needsConfirm says the quantity is above the item's confirmation
//     threshold (see itemGiveRules.ts); the panel asks before it sends.
export function useItemGiveForm(options: { defaultQuantity?: string } = {}) {
  const defaultQuantity = options.defaultQuantity ?? itemDefaultQuantity();
  const [item, setItemState] = useState<CatalogItem | null>(null);
  const [quantity, setQuantity] = useState(defaultQuantity);
  const [grade, setGrade] = useState(itemDefaultGrade(null));
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);

  const setItem = useCallback((next: CatalogItem | null) => {
    setItemState(next);
    setQuantity(defaultQuantity);
    setGrade(itemDefaultGrade(next));
  }, [defaultQuantity]);

  const reset = useCallback(() => setItem(null), [setItem]);

  const parsed = useMemo(() => parseGiveQuantity(quantity), [quantity]);
  const needsConfirm = Boolean(item) && parsed.ok && quantityNeedsConfirm(item, parsed.value);

  // Returns whether run() succeeded. A second call while one is running does nothing.
  const submit = useCallback(async (run: () => Promise<boolean>): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setSubmitting(true);
    try {
      const succeeded = await run();
      if (succeeded) reset();
      return succeeded;
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }, [reset]);

  return {
    item,
    quantity,
    grade,
    setItem,
    setQuantity,
    setGrade,
    reset,
    quantityValue: parsed.ok ? parsed.value : null,
    quantityError: parsed.ok ? "" : parsed.message,
    needsConfirm,
    submitting,
    submit
  };
}
