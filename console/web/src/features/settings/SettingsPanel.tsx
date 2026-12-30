import { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, KeyRound, Lock, RefreshCw, Settings, TestTube, Webhook, X } from "lucide-react";
import { api, post } from "../../api/client";
import { copyText } from "../../lib/clipboard";
import { ExperimentalCards } from "../experimental/ExperimentalFeaturesPanel";
import { firstDefined, formatUiSentence, friendlyColumnName } from "../../lib/display";
import { ApiKeysSection } from "./ApiKeysSection";
import { EncryptedApiSection } from "./EncryptedApiSection";
import { WebhooksSection } from "./WebhooksSection";
import { ConsoleAccessNotice, type ConsoleAccessStatus } from "./ConsoleAccessNotice";
import { LayoutWidget, LayoutZone } from "../../skins/LayoutZone";
import { PageTabBar, usePageTabs, type PageTab } from "../../components/common/PageTabs";
import { SaveBar } from "./SaveBar";
import { SecretField } from "./SecretField";
import { Actions, Facts, PageHead, PulseButton, Setting, toast } from "../../spatial";
import "./spatial.css";

// Settings are grouped into tabs; see components/common/PageTabs.tsx.
const SETTINGS_TABS: PageTab[] = [
  { id: "general", label: "General", icon: Settings, widgets: ["settings.serverStartup", "settings.publicProfile", "settings.runtime"] },
  { id: "security", label: "Security", icon: Lock, widgets: ["settings.access", "settings.password", "settings.webPort"] },
  { id: "api", label: "API", icon: KeyRound, widgets: ["settings.encryptedApi", "settings.apiKeys"] },
  { id: "webhooks", label: "Webhooks", icon: Webhook, widgets: ["settings.webhooks"] },
  { id: "experimental", label: "Experimental", icon: TestTube, widgets: [] }
];

type SettingsTaskResult = { status: "running" | "succeeded" | "failed" | "stopped"; title: string; message?: string; details?: string };
type PublicDirectorySettings = {
  available?: boolean;
  enabled?: boolean;
  anonymousCountEnabled?: boolean;
  mode?: string;
  state?: string;
  lastSuccessAt?: string | null;
  error?: string | null;
  probeError?: string | null;
};
type ServerStartupSettings = {
  settings?: { autoStartBattlegroup?: boolean };
  defaults?: { autoStartBattlegroup?: boolean };
  source?: string;
};

type ConfirmAction = (
  message: string,
  options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }
) => Promise<boolean>;

type SettingsPanelProps = {
  onPasswordChanged: () => Promise<void>;
  publicListingUrl?: string;
  // Needed by the API Keys section, which confirms before revoking a key.
  confirmAction: ConfirmAction;
};

