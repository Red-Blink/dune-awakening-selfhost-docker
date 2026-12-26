import { api, post } from "./client";

export type OwnedDiscordGuild = { id: string; name: string; owner: true };

// What the hosted bot service holds for this console's server, as the console
// worked it out from a signed request (hostedRegistration.js). Only `confirmed`
// may be shown as confirmed. roleSync compares the roles the service holds with the
// ones saved here.
export type HostedRegistration = {
  state: "off" | "not_connected" | "confirmed" | "suspended" | "unregistered" | "register_again" | "older_service" | "unreachable" | "refused";
  checkedAt?: string;
  reason?: string;
  roleMappingHash?: string | null;
  registrationUpdatedAt?: string;
  roleSync?: HostedRoleSync;
};

// How the roles saved on this console compare with the hosted bot service's copy
// (hostedRoleSync.js). Only `synced` may be shown as the same roles, and it does not
// say that the bot works.
export type HostedRoleSync = {
  state: "off" | "not_connected" | "synced" | "pending" | "differs" | "unconfirmed" | "conflict" | "failed" | "older_service" | "register_again";
  reason?: string;
  checkedAt?: string;
  recheckInSeconds?: number;
  noRoles?: boolean;
  unknownRoles?: number;
  rolesNotChecked?: boolean;
};

// A server that was removed, or is still to be removed, at the hosted bot service
// (hostedRemovals.js). Only `removed` may be shown as confirmed. nextTryAt and until are
// there while the console tries again by itself.
export type HostedRemoval = {
  id: string;
  guildName: string;
  trigger: string;
  state: "pending" | "failed" | "removed" | "local_only" | "expired" | "not_asked" | "unknown";
  reason?: string;
  bot?: "left" | "already_absent" | "failed" | "kept";
  unfinished?: boolean;
  requestedAt: string;
  lastTryAt?: string;
  nextTryAt?: string;
  until?: string;
};

const OWNED_GUILDS_SESSION_STORAGE_KEY = "hostedBotOwnedGuilds";

export const discordHostedBotApi = {
  startOAuthUrl: () => "/api/integrations/discord/hosted-bot/oauth/start",
  // readOwnedGuilds: reads the owned-guilds list the OAuth callback page
  // (hostedBotOAuthReturnPage, hostedBotOAuth.js) stashed in sessionStorage
  // just before its own `window.location.replace("/")` navigation.
  // A plain property on the callback page's own `window` could never
  // survive the real navigation -- a full document navigation loads the SPA
  // into a brand-new `window`, discarding whatever property was set before
  // this function ever got a chance to read it. sessionStorage is scoped to
  // the origin, not to a `window` instance, so it survives. Single-read-
  // then-clear contract: the key is removed as soon as it's read, so a
  // second call (e.g. a StrictMode double-invoke of a lazy initializer)
  // returns [] rather than replaying the same list.
  readOwnedGuilds: (): OwnedDiscordGuild[] => {
    let raw: string | null = null;
    try {
      raw = window.sessionStorage.getItem(OWNED_GUILDS_SESSION_STORAGE_KEY);
      window.sessionStorage.removeItem(OWNED_GUILDS_SESSION_STORAGE_KEY);
    } catch {
      return [];
    }
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  },
  // guildName is included so Core can persist a human-readable label
  // alongside the registration (see adapterSettings.js's
  // persistHostedBotConnectedGuild) -- it is never used for authorization,
  // which is still decided server-side against the OAuth-verified
  // owned-guild id set, not against anything this call sends.
  register: (guildId: string, guildName: string, consoleUrl: string) => {
    return post<{ ok: boolean }>("/api/integrations/discord/hosted-bot/register", { guildId, guildName, consoleUrl });
  },
  // Kicks off the fully-automated auto-invite flow. Returns the single
  // Discord authorize URL to open in a popup -- covering bot-install +
  // ownership re-verification in one consent screen, instead of the manual
  // flow's two separate steps (Add to Discord, then Connect to hosted bot).
  // The server silently mints the adapter token / sets deploymentChoice on
  // this call (server.js's own comment), so there is no separate "Enable"
  // step first.
  startAutoInvite: (consoleUrl: string) => {
    return post<{ authorizeUrl: string }>("/api/integrations/discord/hosted-bot/auto-invite/start", { consoleUrl });
  },
  // The completion-signal poll. Called repeatedly (every 10s) by
  // DiscordBotSection's own bounded polling loop while it shows "waiting
  // for owner" -- this is how Core ever learns the Discord owner actually
  // confirmed.
  pollConfirmationStatus: (confirmationId: string) => {
    return api<{ status: "pending" | "confirmed" | "denied" | "owner_changed" | "timed_out" | "failed" | "expired" | "not_found"; guildName?: string }>(
      `/api/integrations/discord/hosted-bot/auto-invite/confirmation-status?confirmationId=${encodeURIComponent(confirmationId)}`
    );
  },
  readRegistration: () => api<HostedRegistration>("/api/integrations/discord/hosted-bot/registration"),
  // Sends the saved roles to the hosted bot service again.
  sendRoles: () => post<{ roleSync: HostedRoleSync }>("/api/integrations/discord/hosted-bot/roles/sync", {}),
  // Asks the service again to remove a server, or stops asking. The second also takes
  // away the message about a finished removal.
  retryRemoval: (id: string) => post<{ hostedBotRemovals: HostedRemoval[] }>("/api/integrations/discord/hosted-bot/unregister/retry", { id }),
  forgetRemoval: (id: string) => post<{ hostedBotRemovals: HostedRemoval[] }>("/api/integrations/discord/hosted-bot/unregister/forget", { id }),
  // Tells the console that an attempt ended without an answer (the Discord
  // window was closed, or the wait ran out), so that it replaces the token
  // the hosted bot service was given and switches off what the hosted setup
  // had enabled. Does nothing once a connection is confirmed: when the owner had
  // already confirmed on the hosted side the console records it (`confirmed`), and
  // when the hosted service cannot be asked it changes nothing (`unverified`).
  abandonAutoInvite: () => {
    return post<{ ok: boolean; tokenReplaced: boolean; disabled: boolean; confirmed?: boolean; unverified?: boolean }>("/api/integrations/discord/hosted-bot/auto-invite/abandon", {});
  }
};
