import type { ReactNode } from "react";
import { Save, Search, TriangleAlert, UserPlus, X } from "lucide-react";
import { Avatar, MenuButton } from "../../spatial";
import "./roster.css";

export type SystemCustodian = { available: boolean; canCreate?: boolean; playerId?: string; name?: string; reason?: string };

// rank 1/2/3 = Owner/Co-Owner/Associate, confirmed in both directions against a
// live server: the game's own Permissions panel writes exactly these values.
// The 5/4/3 badges the game UI shows beside those labels are decoration, not
// ranks -- no row in permission_actor_rank ever holds a 4 or 5. Shared by
// bases and vehicles: both are permission_actor_rank actors with identical
// rank semantics, just different id spaces.
export type PermissionRank = 1 | 2 | 3;

export type PermissionEntry = {
  playerId: string;
  name: string;
  rank: PermissionRank;
  label: string;
  canonical: boolean;
};

export const OWNER_RANK: PermissionRank = 1;
export const CO_OWNER_RANK: PermissionRank = 2;
export const ASSOCIATE_RANK: PermissionRank = 3;

export const RANK_LABELS: Record<PermissionRank, string> = {
  1: "Owner",
  2: "Co-Owner",
  3: "Associate"
};

export const RANK_OPTIONS: PermissionRank[] = [OWNER_RANK, CO_OWNER_RANK, ASSOCIATE_RANK];

// `label` is the server's own rendering of the rank ("Owner", or "Rank 7" for
// anything outside 1-3). Carried through so a rank the segmented control cannot
// represent is still readable on screen -- see unknownRankLabel.
export type DraftEntry = { playerId: string; name: string; rank: PermissionRank; canonical: boolean; label: string };

export function toDraft(entries: PermissionEntry[]): DraftEntry[] {
  return entries.map((entry) => ({
    playerId: entry.playerId,
    name: entry.name,
    rank: entry.rank,
    canonical: entry.canonical,
    label: entry.label || ""
  }));
}

export function sortDraft(entries: DraftEntry[]) {
  return [...entries].sort((left, right) => left.rank - right.rank || left.name.localeCompare(right.name));
}

export function sameRoster(left: DraftEntry[], right: DraftEntry[]) {
  if (left.length !== right.length) return false;
  const rightByPlayer = new Map(right.map((entry) => [entry.playerId, entry.rank]));
  return left.every((entry) => rightByPlayer.get(entry.playerId) === entry.rank);
}

// Shared by changeRank and addCandidate on both tabs: after `promotedPlayerId`
// takes Owner, every other entry still holding OWNER_RANK has to stop being
// Owner. An ordinary player is demoted to Co-Owner, same as always. The
// system custodian is different -- it is a parking identity, not a real
// player, so leaving it behind as a Co-Owner nobody added would be a stale
// artifact of a transfer that has since been reversed. Remove it instead.
export function demoteOtherOwners(
  entries: DraftEntry[],
  promotedPlayerId: string,
  systemCustodianPlayerId: string | undefined
): DraftEntry[] {
  return entries
    .filter((entry) => entry.playerId === promotedPlayerId || entry.rank !== OWNER_RANK || entry.playerId !== systemCustodianPlayerId)
    .map((entry) => entry.playerId !== promotedPlayerId && entry.rank === OWNER_RANK
      ? { ...entry, rank: CO_OWNER_RANK }
      : entry);
}

// The rank menu offers rank 1-3 only. Anything else the game stored is shown on
// its button instead of being silently dropped.
export function unknownRankLabel(entry: DraftEntry) {
  if (RANK_OPTIONS.includes(entry.rank)) return "";
  return entry.label || `Rank ${entry.rank}`;
}

