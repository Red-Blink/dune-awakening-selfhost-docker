import { useSyncExternalStore } from "react";

/** True while the floating frame is on. It brings its own page composition: menus instead of button rows, details that grow from their row. */
export const isFloatingFrame = () => document.documentElement.dataset.shellFrame === "floating";
/** True while the skin asks for movement. */
export const isLively = () => document.documentElement.dataset.motion === "lively";

const listeners = new Set<() => void>();
let observer: MutationObserver | undefined;
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!observer) {
    observer = new MutationObserver(() => listeners.forEach((run) => run()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-shell-frame"] });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    observer?.disconnect();
    observer = undefined;
  };
}
export function useFloatingFrame() {
  return useSyncExternalStore(subscribe, isFloatingFrame);
}
