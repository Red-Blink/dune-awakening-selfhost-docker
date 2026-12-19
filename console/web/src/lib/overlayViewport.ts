// Mobile keyboards can shrink the visual viewport without changing 100dvh.
// Do not fight pinch zoom or resize the layout viewport.
export function syncOverlayViewport() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const style = document.documentElement.style;
  const update = () => {
    if (viewport.scale === 1 && viewport.height < window.innerHeight - 1) {
      style.setProperty("--ui-view-height", viewport.height + "px");
      style.setProperty("--ui-view-top", viewport.offsetTop + "px");
    } else {
      style.removeProperty("--ui-view-height");
      style.removeProperty("--ui-view-top");
    }
  };
  viewport.addEventListener("resize", update);
  viewport.addEventListener("scroll", update);
  update();
}
