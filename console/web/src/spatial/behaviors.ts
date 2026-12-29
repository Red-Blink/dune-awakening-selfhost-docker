// Anchor menus and dialogs to the last interaction and animate switch feedback.
const SQUASH = [{ scale: "1 1" }, { scale: "1.3 .72", offset: .35 }, { scale: ".82 1.12", offset: .7 }, { scale: "1 1" }];

export function prefersReducedMotion() {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Element.animate that is safe where it does not exist (tests) and quiet under reduced motion. */
export function animate(element: Element | null | undefined, frames: Keyframe[], options: KeyframeAnimationOptions) {
  if (!element || typeof element.animate !== "function") return null;
  return element.animate(frames, prefersReducedMotion() ? { ...options, duration: 1, delay: 0 } : options);
}

export function installSpatialBehaviors() {
  const root = document.documentElement;
  const setOrigin = (x: number, y: number) => {
    root.style.setProperty("--sp-origin-x", `${Math.round(x)}px`);
    root.style.setProperty("--sp-origin-y", `${Math.round(y)}px`);
  };
  const onPress = (event: PointerEvent) => {
    setOrigin(event.clientX, event.clientY);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const box = event.target instanceof Element ? event.target.getBoundingClientRect() : null;
    if (box?.width) setOrigin(box.left + box.width / 2, box.top + box.height / 2);
  };
  const onClick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const toggle = target?.closest(".setting-switch, .switch-checkbox, .switch-toggle");
    if (toggle && !toggle.matches(":disabled")) animate(toggle.querySelector(".setting-switch-thumb, .switch-state"), SQUASH, { duration: 360, easing: "ease-out" });
  };

  window.addEventListener("pointerdown", onPress, true);
  window.addEventListener("keydown", onKey, true);
  document.addEventListener("click", onClick, true);
  return () => {
    window.removeEventListener("pointerdown", onPress, true);
    window.removeEventListener("keydown", onKey, true);
    document.removeEventListener("click", onClick, true);
  };
}
