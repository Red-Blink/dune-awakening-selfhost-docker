import { Building2, ChevronLeft, ChevronRight, Copy, Crown, EllipsisVertical, Save, Settings2, Shield, Trash2, TriangleAlert, User, UserMinus, UserPlus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { chatApi, type ChatRow } from "../../api/chat";
import { guildsApi, type GuildBase, type GuildChange, type GuildLandsraadRow, type GuildPermissions, type GuildStorageRow } from "../../api/guilds";
import type { VehicleRow } from "../../api/vehicles";
import { Avatar, Dialog, MenuButton, Meter, RunButton, SearchExpand, Segments, Skeleton, type MenuItem, type SegmentItem } from "../../spatial";
import { copyText } from "../../lib/clipboard";
import { useFloatingFrame } from "../../skins/frame";
import { formatAbsoluteDateTime } from "../../lib/display";
import { housePicture, vehiclePicture } from "../../lib/gamePictures";
import { GamePicture } from "../../components/common/GamePicture";
import { friendlyMapName } from "../maps/mapNames";
import { itemPictureUrl } from "../players/researchRowPictures";
import { Bar, EmptyState, Presence, SlotStrip, agoLabel, memberCount } from "./GuildParts";
import { INACTIVE_DAYS, LEADER_ROLE, MEMBER_ROLE, OFFICER_ROLE, daysAway, hasUnsafeCharacters, isInactive, lastSeenMs, nameProblem, playerName, rankLabel, rankOf, type GuildInfo, type GuildPlayer } from "./guildModel";

export type GuildSection = "members" | "bases" | "storage" | "settings" | "overview" | "vehicles" | "landsraad" | "chat";
export type GuildLinks = { onOpenTab?: (tab: "Chat" | "Settings") => void; onOpenBase?: (baseId: string) => void; onOpenVehicle?: (vehicleId: string) => void };
export type GuildActions = {
  permissions: GuildPermissions;
  add: () => void;
  edit: (changes: { name?: string; description?: string }) => Promise<void>;
  transfer: (playerId?: string) => void;
  remove: (players: GuildPlayer[]) => void;
  setRank: (players: GuildPlayer[], roleId: number) => void;
  disband: () => void;
};

const MAIN: SegmentItem<GuildSection>[] = [{ id: "members", label: "Members" }, { id: "bases", label: "Bases" }, { id: "storage", label: "Storage" }, { id: "settings", label: "Settings" }];
const EXTRA: SegmentItem<GuildSection>[] = [{ id: "overview", label: "Activity" }, { id: "vehicles", label: "Vehicles" }, { id: "landsraad", label: "Landsraad" }, { id: "chat", label: "Guild Chat" }];

type MemberFilter = "all" | "online" | "inactive";

export function GuildPage({ info, guilds, players, memberLimit, busy, revision, canRename, canDescribe, previousId, nextId, onOpenGuild, actions, links }: {
  info: GuildInfo; guilds: GuildInfo[]; players: Map<string, GuildPlayer>; memberLimit: number | null; busy: boolean;
  // Changes after every action, so open sections reload.
  revision: number;
  canRename: boolean; canDescribe: boolean; previousId?: string; nextId?: string; onOpenGuild: (id: string) => void; actions: GuildActions; links: GuildLinks;
}) {
  const floating = useFloatingFrame();
  const [section, setSection] = useState<GuildSection>("members");
  const [memberFilter, setMemberFilter] = useState<MemberFilter>("all");
  const { guild, members, leader, issues } = info;
  const inactive = members.filter((member) => rankOf(member.roleId) !== LEADER_ROLE && isInactive(member));
  const sectionProps = { guildId: guild.id, revision };
  return <>
    {floating ? <div className="sp-flex sp-gd-line"><Segments items={[...MAIN, ...EXTRA.filter((item) => item.id === section)]} value={section} onChange={setSection} label="Guild Sections" idPrefix="guild-tab" panelId="guild-section" />
      <MenuButton className="ghost" label="More Sections" items={[...EXTRA.map(({ id, label }) => ({ label, checked: section === id, run: () => setSection(id) })), ...(previousId || nextId ? ["-" as const,
        { label: "Previous Guild", icon: ChevronLeft, disabled: !previousId, run: () => { if (previousId) onOpenGuild(previousId); } }, { label: "Next Guild", icon: ChevronRight, disabled: !nextId, run: () => { if (nextId) onOpenGuild(nextId); } }] : [])]} /></div>
      : <Segments className="sp-gd-sections" items={[...MAIN, ...EXTRA]} value={section} onChange={setSection} label="Guild Sections" idPrefix="guild-tab" panelId="guild-section" />}
    <div id="guild-section" className="sp-stack sp-arrive" key={section} role="tabpanel" aria-labelledby={`guild-tab-${section}`}>
      {issues.includes("leaderless") && members.length > 0 && <Notice button={actions.permissions.rank ? "Choose Leader" : ""} onClick={() => actions.transfer()} busy={busy}>This guild has no leader.</Notice>}
      {issues.includes("inactive") && leader && members.length > 1 && <Notice button={actions.permissions.rank ? "Transfer Leadership" : ""} onClick={() => actions.transfer()} busy={busy}>{playerName(leader)} has not been online for {daysAway(leader)} days.</Notice>}
      {issues.includes("full") && <Notice button={inactive.length ? "Show Inactive Members" : ""} onClick={() => { setMemberFilter("inactive"); setSection("members"); }} busy={busy}>Every member slot is taken.</Notice>}
      {section === "members" && <Members key={guild.id} info={info} filter={memberFilter} onFilter={setMemberFilter} busy={busy} actions={actions} />}
      {section === "bases" && <Bases {...sectionProps} onOpenBase={links.onOpenBase} />}
      {section === "storage" && <Storage {...sectionProps} />}
      {section === "settings" && <GuildSettings info={info} guilds={guilds} memberLimit={memberLimit} inactive={inactive} busy={busy} canRename={canRename} canDescribe={canDescribe} actions={actions} onOpenSettings={links.onOpenTab && (() => links.onOpenTab?.("Settings"))} />}
      {section === "overview" && <Activity info={info} memberLimit={memberLimit} players={players} guildId={guild.id} revision={revision} />}
      {section === "vehicles" && <Vehicles {...sectionProps} onOpenVehicle={links.onOpenVehicle} />}
      {section === "landsraad" && <Landsraad {...sectionProps} members={members} />}
      {section === "chat" && <GuildChat {...sectionProps} onOpenChat={links.onOpenTab && (() => links.onOpenTab?.("Chat"))} />}
    </div>
  </>;
}

function Notice({ children, button, onClick, busy }: { children: ReactNode; button: string; onClick: () => void; busy: boolean }) {
  return <div className="sp-note sp-gd-notice"><TriangleAlert size={18} aria-hidden="true" /><span>{children}</span>{button && <button type="button" className="sp-btn sm" disabled={busy} onClick={onClick}>{button}</button>}</div>;
}

// Loads one section. A later response never overwrites a newer one, and a
// failed refresh keeps what is already on screen.
function useSection<T>(load: () => Promise<T>, revision: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    load().then((value) => { if (current) { setData(value); setError(""); } }, (failure) => { if (current) setError(failure instanceof Error ? failure.message : String(failure)); });
    return () => { current = false; };
  }, [load, revision]);
  return { data, error };
}

