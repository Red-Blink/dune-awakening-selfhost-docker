import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, type LucideIcon } from "lucide-react";
import { CheckDraw, Expand } from "../../spatial";

export type FlowStep = { title: string; ok: boolean; summary: string; body: ReactNode };
export type FlowResult = { title: string; text: string };

export function TaskIcon({ icon: Icon }: { icon: LucideIcon }) { return <span className="sp-at-ic"><Icon size={18} aria-hidden="true" /></span>; }
export function TaskHead({ icon, title, text }: { icon: LucideIcon; title: string; text: string }) {
  return <div className="sp-at-tile-head"><TaskIcon icon={icon} /><div><h2>{title}</h2><p className="muted">{text}</p></div></div>;
}

/**
 * A card that grows into three short steps, one in focus at a time. The last step runs the action: `run` resolves to
 * what was really done, or to null when nothing happened (for example a declined question). When it throws, the steps
 * stay as they are and the reason is shown.
 */
export function TaskFlow({ icon: Icon, title, text, steps, action, busyLabel = "Working...", origin, run, onReset, onClose }: {
  icon: LucideIcon; title: string; text: string; steps: FlowStep[]; action: string; busyLabel?: string; origin: HTMLElement | null;
  run: () => Promise<FlowResult | null>; onReset: () => void; onClose: () => void;
}) {
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<FlowResult | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    box.current?.querySelector<HTMLElement>(".sp-at-step-body :is(input, textarea, select, button):not(:disabled)")?.focus({ preventScroll: true });
  }, [at, result]);
  function go(step: number) { moved.current = true; setError(""); setAt(step); }
  async function finish() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const done = await run();
      if (done) { moved.current = true; setResult(done); }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }
  const last = at === steps.length - 1;
  return <Expand origin={origin} label={title} width={720} height={780} className="sp-at" onClose={onClose} header={<TaskHead icon={Icon} title={title} text={text} />}>{(close) => result
    ? <div className="sp-at-finish" role="status"><CheckDraw big /><h2>{result.title}</h2><p className="muted">{result.text}</p><div className="sp-flex"><button type="button" className="sp-btn" onClick={() => { onReset(); setResult(null); go(0); }}>Do Another</button><button type="button" className="sp-btn primary" autoFocus onClick={close}>Finish</button></div></div>
    : <div className="sp-at-flow" ref={box}>{steps.map((step, index) => <section key={step.title} className={`sp-at-step ${index < at ? "is-done" : index > at ? "is-next" : ""}`}>
      <button type="button" className="sp-at-step-head" disabled={index >= at || busy} aria-expanded={index === at} onClick={() => go(index)}><span className="sp-at-no">{index < at ? <CheckDraw /> : index + 1}</span><strong>{step.title}</strong>{index < at && <><span className="muted sp-at-sum" data-no-translate>{step.summary}</span><span className="sp-at-edit">Change</span></>}</button>
      {index === at && <fieldset className="sp-at-step-body" disabled={busy}>{step.body}{last && error && <p className="sp-note bad" role="alert">{error}</p>}
        <div className="sp-flex sp-at-foot">{last ? <button type="button" className="sp-btn primary" disabled={busy || steps.some(({ ok }) => !ok)} onClick={() => void finish()}>{busy ? <><span className="sp-spinner" aria-hidden="true" />{busyLabel}</> : <><Icon size={16} aria-hidden="true" />{action}</>}</button>
          : <button type="button" className="sp-btn primary" disabled={!step.ok} onClick={() => go(at + 1)}>Continue<ArrowRight size={16} aria-hidden="true" /></button>}</div></fieldset>}
    </section>)}</div>}</Expand>;
}

/** The message as players see it. */
export function Banner({ title, body }: { title: string; body: string }) {
  return <div className="sp-at-banner" data-no-translate>{title && <strong>{title}</strong>}<span>{body}</span></div>;
}
