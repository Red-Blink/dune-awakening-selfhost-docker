import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { SegmentedControl } from "../../components/common/SegmentedControl";
import { VOICE_BLOCK_REASON_LENGTH, type VoiceBlockMinutes } from "../../api/voiceRelay";

type Duration = "15" | "60" | "1440" | "10080" | "forever";

const DURATIONS: { value: Duration; label: string; ariaLabel?: string }[] = [
  { value: "15", label: "15 min", ariaLabel: "15 minutes" },
  { value: "60", label: "1 hour" },
  { value: "1440", label: "24 hours" },
  { value: "10080", label: "7 days" },
  { value: "forever", label: "Until removed" }
];

// Stops a player from speaking over the voice relay. Submitting closes the dialog; the caller
// reports the outcome next to its button.
export function VoiceBlockDialog({ playerName, onClose, onSubmit }: {
  playerName: string;
  onClose: () => void;
  onSubmit: (durationMinutes: VoiceBlockMinutes, reason: string) => void;
}) {
  const [duration, setDuration] = useState<Duration>("60");
  const [reason, setReason] = useState("");
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // Focus moves in, stays in (Tab wraps), and goes back to the button that opened it.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => opener?.focus();
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>("button:not([disabled]), input:checked, input[type='text']")];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const inside = dialogRef.current.contains(document.activeElement);
      if (event.shiftKey && (document.activeElement === first || !inside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !inside)) {
        event.preventDefault();
        first.focus();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  function submit() {
    onSubmit(duration === "forever" ? null : Number(duration) as VoiceBlockMinutes, reason.trim());
  }

  return createPortal(<div className="modal-overlay" role="presentation" onMouseDown={onClose}>
    <section ref={dialogRef} className="confirm-modal confirm-modal-wide danger voice-block-dialog" role="dialog" aria-modal="true" aria-labelledby="voice-block-title" onMouseDown={(event) => event.stopPropagation()}>
      <div className="confirm-modal-title">
        <h3 id="voice-block-title">Block Voice</h3>
        <button ref={closeRef} type="button" className="icon-action" aria-label="Close dialog" onClick={onClose}><X size={18} /></button>
      </div>
      <p>{`${playerName} can still hear others, but nobody hears them. The block follows their account to any character.`}</p>
      <div className="voice-block-field">
        <span>How long</span>
        <SegmentedControl name="voice-block-duration" value={duration} options={DURATIONS} onChange={setDuration} ariaLabel="How long" />
      </div>
      <label className="voice-block-field">
        <span className="voice-block-label"><span>Reason (shown to the player)</span><span className="muted" data-no-translate>{reason.length}/{VOICE_BLOCK_REASON_LENGTH}</span></span>
        <input type="text" value={reason} maxLength={VOICE_BLOCK_REASON_LENGTH} onChange={(event) => setReason(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") submit(); }} />
      </label>
      <div className="confirm-modal-actions">
        <button type="button" onClick={onClose}>Cancel</button>
        <button type="button" className="danger" onClick={submit}>Block Voice</button>
      </div>
    </section>
  </div>, document.body);
}