function SectionState({ error, reason, loading }: { error: string; reason?: string; loading: boolean }) {
  if (error) return <EmptyState title="This Section Could Not Be Loaded" text={error} />;
  if (loading) return <Skeleton kinds={["rows"]} label="Loading Guild Details" />;
  return <EmptyState title="Not Available on This Server" text={reason || "The database does not have the required tables."} />;
}

function Activity({ info, memberLimit, players, guildId, revision }: { info: GuildInfo; memberLimit: number | null; players: Map<string, GuildPlayer>; guildId: string; revision: number }) {
  const { members } = info;
  const buckets: [string, number][] = [
    ["Online Now", members.filter((member) => member.online).length],
    ["Last 7 Days", members.filter((member) => { const days = daysAway(member); return !member.online && days !== null && days < 7; }).length],
    ["Last 30 Days", members.filter((member) => { const days = daysAway(member); return days !== null && days >= 7 && days < INACTIVE_DAYS; }).length],
    ["Longer Ago", members.filter((member) => isInactive(member)).length]
  ];
  const unknown = members.filter((member) => daysAway(member) === null).length;
  if (unknown) buckets.push(["Unknown", unknown]);
  const most = Math.max(...buckets.map(([, count]) => count));
  const top = members.filter((member) => member.contribution > 0).sort((a, b) => b.contribution - a.contribution).slice(0, 5);
  const load = useCallback(() => guildsApi.changes(guildId), [guildId]);
  const changes = useSection(load, revision);
  return <div className="guild-columns">
    <div>
      <section><h3>{memberLimit ? <>{members.length} of {memberLimit} Slots Used</> : memberCount(members.length)}</h3><SlotStrip members={members} limit={memberLimit} /></section>
      <section><h3>Last Seen</h3><div className="guild-bars">{buckets.map(([label, count]) => <Bar key={label} label={label} value={count} max={most} />)}</div></section>
    </div>
    <div>
      <section><h3>Recent Console Changes</h3>{changes.error ? <p className="muted">{changes.error}</p> : changes.data?.rows.length ? <dl className="guild-list">{changes.data.rows.slice(0, 6).map((change) => <div key={`${change.at}-${change.action}`}><dt>{formatAbsoluteDateTime(change.at)}</dt><dd>{describeChange(change, players)}</dd></div>)}</dl> : <p className="muted">{changes.data ? "No recent changes made from the console." : <span className="loading-dots">Loading</span>}</p>}</section>
      <section><h3>Top Landsraad Contributors This Term</h3>{top.length ? <div className="guild-bars">{top.map((member) => <Bar key={member.playerId} label={playerName(member)} value={member.contribution} max={top[0].contribution} />)}</div> : <p className="muted">Nobody has contributed this term.</p>}</section>
    </div>
  </div>;
}

