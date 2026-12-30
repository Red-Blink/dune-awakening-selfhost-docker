import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { HoldButton } from "../../spatial/confirm";
import { modalFocus } from "./accessibility";
export type ConfirmDialogDetail = { label: string; value: string; tone?: "accent" | "success" | "danger" };

// "tertiary" is an optional third choice (e.g. the restart queue's "Restart
// Immediately" alongside "Queue Restart" and "Cancel"). "quaternary" is a
// fourth (e.g. "Restart later"). Dialogs without those labels only ever
// resolve "confirm" or "cancel".
export type ConfirmDialogOutcome = "confirm" | "cancel" | "tertiary" | "quaternary";

export type ConfirmDialogRequest = {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  tertiaryLabel?: string;
  tertiaryDanger?: boolean;
  quaternaryLabel?: string;
  danger: boolean;
  details?: ConfirmDialogDetail[];
  warning?: string;
  resolve: (outcome: ConfirmDialogOutcome) => void;
};

export function ConfirmDialog({ request, onClose }: { request: ConfirmDialogRequest | null; onClose: (outcome: ConfirmDialogOutcome) => void }) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!request) return undefined;
    closeButtonRef.current?.focus();
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      // A restore or import can already have a dialog open underneath.
      event.preventDefault();
      event.stopImmediatePropagation();
      closeRef.current("cancel");
    }
    window.addEventListener("keydown", closeOnEscape, true);
    return () => window.removeEventListener("keydown", closeOnEscape, true);
  }, [request]);

  if (!request) return null;
  // A tertiary or quaternary button makes this a 3- or 4-button row (Cancel /
  // Restart Later / Restart Immediately / Queue Restart, etc.) that doesn't
  // fit the base modal's 440px width -- widen it the same way
  // RestartMessagesModal's action row does, for every dialog that ever adds
  // a third or fourth choice, not just this one caller.
  const modalClassName = ["confirm-modal", request.danger || request.tertiaryDanger ? "danger" : "", (request.tertiaryLabel || request.quaternaryLabel) ? "confirm-modal-wide" : ""].filter(Boolean).join(" ");
  // Dangerous choices are held; the rest stay a click.
  const actionButton = (choice: "confirm" | "tertiary", label: string, danger: boolean) => danger
    ? <HoldButton className="danger" onConfirm={() => onClose(choice)}>{label}</HoldButton>
    : <button className={choice === "confirm" ? "success" : undefined} onClick={() => onClose(choice)}>{label}</button>;
  const confirmButton = actionButton("confirm", request.confirmLabel, request.danger);
  const tertiaryButton = request.tertiaryLabel && actionButton("tertiary", request.tertiaryLabel, request.tertiaryDanger ?? request.danger);
  // On body: the frame behind recedes with a transform, which would trap a fixed overlay inside it.
  return createPortal(<div ref={modalFocus} className="modal-overlay sp-overlay" role="presentation" onMouseDown={() => onClose("cancel")}>
    <section className={modalClassName} role="dialog" aria-modal="true" aria-labelledby="confirm-modal-title" aria-describedby="confirm-modal-message" onMouseDown={(event) => event.stopPropagation()}>
      <div className="confirm-modal-title">
        <h3 id="confirm-modal-title">{request.title}</h3>
        <button ref={closeButtonRef} className="icon-action" aria-label="Close dialog" onClick={() => onClose("cancel")}><X size={18} /></button>
      </div>
      <p id="confirm-modal-message">{request.message}</p>
      {request.warning && <div className="confirm-modal-warning">
        {request.warning}
      </div>}
      {request.details?.length ? <dl className="confirm-modal-details">
        {request.details.map((detail) => <div key={`${detail.label}-${detail.value}`}><dt>{detail.label}</dt><dd className={detail.tone || "accent"}>{detail.value}</dd></div>)}
      </dl> : null}
      {request.quaternaryLabel ? (
        // A 4th choice splits into two clusters -- "not restarting now"
        // (Cancel, quaternary) vs "restarting soon" (tertiary, confirm) --
        // separated by a divider, so the grouping is visible rather than
        // four equal-weight buttons in a row.
        <div className="confirm-modal-actions confirm-modal-actions-grouped">
          <div className="confirm-modal-action-group">
            <button onClick={() => onClose("cancel")}>{request.cancelLabel}</button>
            <button onClick={() => onClose("quaternary")}>{request.quaternaryLabel}</button>
          </div>
          <div className="confirm-modal-action-divider" aria-hidden="true" />
          <div className="confirm-modal-action-group">
            {tertiaryButton}
            {confirmButton}
          </div>
        </div>
      ) : (
        <div className="confirm-modal-actions">
          <button onClick={() => onClose("cancel")}>{request.cancelLabel}</button>
          {tertiaryButton}
          {confirmButton}
        </div>
      )}
    </section>
  </div>, document.body);
}
