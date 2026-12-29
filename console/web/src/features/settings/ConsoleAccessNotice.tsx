import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import { Facts } from "../../spatial";
import { InlineActionResult, type InlineActionResultState } from "../../components/common/InlineActionResult";
import { post } from "../../api/client";

export type ConsoleAccessStatus = {
  pending: boolean; configuredCount: number; activeCount: number;
  canConfirm: boolean; fingerprint: string; recovery: string;
};
type Props = {
  status?: ConsoleAccessStatus;
  confirmAction: (message: string, options?: { title?: string; confirmLabel?: string; danger?: boolean }) => Promise<boolean>;
  onConfirmed: () => Promise<void>;
};
export function ConsoleAccessNotice({ status, confirmAction, onConfirmed }: Props) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<InlineActionResultState | null>(null);
  if (!status?.pending) return null;
  async function confirm() {
    if (!status || !(await confirmAction(
      "Activate the IP restrictions configured in .env? Only listed addresses will be able to open the Console. Make sure every administrator's address is included and that you have SSH access for recovery.",
      { title: "Confirm Console Access", confirmLabel: "Activate Restrictions", danger: true }
    ))) return;
    setBusy(true);
    setResult(null);
    try {
      await post("/api/settings/console-access/confirm", { confirmed: true, fingerprint: status.fingerprint });
      await onConfirmed();
    } catch (error) {
      setResult({ key: "access", tone: "danger", text: error instanceof Error ? error.message : String(error) });
    } finally { setBusy(false); }
  }
  return <section className="sp-card sp-set-wide" role="region" aria-label="Console Access Review">
    <div className="sp-flex between">
      <div className="sp-cell sp-set-review"><ShieldAlert size={18} aria-hidden="true" /><div><strong>IP Restrictions Await Your Review</strong><small>{status.activeCount
        ? "Updated IP restrictions await confirmation. Your current restrictions remain active."
        : `${status.configuredCount} ${status.configuredCount === 1 ? "address is" : "addresses are"} set in .env but not active yet. Console access has been preserved until you confirm.`}</small></div></div>
      <button type="button" className="sp-btn" disabled={busy || !status.canConfirm} onClick={() => { void confirm(); }}>{busy ? "Activating..." : "Activate Restrictions"}</button>
    </div>
    {!status.canConfirm && <p className="sp-note bad">Activation is blocked because these restrictions would exclude your current connection or contain an invalid address. Correct the setting using SSH first.</p>}
    <InlineActionResult result={result} resultKey="access" />
    <details className="sp-more"><summary>Addresses and Recovery</summary><Facts items={[["Configured Addresses", status.configuredCount], ["Active Addresses", status.activeCount], ["If You Are Locked Out", status.recovery]]} /></details>
  </section>;
}
