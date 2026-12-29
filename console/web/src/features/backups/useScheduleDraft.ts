import { useState } from "react";

// A reload can update the timer and stored policy without overwriting edited
// fields. Fields the operator has not touched always follow the latest status.
export function useScheduleDraft<T extends Record<string, string | boolean>>(stored: T) {
  const [edits, setEdits] = useState<Partial<T>>({});
  const edit = <K extends keyof T>(key: K, value: T[K]) => {
    setEdits((previous) => {
      const next = { ...previous, [key]: value };
      if (value === stored[key]) delete next[key];
      return next;
    });
  };
  return {
    fields: { ...stored, ...edits },
    dirty: Object.keys(edits).some((key) => edits[key] !== stored[key]),
    /** Whether saving these values would change the stored schedule. */
    differs: (next: T) => Object.keys(stored).some((key) => next[key] !== stored[key]),
    edit,
    clear: () => setEdits({})
  };
}

// Number("") is zero, which in a database backup schedule means no limit.
export function wholeNumber(text: string, min: number, max: number) {
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return value >= min && value <= max ? value : null;
}
