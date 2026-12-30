import { useLayoutEffect, useRef, useState } from "react";
import { Eye, FileUp, Trash2, Undo2, X } from "lucide-react";
import { MenuButton } from "../../spatial";
import { addonTestingApi, type AddonTestingState } from "../../api/addons";
import { ApiError } from "../../api/client";
import { formatAddonError, formatPermissionLabel, normalizeAddonBridgeRequest } from "./addonUi";

type Props = {
  state: AddonTestingState;
  onState: (state: AddonTestingState) => void;
};

export function AddonTestingPanel({ state, onState }: Props) {
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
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

  function openPreview() {
    if (!build) return;
    void run(async () => {
      if (!build.approved) onState(await addonTestingApi.approve(build));
      const { src } = await addonTestingApi.preview(build.buildId);
      setDiagnostics([]);
      setPreviewFrame({ buildId: build.buildId, src });
    });
  }

  return <div className="sp-stack addon-testing-panel" aria-busy={busy}>
    <input ref={input} hidden type="file" accept=".zip,application/zip" aria-label="Addon ZIP" onChange={(event) => {
      chooseFile(event.target.files?.[0]);
      event.target.value = "";
    }} />
    {!build && <button type="button" className={`sp-addon-drop ${over ? "over" : ""}`} disabled={busy} onClick={() => input.current?.click()}
      onDragOver={(event) => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(event) => { event.preventDefault(); setOver(false); chooseFile(event.dataTransfer.files[0]); }}><FileUp size={26} aria-hidden="true" /><strong>Drop a ZIP or Click to Upload</strong><span>Up to {Math.round(state.maxUploadBytes / 2 ** 20)} MB</span></button>}
    {busy && <p role="status">Working on your test build…</p>}
    {error && <p className="sp-note bad" role="alert">{error}</p>}
    {build && <div className="sp-inset sp-stack-s">
      <div className="sp-flex between">
        <strong>{build.name} <span className="muted">v{build.version}</span></strong>
        <span className="muted sp-small" data-no-translate>{new Date(build.uploadedAt).toLocaleString()}</span>
        <div className="sp-flex">
          {!preview && <button type="button" className="sp-btn primary" disabled={busy} onClick={openPreview}><Eye size={16} aria-hidden="true" />{build.approved ? "Open Preview" : "Approve & Open Preview"}</button>}
          {preview && <button type="button" className="sp-btn" disabled={busy} onClick={() => setPreviewFrame(null)}><X size={16} aria-hidden="true" />Close Preview</button>}
          <MenuButton text="Build Actions" label="Build Actions" disabled={busy} items={[
            { label: "Replace Build", icon: FileUp, run: () => input.current?.click() },
            state.previous && { label: "Restore Previous Build", note: `${state.previous.name} v${state.previous.version}`, icon: Undo2, run: () => { void update(() => addonTestingApi.rollback(build.buildId)); } },
            "-",
            { label: "Remove Test Builds", note: "Removes the current and previous builds and their test data.", icon: Trash2, danger: true, hold: true, run: () => { void update(() => addonTestingApi.remove(build.buildId)); } }
          ]} />
        </div>
      </div>
      {build.cover ? <figure className="sp-test-cover">
        <img key={build.buildId} src={`data:image/webp;base64,${build.cover}`} alt="Addon Cover" />
        <figcaption>Review the Cover Before Approval</figcaption>
      </figure> : <p className="muted">No Cover Included. New Catalog Submissions Require cover.webp.</p>}
      <p><strong>Preview Permissions</strong> · {build.previewPermissions.length ? build.previewPermissions.map(formatPermissionLabel).join(", ") : "None"}</p>
      {build.permissions.some((permission) => !build.previewPermissions.includes(permission)) && <p>
        <strong>Unavailable in Preview</strong> · {build.permissions.filter((permission) => !build.previewPermissions.includes(permission)).map(formatPermissionLabel).join(", ")}
      </p>}
      <details className="sp-more"><summary>Build Details</summary>
        {build.coverSha256 && <p>Cover SHA-256 <code data-no-translate>{build.coverSha256}</code></p>}
        <p>SHA-256 <code>{build.sha256}</code></p>
        {state.previous && <p><strong>Previous Build</strong> · {state.previous.name} v{state.previous.version} · {new Date(state.previous.uploadedAt).toLocaleString()}</p>}
      </details>
    </div>}
    {preview && previewFrame && <iframe key={previewFrame.src} ref={frame} className="addon-frame" title={preview.name} src={previewFrame.src} sandbox="allow-scripts" referrerPolicy="no-referrer" />}
    {(preview || diagnostics.length > 0) && <details className="sp-more" open={diagnostics.length > 0}>
      <summary>Preview Diagnostics</summary>
      {diagnostics.length ? <ul className="addon-testing-diagnostics" role="log">{diagnostics.map((message, index) => <li key={index}>{message}</li>)}</ul> : <p>No preview errors reported.</p>}
    </details>}
  </div>;
}
