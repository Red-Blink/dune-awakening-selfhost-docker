import { PermissionGate } from "../../lib/consoleAccess";
import { useEffect, useRef, useState } from "react";
import { discordAdapterSettingsApi, type DiscordBotSettingsState } from "../../api/discordAdapterSettings";
import { discordHostedBotApi, type HostedRegistration, type HostedRemoval, type HostedRoleSync, type OwnedDiscordGuild } from "../../api/discordHostedBotApi";
import { ConfirmDialog, type ConfirmDialogRequest, type ConfirmDialogOutcome } from "../../components/common/ConfirmDialog";
import { copyText } from "../../lib/clipboard";
import { formatAbsoluteDateTime } from "../../lib/display";
import { SecretInput } from "../../components/SecretInput";
import { Cloud, Server } from "lucide-react";
import { StatusPill } from "../../components/common/DisplayPrimitives";

function BotHostingOptions({ selected, onSelect, disabled = false }: { selected: "hosted" | "self-hosted" | null; onSelect: (choice: "hosted" | "self-hosted") => void; disabled?: boolean }) {
  return <><div className="bot-hosting-options" role="group" aria-label="Bot Hosting">
    <button type="button" aria-label="Self Hosted" aria-pressed={selected === "self-hosted"} disabled={disabled} onClick={() => onSelect("self-hosted")}><Server size={16} aria-hidden="true" /><strong>Self Hosted</strong></button>
    <button type="button" aria-label="Hosted Bot" aria-pressed={selected === "hosted"} disabled={disabled} onClick={() => onSelect("hosted")}><Cloud size={16} aria-hidden="true" /><strong>Hosted Bot</strong></button>
  </div><p className="muted">{selected === "self-hosted" ? "Run your own bot and connect it to this Console." : selected === "hosted" ? "Use the hosted bot without running another service." : "Choose where your bot will run."}</p></>;
}

const CHOICE_KEY = "arrakis.discordAdapterChoice";

// The confirmation-status poll needs its own persisted state. Without
// this, collapsing the settings accordion (a genuine unmount, per
// SettingsPanel.tsx's `{discordBotOpen && <DiscordBotSection />}`) or a page
// reload during the up-to-~20-minute owner-confirmation wait would silently
// revert to "idle," inviting a duplicate registration attempt for a request
// that may still resolve server-side. Stores BOTH confirmationId and the
// poll's own deadline together (as one JSON blob) since they're only ever
// meaningful as a pair.
const CONFIRMATION_POLL_KEY = "arrakis.discordAutoInviteConfirmationPoll";

function persistConfirmationPoll(value: { confirmationId: string; deadline: number } | null) {
  if (typeof window === "undefined") return;
  try {
    if (value === null) window.localStorage.removeItem(CONFIRMATION_POLL_KEY);
    else window.localStorage.setItem(CONFIRMATION_POLL_KEY, JSON.stringify(value));
  } catch {
    // The visible page state still works if localStorage is unavailable.
  }
}

function loadConfirmationPoll(): { confirmationId: string; deadline: number } | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(CONFIRMATION_POLL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed?.confirmationId !== "string" || !parsed.confirmationId || typeof parsed?.deadline !== "number" || !Number.isFinite(parsed.deadline)) return null;
    return { confirmationId: parsed.confirmationId, deadline: parsed.deadline };
  } catch {
    return null;
  }
}

// Total wall-clock budget for the confirmation-status poll: mentat's own
// pendingOwnerConfirmations window (15 minutes) plus its 5-minute
// post-resolution grace window (mentat#356).
const CONFIRMATION_POLL_INTERVAL_MS = 10 * 1000;
const CONFIRMATION_POLL_BUDGET_MS = 20 * 60 * 1000;
// The wizard must tell the operator that inviting the hosted bot
// (Sahir Venn) to their own Discord server is a separate, required, external
// step. "Connect to hosted bot" below only verifies guild ownership and
// registers with mentat, it can never add the bot to a guild itself
// (Discord's OAuth `bot` scope consent is the only mechanism that does
// that, and it's a completely different flow from the `identify guilds`
// scope this component's own OAuth round trip uses). This is the exact same
// invite link mentat-link's own marketing/docs site already uses: same
// client ID, same scope, same fixed permissions=128, so an operator who
// already knows to visit mentat-link doesn't get a different link/flow than
// one who never leaves the console.
//
// The invite link is built from the fetched settings state's own
// autoInviteDiscordClientId rather than a hardcoded string: the backend's
// client_id (config.autoInviteDiscordClientId, what the auto-invite flow's
// OAuth screen actually authorizes against) is env-overridable, and a
// self-hoster who overrides it would otherwise have this Advanced (manual
// registration) flow's button silently keep inviting Sahir Venn regardless,
// a confusing mismatch between the two flows' bots. There is no built-in
// default: until that fetch resolves, or while the hosted bot service is not
// configured on the console, the button has nothing to open.
function buildMentatBotInviteUrl(clientId: string): string {
  return `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(clientId)}&scope=bot%20applications.commands&permissions=128`;
}

const DISCORD_POPUP_WIDTH = 500;
const DISCORD_POPUP_HEIGHT = 800;

// With no left/top given, browsers place a new popup wherever they see fit
// (often flush to a screen corner, not relative to the browser window the
// operator is actually looking at), so this centers it within the CURRENT
// browser window instead (screenX/screenY + outerWidth/outerHeight, not the
// whole monitor, so it lands where the operator's eyes already are on a
// multi-monitor setup too). Shared by both window.open() call sites below
// rather than duplicated.
function centeredPopupFeatures(width: number, height: number): string {
  const left = window.screenX + Math.max(0, (window.outerWidth - width) / 2);
  const top = window.screenY + Math.max(0, (window.outerHeight - height) / 2);
  return `width=${width},height=${height},left=${Math.round(left)},top=${Math.round(top)}`;
}

// openBotInviteWindow: a popup, not a full-page navigation, so the
// operator never loses their place in this wizard. Discord's own
// bot-invite consent flow needs no redirect_uri at all. approving (or
// cancelling) lands on Discord's own confirmation page inside the popup,
// which the operator closes themselves. The popup is opened with noopener,
// so the pages in it cannot reach back into this tab. That also leaves no
// handle to watch, so the wizard notices the operator is back when this
// window next receives focus.
function openBotInviteWindow(clientId: string, onReturn: () => void) {
  window.addEventListener("focus", onReturn, { once: true });
  window.open(buildMentatBotInviteUrl(clientId), "_blank", `${centeredPopupFeatures(DISCORD_POPUP_WIDTH, DISCORD_POPUP_HEIGHT)},noopener`);
}

// The channel autoInviteCompletePage() (console/api's autoInvite.js) posts
// the outcome of a connection attempt on.
const AUTO_INVITE_CHANNEL = "hosted-bot-auto-invite";

// How long a closed Discord window may still be followed by an outcome before
// the attempt is treated as abandoned.
const POPUP_CLOSED_GRACE_MS = 1500;

type EndedAttempt = "denied" | "owner_changed" | "timed_out" | "failed" | "expired" | "gave_up" | "abandoned";
// What the console did when the attempt ended, as the console reported it:
// "replaced" (the shared token was replaced), "reset" (there was no shared token to
// replace), "unverified" (the hosted service could not be asked, so nothing was changed
// yet) and "unreported" (the console could not be told).
type EndedNextStep = "replaced" | "reset" | "unverified" | "unreported";
type EndedAttemptState = { reason: EndedAttempt; next: EndedNextStep };
// One literal string per case, so that each is a translatable phrase of its own and is
// shown as its own piece of text.
function endedAttemptReasonText(reason: EndedAttempt): string {
  switch (reason) {
    case "denied": return "The server owner denied the request on Discord.";
    case "owner_changed": return "This server's ownership changed on Discord since the request was sent.";
    case "timed_out": return "The server owner didn't respond in time.";
    case "failed": return "The hosted bot service could not finish the connection.";
    case "expired": return "The connection request expired.";
    case "gave_up": return "Didn't hear back in time.";
    default: return "The Discord window was closed before the connection finished.";
  }
}
// The next step is named, and so is what an ended attempt can leave behind: the
// hosted bot service adds the bot to the server before it connects it.
function endedAttemptNextStepText(next: EndedNextStep): string {
  switch (next) {
    case "replaced": return "The bot token that was shared was replaced and this setup was reset. The bot may already be in your Discord server: remove it there under Server Settings, Integrations if you don't want it. Select Connect Bot to try again.";
    case "reset": return "This setup was reset; there was no shared bot token to replace. The bot may already be in your Discord server: remove it there under Server Settings, Integrations if you don't want it. Select Connect Bot to try again.";
    case "unverified": return "The hosted bot service could not be reached, or gave no usable answer, to check whether the connection finished, so nothing was changed. This console ends the attempt by itself if no connection is confirmed. Select Connect Bot to try again.";
    default: return "This console could not be told that the attempt ended. It ends the attempt by itself within 41 minutes of when it started, or at once if the Console restarts. If it cannot save the change then, it tries again every minute until it can. The bot may already be in your Discord server: remove it there under Server Settings, Integrations if you don't want it. Select Connect Bot to try again.";
  }
}

// "checking" and "failed" are this page's own: no answer yet, and no answer from
// this console.
type RegistrationRead = HostedRegistration | { state: "checking" | "failed"; checkedAt?: undefined; reason?: undefined };

// Why the service did not confirm. One literal per case, as above.
function refusedReasonText(reason: string | undefined): string {
  switch (reason) {
    case "unauthorized": return "The hosted bot service does not accept this console's signature. Check that the clock of the machine this console runs on is right. If it is, another console may have registered this server since. Connecting again takes the server over for this console.";
    case "server_check_failed": return "The hosted bot service is working but could not check this server. Try again later. If this continues, connect this server again.";
    case "console_mismatch": return "The hosted bot service has this server registered with another console address.";
    case "rate_limited": return "The hosted bot service is receiving too many requests. Try again in a minute.";
    case "unavailable": return "The hosted bot service cannot handle this request right now.";
    case "proxy_refused": return "The proxy in front of the hosted bot service refused the request.";
    case "invalid_request":
    case "conflict": return "The hosted bot service refused the request.";
    case "changed": return "The connection changed while it was being checked.";
    default: return "The hosted bot service sent an answer this console does not understand.";
  }
}
// The refusals that connecting the server again can end.
const RECONNECT_REASONS = new Set(["unauthorized", "server_check_failed", "console_mismatch"]);

