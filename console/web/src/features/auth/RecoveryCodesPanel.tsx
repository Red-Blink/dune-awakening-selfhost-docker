import { useState, type ReactNode } from "react";
import { Copy, Download } from "lucide-react";
import { copyText } from "../../lib/clipboard";
import { saveDownload } from "../bases/saveDownload";

type RecoveryCodesPanelProps = {
  codes: string[];
  /**
   * Heading level for the caller's document outline. The login screen is a
   * full-page takeover and owns an `h1`; the settings section sits under the
   * panel's own `h2`, so it needs `h3` -- emitting `h1` there produced a second
   * page-level heading nested under an h2 (an inverted outline, WCAG 1.3.1),
   * which no lint in console/web would have caught.
   */
  headingLevel?: "h1" | "h3";
  heading: string;
  intro: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  acknowledged: boolean;
  onAcknowledgedChange: (next: boolean) => void;
};

/**
 * The "here are your recovery codes, confirm you saved them" gate (RFC §4).
 *
 * Shared deliberately between first-time enrollment / recovery re-setup
 * (TotpSetupScreen) and the settings-panel regenerate action, so the two
 * cannot drift into saying different things about codes that are shown exactly
 * once and are unrecoverable afterwards. The surrounding chrome differs (a
 * full-screen login panel vs. an inline settings section), so only the codes +
 * acknowledgment block lives here.
 */
export function RecoveryCodesPanel({
  codes,
  heading,
  intro,
  confirmLabel,
  onConfirm,
  acknowledged,
  onAcknowledgedChange,
  headingLevel = "h1",
}: RecoveryCodesPanelProps) {
  const Heading = headingLevel;
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const sheet = () => `Dune Docker Console recovery codes\n\n${codes.join("\n")}\n`;
  async function copyCodes() {
    try {
      await copyText(codes.join("\n"));
      setCopied(true);
      setCopyFailed(false);
    } catch {
      // copyText throws when the browser blocks the clipboard (plain-HTTP LAN
      // addresses, mostly). Say so rather than showing a Copied that is not true.
      setCopied(false);
      setCopyFailed(true);
    }
  }
  return (
    <>
      <Heading className="recovery-codes-heading">{heading}</Heading>
      <p>{intro}</p>
      <ul className="totp-recovery-codes-list">
        {codes.map((recoveryCode) => <li key={recoveryCode}><code>{recoveryCode}</code></li>)}
      </ul>
      <div className="action-row recovery-codes-actions">
        <button type="button" onClick={() => { void copyCodes(); }}><Copy size={16} aria-hidden="true" /> {copied ? "Copied" : "Copy"}</button>
        <button type="button" onClick={() => { void saveDownload(new Response(sheet(), { headers: { "content-type": "text/plain" } }), "dune-console-recovery-codes.txt"); }}><Download size={16} aria-hidden="true" /> Download</button>
        {copyFailed && <span role="status" className="muted">Could not copy automatically. Select the codes and copy them by hand.</span>}
      </div>
      <label className="totp-ack-checkbox">
        <input
          type="checkbox"
          checked={acknowledged}
          onChange={(event) => onAcknowledgedChange(event.target.checked)}
        />
        <span>I have saved these codes somewhere safe</span>
      </label>
      <button type="button" disabled={!acknowledged} onClick={onConfirm}>{confirmLabel}</button>
    </>
  );
}
