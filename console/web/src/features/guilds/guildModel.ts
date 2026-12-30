import type { Guild, GuildDirectory, GuildInvite, GuildPlayer } from "../../api/guilds";
import { parseDateValue } from "../../lib/display";

// Must match the role ids in console/api/src/duneDb.js.
export const MEMBER_ROLE = 1;
export const OFFICER_ROLE = 50;
export const LEADER_ROLE = 100;
export const NEUTRAL_FACTION = 3;

const DAY_MS = 86_400_000;
export const INACTIVE_DAYS = 30;

export type GuildIssue = "leaderless" | "inactive" | "full";
export type GuildInfo = {
  guild: Guild;
  members: GuildPlayer[];
  leader?: GuildPlayer;
  online: number;
  // Most recent sign of life of any member; Infinity while somebody is online.
  lastActivity: number;
  issues: GuildIssue[];
};

export function rankOf(roleId: number): number {
  if (roleId >= LEADER_ROLE) return LEADER_ROLE;
  return roleId >= OFFICER_ROLE ? OFFICER_ROLE : MEMBER_ROLE;
}

export function rankLabel(roleId: number) {
  const rank = rankOf(roleId);
  return rank === LEADER_ROLE ? "Leader" : rank === OFFICER_ROLE ? "Officer" : "Member";
}

export const playerName = (player?: GuildPlayer) => player?.name || (player ? `Player ${player.playerId}` : "Unknown Player");

export function lastSeenMs(player: GuildPlayer) {
  if (player.online) return Infinity;
  return parseDateValue(player.lastSeen)?.getTime() ?? 0;
}

// Null when the game stored no usable date: unknown is not the same as inactive.
export function daysAway(player: GuildPlayer, now = Date.now()): number | null {
  if (player.online) return 0;
  const seen = lastSeenMs(player);
  return seen ? Math.max(0, Math.floor((now - seen) / DAY_MS)) : null;
}

export const isInactive = (player: GuildPlayer, now = Date.now()) => (daysAway(player, now) ?? 0) >= INACTIVE_DAYS;

export function buildGuilds(directory: GuildDirectory, now = Date.now()): GuildInfo[] {
  const byGuild = new Map<string, GuildPlayer[]>();
  for (const player of directory.players || []) {
    if (!player.guildId) continue;
    const list = byGuild.get(player.guildId);
    if (list) list.push(player); else byGuild.set(player.guildId, [player]);
  }
  return (directory.guilds || []).map((guild) => {
    const members = (byGuild.get(guild.id) || []).sort((a, b) => rankOf(b.roleId) - rankOf(a.roleId) || playerName(a).localeCompare(playerName(b)));
    const leader = members.find((member) => rankOf(member.roleId) === LEADER_ROLE);
    const issues: GuildIssue[] = [];
    if (!leader) issues.push("leaderless");
    else if (isInactive(leader, now)) issues.push("inactive");
    if (directory.memberLimit && members.length >= directory.memberLimit) issues.push("full");
    return {
      guild, members, leader, issues,
      online: members.filter((member) => member.online).length,
      lastActivity: members.reduce((latest, member) => Math.max(latest, lastSeenMs(member)), 0)
    };
  });
}

export type GuildSort = "name" | "faction" | "members" | "online" | "activity";
export type GuildFilter = { query: string; faction: string; issue: GuildIssue | ""; sort: GuildSort; descending: boolean };

export function filterGuilds(guilds: GuildInfo[], filter: GuildFilter) {
  const query = filter.query.trim().toLocaleLowerCase();
  const matches = guilds.flatMap((info): { info: GuildInfo; hit?: GuildPlayer }[] => {
    if (filter.faction && info.guild.faction !== filter.faction) return [];
    if (filter.issue && !info.issues.includes(filter.issue)) return [];
    if (!query || `${info.guild.name} ${info.guild.description}`.toLocaleLowerCase().includes(query)) return [{ info }];
    const hit = info.members.find((member) => playerName(member).toLocaleLowerCase().includes(query));
    return hit ? [{ info, hit }] : [];
  });
  const compare: Record<GuildSort, (a: GuildInfo, b: GuildInfo) => number> = {
    name: (a, b) => a.guild.name.localeCompare(b.guild.name),
    faction: (a, b) => a.guild.faction.localeCompare(b.guild.faction),
    members: (a, b) => a.members.length - b.members.length,
    online: (a, b) => a.online - b.online,
    activity: (a, b) => a.lastActivity === b.lastActivity ? 0 : a.lastActivity < b.lastActivity ? -1 : 1
  };
  return matches.sort((a, b) =>
    compare[filter.sort](a.info, b.info) * (filter.descending ? -1 : 1) || a.info.guild.name.localeCompare(b.info.guild.name));
}

export type JoinBlock = "member" | "full" | "faction" | "other-guild" | "";

// Mirrors dune.add_guild_member, which refuses the same cases.
export function joinBlock(player: GuildPlayer, info: GuildInfo, memberLimit: number | null): JoinBlock {
  if (player.guildId === info.guild.id) return "member";
  if (memberLimit && info.members.length >= memberLimit) return "full";
  if (info.guild.factionId !== NEUTRAL_FACTION && player.factionId !== NEUTRAL_FACTION && player.factionId !== info.guild.factionId) return "faction";
  return player.guildId ? "other-guild" : "";
}

export type NameProblem = "empty" | "characters" | "taken" | "";
export const hasUnsafeCharacters = (text: string) => /["\\\p{Cc}]/u.test(text.trim());

export function nameProblem(name: string, guild: Guild, guilds: Guild[]): NameProblem {
  const value = name.trim();
  if (!value) return "empty";
  if (hasUnsafeCharacters(value)) return "characters";
  if (guilds.some((other) => other.id !== guild.id && other.name.toLocaleLowerCase() === value.toLocaleLowerCase())) return "taken";
  return "";
}

export const playersById = (directory: GuildDirectory) => new Map((directory.players || []).map((player) => [player.playerId, player]));
export type { Guild, GuildDirectory, GuildInvite, GuildPlayer };
