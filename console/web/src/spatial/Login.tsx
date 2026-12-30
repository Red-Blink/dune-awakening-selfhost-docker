import { LoadingStatus } from "./LoadingStatus";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Clock, Eye, EyeOff, Info, TriangleAlert } from "lucide-react";
import { NamedInput } from "../components/common/accessibility";
import { animate } from "./behaviors";
import { useFloatingFrame } from "../skins/frame";
import { CheckDraw } from "./CheckDraw";

const SHAKE = [0, -9, 7, -5, 3, 0].map((x) => ({ transform: `translateX(${x}px)` }));

/**
 * Sign-in screen. The same card stays while the Console loads after a successful
 * sign-in (opening), so the way in reads as one movement.
 */
export function LoginScreen({ onSignIn, checking = false, opening = false, welcome = false, expired = false, error = "", version = "", docsUrl, helpUrl }: {
  onSignIn: (password: string) => Promise<void>; /** The server has not said yet whether a session exists. */ checking?: boolean; opening?: boolean; welcome?: boolean; expired?: boolean; error?: string; version?: string; /** Links in the footer of the floating frame. */ docsUrl?: string; helpUrl?: string;
}) {
  const floating = useFloatingFrame();
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [missing, setMissing] = useState(false);
  const card = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    if (!opening && !checking) input.current?.focus({ preventScroll: true });
    return () => { mounted.current = false; };
  }, [opening, checking]);
  const problem = missing ? "Enter the admin password." : error;
  useEffect(() => {
    if (!problem || busy) return;
    animate(card.current, SHAKE, { duration: 420 });
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, [problem, busy]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || opening) return;
    if (!password) { setMissing(true); return; }
    setMissing(false);
    setBusy(true);
    try { await onSignIn(password); } finally { if (mounted.current) setBusy(false); }
  }

  return <main className={`login-screen sp-login ${floating && password && !opening ? "typing" : ""}`}>
    <div className="sp-login-art" aria-hidden="true">{floating && <i />}</div>
    {checking ? <div className="sp-login-stage"><LoadingStatus label="Checking Your Session" /></div> : <div className="sp-login-stage">
      <form ref={card} className="login-panel sp-login-card" onSubmit={(event) => void submit(event)}>
        {floating ? <img src="/dune-docker-logo.png" alt="Dune Docker Console logo" /> : <div className="sp-login-crest">
          <span aria-hidden="true" />
          <img src="/dune-docker-logo.png" alt="Dune Docker Console logo" />
          <span aria-hidden="true" />
        </div>}
        <div><h1>Dune Docker Console</h1><p>Beyond the Dunes, Every Choice Shapes the Future</p></div>
        {opening ? <div className="sp-login-opening" role="status">{welcome ? <><CheckDraw big /><strong>Welcome Back</strong></> : <span className="sp-spinner" aria-hidden="true" />}<span className="loading-dots">Loading Console</span></div> : <>
          {problem && !busy ? <div className="sp-note bad" role="alert"><TriangleAlert size={18} aria-hidden="true" /><span>{problem}</span></div>
            : expired && !busy ? <div className="sp-note" role="alert"><Clock size={18} aria-hidden="true" /><span>Your browser login session expired. Sign in again to continue.</span></div>
            : capsLock ? <div className="sp-note" role="status"><Info size={18} aria-hidden="true" /><span>Caps Lock is on.</span></div> : null}
          <div className="sp-login-field">
            <NamedInput ref={input} type={shown ? "text" : "password"} name="password" autoComplete="current-password" autoCapitalize="off" spellCheck={false} value={password} placeholder="Admin Password" aria-invalid={Boolean(problem) || undefined}
              onChange={(event) => { setPassword(event.target.value); setMissing(false); }} onKeyUp={(event) => setCapsLock(Boolean(event.getModifierState?.("CapsLock")))} />
            <button type="button" className="sp-btn ghost square sm" aria-label={shown ? "Hide Password" : "Show Password"} aria-pressed={shown} onClick={() => { setShown((current) => !current); input.current?.focus(); }}>{shown ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}</button>
          </div>
          <button type="submit" className="sp-btn primary block" disabled={busy}>{busy ? <><span className="sp-spinner" aria-hidden="true" /><span className="loading-dots">Signing In</span></> : <><span>Sign In</span>{!floating && <ArrowRight size={18} aria-hidden="true" />}</>}</button>
        </>}
      </form>
    </div>}
    {!checking && (floating || version) && <footer className="sp-login-foot">{floating ? <>
      {version && <span>{version}</span>}
      {docsUrl && <a href={docsUrl} target="_blank" rel="noreferrer">Documentation</a>}
      {helpUrl && <a href={helpUrl} target="_blank" rel="noreferrer">Get Help</a>}
    </> : version}</footer>}
  </main>;
}
