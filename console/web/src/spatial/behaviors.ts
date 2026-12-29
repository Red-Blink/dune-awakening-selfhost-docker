// Motion helpers. Movement only explains a change; nothing follows the pointer or grows across the screen.
export function prefersReducedMotion() {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Element.animate that is safe where it does not exist (tests) and quiet under reduced motion. */
export function animate(element: Element | null | undefined, frames: Keyframe[], options: KeyframeAnimationOptions) {
  if (!element || typeof element.animate !== "function") return null;
  return element.animate(frames, prefersReducedMotion() ? { ...options, duration: 1, delay: 0 } : options);
}
