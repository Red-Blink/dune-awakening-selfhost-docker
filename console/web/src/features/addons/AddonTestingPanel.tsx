import { useLayoutEffect, useRef, useState } from "react";
import { addonTestingApi, type AddonTestingState } from "../../api/addons";
import { ApiError } from "../../api/client";
import { formatAddonError, formatPermissionLabel, normalizeAddonBridgeRequest } from "./addonUi";

type Props = {
  state: AddonTestingState;
  onState: (state: AddonTestingState) => void;
  confirmAction: (message: string, options?: { danger?: boolean; confirmLabel?: string }) => Promise<boolean>;
};

export function AddonTestingPanel({ state, onState, confirmAction }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [previewFrame, setPreviewFrame] = useState<{ buildId: string; src: string } | null>(null);
  const [diagnostics, setDiagnostics] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const build = state.current;
  const preview = build?.approved && build.buildId === previewFrame?.buildId ? build : null;

  useLayoutEffect(() => {
    if (!preview || !previewFrame) return;
    const currentBuild = preview;
    let active = true;
    let pending = 0;
    function record(message: string) {
      const text = message.slice(0, 600);
      setDiagnostics((current) => current.at(-1) === text ? current : [...current.slice(-39), text]);
    }
    function receive(event: MessageEvent) {
      const source = frame.current?.contentWindow;
      if (!source || event.source !== source || event.origin !== "null") return;
      if (event.data?.type === "dune-addon-test-diagnostic" && typeof event.data.message === "string") {
        record(event.data.message);
        return;
      }
      const request = normalizeAddonBridgeRequest(event.data);
      if (!request || request.addonId !== currentBuild.id || request.requestId.length > 128 || request.action.length > 128) return;
      function respond(answer: { ok: boolean; result?: unknown; error?: string }) {
        if (active) source?.postMessage({ type: "dune-addon-response", requestId: request?.requestId, ...answer }, "*");
      }
      if (pending >= 8) {
        const message = "Too many preview requests are running.";
        record(message);
        respond({ ok: false, error: message });
        return;
      }
      pending += 1;
      void addonTestingApi.bridge(currentBuild.buildId, request.action, request.payload).then((response) => {
        if (response.ok) respond({ ok: true, result: response.result });
        else throw new Error("The Console could not complete this action.");
      }).catch((failure) => {
        if (!active) return;
        const message = formatAddonError(failure);
        record(`${request.action} — ${message}`);
        respond({ ok: false, error: message });
      }).finally(() => { pending -= 1; });
    }
    window.addEventListener("message", receive);
    return () => {
      active = false;
      window.removeEventListener("message", receive);
    };
  }, [preview, previewFrame]);

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (failure) {
      setError(formatAddonError(failure));
      if (failure instanceof ApiError && failure.status === 409) {
        const latest = await addonTestingApi.status().catch(() => null);
        if (latest) onState(latest);
      }
    } finally {
      setBusy(false);
    }
  }

  function update(operation: () => Promise<AddonTestingState>) {
    return run(async () => {
      const next = await operation();
      setPreviewFrame(null);
      setDiagnostics([]);
      onState(next);
    });
  }

  function chooseFile(file: File | undefined) {
    if (!file || busy) return;
    if (file.size > state.maxUploadBytes) {
      setError("The ZIP exceeds the upload limit.");
      return;
    }
    void update(() => addonTestingApi.upload(file, build));
  }

  async function removeBuild() {
    if (build && await confirmAction("Remove the current and previous test builds and their test data?", { danger: true, confirmLabel: "Remove Test Builds" })) {
      await update(() => addonTestingApi.remove(build.buildId));
    }
  }

  function openPreview() {
    if (!build) return;
    void run(async () => {
      if (!build.approved) onState(await addonTestingApi.approve(build));
      const { src } = await addonTestingApi.preview(build.buildId);
      setDiagnostics([]);
      setPreviewFrame({ buildId: build.buildId, src });
    });
  }

  return <section className="action-section addon-testing-panel" aria-label="Addon Testing" aria-busy={busy}>
    <div className="panel-title">
      <h3>Addon Testing</h3>
      <button type="button" disabled={busy} onClick={() => void update(() => addonTestingApi.setEnabled(false))}>Disable Testing</button>
    </div>
    <p>Preview a local ZIP with approved Console reads and isolated test storage. Game changes and scheduled jobs are blocked.</p>
    <div className="addon-testing-toolbar">
      <input ref={input} hidden type="file" accept=".zip,application/zip" aria-label="Addon ZIP" onChange={(event) => {
        chooseFile(event.target.files?.[0]);
        event.target.value = "";
      }} />
      <button type="button" disabled={busy} onClick={() => input.current?.click()}>{build ? "Replace Build" : "Upload ZIP"}</button>
      {build && !preview && <button type="button" disabled={busy} onClick={openPreview}>{build.approved ? "Open Preview" : "Approve & Open Preview"}</button>}
      {preview && <button type="button" disabled={busy} onClick={() => setPreviewFrame(null)}>Close Preview</button>}
      {build && state.previous && <button type="button" disabled={busy} onClick={() => void update(() => addonTestingApi.rollback(build.buildId))}>Restore Previous Build</button>}
      {build && <button type="button" disabled={busy} onClick={() => void removeBuild()}>Remove Test Builds</button>}
    </div>
    {busy && <p role="status">Working on your test build…</p>}
    {error && <p className="danger-note" role="alert">{error}</p>}
    {build && <div className="addon-testing-build">
      <div className="panel-title">
        <strong>{build.name} <span className="muted">v{build.version}</span></strong>
        <span className="muted">{new Date(build.uploadedAt).toLocaleString()}</span>
      </div>
      <p><strong>Preview Permissions</strong> · {build.previewPermissions.length ? build.previewPermissions.map(formatPermissionLabel).join(", ") : "None"}</p>
      {build.permissions.some((permission) => !build.previewPermissions.includes(permission)) && <p>
        <strong>Unavailable in Preview</strong> · {build.permissions.filter((permission) => !build.previewPermissions.includes(permission)).map(formatPermissionLabel).join(", ")}
      </p>}
      <details className="addon-testing-details"><summary>Build Details</summary><p>SHA-256 <code>{build.sha256}</code></p>
        {state.previous && <p><strong>Previous Build</strong> · {state.previous.name} v{state.previous.version} · {new Date(state.previous.uploadedAt).toLocaleString()}</p>}
      </details>
    </div>}
    {preview && previewFrame && <iframe key={previewFrame.src} ref={frame} className="addon-frame" title={preview.name} src={previewFrame.src} sandbox="allow-scripts" referrerPolicy="no-referrer" />}
    {(preview || diagnostics.length > 0) && <details className="addon-testing-details" open={diagnostics.length > 0}>
      <summary>Preview Diagnostics</summary>
      {diagnostics.length ? <ul className="addon-testing-diagnostics" role="log">{diagnostics.map((message, index) => <li key={index}>{message}</li>)}</ul> : <p>No preview errors reported.</p>}
    </details>}
  </section>;
}
