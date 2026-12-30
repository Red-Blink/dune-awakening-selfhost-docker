import type { ChatRow } from "../../api/chat";
import { friendlyMapName, hasFriendlyMapName } from "../maps/mapNames";

export type ChatKind = "Map" | "Guild" | "Proximity" | "All";
export type ChatChannel = { id: string; kind: ChatKind; name: string; /** "HaggaBasin.0" or the guild id, as stored with a message. */ context: string };
export type ChatPerson = { id: string; /** What live commands such as Kick take; empty when unknown. */ actionId: string; name: string; fls: string; region: string; map: string; sietch: string; guildId: string; guild: string; online: boolean };
export type SentMessage = { id: string; at: string; text: string; region: string; dimension: number | null; kind: "Broadcast" | "Map Chat"; name: string; delivered: boolean };

const REGIONS: Record<string, string> = { Survival_1: "HaggaBasin", Overmap: "Overland", DeepDesert_1: "DeepDesert", SH_Arrakeen: "Arrakeen", SH_HarkoVillage: "HarkoVillage" };
const MAIN = ["HaggaBasin", "DeepDesert", "Arrakeen", "HarkoVillage"];
/** The game's chat name of a server map. Same rule as mapChatRegionForServerMap in the API. */
export function chatRegion(map: string) {
  const value = map.trim();
  return REGIONS[value] || value.replace(/^SH_/, "").replace(/^CB_Story_/, "").replace(/^CB_Dungeon_/, "").replace(/^DLC_Story_/, "");
}
export const splitContext = (context: string) => { const match = context.match(/^(.*)\.(\d+)$/); return { region: match ? match[1] : context, dimension: match ? Number(match[2]) : 0 }; };
const regionName = (region: string) => hasFriendlyMapName(region) ? friendlyMapName(region) : region.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replaceAll("_", " ");

type ServiceRow = { map?: unknown; name?: unknown; dimension_index?: unknown; alive?: unknown; ready?: unknown };

/** Maps players write on, guilds, and proximity: known ones first, plus everything stored messages mention. */
export function buildChannels(services: ServiceRow[], guilds: { id: string; name: string }[], rows: ChatRow[]): ChatChannel[] {
  const titles = new Map<string, string>();
  const contexts = new Set<string>();
  for (const row of services) {
    const region = chatRegion(String(row.map || "")), context = `${region}.${Number(row.dimension_index || 0)}`;
    if (!MAIN.includes(region) || !(row.alive || row.ready)) continue;
    contexts.add(context);
    if (region === "HaggaBasin" && row.name) titles.set(context, String(row.name));
  }
  for (const region of MAIN) if (![...contexts].some((context) => splitContext(context).region === region)) contexts.add(`${region}.0`);
  const guildNames = new Map(guilds.map((guild) => [guild.id, guild.name]));
  for (const row of rows) {
    if (row.channel === "Map" && row.context) { contexts.add(row.context); if (row.contextName) titles.set(row.context, row.contextName.replace(/_\d+$/, "")); }
    if (row.channel === "Guild" && row.context && !guildNames.has(row.context)) guildNames.set(row.context, row.contextName || `Guild ${row.context}`);
  }
  const rank = (region: string) => { const at = MAIN.indexOf(region); return at < 0 ? MAIN.length : at; };
  const maps = [...contexts].map((context) => ({ context, ...splitContext(context) }))
    .sort((a, b) => rank(a.region) - rank(b.region) || regionName(a.region).localeCompare(regionName(b.region)) || a.dimension - b.dimension)
    .map(({ context, region, dimension }, _index, all): ChatChannel => {
      const several = all.filter((other) => other.region === region).length > 1;
      return { id: `Map|${context}`, kind: "Map", context, name: several ? `${regionName(region)} (${titles.get(context) || dimension})` : regionName(region) };
    });
  const latest = new Map<string, string>();
  for (const row of rows) if (row.channel === "Guild" && (latest.get(row.context) || "") < row.capturedAt) latest.set(row.context, row.capturedAt);
  const guildChannels = [...guildNames].sort(([a, nameA], [b, nameB]) => (latest.get(b) || "").localeCompare(latest.get(a) || "") || nameA.localeCompare(nameB))
    .map(([id, name]): ChatChannel => ({ id: `Guild|${id}`, kind: "Guild", context: id, name }));
  return [...maps, ...guildChannels, { id: "Proximity|", kind: "Proximity", context: "", name: "Proximity" }];
}

export const rowChannel = (row: Pick<ChatRow, "channel" | "context">) => row.channel === "Proximity" ? "Proximity|" : `${row.channel}|${row.context}`;

export function peopleIn(channel: ChatChannel, people: ChatPerson[], several: boolean) {
  const online = people.filter((person) => person.online);
  if (channel.kind === "Guild") return online.filter((person) => person.guildId === channel.context);
  if (channel.kind !== "Map") return online;
  const here = online.filter((person) => person.region === splitContext(channel.context).region);
  // With several sietches only those that name this one can be told apart.
  const named = several ? here.filter((person) => person.sietch && channel.name.includes(`(${person.sietch})`)) : here;
  return several && here.some((person) => person.sietch) ? named : here;
}

/** Messages the Console sent, from the admin history. It keeps the first 160 characters of each. */
export function readSentMessages(text: string): SentMessage[] {
  return text.split(/\r?\n/).flatMap((line, index) => {
    const [time, command, target = "", friendly = "", , result = "", detail = ""] = line.split("\t");
    if (!/^(?:web-broadcast|web-map-chat|scheduled-map-chat(?:-now)?)$/.test(command || "") || !Number.isFinite(Date.parse(time))) return [];
    let message = "";
    try { message = String((JSON.parse(detail) as { messagePreview?: string }).messagePreview || ""); } catch { message = ""; }
    const broadcast = command === "web-broadcast", { region, dimension } = splitContext(target);
    return [{ id: `sent-${time}-${index}`, at: new Date(time).toISOString(), text: message, region: broadcast ? "" : region, dimension: broadcast || region === "AllMaps" ? null : dimension, kind: broadcast ? "Broadcast" as const : "Map Chat" as const, name: friendly === "-" ? "" : friendly, delivered: result === "published" }];
  }).sort((a, b) => b.at.localeCompare(a.at));
}
export const sentTo = (message: SentMessage, channel: ChatChannel) => channel.kind === "Map" && message.kind === "Map Chat" && (message.region === "AllMaps" || (message.region === splitContext(channel.context).region && message.dimension === splitContext(channel.context).dimension));

export function readPeople(rows: Record<string, unknown>[], directory: { guilds?: { id: string; name: string }[]; players?: { actorId: string; guildId: string }[] }): ChatPerson[] {
  const guildOf = new Map((directory.players || []).map((player) => [String(player.actorId), player.guildId]));
  const guildName = new Map((directory.guilds || []).map((guild) => [guild.id, guild.name]));
  const text = (value: unknown) => String(value ?? "").trim();
  return rows.map((row) => {
    const id = text(row.actor_id ?? row.id), guildId = guildOf.get(id) || text(row.guild_id);
    return { id, actionId: text(row.action_player_id), name: text(row.character_name ?? row.name), fls: text(row.fls_id), region: chatRegion(text(row.map)), map: friendlyMapName(text(row.map)), sietch: text(row.sietch), guildId, guild: guildName.get(guildId) || text(row.guild_name), online: /^online$/i.test(text(row.online_status)) };
  });
}