// Shared by the Owner display and the roster rows so the custodian pill and
// the ignored-entry warning follow a player between the two as their rank
// changes, instead of being duplicated in both places and drifting apart.
// isSystemCustodian defaults to false: callers that render a roster with no
// detected custodian (or before detection has resolved) simply omit it.
export function EntryName({ entry, isSystemCustodian = false, className }: {
  entry: DraftEntry;
  isSystemCustodian?: boolean;
  className: string;
}) {
  return (
    <span className={className} title={entry.name || entry.playerId}>
      {entry.name || `Player ${entry.playerId}`}
      {isSystemCustodian && <span className="bases-permissions-system-label">System Custodian</span>}
      {!entry.canonical && <span className="bases-permissions-orphan" title="This entry does not match a known player character, so the game ignores it. Removing it is safe.">
        <TriangleAlert size={13} aria-label="Ignored by the game" />
      </span>}
    </span>
  );
}

const RANK_NOTES: Record<PermissionRank, string> = {
  1: "Full control",
  2: "Can build and change access",
  3: "Can use what the owner allows"
};

type RosterEditorProps = {
  subject: "base" | "vehicle";
  // The unsaved roster. Owner and the rest are derived here, so a second
  // rank-1 row the game wrote directly stays visible and fixable.
  draft: DraftEntry[];
  dirty: boolean;
  saving: boolean;
  // Why the roster cannot be edited right now; empty when it can.
  locked: string;
  saveTitle: string;
  status: ReactNode;
  systemCustodian: SystemCustodian;
  query: string;
  searching: boolean;
  searched: boolean;
  candidates: { playerId: string; name: string }[];
  onQuery: (value: string) => void;
  onSearch: () => void;
  onAdd: (candidate: { playerId: string; name: string }) => void;
  onRank: (playerId: string, rank: PermissionRank) => void;
  onRemove: (playerId: string) => void;
  onRevert: () => void;
  onSave: () => void;
  onTransfer: () => void;
};

