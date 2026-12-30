import { useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Eye, EyeOff } from "lucide-react";
import { SecretInput } from "../../components/SecretInput";

/** A hidden value that can be shown while it is typed. */
export function SecretField({ label, note, ...props }: { label: string; note?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  return <label className="sp-field"><span>{label}</span><span className="sp-set-secret">
    {shown ? <input {...props} aria-label={label} type="text" autoComplete="off" spellCheck={false} /> : <SecretInput {...props} aria-label={label} />}
    <button type="button" className="sp-btn ghost square sm" aria-label={shown ? `Hide ${label}` : `Show ${label}`} aria-pressed={shown} disabled={props.disabled} onClick={(event) => { event.preventDefault(); setShown(!shown); }}><Icon size={16} aria-hidden="true" /></button>
  </span>{note && <small>{note}</small>}</label>;
}
