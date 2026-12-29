import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import { ArrowUp, Check, Clock3, Code, Database, Download, FileText, FlaskConical, Folder, KeyRound, Map as MapIcon, Megaphone, Pin, Puzzle, RefreshCw, Trash2, TriangleAlert, Users, type LucideIcon } from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import { addonTestingApi, addonsApi, type AddonLifecycle, type AddonTestingState, type CommunityAddonSummary, type InstalledAddon } from "../../api/addons";
import { AddonTestingPanel } from "./AddonTestingPanel";
import { formatAddonError, formatPermissionLabel, normalizeAddonBridgeRequest } from "./addonUi";
import { addonUpdateAvailable, hasAddonUpdates } from "./addonVersions";
const PreviewAddon = import.meta.env.VITE_CONSOLE_PREVIEW === "true" ? lazy(() => import("../../../preview/AddonSample")) : null;
import type { PinnedAddon } from "./pinnedAddons";
import { SettingSwitch as Switch } from "../../components/common/SettingSwitch";
import { Actions, CheckDraw, Dialog, Empty, Expand, Facts, openable, PageHead, RunButton, SearchExpand, Segments, Setting, Skeleton, toast } from "../../spatial";
import { addonLook } from "./addonLook";
import { useFloatingFrame } from "../../skins/frame";
import "./spatial.css";

type AddonsPanelProps = {
  pinnedAddons: PinnedAddon[];
  setPinnedAddons: Dispatch<SetStateAction<PinnedAddon[]>>;
  selectedAddonId: string;
  clearSelectedAddon: () => void;
  setAddonUpdateAvailable: Dispatch<SetStateAction<boolean>>;
  confirmAction: (message: string, options?: { danger?: boolean; confirmLabel?: string }) => Promise<boolean>;
};