/** The people with access to a base or a vehicle, one row each with a rank menu. */
export function RosterEditor({ subject, draft, dirty, saving, locked, saveTitle, status, systemCustodian, query, searching, searched, candidates, onQuery, onSearch, onAdd, onRank, onRemove, onRevert, onSave, onTransfer }: RosterEditorProps) {
  const owner = draft.find((entry) => entry.rank === OWNER_RANK);
  // Keyed on the owner's id, not on "rank is not Owner": see draft above.
  const others = sortDraft(draft.filter((entry) => entry.playerId !== owner?.playerId));
  const onRoster = new Set(draft.map((entry) => entry.playerId));
  const custodianName = systemCustodian.name || "Custodian";
  const custodianReady = systemCustodian.available || Boolean(systemCustodian.canCreate);
  const ownedByCustodian = Boolean(owner && owner.playerId === systemCustodian.playerId);

  function row(entry: DraftEntry) {
    const who = entry.name || entry.playerId, isOwner = entry.playerId === owner?.playerId;
    return <div className="sp-access-row" key={entry.playerId}>
      <div className="sp-cell"><Avatar name={entry.name || "?"} /><div>
        <strong><EntryName entry={entry} className="sp-access-name" isSystemCustodian={systemCustodian.available && entry.playerId === systemCustodian.playerId} /></strong>
        <small>{RANK_NOTES[entry.rank] || "The game stored a rank this editor cannot represent. Pick one to replace it."}</small>
      </div></div>
      <div className="sp-access-tools">
        <span role="group" aria-label={`Rank for ${who}`}><MenuButton className="sm" text={unknownRankLabel(entry) || RANK_LABELS[entry.rank]} disabled={saving || Boolean(locked)} items={RANK_OPTIONS.map((rank) => ({
          label: RANK_LABELS[rank], note: RANK_NOTES[rank], checked: entry.rank === rank,
          // Promoting someone else is the only way to change the owner.
          disabled: isOwner && rank !== OWNER_RANK, title: isOwner && rank !== OWNER_RANK ? "Choose another owner first" : undefined,
          run: () => { if (!isOwner) onRank(entry.playerId, rank); }
        }))} /></span>
        <button type="button" className="sp-btn ghost square sm" disabled={isOwner || saving || Boolean(locked)} title={locked || (isOwner ? "Choose another owner first" : `Remove ${who}`)} aria-label={`Remove ${who}`} onClick={() => onRemove(entry.playerId)}><X size={16} aria-hidden="true" /></button>
      </div>
    </div>;
  }

  return <div className="sp-access" onClick={(event) => event.stopPropagation()}>
    {locked && <p className="sp-note bad" role="alert">{locked}</p>}
    {/* Suppressed while locked: "choose one" describes an action that cannot be completed there. */}
    {!owner && !locked && <p className="sp-note bad" role="alert">{subject === "base" ? "This base has no Owner. Set one before saving." : "This vehicle has no Owner. Set one before saving."}</p>}
    {status}
    <div className="sp-access-list">
      {owner && row(owner)}
      {others.map(row)}
    </div>
    <div className="sp-access-add">
      <input value={query} placeholder="Search a player to add" aria-label="Search a player to add" disabled={saving} onChange={(event) => onQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") onSearch(); }} />
      <button type="button" className="sp-btn" disabled={searching || saving} onClick={onSearch}><Search size={16} aria-hidden="true" />Search</button>
    </div>
    {searched && !candidates.length && <p className="muted">No players matched that search.</p>}
    {candidates.length > 0 && <div className="sp-access-found">{candidates.map((candidate) => <button type="button" className="sp-btn sm" key={candidate.playerId}
      disabled={onRoster.has(candidate.playerId) || saving || Boolean(locked)} title={locked || (onRoster.has(candidate.playerId) ? "Already on the list" : `Add ${candidate.name} as ${RANK_LABELS[ASSOCIATE_RANK]}`)}
      aria-label={`Add ${candidate.name}`} onClick={() => onAdd(candidate)}><UserPlus size={15} aria-hidden="true" />{candidate.name}</button>)}</div>}
    {dirty && <div className="sp-access-save">
      <p role="status">{subject === "base" ? "Saving writes to the live database and notifies the running map server. An online player may need to reopen the base's panel to see the change." : "Saving writes to the live database and notifies the running map server. An online player may need to reopen the vehicle's interaction panel to see the change."}</p>
      <button type="button" className="sp-btn ghost sm" disabled={saving} onClick={onRevert}>Revert</button>
      <button type="button" className="sp-btn primary sm" disabled={!owner || saving || Boolean(locked)} title={locked || saveTitle} onClick={onSave}>{saving ? "Saving…" : <><Save size={15} aria-hidden="true" />Save Changes</>}</button>
    </div>}
    <details className="sp-more"><summary>Server Ownership</summary>
      <div className="sp-access-server">
        <p className="muted">Transferring to the system custodian parks ownership on a reserved identity and keeps everyone else on the list.</p>
        {/* Still enabled without an owner while claimed: parking ownership is
            the fastest way out of that state. An unclaimed one has no
            permission_actor row to write to, so locked blocks it. */}
        <button type="button" className="sp-btn" disabled={!custodianReady || ownedByCustodian || saving || dirty || Boolean(locked)}
          title={locked ? locked : dirty ? "Save or revert roster changes first" : ownedByCustodian ? `This ${subject} is already owned by the ${systemCustodian.name || "detected"} system custodian` : `Park ownership on the reserved ${systemCustodian.name || "detected"} system identity, preserving the current permission roster`}
          onClick={onTransfer}>{ownedByCustodian ? `Owned by ${custodianName}` : custodianReady ? `Transfer to ${custodianName}` : "Transfer to Custodian"}</button>
        {!systemCustodian.available && systemCustodian.reason && <p className="sp-bad">{systemCustodian.reason}</p>}
      </div>
    </details>
  </div>;
}