// What the last read says, below the line that names the connected server.
// Regenerate Token is only on the page of an enabled bot, not in the setup wizard.
function HostedRegistrationStatus({ read, inWizard, onRetry }: { read: RegistrationRead; inWizard: boolean; onRetry: () => void }) {
  const statusRef = useRef<HTMLDivElement | null>(null);
  if (read.state === "off" || read.state === "not_connected") return null;
  const time = read.checkedAt ? formatAbsoluteDateTime(read.checkedAt) : "";
  const again = inWizard
    ? <span>Finish this setup first. To connect this server again after that, select Regenerate Token, then Connect Bot.</span>
    : <span>To connect this server again, select Regenerate Token, then Connect Bot.</span>;
  // The button goes away while the service is asked, so the focus moves to the status.
  const retry = <button type="button" onClick={() => { statusRef.current?.focus({ preventScroll: true }); onRetry(); }}>Retry</button>;
  const body = () => {
    switch (read.state) {
      case "checking": return <p>Checking with the hosted bot service...</p>;
      case "confirmed": return <p><span>Checked:</span> {time}. <span>This does not show that the bot can reach this console.</span></p>;
      case "suspended": return <><p><span>The hosted bot service says that the bot was removed from this Discord server.</span> {again}</p>{retry}</>;
      case "unregistered": return <><p><span>The hosted bot service no longer has this server registered with this console.</span> {again}</p>{retry}</>;
      case "register_again": return <p><span>This console has no usable key for this connection. Either it was made before this console could ask for confirmation, or the bot token has changed since, or the key was lost.</span> {again}</p>;
      case "older_service": return <p>The hosted bot service does not support confirmation yet. This console shows only what is active here.</p>;
      case "unreachable": return <><p><span>The hosted bot service could not be reached to confirm this.</span> <span>Last tried:</span> {time}</p>{retry}</>;
      case "failed": return <><p>This console could not check with the hosted bot service.</p>{retry}</>;
      default: return <><p><span>{refusedReasonText(read.reason)}</span> {RECONNECT_REASONS.has(read.reason || "") && <>{again} </>}<span>Nothing was changed on this console.</span></p>{retry}</>;
    }
  };
  return <div className="settings-hosted-status muted" role="status" tabIndex={-1} ref={statusRef}>{body()}</div>;
}

// Why the service does not have the saved roles. The rest are the refusals above.
function rolesNotTakenText(reason: string | undefined): string {
  switch (reason) {
    case "everyone_role": return "The ID of the Discord server itself stands for everyone in it, so it cannot be a Moderator or Admin role. Remove it, then select Save Roles.";
    case "invalid_role_id": return "One of the role IDs is not valid. A Discord role ID has 17 to 20 digits. Correct it, then select Save Roles.";
    case "too_many_roles": return "One access level has more than 250 roles. Remove some, then select Save Roles.";
    case "hash_mismatch": return "The hosted bot service answered that it holds other roles.";
    case "internal": return "This console could not send the roles.";
    case "timeout":
    case "unreachable":
    case "service_error": return "The hosted bot service could not be reached.";
    default: return refusedReasonText(reason);
  }
}
// Sending the same roles again would end the same way.
const FIX_ROLES_REASONS = new Set(["everyone_role", "invalid_role_id", "too_many_roles"]);
// With these it is certain that the service holds other roles.
const NOT_TAKEN_REASONS = new Set([...FIX_ROLES_REASONS, "hash_mismatch"]);

// Whether the hosted bot service has the roles saved on this console.
function HostedRoleSyncStatus({ sync, sending, disabled, onSend }: { sync: HostedRoleSync; sending: boolean; disabled: boolean; onSend: () => void }) {
  const statusRef = useRef<HTMLDivElement | null>(null);
  // As with Retry above: the button goes away, so the focus moves to the status.
  const send = <PermissionGate action="updates:apply"><button type="button" disabled={disabled} onClick={() => { statusRef.current?.focus({ preventScroll: true }); onSend(); }}>Send Roles Again</button></PermissionGate>;
  const body = () => {
    if (sending || (sync.state === "pending" && sync.reason === "sending")) return <p>The roles are being sent to the hosted bot service.</p>;
    switch (sync.state) {
      case "synced": return <p><span>The hosted bot service holds the same Player, Moderator and Admin roles as this console.</span>
        {sync.noRoles && <> <span>No roles are set, so the bot may refuse everyone.</span></>}
        {sync.unknownRoles ? <> <span>When they were sent, the bot did not find every one of these roles in the Discord server. Check the role IDs.</span></> : null}
        {sync.rolesNotChecked && <> <span>When they were sent, the bot could not see the Discord server's roles, so the role IDs were not checked.</span></>}</p>;
      case "pending": return <p><strong>Not confirmed yet.</strong> <span>A request with roles got no answer from the hosted bot service and may still take effect. This console checks again by itself in a few minutes.</span></p>;
      // Sending would remove every role there, and nobody asked for that.
      case "differs": return sync.noRoles ? <p>The hosted bot service holds other roles than this console. The bot uses the ones the service holds. No roles are set on this console. Set them, then select Save Roles.</p> : <><p>The hosted bot service holds other roles than this console. The bot uses the ones the service holds.</p>{send}</>;
      case "conflict": return <p>The hosted bot service does not have the roles saved on this console: the same role has more than one access level. Give each role one level, then select Save Roles.</p>;
      case "failed": return <><p>{NOT_TAKEN_REASONS.has(sync.reason || "") ? <span>The hosted bot service does not have the roles saved on this console.</span> : <span>The hosted bot service did not confirm that it took the roles saved on this console, so it may hold other ones.</span>} <span>{rolesNotTakenText(sync.reason)}</span>
        {RECONNECT_REASONS.has(sync.reason || "") && <> <span>To connect this server again, select Regenerate Token, then Connect Bot.</span></>}</p>{!FIX_ROLES_REASONS.has(sync.reason || "") && send}</>;
      case "older_service": return <p>The hosted bot service cannot take roles from this console. Set the bot's roles on that service's own setup page.</p>;
      case "register_again": return <p>The roles cannot be sent, because this console has no usable key for this connection.</p>;
      default: return <p>This console could not check which roles the hosted bot service holds.</p>;
    }
  };
  return <div className="settings-hosted-roles muted" role="status" tabIndex={-1} ref={statusRef}>{body()}</div>;
}

// Why a removal is not confirmed. The rest are the refusals above.
function removalReasonText(reason: string | undefined): string {
  switch (reason) {
    case "timeout":
    case "unreachable":
    case "service_error": return "The hosted bot service could not be reached.";
    case "not_verified": return "The hosted bot service answered, but this console could not check that the server is gone there.";
    case "still_registered": return "The hosted bot service answered, but it still has this server registered.";
    case "unregister_in_progress": return "The hosted bot service is still working on it.";
    case "not_configured": return "This console has no address of the hosted bot service to ask.";
    case "unsupported": return "The hosted bot service does not support this yet.";
    case "not_all_removed": return "The hosted bot service could not remove everything it holds for this console.";
    case "unauthorized": return "The hosted bot service does not accept this console's signature. Check that the clock of the machine this console runs on is right. If it is, another console may have registered this server since.";
    case "not_saved": return "This console could not save the request, so it does not try again.";
    default: return refusedReasonText(reason);
  }
}

// One server that this console has left. Only "removed" was confirmed by the service.
function HostedRemovalStatus({ removal, connected, disabled, onRetry, onForget }: { removal: HostedRemoval; connected: boolean; disabled: boolean; onRetry: () => void; onForget: () => void }) {
  const statusRef = useRef<HTMLDivElement | null>(null);
  // As with Retry above: the button goes away, so the focus moves to the status.
  const button = (label: string, act: () => void) => <PermissionGate action="settings:discord-bot-disable"><button type="button" disabled={disabled} onClick={() => { statusRef.current?.focus({ preventScroll: true }); act(); }}>{label}</button></PermissionGate>;
  const byHand = <span>To make sure that the bot is gone, open Server Settings in Discord, then Integrations, and remove the bot there.</span>;
  const until = removal.until ? <><span>This console tries again by itself until</span> {formatAbsoluteDateTime(removal.until)}.</> : null;
  const body = () => {
    switch (removal.state) {
      case "removed": return <p><span>The hosted bot service confirms that this server was removed.</span> {
        removal.bot === "left" ? <span>The bot left the Discord server.</span>
          : removal.bot === "already_absent" ? <span>The bot was not in the Discord server any more.</span>
            : removal.bot === "kept" ? <><span>The bot is still in the Discord server.</span> {byHand}</>
              : <><span>The bot could not leave the Discord server.</span> {byHand}</>}</p>;
      case "pending": return <p><strong>Not confirmed yet.</strong> <span>{removalReasonText(removal.reason)}</span> {until} {byHand}</p>;
      case "failed": return <p><strong>The hosted bot service did not remove this server.</strong> <span>{removalReasonText(removal.reason)}</span> {until} {byHand}</p>;
      case "local_only": return <p><span>This server was removed on this console only. The hosted bot service may still have it registered.</span> {byHand}</p>;
      case "expired": return <p><span>The hosted bot service never confirmed that this server was removed. This console has stopped trying.</span> {byHand}</p>;
      case "not_asked": return <p><span>This console has no key for this connection, so it could not ask the hosted bot service to remove this server.</span> {byHand}</p>;
      case "unknown": return <p><span>The hosted bot service could not say what became of this attempt, so this console does not know whether the owner of a Discord server confirmed it. The hosted bot service may have that server registered.</span> {connected ? <span>If the bot is in another Discord server than the connected one, remove it there: open Server Settings in Discord, then Integrations. Do not remove it from the server that is connected now.</span> : byHand}</p>;
      default: return <p><span>The hosted bot service sent an answer this console does not understand.</span> {byHand}</p>;
    }
  };
  const open = Boolean(removal.nextTryAt);
  return <div className="settings-hosted-removal muted" role="status" tabIndex={-1} ref={statusRef}>
    <p><strong>{removal.guildName || <span>An earlier connection attempt</span>}</strong></p>
    {body()}
    {removal.unfinished ? <p>This console has not finished its own part, so the bot may still have access. It tries again by itself.</p> : removal.trigger === "other_server" ? <p>This console refuses requests from this Discord server.</p> : removal.trigger === "attempt" && connected ? null : <p>The bot can no longer use this console with the old token.</p>}
    <div className="action-row">
      {(open || removal.unfinished) && button("Try Again", onRetry)}
      {!removal.unfinished && (open ? button("Stop Trying", onForget) : button("Dismiss", onForget))}
    </div>
  </div>;
}

type Choice = "hosted" | "self-hosted" | null;
type Phase = "loading" | "disabled" | "enabled" | "failed";
// The first-time setup wizard's own step, independent of Phase above.
// Only meaningful while phase === "disabled". Once genuinely enabled,
// the operator is in the ongoing-management view (existing Save Role
// IDs / Regenerate Token / hosted-connect UI below), not the wizard.
// The wizard sequences those concerns instead of showing everything at
// once: a single flat form would ask for Role IDs before any bot was even
// configured, with no guidance on what either choice means until well
// after clicking Enable.
type WizardStep = 1 | 2 | 3;

// Small localStorage read/write pair (typeof-window guard, try/catch
// around localStorage access) for a plain string value.
function loadPersistedChoice(): Choice {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(CHOICE_KEY);
    return raw === "hosted" || raw === "self-hosted" ? raw : null;
  } catch {
    return null;
  }
}

function persistChoice(value: Choice) {
  if (typeof window === "undefined") return;
  try {
    if (value) window.localStorage.setItem(CHOICE_KEY, value);
    else window.localStorage.removeItem(CHOICE_KEY);
  } catch {
    // The visible page state still works if localStorage is unavailable.
  }
}

