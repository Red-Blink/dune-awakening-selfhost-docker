import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

// As long as the .update-skeleton exit animation in styles.css.
const HANDOFF_MS = 800;

// Shows a skeleton in the shape of the result while a check runs, then hands
// over: the skeleton dissolves on top while the new values come into focus.
// The result is usable at once; only the decoration on top is still leaving.
export function UpdateHandoff({ checking, hasAction, children }: { checking: boolean; hasAction: boolean; children: ReactNode }) {
  const [phase, setPhase] = useState<"checking" | "handoff" | "idle">(checking ? "checking" : "idle");
  const contentRef = useRef<HTMLDivElement>(null);
  const [last, setLast] = useState({ height: 0, hasAction: false });
  if (checking && phase !== "checking") setPhase("checking");
  if (!checking && phase === "checking") setPhase("handoff");

  useEffect(() => {
    if (phase !== "handoff") return;
    const timeout = window.setTimeout(() => setPhase("idle"), HANDOFF_MS);
    return () => window.clearTimeout(timeout);
  }, [phase]);

  // The previous result's size keeps the cards from jumping during a check.
  useLayoutEffect(() => {
    if (checking) return;
    const height = contentRef.current?.offsetHeight || 0;
    setLast((current) => current.height === height && current.hasAction === hasAction ? current : { height, hasAction });
  });

  return <div className={`update-handoff ${phase}`} aria-busy={checking} style={checking && last.height ? { minHeight: last.height } : undefined}>
    {!checking && <div className="update-handoff-content" ref={contentRef}>{children}</div>}
    {phase !== "idle" && <div className="update-skeleton" aria-hidden="true">
      <div><i className="label" /><i className="value" /></div>
      <div><i className="label" /><i className="value" /></div>
      <i className="line" />
      {last.hasAction && <i className="action" />}
    </div>}
  </div>;
}
