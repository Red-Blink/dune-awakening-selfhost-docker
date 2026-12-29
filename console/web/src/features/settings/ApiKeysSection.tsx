import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, AlertTriangle, Copy, KeyRound, Plus, Trash2, X } from "lucide-react";
import {
  apiKeysApi,
  describeScopes,
  grantedCount,
  endOfLocalDayIso,
  grantableActions,
  scopeLabel,
  scopeValueOf,
  selectedActions,
  supportsCustom,
  type ApiKey,
  type ApiKeyScopes,
  type ScopeCatalogEntry,
  type ScopeLevel
} from "../../api/apiKeys";
import { InlineActionResult, type InlineActionResultState } from "../../components/common/InlineActionResult";
import { SegmentedControl, type SegmentOption } from "../../components/common/SegmentedControl";
import { copyText } from "../../lib/clipboard";
import { formatRelativeAge } from "../../lib/display";
import { RealtimeAgentNotice } from "./RealtimeAgentNotice";
import { Dialog, Empty, Expand, Facts, HoldButton, MenuButton, openable, SearchExpand, Skeleton } from "../../spatial";

type ConfirmAction = (
  message: string,
  options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }
) => Promise<boolean>;

// "none" exists only in the UI. It is the absence of a scope entry, never a
// stored value -- see toScopes below.
type SegmentValue = ScopeLevel | "none" | "custom";

// The server rejects a past expiry; `min` stops the picker offering one in the
// first place, so the operator finds out before submitting rather than after.
function todayIso() {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
}

const ROW = { "--sp-cols": "minmax(0,1.5fr) minmax(0,2fr) minmax(0,1fr) minmax(0,1fr) 60px" } as React.CSSProperties;
// A narrow starting point for the most common tool. There is no "read everything":
// each further area stays a choice of its own.
const MONITOR_AREAS = ["players", "maps", "logs"];
const accessLabel = (value: ScopeLevel | string[]) => Array.isArray(value) ? `${value.length} Custom` : value === "write" ? "Read and Write" : "Read";
const accessSummary = (scopes: ApiKeyScopes) => Object.entries(scopes).sort(([a], [b]) => a.localeCompare(b)).map(([namespace, value]) => `${scopeLabel(namespace)}${value === "read" ? "" : value === "write" ? " (Write)" : ` (${value.length} Custom)`}`).join(", ") || "No access";