function DiscordBotSectionContent() {
  const [setupDraft] = useState(() => {
    try {
      const draft = JSON.parse(window.localStorage.getItem("dune-console:bot-setup-draft") || "null");
      if (!draft || ![1, 2, 3].includes(draft.step) || ![null, "hosted", "self-hosted"].includes(draft.choice)) return null;
      if (![draft.player, draft.moderator, draft.admin].every(value => typeof value === "string" && value.length < 4096 && /^[\d,\s]*$/.test(value))) return null;
      return draft as { step: WizardStep; choice: Choice; player: string; moderator: string; admin: string };
    }
    catch { return null; }
  });
  const [state, setState] = useState<DiscordBotSettingsState | null>(null);
  // enable/role-ids/disable do not queue a container-recreate task: they
  // apply immediately, so there is no in-flight task to seed/resume across a
  // reload. phase only needs "loading" as its initial value; refresh()
  // (below) sets it to "enabled"/"disabled" once the real state is known.
  const [phase, setPhase] = useState<Phase>("loading");
  // Seeded synchronously from localStorage. Otherwise the hosted/self-hosted
  // token-destination instructions (gated on `choice`) would vanish on every
  // visit after the very first Enable, since the backend's getState() never
  // returns this.
  const [choice, setChoice] = useState<Choice>(() => loadPersistedChoice());
  // The wizard never auto-skips to step 2 because a choice was persisted
  // from an earlier visit: that would be confusing, since the operator
  // would never see step 1 and would have no idea which choice, or why, had
  // already been made for them. choice/role-ID VALUES are still preserved
  // across a reload (see loadPersistedChoice() above and preserveInputs in
  // refresh() below); the wizard's on-screen step position is restored only
  // from the in-progress setup draft above.
  const [wizardStep, setWizardStep] = useState<WizardStep>(() => setupDraft && [1, 2, 3].includes(setupDraft.step) ? setupDraft.step : 1);
  const [playerRoleIds, setPlayerRoleIds] = useState("");
  const [moderatorRoleIds, setModeratorRoleIds] = useState("");
  const [adminRoleIds, setAdminRoleIds] = useState("");
  useEffect(() => {
    try {
      if (phase === "enabled") { window.localStorage.removeItem("dune-console:bot-setup-draft"); return; }
      if (phase !== "disabled") return;
      const safe = (value: string) => /^[\d,\s]*$/.test(value) && value.length < 4096 ? value : "";
      window.localStorage.setItem("dune-console:bot-setup-draft", JSON.stringify({ step: wizardStep, choice, player: safe(playerRoleIds), moderator: safe(moderatorRoleIds), admin: safe(adminRoleIds) }));
    } catch { /* The current form still works if browser storage is unavailable. */ }
  }, [phase, wizardStep, choice, playerRoleIds, moderatorRoleIds, adminRoleIds]);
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
  // Set when the server reports that it replaced the token the hosted bot
  // service had been given, so the operator knows why their bot needs a new one.
  const [sharedTokenReplaced, setSharedTokenReplaced] = useState(false);
  // Shared "any action in flight" guard --
  // Enable/Save Roles/Regenerate Token never render at the same time as
  // each other except Save Roles and Regenerate Token, which is fine to
  // share since both mutate the same adapter config and shouldn't overlap
  // anyway.
  const [submitting, setSubmitting] = useState(false);
  // Seeded once, synchronously, from sessionStorage. The OAuth callback
  // redirect back to this page is expected to have stashed the operator's
  // owned-guild list there before this component mounts (see
  // hostedBotOAuth.js's hostedBotOAuthReturnPage(), and
  // discordHostedBotApi.readOwnedGuilds(); sessionStorage is used because a
  // plain `window` property never survives the callback page's own
  // full-document `window.location.replace("/")` navigation into this SPA's
  // brand-new window, while sessionStorage is scoped to the origin, not to
  // a `window` instance).
  // readOwnedGuilds() deletes the sessionStorage key as it reads it, which
  // makes the useState initializer below impure. React.StrictMode
  // (main.tsx) deliberately double-invokes an impure lazy-initializer
  // function to surface exactly this hazard: a naive
  // `useState(() => discordHostedBotApi.readOwnedGuilds())` genuinely calls
  // the reader TWICE per mount under StrictMode. In the installed React 19
  // build the DOM still happened to render the real guild list either way
  // (which call's result React keeps is an unspecified implementation
  // detail this component must not rely on), but the destructive
  // read/delete itself would fire twice, which is the real defect: a
  // second, silent, no-op read of a resource that's supposed to be consumed
  // exactly once. Cache the outcome of the *first* call in a
  // ref (created once; empirically confirmed to keep its mutated value
  // across both StrictMode invocations of this fiber's render) so the
  // underlying read only ever happens once, and every invocation of the
  // initializer. however many times React makes it. returns the same,
  // cached value. Same hazard class BaseWaterTab.tsx/BaseInventoryTab.tsx
  // guard against for their load effects (a ref-guard against StrictMode's
  // double-invoke), adapted here for a lazy initializer rather than an
  // effect. Covered by the "reads owned guilds exactly once under a
  // StrictMode double-invoke" test below, which asserts the call count
  // directly rather than relying on the DOM output that happens to look
  // correct either way.
  const ownedGuildsFromStorageRef = useRef<OwnedDiscordGuild[] | null | undefined>(undefined);
  const [ownedGuilds, setOwnedGuilds] = useState<OwnedDiscordGuild[] | null>(() => {
    if (ownedGuildsFromStorageRef.current === undefined) {
      const fromStorage = discordHostedBotApi.readOwnedGuilds();
      ownedGuildsFromStorageRef.current = fromStorage.length > 0 ? fromStorage : null;
    }
    return ownedGuildsFromStorageRef.current;
  });
  const [pickedGuild, setPickedGuild] = useState<OwnedDiscordGuild | null>(null);
  const [connectedGuildName, setConnectedGuildName] = useState<string | null>(null);
  // What the hosted bot service said about the connection, asked while this page
  // is open and never kept. An answer counts only for the connection it was asked
  // about (`about`). registrationRound goes up when the same server is connected
  // again and on Retry.
  const [registrationAnswer, setRegistrationAnswer] = useState<{ about: string; read: RegistrationRead } | null>(null);
  const [registrationRound, setRegistrationRound] = useState(0);
  const askRegistrationAgain = () => setRegistrationRound((round) => round + 1);
  // Asks again without taking away what is shown meanwhile.
  const [rolesRound, setRolesRound] = useState(0);
  // The newest that is known about the roles at the service: from a read, or from
  // Save Roles or Send Roles Again. rolesAsked goes up when one of those starts and
  // ends, so that a read which began earlier does not replace their answer.
  const [roleView, setRoleView] = useState<{ server: string; sync: HostedRoleSync } | null>(null);
  const [sendingRoles, setSendingRoles] = useState(false);
  const rolesAsked = useRef(0);
  const connectedAgain = () => { rolesAsked.current += 1; setRoleView(null); askRegistrationAgain(); };
  const registrationAbout = choice === "hosted" && connectedGuildName && state?.hostedControlConfigured
    ? JSON.stringify([state.hostedBotConnectedGuildId, connectedGuildName, registrationRound]) : "";
  useEffect(() => {
    if (!registrationAbout) { setRegistrationAnswer(null); setRoleView(null); return undefined; }
    let stale = false;
    const asked = rolesAsked.current;
    const show = (read: RegistrationRead) => {
      if (stale) return;
      setRegistrationAnswer({ about: registrationAbout, read });
      if (read.state === "failed" || asked !== rolesAsked.current) return;
      const sync = (read as HostedRegistration).roleSync;
      setRoleView((shown) => {
        // "Holds other roles" is what a failed save leads to; its reason says more.
        // Not for a reason that the console checks itself: it would have said so again.
        if (sync?.state === "differs" && shown?.server === connectedGuildName && shown.sync.state === "failed" && !FIX_ROLES_REASONS.has(shown.sync.reason || "")) return shown;
        return sync ? { server: connectedGuildName || "", sync } : null;
      });
    };
    discordHostedBotApi.readRegistration().then(show, () => show({ state: "failed" }));
    return () => { stale = true; };
  }, [registrationAbout, rolesRound]);
  const registrationRead: RegistrationRead | null = !registrationAbout ? null
    : registrationAnswer?.about === registrationAbout ? registrationAnswer.read : { state: "checking" };
  const registrationConfirmed = registrationRead?.state === "confirmed";
  const roleSync = registrationAbout && roleView?.server === connectedGuildName ? roleView.sync : null;
  // Around a request that sends the roles. When this console did not answer, the
  // roles may have been sent or not, so it is asked.
  async function whileSendingRoles<T extends { roleSync?: HostedRoleSync }>(request: () => Promise<T>): Promise<T> {
    rolesAsked.current += 1;
    setSendingRoles(true);
    try {
      const answer = await request();
      setRoleView(answer.roleSync ? { server: connectedGuildName || "", sync: answer.roleSync } : null);
      return answer;
    } catch (err) {
      setRolesRound((round) => round + 1);
      throw err;
    } finally {
      rolesAsked.current += 1;
      setSendingRoles(false);
    }
  }
  // The console checks by itself; this page then asks how that went.
  const recheckInSeconds = roleSync?.recheckInSeconds ?? 0;
  useEffect(() => {
    if (!recheckInSeconds) return undefined;
    const timer = window.setTimeout(() => setRolesRound((round) => round + 1), (recheckInSeconds + 5) * 1000);
    return () => window.clearTimeout(timer);
  }, [registrationAbout, registrationAnswer, roleSync, recheckInSeconds]);
  // The manual registration flow's own invite-acknowledgement checkbox
  // below is gated on connectedGuildName alone, on the assumption (stated
  // in that checkbox's own comment) that only the manual flow's
  // handleRegisterGuild() ever sets it. The auto-invite poll effect's
  // confirmed branch also sets connectedGuildName (so the "already
  // connected" banner above renders correctly even while "Advanced" stays
  // open and wizardStep never advances). Without this flag that would break
  // the checkbox's own invariant, showing the manual flow's "confirm you've
  // invited the bot" checkbox/copy for a connection that was never a manual
  // invite.
  const [connectedViaAutoInvite, setConnectedViaAutoInvite] = useState(false);
  // Set once the operator returns from the "Add to Discord" popup (see
  // openBotInviteWindow above). purely a UI acknowledgement so the operator gets some
  // feedback that they're back, since there's no reliable cross-origin
  // way to confirm the invite actually succeeded from here.
  const [botInviteWindowClosed, setBotInviteWindowClosed] = useState(false);
  // "Add to Discord" (invites the bot) and "Authorize" (verifies guild
  // ownership + registers) are fully independent. An operator can skip the
  // invite entirely, still successfully register a guild, and finish the
  // whole wizard with a registered-but-never-invited, non-functional bot
  // integration, with nothing anywhere telling them. This can't be
  // verified for real from here (no reliable cross-origin signal that the
  // invite popup actually completed, see openBotInviteWindow's own
  // comment). An explicit acknowledgement is the honest, lightweight
  // mitigation: it doesn't guarantee correctness, but it forces the
  // operator to consciously confirm the step rather than silently skip
  // past it.
  const [botInviteAcknowledged, setBotInviteAcknowledged] = useState(false);
  // "Authorize" needs its own, independent Discord Application, deliberately
  // separate from Settings -> Discord OAuth's console-sign-in credentials
  // (OAuth sign-in and the bot are independent capabilities).
  // oauthClientId/oauthRedirectUri are pre-filled from refresh()'s fetched
  // state (non-secret, safe to show back); oauthSecret is always blank
  // because the server never returns it.
  const [oauthClientId, setOAuthClientId] = useState("");
  const [oauthRedirectUri, setOAuthRedirectUri] = useState("");
  const [oauthSecret, setOAuthSecret] = useState("");
  const [oauthConfigured, setOAuthConfigured] = useState(false);
  const [oauthSaving, setOAuthSaving] = useState(false);
  const [oauthSaveResult, setOAuthSaveResult] = useState("");
  // The fully-automated auto-invite flow, shipped ALONGSIDE
  // renderHostedBotConnection() below (the manual registration flow with its
  // own independent Discord Application).
  //
  // "idle": nothing started yet, or the operator abandoned a popup mid-flow
  //   (normal abandonment is "no error, not a dead end", so this state is
  //   also what an abandoned attempt resets back to, not "failed").
  // "awaiting-popup": popup open, no outcome yet.
  // "waiting-for-owner": the popup reported ok:true and self-closed. This
  //   means "staged, verified owner notified," NOT "connected" (mentat's
  //   own signedRedirect fires at staging time, not at Confirm time; see
  //   mentat/src/setupServer.js). The confirmation-status poll below is
  //   what learns whether/when the owner actually confirms.
  // "failed": the popup reported ok:false, with a reason code to explain.
  //
  // Seeded from the persisted confirmation-status poll: without this,
  // autoInviteStatus always starts "idle" on a fresh mount regardless of a
  // still-valid, in-progress poll in localStorage, so a reload or accordion
  // collapse/reopen would never resume polling at all.
  const [autoInviteStatus, setAutoInviteStatus] = useState<"idle" | "awaiting-popup" | "waiting-for-owner" | "failed">(() => {
    const persisted = loadConfirmationPoll();
    return persisted && persisted.deadline > Date.now() ? "waiting-for-owner" : "idle";
  });
  const [autoInviteReclaimed, setAutoInviteReclaimed] = useState(false);
  const [autoInviteFailureReason, setAutoInviteFailureReason] = useState("");
  const [autoInvitePopupBlockedUrl, setAutoInvitePopupBlockedUrl] = useState<string | null>(null);
  const autoInvitePopupRef = useRef<Window | null>(null);
  // The confirmation-status poll auto-advances the wizard on success. This
  // ref lets that logic check whether the operator has the "Manual
  // Connection" disclosure open before yanking them to step 2 out from
  // under it.
  const advancedDetailsRef = useRef<HTMLDetailsElement | null>(null);
  // The confirmation-status poll's own elapsed-time-aware wait copy. Ticks
  // once per poll interval while a poll is active.
  const [confirmationPollElapsedMs, setConfirmationPollElapsedMs] = useState(0);
  // Why the last connection attempt ended without a connection, and what to do
  // next. Shown on the wizard's first step, where an ended attempt sends the
  // operator back (see endAttempt() below).
  const [attemptEnded, setAttemptEnded] = useState<EndedAttemptState | null>(null);
  // Set after a hosted bot is disabled without a server to remove: the bot may still be
  // in a Discord server.
  const [hostedDisabledNotice, setHostedDisabledNotice] = useState(false);
  // While a change waits for the hosted bot service.
  const [endingConnection, setEndingConnection] = useState(false);
  // The saved settings could not be read at first, and have been read since.
  const [settingsReread, setSettingsReread] = useState(false);
  const settingsReadRef = useRef<HTMLDivElement | null>(null);
  // A removal that the console could not put on file: the settings do not list it.
  const [unsavedRemoval, setUnsavedRemoval] = useState<HostedRemoval | null>(null);
  // A real backend request can still be outstanding on mentat's side even
  // after the operator clicks "Start over" (which only resets the VISIBLE
  // autoInviteStatus back to "idle" client-side; there is no cancel
  // endpoint to actually tell mentat to discard the staged
  // pendingOwnerConfirmation). Gating the guard below purely on
  // autoInviteStatus would let "Start Again" silently re-arm Regenerate
  // Token/Disable/Save Roles while mentat could still complete registration
  // later using a now-stale adapter token -- the exact desync this guard
  // exists to prevent. autoInviteBlockUntil is a separate timestamp, set
  // only when a request is genuinely staged (never cleared by "Start
  // Again"), that self-expires after mentat's own pendingOwnerConfirmations
  // TTL (15 minutes). Past that point mentat has itself discarded the
  // pending record on timeout, so continuing to block is no longer
  // protecting anything real.
  const AUTO_INVITE_BLOCK_MS = 15 * 60 * 1000;
  // Seeded from the same persisted poll as autoInviteStatus above. Without
  // this, a remount that resumes "waiting-for-owner" would leave Regenerate
  // Token/Disable/Save Roles briefly unguarded until the first poll tick (up
  // to CONFIRMATION_POLL_INTERVAL_MS later) re-derives the real deadline.
  const [autoInviteBlockUntil, setAutoInviteBlockUntil] = useState<number | null>(() => {
    const persisted = loadConfirmationPoll();
    return persisted && persisted.deadline > Date.now() ? persisted.deadline : null;
  });
  useEffect(() => {
    if (autoInviteBlockUntil === null) return undefined;
    const remaining = autoInviteBlockUntil - Date.now();
    if (remaining <= 0) { setAutoInviteBlockUntil(null); return undefined; }
    const timer = window.setTimeout(() => setAutoInviteBlockUntil(null), remaining);
    return () => window.clearTimeout(timer);
  }, [autoInviteBlockUntil]);
  // True while a request is genuinely in flight: either the popup is open,
  // or mentat has staged the registration and is waiting on the owner's
  // Discord confirmation. The adapter token this component just sent to
  // mentat as part of that request must not be invalidated (by Regenerate
  // Token or Disable) while it's still relying on that exact token/liveness.
  // mentat's own pending records hold a COPY of the token captured at
  // staging time, so regenerating it afterward silently desyncs mentat's
  // copy from Core's real, live value. Also applied to the Advanced
  // (manual registration) flow's own Connect/Register buttons below:
  // running both flows concurrently for the same guild is never a safe
  // combination.
  const autoInvitePending = autoInviteStatus === "awaiting-popup" || autoInviteBlockUntil !== null;

  // Listens for the outcome autoInviteCompletePage() (autoInvite.js, Core's
  // /auto-invite/complete route) broadcasts. Only pages of this console's own
  // origin can join the channel, and no link back from the popup is needed.
  useEffect(() => {
    if (typeof BroadcastChannel !== "function") return undefined;
    const channel = new BroadcastChannel(AUTO_INVITE_CHANNEL);
    channel.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; result?: { ok?: boolean; guildName?: string; reason?: string; reclaimed?: boolean; confirmationId?: string } } | null;
      if (!data || data.type !== "hosted-bot-auto-invite-complete" || !data.result) return;
      setAutoInvitePopupBlockedUrl(null);
      if (data.result.ok) {
        setAutoInviteStatus("waiting-for-owner");
        setAutoInviteReclaimed(Boolean(data.result.reclaimed));
        setAutoInviteBlockUntil(Date.now() + AUTO_INVITE_BLOCK_MS);
        setAttemptEnded(null);
        setConfirmationPollElapsedMs(0);
        // confirmationId arrives here in the popup's own broadcast. The
        // popup itself is gone ~1.2s after loading, so this is the only
        // place the console can ever pick it up. Without it, there is
        // nothing to poll with.
        // Always clear any STALE prior poll entry first, unconditionally.
        // Without this, a genuine new attempt whose payload is somehow
        // missing confirmationId (version skew between Core and
        // mentat-link) would silently resume polling an OLD, unrelated
        // confirmationId left over from an earlier attempt, instead of
        // either polling nothing or clearly having nothing to poll with.
        persistConfirmationPoll(null);
        const confirmationId = String(data.result.confirmationId || "");
        if (confirmationId) {
          persistConfirmationPoll({ confirmationId, deadline: Date.now() + CONFIRMATION_POLL_BUDGET_MS });
        }
      } else {
        setAutoInviteStatus("failed");
        setAutoInviteFailureReason(data.result.reason || "");
        // The console has already replaced the token and switched off what the
        // setup had enabled: show that, and start the wizard over.
        void syncAfterEndedAttempt();
      }
    };
    return () => channel.close();
  }, []);

  // Detects the operator closing the popup themselves before any outcome
  // ever arrives (normal abandonment, not a failure) --
  // the channel listener above can't distinguish "still working" from
  // "gave up," so this is the only signal for that case.
  //
  // The hosted service can also fail after the operator has approved on Discord
  // (it shows its own error page in the popup, which is then closed by hand),
  // and the console hears nothing from that either. A closed popup therefore
  // ends the attempt: the grace period lets an outcome that was posted just
  // before the popup closed arrive first, and a status change cancels it.
  useEffect(() => {
    if (autoInviteStatus !== "awaiting-popup") return undefined;
    let graceTimer: number | undefined;
    const timer = window.setInterval(() => {
      if (autoInvitePopupRef.current?.closed) {
        window.clearInterval(timer);
        graceTimer = window.setTimeout(() => { void endAttempt("abandoned", { notifyServer: true }); }, POPUP_CLOSED_GRACE_MS);
      }
    }, 500);
    return () => { window.clearInterval(timer); window.clearTimeout(graceTimer); };
  }, [autoInviteStatus]);

  // The completion-signal poll itself. Without it, "waiting-for-owner"
  // would be a dead end: Core would have no way to learn whether/when the
  // Discord owner confirmed. The poll is built to stay bounded and safe:
  //  - persisted state (confirmationId + deadline) survives reload/unmount,
  //    read fresh on every mount rather than assumed absent.
  //  - `stopped`/`inFlight` guards prevent overlapping ticks if a call
  //    takes longer than the interval.
  //  - bounded to CONFIRMATION_POLL_BUDGET_MS, never polls forever.
  useEffect(() => {
    if (autoInviteStatus !== "waiting-for-owner") return undefined;
    const persisted = loadConfirmationPoll();
    if (!persisted) return undefined; // nothing to poll. e.g. an old session predating this feature
    const { confirmationId, deadline } = persisted;
    let stopped = false;
    let inFlight = false;
    // Deriving startedAt from Date.now() here would reset the elapsed-time
    // display to 0 on every remount (e.g. collapsing/reopening the
    // "Advanced" accordion) -- exactly the reload/remount scenario the
    // persisted poll above is meant to survive. `deadline` is persisted
    // alongside confirmationId (loadConfirmationPoll(), read fresh every
    // mount) and is always set to the real start time plus the fixed
    // CONFIRMATION_POLL_BUDGET_MS, so it can be inverted back to the real
    // start time instead of assuming "now" is when polling began.
    const startedAt = deadline - CONFIRMATION_POLL_BUDGET_MS;
    setConfirmationPollElapsedMs(Date.now() - startedAt);
    const interval = window.setInterval(async () => {
      if (stopped || inFlight) return;
      inFlight = true;
      setConfirmationPollElapsedMs(Date.now() - startedAt);
      try {
        const result = await discordHostedBotApi.pollConfirmationStatus(confirmationId);
        if (stopped) return;
        if (result.status === "confirmed") {
          stopped = true;
          window.clearInterval(interval);
          persistConfirmationPoll(null);
          setAutoInviteBlockUntil(null);
          setConnectedGuildName(result.guildName || "");
          connectedAgain();
          setConnectedViaAutoInvite(true);
          setAttemptEnded(null);
          // Don't yank the operator away from the "Advanced" fallback form
          // if they have it open.
          if (wizardStep === 1 && !advancedDetailsRef.current?.open) {
            setWizardStep(2);
          }
          return;
        }
        if (result.status === "denied" || result.status === "owner_changed" || result.status === "timed_out" || result.status === "failed" || result.status === "expired") {
          // The console has already replaced the token (server.js).
          stopped = true;
          window.clearInterval(interval);
          void endAttempt(result.status, { notifyServer: false });
          return;
        }
        // "pending" or "not_found" (the latter only past mentat's own
        // retention window, indistinguishable from "expired" by design) --
        // keep polling until the budget below is exhausted. Re-derive
        // autoInviteBlockUntil FROM this poll's own real deadline on every
        // still-pending tick, rather than leaving it as an independent,
        // decoupled 15-minute clock. The poll's own budget (up to ~20
        // minutes) is authoritative for as long as polling is genuinely
        // still active, closing the 0-5 minute window where a fixed timer
        // could re-enable Regenerate Token/Disable/Save Role IDs while a
        // confirmation might still resolve.
        setAutoInviteBlockUntil(deadline);
      } catch {
        // Transient network/mentat-link hiccup. keep polling, matching
        // the settings-apply poll's own established convention.
      } finally {
        inFlight = false;
      }
      if (stopped) return;
      if (Date.now() >= deadline) {
        stopped = true;
        window.clearInterval(interval);
        void endAttempt("gave_up", { notifyServer: true });
      }
    }, CONFIRMATION_POLL_INTERVAL_MS);
    return () => { stopped = true; window.clearInterval(interval); };
  }, [autoInviteStatus, wizardStep]);

  // Forgets everything this page holds about one hosted connection attempt, so
  // that the next one starts from "Connect Bot" with Continue locked. Without
  // it a finished attempt's state outlives it: a connection that was confirmed
  // keeps showing "Request sent" and an unlocked Continue after Disable Bot.
  // keepGuard leaves the token-safety guard (autoInviteBlockUntil) as it is:
  // "Start Again" resets this screen, but the request already sent can still
  // complete (see the note under that button).
  function resetHostedAttempt({ keepGuard = false }: { keepGuard?: boolean } = {}) {
    persistConfirmationPoll(null);
    if (!keepGuard) setAutoInviteBlockUntil(null);
    setAutoInviteStatus("idle");
    setAutoInviteReclaimed(false);
    setAutoInviteFailureReason("");
    setAutoInvitePopupBlockedUrl(null);
    autoInvitePopupRef.current = null;
    setConfirmationPollElapsedMs(0);
    setAttemptEnded(null);
    setConnectedViaAutoInvite(false);
  }

  // The page's side of an attempt that ended without a confirmed connection.
  // The console has replaced the shared token and switched off an adapter that
  // only this setup had turned on; this reloads that state and sends the wizard
  // back to its first step, which names what to do next.
  async function syncAfterEndedAttempt() {
    try {
      await refresh({ preserveInputs: true });
    } catch {
      setError(LOAD_ERROR);
    }
    setWizardStep(1);
  }

  // An attempt ended with no connection: denied, expired, failed on the hosted
  // side, not answered in time, or abandoned (the Discord window was closed).
  // notifyServer is for the ends the console cannot see by itself.
  async function endAttempt(outcome: EndedAttempt, { notifyServer }: { notifyServer: boolean }) {
    resetHostedAttempt();
    // An end the console saw itself has already replaced the token; for one only the
    // page saw, what is said depends on what the console answers.
    let next: EndedNextStep = "replaced";
    if (notifyServer) {
      try {
        const result = await discordHostedBotApi.abandonAutoInvite();
        if (result.confirmed) {
          // The owner had confirmed on the hosted side before this page gave up: the console
          // recorded the connection and replaced nothing, so this is not an ended attempt.
          setAttemptEnded(null);
          try { await refresh({ preserveInputs: true }); } catch { setError(LOAD_ERROR); }
          if (!advancedDetailsRef.current?.open) setWizardStep(2);
          return;
        }
        next = result.unverified ? "unverified" : result.tokenReplaced ? "replaced" : "reset";
      } catch {
        // The console ends the attempt by itself once its own time limit is up.
        next = "unreported";
      }
    }
    setAttemptEnded({ reason: outcome, next });
    await syncAfterEndedAttempt();
  }

  function autoInviteFailureMessage(reason: string) {
    switch (reason) {
      case "denied": return "You cancelled on Discord's consent screen. Try again whenever you're ready.";
      case "not_owner": return "Discord says you don't own this server. Only the server owner can connect it.";
      case "expired": return "This connection attempt expired. Try again.";
      case "discord_unreachable": return "Could not reach Discord. Try again in a moment.";
      default: return "Could not connect. Try again, or use the advanced setup below.";
    }
  }

  async function handleStartAutoInvite() {
    if (submitting) return;
    setSubmitting(true);
    setError("");
    setAutoInvitePopupBlockedUrl(null);
    setAttemptEnded(null);
    setHostedDisabledNotice(false);
    // Clear any previous failed-attempt state before a retry. Otherwise a
    // first attempt that failed, followed by a second attempt whose popup
    // gets blocked, would render both the old failure message AND the new
    // popup-blocked message at once, contradicting each other.
    setAutoInviteStatus("idle");
    setAutoInviteFailureReason("");
    // window.open() must be called SYNCHRONOUSLY inside this click handler,
    // before any await. Once a promise is awaited first, the call loses the
    // click's own "transient activation" and browsers treat it as
    // programmatic, not user-initiated (Safari always blocks it this way;
    // Chrome/Firefox once the network round trip exceeds a few seconds).
    // Opening a blank popup now and setting its location once
    // startAutoInvite() resolves preserves activation, unlike opening the
    // popup only after the await.
    const popup = window.open("", "_blank", centeredPopupFeatures(DISCORD_POPUP_WIDTH, DISCORD_POPUP_HEIGHT));
    // The popup leaves for other sites, which must not be able to reach back
    // into this tab. Passing noopener to window.open() would return no handle
    // to navigate, so the link is cut here, before it goes anywhere.
    if (popup) popup.opener = null;
    try {
      const { authorizeUrl } = await discordHostedBotApi.startAutoInvite(window.location.origin);
      if (!popup || popup.closed) {
        // Popup blocked. Same failure mode openBotInviteWindow() already
        // handles for the manual flow; a plain link the operator can click
        // through manually is the fallback here too.
        setAutoInvitePopupBlockedUrl(authorizeUrl);
        return;
      }
      popup.location.href = authorizeUrl;
      autoInvitePopupRef.current = popup;
      setAutoInviteStatus("awaiting-popup");
    } catch (err) {
      popup?.close();
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  function updateChoice(value: Choice) {
    setChoice(value);
    persistChoice(value);
  }

  // The "enabled" management view's own choice toggle (below) must not call
  // plain updateChoice(), which only touches local state/localStorage,
  // never the server. The "Authorize" UI (the auto-invite flow and the
  // Advanced manual-connect disclosure) renders based on that same local
  // `choice` value, appearing immediately on click, well before
  // deploymentChoice is actually persisted server-side (only "Save Roles"
  // does that, via handleUpdateRoleIds). An operator who clicked
  // "Authorize" in that window would hit a real 403 from /oauth/start's
  // server-side deploymentChoice gate (server.js), which reads the real,
  // saved value, not what the button just showed. Mirrors
  // chooseAndAdvance()'s own pattern (used by the wizard's step-1 picker):
  // persist immediately, so the UI is never ahead of what the server will
  // actually accept.
  // The connection that Disable Bot, Regenerate Token and Self Hosted end at the service
  // too. Without an address to ask there, they end it on this console only.
  const endsAtService = Boolean(connectedGuildName && state?.hostedControlConfigured);

  // Around a request that ends a connection.
  async function whileEndingConnection<T extends { removal?: HostedRemoval }>(request: () => Promise<T>): Promise<T> {
    setEndingConnection(endsAtService);
    try {
      const answer = await request();
      setUnsavedRemoval(answer?.removal?.reason === "not_saved" ? answer.removal : null);
      return answer;
    } finally {
      setEndingConnection(false);
    }
  }

  async function changeRemoval(id: string, change: (id: string) => Promise<{ hostedBotRemovals: HostedRemoval[] }>) {
    if (submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const { hostedBotRemovals } = await change(id);
      setState((shown) => (shown ? { ...shown, hostedBotRemovals } : shown));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  // Leaves a connected hosted bot for the operator's own, after asking. Returns whether
  // the switch was made.
  async function switchToSelfHosted(): Promise<boolean> {
    if (submitting) return false;
    setSubmitting(true);
    setError("");
    try {
      const outcome = await new Promise<ConfirmDialogOutcome>((resolve) => {
        setConfirmRequest({
          title: "Switch to Self Hosted",
          message: endsAtService
            ? "This first asks the hosted bot service to remove this console. The bot then leaves your Discord server. This can take up to a minute. After that, the current bot token is replaced, also when the service does not answer. This cannot be undone."
            : "This ends the hosted connection on this console and replaces the current bot token. This cannot be undone.",
          confirmLabel: "Switch",
          cancelLabel: "Cancel",
          danger: true,
          resolve
        });
      });
      setConfirmRequest(null);
      if (outcome !== "confirm") return false;
      const result = await whileEndingConnection(() => discordAdapterSettingsApi.setChoice("self-hosted"));
      updateChoice("self-hosted");
      noteSharedTokenReplaced(result);
      await refresh({ preserveInputs: true });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setSubmitting(false);
    }
  }

  function noteSharedTokenReplaced(result: { tokenReplaced?: boolean } | undefined) {
    if (!result?.tokenReplaced) return;
    setSharedTokenReplaced(true);
    // Both described the token that no longer works.
    setRevealedToken(null);
    setConnectedGuildName(null);
  }

  async function updateChoiceAndPersist(value: Choice) {
    if (value === "self-hosted" && connectedGuildName) { await switchToSelfHosted(); return; }
    updateChoice(value);
    setError("");
    try {
      noteSharedTokenReplaced(await discordAdapterSettingsApi.setChoice(value === "hosted" ? "hosted" : "self-hosted"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  // Picking a choice on the wizard's first step advances self-hosted straight to
  // role config, and records that choice on the console.
  // The choice buttons in the ongoing-management view (phase === "enabled")
  // use plain updateChoice() instead, since that view isn't part of the
  // step-1..3 wizard at all.
  //
  // "Hosted bot" STAYS on step 1: step 1's own content switches from the
  // picker to "Add bot to Discord" (see the render below), giving the step
  // order add bot -> configure roles -> restart. Picking it writes nothing on
  // the console. The adapter is enabled, and its token minted and shared, when
  // a connection is started (Connect Bot on the server, and Register for the
  // Manual Connection) and put back if that attempt ends without a confirmed
  // connection; so picking Hosted Bot and leaving the page changes nothing. The
  // Manual Connection's own Authorize records the choice before it leaves for
  // Discord (handleConnectToHostedBot), since its OAuth routes check it.
  async function chooseAndAdvance(value: Choice) {
    if (value === "self-hosted" && connectedGuildName) {
      if (!await switchToSelfHosted()) return;
      setHostedDisabledNotice(false);
      setWizardStep(2);
      return;
    }
    updateChoice(value);
    setError("");
    if (value !== "self-hosted") return;
    setHostedDisabledNotice(false);
    setWizardStep(2);
    try {
      noteSharedTokenReplaced(await discordAdapterSettingsApi.setChoice("self-hosted"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function refresh(options?: { preserveInputs?: boolean }) {
    const nextState = await discordAdapterSettingsApi.getState();
    setState(nextState);
    // The backend's persisted deploymentChoice is authoritative once
    // available, but only overwrite the localStorage-seeded choice when the
    // backend actually has a value; a null/undefined response (nothing ever
    // persisted server-side yet) must not clobber a value an operator
    // already set, or one already selected in this session that hasn't been
    // submitted yet.
    if (nextState.deploymentChoice) setChoice(nextState.deploymentChoice);
    // The persisted hosted-bot connection (adapterSettings.js's
    // persistHostedBotConnectedGuild(), written by the /register route on a
    // successful mentat response) is the source of truth for "Connected to
    // hosted bot for {name}" across a page reload; without it a reload
    // would silently show "Authorize" again as if the registration had
    // never happened.
    //
    // Unlike deploymentChoice/role IDs above, this is unconditionally synced
    // from the server on every refresh(), not just set-when-truthy.
    // handleRegisterGuild() sets it directly and never goes through
    // refresh() itself, so there's no "unsubmitted local draft" here to
    // protect the way there is for a text input or an as-yet-unsaved choice
    // toggle. The server's value (persisted-or-cleared) is always
    // authoritative wherever refresh() IS called. This matters concretely
    // for handleRegenerate()'s own refresh() call: the backend clears the
    // persisted connection when the token is regenerated (adapterSettings.js's
    // clearHostedBotConnectedGuild()), and without syncing the "now empty"
    // case here too, this component would keep showing "Connected to hosted
    // bot for {name}" using a stale local value forever, with the Connect
    // button permanently hidden behind it.
    setConnectedGuildName(nextState.hostedBotConnectedGuildName || null);
    // A connection the console no longer has (token regenerated, bot disabled,
    // another tab) must not keep the "connected through Connect Bot" mark that
    // unlocks Continue.
    if (!nextState.hostedBotConnectedGuildName) setConnectedViaAutoInvite(false);
    // On a failed-attempt Retry, don't clobber role IDs the operator already
    // typed with the (still-disabled) server's stale values. Only a genuine
    // fresh mount-time load, or a refresh after a confirmed success, should
    // repopulate these fields.
    if (!options?.preserveInputs) {
      const draft = !nextState.enabled && setupDraft?.choice === nextState.deploymentChoice ? setupDraft : null;
      setPlayerRoleIds(draft?.player ?? nextState.roleIds.player.join(", "));
      setModeratorRoleIds(draft?.moderator ?? nextState.roleIds.moderator.join(", "));
      setAdminRoleIds(draft?.admin ?? nextState.roleIds.admin.join(", "));
      // Same reasoning as role IDs above -- don't clobber an in-progress
      // edit of the hosted-bot connection's own OAuth config on an
      // unrelated refresh(). The client secret itself is never returned by
      // the server, so there's nothing to repopulate there regardless.
      setOAuthClientId(nextState.hostedBotOAuthClientId || "");
      // The redirect URI's PATH is fixed by this route's own code; only the
      // domain varies per self-hosted install, and the browser's current
      // origin already is that domain in the overwhelming common case.
      // Pre-fill with the computed value instead of leaving this blank with
      // just a placeholder hint. It is still a real, editable field (not
      // hardcoded outright), since an operator behind a reverse proxy or
      // reachable at a different public hostname than their browser's
      // current origin genuinely does need to override it, same as the
      // existing Settings -> Discord OAuth sign-in redirect URI field
      // requires for the identical reason. Only defaults when nothing is
      // saved yet (hostedBotOAuthRedirectUri falsy); never overwrites a
      // real, already-configured value, including one that was
      // deliberately overridden away from this same computed default.
      setOAuthRedirectUri(nextState.hostedBotOAuthRedirectUri || `${window.location.origin}/api/integrations/discord/hosted-bot/oauth/callback`);
    }
    setOAuthConfigured(Boolean(nextState.hostedBotOAuthConfigured));
    // Never assume "never configured"; always reflect real state.
    setPhase(nextState.enabled ? "enabled" : "disabled");
    // Landing back in the Disabled wizard via this refresh() (a genuine
    // fresh mount, or a Retry after a failed enable) with nothing persisted
    // resets to wizard step 1 rather than skipping ahead to step 2 when a
    // choice is already known, since the skip would be confusing (see the
    // wizardStep useState initializer's own comment). `choice`/role-ID
    // VALUES are still preserved (see loadPersistedChoice()/preserveInputs
    // above): an operator who already picked "hosted" sees it already
    // highlighted the moment they reach step 1 again, they just aren't
    // skipped past seeing it.
    if (!nextState.enabled && nextState.deploymentChoice === null) setWizardStep(1);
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
      const enabled = await whileSendingRoles(() => discordAdapterSettingsApi.enable({
        playerRoleIds,
        moderatorRoleIds,
        adminRoleIds,
        deploymentChoice: choice
      }));
      noteSharedTokenReplaced(enabled);
      const { token } = enabled;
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
          message: registrationAbout
            ? /\d/.test(playerRoleIds + moderatorRoleIds + adminRoleIds)
              ? "This takes effect on this console immediately. The roles are then sent to the hosted bot service and replace the ones it holds. That can take some seconds."
              : "No roles are entered. Saving also removes every role the hosted bot service holds."
            : "This takes effect immediately for new bot commands.",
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
      const saved = await whileSendingRoles(() => discordAdapterSettingsApi.updateRoleIds({
        playerRoleIds,
        moderatorRoleIds,
        adminRoleIds,
        deploymentChoice: choice
      }));
      noteSharedTokenReplaced(saved);

      await refresh();
      setRolesSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  // The console could not read .env when it started. Until it has, its adapter is closed.
  async function handleReadSettingsAgain() {
    if (submitting) return;
    setSubmitting(true);
    setError("");
    try {
      await discordAdapterSettingsApi.restart();
      setSettingsReread(true);
      await refresh();
      // The button has gone.
      settingsReadRef.current?.focus({ preventScroll: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSendRoles() {
    if (submitting) return;
    setSubmitting(true);
    setError("");
    try {
      await whileSendingRoles(() => discordHostedBotApi.sendRoles());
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
          // Whole strings, not one built from parts, so each is its own translatable phrase.
          message: endsAtService
            ? "This first asks the hosted bot service to remove this console. The bot then leaves your Discord server. This can take up to a minute. After that, the current adapter token is invalidated and your saved role mappings and hosted/self-hosted choice are cleared, also when the service does not answer. You'll go through setup again to re-enable it. This cannot be undone."
            : choice === "hosted"
            ? "This invalidates the current adapter token and clears your saved role mappings and hosted/self-hosted choice. You'll go through setup again to re-enable it. This cannot be undone. This console has no way to tell the hosted bot service that the bot is disabled. If the bot was added to your Discord server, it stays there until you remove it: Server Settings, then Integrations."
            : "This invalidates the current adapter token and clears your saved role mappings and hosted/self-hosted choice. You'll go through setup again to re-enable it. This cannot be undone.",
          confirmLabel: "Disable",
          cancelLabel: "Cancel",
          ...(endsAtService ? { tertiaryLabel: "Disable on This Console Only" } : {}),
          danger: true,
          resolve
        });
      });
      setConfirmRequest(null);
      if (outcome !== "confirm" && outcome !== "tertiary") return;

      const wasHosted = choice === "hosted";
      const localOnly = outcome === "tertiary";
      const { removal } = await whileEndingConnection(() => discordAdapterSettingsApi.disable(localOnly ? { localOnly } : undefined));
      // disable() clears deploymentChoice server-side, but refresh()'s own
      // sync deliberately never clobbers this client-side value with a
      // null/empty server response (that protection exists to avoid wiping
      // an unsaved in-progress choice elsewhere). Without resetting it here
      // too, the next visit to wizard step 1 would skip straight to "Add
      // bot to Discord" (still choice === "hosted" locally) instead of
      // genuinely starting over at the picker, even though the adapter
      // really is back to never-configured.
      updateChoice(null);
      // Back to "never configured" means the hosted step too: the connection
      // that was just disabled must not leave "Request sent", an unlocked
      // Continue, a connected server or a later wizard step behind.
      resetHostedAttempt();
      setConnectedGuildName(null);
      setOwnedGuilds(null);
      setPickedGuild(null);
      setBotInviteAcknowledged(false);
      setBotInviteWindowClosed(false);
      setRevealedToken(null);
      setSharedTokenReplaced(false);
      setWizardStep(1);
      // The notice of the removal says it otherwise.
      setHostedDisabledNotice(wasHosted && !removal);

      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  // The hosted-bot connection's own, independent Discord Application
  // config (OAuth sign-in and the bot are independent capabilities). The
  // oauth-config/oauth-secret routes mirror straight into the running
  // process's own config object (see server.js's own comment on those
  // routes), so no restart is needed: this takes effect immediately, the
  // same way Enable/Save Roles/Disable do.
  async function handleSaveOAuthConfig() {
    setOAuthSaveResult("");
    setError("");
    // An empty Client ID or a first-time empty secret must not be saved and
    // answered "Saved.", since that leaves a connection that could never
    // work. A secret that is already stored may be left blank to keep it.
    if (!oauthClientId.trim()) {
      setError("Enter the Client ID before saving the connection.");
      return;
    }
    if (!oauthConfigured && !oauthSecret) {
      setError("Enter the Client Secret before saving the connection.");
      return;
    }
    setOAuthSaving(true);
    try {
      await discordAdapterSettingsApi.saveOAuthConfig({ clientId: oauthClientId, redirectUri: oauthRedirectUri });
      if (oauthSecret) {
        await discordAdapterSettingsApi.saveOAuthSecret(oauthSecret);
        setOAuthSecret("");
      }
      setOAuthSaveResult("Saved.");
      await refresh({ preserveInputs: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setOAuthSaving(false);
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
          message: endsAtService
            ? "This first asks the hosted bot service to remove this console. The bot then leaves your Discord server. This can take up to a minute. After that, the current token is replaced, also when the service does not answer. To use the hosted bot again, connect the server again. This cannot be undone."
            : "This immediately invalidates the current token. Your bot will stop working until you paste the new token wherever it's configured. This cannot be undone.",
          confirmLabel: "Regenerate",
          cancelLabel: "Cancel",
          danger: true,
          resolve
        });
      });
      setConfirmRequest(null);
      if (outcome !== "confirm") return;

      const { token } = await whileEndingConnection(() => discordAdapterSettingsApi.regenerateToken());
      setSharedTokenReplaced(false);
      setRevealedToken(token);
      setTokenCopyResult("");
      // The console has ended the connection with the token, also if the refresh fails.
      setConnectedGuildName(null);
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

  // Same in-flight guard and ConfirmDialog promise pattern as
  // handleEnable/handleUpdateRoleIds/handleRegenerate above. A real
  // confirm-before-navigate step, not an instant redirect, since this
  // hands the operator's Discord authorization off to an external OAuth
  // flow and there's no way back from that click short of the browser's
  // own back button.
  async function handleConnectToHostedBot() {
    if (submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const outcome = await new Promise<ConfirmDialogOutcome>((resolve) => {
        setConfirmRequest({
          title: "Authorize",
          message: "Your Discord authorization will be used once to verify you own this server, then sent to and independently verified by the hosted bot service (mentat), and discarded. It is never stored.",
          confirmLabel: "Connect",
          cancelLabel: "Cancel",
          danger: false,
          resolve
        });
      });
      setConfirmRequest(null);
      if (outcome !== "confirm") return;
      // The OAuth routes the next page loads check the saved choice, and picking
      // Hosted Bot no longer saves it. Only the choice is written here: the
      // adapter is enabled when the registration is made.
      try {
        noteSharedTokenReplaced(await discordAdapterSettingsApi.setChoice("hosted"));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return;
      }
      window.location.href = discordHostedBotApi.startOAuthUrl();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRegisterGuild() {
    if (!pickedGuild || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      await discordHostedBotApi.register(pickedGuild.id, pickedGuild.name, window.location.origin);
      setConnectedGuildName(pickedGuild.name);
      connectedAgain();
      // If a prior auto-invite attempt (possibly for a different guild)
      // had already confirmed, this manual registration now supersedes it.
      // Restore the invite-acknowledgement checkbox instead of leaving it
      // hidden for a connection this call never made.
      setConnectedViaAutoInvite(false);
      setOwnedGuilds(null);
      setPickedGuild(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      // On failure (needsReauth, a 502 from mentat, etc.), clear the picker
      // too. Otherwise the operator is stuck looking at a guild picker with
      // an error message telling them to "connect again," with no way to
      // actually restart the flow, since the "Authorize" button only
      // renders when ownedGuilds is null.
      setOwnedGuilds(null);
      setPickedGuild(null);
    } finally {
      setSubmitting(false);
    }
  }

  // The primary hosted-bot connection UI: one button, one Discord consent
  // screen, covering both bot-install and ownership verification.
  // Shared between wizard step 1 and the enabled-phase management view,
  // same convention as renderHostedBotConnection() below.
  // The hosted bot service's endpoints have no built-in default: while the
  // console has none, the hosted actions would only be refused, so they are
  // replaced by a plain note (the self-hosted choice is not affected).
  const hostedServiceMissing = state?.hostedServiceConfigured === false;
  // Shown wherever the hosted path is. With an address to ask, the service confirms a registration
  // and a removal, and that is all this page knows: it cannot look at Discord or at the bot. Without
  // one it can confirm nothing. The roles have their own line (HostedRoleSyncStatus).
  const hostedNotVerifiedNotice = hostedServiceMissing ? null : (
    <p className="muted settings-hosted-not-verified" role="note"><strong>Not verified end to end.</strong> {state?.hostedControlConfigured
      ? <span>What this page calls confirmed only repeats what the hosted bot service answered. This console cannot check the Discord server itself, or whether the bot works there.</span>
      : <span>The hosted bot service cannot yet confirm to this console that a disconnect, a revoked access or a role change has taken effect there. This console shows only what is active here.</span>}</p>
  );
  const removals = [...(state?.hostedBotRemovals || []), ...(unsavedRemoval ? [unsavedRemoval] : [])];
  // Next to Save Roles, or in the setup wizard below the connection.
  const hostedRoles = roleSync && roleSync.state !== "off" && roleSync.state !== "not_connected"
    ? <HostedRoleSyncStatus sync={roleSync} sending={sendingRoles} disabled={submitting || autoInvitePending} onSend={() => { void handleSendRoles(); }} /> : null;
  // The connected server, in the setup wizard and in the settings of an enabled bot.
  const hostedConnection = connectedGuildName ? <>
    <p className="settings-auto-invite-already-connected">This server is active on this console: <strong>{connectedGuildName}</strong>{registrationConfirmed
      ? <>. <span>The hosted bot service confirms that this server is registered with this console.</span></>
      : ". Not confirmed by the hosted bot service."}</p>
    {registrationRead && <HostedRegistrationStatus read={registrationRead} inWizard={phase === "disabled"} onRetry={askRegistrationAgain} />}
    {phase === "disabled" && hostedRoles}
  </> : null;

  function renderAutoInviteConnection() {
    if (hostedServiceMissing) {
      return <p className="muted" role="status">The hosted bot service is not configured on this console.</p>;
    }
    if (autoInviteStatus === "waiting-for-owner") {
      // Elapsed-time-aware copy so a wait that can genuinely run up to ~20
      // minutes doesn't look identical to "silently broken" (a static,
      // unchanging message would).
      const elapsedMinutes = Math.floor(confirmationPollElapsedMs / 60000);
      const waitingCopy = elapsedMinutes > 0
        ? `Request sent. Check Discord to confirm the connection. Still waiting (${elapsedMinutes} minute${elapsedMinutes === 1 ? "" : "s"})…`
        : "Request sent. Check Discord to confirm the connection. This can take a few minutes.";
      return (
        <div className="settings-auto-invite-waiting" role="status">
          <p>{waitingCopy}</p>
          {autoInviteReclaimed && (
            <p className="muted">This server was previously connected to a different Console. That connection has been replaced, and role configuration was reset. Please reconfigure roles in the next step.</p>
          )}
          {/* "Start Again" must also clear the persisted confirmation poll.
              Otherwise a later reload/accordion collapse-reopen would
              silently resurrect "waiting-for-owner" for a request the
              operator explicitly asked to abandon on screen.
              autoInviteBlockUntil (the token-safety guard) is deliberately
              NOT cleared here: that's a different concern, already covered
              by the note below. */}
          <button type="button" onClick={() => resetHostedAttempt({ keepGuard: true })}>Start Again</button>
          {/* "Start Again" only resets this VISIBLE state. There is no way
              to cancel the request already staged on mentat's side, which
              can still complete if the owner confirms later. Token/role
              actions elsewhere on this page stay guarded
              (autoInviteBlockUntil) regardless of this button, so this note
              explains why they may still look disabled after clicking it. */}
          <p className="muted">"Start Again" only resets this screen. The request already sent may still complete if the server owner confirms it later.</p>
        </div>
      );
    }
    return (
      <div className="settings-auto-invite">
        {attemptEnded && <p className="settings-auto-invite-ended" role="status"><span>{endedAttemptReasonText(attemptEnded.reason)}</span> <span>{endedAttemptNextStepText(attemptEnded.next)}</span></p>}
        <p className="muted">Connecting sends this console's bot token to the hosted bot service. The token is replaced if the connection is denied or fails, or if you switch to Self Hosted.</p>
        <PermissionGate action="settings:discord-bot-hosted-oauth"><button type="button" disabled={submitting || autoInviteStatus === "awaiting-popup"} onClick={() => { void handleStartAutoInvite(); }}>
          {autoInviteStatus === "awaiting-popup" ? "Connecting…" : "Connect Bot"}
        </button></PermissionGate>
        {autoInviteStatus === "awaiting-popup" && <p className="muted" role="status">Finish in the Discord popup, then come back here.</p>}
        {autoInviteStatus === "failed" && <p className="muted" role="status">{autoInviteFailureMessage(autoInviteFailureReason)}</p>}
        {autoInvitePopupBlockedUrl && (
          <p className="muted" role="status">
            Your browser blocked the popup.{" "}
            <a href={autoInvitePopupBlockedUrl} target="_blank" rel="noopener noreferrer">Click here to continue in a new tab</a>.
          </p>
        )}
      </div>
    );
  }

  // The manual registration flow, shared between wizard step 1 ("Add bot
  // to Discord", first-time setup) and the post-setup management view
  // (phase === "enabled"). Operators need to redo this after initial
  // setup too (re-invite after being kicked, reconnect after
  // Regenerate Token clears the connection, change the Discord
  // Application's credentials). One rendering, two call sites, so they
  // can never drift out of sync with each other.
  //
  // It is not the default step-1 UI (renderAutoInviteConnection() above
  // is); it is reachable instead via an "Advanced: use my own Discord
  // Application" disclosure, so the form's additional fields are not shown
  // by default.
  function renderHostedBotConnection() {
    return (
      <div className="bot-manual-connection">
        <fieldset className="settings-hosted-bot-oauth-config">
          <legend>Application Details</legend>
          {/* This Discord Application is specific to the hosted-bot
              connection and deliberately independent of Settings ->
              Discord OAuth's console-sign-in app. Neither requires the
              other to be configured. */}
          <p className="muted">Use a Discord application for this bot connection. Console sign-in is configured separately.</p>
          <label>Client ID<input disabled={oauthSaving} value={oauthClientId} onChange={(event) => setOAuthClientId(event.target.value)} placeholder="Discord application client ID" /></label>
          <label>Client Secret<SecretInput disabled={oauthSaving} value={oauthSecret} onChange={(event) => setOAuthSecret(event.target.value)} placeholder={oauthConfigured ? "Paste new to replace" : "Discord application client secret"} /></label>
          <label>
            Redirect URI
            <input disabled={oauthSaving} value={oauthRedirectUri} onChange={(event) => setOAuthRedirectUri(event.target.value)} />
          </label>
          <p className="muted">Add this redirect URI to your Discord application. Change it only if you use a different public Console address.</p>
          <PermissionGate allOf={["settings:discord-bot-oauth-config","settings:discord-bot-oauth-secret"]}><button type="button" disabled={oauthSaving} onClick={() => { void handleSaveOAuthConfig(); }}>{oauthSaving ? "Saving..." : "Save Connection"}</button></PermissionGate>
          {oauthSaveResult && <p className="muted" role="status">{oauthSaveResult}</p>}
        </fieldset>
        {!ownedGuilds && !connectedGuildName && (
          <div className="action-row">
            <button type="button" onClick={() => { if (state?.autoInviteDiscordClientId) openBotInviteWindow(state.autoInviteDiscordClientId, () => setBotInviteWindowClosed(true)); }}>Add To Discord</button>
            <button disabled={submitting || autoInvitePending} onClick={() => { void handleConnectToHostedBot(); }}>Authorize</button>
            {botInviteWindowClosed && <p className="muted" role="status">Welcome back. Click Authorize once you've invited the bot.</p>}
          </div>
        )}
        {connectedGuildName && <p className="settings-hosted-active">Active on this console for hosted bot server {connectedGuildName}{registrationConfirmed
          ? <>. <span>The hosted bot service confirms that this server is registered with this console.</span></>
          : ". Not confirmed by the hosted bot service."}</p>}
        {ownedGuilds && (
          <div className="settings-hosted-guild-picker">
            <p>Which server is this for?</p>
            <ul>
              {ownedGuilds.map((guild) => (
                <li key={guild.id}>
                  <button
                    className={pickedGuild?.id === guild.id ? "active" : ""}
                    aria-pressed={pickedGuild?.id === guild.id}
                    onClick={() => setPickedGuild(guild)}
                  >
                    {guild.name}
                  </button>
                </li>
              ))}
            </ul>
            {pickedGuild && <PermissionGate action="settings:discord-bot-hosted-register"><button disabled={submitting || autoInvitePending} onClick={() => { void handleRegisterGuild(); }}>Register</button></PermissionGate>}
          </div>
        )}
      </div>
    );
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
      {endingConnection && <p className="muted" role="status">Asking the hosted bot service to remove this console. This can take up to a minute.</p>}
      {(state?.settingsUnreadable || settingsReread) && <div className="settings-hosted-status muted" role="status" tabIndex={-1} ref={settingsReadRef}>
        {state?.settingsUnreadable ? <>
          <p><strong>This console could not read its saved settings</strong> <span>when it started, so it refuses every request from a bot, also from your own. Make sure that this console can read the .env file, then select Read Settings Again. What this page shows until then can be out of date.</span></p>
          <PermissionGate action="updates:apply"><button type="button" disabled={submitting || autoInvitePending} onClick={() => { void handleReadSettingsAgain(); }}>Read Settings Again</button></PermissionGate>
        </> : <p>The saved settings were read.</p>}
      </div>}
      {removals.map((removal) => <HostedRemovalStatus key={removal.id} removal={removal} connected={Boolean(state?.hostedBotConnectedGuildId)} disabled={submitting}
        onRetry={() => { void changeRemoval(removal.id, discordHostedBotApi.retryRemoval); }}
        onForget={() => { if (removal === unsavedRemoval) setUnsavedRemoval(null); else void changeRemoval(removal.id, discordHostedBotApi.forgetRemoval); }} />)}
      {sharedTokenReplaced && <p className="muted" role="status">The bot token shared with the hosted bot service was replaced. Use Regenerate Token to get a new one for your own bot.</p>}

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
          <ol className="settings-wizard-progress" aria-label="Bot Setup Progress">{["Connect Bot", "Access Roles", "Enable Bot"].map((label, index) => <li key={label} aria-current={wizardStep === index + 1 ? "step" : undefined}><span>{index + 1}</span>{label}</li>)}</ol>
          {/* Shown whenever a choice is active so it's never ambiguous which
              path is selected on any step (a restored setup draft can land
              directly on step 2, where nothing else on the page says which
              choice is active) -- including on step 1 itself once "Hosted
              bot" is picked: step 1's own content switches away from the
              picker the instant "Hosted bot" is picked (see below), with no
              other way back to it otherwise. An operator who picked it by
              mistake, or just wants to look at the other option, would be
              stuck unless they completed a real Discord OAuth authorization
              just to escape. "Change" resets `choice` (not just wizardStep,
              which is already 1 here) so the picker genuinely re-renders
              regardless of which step this indicator appears on. */}
          {/* Suppressed specifically when the raw picker itself is what's
              on screen (self-hosted's step 1, which already shows both
              buttons with this one highlighted). Redundant there, not
              wrong, but hosted's step 1 has no picker to fall back on
              (see above), which is exactly why this can't stay gated on
              wizardStep > 1 alone. */}
          {hostedDisabledNotice && <p className="muted" role="status">The bot is disabled on this console. This console has no way to tell the hosted bot service. If the bot was added to your Discord server, it is still there. To remove it, open Server Settings in Discord, then Integrations, and remove the bot.</p>}
          {choice && !(wizardStep === 1 && choice === "self-hosted") && (
            <p className="settings-wizard-current-choice">
              <strong>{choice === "hosted" ? "Hosted Bot" : "Self Hosted"}</strong>{" "}
              <button type="button" onClick={() => { updateChoice(null); setWizardStep(1); }}>Change</button>
            </p>
          )}
          {choice === "hosted" && hostedNotVerifiedNotice}

          {/* Wizard steps: 1) add bot to Discord, 2) configure roles,
              3) restart. Step 1's own content depends on `choice`, not just
              `wizardStep`: nothing picked yet shows the picker; "Hosted
              bot" stays on step 1 and switches to the Discord-connection
              flow (nothing is written on the console until a connection is
              started, see chooseAndAdvance() above); "Self Hosted" has no bot to invite, so it
              advances straight to step 2. */}
          {wizardStep === 1 && choice !== "hosted" && (
            <div className="settings-wizard-step">
              <p>Which are you using?</p>
              <BotHostingOptions selected={choice} onSelect={value => { void chooseAndAdvance(value); }} disabled={submitting} />
            </div>
          )}

          {wizardStep === 1 && choice === "hosted" && (
            <div className="settings-wizard-step">
              <p>Add bot to Discord</p>
              <>
                  {/* The auto-invite flow covers bot-install + ownership
                      verification in a single Discord consent screen. */}
                  <p className="muted">Connect Sahir Venn to a Discord server you own. Discord will ask you to approve the connection.</p>
                  {/* Don't show the auto-invite flow's primary CTA as if
                      nothing is connected when a guild is already
                      connected (e.g. via the advanced flow, then "Change"
                      back to step 1). Same reasoning as the enabled-phase
                      management view below. */}
                  {hostedConnection || renderAutoInviteConnection()}
                  {/* The manual registration flow (own independent Discord
                      Application) stays reachable here as an opt-in
                      fallback, not the default, since most operators never
                      need its extra fields. */}
                  {!hostedServiceMissing && (
                  <details className="settings-hosted-bot-advanced" ref={advancedDetailsRef}>
                    <summary>Manual Connection</summary>
                    <p className="muted">Use your own Discord application to connect the same hosted bot.</p>
                    {renderHostedBotConnection()}
                  </details>
                  )}
              </>
              {/* "Add to Discord" and "Authorize"/Register are fully
                  independent -- an operator could register a guild without
                  ever inviting the bot to it, finish this wizard, and end
                  up with a registered-but-non-functional integration with
                  no error anywhere. There's no reliable way to verify the
                  invite actually completed from here (see
                  openBotInviteWindow's own comment). This is a
                  lightweight, honest mitigation: it doesn't guarantee
                  correctness, but it stops Continue from being reachable
                  without a conscious confirmation. Only relevant to the
                  manual (advanced) flow above (renders when
                  connectedGuildName is set, which only that flow's own
                  handleRegisterGuild() ever sets). The auto-invite flow's
                  single consent screen already covers both actions at
                  once, so it has no separate checkbox. */}
              {connectedGuildName && !connectedViaAutoInvite && (
                <label className="settings-wizard-invite-ack">
                  <input type="checkbox" checked={botInviteAcknowledged} onChange={(event) => setBotInviteAcknowledged(event.target.checked)} />
                  {" "}I've invited the bot to this Discord server
                </label>
              )}
              <button disabled={!(connectedViaAutoInvite || (connectedGuildName && botInviteAcknowledged))} onClick={() => setWizardStep(2)}>Continue</button>
              {!connectedViaAutoInvite && !connectedGuildName && <p className="muted" role="status">Continue unlocks once the bot is connected above.</p>}
              {connectedGuildName && !connectedViaAutoInvite && !botInviteAcknowledged && <p className="muted" role="status">Continue unlocks once you confirm you've invited the bot.</p>}
            </div>
          )}

          {wizardStep === 2 && (
            <div className="settings-wizard-step">
              <h4>Access Roles</h4>
              <p className="muted">Choose which Discord roles can use bot commands. These fields are optional.</p>
              <div className="settings-bot-role-grid">
              <label>Player Role ID (Optional)<input value={playerRoleIds} onChange={(event) => { setPlayerRoleIds(event.target.value); setRolesSaved(false); }} placeholder="Discord Role ID" /></label>
              <label>Moderator Role ID (Optional)<input value={moderatorRoleIds} onChange={(event) => { setModeratorRoleIds(event.target.value); setRolesSaved(false); }} placeholder="Discord Role ID" /></label>
              <label>Admin Role ID (Optional)<input value={adminRoleIds} onChange={(event) => { setAdminRoleIds(event.target.value); setRolesSaved(false); }} placeholder="Discord Role ID" /></label>
              </div>
              <div className="action-row">
              <button onClick={() => setWizardStep(1)}>Back</button>
              <button onClick={() => setWizardStep(3)}>Continue</button>
              </div>
            </div>
          )}

          {wizardStep === 3 && choice === "hosted" && (
            <div className="settings-wizard-step">
              <p>Save</p>
              {/* This step is worded differently from the self-hosted
                  path's "Enable Bot" below; the copy explains why, so the
                  asymmetry doesn't read as inconsistency rather than the
                  deliberate difference it is (the adapter was enabled when
                  the connection in step 1 was made). */}
              <p className="muted">Your bot is connected. Save these role permissions to finish setup.</p>
              <div className="action-row">
              <button onClick={() => setWizardStep(2)}>Back</button>
              <PermissionGate action="updates:apply"><button disabled={submitting} onClick={() => { void handleUpdateRoleIds(); }}>Save Roles</button></PermissionGate>
              </div>
            </div>
          )}

          {wizardStep === 3 && choice !== "hosted" && (
            <div className="settings-wizard-step">
              <p>Enable</p>
              <p className="muted">Enable the connection, then copy the token into your bot configuration.</p>
              <div className="action-row">
              <button onClick={() => setWizardStep(2)}>Back</button>
              <PermissionGate action="updates:apply"><button disabled={!choice || submitting} onClick={() => { void handleEnable(); }}>Enable Bot</button></PermissionGate>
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
          {/* This toggle renders here as well as in phase === "disabled":
              if it only rendered in the disabled phase, a console that was
              already enabled would have no UI to ever set deploymentChoice
              server-side. The client's `choice` state falls back to
              localStorage (which may be empty), and the server-side
              /oauth/start, /oauth/callback, and /register gates would stay
              closed forever unless the operator happened to also touch
              "Save Roles" with a `choice` already set some other way.
              Rendering it here too, wired to the same Save Roles submit
              (handleUpdateRoleIds already sends `deploymentChoice:
              choice`), lets an already-enabled operator set it
              retroactively and immediately see "Authorize" appear once
              it's persisted as "hosted". */}
          <BotHostingOptions selected={choice} onSelect={value => { void updateChoiceAndPersist(value); }} disabled={submitting || autoInvitePending} />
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
            <label>Player Role ID<input value={playerRoleIds} onChange={(event) => { setPlayerRoleIds(event.target.value); setRolesSaved(false); }} /></label>
            <label>Moderator Role ID<input value={moderatorRoleIds} onChange={(event) => { setModeratorRoleIds(event.target.value); setRolesSaved(false); }} /></label>
            <label>Admin Role ID<input value={adminRoleIds} onChange={(event) => { setAdminRoleIds(event.target.value); setRolesSaved(false); }} /></label>
          </div>
          <div className="action-row">
            <PermissionGate action="updates:apply"><button disabled={submitting || autoInvitePending} onClick={() => { void handleUpdateRoleIds(); }}>Save Roles</button></PermissionGate>
            <PermissionGate action="settings:discord-bot-regenerate-token"><button disabled={submitting || autoInvitePending} onClick={() => { void handleRegenerate(); }}>Regenerate Token</button></PermissionGate>
            <PermissionGate action="settings:discord-bot-disable"><button className="danger" disabled={submitting || autoInvitePending} onClick={() => { void handleDisable(); }}>Disable Bot</button></PermissionGate>
          </div>
          {rolesSaved && <p className="muted" role="status">{registrationAbout ? "Roles saved on this console." : "Roles saved."}</p>}
          {hostedRoles}
          {choice === "hosted" && connectedGuildName && !hostedServiceMissing && !state.hostedControlConfigured && <p className="muted">Save Roles changes the roles on this console only. The hosted bot uses its own: set them on the hosted bot service's setup page.</p>}
          {choice === "hosted" && hostedNotVerifiedNotice}
          {state.deploymentChoice === "hosted" && choice === "hosted" && !connectedGuildName && <p className="muted" role="status">No Discord server is connected, so this console refuses every request from a bot, also from your own. Connect a server below. To use your own bot, select Self Hosted; Regenerate Token alone does not change this. If a connection attempt has ended, the token was replaced: after Self Hosted, select Regenerate Token and give your bot the new one. If you ever entered the current token on the hosted bot service's own page, select Regenerate Token as well.</p>}
          {choice === "hosted" && endsAtService && <p className="muted">Disable Bot, Regenerate Token and Self Hosted first ask the hosted bot service to remove this console. The bot then leaves your Discord server.</p>}
          {choice === "hosted" && !endsAtService && <p className="muted">This console has no way to tell the hosted bot service that the bot is disabled. If the bot was added to your Discord server, it stays there until you remove it: Server Settings, then Integrations.</p>}
          {autoInvitePending && <p className="muted" role="status">Role/token actions are paused while a Discord connection request is in progress.</p>}
          {choice === "hosted" && (
            <>
              {/* Must not show the auto-invite flow's "Connect Bot" as the
                  primary action when a guild is already connected (via the
                  manual flow's own handleRegisterGuild()): an
                  unconditional CTA would be misleading, suggesting nothing
                  is connected, with the real "Connected to X" status
                  hidden behind the collapsed Advanced disclosure. */}
              {hostedConnection || renderAutoInviteConnection()}
              {!hostedServiceMissing && (
              <details className="settings-hosted-bot-advanced">
                <summary>Manual Connection</summary>
                <p className="muted">Use your own Discord application to connect the same hosted bot.</p>
                {renderHostedBotConnection()}
              </details>
              )}
            </>
          )}
          {choice === "self-hosted" && (
            <div className="settings-self-hosted-handoff">
              <h4>Connect Your Bot</h4>
              <p className="muted">Use this Console URL and the token above in your bot configuration.</p>
              <label>Console URL<input readOnly value={window.location.origin} /></label>
              <a href="https://github.com/Project-Arrakis/mentat/blob/main/docs/installation-guide.md" target="_blank" rel="noopener noreferrer">Installation Guide</a>
            </div>
          )}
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
