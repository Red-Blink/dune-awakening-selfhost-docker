import { downloadCsv } from "../../lib/csv";
import { ArrowLeftRight, ChevronLeft, ChevronRight, Download, History, Mail, Pencil, Plus, RefreshCw, Search, Shield, Trash2, UserMinus, UserPlus, Users, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { guildsApi, type GuildDirectory, type GuildInvite, type GuildOverview, type GuildPlayer } from "../../api/guilds";
import { Actions, Avatar, Empty, Expand, MenuButton, PageHead, SearchExpand, Skeleton, Stat, TrendChart, openable, toast, type MenuItem } from "../../spatial";
import { AddMembersDialog, AssignDialog, DisbandDialog, InviteDialog, RemoveDialog, TransferDialog } from "./GuildDialogs";
import { GuildPage, describeChange, type GuildActions, type GuildLinks } from "./GuildPage";
import { GuildCrest, SlotStrip, blockLabel, memberCount } from "./GuildParts";
import { LEADER_ROLE, MEMBER_ROLE, buildGuilds, daysAway, filterGuilds, joinBlock, lastSeenMs, playerName, playersById, rankLabel, type GuildFilter, type GuildInfo, type GuildIssue, type GuildSort } from "./guildModel";
import { formatAbsoluteDateTime, errorText } from "../../lib/display";
import { useFloatingFrame } from "../../skins/frame";
import "./guilds.css";

type GuildsPanelProps = GuildLinks & { onError: (text: string) => void };

const READ_ONLY = { edit: false, membership: false, rank: false, disband: false };
const REFRESH_MS = 15_000;
const PAGE_SIZE = 50;
const RELOG_NOTE = "Online players may need to relog before the change appears in the game.";
const ISSUES: { id: GuildIssue; label: string }[] = [
  { id: "leaderless", label: "Without a Leader" },
  { id: "inactive", label: "With an Inactive Leader" },
  { id: "full", label: "Full" }
];
const SORTS: { sort: GuildSort; label: string }[] = [
  { sort: "name", label: "Guild" }, { sort: "faction", label: "Faction" }, { sort: "members", label: "Members" }, { sort: "online", label: "Online" }, { sort: "activity", label: "Last Activity" }
];
const START_FILTER: GuildFilter = { query: "", faction: "", issue: "", sort: "name", descending: false };

type DialogState =
  | { type: "add" | "disband"; guildId: string }
  | { type: "transfer"; guildId: string; playerId?: string }
  | { type: "remove"; guildId: string; players: GuildPlayer[] }
  | { type: "invite"; invite: GuildInvite; name: string; accept: boolean }
  | { type: "assign"; player: GuildPlayer };
type Message = { text: string; undo?: () => Promise<unknown> };

const shortWhen = (value: string) => {
  const at = new Date(value), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(value).setHours(0, 0, 0, 0)) / 86_400_000);
  if (Number.isNaN(+at)) return "";
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return `${days === 0 ? "Today" : days === 1 ? "Yesterday" : at.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
};

export function GuildsPanel({ onError, ...links }: GuildsPanelProps) {
  const [directory, setDirectory] = useState<GuildDirectory | null>(null);
  const [overview, setOverview] = useState<GuildOverview | null>(null);
  const [loadError, setLoadError] = useState("");
  const [filter, setFilter] = useState(START_FILTER);
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState("");
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const panel = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const returnTo = useRef("");
  const floating = useFloatingFrame();
  // The pressed card. In the floating frame the guild grows out of it.
  const [origin, setOrigin] = useState<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    try {
      const next = await guildsApi.directory();
      if (request.current !== id) return true;
      setDirectory(next);
      setLoadError("");
    } catch (error) {
      if (request.current === id) setLoadError(errorText(error));
      return false;
    }
    return true;
  }, []);

  // The numbers on the cards are an extra: without them the page still works.
  useEffect(() => {
    let current = true;
    guildsApi.overview().then((next) => { if (current) setOverview(next); }, () => { if (current) setOverview((old) => old || { guilds: {}, days: 14, changes: [] }); });
    return () => { current = false; };
  }, [revision]);

  useEffect(() => {
    let timer: number | undefined;
    let stopped = false;
    const tick = async () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== "hidden") await load();
      window.clearTimeout(timer);
      if (!stopped) timer = window.setTimeout(() => void tick(), REFRESH_MS);
    };
    const onVisible = () => { if (document.visibilityState === "visible") void tick(); };
    void tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => { stopped = true; request.current += 1; window.clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [load]);

  const guilds = useMemo(() => directory ? buildGuilds(directory) : [], [directory]);
  const players = useMemo(() => directory ? playersById(directory) : new Map<string, GuildPlayer>(), [directory]);
  const filtered = useMemo(() => filterGuilds(guilds, filter), [guilds, filter]);
  const allPlayers = directory?.players || [];
  const memberLimit = directory?.memberLimit ?? null;
  const permissions = directory?.permissions ?? READ_ONLY;
  const open = guilds.find((info) => info.guild.id === openId);

  // Throws on failure, so a dialog can stay open and show the reason.
  async function change(run: () => Promise<unknown>, next?: Message) {
    setBusy(true);
    onError("");
    try {
      await run();
      await load();
      setRevision((value) => value + 1);
      if (next) {
        const { undo } = next;
        toast(next.text, { undo: undo && (() => change(undo)) });
      }
    } finally {
      setBusy(false);
    }
  }

  // For actions without a dialog of their own.
  function changeNow(run: () => Promise<unknown>, next: Message) {
    change(run, next).catch((error) => { onError(errorText(error)); void load(); });
  }

  const nameList = (list: GuildPlayer[]) => list.length === 1 ? playerName(list[0]) : memberCount(list.length);
  const withRelog = (text: string, list: GuildPlayer[]) => list.some((player) => player.online) ? `${text} ${RELOG_NOTE}` : text;

  function groupByRole(list: GuildPlayer[]) {
    const groups = new Map<number, string[]>();
    for (const player of list) groups.set(player.roleId, [...(groups.get(player.roleId) || []), player.playerId]);
    return [...groups];
  }

  function setRank(guildId: string, list: GuildPlayer[], roleId: number) {
    const affected = list.filter((player) => player.roleId !== roleId);
    if (!affected.length) { toast("No rank had to change.", { tone: "info" }); return; }
    changeNow(() => guildsApi.setRank(guildId, affected.map((player) => player.playerId), roleId), {
      text: withRelog(`Rank of ${nameList(affected)} set to ${rankLabel(roleId)}.`, affected),
      undo: async () => { for (const [role, ids] of groupByRole(affected)) await guildsApi.setRank(guildId, ids, role); }
    });
  }

  function saveGuild({ guild }: GuildInfo, changes: { name?: string; description?: string }) {
    return change(() => guildsApi.edit(guild.id, changes), { text: changes.name ? `Renamed to ${changes.name}.` : "Description saved.",
      undo: () => guildsApi.edit(guild.id, { ...(changes.name !== undefined ? { name: guild.name } : {}), ...(changes.description !== undefined ? { description: guild.description } : {}) }) });
  }

  function openGuild(id: string, from?: HTMLElement) {
    if (from) { returnTo.current = id; setOrigin(from); }
    setOpenId(id);
  }

  useEffect(() => {
    if (floating) return;
    if (open) {
      back.current?.focus({ preventScroll: true });
      back.current?.scrollIntoView?.({ block: "start" });
    } else if (returnTo.current) {
      const card = panel.current?.querySelector<HTMLElement>(`[data-guild="${CSS.escape(returnTo.current)}"]`);
      (card || panel.current)?.focus();
      returnTo.current = "";
    }
  }, [open?.guild.id]);

  const unsupported = directory && directory.capabilities.guilds !== true;
  const known = Boolean(directory && !unsupported);
  const position = filtered.findIndex(({ info }) => info.guild.id === openId);
  const previousId = position > 0 ? filtered[position - 1].info.guild.id : undefined;
  const nextId = position >= 0 ? filtered[position + 1]?.info.guild.id : undefined;
  const actions: GuildActions | null = open ? {
    permissions,
    add: () => setDialog({ type: "add", guildId: openId }),
    edit: (changes) => saveGuild(open, changes),
    disband: () => setDialog({ type: "disband", guildId: openId }),
    transfer: (playerId) => setDialog({ type: "transfer", guildId: openId, playerId }),
    remove: (list) => setDialog({ type: "remove", guildId: openId, players: list }),
    setRank: (list, roleId) => setRank(openId, list, roleId)
  } : null;

  async function refresh() {
    if (!(await load())) return;
    setRevision((value) => value + 1);
    toast("Guilds Refreshed");
  }

  const patchFilter = (next: Partial<GuildFilter>) => { setFilter({ ...filter, ...next }); setPage(0); };
  const factions = [...new Set(guilds.map((info) => info.guild.faction))].sort();
  const guildPage = () => open && actions && <GuildPage key={open.guild.id} info={open} guilds={guilds} players={players} memberLimit={memberLimit} busy={busy} revision={revision} actions={actions} links={links}
        canRename={Boolean(directory?.capabilities.guildRename)} canDescribe={Boolean(directory?.capabilities.guildDescription)}
      previousId={previousId} nextId={nextId} onOpenGuild={openGuild} />;
  const issues = ISSUES.map((issue) => ({ ...issue, count: guilds.filter((info) => info.issues.includes(issue.id)).length })).filter((issue) => issue.count || issue.id === filter.issue);
  const filters: (MenuItem | false)[] = [
    ...(known && guilds.length > 1 ? [{ heading: "Sort by" }, ...SORTS.map(({ sort, label }) => ({ label: `${label}${filter.sort === sort ? (filter.descending ? " ↓" : " ↑") : ""}`, checked: filter.sort === sort,
      run: () => patchFilter({ sort, descending: filter.sort === sort ? !filter.descending : sort !== "name" && sort !== "faction" }) }))] : []),
    ...(known && factions.length > 1 ? ["-" as const, { heading: "Faction" }, ...["", ...factions].map((faction) => ({ label: faction || "All Factions", checked: filter.faction === faction, run: () => patchFilter({ faction }) }))] : []),
    ...(known && issues.length ? ["-" as const, { heading: "Needs Attention" }, ...issues.map((issue) => ({ label: `${issue.label} (${issue.count})`, checked: filter.issue === issue.id, run: () => patchFilter({ issue: filter.issue === issue.id ? "" as const : issue.id }) }))] : [])
  ];
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const shown = filtered.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  const narrowed = Boolean(filter.query.trim() || filter.faction || filter.issue);

  return <section className="sp-stack sp-gd" ref={panel} tabIndex={-1}>
    {(floating || !open) && <PageHead title="Guilds" intro="Who belongs together, who leads and what they own.">
      <Actions secondary={floating ? known && <SearchExpand value={filter.query} onChange={(query) => patchFilter({ query })} label="Search Guild or Member" /> : <>
        <button type="button" className="sp-btn" onClick={() => void refresh()}><RefreshCw size={16} aria-hidden="true" />Refresh</button>
        {known && <button type="button" className="sp-btn" disabled={!filtered.length} onClick={() => exportCsv(filtered.map(({ info }) => info))}><Download size={16} aria-hidden="true" />Export Guild List</button>}
      </>}
        primary={known && guilds.length > 0 && <MenuButton className="primary" icon={Plus} text="Add Members" label="Choose a Guild" disabled={busy || !permissions.membership}
          items={guilds.map((info) => ({ label: info.guild.name, icon: Shield, note: info.issues.includes("full") ? "Every member slot is taken" : memberCount(info.members.length), disabled: info.issues.includes("full"), run: () => setDialog({ type: "add", guildId: info.guild.id }) }))} />}
        more={floating ? [{ label: "Refresh", icon: RefreshCw, run: () => void refresh() },
          known && { label: "Export Guild List", note: "CSV", icon: Download, disabled: !filtered.length, run: () => exportCsv(filtered.map(({ info }) => info)) }, filters.length > 0 && "-", ...filters] : undefined} />
    </PageHead>}
    {loadError && <p className="sp-note bad" role="alert">{directory ? "The list could not be refreshed and may be out of date." : ""} {loadError}</p>}
    {!directory && !loadError && <Skeleton kinds={["cards"]} label="Loading Guilds" />}
    {unsupported && <div className="sp-card"><Empty icon={Shield} title="Guilds Are Not Available Yet">{directory.reason || "The database does not have the required tables."}</Empty></div>}
    {known && (floating || !open) && <>
      {!floating && <div className="sp-flex sp-gd-filters">
        <SearchExpand value={filter.query} onChange={(query) => patchFilter({ query })} label="Search Guild or Member" />
        {filters.length > 0 && <MenuButton text="Sort and Filter" items={filters} />}
      </div>}
      {(filter.faction || filter.issue) && <div className="sp-flex"><span className="muted">Showing {filtered.length} of {guilds.length}: {[filter.faction, issues.find((issue) => issue.id === filter.issue)?.label].filter(Boolean).join(", ")}</span><button type="button" className="sp-btn ghost sm" onClick={() => { setFilter(START_FILTER); setPage(0); }}>Reset Filters</button></div>}
      <div className="sp-gd-grid">{shown.length ? shown.map(({ info, hit }) => <GuildCard key={info.guild.id} info={info} hit={hit} overview={overview} memberLimit={memberLimit} onOpen={openGuild} />)
        : <div className="sp-card sp-gd-none">{narrowed ? <Empty icon={Search} title="No Guilds Found">Search for a guild, a faction or a member.</Empty> : <Empty icon={Shield} title="No Guilds Yet">Players create guilds in the game. The first one appears here within seconds.</Empty>}</div>}</div>
      {pages > 1 && <div className="sp-flex between"><span className="muted">{current * PAGE_SIZE + 1}–{current * PAGE_SIZE + shown.length} of {filtered.length}</span><div className="sp-flex">
        <button type="button" className="sp-btn square sm" aria-label="Previous Page" disabled={!current} onClick={() => setPage(current - 1)}><ChevronLeft size={16} aria-hidden="true" /></button><span className="sp-num">{current + 1} / {pages}</span>
        <button type="button" className="sp-btn square sm" aria-label="Next Page" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}><ChevronRight size={16} aria-hidden="true" /></button></div></div>}
      <div className="sp-cols">
        <RecentChanges overview={overview} guilds={guilds} players={players} />
        <WithoutGuild players={allPlayers.filter((player) => !player.guildId && player.name)} invites={directory?.invites || []} guilds={guilds} byId={players} memberLimit={memberLimit} busy={busy || !permissions.membership}
          onAdd={(player, guildId) => changeNow(() => guildsApi.addMembers(guildId, [player.playerId], MEMBER_ROLE), { text: withRelog(`Added ${playerName(player)}.`, [player]), undo: () => guildsApi.removeMembers(guildId, [player.playerId]) })}
          onAssign={(player) => setDialog({ type: "assign", player })}
          onAccept={(invite, name) => setDialog({ type: "invite", invite, name, accept: true })}
          onWithdraw={(invite, name) => setDialog({ type: "invite", invite, name, accept: false })} />
      </div>
    </>}
    {open && actions && floating && <Expand origin={origin} label={open.guild.name} width={900} height={700} className="sp-gd" onClose={() => { returnTo.current = ""; setOpenId(""); }} header={<GuildCrest info={open} />}>{guildPage()}</Expand>}
    {open && actions && !floating && <section className="sp-stack sp-card sp-gd-detail" aria-label={open.guild.name}>
      <div className="sp-flex sp-gd-nav">
        <button type="button" ref={back} className="sp-btn" onClick={() => setOpenId("")}><ChevronLeft size={16} aria-hidden="true" />Back to Guilds</button>
        <GuildCrest info={open} />
        {(previousId || nextId) && <div className="sp-flex sp-gd-paging">
          <button type="button" className="sp-btn ghost sm" disabled={!previousId || busy} onClick={() => previousId && openGuild(previousId)}><ChevronLeft size={16} aria-hidden="true" />Previous Guild</button>
          <button type="button" className="sp-btn ghost sm" disabled={!nextId || busy} onClick={() => nextId && openGuild(nextId)}>Next Guild<ChevronRight size={16} aria-hidden="true" /></button>
        </div>}
        <button type="button" className="sp-btn sp-push" disabled={busy} onClick={() => void refresh()}><RefreshCw size={16} aria-hidden="true" />Refresh</button>
      </div>
      {guildPage()}
    </section>}
    {renderDialog()}
  </section>;

  function renderDialog() {
    if (!dialog) return null;
    const close = () => setDialog(null);
    if (dialog.type === "invite") {
      const { invite, name, accept } = dialog;
      const guild = guilds.find(({ guild }) => guild.id === invite.guildId)?.guild;
      if (!guild || !permissions.membership) return null;
      return <InviteDialog player={name} guild={guild.name} accept={accept} onClose={close}
        onSubmit={() => accept
          ? change(() => guildsApi.acceptInvite(invite.guildId, invite.id), { text: `${name} joined the guild. ${RELOG_NOTE}` })
          : change(() => guildsApi.withdrawInvite(invite.guildId, invite.id), { text: `The invite of ${name} was withdrawn.` })} />;
    }
    if (dialog.type === "assign") {
      if (!permissions.membership) return null;
      const { player } = dialog;
      return <AssignDialog player={player} guilds={guilds} memberLimit={memberLimit} onClose={close} onSubmit={(guildId) => change(() => guildsApi.addMembers(guildId, [player.playerId], MEMBER_ROLE), {
        text: withRelog(`Added ${playerName(player)}.`, [player]), undo: () => guildsApi.removeMembers(guildId, [player.playerId]) })} />;
    }
    const info = guilds.find((entry) => entry.guild.id === dialog.guildId);
    if (!info) return null;
    if ((dialog.type === "add" || dialog.type === "remove") && !permissions.membership) return null;
    if (dialog.type === "disband" && !permissions.disband) return null;
    if (dialog.type === "transfer" && !permissions.rank) return null;
    const { guild } = info;
    switch (dialog.type) {
      case "add": return <AddMembersDialog info={info} players={allPlayers} guilds={guilds} memberLimit={memberLimit} onClose={close} onSubmit={(list, roleId) => {
        const ids = list.map((player) => player.playerId);
        return change(() => guildsApi.addMembers(guild.id, ids, roleId), { text: withRelog(`Added ${nameList(list)}.`, list), undo: () => guildsApi.removeMembers(guild.id, ids) });
      }} />;
      case "remove": return <RemoveDialog info={info} players={dialog.players} onClose={close} onSubmit={(list) => change(() => guildsApi.removeMembers(guild.id, list.map((player) => player.playerId)), {
        text: withRelog(`Removed ${nameList(list)}.`, list),
        undo: async () => { for (const [role, ids] of groupByRole(list)) await guildsApi.addMembers(guild.id, ids, role > MEMBER_ROLE ? role : MEMBER_ROLE); }
      })} />;
      case "transfer": return <TransferDialog info={info} initialId={dialog.playerId} onClose={close} onSubmit={(player) => change(() => guildsApi.setRank(guild.id, [player.playerId], LEADER_ROLE), {
        text: withRelog(`${playerName(player)} is now the leader.`, info.leader ? [player, info.leader] : [player]) })} />;
      case "disband": return <DisbandDialog info={info} onClose={close} onSubmit={() => change(() => guildsApi.disband(guild.id, "DISBAND GUILD"), { text: `${guild.name} was disbanded.` }).then(() => setOpenId(""))} />;
    }
  }
}

function GuildCard({ info, hit, overview, memberLimit, onOpen }: { info: GuildInfo; hit?: GuildPlayer; overview: GuildOverview | null; memberLimit: number | null; onOpen: (id: string, from: HTMLElement) => void }) {
  const floating = useFloatingFrame();
  const { guild, members, leader, issues } = info;
  const numbers = overview?.guilds[guild.id];
  const online = numbers?.online && numbers.online.length > 1 ? numbers.online : null;
  const unknown = overview ? "–" : "…";
  const faces = [...members].sort((a, b) => b.roleId - a.roleId || Number(b.online) - Number(a.online));
  return <article data-guild={guild.id} className="sp-card sp-gd-card" {...openable((from) => onOpen(guild.id, from), guild.name)}>
    <GuildCrest info={info} />
    <p className="sp-gd-note">{hit ? <>Member: {playerName(hit)}</> : leader && issues.includes("inactive") ? <span className="sp-warn">Leader inactive for {daysAway(leader)} days.</span> : guild.description || <span className="muted">No description yet.</span>}</p>
    <div className="sp-gd-stats"><Stat label="Members" value={members.length} note={`${info.online} online`} /><Stat label="Bases" value={numbers?.bases ?? unknown} /><Stat label="Storage" value={numbers?.itemTypes ?? unknown} note="item types" /></div>
    {online ? <div className="sp-stack-s"><div className="sp-flex between sp-small"><span className="muted">Members Online, Last {online.length} Days</span><span className="sp-num">Peak {Math.max(...online)}</span></div><TrendChart values={online} height={floating ? 72 : 46} label={`Members online, last ${online.length} days`} /></div>
      : <div className="sp-stack-s"><div className="sp-flex between sp-small"><span className="muted">Member Slots</span><span className="sp-num">{memberLimit ? `${members.length} of ${memberLimit}` : memberCount(members.length)}</span></div><SlotStrip members={members} limit={memberLimit} /></div>}
    <div className="sp-gd-faces">{faces.slice(0, 7).map((member) => <span key={member.playerId} className={member.online ? "on" : ""} title={playerName(member)}><Avatar name={playerName(member)} /></span>)}{faces.length > 7 && <span className="muted sp-small">+{faces.length - 7}</span>}</div>
  </article>;
}

const changeIcon = (action: string): LucideIcon => /^add-member|accept-invite/.test(action) ? UserPlus : /^remove-member/.test(action) ? UserMinus : action === "withdraw-invite" ? Mail : action === "edit" ? Pencil : action === "disband" ? Trash2 : /rank|promote|demote/.test(action) ? Shield : ArrowLeftRight;

function RecentChanges({ overview, guilds, players }: { overview: GuildOverview | null; guilds: GuildInfo[]; players: Map<string, GuildPlayer> }) {
  const [all, setAll] = useState(false);
  const changes = overview?.changes || [];
  return <section className="sp-card"><div className="sp-card-head"><History size={18} aria-hidden="true" /><h2>Recent Changes</h2></div>
    {changes.length ? <div className="sp-stack">{changes.slice(0, all ? undefined : 5).map((change, index) => { const Icon = changeIcon(change.action); return <div className="sp-gd-log" key={`${change.at}-${index}`}><Icon size={18} aria-hidden="true" /><span>{describeChange(change, players, guilds.find((info) => info.guild.id === change.guildId)?.guild.name || "a former guild")}</span><small title={formatAbsoluteDateTime(change.at)}>{shortWhen(change.at)}</small></div>; })}
      {changes.length > 5 && <button type="button" className="sp-btn ghost sm sp-gd-all" onClick={() => setAll(!all)}>{all ? "Show Less" : "Show All"}</button>}</div>
      : <p className="muted">{overview ? "Changes made in this console appear here." : <span className="loading-dots">Loading</span>}</p>}
  </section>;
}

const FREE_LIMIT = 200;
const MENU_GUILDS = 12;

function WithoutGuild({ players, invites, guilds, byId, memberLimit, busy, onAdd, onAssign, onAccept, onWithdraw }: {
  players: GuildPlayer[]; invites: GuildInvite[]; guilds: GuildInfo[]; byId: Map<string, GuildPlayer>; memberLimit: number | null; busy: boolean;
  onAdd: (player: GuildPlayer, guildId: string) => void; onAssign: (player: GuildPlayer) => void; onAccept: (invite: GuildInvite, name: string) => void; onWithdraw: (invite: GuildInvite, name: string) => void;
}) {
  const [query, setQuery] = useState("");
  const text = query.trim().toLocaleLowerCase();
  const shown = players.filter((player) => !text || player.name.toLocaleLowerCase().includes(text)).sort((a, b) => lastSeenMs(b) > lastSeenMs(a) ? 1 : lastSeenMs(b) < lastSeenMs(a) ? -1 : a.name.localeCompare(b.name));
  // One row per character: an open invite and the other guilds share its menu.
  const invitedIds = [...new Set(invites.map((invite) => invite.playerId))].filter((id) => !text || playerName(byId.get(id)).toLocaleLowerCase().includes(text));
  const rows = [...invitedIds.map((id) => ({ id, player: byId.get(id), invites: invites.filter((invite) => invite.playerId === id) })),
    ...shown.filter((player) => !invitedIds.includes(player.playerId)).map((player) => ({ id: player.playerId, player: player as GuildPlayer | undefined, invites: [] as GuildInvite[] }))];
  return <section className="sp-card"><div className="sp-card-head"><Users size={18} aria-hidden="true" /><h2>Without a Guild</h2>{players.length > 8 && <span className="sp-push"><SearchExpand value={query} onChange={setQuery} label="Search Character" width={200} /></span>}</div>
    {rows.length ? <div className="sp-gd-freelist">{rows.slice(0, FREE_LIMIT).map(({ id, player, invites: open }) => {
      const name = playerName(player), free = Boolean(player && !player.guildId);
      const invited = open.map((invite) => ({ invite, info: guilds.find((entry) => entry.guild.id === invite.guildId) }));
      const others = free ? guilds.filter((info) => !open.some((invite) => invite.guildId === info.guild.id)) : [];
      const items: MenuItem[] = invited.flatMap(({ invite, info }) => {
        const block = info && player ? joinBlock(player, info, memberLimit) : "", guild = info?.guild.name || "Unknown Guild";
        return [{ label: "Accept for Player", icon: UserPlus, note: block ? `${guild}: ${blockLabel(block)}` : `Joins ${guild} as Member`, disabled: Boolean(block) || !player || !info, run: () => onAccept(invite, name) }, { label: "Withdraw Invite", icon: UserMinus, note: guild, disabled: !info, danger: true, run: () => onWithdraw(invite, name) }];
      });
      if (items.length && others.length) items.push("-");
      if (player && others.length > MENU_GUILDS) items.push({ label: "Add to a Guild…", icon: UserPlus, run: () => onAssign(player) });
      else if (player) items.push(...others.map((info): MenuItem => { const block = joinBlock(player, info, memberLimit); return { label: `Add to ${info.guild.name}`, icon: UserPlus, note: block ? blockLabel(block) : undefined, disabled: Boolean(block), run: () => onAdd(player, info.guild.id) }; }));
      const note = open.length > 1 ? `Invited to ${open.length} guilds` : open.length ? `Invited to ${invited[0].info?.guild.name || "an unknown guild"} by ${playerName(byId.get(open[0].senderId))}` : `Level ${player?.level || "–"}`;
      return <div className="sp-cell" key={id}><Avatar name={name} /><div><strong data-no-translate>{name}</strong><small>{note}</small></div><MenuButton className="sm sp-push" icon={open.length ? Mail : UserPlus} label={open.length ? `Invite of ${name}` : `Add ${name} to a Guild`} disabled={busy || !items.length} items={items} /></div>;
    })}</div> : <p className="muted">{text ? "No character has this name." : "Every character belongs to a guild."}</p>}
    {rows.length > FREE_LIMIT && <p className="muted sp-small">Showing the first 200 characters. Search to narrow the list.</p>}
  </section>;
}

function exportCsv(guilds: GuildInfo[]) {
  const rows = [["Guild ID", "Guild", "Faction", "Leader", "Members", "Online"], ...guilds.map((info) => [info.guild.id, info.guild.name, info.guild.faction, info.leader ? playerName(info.leader) : "", info.members.length, info.online])];
  downloadCsv("guilds.csv", rows);
}
