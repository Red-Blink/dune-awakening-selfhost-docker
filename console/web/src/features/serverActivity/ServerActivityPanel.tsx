import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeftRight, ChevronDown, Clock3, RefreshCw, ScanSearch, ShieldAlert, Wallet, X } from "lucide-react";
import { api } from "../../api/client";
import { ExchangeTransactionsTab } from "../exchange/ExchangeTransactionsTab";
import { friendlyMapName } from "../maps/mapNames";
import { PageTabBar, usePageTabs, type PageTab } from "../../components/common/PageTabs";
import { ActivityCharacterFilter, type ActivityCharacter } from "./ActivityCharacterFilter";
import "./serverActivity.css";
import { ArrivalInspection, type ArrivalSummary } from "./ArrivalInspection";
import { cycleDialogFocus } from "../../components/common/accessibility";
const ACTIVITY_TABS: PageTab[] = [
  { id: "transfers", label: "Transfers", icon: ArrowLeftRight, widgets: [] },
  { id: "economy", label: "Economy", icon: Wallet, widgets: [] },
  { id: "sessions", label: "Sessions", icon: Clock3, widgets: [] },
  { id: "cheat-flags", label: "Cheat Flags", icon: ShieldAlert, widgets: [] }
];

type Player = { id: string; name: string };
type Grade = { name: string; grade: number | null; rolls: (number | null)[]; review: boolean };
type Gear = { template: string; augments: Grade[] };
type Profile = {
  wallet: { currency: string; balance: string }[];
  coins: string;
  augmentedItems: number;
  gear: Gear[];
};
type Receipt = {
  id: string;
  recorded_at: string;
  game_build: string;
  player_count: number;
  base_count: number;
};
type ReceiptDetail = {
  players: { character: string; action: string; source: Profile | null; before: Profile | null; after: Profile | null; insertedItems: number | null }[];
  bases: { name: string; placement: string; coins: string | null }[];
  next: number | null;
};
type TransferView = {
  entries: Receipt[];
  next: string | null;
  ledger: { kind: string; name: string; mode: string | null; target_ref: string | null; transferred_at: string }[];
  gameCounts: (ArrivalSummary & { name: string; count: number; detected_at?: string | null; deleted?: boolean; current_name?: string | null })[];
  hasMoreGameCounts: boolean;
};
type Sample = { sampled_at: string; credits: string };
type WalletAlert = {
  account_id: string;
  name?: string | null;
  sampled_at: string;
  previous_at: string;
  delta: string;
  credits: string;
  previous: string;
  recordedTransfer: boolean;
  admin_adjustment: string | null;
  soleAccountId?: string | null;
  exchange?: { events: number; value: string } | null;
};
type EconomyView = {
  samples: Sample[];
  alerts: WalletAlert[];
  players: Player[];
  threshold: string;
  canConfigure: boolean;
};
type SessionsView = {
  days: { day: string; logins: number; average_seconds: number | null; peak_online: number | null }[];
  sessions: { account_id: string; name?: string | null; started_at: string; last_seen_at: string; ended_at: string | null; active_seconds: number; active: boolean }[];
  players: Player[];
  progression: (Sample & { xp: string | null; level: number | null; xp_change: string | null; credits_change: string | null })[];
};
type FlagSeverity = "info" | "review" | "high";
type FlagDeathContext = {
  source: "game" | "combat";
  time: string;
  map: string | null;
  partitionId: string | null;
  coordinates: { x: number; y: number; z: number } | null;
  cause: string | null;
  damage: string | null;
  killer: string | null;
  victim: string | null;
  playerId?: string;
  npcDeaths?: { count: number; partial: boolean };
};
type OpenPlayerCombat = (playerId: string, playerName: string) => void;
type FlagRow = {
  id: string;
  event_time: string;
  fls_id: string;
  type: string;
  severity: FlagSeverity;
  account_id: string | null;
  name: string | null;
  death?: FlagDeathContext | null;
};
type CheatFlagsView = {
  supported: boolean;
  flags: FlagRow[];
  types: { type: string; count: number; severity: FlagSeverity }[];
  total: number;
  next: string | null;
  players: Player[];
};
type ActivityData = TransferView | EconomyView | SessionsView | CheatFlagsView;

