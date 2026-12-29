import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Swords } from "lucide-react";
import { api } from "../../api/client";
import { Facts, Stat, TrendChart } from "../../spatial";
import { ExchangeTransactionsTab } from "../exchange/ExchangeTransactionsTab";
import { friendlyMapName } from "../maps/mapNames";
import type { ArrivalSummary } from "./ArrivalInspection";
import "./serverActivity.css";

export type Player = { id: string; name: string };
type Grade = { name: string; grade: number | null; rolls: (number | null)[]; review: boolean };
type Gear = { template: string; augments: Grade[] };
type Profile = {
  wallet: { currency: string; balance: string }[];
  coins: string;
  augmentedItems: number;
  gear: Gear[];
};
export type Receipt = {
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
export type TransferView = {
  entries: Receipt[];
  next: string | null;
  ledger: { kind: string; name: string; mode: string | null; target_ref: string | null; transferred_at: string }[];
  gameCounts: (ArrivalSummary & { name: string; count: number; detected_at?: string | null; deleted?: boolean; current_name?: string | null })[];
  hasMoreGameCounts?: boolean;
};
export type Sample = { sampled_at: string; credits: string };
export type WalletAlert = {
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
export type EconomyView = {
  samples: Sample[];
  alerts: WalletAlert[];
  players: Player[];
  threshold: string;
  canConfigure: boolean;
};
export type SessionsView = {
  days: { day: string; logins: number; average_seconds: number | null; peak_online: number | null }[];
  sessions: { account_id: string; name?: string | null; started_at: string; last_seen_at: string; ended_at: string | null; active_seconds: number; active: boolean }[];
  players: Player[];
  progression: (Sample & { xp: string | null; level: number | null; xp_change: string | null; credits_change: string | null })[];
};
export type FlagSeverity = "info" | "review" | "high";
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
export type OpenPlayerCombat = (playerId: string, playerName: string) => void;
export type FlagRow = {
  id: string;
  event_time: string;
  fls_id: string;
  type: string;
  severity: FlagSeverity;
  account_id: string | null;
  name: string | null;
  death?: FlagDeathContext | null;
};
export type CheatFlagsView = {
  supported: boolean;
  flags: FlagRow[];
  types: { type: string; count: number; severity: FlagSeverity }[];
  total: number;
  next: string | null;
  players: Player[];
};
const numberFormat = new Intl.NumberFormat();
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const clockFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const eventTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
const coordinateFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2, useGrouping: false });
export const displayAmount = (value: string | number | bigint) => numberFormat.format(typeof value === "string" ? BigInt(value) : value);
export const signedAmount = (value: string | bigint | number) => (BigInt(value) > 0n ? "+" : "") + displayAmount(value);
export const duration = (seconds: number) => `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;

export function ActivityTime({ value }: { value: string }) {
  const time = new Date(value);
  return <time className="activity-time" dateTime={value}>
    <span>{dateFormat.format(time)},</span>{" "}<span>{clockFormat.format(time)}</span>
  </time>;
}

type ActivityColumn = { label: string; numeric?: boolean };
type ActivityRow = { id: string | number; cells: ReactNode[] };

export function ActivityTable({ label, columns, rows }: { label: string; columns: ActivityColumn[]; rows: ActivityRow[] }) {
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

const SEVERITY_RANK: Record<string, number> = { info: 0, review: 1, high: 2 };
export const MIN_SEVERITY_OPTIONS = [{ value: "review", label: "Review and Higher" }, { value: "high", label: "High Only" }];
export const SEVERITY_LABEL: Record<FlagSeverity, string> = { info: "Info", review: "Review", high: "High" };
export const atLeast = (severity: string, minimum: string) => (SEVERITY_RANK[severity] ?? 1) >= (SEVERITY_RANK[minimum] ?? 0);
export const FLAG_LABELS: Record<string, string> = {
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
export const flagName = (type: string) => Object.hasOwn(FLAG_LABELS, type) ? FLAG_LABELS[type] : type;

const DEATH_CAUSES: Record<string, string> = {
  Player: "Player",
  NPC: "NPC",
  Environment: "Environment",
  ShaiHulud: "Sandworm",
  Sandstorm: "Sandstorm",
  Quicksand: "Quicksand"
};

export function CheatFlagDetails({ row, death, onClose, onOpenPlayerCombat }: {
  row: FlagRow; death: FlagDeathContext; onClose: () => void; onOpenPlayerCombat?: OpenPlayerCombat;
}) {
  const nearby = row.type === "player_undermeshed";
  const combatPlayerId = death.playerId;
  const map = death.map ? friendlyMapName(death.map) : null;
  const cause = death.cause && Object.hasOwn(DEATH_CAUSES, death.cause) ? DEATH_CAUSES[death.cause] : death.cause;
  return <>
    <Facts items={[
      ["Character", <span data-no-translate>{(!nearby && death.victim) || row.name || row.fls_id}</span>],
      ["Recorded", <time dateTime={row.event_time} data-no-translate>{eventTimeFormat.format(new Date(row.event_time))}</time>]
    ]} />
    <h3 className="sp-activity-section">{nearby ? "Nearby Death" : "Matched Death Record"}</h3>
    <Facts items={[
      ["Death Recorded", <time dateTime={death.time} data-no-translate>{eventTimeFormat.format(new Date(death.time))}</time>],
      ["Victim", nearby && death.victim ? <span data-no-translate>{death.victim}</span> : null],
      ["Map", <><span title={death.map ?? undefined}>{map || "Unknown Map"}</span>{death.partitionId && <small className="muted"> · <span>Partition</span> {death.partitionId}</small>}</>],
      ["Death Coordinates", death.coordinates
        ? <code dir="ltr">X {coordinateFormat.format(death.coordinates.x)} · Y {coordinateFormat.format(death.coordinates.y)} · Z {coordinateFormat.format(death.coordinates.z)}</code>
        : <span className="muted">Unavailable</span>],
      ["Cause", <>{cause || "Unknown"}{death.killer && <strong data-no-translate> · {death.killer}</strong>}</>],
      ["Damage Type", death.damage ? <span data-no-translate>{death.damage}</span> : null],
      ["Source", death.source === "game" ? "Game Death Events" : "Retained Combat History"],
      ["NPC Deaths (Prior 24h)", death.npcDeaths ? <>{numberFormat.format(death.npcDeaths.count)} <span>recorded</span>{death.npcDeaths.partial && <small className="muted"> · <span>Partial History</span></small>}</> : null]
    ]} />
    {nearby && <small className="muted">This location is from the nearby death record. The game flag has no location.</small>}
    {combatPlayerId && onOpenPlayerCombat && <div>
      <button type="button" className="sp-btn" onClick={() => {
        onClose();
        onOpenPlayerCombat(combatPlayerId, death.victim ?? row.name ?? "");
      }}><Swords size={16} aria-hidden="true" />View Combat History</button>
    </div>}
  </>;
}

export const SEVERITY_TONE: Record<FlagSeverity, "" | "warn" | "bad"> = { info: "", review: "warn", high: "bad" };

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

export function TransferReceipt({ receipt }: { receipt: Receipt }) {
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const [data, setData] = useState<ReceiptDetail | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError("");
    api<ReceiptDetail>(`/api/server-activity?view=receipt&id=${encodeURIComponent(receipt.id)}&offset=${offset}`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setData(result); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [receipt.id, offset, retry]);
  return <>
      {error && <div role="alert" className="sp-note bad"><span>{error}</span> <button type="button" className="sp-btn sm" onClick={() => setRetry((n) => n + 1)}>Retry</button></div>}
      {!data && !error && <p className="muted loading-dots" role="status">Loading Transfer Receipt</p>}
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
      {data && (offset > 0 || data.next !== null) && <div className="sp-flex">
        {offset > 0 && <button type="button" className="sp-btn sm" onClick={() => setOffset(Math.max(0, offset - 10))}>Previous</button>}
        {data.next !== null && <button type="button" className="sp-btn sm" onClick={() => setOffset(data.next!)}>Next</button>}
      </div>}
  </>;
}

export function walletAlertId(row: WalletAlert, account = row.account_id) {
  return `${account}|${row.previous_at}|${row.sampled_at}`;
}

export function WalletAlertDetails({ alert }: { alert: WalletAlert }) {
  const [transactions, setTransactions] = useState(false);
  const [error, setError] = useState("");
  const interval = useMemo(() => ({ account: alert.account_id, from: alert.previous_at, to: alert.sampled_at }), [alert.account_id, alert.previous_at, alert.sampled_at]);
  return <>
    <div className="sp-grid" style={{ "--sp-min": "150px" } as React.CSSProperties}>
      <Stat label="Before" value={displayAmount(alert.previous)} />
      <Stat label="After" value={displayAmount(alert.credits)} />
      <Stat label="Change" value={signedAmount(alert.delta)} />
    </div>
    <Facts items={[
      ["Compared Samples", <><ActivityTime value={alert.previous_at} /> – <ActivityTime value={alert.sampled_at} /></>],
      ["Admin Adjustments in Interval", alert.admin_adjustment !== null ? signedAmount(alert.admin_adjustment) : null],
      ["Change After Admin Adjustments", alert.admin_adjustment !== null ? signedAmount(BigInt(alert.delta) - BigInt(alert.admin_adjustment)) : null],
      ["Recorded Order Value", alert.exchange ? `${displayAmount(alert.exchange.value)} Solari` : null]
    ]} />
    {alert.exchange && !transactions && <div><button type="button" className="sp-btn" onClick={() => setTransactions(true)}>View Transactions <span>({displayAmount(alert.exchange.events)})</span></button></div>}
    {transactions && <section className="sp-stack-s"><h3 className="sp-activity-section">Exchange Activity in Interval</h3>
      {error && <div role="alert" className="sp-note bad">{error}</div>}
      <ExchangeTransactionsTab interval={interval} onError={setError} />
    </section>}
  </>;
}

/** One session, with the character's level and experience of the last week. */
export function SessionDetails({ session }: { session: SessionsView["sessions"][number] }) {
  const [data, setData] = useState<SessionsView | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api<SessionsView>(`/api/server-activity?${new URLSearchParams({ view: "sessions", account: session.account_id, q: "" })}`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setData(result); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [session.account_id]);
  const samples = [...(data?.progression || [])].sort((a, b) => Date.parse(a.sampled_at) - Date.parse(b.sampled_at));
  const xp = samples.filter((row) => row.xp !== null).map((row) => Number(row.xp));
  const level = [...samples].reverse().find((row) => row.level !== null)?.level;
  const solari = samples.length > 1 ? BigInt(samples.at(-1)!.credits) - BigInt(samples[0].credits) : null;
  return <>
    <div className="sp-grid" style={{ "--sp-min": "150px" } as React.CSSProperties}>
      <Stat label={session.active ? "Online For" : "Played"} value={duration(session.active_seconds)} />
      <Stat label="Level" value={level ?? "—"} />
      <Stat label="Solari This Week" value={solari === null ? "—" : signedAmount(solari)} />
    </div>
    {error ? <div role="alert" className="sp-note bad">{error}</div> : <div>
      <div className="sp-flex between"><h3>Experience, Last 7 Days</h3>{xp.length > 1 && <span className="sp-activity-gain">{signedAmount(xp.at(-1)! - xp[0])} XP</span>}</div>
      {xp.length > 1 ? <TrendChart values={xp} label="XP" height={80} min={Math.min(...xp) * 0.98} max={Math.max(...xp) || 1} /> : <p className="muted">{data ? "No progress samples for this character yet." : <span className="loading-dots">Loading Server Activity</span>}</p>}
    </div>}
    <Facts items={[
      ["First Seen", <ActivityTime value={session.started_at} />],
      [session.active ? "Status" : "Last Seen", session.active ? "Online" : <ActivityTime value={session.last_seen_at} />]
    ]} />
    {samples.length > 0 && <details className="sp-more"><summary>Character Progress</summary><ActivityTable label="Character Progress" columns={[
      { label: "Sampled" }, { label: "Level", numeric: true }, { label: "XP", numeric: true }, { label: "XP Change", numeric: true }, { label: "Solari Credit", numeric: true }, { label: "Wallet Change", numeric: true }
    ]} rows={[...samples].reverse().map((row) => ({ id: row.sampled_at, cells: [
      <ActivityTime value={row.sampled_at} />, row.level ?? "—", row.xp === null ? "—" : displayAmount(row.xp), row.xp_change === null ? "—" : signedAmount(row.xp_change),
      displayAmount(row.credits), row.credits_change === null ? "—" : signedAmount(row.credits_change)
    ] }))} /></details>}
  </>;
}