export function describeChange(change: GuildChange, players: Map<string, GuildPlayer>, guild = "the guild") {
  const who = change.playerIds.length === 1 ? playerName(players.get(change.playerIds[0])) : memberCount(change.playerIds.length);
  if (/^add-member/.test(change.action)) return <>{who} joined {guild}</>;
  if (/^remove-member/.test(change.action)) return <>{who} was removed from {guild}</>;
  if (change.action === "accept-invite") return <>{who} joined {guild} by invite</>;
  if (change.action === "withdraw-invite") return <>The invite of {who} to {guild} was withdrawn</>;
  if (change.action === "edit") return change.previousName !== change.guildName ? <>{change.previousName} was renamed to {change.guildName}</> : <>The description of {guild} was changed</>;
  if (change.action === "disband") return <>{change.guildName || "A guild"} was disbanded</>;
  if (change.action === "demote-member") return <>{who} became Member in {guild}</>;
  if (change.roleId) return <>{who} became {rankLabel(change.roleId)} in {guild}</>;
  return change.action;
}

const FLOATING_MEMBER_COLUMNS = { "--sp-cols": "minmax(0, 16rem) 80px minmax(0, 1fr) 158px" } as CSSProperties;
const MEMBER_COLUMNS = { "--sp-cols": "minmax(0, 18rem) 5rem minmax(0, 10rem) minmax(20rem, 1fr)" } as CSSProperties;
const RANKS = [
  { role: LEADER_ROLE, icon: Crown, note: "Full control of the guild" },
  { role: OFFICER_ROLE, icon: Shield, note: "Can invite and remove members" },
  { role: MEMBER_ROLE, icon: User, note: "Belongs to the guild" }
];

type MemberSort = "rank" | "seen" | "level" | "contribution";
const MEMBER_SORTS: [MemberSort, string][] = [["rank", "Rank"], ["seen", "Last Online"], ["level", "Level"], ["contribution", "Landsraad"]];
const MEMBER_FILTERS: [MemberFilter, string][] = [["all", "All Members"], ["online", "Online"], ["inactive", "Inactive 30+ Days"]];
const SEARCH_FROM = 9;

