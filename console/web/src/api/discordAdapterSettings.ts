import { api, post } from "./client";
import type { HostedRemoval, HostedRoleSync } from "./discordHostedBotApi";

export type DiscordBotSettingsState = {
  enabled: boolean;
  roleIds: { player: string[]; moderator: string[]; admin: string[] };
  tokenConfigured: boolean;
  // The real, persisted, server-readable source of truth for the hosted/
  // self-hosted `choice` toggle -- null when never set. A superset of what
  // the frontend also holds in localStorage.
  deploymentChoice?: "hosted" | "self-hosted" | null;
  // Persisted by the /register route (server.js) on a successful mentat
  // response, via
  // adapterSettings.js's persistHostedBotConnectedGuild() -- lets
  // DiscordBotSection show a real "Connected to hosted bot for {name}"
  // across a page reload instead of losing that state the moment the
  // in-memory React state is gone.
  hostedBotConnectedGuildId?: string | null;
  hostedBotConnectedGuildName?: string | null;
  // "Connect to hosted bot" needs its own, independent Discord Application
  // -- deliberately separate from Settings -> Discord OAuth's console-sign-in
  // credentials (OAuth sign-in and the bot are independent capabilities).
  // Client ID/Redirect URI are safe to show
  // back (same non-secret status tokenConfigured already reports); the
  // client secret itself is never returned.
  hostedBotOAuthConfigured?: boolean;
  hostedBotOAuthClientId?: string | null;
  hostedBotOAuthRedirectUri?: string | null;
  // The auto-invite flow's Discord Application ID (config.js's
  // autoInviteDiscordClientId) -- env-overridable, empty when the hosted bot
  // service is not set up. Safe to return (a Discord client_id is not a
  // secret, same status as hostedBotOAuthClientId above); the frontend uses
  // it to build the Advanced (manual registration) flow's own "Add to
  // Discord" invite link instead of hardcoding the same value a second time,
  // so overriding the backend's env var can never leave that button silently
  // pointed at a different bot than the one the one-click flow actually
  // authorizes.
  autoInviteDiscordClientId?: string;
  // False while the hosted bot service's endpoints are not set on the console
  // (they have no built-in default); the wizard then shows a plain note
  // instead of offering a hosted action that would be refused.
  hostedServiceConfigured?: boolean;
  // Whether the console can ask the hosted bot service what it holds for the
  // connected server (discordHostedBotApi.readRegistration).
  hostedControlConfigured?: boolean;
  // Servers this console has left, and what the hosted bot service said to it.
  hostedBotRemovals?: HostedRemoval[];
  // True while the console could not read its saved settings: its adapter then refuses
  // every request. restart() reads them again.
  settingsUnreadable?: boolean;
};

// `removal` is in an answer when the change ended a hosted connection. The service is
// asked before the console answers, which can take up to a minute.
export const discordAdapterSettingsApi = {
  getState: () => api<DiscordBotSettingsState>("/api/settings/discord-bot"),
  // enable() only persists config (.env + token file) and mints the token,
  // so a freshly-minted token can be shown before any restart is under way
  // -- restart() below is a separate, explicit call the frontend makes only
  // once the operator has had a chance to see/copy the token.
  // token is optional: the server omits it entirely when nothing was
  // minted (the already-enabled/role-ids-only path through
  // applyDiscordBotEnableRequest() -- see server.js's /enable handler,
  // which only sets `responseBody.token` when `result.tokenMinted`).
  enable: (roleIds: { playerRoleIds: string; moderatorRoleIds: string; adminRoleIds: string; deploymentChoice?: "hosted" | "self-hosted" | null }) =>
    post<{ token?: string; tokenReplaced?: boolean; removal?: HostedRemoval; roleSync?: HostedRoleSync }>("/api/settings/discord-bot/enable", roleIds),
  // Applies immediately (the role IDs are mirrored straight into the running
  // process, with no container-recreate task). roleSync says what became of them at
  // the hosted bot service; it is left out when they are not sent there.
  updateRoleIds: (roleIds: { playerRoleIds: string; moderatorRoleIds: string; adminRoleIds: string; deploymentChoice?: "hosted" | "self-hosted" | null }) =>
    post<{ ok: boolean; tokenReplaced?: boolean; removal?: HostedRemoval; roleSync?: HostedRoleSync }>("/api/settings/discord-bot/role-ids", roleIds),
  regenerateToken: () => post<{ ok: boolean; token: string; removal?: HostedRemoval }>("/api/settings/discord-bot/regenerate-token", {}),
  // Does not restart the console: /enable and /role-ids already mirror every
  // setting they touch straight into the running process
  // (process.env/config), so the change is already live by the time this is
  // called. The server-side route is a pure confirmation no-op (still
  // audited), so this call still has something real to reach.
  restart: () => post<{ ok: boolean; applied?: boolean }>("/api/settings/discord-bot/restart", {}),
  // Resets the adapter back to "never configured" (see
  // disableDiscordBotAdapter()'s own comment in adapterSettings.js for
  // exactly what it wipes). Like enable(), does not restart itself --
  // the caller follows up with restart() once ready.
  // localOnly leaves the hosted bot service out.
  disable: (options?: { localOnly?: boolean }) => post<{ ok: boolean; removal?: HostedRemoval }>("/api/settings/discord-bot/disable", options?.localOnly ? { localOnly: true } : {}),
  // The hosted-bot connection's own, independent Discord Application
  // config -- see this file's own
  // DiscordBotSettingsState comment for why it's separate from Settings ->
  // Discord OAuth. Split into config (non-secret) + secret the same way
  // Settings -> Discord OAuth's own save flow already is.
  saveOAuthConfig: (config: { clientId?: string; redirectUri?: string }) =>
    post<{ ok: boolean }>("/api/settings/discord-bot/oauth-config", config),
  saveOAuthSecret: (secret: string) =>
    post<{ ok: boolean }>("/api/settings/discord-bot/oauth-secret", { secret }),
  // The 3-step wizard's step 1 ("Add bot to Discord") needs deploymentChoice
  // persisted immediately on picking "Hosted bot" -- see server.js's own
  // comment on this route for why.
  setChoice: (deploymentChoice: "hosted" | "self-hosted") =>
    post<{ ok: boolean; tokenReplaced?: boolean; removal?: HostedRemoval }>("/api/settings/discord-bot/choice", { deploymentChoice })
};