export function SettingsPanel({ onPasswordChanged, publicListingUrl, confirmAction }: SettingsPanelProps) {
  const [settings, setSettings] = useState<Record<string, unknown> | null>(null);
  const [revokeAllKeys, setRevokeAllKeys] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordResult, setPasswordResult] = useState<SettingsTaskResult | null>(null);
  const [webPortResult, setWebPortResult] = useState<SettingsTaskResult | null>(null);
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [webPortSaving, setWebPortSaving] = useState(false);
  const [serverListingSaving, setServerListingSaving] = useState(false);
  const [anonymousCountSaving, setAnonymousCountSaving] = useState(false);
  const [serverListingError, setServerListingError] = useState("");
  const [publicProfileSaving, setPublicProfileSaving] = useState(false);
  const [publicProfileResult, setPublicProfileResult] = useState<SettingsTaskResult | null>(null);
  const [claimCode, setClaimCode] = useState("");
  const [webPort, setWebPort] = useState("");
  const [webPortRedirectUrl, setWebPortRedirectUrl] = useState("");
  const [webPortRedirectCountdown, setWebPortRedirectCountdown] = useState<number | null>(null);
  const [serverStartupSaving, setServerStartupSaving] = useState(false);
  const [serverStartupResult, setServerStartupResult] = useState<SettingsTaskResult | null>(null);
  const { active: activeTab, select: selectTab, layoutEditMode, shows } = usePageTabs("arrakis.settingsTab", SETTINGS_TABS);
  async function refresh() {
    const nextSettings = await api<Record<string, unknown>>("/api/settings");
    setSettings(nextSettings);
    const config = (nextSettings.config as Record<string, unknown> | undefined) || {};
    setWebPort(String(config.port || "8088"));
  }
  useEffect(() => {
    refresh().catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!passwordResult || passwordResult.status === "running") return;
    const id = window.setTimeout(() => setPasswordResult(null), 5400);
    return () => window.clearTimeout(id);
  }, [passwordResult]);
  useEffect(() => {
    if (!webPortResult || webPortResult.status === "running" || webPortRedirectUrl) return;
    const id = window.setTimeout(() => setWebPortResult(null), 9000);
    return () => window.clearTimeout(id);
  }, [webPortRedirectUrl, webPortResult]);
  useEffect(() => {
    if (!publicProfileResult || publicProfileResult.status === "running") return;
    const id = window.setTimeout(() => setPublicProfileResult(null), 7000);
    return () => window.clearTimeout(id);
  }, [publicProfileResult]);
  useEffect(() => {
    if (!serverStartupResult || serverStartupResult.status === "running") return;
    const id = window.setTimeout(() => setServerStartupResult(null), 5400);
    return () => window.clearTimeout(id);
  }, [serverStartupResult]);
  useEffect(() => {
    if (!webPortRedirectUrl || webPortRedirectCountdown === null) return;
    if (webPortRedirectCountdown <= 0) {
      window.location.assign(webPortRedirectUrl);
      return;
    }
    const id = window.setTimeout(() => setWebPortRedirectCountdown((value) => value === null ? null : value - 1), 1000);
    return () => window.clearTimeout(id);
  }, [webPortRedirectCountdown, webPortRedirectUrl]);
  const passwordChecks = adminPasswordChecks(newPassword);
  const passwordMeetsRequirements = passwordChecks.every((check) => check.passed);
  const confirmStarted = confirmPassword.length > 0;
  const passwordsMatch = newPassword === confirmPassword;
  async function changeLoginPassword() {
    if (!currentPassword) {
      setPasswordResult({ status: "failed", title: "Password Change Failed", message: "Enter your current login password." });
      return;
    }
    if (!passwordMeetsRequirements) {
      setPasswordResult({ status: "failed", title: "Password Change Failed", message: "New password must meet all password requirements." });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordResult({ status: "failed", title: "Password Change Failed", message: "New password and confirmation do not match." });
      return;
    }
    setPasswordSaving(true);
    setPasswordResult({ status: "running", title: "Changing Login Password..." });
    try {
      await post("/api/settings/admin-password", { currentPassword, newPassword, revokeAllKeys });
      setRevokeAllKeys(false);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordResult({ status: "succeeded", title: "Login Password Changed", message: "Signing you out so you can log back in with the new password." });
      window.setTimeout(() => { void onPasswordChanged(); }, 1600);
    } catch (error) {
      setPasswordResult({ status: "failed", title: "Password Change Failed", message: error instanceof Error ? error.message : String(error) });
    } finally {
      setPasswordSaving(false);
    }
  }
  async function changeWebPort() {
    const port = Number(webPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setWebPortResult({ status: "failed", title: "Port Change Failed", message: "Enter a port number between 1 and 65535." });
      return;
    }
    setWebPortSaving(true);
    setWebPortRedirectUrl("");
    setWebPortRedirectCountdown(null);
    setWebPortResult({ status: "running", title: "Saving Web Console Port..." });
    try {
      const result = await post<{ ok: boolean; port: number; url: string; message?: string }>("/api/settings/web-port", { port });
      setWebPort(String(result.port));
      setWebPortRedirectUrl(result.url);
      setWebPortRedirectCountdown(10);
      setWebPortResult({
        status: "succeeded",
        title: "Web Console Port Saved",
        message: result.message || `The console is restarting now. You will be redirected to ${result.url}.`
      });
    } catch (error) {
      setWebPortRedirectUrl("");
      setWebPortRedirectCountdown(null);
      setWebPortResult({ status: "failed", title: "Port Change Failed", message: error instanceof Error ? error.message : String(error) });
    } finally {
      setWebPortSaving(false);
    }
  }
  async function changeServerListing(enabled: boolean) {
    setServerListingSaving(true);
    setServerListingError("");
    try {
      const result = await post<{ ok: boolean; publicDirectory: PublicDirectorySettings }>("/api/settings/public-directory", { enabled });
      setSettings((current) => current ? { ...current, publicDirectory: result.publicDirectory } : current);
      toast(enabled ? "Server Listing Enabled" : "Server Listing Disabled", { undo: () => undoDirectory({ enabled: !enabled }) });
    } catch (error) {
      setServerListingError(error instanceof Error ? error.message : String(error));
    } finally {
      setServerListingSaving(false);
    }
  }
  // Sends the previous value back; a failure is shown by the toast.
  async function undoDirectory(change: { enabled?: boolean; anonymousCountEnabled?: boolean }) {
    const result = await post<{ ok: boolean; publicDirectory: PublicDirectorySettings }>("/api/settings/public-directory", change);
    setSettings((current) => current ? { ...current, publicDirectory: result.publicDirectory } : current);
  }
  async function changeAnonymousCount(enabled: boolean) {
    setAnonymousCountSaving(true);
    setServerListingError("");
    try {
      const result = await post<{ ok: boolean; publicDirectory: PublicDirectorySettings }>("/api/settings/public-directory", { anonymousCountEnabled: enabled });
      setSettings((current) => current ? { ...current, publicDirectory: result.publicDirectory } : current);
      toast(enabled ? "Anonymous Count Enabled" : "Anonymous Count Disabled", { undo: () => undoDirectory({ anonymousCountEnabled: !enabled }) });
    } catch (error) {
      setServerListingError(error instanceof Error ? error.message : String(error));
    } finally {
      setAnonymousCountSaving(false);
    }
  }
  async function changeServerStartup(autoStartBattlegroup: boolean) {
    setServerStartupSaving(true);
    setServerStartupResult({ status: "running", title: "Saving Server Startup..." });
    try {
      const result = await post<{ ok: boolean } & ServerStartupSettings>("/api/settings/server-startup", { autoStartBattlegroup });
      setSettings((current) => current ? { ...current, serverStartup: result } : current);
      setServerStartupResult({
        status: "succeeded",
        title: "Server Startup Saved",
        message: autoStartBattlegroup
          ? "The Battlegroup will start automatically after the Linux host boots."
          : "The Console will start after the Linux host boots, but the Battlegroup will remain stopped until you start it."
      });
    } catch (error) {
      setServerStartupResult({ status: "failed", title: "Server Startup Save Failed", message: error instanceof Error ? error.message : String(error) });
    } finally {
      setServerStartupSaving(false);
    }
  }
  async function verifyListingClaim() {
    setPublicProfileSaving(true);
    setPublicProfileResult({ status: "running", title: "Verifying Listing Claim..." });
    try {
      const result = await post<{ ok: boolean; message: string }>("/api/settings/public-directory/claim", { code: claimCode });
      setClaimCode("");
      setPublicProfileResult({
        status: "succeeded",
        title: "Public Listing Claimed",
        message: result.message
      });
      window.dispatchEvent(new Event("public-directory-claim-changed"));
    } catch (error) {
      setPublicProfileResult({
        status: "failed",
        title: "Listing Claim Failed",
        message: error instanceof Error ? error.message : String(error)
      });
    } finally {
      setPublicProfileSaving(false);
    }
  }
  const config = (settings?.config as Record<string, unknown> | undefined) || {};
  const publicDirectory = (settings?.publicDirectory as PublicDirectorySettings | undefined) || {};
  const serverListingVisible = settings !== null && publicDirectory.available === true;
  const serverListingEnabled = publicDirectory.enabled === true;
  const anonymousCountEnabled = publicDirectory.anonymousCountEnabled !== false;
  const serverStartup = (settings?.serverStartup as ServerStartupSettings | undefined) || {};
  const autoStartBattlegroup = serverStartup.settings?.autoStartBattlegroup !== false;
  const passwordEnvManaged = Boolean(config.adminPasswordEnvManaged);
  const currentPort = String(config.port || "8088");
  const result = (state: SettingsTaskResult | null, message?: string) => state && <span className={`inline-task-result result-${state.status === "succeeded" ? "ok" : state.status === "failed" ? "fail" : "running"}`} role={state.status === "failed" ? "alert" : "status"}>
    <strong className={state.status === "running" ? "loading-dots" : ""}>{formatResultTitle(state.title, state.status === "running")}</strong>
    {(message ?? state.message) && <span className="inline-task-message">{message ?? formatResultMessage(state.message)}</span>}
  </span>;
  const consoleAccess = settings?.consoleAccess as ConsoleAccessStatus | undefined;
  const portChanged = settings !== null && !webPortRedirectUrl && webPort !== currentPort;
  const portValid = Number(webPort) >= 1 && Number(webPort) <= 65535;
  const address = (port: string) => `${window.location.protocol}//${window.location.hostname}:${port}`;
  // Restrictions that wait for a review sit on the Security tab, so the tab says so.
  const tabs = SETTINGS_TABS.map((tab) => tab.id === "security" && consoleAccess?.pending ? { ...tab, badge: "1" } : tab);
  const checks = [...passwordChecks, { label: "Both entries match", passed: confirmStarted && passwordsMatch }];

  return <section className="sp-stack sp-settings">
    <PageHead title="Settings" intro="How the Console starts, who can reach it and what it tells the outside world.">
      <Actions more={[
        Boolean(publicListingUrl) && { label: "Open Server Page", icon: ExternalLink, href: publicListingUrl },
        { label: "Copy Console Address", icon: Copy, run: () => { copyText(address(currentPort)).then(() => toast("Address Copied", { ms: 2200 }), () => toast("Copy Failed", { tone: "danger", text: "Could not copy automatically. Select the value and copy it manually." })); } },
        "-",
        { label: "Reload Settings", icon: RefreshCw, run: () => { refresh().then(() => toast("Settings Reloaded", { ms: 2200 }), (error) => toast("Reload Failed", { text: error instanceof Error ? error.message : String(error), tone: "danger" })); } }
      ]} />
    </PageHead>
    {!layoutEditMode && <PageTabBar tabs={tabs} active={activeTab} onSelect={selectTab} label="Settings sections" idPrefix="settings-tab" panelId="settings-tab-panel" />}
    <div id="settings-tab-panel" className="sp-stack" role={layoutEditMode ? undefined : "tabpanel"} aria-labelledby={layoutEditMode ? undefined : `settings-tab-${activeTab}`}>
    {activeTab === "experimental" && !layoutEditMode ? <ExperimentalCards confirmAction={confirmAction} /> : <LayoutZone page="Settings" className="settings-section-stack">
      {shows("settings.access") && <LayoutWidget id="settings.access" widgetTitle="Console Access">
        <ConsoleAccessNotice status={consoleAccess} confirmAction={confirmAction} onConfirmed={refresh} />
      </LayoutWidget>}
      {shows("settings.serverStartup") && <LayoutWidget id="settings.serverStartup" widgetTitle="Startup and Visibility">
        <section className={`sp-card ${serverListingVisible ? "" : "sp-set-wide"}`}>
          <h2>Startup and Visibility</h2>
          <Setting id="settings-auto-start" title="Start Battlegroup Automatically" note="Starts the Battlegroup after the Linux host boots. The Console itself always starts with Docker." checked={autoStartBattlegroup} disabled={serverStartupSaving || settings === null} onChange={(checked) => { void changeServerStartup(checked); }} />
          {serverListingVisible && <Setting id="settings-server-listing" title="Server Listing" note="Shows this server in the public directory on DuneDocker.app." checked={serverListingEnabled} disabled={serverListingSaving} onChange={(enabled) => { void changeServerListing(enabled); }} />}
          <Setting id="settings-anonymous-count" title="Anonymous Count" note="Reports only that a server exists. Never its name, IP address, players or configuration." checked={anonymousCountEnabled} disabled={anonymousCountSaving || settings === null} onChange={(enabled) => { void changeAnonymousCount(enabled); }} />
          {result(serverStartupResult)}
          {serverListingError && <p className="sp-note bad" role="alert">{serverListingError}</p>}
          {serverListingVisible && serverListingEnabled && publicDirectory.probeError && <p className="sp-note bad">Server listing issue: {publicDirectory.probeError}</p>}
        </section>
      </LayoutWidget>}
      {shows("settings.publicProfile") && <LayoutWidget id="settings.publicProfile" widgetTitle="Public Listing Profile">
        {serverListingVisible && <section className="sp-card sp-stack-s">
          <h2>Public Listing Profile</h2>
          <p className="sp-set-hint">Descriptions, community links and recruitment details live on DuneDocker.app. Create a claim code on your server page, then paste it here.</p>
          <label className="sp-field"><span>Claim Code</span>
            <input
              className="sp-set-mono"
              disabled={publicProfileSaving}
              value={claimCode}
              onChange={(event) => setClaimCode(event.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 14))}
              placeholder="ABCD-EF12-3456"
              autoComplete="off"
            />
          </label>
          <div className="sp-flex">
            <button type="button" className="sp-btn primary" disabled={publicProfileSaving || claimCode.replace(/[^A-Z0-9]/g, "").length !== 12} onClick={() => { void verifyListingClaim(); }}>
              {publicProfileSaving ? "Verifying..." : "Verify Code"}
            </button>
            {publicListingUrl && <a className="sp-btn ghost settings-server-page-link" href={publicListingUrl} target="_blank" rel="noreferrer"><ExternalLink size={16} aria-hidden="true" />Open Server Page</a>}
          </div>
          {result(publicProfileResult)}
        </section>}
      </LayoutWidget>}
      {shows("settings.runtime") && <LayoutWidget id="settings.runtime" widgetTitle="Runtime Configuration & Files">
        <RuntimeSettingsSummary settings={settings} open={layoutEditMode} />
      </LayoutWidget>}
      {shows("settings.password") && <LayoutWidget id="settings.password" widgetTitle="Login Password">
        <section className="sp-card sp-stack">
          <div><h2>Login Password</h2><p className="sp-set-hint">Changing it signs you out of this browser and every other session.</p></div>
          {passwordEnvManaged && <p className="sp-note">The login password is managed by <code>ADMIN_PASSWORD</code>. Update the environment value to change it.</p>}
          <SecretField label="Current Password" disabled={passwordEnvManaged || passwordSaving} value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
          <div className="sp-form">
            <SecretField label="New Password" disabled={passwordEnvManaged || passwordSaving} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} placeholder="At least 13 characters" />
            <SecretField label="Repeat New Password" disabled={passwordEnvManaged || passwordSaving} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} />
          </div>
          <ul className="sp-set-ticks two" aria-label="Password requirements">
            {checks.map((check) => <li className={check.passed ? "" : "off"} key={check.label}><Check size={15} aria-hidden="true" /><span>{check.label}</span></li>)}
          </ul>
          {!passwordEnvManaged && <Setting id="settings-revoke-keys" title="Revoke All API Keys" note="Connected apps stop working until you give them new keys." checked={revokeAllKeys} disabled={passwordSaving} onChange={setRevokeAllKeys} />}
          <div className="sp-flex">
            <PulseButton className="sp-btn primary" ask="Sign Out Everywhere?" disabled={passwordEnvManaged || passwordSaving || !currentPassword || !passwordMeetsRequirements || !passwordsMatch} onConfirm={() => { void changeLoginPassword(); }}>{passwordSaving ? "Saving..." : "Change Password"}</PulseButton>
            {result(passwordResult)}
          </div>
        </section>
      </LayoutWidget>}
      {shows("settings.webPort") && <LayoutWidget id="settings.webPort" widgetTitle="Console Address">
        <section className="sp-card sp-stack">
          <div><h2>Console Address</h2><p className="sp-set-hint">The port your browser uses to reach this Console.</p></div>
          <label className="sp-field"><span>Console Port</span><input disabled={webPortSaving || Boolean(webPortRedirectUrl)} inputMode="numeric" value={webPort} onChange={(event) => setWebPort(event.target.value.replace(/[^\d]/g, "").slice(0, 5))} placeholder="8088" /><small>1 to 65535. The Console restarts when you save.</small></label>
          <div className="sp-inset sp-set-copy"><div><span>Address After Saving</span><code>{webPortRedirectUrl || address(webPort || "…")}</code></div></div>
          {webPortResult && result(webPortResult, formatWebPortResultMessage(webPortResult, webPortRedirectUrl, webPortRedirectCountdown))}
        </section>
        <SaveBar changes={portChanged ? [{ label: "Console Port", revert: () => setWebPort(currentPort) }] : []} saving={webPortSaving} blocked={!portValid}
          note={portValid ? `The Console moves from port ${currentPort} to ${webPort}.` : "Port out of range."} onDiscard={() => setWebPort(currentPort)} onSave={() => { void changeWebPort(); }} />
      </LayoutWidget>}
      {shows("settings.encryptedApi") && <LayoutWidget id="settings.encryptedApi" widgetTitle="Encrypted API Access">
        <section className="sp-card sp-set-wide"><EncryptedApiSection /></section>
      </LayoutWidget>}
      {shows("settings.apiKeys") && <LayoutWidget id="settings.apiKeys" widgetTitle="API Keys">
        <ApiKeysSection confirmAction={confirmAction} />
      </LayoutWidget>}
      {shows("settings.webhooks") && <LayoutWidget id="settings.webhooks" widgetTitle="Webhooks">
        <div className="sp-set-wide"><WebhooksSection /></div>
      </LayoutWidget>}
    </LayoutZone>}
    </div>
  </section>;
}