const numberFormat = new Intl.NumberFormat();
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const clockFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const eventTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
const coordinateFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2, useGrouping: false });
const displayAmount = (value: string | number | bigint) => numberFormat.format(typeof value === "string" ? BigInt(value) : value);
const signedAmount = (value: string | bigint) => (BigInt(value) > 0n ? "+" : "") + displayAmount(value);
const duration = (seconds: number) => `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;

function ActivityTime({ value }: { value: string }) {
  const time = new Date(value);
  return <time className="activity-time" dateTime={value}>
    <span>{dateFormat.format(time)},</span>{" "}<span>{clockFormat.format(time)}</span>
  </time>;
}

type ActivityColumn = { label: string; numeric?: boolean };
type ActivityRow = { id: string | number; cells: ReactNode[] };

function ActivityTable({ label, columns, rows }: { label: string; columns: ActivityColumn[]; rows: ActivityRow[] }) {
  return <div className="table-wrap activity-table-wrap">
    <table className="activity-table" role="table" aria-label={label}>
      <thead role="rowgroup"><tr role="row">{columns.map((column) =>
        <th key={column.label} role="columnheader" scope="col" className={column.numeric ? "activity-number" : undefined}>{column.label}</th>
      )}</tr></thead>
      <tbody role="rowgroup">{rows.map((row) => <tr key={row.id} role="row">{columns.map((column, index) =>
        <td key={column.label} role="cell" className={column.numeric ? "activity-number" : undefined}>
          <span className="activity-cell-label" aria-hidden="true">{column.label}</span>
          <div className="activity-cell-value">{row.cells[index]}</div>
        </td>
      )}</tr>)}</tbody>
    </table>
  </div>;
}

function currencyName(currency: string) {
  if (currency === "Solaris") return "Solari Credit";
  if (currency === "HouseCredit") return "House Credit";
  if (currency === "1") return "Scrip";
  return currency;
}

export function ServerActivityPanel({ onOpenPlayerCombat }: { onOpenPlayerCombat?: OpenPlayerCombat }) {
  const tabs = usePageTabs("dune-console:server-activity", ACTIVITY_TABS);
  const [refresh, setRefresh] = useState(0);
  return <section className="panel server-activity">
    <header className="activity-header">
      <h2><span>Server Activity</span><span className="addons-title-status">Experimental</span></h2>
      <button type="button" className="activity-refresh" aria-label="Refresh Activity" title="Refresh Activity" onClick={() => setRefresh((n) => n + 1)}>
        <RefreshCw size={16} aria-hidden="true" /><span>Refresh Activity</span>
      </button>
    </header>
    <PageTabBar tabs={ACTIVITY_TABS} active={tabs.active} onSelect={tabs.select} label="Server Activity" idPrefix="activity-tab" panelId="activity-panel" />
    <div id="activity-panel" className="activity-content" role="tabpanel" aria-labelledby={`activity-tab-${tabs.active}`}>
      <ActivityView key={tabs.active} view={tabs.active} refresh={refresh} onOpenPlayerCombat={onOpenPlayerCombat} />
    </div>
  </section>;
}

function ActivityView({ view, refresh, onOpenPlayerCombat }: { view: string; refresh: number; onOpenPlayerCombat?: OpenPlayerCombat }) {
  const [account, setAccount] = useState("0");
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState("");
  const [cursor, setCursor] = useState("");
  const [gamePage, setGamePage] = useState(0);
  const [data, setData] = useState<ActivityData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [flagType, setFlagType] = useState("");
  const [minSeverity, setMinSeverity] = useState("");
  const [flagCharacter, setFlagCharacter] = useState<ActivityCharacter | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ view, account, q: search });
    if (cursor) params.set("before", cursor);
    if (view === "transfers" && !cursor && gamePage) params.set("gamePage", String(gamePage));
    if (view === "cheat-flags") {
      if (flagType) params.set("type", flagType);
      if (minSeverity) params.set("severity", minSeverity);
    }
    setLoading(true);
    setError("");
    api<ActivityData>(`/api/server-activity?${params}`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setData(result); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [view, account, search, cursor, gamePage, refresh, reload, flagType, minSeverity]);

  const players = data && "players" in data ? data.players : [];
  function filterPlayers(event: FormEvent) {
    event.preventDefault();
    setSearch(draft.trim());
    chooseAccount("0");
  }
  function chooseAccount(value: string) {
    setAccount(value);
    setFlagType("");
    setCursor("");
  }
  function chooseSeverity(value: string) {
    // Keep the chosen type only while it still meets the new minimum.
    const current = data && "flags" in data ? data.types.find((row) => row.type === flagType) : undefined;
    if (current && value && !atLeast(current.severity, value)) setFlagType("");
    setMinSeverity(value);
    setCursor("");
  }
  return <>
    {view !== "transfers" && view !== "cheat-flags" && <div className="activity-filters">
      <form onSubmit={filterPlayers} className="activity-inline-form">
        <label>Character Search <input value={draft} maxLength={80} onChange={(event) => setDraft(event.target.value)} /></label>
        <button type="submit" disabled={loading}>Search</button>
      </form>
      <label>Character <select disabled={loading} value={account} onChange={(event) => chooseAccount(event.target.value)}>
        <option value="0">All Characters</option>
        {players.map((player) => <option key={`${player.id}-${player.name}`} value={player.id}>{player.name}</option>)}
      </select></label>
    </div>}
    {view === "cheat-flags" && data && "flags" in data && data.supported && <div className="activity-cheat-filters">
        <ActivityCharacterFilter players={players} selected={flagCharacter} onSelect={(player) => {
          setFlagCharacter(player);
          chooseAccount(player?.id ?? "0");
        }} />
        <label>Severity <select disabled={loading} value={minSeverity} onChange={(event) => chooseSeverity(event.target.value)}>
          <option value="">All Severities</option>
          {MIN_SEVERITY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select></label>
        <label>Flag Type <select disabled={loading} value={flagType} onChange={(event) => { setFlagType(event.target.value); setCursor(""); }}>
          <option value="">All Flag Types</option>
          {data.types.filter((row) => !minSeverity || atLeast(row.severity, minSeverity)).map((row) =>
            <option key={row.type} value={row.type}>{flagName(row.type)} ({displayAmount(row.count)})</option>)}
        </select></label>
    </div>}
    {loading && <p className="muted" role="status">Loading Server Activity…</p>}
    {!loading && error && <div role="alert" className="result-panel result-fail">{error}</div>}
    {!loading && !error && data && "entries" in data && <Transfers data={data} cursor={cursor} onPage={setCursor}
      gamePage={gamePage} onGamePage={setGamePage} />}
    {!loading && !error && data && "samples" in data && <Economy data={data} onSaved={() => setReload((n) => n + 1)} />}
    {!loading && !error && data && "sessions" in data && <Sessions data={data} selectedCharacter={account !== "0"} />}
    {!loading && !error && data && "flags" in data && <CheatFlags data={data} cursor={cursor} onPage={setCursor} onOpenPlayerCombat={onOpenPlayerCombat} />}
  </>;
}

const SEVERITY_RANK: Record<string, number> = { info: 0, review: 1, high: 2 };
const MIN_SEVERITY_OPTIONS = [{ value: "review", label: "Review and Higher" }, { value: "high", label: "High Only" }];
const SEVERITY_LABEL: Record<FlagSeverity, string> = { info: "Info", review: "Review", high: "High" };
const atLeast = (severity: string, minimum: string) => (SEVERITY_RANK[severity] ?? 1) >= (SEVERITY_RANK[minimum] ?? 0);
const FLAG_LABELS: Record<string, string> = {
  item_dup_on_store_vbt: "Item Duplicated on Vehicle Store",
  item_dup_on_restore_vbt: "Item Duplicated on Vehicle Restore",
  item_dup_on_suicide_after_travel: "Item Duplicated by Suicide After Travel",
  exchange_order_dupe: "Duplicated Exchange Order",
  exchange_negative_solaris: "Negative Solari on the Exchange",
  negative_solaris: "Negative Solari Balance",
  item_action_while_persistence_off: "Item Action While Saving Was Off",
  player_undermeshed: "Fell Under the Map",
  forced_respawn: "Forced Respawn",
  died_in_no_dying_map: "Died Where Death Is Disabled",
  player_died: "Player Died"
};
// A type from a newer game build has no label yet; show its raw name untranslated.
const flagName = (type: string) => Object.hasOwn(FLAG_LABELS, type) ? FLAG_LABELS[type] : type;

const DEATH_CAUSES: Record<string, string> = {
  Player: "Player",
  NPC: "NPC",
  Environment: "Environment",
  ShaiHulud: "Sandworm",
  Sandstorm: "Sandstorm",
  Quicksand: "Quicksand"
};

function CheatFlagDetails({ row, death, onClose, onOpenPlayerCombat }: {
  row: FlagRow; death: FlagDeathContext; onClose: () => void; onOpenPlayerCombat?: OpenPlayerCombat;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nearby = row.type === "player_undermeshed";
  const combatPlayerId = death.playerId;
  const map = death.map ? friendlyMapName(death.map) : null;
  const cause = death.cause && Object.hasOwn(DEATH_CAUSES, death.cause) ? DEATH_CAUSES[death.cause] : death.cause;
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  function dismiss() {
    dialog.current?.close();
    onClose();
  }

  return <dialog ref={dialog} onKeyDown={cycleDialogFocus} className="confirm-modal activity-flag-dialog" aria-label="Flag Details"
    onCancel={(event) => { event.preventDefault(); dismiss(); }}>
    <div className="confirm-modal-title">
      <h3>Flag Details</h3>
      <button type="button" className="icon-action" aria-label="Close dialog" onClick={dismiss}><X size={18} /></button>
    </div>
    <div className="activity-flag-dialog-header">
      <strong>{flagName(row.type)}</strong>
      <span className={`activity-severity activity-severity-${row.severity}`}>{SEVERITY_LABEL[row.severity]}</span>
    </div>
    <dl>
      <dt>Character</dt><dd data-no-translate>{(!nearby && death.victim) || row.name || row.fls_id}</dd>
      <dt>Recorded</dt><dd><time dateTime={row.event_time}>{eventTimeFormat.format(new Date(row.event_time))}</time></dd>
    </dl>
    <h4>{nearby ? "Nearby Death" : "Matched Death Record"}</h4>
    <dl>
      <dt>Death Recorded</dt><dd><time dateTime={death.time}>{eventTimeFormat.format(new Date(death.time))}</time></dd>
      {nearby && death.victim && <><dt>Victim</dt><dd data-no-translate>{death.victim}</dd></>}
      <dt>Map</dt><dd><span title={death.map ?? undefined}>{map || "Unknown Map"}</span>{death.partitionId && <small className="muted"> · <span>Partition</span> {death.partitionId}</small>}</dd>
      <dt>Death Coordinates</dt><dd>{death.coordinates
        ? <code dir="ltr">X {coordinateFormat.format(death.coordinates.x)} · Y {coordinateFormat.format(death.coordinates.y)} · Z {coordinateFormat.format(death.coordinates.z)}</code>
        : <span className="muted">Unavailable</span>}</dd>
      <dt>Cause</dt><dd>{cause || "Unknown"}{death.killer && <strong data-no-translate> · {death.killer}</strong>}</dd>
      {death.damage && <><dt>Damage Type</dt><dd data-no-translate>{death.damage}</dd></>}
      <dt>Source</dt><dd>{death.source === "game" ? "Game Death Events" : "Retained Combat History"}</dd>
      {death.npcDeaths && <>
        <dt>NPC Deaths (Prior 24h)</dt>
        <dd>{numberFormat.format(death.npcDeaths.count)} <span>recorded</span>{death.npcDeaths.partial && <small className="muted"> · <span>Partial History</span></small>}</dd>
      </>}
    </dl>
    {nearby && <small className="muted">This location is from the nearby death record. The game flag has no location.</small>}
    {combatPlayerId && onOpenPlayerCombat && <div className="activity-flag-combat-link">
      <button type="button" className="secondary" onClick={() => {
        dismiss();
        onOpenPlayerCombat(combatPlayerId, death.victim ?? row.name ?? "");
      }}>View Combat History</button>
    </div>}
  </dialog>;
}

function CheatFlags({ data, cursor, onPage, onOpenPlayerCombat }: {
  data: CheatFlagsView; cursor: string; onPage: (id: string) => void; onOpenPlayerCombat?: OpenPlayerCombat;
}) {
  const [selectedFlag, setSelectedFlag] = useState<FlagRow | null>(null);
  if (!data.supported) return <p className="activity-empty">This game database has no cheat log.</p>;
  return <>
    <p className="muted">The game records these flags itself. A flag marks an event for review and is not proof of cheating.</p>
    <p className="muted"><span>Matching Flags</span> <strong>{displayAmount(data.total)}</strong></p>
    {!data.flags.length ? <p className="activity-empty">No cheat flags match these filters.</p>
      : <ActivityTable label="Cheat Flags" columns={[{ label: "Recorded" }, { label: "Character" }, { label: "Flag Type" }, { label: "Severity" }, { label: "Context" }]}
        rows={data.flags.map((row) => {
          const name = (row.type === "player_undermeshed" ? null : row.death?.victim) || row.name;
          return {
            id: row.id,
            cells: [
              <ActivityTime value={row.event_time} />,
              <div className="activity-table-lines">
                {name ? <span data-no-translate>{name}</span> : <>
                  <span>Unknown Character</span>
                  <small className="muted" data-no-translate>{row.fls_id}</small>
                </>}
              </div>,
              Object.hasOwn(FLAG_LABELS, row.type) ? flagName(row.type) : <span data-no-translate>{row.type}</span>,
              <span className={"activity-severity activity-severity-" + row.severity}>{SEVERITY_LABEL[row.severity]}</span>,
              row.death
                ? <button type="button" className="secondary activity-flag-context-button" aria-haspopup="dialog" onClick={() => setSelectedFlag(row)}>View Details</button>
                : <small className="muted">
                  {row.type === "player_undermeshed" || row.type === "player_died" || row.type === "died_in_no_dying_map"
                    ? "No Matching Death Record" : "No Details Recorded"}
                </small>
            ]
          };
        })} />}
    {(cursor || data.next) && <div className="activity-pagination">{cursor && <button type="button" onClick={() => onPage("")}>Latest Flags</button>}
      {data.next && <button type="button" onClick={() => onPage(data.next!)}>Older Flags</button>}</div>}
    {selectedFlag?.death && <CheatFlagDetails row={selectedFlag} death={selectedFlag.death} onClose={() => setSelectedFlag(null)} onOpenPlayerCombat={onOpenPlayerCombat} />}
  </>;
}

function ProfileSummary({ profile }: { profile: Profile | null }) {
  if (!profile) return <p className="muted">No Snapshot</p>;
  const values = [
    ...profile.wallet.map((row) => ({ label: currencyName(row.currency), value: displayAmount(row.balance) })),
    { label: "Carried Solari Coins", value: displayAmount(profile.coins) },
    { label: "Augmented Items", value: displayAmount(profile.augmentedItems) }
  ];
  return <>
    <dl className="activity-metrics">{values.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {profile.gear.length > 0 && <details className="activity-augments">
      <summary>Augment Rolls</summary>
      <ul>{profile.gear.map((item, i) => <li key={i}>{item.template}
        <ul>{item.augments.map((augment, j) => <li key={j}>
          {augment.name} · {augment.grade ?? "—"} · {augment.rolls.map((roll) => roll ?? "—").join(", ")}
          {augment.review && <strong className="activity-review">Check Roll Data</strong>}
        </li>)}</ul>
      </li>)}</ul>
    </details>}
    {profile.augmentedItems > profile.gear.length && <p className="muted">Showing the first 50 augmented items.</p>}
  </>;
}

function TransferReceipt({ receipt }: { receipt: Receipt }) {
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const [data, setData] = useState<ReceiptDetail | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setData(null);
    setError("");
    api<ReceiptDetail>(`/api/server-activity?view=receipt&id=${encodeURIComponent(receipt.id)}&offset=${offset}`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setData(result); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [open, receipt.id, offset, retry]);
  return <details className="activity-disclosure" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>
      <strong><ActivityTime value={receipt.recorded_at} /></strong>
      <span className="activity-receipt-meta">
        <span>{receipt.player_count} {receipt.player_count === 1 ? "Character" : "Characters"}</span>
        <span>{receipt.base_count} {receipt.base_count === 1 ? "Base" : "Bases"}</span>
        {receipt.game_build && <span>{receipt.game_build}</span>}
      </span>
      <ChevronDown className="activity-chevron" size={16} aria-hidden="true" />
    </summary>
    {open && <div className="activity-disclosure-body">
      {error && <div role="alert" className="result-panel result-fail">{error} <button type="button" onClick={() => setRetry((n) => n + 1)}>Retry</button></div>}
      {!data && !error && <p className="muted" role="status">Loading Transfer Receipt…</p>}
      {data?.players.map((player, i) => <div className="activity-receipt-player" key={i}>
        <div className="activity-player-heading">
          <h4>{player.character}</h4>
          <span className="muted">{player.action === "created" ? "Created" : player.action === "synced" ? "Synced" : "Merged"}</span>
          {player.insertedItems !== null && <span className="muted">{player.insertedItems} <span>Items Copied</span></span>}
        </div>
        <div className="activity-profiles">
          <div><h5>Source</h5><ProfileSummary profile={player.source} /></div>
          <div><h5>Before Import</h5><ProfileSummary profile={player.before} /></div>
          <div><h5>After Import</h5><ProfileSummary profile={player.after} /></div>
        </div>
      </div>)}
      {data && data.bases.length > 0 && <ActivityTable label="Imported Bases" columns={[
        { label: "Imported Base" }, { label: "Placement" }, { label: "Solari Coins in Export", numeric: true }
      ]} rows={data.bases.map((base, id) => ({ id, cells: [base.name, base.placement, base.coins === null ? "—" : displayAmount(base.coins)] }))} />}
      {data && (offset > 0 || data.next !== null) && <div className="activity-pagination">
        {offset > 0 && <button type="button" onClick={() => setOffset(Math.max(0, offset - 10))}>Previous</button>}
        {data.next !== null && <button type="button" onClick={() => setOffset(data.next!)}>Next</button>}
      </div>}
    </div>}
  </details>;
}

function ArrivalAction({ row, open }: { row: ArrivalSummary; open: (id: string) => void }) {
  const status = row.arrival_status;
  if (status === "restricted") return <small className="muted">Restricted</small>;
  const captured = status === "captured" && row.arrival_id;
  const id = captured || row.previous_arrival_id;
  return <div className="activity-table-lines">
    {!captured && <small className="muted">{status === "pending" ? "Capturing…" : status === "expired" ? "Expired"
      : status === "unavailable" ? "Unavailable" : "No Snapshot"}</small>}
    {id && <button type="button" className="secondary arrival-action" aria-haspopup="dialog" onClick={() => open(id)}>
      <ScanSearch size={16} aria-hidden="true" /> <span>{captured ? "Inspect Arrival" : "Previous Arrival"}</span>
    </button>}
  </div>;
}

function Transfers({ data, cursor, onPage, gamePage, onGamePage }: {
  data: TransferView; cursor: string; onPage: (id: string) => void; gamePage: number; onGamePage: (page: number) => void;
}) {
  const [arrivalId, setArrivalId] = useState<string | null>(null);
  if (!cursor && !gamePage && !data.gameCounts.length && !data.entries.length && !data.ledger.length) {
    return <p className="activity-empty">No incoming transfers recorded yet.</p>;
  }
  return <>
    {!cursor && (data.gameCounts.length > 0 || gamePage > 0) && <section className="activity-section activity-arrivals">
      <h3>Incoming Characters</h3>
      <p className="muted">Game counts can include transfers on other servers. Last Detected shows when the Console noticed a new or higher count. New arrival snapshots are kept for 90 days. Earlier records may have no snapshot.</p>
      <ActivityTable label="Game Transfer Counts" columns={[
        { label: "Character" }, { label: "Status" }, { label: "Last Detected" }, { label: "Recorded Transfers", numeric: true }, { label: "Snapshot" }
      ]} rows={data.gameCounts.map((row, id) => ({ id, cells: [
        <div className="activity-table-lines"><strong>{row.name || "—"}</strong>
          {row.deleted && row.current_name && <span className="muted"><span>Current Character</span> · {row.current_name}</span>}
        </div>,
        row.deleted ? "Deleted" : "Active",
        row.detected_at ? <ActivityTime value={row.detected_at} /> : "Unknown",
        displayAmount(row.count),
        <ArrivalAction row={row} open={setArrivalId} />
      ] }))} />
      {(gamePage > 0 || data.hasMoreGameCounts) && <div className="activity-pagination">
        {gamePage > 0 && <button type="button" onClick={() => onGamePage(gamePage - 1)}>Previous Characters</button>}
        {data.hasMoreGameCounts && <button type="button" onClick={() => onGamePage(gamePage + 1)}>Next Characters</button>}
      </div>}
    </section>}
    {arrivalId && <ArrivalInspection arrivalId={arrivalId} onClose={() => setArrivalId(null)} />}
    {(data.entries.length > 0 || cursor) && <section className="activity-section">
      <h3>Console Imports</h3>
      <p className="muted">Completed Console imports show source and destination snapshots. Augment rolls are shown as stored values for review.</p>
      {data.entries.map((receipt) => <TransferReceipt key={receipt.id} receipt={receipt} />)}
      {(cursor || data.next) && <div className="activity-pagination">{cursor && <button type="button" onClick={() => onPage("")}>Latest Transfers</button>}
        {data.next && <button type="button" onClick={() => onPage(data.next!)}>Older Transfers</button>}</div>}
    </section>}
    {!cursor && data.ledger.length > 0 && <details className="activity-disclosure">
      <summary><strong>Transfer Ledger</strong><ChevronDown className="activity-chevron" size={16} aria-hidden="true" /></summary>
      <div className="activity-disclosure-body">
        <ActivityTable label="Transfer Ledger" columns={[
          { label: "Recorded" }, { label: "Entry" }, { label: "Character or Base Reference" }
        ]} rows={data.ledger.map((row, id) => ({ id, cells: [<ActivityTime value={row.transferred_at} />, row.mode || row.kind, row.name || row.target_ref || "—"] }))} />
      </div>
    </details>}
  </>;
}

function WalletHistory({ samples }: { samples: Sample[] }) {
  if (!samples.length) return <p className="activity-empty">Wallet history starts with the first successful sample.</p>;
  const first = Date.parse(samples[0].sampled_at);
  const span = Date.parse(samples.at(-1)!.sampled_at) - first || 1;
  const values = samples.map((point) => BigInt(point.credits));
  const min = values.reduce((a, b) => a < b ? a : b);
  const max = values.reduce((a, b) => a > b ? a : b);
  const range = max - min || 1n;
  const graph = samples.reduce((segments, point, index) => {
    if (!index || Date.parse(point.sampled_at) - Date.parse(samples[index - 1].sampled_at) > 7200000) segments.push([]);
    segments.at(-1)!.push([14 + 572 * (Date.parse(point.sampled_at) - first) / span, max === min ? 75 : 138 - Number((values[index] - min) * 126n / range)]);
    return segments;
  }, [] as number[][][]);
  return <>
    <div className="activity-chart-panel">
      <div className="activity-chart-header">
        <div><span>Latest Balance</span><strong className="activity-balance">{displayAmount(samples.at(-1)!.credits)}</strong></div>
        <div><span>Sampled</span><strong><ActivityTime value={samples.at(-1)!.sampled_at} /></strong></div>
      </div>
      <svg className="activity-chart" role="img" aria-label="Solari Credit history" viewBox="0 0 600 150" preserveAspectRatio="none">
        <path className="activity-chart-guide" d="M 0 12 H 600 M 0 75 H 600 M 0 138 H 600" />
        {graph.map((points, i) => points.length > 1 ? <polyline key={i} points={points.map((p) => p.join(",")).join(" ")} />
          : <circle key={i} cx={points[0][0]} cy={points[0][1]} r={4} />)}
      </svg>
      <div className="activity-chart-caption">
        <ActivityTime value={samples[0].sampled_at} />
        <span>{min === max ? displayAmount(min) : `${displayAmount(min)} – ${displayAmount(max)}`} <span className="activity-chart-unit">Solari Credit</span></span>
      </div>
    </div>
    <details className="activity-disclosure">
      <summary><strong>Wallet Samples</strong><ChevronDown className="activity-chevron" size={16} aria-hidden="true" /></summary>
      <div className="activity-disclosure-body">
        <ActivityTable label="Wallet Samples" columns={[{ label: "Sampled" }, { label: "Solari Credit", numeric: true }]}
          rows={[...samples].reverse().map((row) => ({ id: row.sampled_at, cells: [<ActivityTime value={row.sampled_at} />, displayAmount(row.credits)] }))} />
      </div>
    </details>
  </>;
}

function walletAlertId(row: WalletAlert, account = row.account_id) {
  return `${account}|${row.previous_at}|${row.sampled_at}`;
}

function WalletExchangeDetails({ alert, onClose }: { alert: WalletAlert; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState("");
  const interval = useMemo(() => ({ account: alert.account_id, from: alert.previous_at, to: alert.sampled_at }), [alert]);
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);
  return <dialog ref={dialog} onKeyDown={cycleDialogFocus} className="confirm-modal wallet-exchange-modal" aria-label="Exchange Activity in Interval"
    onCancel={(event) => { event.preventDefault(); event.currentTarget.close(); onClose(); }}>
      <div className="confirm-modal-title">
        <h3>Exchange Activity in Interval</h3>
        <button type="button" className="icon-action" aria-label="Close dialog" onClick={() => { dialog.current?.close(); onClose(); }}><X size={18} /></button>
      </div>
      <p className="muted"><strong>{alert.account_id === "0" ? "Server Total" : alert.name || alert.account_id}</strong> · <ActivityTime value={alert.previous_at} /> – <ActivityTime value={alert.sampled_at} /></p>
      {error && <div role="alert" className="result-panel result-fail">{error}</div>}
      <ExchangeTransactionsTab interval={interval} onError={setError} />
  </dialog>;
}

function Economy({ data, onSaved }: { data: EconomyView; onSaved: () => void }) {
  const [threshold, setThreshold] = useState(data.threshold);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [exchangeAlert, setExchangeAlert] = useState<WalletAlert | null>(null);
  const alertsById = new Map(data.alerts.map((row) => [walletAlertId(row), row]));
  const groupedPlayers = new Set<string>();
  const alerts = data.alerts.filter((row) => {
    if (row.account_id !== "0" || !row.soleAccountId) return true;
    const playerId = walletAlertId(row, row.soleAccountId);
    if (alertsById.get(playerId)?.delta !== row.delta) return true;
    groupedPlayers.add(playerId);
    return false;
  });
  async function save(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      await api("/api/server-activity/alerts", { method: "POST", body: JSON.stringify({ threshold }) });
      onSaved();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPending(false);
    }
  }
  return <>
    <p className="muted">Hourly Solari Credit wallet snapshots cover seven days. A change measures the net difference between samples.</p>
    <WalletHistory samples={data.samples} />
    <section className="activity-section">
      <h3>Wallet Alerts</h3>
      {data.canConfigure && <form className="activity-inline-form activity-alert-settings" onSubmit={save}>
        <label>Alert Threshold <input aria-describedby="activity-threshold-hint" type="number" min="0" max="1000000000000" step="1" required disabled={pending} value={threshold}
          onChange={(event) => setThreshold(event.target.value)} /></label>
        <button type="submit" disabled={pending || threshold === data.threshold}>Save Threshold</button>
        <small id="activity-threshold-hint" className="muted">Set to 0 to disable wallet alerts.</small>
      </form>}
      {error && <div role="alert" className="result-panel result-fail">{error}</div>}
      {!alerts.length ? <p className="activity-empty">No wallet changes meet the alert threshold.</p>
        : <ActivityTable label="Wallet Alerts" columns={[
          { label: "Wallet" }, { label: "Compared Samples" }, { label: "Before", numeric: true }, { label: "After", numeric: true },
          { label: "Change", numeric: true }, { label: "Context" }
        ]} rows={alerts.map((row) => ({ id: walletAlertId(row), cells: [
          <div className="activity-table-lines">
            <span>{row.account_id === "0" ? "Server Total" : row.name || row.account_id}</span>
            {groupedPlayers.has(walletAlertId(row)) && <small className="muted">Also Server Total</small>}
          </div>,
          <div className="activity-table-lines"><ActivityTime value={row.previous_at} /><ActivityTime value={row.sampled_at} /></div>,
          displayAmount(row.previous), displayAmount(row.credits), <span className="activity-review">{signedAmount(row.delta)}</span>,
          <div className="activity-table-lines">
            {row.recordedTransfer && <span>Console Transfer in Interval</span>}
            {row.admin_adjustment !== null && <>
              <span><span>Admin Adjustments in Interval</span> <strong>{signedAmount(row.admin_adjustment)}</strong></span>
              <span><span>Change After Admin Adjustments</span> <strong>{signedAmount(BigInt(row.delta) - BigInt(row.admin_adjustment))}</strong></span>
            </>}
            {row.exchange && <div className="activity-wallet-exchange">
              <span>Exchange Activity in Interval</span>
              <small className="muted"><span>Recorded Order Value</span> <strong>{displayAmount(row.exchange.value)} Solari</strong></small>
              <button type="button" className="secondary" onClick={() => setExchangeAlert(row)}>View Transactions <span>({displayAmount(row.exchange.events)})</span></button>
            </div>}
            {!row.recordedTransfer && row.admin_adjustment === null && <span>Source Unverified</span>}
          </div>
        ] }))} />}
    </section>
    {exchangeAlert && <WalletExchangeDetails key={walletAlertId(exchangeAlert)} alert={exchangeAlert} onClose={() => setExchangeAlert(null)} />}
  </>;
}

function Sessions({ data, selectedCharacter }: { data: SessionsView; selectedCharacter: boolean }) {
  const dailyColumns: ActivityColumn[] = [{ label: "Day (UTC)" }, { label: "Observed Logins", numeric: true }];
  if (!selectedCharacter) dailyColumns.push({ label: "Peak Online", numeric: true });
  dailyColumns.push({ label: "Average Completed Session", numeric: true });
  return <>
    <p className="muted">Observed sessions cover the last 30 days. Short map handoffs are grouped into one session. Time between missing samples is excluded.</p>
    {data.days.length ? <ActivityTable label="Daily Sessions" columns={dailyColumns}
      rows={data.days.map((row) => ({ id: row.day, cells: [
        row.day, row.logins, ...(selectedCharacter ? [] : [row.peak_online ?? "—"]),
        row.average_seconds === null ? "—" : duration(row.average_seconds)
      ] }))} /> : <p className="activity-empty">Session history starts with the first successful sample.</p>}
    {data.sessions.length > 0 && <section className="activity-section">
      <h3>Recent Sessions</h3>
      <ActivityTable label="Recent Sessions" columns={[
        { label: "Character" }, { label: "First Seen" }, { label: "Last Seen" }, { label: "Observed Time", numeric: true }, { label: "Status" }
      ]} rows={data.sessions.map((row) => ({ id: `${row.account_id}-${row.started_at}`, cells: [
        row.name || row.account_id, <ActivityTime value={row.started_at} />, <ActivityTime value={row.last_seen_at} />,
        duration(row.active_seconds), row.active ? <span className="activity-online">Online</span> : row.ended_at ? "Ended" : "Awaiting Reconnect"
      ] }))} />
    </section>}
    {selectedCharacter && <section className="activity-section">
      <h3>Character Progress</h3>
      <p className="muted">XP, level, and net Solari Credit changes come from hourly samples over the last seven days.</p>
      {!data.progression.length ? <p className="activity-empty">No progress samples for this character yet.</p>
        : <ActivityTable label="Character Progress" columns={[
          { label: "Sampled" }, { label: "Level", numeric: true }, { label: "XP", numeric: true }, { label: "XP Change", numeric: true },
          { label: "Solari Credit", numeric: true }, { label: "Wallet Change", numeric: true }
        ]} rows={data.progression.map((row) => ({ id: row.sampled_at, cells: [
          <ActivityTime value={row.sampled_at} />, row.level ?? "—", row.xp === null ? "—" : displayAmount(row.xp),
          row.xp_change === null ? "—" : signedAmount(row.xp_change), displayAmount(row.credits),
          row.credits_change === null ? "—" : signedAmount(row.credits_change)
        ] }))} />}
    </section>}
  </>;
}
