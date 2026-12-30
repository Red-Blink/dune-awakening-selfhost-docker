import { api, post } from "./client";
import type { VehiclesListResponse } from "./vehicles";

export type Guild = { id: string; name: string; description: string; factionId: number; faction: string };
export type GuildPlayer = {
  // Character controller id: what guild_members stores and every guild action takes.
  playerId: string;
  actorId: string;
  name: string;
  online: boolean;
  lastSeen: string;
  map: string;
  level: number;
  factionId: number;
  faction: string;
  // Landsraad contribution in the current term.
  contribution: number;
  guildId: string;
  roleId: number;
};
export type GuildInvite = { id: string; guildId: string; playerId: string; senderId: string };
export type GuildPermissions = { edit: boolean; rank: boolean; membership: boolean; disband: boolean };
export type GuildDirectory = {
  permissions?: GuildPermissions;
  capabilities: { guilds?: boolean; guildInvites?: boolean; guildRename?: boolean; guildDescription?: boolean };
  reason?: string;
  guilds?: Guild[];
  players?: GuildPlayer[];
  invites?: GuildInvite[];
  // Null when the server settings cannot be read.
  memberLimit: number | null;
};
export type GuildBase = {
  base_id: string;
  name: string;
  owner_name: string;
  map: string;
  generatorDataAvailable?: boolean;
  generatorCount?: number;
  generatorAllUnstocked?: boolean;
  generatorRuntimeSeconds?: number;
};
export type GuildStorageRow = { templateId: string; name: string; quantity: number; containerType: string; baseName: string; ownerName: string };
export type GuildLandsraadRow = { task_id: string; house_name: string; display_name: string; goal_amount: number; completed: boolean; amount: number };
export type GuildChange = { at: string; action: string; playerIds: string[]; roleId: number; previousName: string; guildName: string };
// Null: the source does not exist on this server. Days before recording began are left out.
export type GuildNumbers = { bases: number | null; itemTypes: number | null; online: number[] | null };
export type GuildOverview = { guilds: Record<string, GuildNumbers>; days: number; changes: (GuildChange & { guildId: string })[] };
type View<Row> = { rows: Row[]; reason?: string; truncated?: boolean };
export type GuildMutationResult = { supported: boolean; result?: Record<string, unknown>; reason?: string };

const guildPath = (guildId: string, rest = "") => `/api/guilds/${encodeURIComponent(guildId)}${rest}`;

export const guildsApi = {
  directory: () => api<GuildDirectory>("/api/guilds/directory"),
  overview: () => api<GuildOverview>("/api/guilds/overview"),
  bases: (guildId: string) => api<View<GuildBase>>(guildPath(guildId, "/bases")),
  vehicles: (guildId: string) => api<VehiclesListResponse & { reason?: string }>(guildPath(guildId, "/vehicles")),
  storage: (guildId: string) => api<View<GuildStorageRow>>(guildPath(guildId, "/storage")),
  landsraad: (guildId: string) => api<View<GuildLandsraadRow>>(guildPath(guildId, "/landsraad")),
  changes: (guildId: string) => api<View<GuildChange>>(guildPath(guildId, "/changes")),
  edit: (guildId: string, changes: { name?: string; description?: string }) =>
    post<GuildMutationResult>(guildPath(guildId, "/edit"), changes),
  setRank: (guildId: string, playerIds: string[], roleId: number) =>
    post<GuildMutationResult>(guildPath(guildId, "/members/rank"), { playerIds, roleId }),
  addMembers: (guildId: string, playerIds: string[], roleId: number) =>
    post<GuildMutationResult>(guildPath(guildId, "/members/add"), { playerIds, roleId }),
  removeMembers: (guildId: string, playerIds: string[]) =>
    post<GuildMutationResult>(guildPath(guildId, "/members/remove"), { playerIds }),
  acceptInvite: (guildId: string, inviteId: string) =>
    post<GuildMutationResult>(guildPath(guildId, `/invites/${encodeURIComponent(inviteId)}/accept`)),
  withdrawInvite: (guildId: string, inviteId: string) =>
    api<GuildMutationResult>(guildPath(guildId, `/invites/${encodeURIComponent(inviteId)}`), { method: "DELETE" }),
  disband: (guildId: string, confirmation: string) =>
    api<GuildMutationResult>(guildPath(guildId), { method: "DELETE", body: JSON.stringify({ confirmation }) })
};
