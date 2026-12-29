import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Activity, ArrowLeftRight, Bell, Clock3, History, ListFilter, RefreshCw, ScanSearch, ShieldAlert, SlidersHorizontal, Wallet, X, type LucideIcon } from "lucide-react";
import { api } from "../../api/client";
import { friendlyMapName } from "../maps/mapNames";
import { Actions, Dialog, Empty, Expand, Facts, Meter, MenuButton, PageHead, RunButton, SearchExpand, Segments, Skeleton, toast, type MenuItem } from "../../spatial";
import { ActivityCharacterFilter, type ActivityCharacter } from "./ActivityCharacterFilter";
import { ArrivalInspection, type ArrivalSummary } from "./ArrivalInspection";
import { ActivityChart, type ChartMetric } from "./ActivityChart";
import { lastHours, onlinePerHour, solariPerHour, HOUR } from "./hourlyValues";
import {
  ActivityTable, ActivityTime, atLeast, CheatFlagDetails, displayAmount, duration, FLAG_LABELS, flagName, MIN_SEVERITY_OPTIONS, SessionDetails, SEVERITY_LABEL, SEVERITY_TONE, signedAmount, TransferReceipt, WalletAlertDetails, walletAlertId,
  type CheatFlagsView, type EconomyView, type OpenPlayerCombat, type SessionsView, type TransferView
} from "./ActivityDetails";
import { ActivityTimeline, TimelineHead, type TimelineEntry } from "./ActivityTimeline";
import { useFloatingFrame } from "../../skins/frame";
import "./spatial.css";

type Kind = "sessions" | "economy" | "cheat-flags" | "transfers";
type Views = { sessions?: SessionsView; economy?: EconomyView; "cheat-flags"?: CheatFlagsView; transfers?: TransferView };
type Entry = TimelineEntry & { kind: Kind; words: string; detail?: { label: string; width: number; height: number; body: (close: () => void) => React.ReactNode }; character?: ActivityCharacter };
const KINDS: { id: Kind; label: string }[] = [{ id: "sessions", label: "Sessions" }, { id: "economy", label: "Economy" }, { id: "cheat-flags", label: "Cheat Flags" }, { id: "transfers", label: "Transfers" }];
const ICONS: Record<Kind, LucideIcon> = { sessions: Clock3, economy: Wallet, "cheat-flags": ShieldAlert, transfers: ArrowLeftRight };
const hourFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

function read<T>(view: Kind, account: string, extra: Record<string, string> = {}, signal?: AbortSignal) {
  return api<T>(`/api/server-activity?${new URLSearchParams({ view, account, q: "", ...extra })}`, { signal });
}

