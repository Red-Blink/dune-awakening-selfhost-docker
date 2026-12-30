import { useLayoutEffect, useRef, type RefObject } from "react";
import { isLively } from "../skins/frame";
import { animate } from "./behaviors";

type Box = { x: number; y: number; w: number; h: number };
const frame = (box: Box): Keyframe => ({ transform: `translate(${box.x}px,${box.y}px)`, width: `${box.w}px`, height: `${box.h}px` });

/** Moves a pill behind the active option. The container needs position: relative. */
export function useGlide<T extends HTMLElement>(ref: RefObject<T | null>, active: unknown, selector = '[aria-selected="true"], [aria-current="page"], [aria-current="true"], :has(> input:checked)') {
  const last = useRef<Box | null>(null);
  useLayoutEffect(() => {
    const container = ref.current;
    if (!container) return undefined;
    // Outside React's children on purpose: the pill is decoration, never content.
    const pill = document.createElement("span");
    pill.className = "sp-glide";
    pill.setAttribute("aria-hidden", "true");
    container.append(pill);
    const place = (move: boolean) => {
      const option = container.querySelector<HTMLElement>(selector);
      if (!option?.offsetWidth) { pill.style.display = "none"; return; }
      const next = { x: option.offsetLeft, y: option.offsetTop, w: option.offsetWidth, h: option.offsetHeight };
      pill.style.cssText = `width:${next.w}px;height:${next.h}px;transform:translate(${next.x}px,${next.y}px)`;
      const from = last.current;
      last.current = next;
      if (!move || !from || (from.x === next.x && from.y === next.y)) return;
      if (isLively()) {
        // The pill stretches to the new option, then settles.
        const x = Math.min(from.x, next.x), y = Math.min(from.y, next.y);
        const reach = { x, y, w: Math.max(from.x + from.w, next.x + next.w) - x, h: Math.max(from.y + from.h, next.y + next.h) - y };
        animate(pill, [{ ...frame(from), easing: "ease-in" }, { ...frame(reach), offset: .32, easing: "cubic-bezier(.2,1.3,.4,1)" }, frame(next)], { duration: 420 });
      } else animate(pill, [frame(from), frame(next)], { duration: 160, easing: "ease-out" });
      if (container.scrollWidth > container.clientWidth) container.scrollTo?.({ left: next.x - (container.clientWidth - next.w) / 2, behavior: "auto" });
    };
    place(true);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => place(false)) : null;
    observer?.observe(container);
    for (const child of container.children) if (child !== pill) observer?.observe(child);
    return () => { observer?.disconnect(); pill.remove(); };
  }, [ref, active, selector]);
}
