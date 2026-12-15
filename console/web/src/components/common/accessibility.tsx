import type { ComponentProps } from "react";

// Keep the accessible name available after typing replaces the visible prompt.
// Prefer a persistent, associated label wherever the form provides one.
export function NamedInput(props: ComponentProps<"input"> & { placeholder: string }) {
  return <input aria-label={props.placeholder} {...props} />;
}

// Manual activation keeps the current view and its saved selection until Enter or Space.
export function moveOptionFocus(event: React.KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const role = event.currentTarget.getAttribute("role") === "tablist" ? "tab" : "radio";
  const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(`button[role="${role}"]:enabled`));
  const index = options.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  const forward = getComputedStyle(event.currentTarget).direction === "rtl" ? -1 : 1;
  let next: number;
  switch (event.key) {
    case "Home": next = 0; break;
    case "End": next = options.length - 1; break;
    case "ArrowLeft": next = (index - forward + options.length) % options.length; break;
    case "ArrowRight": next = (index + forward + options.length) % options.length; break;
    case "ArrowUp":
    case "ArrowDown":
      if (role !== "radio") return;
      next = (index + (event.key === "ArrowUp" ? -1 : 1) + options.length) % options.length;
      break;
    default: return;
  }
  event.preventDefault();
  options[next]?.focus();
}

function dialogControls(overlay: HTMLElement) {
  return Array.from(overlay.querySelectorAll<HTMLElement>(
    "button, a[href], input, select, textarea, [tabindex], [contenteditable=true]"
  )).filter((node) => node.tabIndex >= 0 && !node.matches(":disabled") &&
    !node.closest("[inert], [hidden]") && node.getClientRects().length && getComputedStyle(node).visibility !== "hidden");
}

export function cycleDialogFocus(event: KeyboardEvent | React.KeyboardEvent) {
  const overlay = event.currentTarget;
  if (!(overlay instanceof HTMLElement)) return;
  if (event.key !== "Tab" || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
  if (!(event.target instanceof Element) || event.target.closest(".modal-overlay, dialog") !== overlay) return;
  const items = dialogControls(overlay);
  const first = items[0];
  const last = items[items.length - 1];
  if (!first || !last) return;
  const leaving = event.shiftKey ? document.activeElement === first : document.activeElement === last;
  if (leaving || !items.includes(document.activeElement as HTMLElement)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

// React 19 callback ref for custom overlays without a built-in focus loop.
// Native dialogs and pickers with their own keyboard handling keep that behavior.
export function modalFocus(overlay: HTMLDivElement | null) {
  if (!overlay) return;
  const origin = document.activeElement;
  // Let the editor or dialog choose an initial field first.
  const frame = requestAnimationFrame(() => {
    if (!overlay.contains(document.activeElement) && (document.activeElement === origin || document.activeElement === document.body)) {
      dialogControls(overlay)[0]?.focus();
    }
  });

  overlay.addEventListener("keydown", cycleDialogFocus);
  return () => {
    cancelAnimationFrame(frame);
    overlay.removeEventListener("keydown", cycleDialogFocus);
    if (origin instanceof HTMLElement && origin.isConnected && overlay.contains(document.activeElement) && !overlay.contains(origin)) {
      origin.focus({ preventScroll: true });
    }
  };
}

// A pending action can disable its own trigger before the dialog opens.
export function returnFocusAfterCancel(trigger?: HTMLButtonElement) {
  if (!trigger) return;
  requestAnimationFrame(() => {
    if (trigger.isConnected && !trigger.disabled && document.activeElement === document.body) {
      trigger.focus({ preventScroll: true });
    }
  });
}

// For overlays that already allow cancellation from the backdrop and close button.
export function dismissModal(event: React.KeyboardEvent, close: () => void) {
  if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
  if (event.target instanceof Element && event.target.closest(".modal-overlay") === event.currentTarget) {
    event.stopPropagation();
    close();
  }
}