export function ServerActivityPanel({ onOpenPlayerCombat }: { onOpenPlayerCombat?: OpenPlayerCombat }) {
  const floating = useFloatingFrame();
  const [views, setViews] = useState<Views>({});
  const [errors, setErrors] = useState<Partial<Record<Kind, string>>>({});
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [metric, setMetric] = useState<ChartMetric>("online");
  const [kind, setKind] = useState<"all" | Kind>("all");
  const [query, setQuery] = useState("");
  const [hour, setHour] = useState<number | null>(null);
  const [character, setCharacter] = useState<ActivityCharacter | null>(null);
  const [minSeverity, setMinSeverity] = useState("");
  const [flagType, setFlagType] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [thresholdOpen, setThresholdOpen] = useState(false);
  const [opened, setOpened] = useState<{ id: string; origin: HTMLElement } | null>(null);
  const generation = useRef(0);
  const account = character?.id ?? "0";

  // Four records, read together. One that cannot be read leaves the others in place.
  useEffect(() => {
    const controller = new AbortController();
    const id = ++generation.current;
    setLoading(true);
    const flagFilter = { ...(flagType ? { type: flagType } : {}), ...(minSeverity ? { severity: minSeverity } : {}) };
    void Promise.allSettled([
      read<SessionsView>("sessions", account, {}, controller.signal), read<EconomyView>("economy", account, {}, controller.signal),
      read<CheatFlagsView>("cheat-flags", account, flagFilter, controller.signal), read<TransferView>("transfers", account, {}, controller.signal)
    ]).then(([sessions, economy, flags, transfers]) => {
      if (controller.signal.aborted || generation.current !== id) return;
      const value = <T,>(result: PromiseSettledResult<T>) => result.status === "fulfilled" ? result.value : undefined;
      const reason = (result: PromiseSettledResult<unknown>) => result.status === "rejected" ? result.reason instanceof Error ? result.reason.message : String(result.reason) : undefined;
      setViews({ sessions: value(sessions), economy: value(economy), "cheat-flags": value(flags), transfers: value(transfers) });
      setErrors({ sessions: reason(sessions), economy: reason(economy), "cheat-flags": reason(flags), transfers: reason(transfers) });
      setNow(Date.now());
      setLoading(false);
    });
    return () => controller.abort();
  }, [account, flagType, minSeverity, refresh]);

  async function loadOlder() {
    const id = generation.current;
    const flags = views["cheat-flags"], transfers = views.transfers;
    const [moreFlags, moreTransfers] = await Promise.all([
      flags?.next ? read<CheatFlagsView>("cheat-flags", account, { before: flags.next, ...(flagType ? { type: flagType } : {}), ...(minSeverity ? { severity: minSeverity } : {}) }) : null,
      transfers?.next ? read<TransferView>("transfers", account, { before: transfers.next }) : null
    ]);
    if (generation.current !== id) return false;
    setViews((current) => ({
      ...current,
      ...(moreFlags && current["cheat-flags"] ? { "cheat-flags": { ...current["cheat-flags"], flags: [...current["cheat-flags"].flags, ...moreFlags.flags], next: moreFlags.next } } : {}),
      ...(moreTransfers && current.transfers ? { transfers: { ...current.transfers, entries: [...current.transfers.entries, ...moreTransfers.entries], next: moreTransfers.next } } : {})
    }));
    return true;
  }

  const entries = useMemo(() => buildEntries(views, account !== "0", onOpenPlayerCombat), [views, account, onOpenPlayerCombat]);
  const slots = useMemo(() => lastHours(now), [now]);
  const values = useMemo(() => ({ online: onlinePerHour(slots, views.sessions?.sessions || []), solari: solariPerHour(slots, views.economy?.samples || []) }), [slots, views]);
  const words = query.trim().toLowerCase();
  const matches = (entry: Entry) => (hour === null || (Date.parse(entry.at) >= slots[hour].from && Date.parse(entry.at) < slots[hour].from + HOUR)) && (!words || entry.words.includes(words));
  const inReach = entries.filter(matches);
  const shown = inReach.filter((entry) => kind === "all" || entry.kind === kind);
  const transfersOnly = kind === "transfers";
  const hasArrivals = Boolean(views.transfers?.gameCounts.length);
  const older = Boolean((!transfersOnly && views["cheat-flags"]?.next) || views.transfers?.next);
  const openEntry = entries.find((entry) => entry.id === opened?.id);
  const loaded = Object.keys(views).length > 0;
  const failures = KINDS.filter(({ id }) => errors[id]);
  const filtered = hour !== null || Boolean(character) || Boolean(minSeverity) || Boolean(flagType);
  const nearby = [...new Map(entries.flatMap((entry) => entry.character ? [[entry.character.id, entry.character] as const] : [])).values()].slice(0, 12);

  function changeSeverity(value: string) {
    // Keep the chosen type only while it still meets the new minimum.
    const current = views["cheat-flags"]?.types.find((row) => row.type === flagType);
    if (current && value && !atLeast(current.severity, value)) setFlagType("");
    setMinSeverity(value);
  }
  function changeCharacter(next: ActivityCharacter | null) { setCharacter(next); setFlagType(""); }
  function reset() { setHour(null); setQuery(""); setKind("all"); changeCharacter(null); setMinSeverity(""); }
  const filterMenu: MenuItem[] = [
    { heading: "Flag Severity" },
    ...[{ value: "", label: "All Severities" }, ...MIN_SEVERITY_OPTIONS].map(({ value, label }) => ({ label, checked: minSeverity === value, run: () => changeSeverity(value) })),
    "-", { heading: "Character" },
    { label: "All Characters", checked: !character, run: () => changeCharacter(null) },
    ...nearby.map((person) => ({ label: person.name, checked: character?.id === person.id, run: () => changeCharacter(person) })),
    "-", { label: "More Filters", note: "Find a character or a flag type", icon: SlidersHorizontal, run: () => setFilterOpen(true) }
  ];

  return <section className="sp-stack sp-activity server-activity">
    <PageHead title="Server Activity" intro="Who played, where the Solari went and what the game flagged for review.">
      <Actions primary={!floating && views.economy?.canConfigure && <button type="button" className="sp-btn" onClick={() => setThresholdOpen(true)}><Bell size={16} aria-hidden="true" />Wallet Alert Threshold</button>}
        secondary={<button type="button" className="sp-btn" disabled={loading} onClick={() => setRefresh((count) => count + 1)}><RefreshCw size={16} aria-hidden="true" />Refresh</button>}
        more={floating ? [views.economy?.canConfigure && { label: "Wallet Alert Threshold", note: "Choose what counts as a large change", icon: Bell, run: () => setThresholdOpen(true) }] : undefined}
      />
    </PageHead>
    {!loaded ? <Skeleton kinds={["chart", "rows"]} label="Loading Server Activity" /> : <>
      <ActivityChart metric={metric} onMetric={setMetric} slots={slots} values={values[metric]} selected={hour} onSelect={(next) => setHour(next === hour ? null : next)} single={character?.name}
        headline={metric === "online" ? views.sessions ? views.sessions.sessions.filter((row) => row.active).length : null : views.economy?.samples.at(-1) ? BigInt(views.economy.samples.at(-1)!.credits) : null}
        events={entries.map(({ at, tone }) => ({ at: Date.parse(at), tone }))} />
      {failures.map(({ id, label }) => <div className="sp-note bad" role="alert" key={id}><span><strong>{label}</strong>: {errors[id]}</span></div>)}
      <div className={transfersOnly ? "sp-stack sp-activity-transfers" : "sp-cols"} style={{ "--sp-a": "2.3fr" } as React.CSSProperties}>
        <section className="sp-card flush" aria-label="Activity" aria-busy={loading}>
          <div className="sp-activity-tools">
            <Segments label="Activity Type" value={kind} onChange={setKind} items={[{ id: "all" as const, label: "All", count: hasArrivals ? undefined : inReach.length }, ...KINDS.map(({ id, label }) => ({ id, label, count: id === "transfers" && hasArrivals ? undefined : inReach.filter((entry) => entry.kind === id).length }))]} />
            <div><SearchExpand label="Search Activity" width={220} value={query} onChange={setQuery} /><MenuButton label="Filter by Severity or Character" icon={ListFilter} items={filterMenu} /></div>
          </div>
          {transfersOnly && views.transfers && <Arrivals first={views.transfers} full />}
          {filtered && <div className="sp-activity-chosen">
            {hour !== null && <button type="button" className="sp-btn sm" onClick={() => setHour(null)}><span data-no-translate>{hourFormat.format(slots[hour].from)} – {hourFormat.format(slots[hour].from + HOUR)}</span><X size={14} aria-label="Remove Filter" /></button>}
            {character && <button type="button" className="sp-btn sm" onClick={() => changeCharacter(null)}><span data-no-translate>{character.name}</span><X size={14} aria-label="Remove Filter" /></button>}
            {minSeverity && <button type="button" className="sp-btn sm" onClick={() => changeSeverity("")}>{minSeverity === "high" ? "High Flags Only" : "Flags to Review"}<X size={14} aria-label="Remove Filter" /></button>}
            {flagType && <button type="button" className="sp-btn sm" onClick={() => setFlagType("")}>{flagName(flagType)}<X size={14} aria-label="Remove Filter" /></button>}
          </div>}
          {shown.length ? <ActivityTimeline label="Activity" now={now} entries={shown.map((entry) => ({ ...entry, open: entry.detail ? (origin: HTMLElement) => setOpened({ id: entry.id, origin }) : undefined }))} />
            : (transfersOnly || kind === "all" && hasArrivals && !entries.length) && !filtered && !words ? null
            : kind === "cheat-flags" && views["cheat-flags"]?.supported === false ? <Empty icon={ShieldAlert} title="This game database has no cheat log." />
              : entries.length || filtered ? <Empty icon={Activity} title="Nothing Matches">Try another filter, or reset them all.</Empty>
                : <Empty icon={Activity} title="No Activity Yet">Session history starts with the first successful sample.</Empty>}
          <div className="sp-activity-foot">
            {!shown.length && (filtered || words || (kind !== "all" && !transfersOnly)) ? <button type="button" className="sp-btn" onClick={reset}>Reset Filters</button>
              : older && hour === null ? <RunButton className="sp-btn ghost" busyLabel="Loading" doneLabel="Loaded" run={loadOlder} onError={(text) => toast("Loading Failed", { text, tone: "danger" })}><History size={16} aria-hidden="true" />Load Older Activity</RunButton>
                : shown.length > 0 && hour === null && <span>That is everything on record.</span>}
          </div>
        </section>
        {transfersOnly ? views.transfers && views.transfers.ledger.length > 0 && <section className="sp-card sp-activity-records"><TransferLedger transfers={views.transfers} /></section>
          : <Side views={views} single={Boolean(character)} />}
      </div>
    </>}
    {opened && openEntry?.detail && <Expand inline key={openEntry.id} origin={opened.origin} label={openEntry.detail.label} width={openEntry.detail.width} height={openEntry.detail.height} className="server-activity" onClose={() => setOpened(null)} header={<div className="sp-activity-row"><TimelineHead entry={openEntry} /></div>}>
      {(close) => <>{openEntry.detail!.body(close)}
        {openEntry.character && !character && <div><button type="button" className="sp-btn ghost" onClick={() => { close(); changeCharacter(openEntry.character!); }}><ListFilter size={16} aria-hidden="true" />Only This Character</button></div>}</>}
    </Expand>}
    {filterOpen && <Dialog title="Filter Activity" width={460} onClose={() => setFilterOpen(false)} footer={<button type="button" className="sp-btn primary" onClick={() => setFilterOpen(false)}>Done</button>}>
      <ActivityCharacterFilter players={views["cheat-flags"]?.players || views.sessions?.players || []} selected={character} onSelect={changeCharacter} />
      <label className="sp-field"><span>Severity</span><select value={minSeverity} onChange={(event) => changeSeverity(event.target.value)}>
        <option value="">All Severities</option>{MIN_SEVERITY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
      <label className="sp-field"><span>Flag Type</span><select value={flagType} onChange={(event) => setFlagType(event.target.value)}>
        <option value="">All Flag Types</option>{(views["cheat-flags"]?.types || []).filter((row) => !minSeverity || atLeast(row.severity, minSeverity)).map((row) => <option key={row.type} value={row.type}>{flagName(row.type)} ({displayAmount(row.count)})</option>)}</select></label>
    </Dialog>}
    {thresholdOpen && views.economy && <ThresholdDialog value={views.economy.threshold} onClose={() => setThresholdOpen(false)} onSaved={() => { setThresholdOpen(false); setRefresh((count) => count + 1); }} />}
  </section>;
}

function buildEntries(views: Views, single: boolean, onOpenPlayerCombat?: OpenPlayerCombat): Entry[] {
  const list: Entry[] = [];
  const add = (entry: Omit<Entry, "icon" | "words">, ...words: (string | null | undefined)[]) => list.push({ ...entry, icon: ICONS[entry.kind], words: words.filter(Boolean).join(" ").toLowerCase() });
  for (const row of views.sessions?.sessions || []) {
    const name = row.name || row.account_id, what = row.active ? "Joined the server" : "Left the server";
    add({ id: `session-${row.account_id}-${row.started_at}`, kind: "sessions", at: row.active ? row.started_at : row.ended_at || row.last_seen_at, tone: row.active ? "ok" : "", who: <span data-no-translate>{name}</span>, what,
      meta: row.active ? <span>Playing now</span> : <><span>First Seen</span> <ActivityTime value={row.started_at} /></>,
      side: row.active ? <span className="sp-badge ok">Online</span> : row.ended_at ? <span className="sp-num">{duration(row.active_seconds)}</span> : <span className="sp-badge">Awaiting Reconnect</span>,
      character: { id: row.account_id, name }, detail: { label: "Session", width: 780, height: 500, body: () => <SessionDetails session={row} /> } }, name, what);
  }
  const alerts = views.economy?.alerts || [], byId = new Map(alerts.map((row) => [walletAlertId(row), row]));
  // A server change that one player caused alone is shown once, with that player.
  const alone = new Set(alerts.filter((row) => row.account_id === "0" && row.soleAccountId && byId.get(walletAlertId(row, row.soleAccountId))?.delta === row.delta).map((row) => walletAlertId(row, row.soleAccountId!)));
  for (const row of alerts) {
    if (row.account_id === "0" && row.soleAccountId && alone.has(walletAlertId(row, row.soleAccountId))) continue;
    const total = row.account_id === "0", name = total ? "Server Total" : row.name || row.account_id;
    const context = [alone.has(walletAlertId(row)) && "Also Server Total", row.recordedTransfer && "Console Transfer in Interval", row.admin_adjustment !== null && "Admin Adjustments in Interval", row.exchange && "Exchange Activity in Interval", !row.recordedTransfer && row.admin_adjustment === null && "Source Unverified"].filter((text): text is string => Boolean(text));
    add({ id: `wallet-${walletAlertId(row)}`, kind: "economy", at: row.sampled_at, who: total ? name : <span data-no-translate>{name}</span>, what: "Large wallet change",
      meta: context.map((text, index) => <span key={text}>{index > 0 && ", "}<span>{text}</span></span>), side: <strong className={`sp-num ${BigInt(row.delta) > 0n ? "sp-ok" : "sp-bad"}`}>{signedAmount(row.delta)}</strong>,
      character: total ? undefined : { id: row.account_id, name }, detail: { label: "Wallet Alert", width: row.exchange ? 960 : 780, height: row.exchange ? 720 : 460, body: () => <WalletAlertDetails alert={row} /> } }, name, "large wallet change", ...context);
  }
  for (const row of views["cheat-flags"]?.flags || []) {
    const name = (row.type === "player_undermeshed" ? null : row.death?.victim) || row.name, known = Object.hasOwn(FLAG_LABELS, row.type);
    const place = row.death ? row.death.map ? friendlyMapName(row.death.map) : "Unknown Map" : ["player_undermeshed", "player_died", "died_in_no_dying_map"].includes(row.type) ? "No Matching Death Record" : "No Details Recorded";
    add({ id: `flag-${row.id}`, kind: "cheat-flags", at: row.event_time, tone: SEVERITY_TONE[row.severity], who: name ? <span data-no-translate>{name}</span> : "Unknown Character", what: known ? flagName(row.type) : <span data-no-translate>{row.type}</span>,
      meta: <>{!name && <><span data-no-translate>{row.fls_id}</span>, </>}<span>{place}</span></>, side: <span className={`sp-badge ${SEVERITY_TONE[row.severity]}`}>{SEVERITY_LABEL[row.severity]}</span>,
      character: row.account_id && row.name ? { id: row.account_id, name: row.name } : undefined,
      detail: { label: "Flag Details", width: 780, height: row.death ? 640 : 380, body: (close) => <>
        <div className={`sp-note ${row.severity === "high" ? "bad" : ""}`}><ShieldAlert size={17} aria-hidden="true" /><span>The game records these flags itself. A flag marks an event for review and is not proof of cheating.</span></div>
        {row.death ? <CheatFlagDetails row={row} death={row.death} onClose={close} onOpenPlayerCombat={onOpenPlayerCombat} /> : <Facts items={[["Recorded", <ActivityTime value={row.event_time} />], ["Severity", SEVERITY_LABEL[row.severity]], ["FLS ID", <code data-no-translate>{row.fls_id}</code>]]} />}
      </> } }, name, row.fls_id, flagName(row.type), place);
  }
  // Transfer receipts name no account, so they cannot follow a chosen character.
  for (const row of single ? [] : views.transfers?.entries || []) add({ id: `transfer-${row.id}`, kind: "transfers", at: row.recorded_at, who: "Transfer Receipt", what: "Character import completed",
    meta: <><span>{row.player_count} {row.player_count === 1 ? "Character" : "Characters"}</span>, <span>{row.base_count} {row.base_count === 1 ? "Base" : "Bases"}</span></>, side: row.game_build ? <span className="sp-badge" data-no-translate>{row.game_build}</span> : undefined,
    detail: { label: "Transfer Receipt", width: 780, height: 640, body: () => <TransferReceipt receipt={row} /> } }, "transfer receipt character import completed", row.game_build);
  return list.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

function Side({ views, single }: { views: Views; single: boolean }) {
  const [all, setAll] = useState(false);
  const days = [...(views.sessions?.days || [])].sort((a, b) => b.day.localeCompare(a.day)), shown = all ? days : days.slice(0, 7);
  const most = Math.max(1, ...shown.map((row) => row.logins)), samples = views.economy?.samples || [], transfers = views.transfers;
  const today = new Date().toISOString().slice(0, 10);
  return <div className="sp-stack sp-activity-aside">
    <section className="sp-card"><h2>{all ? "Last 30 Days" : "Last 7 Days"}</h2><p>Logins per day (UTC), {single ? "and average session." : "peak and average session."}</p>
      {shown.length ? <ul className="sp-activity-days" aria-label="Daily Sessions">{shown.map((row) => <li key={row.day} className={single ? "single" : ""}>
        <span>{row.day === today ? "Today" : <span data-no-translate>{`${new Date(`${row.day}T00:00:00Z`).toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" })} ${Number(row.day.slice(8))}`}</span>}</span>
        <Meter value={row.logins / most * 100} label={`${row.day}: ${row.logins}`} /><strong title="Observed Logins">{row.logins}</strong>
        {!single && <span title="Peak Online">{row.peak_online ?? "—"} <span>peak</span></span>}
        <span title="Average Completed Session">{row.average_seconds === null ? "—" : duration(row.average_seconds)}</span></li>)}</ul> : <p>Session history starts with the first successful sample.</p>}
      {days.length > 7 && <button type="button" className="sp-btn sm ghost" onClick={() => setAll(!all)}>{all ? "Show 7 Days" : "Show 30 Days"}</button>}
    </section>
    {(transfers?.gameCounts.length || transfers?.ledger.length || samples.length) ? <section className="sp-card sp-activity-records">
      {transfers && transfers.gameCounts.length > 0 && <Arrivals first={transfers} />}
      {transfers && transfers.ledger.length > 0 && <TransferLedger transfers={transfers} />}
      {samples.length > 0 && <details className="sp-more"><summary>Wallet Samples</summary><div className="sp-activity-samples"><ActivityTable label="Wallet Samples" columns={[{ label: "Sampled" }, { label: "Solari Credit", numeric: true }]} rows={[...samples].reverse().map((row) => ({ id: row.sampled_at, cells: [<ActivityTime value={row.sampled_at} />, displayAmount(row.credits)] }))} /></div></details>}
    </section> : null}
  </div>;
}

function TransferLedger({ transfers }: { transfers: TransferView }) {
  return <details className="sp-more"><summary>Transfer Ledger</summary>
    <ActivityTable label="Transfer Ledger" columns={[{ label: "Recorded" }, { label: "Entry" }, { label: "Character or Base Reference" }]}
      rows={transfers.ledger.map((row, id) => ({ id, cells: [<ActivityTime value={row.transferred_at} />, row.mode || row.kind, row.name || row.target_ref || "—"] }))} />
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
    {id && <button type="button" className="sp-btn sm arrival-action" aria-haspopup="dialog" onClick={() => open(id)}>
      <ScanSearch size={16} aria-hidden="true" /> <span>{captured ? "Inspect Arrival" : "Previous Arrival"}</span>
    </button>}
  </div>;
}

/** The game's counts have their own pagination, separate from Console import receipts. */
function Arrivals({ first, full = false }: { first: TransferView; full?: boolean }) {
  const [arrivalId, setArrivalId] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [later, setLater] = useState<TransferView | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const data = later || first;
  useEffect(() => {
    setPage(0);
    setLater(null);
    setBusy(false);
    return () => { pending.current?.abort(); pending.current = null; };
  }, [first.gameCounts]);
  async function show(next: number) {
    if (pending.current) return false;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    try {
      const result = next ? await read<TransferView>("transfers", "0", { gamePage: String(next) }, request.signal) : null;
      if (request.signal.aborted) return false;
      setLater(result);
      setPage(next);
      return true;
    } catch (cause) {
      if (request.signal.aborted) return false;
      throw cause;
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  const failed = (text: string) => toast("Loading Failed", { text, tone: "danger" });
  const roster = <>
    {data.gameCounts.length > 0 ? <>
      <p className="muted">Game counts can include transfers on other servers. Last Detected shows when the Console noticed a new or higher count. New arrival snapshots are kept for 90 days. Earlier records may have no snapshot.</p>
      <ActivityTable label="Game Transfer Counts" columns={[{ label: "Character" }, { label: "Status" }, { label: "Last Detected" }, { label: "Recorded Transfers", numeric: true }, { label: "Snapshot" }]}
        rows={data.gameCounts.map((row, id) => ({ id, cells: [
          <div className="activity-table-lines"><strong data-no-translate>{row.name || "—"}</strong>{row.deleted && row.current_name && <span className="muted"><span>Current Character</span> · <span data-no-translate>{row.current_name}</span></span>}</div>,
          row.deleted ? "Deleted" : "Active", row.detected_at ? <ActivityTime value={row.detected_at} /> : "Unknown", displayAmount(row.count),
          <ArrivalAction row={row} open={setArrivalId} />
        ] }))} />
    </> : <p className="muted">No incoming transfers recorded yet.</p>}
    {(page > 0 || data.hasMoreGameCounts) && <div className="sp-flex sp-activity-pages">
      {page > 0 && <RunButton disabled={busy} className="sp-btn sm" busyLabel="Loading" doneLabel="Loaded" run={() => show(page - 1)} onError={failed}>Previous Characters</RunButton>}
      {data.hasMoreGameCounts && <RunButton disabled={busy} className="sp-btn sm" busyLabel="Loading" doneLabel="Loaded" run={() => show(page + 1)} onError={failed}>Next Characters</RunButton>}
    </div>}
  </>;
  return <>
    {full
      ? <section className="activity-arrivals" aria-label="Incoming Characters"><h2>Incoming Characters</h2>{roster}</section>
      : <details className="sp-more activity-arrivals" open><summary>Incoming Characters</summary>{roster}</details>}
    {arrivalId && <ArrivalInspection arrivalId={arrivalId} onClose={() => setArrivalId(null)} />}
  </>;
}

function ThresholdDialog({ value, onClose, onSaved }: { value: string; onClose: () => void; onSaved: () => void }) {
  const [threshold, setThreshold] = useState(value);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function save(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      await api("/api/server-activity/alerts", { method: "POST", body: JSON.stringify({ threshold }) });
      toast("Threshold Saved");
      onSaved();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPending(false);
    }
  }
  return <Dialog title="Wallet Alert Threshold" width={440} onClose={onClose}>
    <form className="sp-stack" onSubmit={save}>
      <label className="sp-field"><span>Alert Threshold</span><input aria-describedby="activity-threshold-hint" type="number" min="0" max="1000000000000" step="1" required disabled={pending} value={threshold} onChange={(event) => setThreshold(event.target.value)} />
        <small id="activity-threshold-hint">A wallet that changes by at least this much between two hourly samples appears in the timeline. Set to 0 to disable wallet alerts.</small></label>
      {error && <div role="alert" className="sp-note bad">{error}</div>}
      <div className="sp-flex sp-activity-end"><button type="button" className="sp-btn ghost" onClick={onClose}>Cancel</button><button type="submit" className="sp-btn primary" disabled={pending || threshold === value}>Save Threshold</button></div>
    </form>
  </Dialog>;
}
