import { useEffect, useState } from "react";

/** Announce the task once. Only longer waits need a clock, and it is visual only. */
export function LoadingStatus({ label, className = "" }: { label: string; className?: string }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = Date.now();
    setSeconds(0);
    let tick: number | undefined;
    const update = () => setSeconds(Math.floor((Date.now() - start) / 1000));
    const delay = window.setTimeout(() => {
      update();
      tick = window.setInterval(update, 1000);
    }, 8000);
    return () => { window.clearTimeout(delay); window.clearInterval(tick); };
  }, [label]);

  return <span className={`sp-loading-status ${className}`} role="status">
    <span className="sp-spinner" aria-hidden="true" />
    <span className="loading-dots">{label.replace(/(?:\.{3}|…)\s*$/, "")}</span>
    {seconds >= 8 && <span className="sp-loading-time" aria-hidden="true" data-no-translate>
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>}
  </span>;
}