function Members({ info, filter, onFilter, busy, actions }: { info: GuildInfo; filter: MemberFilter; onFilter: (filter: MemberFilter) => void; busy: boolean; actions: GuildActions }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<MemberSort>("rank");
  // Null while single rows are managed; a set while several are being picked.
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const shown = useMemo(() => {
    const text = query.trim().toLocaleLowerCase();
    return info.members
      .filter((member) => (!text || playerName(member).toLocaleLowerCase().includes(text)) && (filter === "all" || (filter === "online" ? member.online : isInactive(member))))
      .sort((a, b) => (sort === "seen" ? (lastSeenMs(b) > lastSeenMs(a) ? 1 : lastSeenMs(b) < lastSeenMs(a) ? -1 : 0) : sort === "level" ? b.level - a.level : sort === "contribution" ? b.contribution - a.contribution
        : rankOf(b.roleId) - rankOf(a.roleId) || Number(b.online) - Number(a.online)) || playerName(a).localeCompare(playerName(b)));
  }, [info, query, filter, sort]);
  const selectable = shown.filter((member) => rankOf(member.roleId) !== LEADER_ROLE);
  // Only what is visible and still a non-leader member can be acted on.
  const chosen = selectable.filter((member) => selected?.has(member.playerId));
  const floating = useFloatingFrame();
  const { rank: canRank, membership: canManage } = actions.permissions;
  const cannotSelect = !selected && (!selectable.length || (!canRank && !canManage));
  const full = info.issues.includes("full");
  const toggle = (id: string) => setSelected((current) => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; });

  return <>
    <div className="sp-flex between"><p className="muted">{filter === "all" ? <>{memberCount(info.members.length).toLowerCase()}, {info.online} online now</> : <>{shown.length} of {info.members.length} members: {MEMBER_FILTERS.find(([id]) => id === filter)?.[1]}</>}</p>
      <div className="sp-flex sp-gd-line">{info.members.length >= SEARCH_FROM && <SearchExpand value={query} onChange={setQuery} label="Search Member" width={220} />}
        <MenuButton className="ghost" icon={Settings2} text={floating ? undefined : "Show and Sort Members"} label="Show and Sort Members" items={[{ heading: "Show" }, ...MEMBER_FILTERS.map(([id, label]) => ({ label, checked: filter === id, run: () => onFilter(id) })), "-", { heading: "Sort by" }, ...MEMBER_SORTS.map(([id, label]) => ({ label, checked: sort === id, run: () => setSort(id) })),
          ...(floating ? ["-" as const, { label: selected ? "Stop Selecting" : "Select Several", disabled: busy || cannotSelect, run: () => setSelected(selected ? null : new Set()) }] : [])]} />
        {!floating && <button type="button" className="sp-btn" disabled={busy || cannotSelect} onClick={() => setSelected(selected ? null : new Set())}>{selected ? "Stop Selecting" : "Select Several"}</button>}
        <button type="button" className="sp-btn" disabled={busy || !canManage || full} title={full ? "Every member slot is taken" : undefined} onClick={actions.add}><UserPlus size={16} aria-hidden="true" />Add Member</button></div></div>
    {!shown.length ? <EmptyState title="No Member Matches" text="Try another name or show all members."><button type="button" className="sp-btn sm" onClick={() => { setQuery(""); onFilter("all"); }}>Show All Members</button></EmptyState>
      : <div className="sp-rows">{shown.map((member) => {
        const name = playerName(member), rank = rankOf(member.roleId), leads = rank === LEADER_ROLE;
        return <div key={member.playerId} className="sp-row sp-gd-member" style={floating ? FLOATING_MEMBER_COLUMNS : MEMBER_COLUMNS}>
          <div className="sp-cell">{selected && <input type="checkbox" aria-label={`Select ${name}`} disabled={leads} checked={selected.has(member.playerId)} onChange={() => toggle(member.playerId)} />}<span className={`sp-gd-face ${member.online ? "on" : ""}`}><Avatar name={name} /></span>
            <div><strong data-no-translate>{name}</strong><small>{member.online ? <><span className="sp-ok">Online</span>{member.map && <> in {friendlyMapName(member.map)}</>}</> : <span title={formatAbsoluteDateTime(member.lastSeen, "")}>Last seen {agoLabel(member).toLowerCase()}</span>}</small></div></div>
          <span className="sp-num hide-s muted">Level {member.level || "–"}</span><span className="hide-s muted">{member.contribution > 0 ? `${Math.round(member.contribution).toLocaleString()} Landsraad` : "No contribution"}</span>
          <div className="sp-flex sp-gd-acts">
            <MenuButton className="sm" icon={RANKS.find((entry) => entry.role === rank)?.icon} text={rankLabel(member.roleId)} label={`Rank of ${name}`} disabled={busy || !canRank} items={RANKS.map(({ role, icon, note }): MenuItem => ({ label: rankLabel(role), icon, checked: rank === role, disabled: leads && role !== LEADER_ROLE, note: leads && role !== LEADER_ROLE ? "Choose another leader first" : note,
              run: () => { if (role === rank) return; if (role === LEADER_ROLE) actions.transfer(member.playerId); else actions.setRank([member], role); } }))} />
            {floating ? <MenuButton className="ghost sm" icon={EllipsisVertical} label={`Actions for ${name}`} disabled={busy} items={[leads ? { label: "Transfer Leadership", icon: Crown, disabled: !canRank || info.members.length < 2, run: () => actions.transfer() } : { label: "Make Leader", icon: Crown, disabled: !canRank, run: () => actions.transfer(member.playerId) }, "-",
              { label: "Remove From Guild", icon: UserMinus, danger: true, disabled: leads || !canManage, note: leads ? "Choose another leader first" : undefined, run: () => actions.remove([member]) }]} />
              : leads ? <button type="button" className="sp-btn sm" disabled={busy || !canRank || info.members.length < 2} onClick={() => actions.transfer()}><Crown size={15} aria-hidden="true" />Transfer Leadership</button>
              : <button type="button" className="sp-btn sm danger" disabled={busy || !canManage} onClick={() => actions.remove([member])}><UserMinus size={15} aria-hidden="true" />Remove</button>}
          </div></div>;
      })}</div>}
    {selected && <div className="guild-bulk" role="region" aria-label="Selected Members"><b>{chosen.length} Selected</b>
      <button type="button" className="sp-btn sm" onClick={() => setSelected(new Set(chosen.length === selectable.length ? [] : selectable.map((member) => member.playerId)))}>{chosen.length === selectable.length ? "Clear" : "Select All"}</button>
      <button type="button" className="sp-btn sm" disabled={busy || !canRank || !chosen.length} onClick={() => actions.setRank(chosen, OFFICER_ROLE)}>Make Officer</button>
      <button type="button" className="sp-btn sm" disabled={busy || !canRank || !chosen.length} onClick={() => actions.setRank(chosen, MEMBER_ROLE)}>Make Member</button>
      <button type="button" className="sp-btn danger sm" disabled={busy || !canManage || !chosen.length} onClick={() => actions.remove(chosen)}>Remove</button></div>}
  </>;
}

