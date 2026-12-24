import { api, post } from "./client";

export type DiscordBotSettingsState = {
  enabled: boolean;
  roleIds: { player: string[]; moderator: string[]; admin: string[] };
  tokenConfigured: boolean;
};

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
  enable: (roleIds: { playerRoleIds: string; moderatorRoleIds: string; adminRoleIds: string }) =>
    post<{ token?: string }>("/api/settings/discord-bot/enable", roleIds),
  // Applies immediately (the role IDs are mirrored straight into the running
  // process, with no container-recreate task), so this just returns ok.
  updateRoleIds: (roleIds: { playerRoleIds: string; moderatorRoleIds: string; adminRoleIds: string }) =>
    post<{ ok: boolean }>("/api/settings/discord-bot/role-ids", roleIds),
  regenerateToken: () => post<{ ok: boolean; token: string }>("/api/settings/discord-bot/regenerate-token", {}),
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
  disable: () => post<{ ok: boolean }>("/api/settings/discord-bot/disable", {})
};
