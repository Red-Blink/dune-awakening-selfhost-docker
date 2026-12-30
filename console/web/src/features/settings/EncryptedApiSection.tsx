import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { encryptedApiApi, type EncryptedApiStatus } from "../../api/encryptedApi";
import { SettingSwitch } from "../../components/common/SettingSwitch";
import { InlineActionResult, type InlineActionResultState } from "../../components/common/InlineActionResult";
import { copyText } from "../../lib/clipboard";

function statusLabel(status: EncryptedApiStatus) {
  if (!status.available) return "Not Available";
  if (!status.enabled) return "Disabled";
  if (!status.running) return "Stopped";
  if (status.health === "starting") return "Starting";
  if (status.health === "unhealthy") return "Unhealthy";
  return "Running";
}

export function EncryptedApiSection() {
  const [status, setStatus] = useState<EncryptedApiStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [changingTo, setChangingTo] = useState(false);
  const [copied, setCopied] = useState<"address" | "fingerprint" | null>(null);
  const [statusError, setStatusError] = useState("");
  const [result, setResult] = useState<InlineActionResultState | null>(null);
  const mounted = useRef(false);
  const busyRef = useRef(false);
  const revision = useRef(0);

  useEffect(() => {
    let active = true;
    let timer: number;
    mounted.current = true;
    async function refresh() {
      const requestedRevision = revision.current;
      try {
        if (!busyRef.current) {
          const next = await encryptedApiApi.status();
          if (active && requestedRevision === revision.current && !busyRef.current) {
            setStatus(next);
            setStatusError("");
          }
        }
      } catch (error) {
        if (active && requestedRevision === revision.current && !busyRef.current) {
          setStatusError(error instanceof Error ? error.message : String(error));
        }
      } finally {
        // Schedule after completion so slow requests never overlap. Continue
        // after healthy/failed states too, including changes made through SSH.
        if (active) timer = window.setTimeout(() => { void refresh(); }, 5000);
      }
    }
    void refresh();
    return () => {
      active = false;
      mounted.current = false;
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function toggle(enabled: boolean) {
    busyRef.current = true;
    revision.current += 1;
    setBusy(true);
    setChangingTo(enabled);
    setStatusError("");
    setResult(null);
    try {
      const next = await encryptedApiApi.setEnabled(enabled);
      if (!mounted.current) return;
      setStatus(next);
    } catch (error) {
      if (!mounted.current) return;
      setResult({ key: "toggle", tone: "danger", text: error instanceof Error ? error.message : String(error) });
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function copyValue(kind: "address" | "fingerprint", value: string) {
    try {
      await copyText(value);
      if (mounted.current) setCopied(kind);
    } catch {
      if (!mounted.current) return;
      setCopied(null);
      setResult({ key: "copy", tone: "danger", text: "Could not copy automatically. Select the value and copy it manually." });
    }
  }

  if (status === null) return statusError
    ? <p className="sp-note bad" role="alert">Could not load API status: {statusError} Retrying automatically.</p>
    : <p className="muted loading-dots" role="status">Loading Encrypted API Access</p>;

  const address = `https://${window.location.hostname}:${status.port}`;
  const enabled = busy ? changingTo : status.enabled;
  const label = busy ? changingTo ? "Starting" : "Stopping" : statusLabel(status);
  const needsAttention = enabled && !busy && (!status.running || status.health === "unhealthy");

  const shown = status.available && Boolean(enabled);
  return <div>
    <div className="sp-setting sp-set-api">
      <div><h2 id="encrypted-api-title">Encrypted API Access</h2><small>Lets external tools read the Console API over HTTPS with a key. Your own sign-in address stays the same.</small></div>
      <span className={`sp-badge ${needsAttention ? "bad" : label === "Running" ? "ok" : busy || label === "Starting" ? "warn" : ""}`} role="status" aria-label="Encrypted API Status" title={busy && changingTo ? "The first start can take a minute." : undefined}>{(busy || label === "Starting") && <span className="sp-spinner" aria-hidden="true" />}<span>{label}</span></span>
      {status.available && <SettingSwitch labelledBy="encrypted-api-title" disabled={busy} onLabel="" offLabel="" checked={Boolean(enabled)} onChange={(next) => { void toggle(next); }} />}
    </div>
    {statusError && <p className="sp-note bad" role="alert">Could not refresh API status: {statusError} Retrying automatically.</p>}
    {!status.available && <p className="sp-note">This installation does not include the encrypted API access. Update Dune Docker to get it.</p>}
    {result && <div role="alert">
      <InlineActionResult result={result} resultKey="toggle" />
      <InlineActionResult result={result} resultKey="copy" />
    </div>}
    <div className={`sp-set-fold ${shown ? "open" : ""}`}><div>{shown && <>
      <div className="sp-cols" style={{ "--sp-a": "1fr" } as React.CSSProperties}>
        <div className="sp-inset sp-set-copy"><div><span>API Address</span><code>{address}</code></div>
          <button type="button" className="sp-btn sm" aria-label="Copy API address" onClick={() => { void copyValue("address", address); }}><Copy size={16} aria-hidden="true" />{copied === "address" ? "Copied" : "Copy"}</button></div>
        <div className="sp-inset sp-set-copy"><div><span>Key Fingerprint</span>{status.fingerprint ? <code title={status.fingerprint}>{status.fingerprint}</code> : <small>Created when access is first enabled.</small>}</div>
          {status.fingerprint && <button type="button" className="sp-btn sm" aria-label="Copy key fingerprint" onClick={() => { void copyValue("fingerprint", status.fingerprint); }}><Copy size={16} aria-hidden="true" />{copied === "fingerprint" ? "Copied" : "Copy"}</button>}</div>
      </div>
      <p className="sp-set-hint">Allow TCP {status.port} in the firewall for other computers, and compare the fingerprint before you trust the connection.</p>
    </>}</div></div>
  </div>;
}
