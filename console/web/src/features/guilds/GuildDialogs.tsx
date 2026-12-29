import { ArrowRight, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { SegmentedControl } from "../../components/common/SegmentedControl";
import { GuildDialog, Faction, JoinBlockLabel, agoLabel, memberCount } from "./GuildParts";
import { LEADER_ROLE, MEMBER_ROLE, OFFICER_ROLE, daysAway, isInactive, joinBlock, lastSeenMs, playerName, rankLabel, rankOf, type GuildInfo, type GuildPlayer } from "./guildModel";

// Runs an action and keeps the dialog open with the reason when it fails.
function useSubmit(onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(run: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await run();
      onDone();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
    }
  }
  return { busy, error, submit };
}

const MAX_CANDIDATES = 50;

export function AddMembersDialog({ info, players, guilds, memberLimit, onClose, onSubmit }: {
  info: GuildInfo; players: GuildPlayer[]; guilds: GuildInfo[]; memberLimit: number | null; onClose: () => void;
  onSubmit: (players: GuildPlayer[], roleId: number) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [role, setRole] = useState(String(MEMBER_ROLE));
  const { busy, error, submit } = useSubmit(onClose);
  const free = memberLimit ? Math.max(0, memberLimit - info.members.length) : Infinity;
  const names = useMemo(() => new Map(guilds.map((entry) => [entry.guild.id, entry.guild.name])), [guilds]);
  const candidates = useMemo(() => {
    const text = query.trim().toLocaleLowerCase();
    return players
      .filter((player) => player.name && player.guildId !== info.guild.id && (text ? player.name.toLocaleLowerCase().includes(text) : !player.guildId))
      .map((player) => ({ player, block: joinBlock(player, info, memberLimit) }))
      .sort((a, b) => Number(Boolean(a.block)) - Number(Boolean(b.block)) || lastSeenMs(b.player) - lastSeenMs(a.player) || a.player.name.localeCompare(b.player.name));
  }, [players, info, memberLimit, query]);
  const chosen = players.filter((player) => picked.has(player.playerId));

  function toggle(id: string) {
    setPicked((current) => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; });
  }

  return <GuildDialog title={`Add Members to ${info.guild.name}`} wide busy={busy} error={error} onClose={onClose}
    actions={<button type="button" className="sp-btn primary" disabled={busy || !chosen.length || chosen.length > free} onClick={() => void submit(() => onSubmit(chosen, Number(role)))}>{busy ? "Adding..." : "Add to Guild"}</button>}>
    <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search Character" aria-label="Search Character" />
    <div className="guild-pick">
      {candidates.slice(0, MAX_CANDIDATES).map(({ player, block }) => <label key={player.playerId} className={block ? "blocked" : ""}>
        <input type="checkbox" checked={picked.has(player.playerId)} disabled={busy || Boolean(block) || (!picked.has(player.playerId) && picked.size >= free)} onChange={() => toggle(player.playerId)} />
        <span><b>{player.name}</b><small><Faction faction={player.faction} /> · Level {player.level} · {agoLabel(player)}</small></span>
        <JoinBlockLabel block={block} guildName={names.get(player.guildId)} />
      </label>)}
      {!candidates.length && <p className="muted">{query.trim() ? "No character has this name." : "Every character is already in a guild."}</p>}
    </div>
    {candidates.length > MAX_CANDIDATES && <p className="muted">Showing the first 50 characters. Search to narrow the list.</p>}
    <div className="guild-dialog-row"><span className="muted">Add As</span>
      <SegmentedControl name="guild-add-role" ariaLabel="Rank for the new members" value={role} onChange={setRole} disabled={busy}
        options={[{ value: String(MEMBER_ROLE), label: "Member" }, { value: String(OFFICER_ROLE), label: "Officer" }]} />
      <span className="muted guild-dialog-count">{chosen.length} Selected{Number.isFinite(free) && <> · {free - chosen.length} Slots Stay Free</>}</span>
    </div>
  </GuildDialog>;
}

export function TransferDialog({ info, initialId, onClose, onSubmit }: { info: GuildInfo; initialId?: string; onClose: () => void; onSubmit: (player: GuildPlayer) => Promise<void> }) {
  const candidates = useMemo(() => info.members.filter((member) => rankOf(member.roleId) !== LEADER_ROLE)
    .sort((a, b) => rankOf(b.roleId) - rankOf(a.roleId) || lastSeenMs(b) - lastSeenMs(a)), [info]);
  const [id, setId] = useState(initialId || candidates[0]?.playerId || "");
  const { busy, error, submit } = useSubmit(onClose);
  const next = candidates.find((member) => member.playerId === id);
  return <GuildDialog title="Transfer Leadership" busy={busy} error={error} onClose={onClose}
    actions={<button type="button" className="sp-btn primary" disabled={busy || !next} onClick={() => next && void submit(() => onSubmit(next))}>{busy ? "Transferring..." : "Transfer Leadership"}</button>}>
    <label className="guild-field">New Leader
      <select value={id} disabled={busy} onChange={(event) => setId(event.target.value)}>
        {candidates.map((member) => <option key={member.playerId} value={member.playerId}>{playerName(member)} ({rankLabel(member.roleId)}, {agoLabel(member)})</option>)}
      </select>
    </label>
    {next && <div className="guild-swap">
      <div><small>Now</small><b>{info.leader ? playerName(info.leader) : "No Leader"}</b></div>
      <ArrowRight size={18} aria-hidden="true" />
      <div><small>After</small><b>{playerName(next)}</b>{info.leader && <span className="muted">{playerName(info.leader)} becomes Officer</span>}</div>
    </div>}
    {next && isInactive(next) && <p className="guild-warning"><TriangleAlert size={16} aria-hidden="true" />{playerName(next)} has been offline for {daysAway(next)} days.</p>}
  </GuildDialog>;
}