type SectionProps = { guildId: string; revision: number };

// A full meter is one week of generator fuel.
const WEEK_HOURS = 168;

function basePower(base: GuildBase): { text: string; hours: number | null } {
  if (!base.generatorDataAvailable) return { text: "Unknown", hours: null };
  if (!base.generatorCount) return { text: "No Generators", hours: null };
  const hours = Math.floor((base.generatorRuntimeSeconds || 0) / 3600);
  if (base.generatorAllUnstocked || hours <= 0) return { text: "No Fuel", hours: 0 };
  return { text: hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} d ${hours % 24} h`, hours };
}

const BASE_COLUMNS = { "--sp-cols": "minmax(0, 1.6fr) minmax(0, 1fr) 104px" } as CSSProperties;

function Bases({ guildId, revision, onOpenBase }: SectionProps & { onOpenBase?: (baseId: string) => void }) {
  const load = useCallback(() => guildsApi.bases(guildId), [guildId]);
  const { data, error } = useSection(load, revision);
  if (!data || data.reason) return <SectionState error={error} loading={!data} reason={data?.reason} />;
  if (!data.rows.length) return <EmptyState title="No Bases Yet" text="Bases of the members appear here." />;
  const rows = [...data.rows].sort((a, b) => Number(!a.generatorCount) - Number(!b.generatorCount) || (a.generatorRuntimeSeconds || 0) - (b.generatorRuntimeSeconds || 0));
  return <div className="sp-rows">{rows.map((base) => { const power = basePower(base); return <div className="sp-row" style={BASE_COLUMNS} key={base.base_id}>
    <div className="sp-cell"><span className="sp-gd-ic"><Building2 size={18} aria-hidden="true" /></span><div><strong data-no-translate>{onOpenBase ? <button type="button" className="sp-gd-link" title="Open in Bases" onClick={() => onOpenBase(base.base_id)}>{base.name}</button> : base.name}</strong><small>{base.owner_name || "Unknown Owner"} · {friendlyMapName(base.map)}</small></div></div>
    <div className="sp-gd-power hide-s">{power.hours !== null && <><span className="muted sp-small">Power</span><Meter value={power.hours / WEEK_HOURS * 100} tone={power.hours < 24 ? "bad" : power.hours < 72 ? "" : "ok"} label={`Generator fuel of ${base.name}, full means one week`} /></>}</div>
    <span className="sp-num right">{power.text}</span></div>; })}</div>;
}

function Vehicles({ guildId, revision, onOpenVehicle }: SectionProps & { onOpenVehicle?: (vehicleId: string) => void }) {
  const load = useCallback(() => guildsApi.vehicles(guildId), [guildId]);
  const { data, error } = useSection(load, revision);
  if (!data || data.reason) return <SectionState error={error} loading={!data} reason={data?.reason} />;
  if (!data.rows.length) return <EmptyState title="No Vehicles" text="No member of this guild owns a vehicle." />;
  return <><div className="guild-table-wrap"><table className="guild-table"><thead><tr><th>Vehicle</th><th>Owner</th><th>Location</th><th>Condition</th><th><span className="sr-only">Actions</span></th></tr></thead>
    <tbody>{data.rows.map((vehicle) => <tr key={vehicle.id}><td><span className="guild-with-picture">{vehiclePicture(vehicle.type) && <img src={vehiclePicture(vehicle.type) || ""} alt="" />}<span><b>{vehicle.name}</b>{vehicle.name !== vehicle.type && <small>{vehicle.type}</small>}</span></span></td><td>{vehicle.owner || "Unknown"}</td><td>{vehicleLocation(vehicle)}</td><td>{vehicle.condition_percent === null ? <span className="muted">Unknown</span> : <span className={vehicle.condition_percent < 40 ? "guild-warning" : undefined}>{vehicle.condition_percent}%</span>}</td><td className="wide guild-number">{onOpenVehicle && <button type="button" className="sp-btn sm" onClick={() => onOpenVehicle(vehicle.id)}>Open Vehicle</button>}</td></tr>)}</tbody></table></div>
    {data.totalCount > data.rows.length && <p className="muted">Showing the first 200 vehicles.</p>}</>;
}

function vehicleLocation(vehicle: VehicleRow) {
  if (vehicle.lifecycle_state === "VehicleBackup") return "In Vehicle Backup";
  if (vehicle.lifecycle_state === "VehicleRecovery") return "Stored for Recovery";
  if (vehicle.lifecycle_state === "Travel") return "Traveling";
  return friendlyMapName(vehicle.map);
}

function Storage({ guildId, revision }: SectionProps) {
  const [openItem, setOpenItem] = useState("");
  const floating = useFloatingFrame();
  const returnItem = useRef("");
  const [query, setQuery] = useState("");
  const load = useCallback(() => guildsApi.storage(guildId), [guildId]);
  const { data, error } = useSection(load, revision);
  const items = useMemo(() => {
    const byItem = new Map<string, { name: string; total: number; places: GuildStorageRow[] }>();
    for (const row of data?.rows || []) {
      const item = byItem.get(row.templateId) || { name: row.name, total: 0, places: [] };
      item.total += row.quantity;
      item.places.push(row);
      byItem.set(row.templateId, item);
    }
    return [...byItem.entries()].sort(([, a], [, b]) => b.total - a.total);
  }, [data]);
  if (!data || data.reason) return <SectionState error={error} loading={!data} reason={data?.reason} />;
  if (!items.length) return <EmptyState title="Storage Is Empty" text="Containers on bases that members own appear here." />;
  const text = query.trim().toLocaleLowerCase();
  const shown = items.filter(([id, item]) => !text || `${item.name} ${id}`.toLocaleLowerCase().includes(text));
  const picked = items.find(([id]) => id === openItem)?.[1];
  return <>
    {picked && !floating ? <section className="sp-stack" aria-label={picked.name}>
      <div className="sp-flex">
        <button type="button" autoFocus className="sp-btn" onClick={() => { returnItem.current = openItem; setOpenItem(""); }}><ChevronLeft size={16} aria-hidden="true" />Back to Storage</button>
        <strong>{picked.name}</strong>
        <span className="muted">{picked.total.toLocaleString()} in total</span>
      </div>
      <StoragePlaces places={picked.places} />
    </section> : <>
    <div className="sp-flex between"><p className="muted">Items in containers on bases that members own.</p>{items.length > 12 && <SearchExpand value={query} onChange={setQuery} label="Search Item" width={220} />}</div>
    {data.truncated && <p className="sp-note">This guild stores more than the page can show. The totals below are incomplete.</p>}
    {!shown.length ? <EmptyState title="Nothing Found" text="No guild container holds this item." />
      : <div className="sp-gd-items">{shown.slice(0, 200).map(([id, item]) => <button type="button" className="sp-gd-item" key={id} ref={(button) => {
          if (button && returnItem.current === id) {
            returnItem.current = "";
            button.focus();
          }
        }} title={`Where Is ${item.name}?`} onClick={() => setOpenItem(id)}><GamePicture src={itemPictureUrl(id)} /><strong>{item.name}</strong><span className="sp-num muted">{item.total.toLocaleString()}</span></button>)}</div>}
    {shown.length > 200 && <p className="muted">Showing the first 200 items. Search to narrow the list.</p>}
    {picked && <Dialog title={picked.name} onClose={() => setOpenItem("")} width={460}><p className="muted">{picked.total.toLocaleString()} in total</p><StoragePlaces places={picked.places} /></Dialog>}
    </>}
  </>;
}

function StoragePlaces({ places }: { places: GuildStorageRow[] }) {
  return <dl className="guild-list sp-gd-places">{places.map((place, index) => <div key={index}><dt>{place.baseName || "Unnamed Base"}<small>{place.ownerName}</small></dt><dd className="guild-number">{place.quantity.toLocaleString()}</dd></div>)}</dl>;
}

function Landsraad({ guildId, revision, members }: SectionProps & { members: GuildPlayer[] }) {
  const load = useCallback(() => guildsApi.landsraad(guildId), [guildId]);
  const { data, error } = useSection(load, revision);
  if (!data || data.reason) return <SectionState error={error} loading={!data} reason={data?.reason} />;
  const contributors = members.filter((member) => member.contribution > 0).sort((a, b) => b.contribution - a.contribution);
  if (!data.rows.length && !contributors.length) return <EmptyState title="No Contributions" text="Nobody in this guild has contributed this term." />;
  return <div className="guild-columns">
    <section><h3>Contribution by House This Term</h3>{data.rows.length ? data.rows.map((row) => <House key={row.task_id} row={row} />) : <p className="muted">The game has not recorded a contribution for the guild itself.</p>}</section>
    <section><h3>Contribution by Member</h3><dl className="guild-list">{contributors.map((member) => <div key={member.playerId}><dt>{playerName(member)}</dt><dd className="guild-number">{Math.round(member.contribution).toLocaleString()}</dd></div>)}</dl></section>
  </div>;
}

function House({ row }: { row: GuildLandsraadRow }) {
  const picture = housePicture(row.house_name);
  return <div className="guild-house">{picture ? <img src={picture} alt="" /> : <span />}<div><span>House {row.display_name}</span><div className="guild-track"><i style={{ width: `${row.goal_amount ? Math.min(100, row.amount / row.goal_amount * 100) : 0}%` }} /></div></div>
    <span className="guild-number">{Math.round(row.amount).toLocaleString()} <span className="muted">/ {row.goal_amount.toLocaleString()}</span></span></div>;
}

const CHAT_LIMIT = 100;

function GuildChat({ guildId, revision, onOpenChat }: SectionProps & { onOpenChat?: () => void }) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => { const timer = window.setTimeout(() => setSearch(query.trim()), 300); return () => window.clearTimeout(timer); }, [query]);
  const load = useCallback(() => chatApi.history({ q: search, context: guildId, channel: "Guild", page: 0, limit: CHAT_LIMIT }), [guildId, search]);
  const { data, error } = useSection(load, revision);
  if (!data) return <SectionState error={error} loading />;
  // The chat filter also matches other ids that contain this one ("1" in "12").
  const rows: ChatRow[] = data.rows.filter((row) => row.context === guildId);
  if (!data.settings.enabled && !rows.length) return <EmptyState title="Chat History Is Off" text="Turn on chat history on the Chat page to record guild messages from then on.">{onOpenChat && <button type="button" className="sp-btn" onClick={onOpenChat}>Open Chat</button>}</EmptyState>;
  return <>
    <div className="guild-tools"><SearchExpand value={query} onChange={setQuery} label="Search Guild Chat" width={300} />{onOpenChat && <button type="button" className="sp-btn" onClick={onOpenChat}>Open Chat</button>}</div>
    {rows.length ? <div className="guild-chat">{rows.map((row) => <div key={row.id}><time dateTime={row.capturedAt}>{formatAbsoluteDateTime(row.capturedAt)}</time><b>{row.senderName || row.sender}</b><span>{row.text}</span></div>)}</div>
      : <EmptyState title="No Messages" text={search ? "No recorded message matches your search." : "No guild message has been recorded yet."} />}
  </>;
}

function GuildSettings({ info, guilds, memberLimit, inactive, busy, canRename, canDescribe, actions, onOpenSettings }: {
  info: GuildInfo; guilds: GuildInfo[]; memberLimit: number | null; inactive: GuildPlayer[]; busy: boolean; canRename: boolean; canDescribe: boolean; actions: GuildActions; onOpenSettings?: () => void;
}) {
  const { guild, members, leader } = info;
  // Null until edited, so a refresh never overwrites what is being typed.
  const [draftName, setName] = useState<string | null>(null);
  const [draftText, setText] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const name = draftName ?? guild.name, description = draftText ?? guild.description;
  // Only what changed is checked and sent, so an odd value set in the game never blocks the other field.
  const renamed = actions.permissions.edit && canRename && draftName !== null && name.trim() !== guild.name;
  const described = actions.permissions.edit && canDescribe && draftText !== null && description.trim() !== guild.description;
  const problem = renamed ? nameProblem(name, guild, guilds.map((entry) => entry.guild)) : "";
  const badText = described && hasUnsafeCharacters(description);
  async function save() {
    setError("");
    await actions.edit({ ...(renamed ? { name: name.trim() } : {}), ...(described ? { description: description.trim() } : {}) });
    setName(null);
    setText(null);
  }
  return <>
    <div className="sp-stack" data-stage="">
      <div><label className="sp-field"><span>Guild Name</span><input value={name} maxLength={64} disabled={busy || !actions.permissions.edit || !canRename} aria-invalid={Boolean(problem)} onChange={(event) => setName(event.target.value)} />
        {problem ? <small className="sp-bad" role="alert">{problem === "empty" ? "Enter a name." : problem === "taken" ? "Another guild already uses this name." : "Quotation marks, backslashes and line breaks are not allowed."}</small>
          : !canRename ? <small>This game version has no function to rename a guild.</small> : renamed && <small>The game blocks some names, such as well-known houses. The console cannot check that.</small>}</label></div>
      <div><label className="sp-field"><span>Description</span><textarea rows={3} value={description} maxLength={500} disabled={busy || !actions.permissions.edit || !canDescribe} aria-invalid={badText} onChange={(event) => setText(event.target.value)} />
        {badText ? <small className="sp-bad" role="alert">Quotation marks, backslashes and line breaks are not allowed.</small> : !canDescribe && <small>This game version has no function to change the description.</small>}</label></div>
      <div className="sp-form"><label className="sp-field"><span>Faction</span><input value={guild.faction} readOnly disabled /><small>Set in the game.</small></label>
        <label className="sp-field"><span>Leader</span><select value={leader?.playerId || ""} disabled={busy || !actions.permissions.rank || members.length <= (leader ? 1 : 0)} onChange={(event) => actions.transfer(event.target.value)}>{!leader && <option value="">No Leader</option>}{members.map((member) => <option key={member.playerId} value={member.playerId}>{playerName(member)}</option>)}</select><small>The current leader becomes an Officer.</small></label></div>
    </div>
    {error && <p className="sp-note bad" role="alert">{error}</p>}
    <div className="sp-flex"><RunButton className="sp-btn primary" busyLabel="Saving..." doneLabel="Saved" disabled={busy || Boolean(problem) || badText || (!renamed && !described)} run={save} onError={setError}><Save size={16} aria-hidden="true" />Save Guild</RunButton></div>
    <details className="sp-more"><summary>Inactive Members and Details</summary>
      <div className="sp-setting"><div><strong>Remove Inactive Members</strong><small>{inactive.length ? `${memberCount(inactive.length)} offline for 30 days or more. You review the list before anything is removed.` : "Nobody has been offline for 30 days or more."}</small></div><button type="button" className="sp-btn" disabled={busy || !actions.permissions.membership || !inactive.length} onClick={() => actions.remove(inactive)}>Review List</button></div>
      <div className="sp-setting"><div><strong>Member Limit</strong><small>{memberLimit ?? "Unknown"}</small></div>{onOpenSettings && <button type="button" className="sp-btn" onClick={onOpenSettings}>Open Settings</button>}</div>
      <div className="sp-setting"><div><strong>Guild ID</strong><small>{guild.id}</small></div><button type="button" className="sp-btn" onClick={() => void copyText(guild.id).then(() => setCopied(true), () => setCopied(false))}><Copy size={16} aria-hidden="true" />{copied ? "Copied" : "Copy"}</button></div>
    </details>
    <div className="sp-setting sp-gd-danger"><div><strong>Disband Guild</strong><small>{memberCount(members.length).toLowerCase()} lose the guild for good. Characters keep their items, bases and vehicles.</small></div><button type="button" className="sp-btn danger" disabled={busy || !actions.permissions.disband} onClick={actions.disband}><Trash2 size={16} aria-hidden="true" />Disband Guild</button></div>
  </>;
}
