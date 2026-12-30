import { useEffect, useState } from "react";

// Motion helpers. Movement only explains a change; nothing follows the pointer or grows across the screen.
export function prefersReducedMotion() {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Element.animate that is safe where it does not exist (tests) and quiet under reduced motion. */
export function animate(element: Element | null | undefined, frames: Keyframe[], options: KeyframeAnimationOptions) {
  if (!element || typeof element.animate !== "function") return null;
  return element.animate(frames, prefersReducedMotion() ? { ...options, duration: 1, delay: 0 } : options);
}

/** Large windows enlarge the page with CSS zoom; fixed elements are placed in the same enlarged units. */
export const cssZoom = (element: Element) => (element as Element & { currentCSSZoom?: number }).currentCSSZoom || 1;

/** True while the media query matches. False where matchMedia does not exist (tests). */
export function useMedia(query: string) {
  const [matches, setMatches] = useState(() => typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    const media = typeof window.matchMedia === "function" ? window.matchMedia(query) : null;
    if (!media) return undefined;
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, [query]);
  return matches;
}
