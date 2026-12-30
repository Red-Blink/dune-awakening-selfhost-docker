import type { ReactNode } from "react";
import { Avatar, Dialog } from "../../spatial";
import { formatAbsoluteDateTime } from "../../lib/display";
import { LEADER_ROLE, OFFICER_ROLE, daysAway, lastSeenMs, playerName, rankLabel, rankOf, type GuildInfo, type GuildPlayer, type JoinBlock } from "./guildModel";

const plural = (count: number, one: string, many: string) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
export const memberCount = (count: number) => plural(count, "Member", "Members");

export function agoLabel(player: GuildPlayer) {
  if (player.online) return "Online Now";
  const days = daysAway(player);
  if (days === null) return "Unknown";
  if (days) return plural(days, "Day Ago", "Days Ago");
  const hours = Math.floor((Date.now() - lastSeenMs(player)) / 3_600_000);
  return hours < 1 ? "Less Than 1 h Ago" : `${hours} h Ago`;
}

export function Presence({ player }: { player: GuildPlayer }) {
  return <span className={`guild-presence ${player.online ? "online" : ""}`} title={player.online ? undefined : formatAbsoluteDateTime(player.lastSeen, "")}>{agoLabel(player)}</span>;
}

export function Faction({ faction }: { faction: string }) {
  return <span className="guild-faction" data-faction={faction}>{faction}</span>;
}

// One notch per member slot: height is the rank, brightness is presence. Above
// this many slots single notches stop being readable, so only a bar is drawn.
const MAX_NOTCHES = 64;

export function SlotStrip({ members, limit }: { members: GuildPlayer[]; limit: number | null }) {
  const online = members.filter((member) => member.online).length;
  const label = limit ? `${members.length} of ${limit} slots used, ${online} online` : `${members.length} members, ${online} online`;
  const slots = Math.max(limit || 0, members.length);
  if (slots > MAX_NOTCHES) return <div className="guild-track" role="img" aria-label={label}><i style={{ width: `${members.length / slots * 100}%` }} /></div>;
  return <div className="guild-strip" role="img" aria-label={label}>
    {members.map((member) => {
      const rank = rankOf(member.roleId);
      return <i key={member.playerId} className={`${rank === LEADER_ROLE ? "leader" : rank === OFFICER_ROLE ? "officer" : ""} ${member.online ? "online" : ""}`} title={`${playerName(member)}, ${rankLabel(member.roleId)}, ${agoLabel(member)}`} />;
    })}
    {Array.from({ length: slots - members.length }, (_, index) => <i key={`free-${index}`} className="free" />)}
  </div>;
}

/** Crest, name and leader: the top of a card and of the same card when it is open. */
export function GuildCrest({ info }: { info: GuildInfo }) {
  return <div className="sp-gd-head"><span className="sp-gd-crest"><Avatar name={info.guild.name} /></span><div><h2 data-no-translate>{info.guild.name}</h2>
    <p className="muted">{info.leader ? <>Led by {playerName(info.leader)}</> : <span className="sp-warn">No Leader</span>} · {info.guild.faction}</p></div></div>;
}

export function Bar({ label, value, max }: { label: string; value: number; max: number }) {
  return <div className="guild-bar"><span>{label}</span><div className="guild-track"><i style={{ width: `${max ? value / max * 100 : 0}%` }} /></div><span className="guild-number">{Math.round(value).toLocaleString()}</span></div>;
}

export function EmptyState({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return <div className="sp-empty"><strong>{title}</strong><p>{text}</p>{children}</div>;
}

export const blockLabel = (block: JoinBlock) => block === "other-guild" ? "In Another Guild" : block === "member" ? "Already a Member" : block === "full" ? "Guild Is Full" : block ? "Different Faction" : "";

export function JoinBlockLabel({ block, guildName }: { block: JoinBlock; guildName?: string }) {
  if (!block) return null;
  return <span className="guild-warning">{block === "other-guild" && guildName ? `In ${guildName}` : blockLabel(block)}</span>;
}

export function GuildDialog({ title, onClose, busy = false, wide = false, error, actions, children }: {
  title: string; onClose: () => void; busy?: boolean; wide?: boolean; error?: string; actions: ReactNode; children: ReactNode;
}) {
  return <Dialog title={title} onClose={onClose} dismissable={!busy} width={wide ? 640 : 560} className="guild-dialog"
    footer={<><button type="button" className="sp-btn ghost" disabled={busy} onClick={onClose}>Cancel</button>{actions}</>}>
    {children}
    {error && <p className="sp-note bad" role="alert">{error}</p>}
  </Dialog>;
}