export function RemoveDialog({ info, players, onClose, onSubmit }: { info: GuildInfo; players: GuildPlayer[]; onClose: () => void; onSubmit: (players: GuildPlayer[]) => Promise<void> }) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(players.map((player) => player.playerId)));
  const { busy, error, submit } = useSubmit(onClose);
  const chosen = players.filter((player) => picked.has(player.playerId));
  const single = players.length === 1;
  return <GuildDialog title={single ? `Remove ${playerName(players[0])}?` : "Remove Members"} busy={busy} error={error} onClose={onClose}
    actions={<button type="button" className="sp-btn danger" disabled={busy || !chosen.length} onClick={() => void submit(() => onSubmit(chosen))}>{busy ? "Removing..." : single ? "Remove Member" : `Remove ${memberCount(chosen.length)}`}</button>}>
    <p>{single ? "This player leaves" : "These players leave"} {info.guild.name} right away. Characters, bases and vehicles are not touched.</p>
    {!single && <div className="guild-pick">{players.map((player) => <label key={player.playerId}>
      <input type="checkbox" checked={picked.has(player.playerId)} disabled={busy} onChange={() => setPicked((current) => { const next = new Set(current); if (!next.delete(player.playerId)) next.add(player.playerId); return next; })} />
      <span><b>{playerName(player)}</b><small>{rankLabel(player.roleId)}</small></span><span className="muted">{agoLabel(player)}</span>
    </label>)}</div>}
  </GuildDialog>;
}

export function AssignDialog({ player, guilds, memberLimit, onClose, onSubmit }: { player: GuildPlayer; guilds: GuildInfo[]; memberLimit: number | null; onClose: () => void; onSubmit: (guildId: string) => Promise<void> }) {
  const [id, setId] = useState("");
  const { busy, error, submit } = useSubmit(onClose);
  const options = useMemo(() => guilds.map((info) => ({ info, block: joinBlock(player, info, memberLimit) }))
    .sort((a, b) => Number(Boolean(a.block)) - Number(Boolean(b.block)) || a.info.guild.name.localeCompare(b.info.guild.name)), [guilds, player, memberLimit]);
  return <GuildDialog title={`Add ${playerName(player)} to a Guild`} busy={busy} error={error} onClose={onClose}
    actions={<button type="button" className="sp-btn primary" disabled={busy || !id} onClick={() => void submit(() => onSubmit(id))}>{busy ? "Adding..." : "Add as Member"}</button>}>
    <div className="guild-pick">{options.map(({ info, block }) => <label key={info.guild.id} className={block ? "blocked" : ""}>
      <input type="radio" name="guild-assign" checked={id === info.guild.id} disabled={busy || Boolean(block)} onChange={() => setId(info.guild.id)} />
      <span><b>{info.guild.name}</b><small><Faction faction={info.guild.faction} /> · {memberCount(info.members.length)}</small></span><JoinBlockLabel block={block} />
    </label>)}{!options.length && <p className="muted">There are no guilds yet.</p>}</div>
  </GuildDialog>;
}

export function InviteDialog({ player, guild, accept, onClose, onSubmit }: {
  player: string; guild: string; accept: boolean; onClose: () => void; onSubmit: () => Promise<void>;
}) {
  const { busy, error, submit } = useSubmit(onClose);
  return <GuildDialog title={accept ? "Accept Guild Invite?" : "Withdraw Guild Invite?"} busy={busy} error={error} onClose={onClose}
    actions={<button type="button" className={accept ? "sp-btn primary" : "sp-btn danger"} disabled={busy} onClick={() => void submit(onSubmit)}>
      {accept ? "Accept Invite" : "Withdraw Invite"}
    </button>}>
    <p>{accept
      ? <><strong data-no-translate>{player}</strong> will join <strong data-no-translate>{guild}</strong> as a Member.</>
      : <><strong data-no-translate>{player}</strong> will need a new invite to join <strong data-no-translate>{guild}</strong>.</>}</p>
  </GuildDialog>;
}

export function DisbandDialog({ info, onClose, onSubmit }: { info: GuildInfo; onClose: () => void; onSubmit: () => Promise<void> }) {
  const [text, setText] = useState("");
  const { busy, error, submit } = useSubmit(onClose);
  const confirmation = info.guild.name.trim() || info.guild.id;
  return <GuildDialog title={`Disband ${confirmation}?`} busy={busy} error={error} onClose={onClose}
    actions={<button type="button" className="sp-btn danger" disabled={busy || text.trim() !== confirmation} onClick={() => void submit(onSubmit)}>{busy ? "Disbanding..." : "Disband Guild"}</button>}>
    <ul className="guild-consequences">
      <li>{memberCount(info.members.length)} will no longer have a guild. {info.online} of them online right now.</li>
      <li>The guild and its ranks are deleted. This cannot be undone.</li>
      <li>Characters, bases and vehicles stay with their owners.</li>
    </ul>
    <label className="guild-field"><span>Type <b data-no-translate>{confirmation}</b> to confirm</span>
      <input autoFocus value={text} disabled={busy} autoComplete="off" onChange={(event) => setText(event.target.value)} />
    </label>
  </GuildDialog>;
}