export function ApiKeysSection({ confirmAction }: { confirmAction: ConfirmAction }) {
  const [keys, setKeys] = useState<ApiKey[] | null>(null);
  const [catalog, setCatalog] = useState<ScopeCatalogEntry[]>([]);
  const [result, setResult] = useState<InlineActionResultState | null>(null);
  const [busyId, setBusyId] = useState("");
  const [detail, setDetail] = useState<{ id: string; origin: HTMLElement } | null>(null);
  const [creating, setCreating] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [rateLimit, setRateLimit] = useState("60");
  // Every namespace starts at None. This map holds only what has been granted.
  const [draftScopes, setDraftScopes] = useState<ApiKeyScopes>({});
  const [scopeQuery, setScopeQuery] = useState("");
  const [revealed, setRevealed] = useState<{ name: string; secret: string } | null>(null);
  const [copied, setCopied] = useState(false);
  // Tracked separately from `result`: the scope grid cannot be rendered
  // without the catalog, so this has to persist rather than auto-dismiss.
  const [catalogError, setCatalogError] = useState("");
  // Tracks which secret we have already focused, so re-renders (the Copy button
  // flipping to "Copied", say) do not yank focus back to the field.
  const focusedSecret = useRef("");

  async function refresh() {
    // Settled, not all: the two fetches fail for different reasons, and a catalog
    // failure must not blank the key list or leave the create form a dead end.
    const [listed, scopeCatalog] = await Promise.allSettled([apiKeysApi.list(), apiKeysApi.catalog()]);
    if (scopeCatalog.status === "fulfilled") {
      setCatalog(scopeCatalog.value.namespaces);
      setCatalogError("");
    } else {
      setCatalogError(reasonText(scopeCatalog.reason));
    }
    if (listed.status === "rejected") throw listed.reason;
    setKeys(listed.value.keys);
  }

  function reasonText(reason: unknown) {
    return reason instanceof Error ? reason.message : String(reason);
  }

  useEffect(() => {
    refresh().catch((error) => {
      setKeys([]);
      setResult({ key: "list", tone: "danger", text: error instanceof Error ? error.message : String(error) });
    });
  }, []);

  useEffect(() => {
    if (!result || result.pending) return undefined;
    const id = window.setTimeout(() => setResult(null), 8000);
    return () => window.clearTimeout(id);
  }, [result]);

  const grants = grantedCount(draftScopes);
  const visibleCatalog = useMemo(() => {
    const query = scopeQuery.trim().toLowerCase();
    return catalog.filter((entry) => `${scopeLabel(entry.namespace)} ${entry.namespace}`.toLowerCase().includes(query));
  }, [catalog, scopeQuery]);

  // The mutation is already committed by the time the list refreshes, so a
  // refresh failure must never read as if the action failed.
  async function refreshAfterSuccess(succeeded: string) {
    try {
      await refresh();
      setResult({ key: "list", tone: "success", text: succeeded });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      setResult({ key: "list", tone: "danger", text: `${succeeded} The list could not be refreshed, so it may be out of date. ${detail}` });
    }
  }

  function resetForm() {
    setName("");
    setExpiresAt("");
    setRateLimit("60");
    setDraftScopes({});
    setScopeQuery("");
  }

  function setLevel(namespace: string, level: SegmentValue) {
    setDraftScopes((current) => {
      const next = { ...current };
      // None is stored as absence, so the operator can never end up with a
      // key carrying a level that means nothing.
      if (level === "none") { delete next[namespace]; return next; }
      if (level !== "custom") { next[namespace] = level; return next; }
      // Custom seeds from what the namespace grants right now, so switching
      // does not silently drop the operator's existing choice. An empty seed
      // (from None) stays an empty array -- "Custom, nothing ticked yet",
      // which createKey refuses to send.
      const entry = catalog.find((candidate) => candidate.namespace === namespace);
      // Sorted, like toggleAction below and like the server stores it.
      // Catalog order would make what gets SENT depend on how the operator
      // reached the selection, and reorder the draft when the key came back.
      next[namespace] = entry ? [...selectedActions(current, entry)].sort() : [];
      return next;
    });
  }

  function toggleAction(namespace: string, action: string, checked: boolean) {
    setDraftScopes((current) => {
      const value = current[namespace];
      const actions = Array.isArray(value) ? value : [];
      const next = { ...current };
      next[namespace] = checked
        ? [...new Set([...actions, action])].sort()
        : actions.filter((candidate) => candidate !== action);
      return next;
    });
  }

  async function createKey() {
    setCreating(true);
    setResult({ key: "create", tone: "neutral", text: "Creating API key...", pending: true });
    let createdName = "";
    try {
      const created = await apiKeysApi.create({
        name,
        scopes: draftScopes,
        expiresAt: endOfLocalDayIso(expiresAt),
        rateLimitPerMinute: Number(rateLimit) || undefined
      });
      createdName = created.key.name;
      setRevealed({ name: created.key.name, secret: created.secret });
      setCopied(false);
      setFormOpen(false);
      resetForm();
      setResult(null);
    } catch (error) {
      // The form is still mounted on this path, so "create" is visible.
      setResult({ key: "create", tone: "danger", text: error instanceof Error ? error.message : String(error) });
      return;
    } finally {
      setCreating(false);
    }
    // Refreshed separately: the create already succeeded and the form is now
    // unmounted, so a failure here must report at the list -- keying it
    // "create" sent it to a component that no longer exists, leaving a stale
    // table and no error while the key really did exist on the server.
    await refreshAfterSuccess(`${createdName} created.`);
  }

  async function toggleEnabled(key: ApiKey) {
    setBusyId(key.id);
    setResult(null);
    try {
      const updated = await apiKeysApi.update(key.id, { enabled: !key.enabled });
      // The update returns the saved key. Reflect that confirmed state in the
      // control itself without a success banner or a second list request.
      setKeys((current) => current?.map((entry) => entry.id === key.id ? updated.key : entry) ?? current);
    } catch (error) {
      setResult({ key: "list", tone: "danger", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusyId("");
    }
  }

  async function dismissDenial(key: ApiKey) {
    setBusyId(key.id);
    setResult(null);
    try {
      const updated = await apiKeysApi.update(key.id, { clearLastDenied: true });
      setKeys((current) => current?.map((entry) => entry.id === key.id ? updated.key : entry) ?? current);
    } catch (error) {
      setResult({ key: "list", tone: "danger", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusyId("");
    }
  }

  // The row only says that a request was refused; the permission name and time
  // are in the key's details. Settings cannot edit an existing key's
  // scopes, so Dismiss is how an operator clears it after acting on it.
  function denialNotice(key: ApiKey) {
    return <div className="sp-note sp-set-denial" role="status">
      <AlertTriangle size={17} aria-hidden="true" />
      <p>
        <strong>Last refused request</strong>{" "}
        <code data-no-translate>{key.lastDeniedAction}</code>{" "}
        <span data-no-translate>{new Date(key.lastDeniedAt!).toLocaleString()}</span>
        <span className="sp-set-hint">The key did not have this permission when the request arrived.</span>
      </p>
      <button type="button" className="sp-btn sm" disabled={Boolean(busyId)} aria-label={`Dismiss the refusal for ${key.name}`}
        onClick={(event) => { event.stopPropagation(); void dismissDenial(key); }}>Dismiss</button>
    </div>;
  }

  async function revokeKey(key: ApiKey) {
    setBusyId(key.id);
    try {
      await apiKeysApi.revoke(key.id);
    } catch (error) {
      // Keyed "list", not key.id: no mount listens for the latter, so a revoke
      // that failed after the operator cleared the danger dialog said nothing.
      setResult({ key: "list", tone: "danger", text: error instanceof Error ? error.message : String(error) });
      setBusyId("");
      return;
    }
    // The key is gone at this point, so a refresh failure must still say so --
    // otherwise the table keeps listing a revoked key as Active.
    await refreshAfterSuccess(`${key.name} revoked.`);
    setBusyId("");
  }

  async function copySecret() {
    if (!revealed) return;
    try {
      // copyText throws rather than returning a flag; on a plain-HTTP LAN
      // address the Clipboard API is blocked and even its execCommand
      // fallback can fail, so a silent "Copied" would be a lie about the one
      // value the operator cannot recover.
      await copyText(revealed.secret);
      setCopied(true);
    } catch {
      setCopied(false);
      setResult({ key: "reveal", tone: "danger", text: "Could not copy automatically. Select the key and copy it manually." });
    }
  }

  function keyControl(key: ApiKey) {
    const pending = busyId === key.id;
    const state = key.expired ? "expired" : key.enabled ? "enabled" : "disabled";
    const text = pending ? "Updating" : key.expired ? "Expired" : key.enabled ? "Enabled" : "Disabled";
    // Looks and works like the other switches, and names what a press does.
    return <button type="button" className={`setting-switch api-key-switch is-${state} ${key.enabled && !key.expired ? "on" : "off"}`} disabled={Boolean(busyId) || key.expired}
      aria-busy={pending}
      aria-label={key.expired ? `Expired ${key.name}` : `${key.enabled ? "Disable" : "Enable"} ${key.name}`}
      title={key.expired ? "This key has expired. Create a new key to restore access." : `${key.enabled ? "Disable" : "Enable"} this key`}
      onClick={() => { void toggleEnabled(key); }}>
      <span className="setting-switch-track" aria-hidden="true"><span className="setting-switch-thumb" /></span>
      <span className="setting-switch-text">{text}</span>
    </button>;
  }

  function keyName(key: ApiKey) {
    return <div className="sp-cell"><span className={`sp-set-tile ${key.enabled && !key.expired ? "" : "off"}`} aria-hidden="true"><KeyRound size={17} /></span><div><strong data-no-translate>{key.name}</strong><small><code data-no-translate>{key.prefix}</code></small></div></div>;
  }

  const openKey = keys?.find((key) => key.id === detail?.id);
  const catalogNotice = catalogError && <p className="sp-note bad">
    {catalog.length
      ? `The permission list could not be refreshed, so it may be out of date. ${catalogError}`
      : `The permission list could not be loaded, so no permissions can be chosen. ${catalogError}`}
  </p>;

  // Realtime Data needs the position agent: true while an active key, or the key
  // being created, holds the permission.
  const realtimeNeeded = Boolean(keys?.some((key) => key.enabled && !key.expired && scopeValueOf(key.scopes, "realtime") !== undefined))
    || (formOpen && scopeValueOf(draftScopes, "realtime") !== undefined);

  return <section className="sp-card flush sp-set-wide">
    <div className="sp-card-head"><h2>API Keys</h2><span className="sp-set-hint">Each tool gets its own key with only the access it needs.</span>
      <button type="button" className="sp-btn primary sp-push" style={{ visibility: formOpen ? "hidden" : undefined }} onClick={() => { resetForm(); setResult(null); setFormOpen(true); }}>
        <Plus size={16} aria-hidden="true" />Create Key
      </button>
    </div>
    <RealtimeAgentNotice needed={realtimeNeeded} confirmAction={confirmAction} />

    {keys === null
      ? <Skeleton kinds={["rows"]} label="Loading API Keys" />
      : keys.length === 0 ? <Empty icon={KeyRound} title="No API Keys Yet">Create a key to connect an external tool.</Empty>
      : <div className="sp-rows" role="list" aria-label="API Keys">
        <div className="sp-rows-head" style={ROW} role="presentation"><span>Name</span><span>Access</span><span>Last Used</span><span>Expires</span><span>Active</span></div>
        {keys.map((key) => <div role="listitem" key={key.id}>
          <div className="sp-row" style={ROW} {...openable((origin) => setDetail({ id: key.id, origin }), `Details for ${key.name}`)}>
            {keyName(key)}
            <span className="hide-s sp-small muted" title={describeScopes(key.scopes)}>{accessSummary(key.scopes)}{key.lastDeniedAt && <small className="sp-set-warn">Refused Request</small>}</span>
            <span className="hide-s sp-small">{key.lastUsedAt ? <time dateTime={key.lastUsedAt} title={new Date(key.lastUsedAt).toLocaleString()}>{formatRelativeAge(new Date(key.lastUsedAt))} ago</time> : "Never"}</span>
            <span className="hide-s sp-small">{key.expired ? <span className="sp-bad">Expired</span> : key.expiresAt ? <span data-no-translate>{new Date(key.expiresAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</span> : "Never"}</span>
            {keyControl(key)}
          </div>
        </div>)}
      </div>}

    {!formOpen && catalogNotice}
    {!openKey && <InlineActionResult result={result} resultKey="list" />}

    {detail && openKey && <Expand key={openKey.id} origin={detail.origin} label={`API Key ${openKey.name}`} width={760} height={510} onClose={() => setDetail(null)} header={<div className="sp-row sp-set-key-head">{keyName(openKey)}{keyControl(openKey)}</div>}>
      {openKey.lastDeniedAt && denialNotice(openKey)}
      <div className="sp-cols" style={{ "--sp-a": "1fr" } as React.CSSProperties}>
        <div className="sp-stack-s"><h3>Access</h3>{Object.entries(openKey.scopes).map(([namespace, value]) => <div className="sp-flex between" key={namespace}><span>{scopeLabel(namespace)}</span><span className={`sp-badge ${value === "read" ? "" : "warn"}`}>{accessLabel(value)}</span>
          {Array.isArray(value) && <span className="sp-set-actions">{value.map((action) => <code key={action} data-no-translate>{action}</code>)}</span>}</div>)}
          {openKey.scopes.backups && <small className="sp-set-hint">{Array.isArray(openKey.scopes.backups) && openKey.scopes.backups.includes("backups:download-database") ? "Database downloads enabled" : "Database downloads excluded"}</small>}</div>
        <Facts items={[
          ["Created", <span data-no-translate>{new Date(openKey.createdAt).toLocaleString()}</span>],
          ["Expires", openKey.expiresAt ? <span data-no-translate>{new Date(openKey.expiresAt).toLocaleString()}</span> : "Never"],
          ["Last Used", openKey.lastUsedAt ? <span data-no-translate>{new Date(openKey.lastUsedAt).toLocaleString()}</span> : "Never"],
          ["Last Address", openKey.lastUsedIp && <span data-no-translate>{openKey.lastUsedIp}</span>],
          ["Requests per Minute", openKey.rateLimitPerMinute]
        ]} />
      </div>
      <p className="sp-set-hint">Access cannot be changed later. Create a new key instead, then revoke this one. Anything using a revoked key stops working immediately, and the key cannot be restored.</p>
      <div className="sp-flex"><HoldButton aria-label={`Revoke ${openKey.name}`} disabled={Boolean(busyId)} onConfirm={() => { void revokeKey(openKey); }}><Trash2 size={16} aria-hidden="true" />Hold to Revoke</HoldButton>
        <InlineActionResult result={result} resultKey="list" /></div>
    </Expand>}

    {/* role="alert" + aria-live: the secret cannot be recovered, so its
        appearance has to be announced rather than only shown. It closes only
        through its own button, never by a stray click. */}
    {revealed && <Dialog title="Save Your API Key" dismissable={false} onClose={() => undefined}><div className="api-key-reveal" role="alert" aria-live="assertive">
      <div className="api-key-reveal-warning">
        <AlertTriangle size={16} aria-hidden="true" />
        <span>Copy this key now. It will not be shown again.</span>
      </div>
      <div className="api-key-reveal-row">
        <input
          readOnly
          ref={(node) => { if (node && revealed.secret !== focusedSecret.current) { focusedSecret.current = revealed.secret; node.focus(); node.select(); } }}
          value={revealed.secret}
          aria-label={`API key for ${revealed.name}. Copy it now, it will not be shown again.`}
          onFocus={(event) => event.target.select()}
        />
        <button type="button" className="sp-btn" onClick={() => { void copySecret(); }}><Copy size={16} aria-hidden="true" /> {copied ? "Copied" : "Copy"}</button>
      </div>
      <div className="sp-flex">
        <button type="button" className="sp-btn primary" onClick={() => setRevealed(null)}>I&apos;ve Saved It</button>
        <InlineActionResult result={result} resultKey="reveal" />
      </div>
    </div></Dialog>}

    {formOpen && <Dialog title="Create API Key" width={680} className="sp-set-create" dismissable={!creating} onClose={() => { setFormOpen(false); resetForm(); }} footer={<>
        <InlineActionResult result={result} resultKey="create" />
        <button type="button" className="sp-btn ghost" disabled={creating} onClick={() => { setFormOpen(false); resetForm(); }}>Cancel</button>
        <button type="button" className="sp-btn primary" disabled={creating || !name.trim() || !grants} onClick={() => { void createKey(); }}>
          {creating ? "Creating..." : "Create Key"}
        </button>
      </>}>
      {catalogNotice}
      <div className="sp-form">
        <label className="sp-field"><span>Name</span><input value={name} disabled={creating} maxLength={64} placeholder="Map Viewer" onChange={(event) => setName(event.target.value)} /></label>
        <label className="sp-field"><span>Expires</span><input title="Leave blank for no expiry." type="date" min={todayIso()} value={expiresAt} disabled={creating} onChange={(event) => setExpiresAt(event.target.value)} /></label>
        <label className="sp-field"><span>Requests per Minute</span><input type="number" min="1" max="10000" value={rateLimit} disabled={creating} onChange={(event) => setRateLimit(event.target.value.replace(/[^\d]/g, ""))} /></label>
      </div>
      <div className="sp-flex between sp-set-access">
        <div><h3>Access</h3><p className="sp-set-hint" aria-live="polite">{grants ? `${grants} of ${catalog.length} areas selected.` : "Nothing selected. Every area starts at None. Choose at least one permission to continue."}</p></div>
        <SearchExpand label="Search Permissions" width={190} value={scopeQuery} onChange={setScopeQuery} />
        <MenuButton text="Presets" className="sm" disabled={creating} items={[
          { label: "Status Monitor", note: "Players, Maps and Logs", icon: Activity, run: () => setDraftScopes(Object.fromEntries(MONITOR_AREAS.filter((area) => catalog.some((entry) => entry.namespace === area)).map((area) => [area, "read" as const]))) },
          "-", { label: "Clear All", icon: X, disabled: !grants, run: () => setDraftScopes({}) }
        ]} />
      </div>

      <div className="sp-set-scopes">
        {visibleCatalog.map((entry) => {
          const stored = scopeValueOf(draftScopes, entry.namespace);
          const level: SegmentValue = Array.isArray(stored) ? "custom" : stored ?? "none";
          const chosen = Array.isArray(stored) ? stored : [];
          // logs has no write action and updates' writes are denied to keys, so
          // offering a third segment there would be a control that changes
          // nothing. Driven off the catalog, not a hardcoded name.
          // Each ariaLabel STARTS with the visible label. WCAG 2.5.3 Label in
          // Name: a voice-control user says what they can see ("click
          // Read+write"), so the accessible name has to contain it. RankSegments
          // documents preserving exactly this property; the first version of
          // this grid dropped it ("None" vs "No access to bases").
          const options: SegmentOption<SegmentValue>[] = [
            { value: "none", label: "None", ariaLabel: `None — no access to ${entry.namespace}` },
            { value: "read", label: "Read", ariaLabel: `Read ${entry.namespace}` }
          ];
          if (entry.supportsWrite) options.push({ value: "write", label: "Read+Write", ariaLabel: `Read+Write for ${entry.namespace}` });
          // Catalog-driven, like supportsWrite above. See supportsCustom.
          if (supportsCustom(entry)) options.push({ value: "custom", label: "Custom", ariaLabel: `Custom actions for ${entry.namespace}` });
          const actions = grantableActions(entry);
          // Must match grantedCount, which drops an empty action list because
          // the server does. `level !== "none"` alone paints an empty Custom
          // row as reached while Create stays disabled.
          const granted = level === "custom" ? chosen.length > 0 : level !== "none";
          return <div className={`sp-set-scope${granted ? " granted" : ""}`} key={entry.namespace}>
            <span>{scopeLabel(entry.namespace)}</span>
            <SegmentedControl
              name={`api-key-scope-${entry.namespace}`}
              ariaLabel={`Access level for ${entry.namespace}`}
              value={level}
              options={options}
              disabled={creating}
              onChange={(next) => setLevel(entry.namespace, next)}
              groupClassName="segmented-control sp-set-scope-seg"
            />
            {entry.explicitActions?.includes("backups:download-database") &&
              <p className="sp-set-hint">Only the signed-in owner can import or restore database and system backups. For database downloads, select Custom and enable Download Database Backup.</p>}
            {level === "custom" && <fieldset className="sp-set-picks">
              <legend>
                {chosen.length} of {actions.length} actions selected
                {!chosen.length && ", tick at least one or switch back to None"}
              </legend>
              {actions.map((action) => <label key={action}>
                <input aria-label={action === "backups:download-database" ? "Download Database Backup" : action}
                  type="checkbox"
                  checked={chosen.includes(action)}
                  disabled={creating}
                  onChange={(event) => toggleAction(entry.namespace, action, event.target.checked)}
                />
                {action === "backups:download-database" ? <span>Download Database Backup</span> : <code>{action}</code>}
              </label>)}
            </fieldset>}
          </div>;
        })}
      </div>
      {scopeQuery.trim() && !visibleCatalog.length && <div className="sp-set-none"><p className="muted">No permissions match your search.</p></div>}
    </Dialog>}
  </section>;
}
