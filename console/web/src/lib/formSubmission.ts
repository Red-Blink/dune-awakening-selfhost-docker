import { useRef, useState } from "react";

export function useFormSubmission() {
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    try {
      await action();
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return { pending, run };
}

export function resetSubmittedDraft<T>(current: T, submitted: T, initial: T): T {
  return Object.is(current, submitted) ? initial : current;
}
