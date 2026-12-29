import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { animate } from "./behaviors";
import { CheckDraw } from "./CheckDraw";

type ConfirmButtonProps = Omit<ComponentProps<"button">, "onClick" | "type"> & {
  onConfirm: (trigger: HTMLButtonElement) => void;
  children: ReactNode;
};

/** Two clicks in place: the first arms and pulses, the second confirms. For disruptive actions that can be recovered. */
export function PulseButton({ onConfirm, ask = "Click Again to Confirm", className = "sp-btn", children, onBlur, ...props }: ConfirmButtonProps & { ask?: string }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return undefined;
    if (props.disabled) { setArmed(false); return undefined; }
    const timer = window.setTimeout(() => setArmed(false), 4000);
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setArmed(false); };
    window.addEventListener("keydown", escape);
    return () => { window.clearTimeout(timer); window.removeEventListener("keydown", escape); };
  }, [armed, props.disabled]);
  return <button type="button" {...props} className={`${className} ${armed ? "sp-armed" : ""}`} onBlur={(event) => { setArmed(false); onBlur?.(event); }}
    onClick={(event) => { if (armed) { setArmed(false); onConfirm(event.currentTarget); } else setArmed(true); }}>
    {armed ? <span aria-live="polite">{ask}</span> : children}
  </button>;
}

/**
 * Press and hold to confirm. For actions that cannot be undone or that disconnect everyone.
 * Space and Enter can be held too. A click without a pointer (screen readers, scripts) asks once more instead.
 */
export function HoldButton({ onConfirm, holdMs = 1100, className = "sp-btn danger", children, disabled, ...props }: ConfirmButtonProps & { holdMs?: number }) {
  const [state, setState] = useState<"idle" | "holding" | "armed" | "done" | "hint">("idle");
  const fill = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const running = useRef<{ timer: number; animation: Animation | null; at: number } | null>(null);
  const pointerUsed = useRef(false);
  const latest = useRef(onConfirm);
  latest.current = onConfirm;

  const cancel = useCallback(() => {
    const current = running.current;
    if (!current) return;
    running.current = null;
    window.clearTimeout(current.timer);
    if (current.animation) {
      const animation = current.animation;
      animation.updatePlaybackRate?.(-4);
      animation.onfinish = () => animation.cancel();
    }
    setState(Date.now() - current.at < 350 ? "hint" : "idle");
  }, []);

  const active = state === "holding" || state === "armed";
  useEffect(() => {
    // A page can show a hold button in every row, so only the pressed one listens to the window.
    if (!active) return undefined;
    // Releasing outside the button must stop the hold as well.
    const stop = () => cancel();
    const disarm = () => {
      cancel();
      setState((current) => current === "armed" ? "idle" : current);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") disarm(); };
    const hide = () => { if (document.hidden) disarm(); };
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("blur", disarm);
    window.addEventListener("keydown", escape);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("blur", disarm);
      window.removeEventListener("keydown", escape);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [active, cancel]);
  useEffect(() => () => {
    if (running.current) window.clearTimeout(running.current.timer);
    running.current = null;
  }, []);
  useEffect(() => {
    if (!disabled) return;
    cancel();
    setState((current) => current === "armed" ? "idle" : current);
  }, [disabled, cancel]);
  useEffect(() => {
    if (state !== "armed" && state !== "done" && state !== "hint") return undefined;
    const timer = window.setTimeout(() => setState("idle"), state === "armed" ? 4000 : 1200);
    return () => window.clearTimeout(timer);
  }, [state]);

  function start() {
    if (running.current || disabled || state === "done") return;
    setState("holding");
    const animation = animate(fill.current, [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: holdMs, fill: "forwards" });
    const timer = window.setTimeout(() => {
      running.current = null;
      animation?.cancel();
      setState("done");
      if (button.current && !button.current.disabled) latest.current(button.current);
    }, holdMs);
    running.current = { timer, animation, at: Date.now() };
  }

  return <button type="button" aria-description="Hold to Confirm" {...props} ref={button} disabled={disabled} data-hold-state={state}
    className={`${className} sp-hold ${state === "holding" ? "sp-holding" : ""} ${state === "armed" ? "sp-armed" : ""} ${state === "done" ? "sp-done" : ""}`}
    onPointerDown={(event) => { if (event.button === 0) { pointerUsed.current = true; start(); } }}
    onPointerLeave={(event) => {
      if (pointerUsed.current) {
        cancel();
        // Released outside, no click follows that would reset this. Back on the button, the click comes first.
        window.addEventListener("pointerup", () => window.setTimeout(() => { pointerUsed.current = false; }), { once: true });
      }
      props.onPointerLeave?.(event);
    }}
    onPointerMove={(event) => {
      // Touch can retain implicit pointer capture outside the original target.
      if (pointerUsed.current && running.current && event.pointerType === "touch") {
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) cancel();
      }
      props.onPointerMove?.(event);
    }}
    onContextMenu={(event) => { if (pointerUsed.current) event.preventDefault(); }}
    onKeyDown={(event) => { if (event.key === " " || event.key === "Enter") { event.preventDefault(); if (!event.repeat) { pointerUsed.current = false; start(); } } }}
    onKeyUp={(event) => { if (event.key === " " || event.key === "Enter") { event.preventDefault(); cancel(); } }}
    onBlur={() => { cancel(); setState((current) => current === "armed" ? "idle" : current); }}
    onClick={(event) => {
      if (pointerUsed.current) { pointerUsed.current = false; return; }
      if (state === "armed") { setState("done"); onConfirm(event.currentTarget); } else if (state !== "done") setState("armed");
    }}>
    <span ref={fill} className="sp-hold-fill" aria-hidden="true" />
    {state === "armed" ? <span aria-live="polite">Click Again to Confirm</span> : <>{state === "done" && <CheckDraw />}{children}</>}
    {state === "hint" && <span className="sp-hint" role="status">Hold to Confirm</span>}
  </button>;
}

/** Runs an async action in the button itself: spinner, then a drawn check. Errors go to onError and the label returns. */
export function RunButton({ run, busyLabel = "Working…", doneLabel = "Done", onError, className = "sp-btn", children, disabled, ...props }: Omit<ComponentProps<"button">, "onClick" | "onError"> & {
  run: (trigger: HTMLButtonElement) => Promise<unknown>; busyLabel?: string; doneLabel?: string; onError?: (message: string) => void; children: ReactNode;
}) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (state !== "done") return undefined;
    const timer = window.setTimeout(() => setState("idle"), 1500);
    return () => window.clearTimeout(timer);
  }, [state]);
  return <button type="button" {...props} disabled={disabled || state === "busy"} aria-busy={state === "busy" || undefined} className={`${className} ${state === "done" ? "sp-done" : ""}`} onClick={async (event) => {
    // Still showing the check: a second click would run the action again.
    if (state !== "idle") return;
    setState("busy");
    try {
      // Returning false means "nothing happened" (for example a cancelled dialog): no check is drawn.
      const result = await run(event.currentTarget);
      if (mounted.current) setState(result === false ? "idle" : "done");
    } catch (error) {
      if (mounted.current) setState("idle");
      onError?.(error instanceof Error ? error.message : String(error));
    }
  }}>{state === "busy" ? <><span className="sp-spinner" aria-hidden="true" />{busyLabel.endsWith("…") ? busyLabel : <span className="loading-dots">{busyLabel}</span>}</> : state === "done" ? <><CheckDraw />{doneLabel}</> : children}</button>;
}