export function AddonsPanel({ pinnedAddons, setPinnedAddons, selectedAddonId, clearSelectedAddon, setAddonUpdateAvailable, confirmAction }: AddonsPanelProps) {
  const [addons, setAddons] = useState<CommunityAddonSummary[]>([]);
  const [installed, setInstalled] = useState<InstalledAddon[]>([]);
  const [loading, setLoading] = useState(false);
  const [installedLoaded, setInstalledLoaded] = useState(false);
  const [tab, setTab] = useState<"open" | "access" | "about">("open");
  const [installRow, setInstallRow] = useState<AddonTableRow | null>(null);
  const [updateRow, setUpdateRow] = useState<AddonTableRow | null>(null);
  const [busyAddonId, setBusyAddonId] = useState("");
  const [openAddonId, setOpenAddonId] = useState("");
  const [view, setView] = useState<AddonView>("all");
  const [query, setQuery] = useState("");
  const [detail, setDetail] = useState<{ id: string; origin: HTMLElement } | null>(null);
  // A catalog that cannot be read stays on the page; everything else is brief.
  const [loadError, setLoadError] = useState("");
  const setNotice = (notice: { title: string; message: string; tone: "ok" | "fail" } | null) => {
    if (notice) toast(notice.title, { text: notice.message, tone: notice.tone === "ok" ? "success" : "danger" });
  };
  const [testing, setTesting] = useState<AddonTestingState | null>(null);
  const [testingEnabling, setTestingEnabling] = useState(false);
  const addonFrameRef = useRef<HTMLIFrameElement | null>(null);

  async function load(refresh = false) {
    setLoading(true);
    setLoadError("");
    try {
      const [result, installedResult] = await Promise.all([addonsApi.community(refresh), addonsApi.installed()]);
      const catalogAddons = result.addons || [];
      const installedAddons = installedResult.addons || [];
      setAddons(catalogAddons);
      setAddonUpdateAvailable(hasAddonUpdates(catalogAddons, installedAddons));
      setInstalled(installedAddons);
      setInstalledLoaded(true);
      if (result.checkedAt && (refresh || result.stale)) {
        const checked = new Date(result.checkedAt).toLocaleString();
        const retry = result.retryAt ? ` Try again after ${new Date(result.retryAt).toLocaleString()}.` : "";
        setNotice(result.stale
          ? { title: "Catalog Refresh Delayed", message: `Showing the catalog last checked at ${checked}.${retry}`, tone: "fail" }
          : { title: "Catalog Is Up to Date", message: `Last checked at ${checked}.`, tone: "ok" });
      }
      return !result.stale;
    } catch (err) {
      setLoadError(formatAddonError(err));
      return false;
    } finally {
      setLoading(false);
    }
  }

  async function installAddon(addon: CommunityAddonSummary) {
    const result = await addonsApi.installCommunity(addon.id, addon.permissions || []);
    await load();
    return result.addon;
  }

  async function updateAddon(addon: CommunityAddonSummary) {
    setBusyAddonId(addon.id);
    // The old version must not keep running while its files are replaced.
    const reopen = openAddonId === addon.id;
    if (reopen) setOpenAddonId("");
    try {
      const result = await addonsApi.updateCommunity(addon.id, addon.permissions || []);
      await load();
      setNotice({ title: "Addon Updated", message: `${addon.name} was updated from ${result.previousVersion} to ${result.addon.version}. Existing configuration was preserved.`, tone: "ok" });
      return true;
    } catch (err) {
      setNotice({ title: "Update Failed", message: formatAddonError(err), tone: "fail" });
      return false;
    } finally {
      setBusyAddonId("");
      if (reopen) setOpenAddonId(addon.id);
    }
  }

  async function setAddonEnabled(addon: InstalledAddon, enabled: boolean) {
    setBusyAddonId(addon.id);
    try {
      const result = enabled ? await addonsApi.enable(addon.id) : await addonsApi.disable(addon.id);
      await load();
      setNotice({
        title: enabled ? "Addon Enabled" : "Addon Disabled",
        message: `${result.addon.name} was ${enabled ? "enabled" : "disabled"}.`,
        tone: "ok"
      });
    } catch (err) {
      setNotice({ title: enabled ? "Enable Failed" : "Disable Failed", message: formatAddonError(err), tone: "fail" });
    } finally {
      setBusyAddonId("");
    }
  }

  async function removeAddon(addon: InstalledAddon) {
    if (!(await confirmAction(`Uninstall ${addon.name}? ${addon.uninstallNotice || "This removes the addon files, Console jobs, and stored addon data. Any manually installed external services must be removed separately."}`, { danger: true, confirmLabel: "Uninstall" }))) return;
    setBusyAddonId(addon.id);
    try {
      await addonsApi.remove(addon.id);
      if (openAddonId === addon.id) setOpenAddonId("");
      await load();
      setNotice({ title: "Addon Uninstalled", message: `${addon.name} was uninstalled.`, tone: "ok" });
    } catch (err) {
      await load();
      setNotice({ title: "Uninstall Failed", message: formatAddonError(err), tone: "fail" });
    } finally {
      setBusyAddonId("");
    }
  }

  function toggleAddonPin(addon: InstalledAddon, pinned: boolean) {
    if (pinned) {
      setPinnedAddons((current) => current.some((item) => item.id === addon.id) ? current : [...current, { id: addon.id, name: addon.name, entryPath: addon.entryPath, enabled: addon.enabled }]);
    } else {
      setPinnedAddons((current) => current.filter((item) => item.id !== addon.id));
      if (selectedAddonId === addon.id) clearSelectedAddon();
      if (openAddonId === addon.id) setOpenAddonId("");
    }
  }

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (PreviewAddon || selectedAddonId) return;
    let active = true;
    void addonTestingApi.status().then((state) => {
      if (active) setTesting(state);
    }).catch(() => {});
    return () => { active = false; };
  }, [selectedAddonId]);

  async function setAddonTesting(enabled: boolean) {
    setTestingEnabling(true);
    try {
      setTesting(await addonTestingApi.setEnabled(enabled));
    } catch (error) {
      setNotice({ title: "Addon Testing Unavailable", message: formatAddonError(error), tone: "fail" });
    } finally {
      setTestingEnabling(false);
    }
  }

  useEffect(() => {
    if (selectedAddonId) setOpenAddonId(selectedAddonId);
  }, [selectedAddonId]);

  // An addon opens with its details and closes when it is turned off.
  const detailEnabled = Boolean(detail && installed.some((addon) => addon.id === detail.id && addon.enabled));
  useEffect(() => { if (detail) setOpenAddonId(detailEnabled ? detail.id : ""); }, [detail, detailEnabled]);

  const installedById = new Map(installed.map((addon) => [addon.id, addon]));
  const communityById = new Map(addons.map((addon) => [addon.id, addon]));
  const openAddon = installed.find((addon) => addon.id === openAddonId && addon.enabled);

  useEffect(() => {
    if (!installedLoaded) return;
    setPinnedAddons((current) => current
      .map((item) => {
        const installedAddon = installed.find((addon) => addon.id === item.id && addon.enabled);
        return installedAddon ? { id: installedAddon.id, name: installedAddon.name, entryPath: installedAddon.entryPath, enabled: installedAddon.enabled } : null;
      })
      .filter((item): item is PinnedAddon => Boolean(item)));
  }, [installed, installedLoaded, setPinnedAddons]);

  useEffect(() => {
    if (!openAddon) return undefined;
    const activeAddon = openAddon;
    function onMessage(event: MessageEvent) {
      if (!addonFrameRef.current || event.source !== addonFrameRef.current.contentWindow) return;
      const fromSameOrigin = event.origin === window.location.origin;
      const fromSandboxedFrame = event.origin === "null" && Boolean(addonFrameRef.current && event.source === addonFrameRef.current.contentWindow);
      if (!fromSameOrigin && !fromSandboxedFrame) return;
      const request = normalizeAddonBridgeRequest(event.data);
      if (!request || request.addonId !== activeAddon.id) return;
      const source = event.source as Window | null;
      if (!source) return;
      const targetOrigin = event.origin === "null" ? "*" : event.origin;
      void (async () => {
        try {
          const response = await addonsApi.bridge(activeAddon.id, request.action, request.payload);
          source.postMessage({ type: "dune-addon-response", requestId: request.requestId, ok: true, result: response.result }, targetOrigin);
        } catch (err) {
          source.postMessage({ type: "dune-addon-response", requestId: request.requestId, ok: false, error: formatAddonError(err) }, targetOrigin);
        }
      })();
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [openAddon]);

  const rows: AddonTableRow[] = addons.filter((addon) => addon.lifecycle !== "removed").map((addon) => {
    const installedAddon = installedById.get(addon.id);
    return { ...addon, status: installedAddon ? installedAddon.status || "Installed" : "Available", installedOnly: false };
  });
  rows.push(...installed
    .filter((addon) => !communityById.has(addon.id))
    .map((addon) => ({
      id: addon.id,
      name: addon.name,
      description: addon.description,
      author: addon.author,
      version: addon.version,
      sourceUrl: "",
      manifestUrl: "",
      lifecycle: addon.lifecycle || "removed",
      lifecycleMessage: addon.lifecycleMessage || "This addon is installed locally but is no longer listed in the community catalog.",
      lifecycleUrl: addon.lifecycleUrl || "",
      permissions: addon.permissions,
      provenance: addon.provenance || {},
      status: addon.status || "Installed",
      installedOnly: true
    }))
    .filter((addon) => addon.lifecycle !== "removed"));
  const lifecycleSummary = addonLifecycleSummary(rows);

  if (selectedAddonId) {
    return <section className="sp-stack addon-view-panel">
      <PageHead title={openAddon?.name || "Addon"} intro={openAddon?.description} />
      {openAddon
        ? <>
          {PreviewAddon ? <Suspense fallback={<p className="loading-dots" role="status">Loading</p>}><PreviewAddon id={openAddon.id} /></Suspense> : <iframe ref={addonFrameRef} className="addon-frame" title={openAddon.name} src={addonContentUrl(openAddon)} sandbox="allow-scripts" referrerPolicy="no-referrer" />}
        </>
        : <div className="sp-note bad"><strong>Addon unavailable.</strong><p>This pinned addon is not installed, enabled, or fully loaded yet.</p></div>}
    </section>;
  }

  const inView: Record<AddonView, (row: AddonTableRow) => boolean> = {
    all: () => true,
    installed: (row) => installedById.has(row.id),
    available: (row) => !installedById.has(row.id),
    updates: (row) => { const own = installedById.get(row.id); return Boolean(own && addonUpdateAvailable(own.version, row.version)); }
  };
  const words = query.trim().toLowerCase();
  const shown = rows.filter((row) => inView[view](row) && `${row.name} ${row.description} ${row.author}`.toLowerCase().includes(words));
  const isPinned = (id: string) => pinnedAddons.some((addon) => addon.id === id);
  function face(row: AddonTableRow) {
    const installedAddon = installedById.get(row.id);
    return <AddonFace row={row} installedAddon={installedAddon} pinned={isPinned(row.id)} busy={busyAddonId === row.id}
      onInstall={() => setInstallRow(row)}
      onUpdate={async () => {
        const approved = new Set(installedAddon?.approvedPermissions || []);
        if ((row.permissions || []).every((permission) => approved.has(permission))) return updateAddon(row);
        setUpdateRow(row);
        return false;
      }}
      onEnable={(enabled) => { if (installedAddon) void setAddonEnabled(installedAddon, enabled); }} />;
  }
  function openDetails(row: AddonTableRow, origin: HTMLElement) {
    const own = installedById.get(row.id);
    setTab(own ? "open" : "about");
    setOpenAddonId(own?.enabled ? row.id : "");
    setDetail({ id: row.id, origin });
  }
  const detailRow = rows.find((row) => row.id === detail?.id);
  const detailAddon = detailRow && installedById.get(detailRow.id);
  const shownTab = !detailAddon && tab === "open" ? "about" : tab;
  const updateAddonOf = updateRow && installedById.get(updateRow.id);

  return <section className="sp-stack sp-addons">
    <PageHead title="Addons" intro="Tools the community built for your Console. You decide what each one may see.">
      <Actions
        secondary={<RunButton disabled={loading} busyLabel="Checking…" doneLabel="Catalog Up to Date" run={() => load(true)}><RefreshCw size={16} aria-hidden="true" />Check for Updates</RunButton>}
        more={[
          testing && { label: "Addon Testing", note: "Preview your own addon", icon: FlaskConical, run: () => document.getElementById("addon-testing")?.scrollIntoView?.({ behavior: "smooth", block: "center" }) },
          { label: "For Developers", icon: Code, href: "https://github.com/Red-Blink/dune-docker-addon-template" },
          "-",
          { heading: "Experimental: Permissioned" },
          ...lifecycleSummary.map((item) => ({ heading: `${formatLifecycleLabel(item.lifecycle)}: ${item.count}` }))
        ]}
      />
    </PageHead>
    <div className="sp-flex between">
      <Segments label="Addons" value={view} onChange={setView} items={ADDON_VIEWS.map(({ id, label }) => ({ id, label, count: rows.filter(inView[id]).length }))} />
      <SearchExpand label="Search Addons" width={260} value={query} onChange={setQuery} />
    </div>
    {loadError && <div className="sp-note bad" role="alert"><TriangleAlert size={17} aria-hidden="true" /><span><strong>Addons Unavailable</strong> {loadError}</span></div>}
    {!rows.length && loading ? <Skeleton kinds={["cards"]} label="Loading Community Addons" />
      : shown.length ? <div className="sp-grid sp-addon-grid" role="list" aria-label="Community Addons">{shown.map((row) => <article role="listitem" key={row.id} aria-label={row.name} className={`sp-card flush sp-addon ${installedById.has(row.id) ? "" : "available"} ${isInstallBlocked(row.lifecycle) ? "dead" : ""}`} onClick={openable((origin) => openDetails(row, origin)).onClick} data-expand="">
        {face(row)}
        <button type="button" className="sp-addon-open" onClick={(event) => { const card = event.currentTarget.closest("article"); if (card) openDetails(row, card); }}><span className="sr-only">Details for {row.name}</span></button>
      </article>)}</div>
      : !loadError && <div className="sp-card">{view === "updates" && !words && rows.length ? <Empty icon={RefreshCw} title="Everything Is Up to Date">New versions show up here after the next catalog check.</Empty> : <Empty icon={Puzzle} title={rows.length ? "No Matching Addons" : "No community addons are listed yet."} />}</div>}
    {testing && <section className="sp-card" id="addon-testing" aria-label="Addon Testing" role="region">
      <div className="sp-addon-testing-head"><div><h2 id="addon-testing-title">Addon Testing</h2><p>Preview your own addon ZIP with approved read access and separate storage. Game changes and scheduled jobs are blocked. Only use files you trust.</p></div>
        <Switch labelledBy="addon-testing-title" checked={testing.enabled} disabled={testingEnabling} onChange={(enabled) => void setAddonTesting(enabled)} /></div>
      {testing.enabled && <AddonTestingPanel state={testing} onState={setTesting} />}
    </section>}
    {detail && detailRow && <Expand inline key={detailRow.id} className={`sp-addon-expanded ${detailAddon ? "" : "available"} ${isInstallBlocked(detailRow.lifecycle) ? "dead" : ""}`} origin={detail.origin} label={detailRow.name} width={780} height={780} onClose={() => { setDetail(null); setOpenAddonId(""); }} header={face(detailRow)}>
      <div><Segments label="Addon Details" value={shownTab} onChange={setTab} items={[...(detailAddon ? [{ id: "open" as const, label: "Preview" }] : []), { id: "access" as const, label: "Access", count: (detailRow.permissions || []).length }, { id: "about" as const, label: "About" }]} /></div>
      {/* Hidden, not removed: switching sections must not restart the addon. */}
      {detailAddon && <div hidden={shownTab !== "open"}>{openAddon && openAddon.id === detailAddon.id
        ? PreviewAddon ? <Suspense fallback={<p className="loading-dots" role="status">Loading</p>}><PreviewAddon id={openAddon.id} /></Suspense> : <iframe ref={addonFrameRef} className="addon-frame" title={openAddon.name} src={addonContentUrl(openAddon)} sandbox="allow-scripts" referrerPolicy="no-referrer" />
        : <div className="sp-inset"><Empty icon={addonLook(detailRow).Icon} title={detailAddon.enabled ? <span className="loading-dots">Loading</span> : "This Addon Is Off"}>{detailAddon.enabled ? undefined : "Turn it on to open it here."}</Empty></div>}
        <p className="sp-addon-note">Addons run in a sandbox and only reach what you approved.</p></div>}
      {shownTab === "access" && <AccessList permissions={updateFor(detailRow, detailAddon) ? detailRow.permissions || [] : detailAddon?.permissions || detailRow.permissions || []} approved={detailAddon ? detailAddon.approvedPermissions || [] : undefined} version={updateFor(detailRow, detailAddon) ? detailRow.version : undefined} />}
      {shownTab === "about" && <AddonAbout row={detailRow} installedAddon={detailAddon} />}
      {detailAddon && <div className="sp-stack-s">
        {detailAddon.enabled && <Setting id={`addon-pin-${detailAddon.id}`} title="Pin to Menu" note="Adds the addon to the Community space." checked={isPinned(detailAddon.id)} onChange={(checked) => toggleAddonPin(detailAddon, checked)} />}
        <div><button type="button" className="sp-btn danger" disabled={busyAddonId === detailAddon.id} onClick={() => void removeAddon(detailAddon)}><Trash2 size={16} aria-hidden="true" />Uninstall</button></div>
      </div>}
    </Expand>}
    {installRow && <InstallDialog row={installRow} onClose={() => setInstallRow(null)} onInstall={() => installAddon(installRow)} onEnable={async (addon) => { await addonsApi.enable(addon.id); await load(); }} />}
    {updateRow && updateAddonOf && <UpdateDialog row={updateRow} installedAddon={updateAddonOf} onClose={() => setUpdateRow(null)} onUpdate={() => updateAddon(updateRow)} />}
  </section>;
}

type AddonView = "all" | "installed" | "available" | "updates";
const ADDON_VIEWS: { id: AddonView; label: string }[] = [{ id: "all", label: "All" }, { id: "installed", label: "Installed" }, { id: "available", label: "Available" }, { id: "updates", label: "Updates" }];

type AddonTableRow = CommunityAddonSummary & { status: string; installedOnly: boolean };

const updateFor = (row: AddonTableRow, installedAddon?: InstalledAddon) => Boolean(installedAddon && addonUpdateAvailable(installedAddon.version, row.version));

type AddonFaceProps = { row: AddonTableRow; installedAddon?: InstalledAddon; pinned: boolean; busy: boolean; onInstall: () => void; onUpdate: () => Promise<unknown>; onEnable: (enabled: boolean) => void };

/** Picture, name, state and the one next step. The card and its opened view show the same face. */
function AddonFace({ row, installedAddon, pinned, busy, onInstall, onUpdate, onEnable }: AddonFaceProps) {
  const id = useId();
  useFloatingFrame();
  const { src, position, Icon } = addonLook(row);
  const [failed, setFailed] = useState<string>();
  const lifecycle = installedAddon?.lifecycle || row.lifecycle || "active";
  const blocked = isInstallBlocked(row.lifecycle), update = updateFor(row, installedAddon);
  return <div className="sp-addon-face">
    <div className="sp-addon-art">{src && src !== failed && <img src={src} style={{ objectPosition: position }} loading="lazy" alt="" onError={() => setFailed(src)} />}<span><Icon size={24} aria-hidden="true" /></span></div>
    <div className="sp-addon-in">
      <div className="sp-addon-top">
        <div><h2 id={id} data-no-translate>{row.name}</h2><small data-no-translate>{row.author}, {installedAddon?.version || row.version}</small></div>
        {pinned && installedAddon?.enabled && <span className="sp-addon-pin" title="Sub-Menu"><Pin size={15} aria-hidden="true" /></span>}
        {lifecycle !== "active" && <LifecyclePill lifecycle={lifecycle} />}
        {installedAddon ? <span className={`sp-badge ${installedAddon.enabled ? "ok" : ""}`}>{installedAddon.enabled ? "On" : "Off"}</span> : lifecycle === "active" && <span className="sp-badge">Available</span>}
      </div>
      <p>{row.description}</p>
      <div className="sp-addon-act">
        {installedAddon
          ? update
            ? <RunButton className="sp-btn sm primary" disabled={busy || blocked} title={blocked ? lifecycleInstallMessage(row) : `Update ${installedAddon.version} to ${row.version}`} busyLabel="Updating..." doneLabel="Updated" run={onUpdate}><ArrowUp size={15} aria-hidden="true" />Update to {row.version}</RunButton>
            : <span>{row.installedOnly ? "Not in the Catalog" : "Up to date"}</span>
          : blocked ? <span title={lifecycleInstallMessage(row)}>Cannot be installed</span>
            : <button type="button" className="sp-btn sm" disabled={busy} onClick={onInstall}><Download size={15} aria-hidden="true" />Install</button>}
        {installedAddon && <Switch labelledBy={id} checked={installedAddon.enabled} disabled={busy || installedAddon.lifecycle === "blocked"} onLabel={busy ? "Working" : "Enabled"} offLabel={busy ? "Working" : "Disabled"} onChange={onEnable} />}
      </div>
    </div>
  </div>;
}

/** What an addon may use. Marks what an update adds to the approved access. */
function AccessList({ permissions, approved, version }: { permissions: string[]; approved?: string[]; version?: string }) {
  if (!permissions.length) return <p className="sp-addon-note">This addon asks for no Console permissions.</p>;
  return <ul className="sp-addon-access" aria-label="Permissions">{permissions.map((permission) => {
    const known = !approved || approved.includes(permission);
    const [scope, action] = permission.split(":");
    const Icon = ACCESS_ICONS[scope] || KeyRound;
    return <li key={permission}><span className="sp-addon-tile"><Icon size={17} aria-hidden="true" /></span>
      <div><strong>{formatPermissionLabel(permission)}</strong>{!known && <span className="sp-badge warn">{version ? `New in ${version}` : "Not Approved"}</span>}<small>{ACCESS_NOTES[action] || <span data-no-translate>{permission}</span>}</small></div>
      {approved && known && <Check size={17} className="sp-ok" aria-label="Approved" />}
    </li>;
  })}</ul>;
}
const ACCESS_ICONS: Record<string, LucideIcon> = { database: Database, logs: FileText, scheduler: Clock3, maps: MapIcon, chat: Megaphone, messages: Megaphone, files: Folder, players: Users };
const ACCESS_NOTES: Record<string, string> = { read: "Can look, but change nothing.", write: "Can also make changes.", server: "Runs tasks at set times, even with the Console closed." };

function AddonAbout({ row, installedAddon }: { row: AddonTableRow; installedAddon?: InstalledAddon }) {
  const lifecycleText = addonLifecycleMessage(row), provenance = installedAddon?.provenance || {};
  return <>
    {lifecycleText && <div className="sp-note bad"><TriangleAlert size={17} aria-hidden="true" /><span>{lifecycleText}{row.lifecycleUrl && <> <a href={row.lifecycleUrl} target="_blank" rel="noreferrer">Details</a></>}</span></div>}
    <Facts items={[
      ["Author", <span data-no-translate>{row.author}</span>],
      ["Installed Version", installedAddon?.version || "Not Installed"],
      ["Latest Version", row.installedOnly ? null : row.version],
      ["Status", formatLifecycleLabel(row.lifecycle || "active")],
      ["Installed", provenance.installedAt ? <span data-no-translate>{new Date(provenance.installedAt).toLocaleString()}</span> : null],
      ["SHA-256", provenance.sha256 ? <code data-no-translate>{provenance.sha256}</code> : null],
      ["Source", row.sourceUrl ? <a href={row.sourceUrl} target="_blank" rel="noreferrer">GitHub</a> : null]
    ]} />
  </>;
}

/** Asks for the access first, then stays open until the server has answered. */
function InstallDialog({ row, onClose, onInstall, onEnable }: { row: AddonTableRow; onClose: () => void; onInstall: () => Promise<InstalledAddon>; onEnable: (addon: InstalledAddon) => Promise<unknown> }) {
  const [state, setState] = useState<"ask" | "busy" | "done">("ask");
  const [error, setError] = useState("");
  const [result, setResult] = useState<InstalledAddon | null>(null);
  async function install() {
    setState("busy");
    setError("");
    try { setResult(await onInstall()); setState("done"); } catch (failure) { setError(formatAddonError(failure)); setState("ask"); }
  }
  return <Dialog title={`Install ${row.name}`} width={500} dismissable={state !== "busy"} onClose={onClose} footer={state === "ask"
    ? <><button type="button" className="sp-btn ghost" onClick={onClose}>Cancel</button><button type="button" className="sp-btn primary" onClick={() => { void install(); }}>Approve and Install</button></>
    : state === "done" && result && !result.enabled ? <><button type="button" className="sp-btn ghost" onClick={onClose}>Not Now</button><RunButton className="sp-btn primary" busyLabel="Starting…" doneLabel="On" onError={setError} run={async () => { await onEnable(result); onClose(); }}>Turn On</RunButton></>
      : state === "done" ? <button type="button" className="sp-btn primary" onClick={onClose}>Done</button> : undefined}>
    {state === "ask" ? <>
      {(row.permissions || []).length > 0 && <p className="muted">It asks for access to:</p>}
      <AccessList permissions={row.permissions || []} />
      <p className="sp-addon-note">The archive is downloaded and verified. The addon is installed turned off, so you can look around first.</p>
    </> : <div className="sp-addon-center" role="status">{state === "busy" ? <><span className="sp-spinner big" aria-hidden="true" /><strong>Installing...</strong></> : <><CheckDraw big /><strong><span data-no-translate>{row.name}</span> <span>Is Installed</span></strong>{result && !result.enabled && <p className="muted">It is still turned off.</p>}</>}</div>}
    {error && <div className="sp-note bad" role="alert"><TriangleAlert size={17} aria-hidden="true" /><span>{error}</span></div>}
  </Dialog>;
}

function UpdateDialog({ row, installedAddon, onClose, onUpdate }: { row: AddonTableRow; installedAddon: InstalledAddon; onClose: () => void; onUpdate: () => Promise<unknown> }) {
  return <Dialog title={`Update ${row.name}`} width={500} onClose={onClose} footer={<><button type="button" className="sp-btn ghost" onClick={onClose}>Keep {installedAddon.version}</button>
    <RunButton className="sp-btn primary" busyLabel="Updating..." doneLabel="Updated" run={async () => { const done = await onUpdate(); onClose(); return done; }}>Approve and Update</RunButton></>}>
    <p className="muted">Version {row.version} asks for more access than you approved for {installedAddon.version}.</p>
    <AccessList permissions={row.permissions || []} approved={installedAddon.approvedPermissions || []} version={row.version} />
    <p className="sp-addon-note">Existing addon settings, schedules, enabled state, and browser preferences will be preserved.</p>
  </Dialog>;
}

function LifecyclePill({ lifecycle }: { lifecycle: AddonLifecycle }) {
  return <span className={`sp-badge ${lifecycleBadgeKind(lifecycle || "active")}`}>{formatLifecycleLabel(lifecycle || "active")}</span>;
}

function lifecycleBadgeKind(lifecycle: AddonLifecycle) {
  if (lifecycle === "active") return "ok";
  if (lifecycle === "blocked" || lifecycle === "removed" || lifecycle === "unsupported") return "bad";
  return "warn";
}

function addonLifecycleSummary(rows: AddonTableRow[]) {
  const counts = rows.reduce<Record<AddonLifecycle, number>>((current, row) => {
    const lifecycle = row.lifecycle || "active";
    current[lifecycle] += 1;
    return current;
  }, { active: 0, deprecated: 0, unsupported: 0, removed: 0, blocked: 0 });
  return (Object.entries(counts) as [AddonLifecycle, number][])
    .filter(([, count]) => count > 0)
    .sort(([left], [right]) => lifecycleSortOrder(left) - lifecycleSortOrder(right))
    .map(([lifecycle, count]) => ({ lifecycle, count }));
}

function lifecycleSortOrder(lifecycle: AddonLifecycle) {
  return ["active", "deprecated", "unsupported", "removed", "blocked"].indexOf(lifecycle);
}

function addonLifecycleMessage(addon: Pick<AddonTableRow, "lifecycle" | "lifecycleMessage" | "installedOnly">) {
  if (!addon.lifecycle || addon.lifecycle === "active") return "";
  if (addon.lifecycleMessage) return addon.lifecycleMessage;
  if (addon.installedOnly) return "This addon is installed locally but is no longer listed in the community catalog.";
  if (addon.lifecycle === "deprecated") return "This addon is deprecated and may stop receiving updates.";
  if (addon.lifecycle === "unsupported") return "This addon is no longer supported by its maintainer.";
  if (addon.lifecycle === "removed") return "This addon was removed from the community catalog.";
  if (addon.lifecycle === "blocked") return "This addon was blocked for safety and cannot be installed or opened.";
  return "";
}

function isInstallBlocked(lifecycle: AddonLifecycle) {
  return lifecycle === "unsupported" || lifecycle === "removed" || lifecycle === "blocked";
}

function lifecycleInstallMessage(addon: Pick<AddonTableRow | CommunityAddonSummary, "name" | "lifecycle" | "lifecycleMessage">) {
  return addon.lifecycleMessage || `${addon.name} cannot be installed because its community status is ${formatLifecycleLabel(addon.lifecycle)}.`;
}

function formatLifecycleLabel(lifecycle: AddonLifecycle) {
  return lifecycle.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

function addonContentUrl(addon: InstalledAddon) {
  return `/api/addons/installed/${encodeURIComponent(addon.id)}/content/${addon.entryPath.split("/").map(encodeURIComponent).join("/")}`;
}
