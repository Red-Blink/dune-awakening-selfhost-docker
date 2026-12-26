import { PermissionGate } from "../../lib/consoleAccess";
import { useEffect, useRef, useState } from "react";
import { discordAdapterSettingsApi, type DiscordBotSettingsState } from "../../api/discordAdapterSettings";
import { ConfirmDialog, type ConfirmDialogRequest, type ConfirmDialogOutcome } from "../../components/common/ConfirmDialog";
import { copyText } from "../../lib/clipboard";
import { StatusPill } from "../../components/common/DisplayPrimitives";

type Phase = "loading" | "disabled" | "enabled" | "failed";
// The first-time setup wizard's own step, independent of Phase above.
// Only meaningful while phase === "disabled". Once genuinely enabled,
// the operator is in the ongoing-management view (Save Roles / Regenerate
// Token / Disable below), not the wizard.
type WizardStep = 1 | 2;

function DiscordBotSectionContent() {
  const [setupDraft] = useState(() => {
    try {
      const draft = JSON.parse(window.localStorage.getItem("dune-console:bot-setup-draft") || "null");
      // A draft with a "choice" key was saved by the older three-step wizard, whose steps do not match these.
      if (!draft || "choice" in draft || ![1, 2].includes(draft.step)) return null;
      if (![draft.player, draft.moderator, draft.admin].every(value => typeof value === "string" && value.length < 4096 && /^[\d,\s]*$/.test(value))) return null;
      return draft as { step: WizardStep; player: string; moderator: string; admin: string };
    }
    catch { return null; }
  });
  const [state, setState] = useState<DiscordBotSettingsState | null>(null);
  // enable/role-ids/disable do not queue a container-recreate task: they
  // apply immediately, so there is no in-flight task to seed/resume across a
  // reload. phase only needs "loading" as its initial value; refresh()
  // (below) sets it to "enabled"/"disabled" once the real state is known.
  const [phase, setPhase] = useState<Phase>("loading");
  // The wizard's on-screen step position is restored only from the
  // in-progress setup draft above; role-ID VALUES are preserved across a
  // reload the same way (see refresh() below).
  const [wizardStep, setWizardStep] = useState<WizardStep>(() => setupDraft && [1, 2].includes(setupDraft.step) ? setupDraft.step : 1);
  const [playerRoleIds, setPlayerRoleIds] = useState("");
  const [moderatorRoleIds, setModeratorRoleIds] = useState("");
  const [adminRoleIds, setAdminRoleIds] = useState("");
  useEffect(() => {
    try {
      if (phase === "enabled") { window.localStorage.removeItem("dune-console:bot-setup-draft"); return; }
      if (phase !== "disabled") return;
      const safe = (value: string) => /^[\d,\s]*$/.test(value) && value.length < 4096 ? value : "";
      window.localStorage.setItem("dune-console:bot-setup-draft", JSON.stringify({ step: wizardStep, player: safe(playerRoleIds), moderator: safe(moderatorRoleIds), admin: safe(adminRoleIds) }));
    } catch { /* The current form still works if browser storage is unavailable. */ }
  }, [phase, wizardStep, playerRoleIds, moderatorRoleIds, adminRoleIds]);
  const [error, setError] = useState("");
  const LOAD_ERROR = "Could not load Discord Bot settings.";
  // The error alert sits at the top of the section, often well above the button
  // that caused it. When a message appears, bring it into view and focus it so
  // a failed click is never silent.
  const errorAlertRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const alert = errorAlertRef.current;
    // The failed first load is announced by role="alert" without moving focus or the page.
    if (!error || !alert || error === LOAD_ERROR) return;
    // Optional call: jsdom does not implement scrollIntoView.
    alert.scrollIntoView?.({ block: "nearest" });
    alert.focus({ preventScroll: true });
  }, [error]);
  // Shown after Save Roles succeeds; cleared as soon as a role field is edited.
  const [rolesSaved, setRolesSaved] = useState(false);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmDialogRequest | null>(null);
  // Transient, in-memory only. Never persisted to localStorage or logged.
  // Holds the plaintext token exactly once, immediately after
  // Enable/Regenerate, since the backend never returns it again on a later
  // GET.
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [tokenCopyResult, setTokenCopyResult] = useState("");
  // Shared "any action in flight" guard --
  // Enable/Save Roles/Regenerate Token never render at the same time as
  // each other except Save Roles and Regenerate Token, which is fine to
  // share since both mutate the same adapter config and shouldn't overlap
  // anyway.
  const [submitting, setSubmitting] = useState(false);

  async function refresh(options?: { preserveInputs?: boolean }) {
    const nextState = await discordAdapterSettingsApi.getState();
    setState(nextState);
    // On a failed-attempt Retry, don't clobber role IDs the operator already
    // typed with the (still-disabled) server's stale values. Only a genuine
    // fresh mount-time load, or a refresh after a confirmed success, should
    // repopulate these fields.
    if (!options?.preserveInputs) {
      const draft = !nextState.enabled ? setupDraft : null;
      setPlayerRoleIds(draft?.player ?? nextState.roleIds.player.join(", "));
      setModeratorRoleIds(draft?.moderator ?? nextState.roleIds.moderator.join(", "));
      setAdminRoleIds(draft?.admin ?? nextState.roleIds.admin.join(", "));
    }
    // Never assume "never configured"; always reflect real state.
    setPhase(nextState.enabled ? "enabled" : "disabled");
  }

  useEffect(() => {
    refresh().catch(() => {
      setError(LOAD_ERROR);
      // Without this, phase stays stuck at "loading" forever: there is
      // no render branch for it and no way forward short of a full page
      // reload.
      setPhase("failed");
    });
  }, []);

  async function handleEnable() {
    // In-flight guard: a rapid double-click could otherwise fire two
    // overlapping /enable calls, each independently minting a token. Guard
    // the whole handler, including the confirm-dialog wait, not just the API
    // call, so the trigger button is disabled from the very first click.
    if (submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const outcome = await new Promise<ConfirmDialogOutcome>((resolve) => {
        setConfirmRequest({
          title: "Enable Bot",
          message: "This lets the configured Discord roles issue bot commands against this console.",
          confirmLabel: "Enable",
          cancelLabel: "Cancel",
          danger: false,
          resolve
        });
      });
      setConfirmRequest(null);
      if (outcome !== "confirm") return;

      // enable() already mirrors every setting it touches straight into the
      // running process. There is no separate restart step, so the change
      // is live the moment this call returns.
      const { token } = await discordAdapterSettingsApi.enable({
        playerRoleIds,
        moderatorRoleIds,
        adminRoleIds
      });
      // token is absent (not just falsy) on the already-enabled/role-ids-
      // only path. see the type's own comment in discordAdapterSettings.ts.
      // Don't overwrite a still-relevant earlier reveal with undefined here;
      // there is nothing new to show, so leave revealedToken as it was.
      if (token) {
        setRevealedToken(token);
        setTokenCopyResult("");
      }

      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  // Save Roles, for an already-enabled adapter: a distinct handler and
  // route from handleEnable/enable() above. See updateDiscordBotRoleIds()
  // for why sharing the enable path here would be a real bug (silently
  // rotating the live token on every role-ID edit).
  async function handleUpdateRoleIds() {
    if (submitting) return;
    setSubmitting(true);
    setError("");
    setRolesSaved(false);
    try {
      const outcome = await new Promise<ConfirmDialogOutcome>((resolve) => {
        setConfirmRequest({
          title: "Save Discord Bot Role IDs",
          message: "This takes effect immediately for new bot commands.",
          confirmLabel: "Save",
          cancelLabel: "Cancel",
          danger: false,
          resolve
        });
      });
      setConfirmRequest(null);
      if (outcome !== "confirm") return;

      // Role-ID changes already mirror straight into the running process.
      // No restart is needed; the change is live the moment this call
      // returns.
      await discordAdapterSettingsApi.updateRoleIds({
        playerRoleIds,
        moderatorRoleIds,
        adminRoleIds
      });

      await refresh();
      setRolesSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  // Disable is the way back to "never configured" after
  // Enable/Save Roles/Regenerate Token.
  async function handleDisable() {
    if (submitting) return;
    setSubmitting(true);
    setError("");
    setRolesSaved(false);
    try {
      const outcome = await new Promise<ConfirmDialogOutcome>((resolve) => {
        setConfirmRequest({
          title: "Disable Bot",
          message: "This invalidates the current adapter token and clears your saved role mappings. You'll go through setup again to re-enable it. This cannot be undone.",
          confirmLabel: "Disable",
          cancelLabel: "Cancel",
          danger: true,
          resolve
        });
      });
      setConfirmRequest(null);
      if (outcome !== "confirm") return;

      await discordAdapterSettingsApi.disable();
      setRevealedToken(null);
      setWizardStep(1);

      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRegenerate() {
    if (submitting) return;
    setSubmitting(true);
    setError("");
    setRolesSaved(false);
    try {
      const outcome = await new Promise<ConfirmDialogOutcome>((resolve) => {
        setConfirmRequest({
          title: "Regenerate Discord Bot Token",
          message: "This immediately invalidates the current token. Your bot will stop working until you paste the new token wherever it's configured. This cannot be undone.",
          confirmLabel: "Regenerate",
          cancelLabel: "Cancel",
          danger: true,
          resolve
        });
      });
      setConfirmRequest(null);
      if (outcome !== "confirm") return;

      const { token } = await discordAdapterSettingsApi.regenerateToken();
      setRevealedToken(token);
      setTokenCopyResult("");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function copyRevealedToken() {
    if (!revealedToken) return;
    try {
      await copyText(revealedToken);
      setTokenCopyResult("Copied");
    } catch {
      setTokenCopyResult("Copy failed. Select the token manually.");
    }
  }

  return (
    <div className="playerAdmin_toggleBody settings-server-bot-body">
      <p className="muted">Manage Discord bot commands, notifications and access to in-game data.</p>
      {/* This error region -- including the initial-mount "Could not load
          Discord Bot settings" failure -- carries accessible-alert markup,
          like every sibling error display elsewhere in this codebase
          (BasePermissionsTab, VehiclePermissionsTab, ServerHostnameSetting,
          BasesPanel all use role="alert" for their own error text).
          Without it, a screen reader user would never be told this error
          appeared at all. */}
      {error && <div className="confirm-modal-warning" role="alert" tabIndex={-1} ref={errorAlertRef}>{error}</div>}

      {/* Hoisted above the phase-specific branches below so it renders
          whenever a token was just revealed, regardless of which phase the
          component is currently in -- if it only rendered inside
          phase === "enabled", an Enable that succeeded but then failed
          (phase moves to "failed") would leave the one-time token
          permanently unreachable: Regenerate Token is owner-only, the
          token is never persisted (deliberate), and a page reload discards
          it entirely. */}
      {revealedToken && (
        <div className="settings-token-reveal">
          <label>
            New Bot Token
            <input readOnly type="text" value={revealedToken} />
            <button type="button" onClick={() => { void copyRevealedToken(); }}>Copy</button>
          </label>
          <p className="muted">Copy this now. It won't be shown again. Use Regenerate Token to get a new one if you lose it.</p>
          {tokenCopyResult && <span className="muted" role="status">{tokenCopyResult}</span>}
        </div>
      )}

      {phase === "disabled" && (
        <div className="settings-wizard">
          <ol className="settings-wizard-progress" aria-label="Bot Setup Progress">{["Access Roles", "Enable Bot"].map((label, index) => <li key={label} aria-current={wizardStep === index + 1 ? "step" : undefined}><span>{index + 1}</span>{label}</li>)}</ol>

          {/* Wizard steps: 1) configure roles, 2) enable. */}
          {wizardStep === 1 && (
            <div className="settings-wizard-step">
              <h4>Access Roles</h4>
              <p className="muted">Choose which Discord roles can use bot commands. These fields are optional.</p>
              <div className="settings-bot-role-grid">
              <label>Player Role ID (Optional)<input disabled={submitting} value={playerRoleIds} onChange={(event) => { setPlayerRoleIds(event.target.value); setRolesSaved(false); }} placeholder="Discord Role ID" /></label>
              <label>Moderator Role ID (Optional)<input disabled={submitting} value={moderatorRoleIds} onChange={(event) => { setModeratorRoleIds(event.target.value); setRolesSaved(false); }} placeholder="Discord Role ID" /></label>
              <label>Admin Role ID (Optional)<input disabled={submitting} value={adminRoleIds} onChange={(event) => { setAdminRoleIds(event.target.value); setRolesSaved(false); }} placeholder="Discord Role ID" /></label>
              </div>
              <div className="action-row">
              <button onClick={() => setWizardStep(2)}>Continue</button>
              </div>
            </div>
          )}

          {wizardStep === 2 && (
            <div className="settings-wizard-step">
              <p>Enable</p>
              <p className="muted">Enable the connection, then copy the token into your bot configuration.</p>
              <div className="action-row">
              <button onClick={() => setWizardStep(1)}>Back</button>
              <PermissionGate action="updates:apply"><button disabled={submitting} onClick={() => { void handleEnable(); }}>Enable Bot</button></PermissionGate>
              </div>
            </div>
          )}
        </div>
      )}


      {/* On a failed-attempt Retry (task/enable failure), state is already
          non-null from an earlier successful load. Preserve whatever the
          operator typed rather than re-fetching stale server values over
          it. On a genuine initial-mount-load failure, state is still null
          and there's nothing typed yet to preserve, so this Retry does a
          real fresh load. */}
      {phase === "failed" && <button onClick={() => { void refresh({ preserveInputs: state !== null }); }}>Retry</button>}

      {phase === "enabled" && state && (
        <>
          <p><StatusPill value="Enabled" /></p>
          {/* The real, one-time reveal (plaintext value + Copy button)
              lives in the hoisted block above, so it also survives a
              transition into phase === "failed". This masked
              placeholder only covers the ordinary case: a normal page
              view/reload where nothing was revealed in this browser
              session, but the adapter does have a token configured. */}
          {!revealedToken && (
            <label>
              Token
              <input readOnly type="password" value="••••••••••••••••••••••••••••••••" />
            </label>
          )}
          <div className="settings-bot-role-grid">
            <label>Player Role ID<input disabled={submitting} value={playerRoleIds} onChange={(event) => { setPlayerRoleIds(event.target.value); setRolesSaved(false); }} /></label>
            <label>Moderator Role ID<input disabled={submitting} value={moderatorRoleIds} onChange={(event) => { setModeratorRoleIds(event.target.value); setRolesSaved(false); }} /></label>
            <label>Admin Role ID<input disabled={submitting} value={adminRoleIds} onChange={(event) => { setAdminRoleIds(event.target.value); setRolesSaved(false); }} /></label>
          </div>
          <div className="action-row">
            <PermissionGate action="updates:apply"><button disabled={submitting} onClick={() => { void handleUpdateRoleIds(); }}>Save Roles</button></PermissionGate>
            <PermissionGate action="settings:discord-bot-regenerate-token"><button disabled={submitting} onClick={() => { void handleRegenerate(); }}>Regenerate Token</button></PermissionGate>
            <PermissionGate action="settings:discord-bot-disable"><button className="danger" disabled={submitting} onClick={() => { void handleDisable(); }}>Disable Bot</button></PermissionGate>
          </div>
          {rolesSaved && <p className="muted" role="status">Roles saved.</p>}
          <div className="settings-self-hosted-handoff">
            <h4>Connect Your Bot</h4>
            <p className="muted">Use this Console URL and the token above in your bot configuration.</p>
            <label>Console URL<input readOnly value={window.location.origin} /></label>
          </div>
        </>
      )}

      <ConfirmDialog request={confirmRequest} onClose={(outcome) => confirmRequest?.resolve(outcome)} />
    </div>
  );
}

// What this section shows is read by the owner only (settings:discord-bot-read).
// For any other session it is left out and nothing is requested, rather than
// showing a failed load.
export function DiscordBotSection() {
  return <PermissionGate action="settings:discord-bot-read"><DiscordBotSectionContent /></PermissionGate>;
}