function formatResultTitle(value: unknown, pending = false) {
  return formatUiSentence(value, pending);
}

function formatResultMessage(value: unknown) {
  return formatUiSentence(value, false);
}

function formatWebPortResultMessage(result: SettingsTaskResult, redirectUrl: string, countdown: number | null) {
  if (result.status === "succeeded" && redirectUrl && countdown !== null) {
    return `The console is restarting now. Redirecting in ${countdown} second${countdown === 1 ? "" : "s"}.`;
  }
  return result.message ? formatResultMessage(result.message) : "";
}

function adminPasswordChecks(password: string) {
  return [
    { label: "At least 13 characters", passed: password.length >= 13 },
    { label: "Lowercase letter", passed: /[a-z]/.test(password) },
    { label: "Uppercase letter", passed: /[A-Z]/.test(password) },
    { label: "Number", passed: /\d/.test(password) },
    { label: "Special character", passed: /[^A-Za-z0-9]/.test(password) }
  ];
}

const text = (value: unknown) => value === undefined || value === null ? null : String(value);

function RuntimeSettingsSummary({ settings, open }: { settings: Record<string, unknown> | null; open: boolean }) {
  const config = (settings?.config as Record<string, unknown> | undefined) || {};
  const files = (settings?.files as Record<string, unknown> | undefined) || {};
  return <section className="sp-card sp-set-wide"><details className="sp-more sp-set-plain" open={open || undefined}><summary>Runtime and Files</summary><div className="sp-cols" style={{ "--sp-a": "1fr" } as React.CSSProperties}>
    <Facts items={[
      ["App Name", String(firstDefined(config.appName, config.app_name, "Dune Docker Console"))],
      ["Repository Root", text(config.repoRoot)],
      ["Runtime Path", text(config.runtimePath)],
      ["Sign-In", config.authEnabled === false ? "Not Required" : "Required"],
      ["Secure Cookies", text(booleanLabel(config.secureCookies))],
      ["Host Bootstrap", text(booleanLabel(config.allowHostBootstrap))],
      ["Mock Mode", config.mockMode ? text(booleanLabel(config.mockMode)) : null],
      ["Task Retention", text(config.taskRetention)]
    ]} />
    <div><ul className="sp-set-ticks" aria-label="Files">{Object.entries(files).map(([key, value]) => { const Icon = value ? Check : X; return <li key={key} className={value ? "" : "bad"}><Icon size={15} aria-hidden="true" /><span>{friendlyFileLabel(key)}</span><small>{value ? "Found" : "Missing"}</small></li>; })}</ul>
      {!Object.keys(files).length && <p className="muted">Runtime file checks have not loaded yet.</p>}</div>
  </div></details></section>;
}

function booleanLabel(value: unknown) {
  if (value === true) return "On";
  if (value === false) return "Off";
  return value ?? "Unknown";
}

function friendlyFileLabel(value: string) {
  return {
    env: "Environment File",
    token: "Funcom Token",
    battlegroup: "Battlegroup",
    duneScript: "Dune Script"
  }[value] || friendlyColumnName(value);
}
