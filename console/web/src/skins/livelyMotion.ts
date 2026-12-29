// Pointer-driven movement for skins that ask for it: the sky shifts slightly behind the panels,
// cards lean with pointer speed and dialogs grow from the last pressed point.
import { animate, prefersReducedMotion } from "../spatial/behaviors";

const LEANING_CARDS = ".sp-maps-card, .sp-vehicles-card, .sp-addon, .sp-feat, .sp-ex-deal, .sp-home-tile.tanks";
const LEAN_LIMIT = 8;
const SQUASH = [{ scale: "1 1" }, { scale: "1.3 .72", offset: .35 }, { scale: ".82 1.12", offset: .7 }, { scale: "1 1" }];

type Lean = { x: number; y: number; vx: number; vy: number; tx: number; ty: number };
const clamp = (value: number) => Math.max(-LEAN_LIMIT, Math.min(LEAN_LIMIT, value));

/** Starts the movement and returns the function that ends it and restores every touched element. */
export function startLivelyMotion(): () => void {
  const root = document.documentElement;
  const leaning = new Map<HTMLElement, Lean>();
  let frame = 0, sky = 0;
  let last = { x: 0, y: 0, time: 0 };

  function step() {
    for (const [element, lean] of leaning) {
      lean.tx *= .86; lean.ty *= .86;
      lean.vx = (lean.vx + (lean.tx - lean.x) * .16) * .74;
      lean.vy = (lean.vy + (lean.ty - lean.y) * .16) * .74;
      lean.x += lean.vx; lean.y += lean.vy;
      if (!element.isConnected || Math.abs(lean.x) + Math.abs(lean.y) + Math.abs(lean.tx) + Math.abs(lean.ty) < .03) {
        leaning.delete(element);
        // A leftover transform would trap fixed dialogs rendered inside the card.
        element.style.removeProperty("transform");
      } else {
        element.style.transform = `perspective(900px) rotateX(${lean.y.toFixed(2)}deg) rotateY(${lean.x.toFixed(2)}deg)`;
      }
    }
    frame = leaning.size ? requestAnimationFrame(step) : 0;
  }

  function moveSky() {
    sky = 0;
    // Set on the picture itself: on the root it would restyle the whole page with every move.
    const picture = document.querySelector<HTMLElement>(".sp-sky i, .sp-login-art i");
    picture?.style.setProperty("--sp-px", (last.x / window.innerWidth * 2 - 1).toFixed(3));
    picture?.style.setProperty("--sp-py", (last.y / window.innerHeight * 2 - 1).toFixed(3));
  }

  function onMove(event: PointerEvent) {
    const elapsed = Math.max(8, event.timeStamp - last.time);
    const vx = (event.clientX - last.x) / elapsed, vy = (event.clientY - last.y) / elapsed;
    last = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    if (event.pointerType !== "mouse" || prefersReducedMotion()) return;
    sky ||= requestAnimationFrame(moveSky);
    const card = event.target instanceof Element ? event.target.closest<HTMLElement>(LEANING_CARDS) : null;
    if (!card || elapsed > 120 || event.buttons || card.querySelector(".modal-overlay")) return;
    const lean = leaning.get(card) || { x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0 };
    lean.tx = clamp(lean.tx + vx * 3.2);
    lean.ty = clamp(lean.ty - vy * 3.2);
    leaning.set(card, lean);
    frame ||= requestAnimationFrame(step);
  }

  function setOrigin(x: number, y: number) {
    root.style.setProperty("--sp-origin-x", `${Math.round(x)}px`);
    root.style.setProperty("--sp-origin-y", `${Math.round(y)}px`);
  }
  const onPress = (event: PointerEvent) => setOrigin(event.clientX, event.clientY);
  function onKey(event: KeyboardEvent) {
    if (event.key !== "Enter" && event.key !== " ") return;
    const box = event.target instanceof Element ? event.target.getBoundingClientRect() : null;
    if (box?.width) setOrigin(box.left + box.width / 2, box.top + box.height / 2);
  }

  window.addEventListener("pointermove", onMove, { passive: true });
  window.addEventListener("pointerdown", onPress, true);
  window.addEventListener("keydown", onKey, true);
  const onClick = (event: MouseEvent) => {
    const toggle = event.target instanceof Element ? event.target.closest(".setting-switch, .switch-checkbox, .switch-toggle") : null;
    if (toggle && !toggle.matches(":disabled")) animate(toggle.querySelector(".setting-switch-thumb, .switch-state"), SQUASH, { duration: 360, easing: "ease-out" });
  };
  document.addEventListener("click", onClick, true);
  return () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerdown", onPress, true);
    window.removeEventListener("keydown", onKey, true);
    document.removeEventListener("click", onClick, true);
    cancelAnimationFrame(frame);
    cancelAnimationFrame(sky);
    leaning.forEach((_, element) => element.style.removeProperty("transform"));
    leaning.clear();
    root.style.removeProperty("--sp-origin-x");
    root.style.removeProperty("--sp-origin-y");
    document.querySelectorAll<HTMLElement>(".sp-sky i, .sp-login-art i").forEach((picture) => {
      picture.style.removeProperty("--sp-px");
      picture.style.removeProperty("--sp-py");
    });
  };
}
