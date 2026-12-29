import { useEffect, useState, type ReactNode } from "react";
import { Archive, ArrowRight, CalendarClock, Check, Minus, X } from "lucide-react";
import type { Tab } from "../../App";
import { backupsApi } from "../../api/backups";
import { serverApi, type PerformanceSnapshot } from "../../api/server";
import type { LiveMapMemoryRow } from "../../api/maps";
import { Avatar, Expand, Facts, Meter, openable, RunButton, Segments, SortableGrid, Stat, toast, TrendChart } from "../../spatial";
import { friendlyMapName } from "../maps/mapNames";
import { formatDuration, sortedBackups, timeAgo, type NextRestart } from "./homeGlanceData";
import { type HomeLive } from "./useHomeLive";
import { useFloatingFrame } from "../../skins/frame";
import { finishedTask } from "../../lib/tasks";

type Row = Record<string, unknown>;
const ORDER_KEY = "dune-console:home-glance-order";
const TILES = ["players", "memory", "restart", "load", "backup", "readiness", "tanks", "version"] as const;
export type TileId = typeof TILES[number];
const TITLES: Record<TileId, string> = { players: "Players Online", memory: "Memory per Map", restart: "Next Restart", load: "CPU Load", backup: "Last Backup", readiness: "Readiness", tanks: "Regis Tanks", version: "Version" };
/** Tile sizes of the floating frame. */
const SIZE: Partial<Record<TileId, string>> = { players: "tall", memory: "wide", load: "wide", tanks: "wide" };
const gb = (bytes: number) => (bytes / 2 ** 30).toFixed(1);
const text = (value: unknown) => String(value ?? "");
const day = (at: number) => new Date(at).toLocaleString(undefined, { weekday: "long", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function readOrder(): TileId[] {
  let stored: unknown = [];
  try { stored = JSON.parse(window.localStorage.getItem(ORDER_KEY) || "[]"); } catch { /* Storage blocked or damaged: default order. */ }
  const known = (Array.isArray(stored) ? stored : []).filter((id): id is TileId => TILES.includes(id as TileId));
  return [...new Set([...known, ...TILES])];
}
export function useTileOrder() {
  const [order, setOrder] = useState(readOrder);
  return { order, save(ids: readonly string[]) {
    setOrder(ids as TileId[]);
    try { window.localStorage.setItem(ORDER_KEY, JSON.stringify(ids)); } catch { /* Per-viewer convenience only. */ }
  }, defaults: TILES };
}

export type HomeTilesProps = {
  live: HomeLive; order: readonly TileId[]; onOrder: (ids: string[]) => void; hidden?: readonly TileId[];
  running: boolean; capacity: string; restart: NextRestart | null | undefined; restartAt: number | null; backupAt: number | null;
  performance: PerformanceSnapshot | null; cpuTrend: number[]; readiness: { id: string; label: string; tone: "pass" | "warn" | "fail" | "info" }[];
  readinessDetail: ReactNode; performanceDetail: ReactNode; highlights: ReactNode; facts: [string, ReactNode][];
  onNavigate?: (tab: Tab) => void; onReload: () => void; onCheck: () => Promise<unknown>;
};

/** The live tiles of Home. Every tile opens into its own detail view and can be moved by its handle. */
export function HomeTiles(props: HomeTilesProps) {
  const floating = useFloatingFrame();
  const { live, order, onOrder, hidden = [], running, capacity, restart, restartAt, backupAt, performance, cpuTrend, readiness, facts, onNavigate, onReload } = props;
  const [open, setOpen] = useState<{ id: TileId; origin: HTMLElement } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 30000); return () => window.clearInterval(timer); }, []);
  const go = (tab: Tab) => { setOpen(null); onNavigate?.(tab); };
  const link = (tab: Tab, label: string) => onNavigate && <button type="button" className="sp-btn ghost" onClick={() => go(tab)}>{label}<ArrowRight size={16} aria-hidden="true" /></button>;
  const backups = live.backups && sortedBackups(live.backups), newest = backups?.[0];
  const cpu = performance?.cpuPercent == null ? "–" : `${Math.round(performance.cpuPercent)}%`;
  const recent = (live.history?.samples || []).slice(-36).map((entry) => entry.cpuPercent);
  const trend = recent.length > 2 ? performance?.cpuPercent == null ? recent : [...recent, performance.cpuPercent] : cpuTrend;
  const createBackup = <RunButton className="sp-btn sm" busyLabel="Creating…" doneLabel="Created" onError={(message) => toast("Backup Failed", { text: message, tone: "danger" })} run={async () => {
    const final = await finishedTask((await backupsApi.create()).task);
    if (final.status !== "succeeded") throw new Error(final.errorMessage || "The backup did not finish.");
    toast("Backup Created");
    onReload();
  }}><Archive size={16} aria-hidden="true" />Create Backup</RunButton>;
  const queued = restart?.kind === "queued" ? live.queue?.slice().sort((a, b) => a.remainingSeconds - b.remainingSeconds)[0] : undefined;
  const restartAction = queued && queued.status === "counting"
    ? <RunButton className="sp-btn sm" busyLabel="Cancelling…" doneLabel="Cancelled" onError={(message) => toast("Restart Not Cancelled", { text: message, tone: "danger" })} run={async () => { await serverApi.cancelRestartQueue({ id: queued.id }); onReload(); }}><X size={16} aria-hidden="true" />Cancel Restart</RunButton>
    : onNavigate && <button type="button" className="sp-btn sm" onClick={() => go("Server Control")}><CalendarClock size={16} aria-hidden="true" />Change Schedule</button>;

  const loading = <p className="muted loading-dots">Loading</p>, missing = <p className="muted">Unavailable</p>;
  const value = (state: unknown, content: ReactNode) => state === undefined ? loading : state === null ? missing : content;
  const big: Record<Exclude<TileId, "tanks" | "readiness" | "memory">, ReactNode> = {
    players: <div className="sp-home-huge sp-num">{running ? live.players === undefined ? "–" : live.players?.online ?? "–" : 0}{capacity && <small>of {capacity}</small>}</div>,
    restart: value(restart, <div><div className="sp-home-big sp-num">{!restart || restart.kind === "none" ? "Not Scheduled" : restart.kind === "queued" ? restart.restarting ? "Restarting" : <Countdown seconds={restart.seconds} /> : restartAt ? <Countdown until={restartAt} /> : restart.time}</div>
      <p className="muted">{!restart || restart.kind === "none" ? "The daily restart is turned off." : restart.kind === "queued" ? restart.target : restartAt ? day(restartAt) : "Daily Restart"}</p></div>),
    load: <div className="sp-home-big sp-num">{cpu}</div>,
    backup: value(live.backups, newest ? <div><div className="sp-home-big">{Number(newest.createdSort) ? timeAgo(Number(newest.createdSort), now) : text(newest.created)}</div><p className="muted">{text(newest.size)}{backupAt ? <>, <span>next at {new Date(backupAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</span></> : null}</p></div>
      : <div><div className="sp-home-big">No Backup Yet</div><p className="muted">Create one before the next update.</p></div>),
    version: <div><div className="sp-home-big">{live.console ? `v${live.console.replace(/^v/i, "")}` : "–"}</div><p className="muted">{live.game && <>Game build <span className="sp-num">{live.game.installed}</span></>}</p></div>
  };
  const body: Record<TileId, ReactNode> = {
    players: <>{big.players}<div className="sp-home-people">{!running ? <p className="muted">Players can join again once the Battlegroup runs.</p> : live.players === undefined ? loading : live.players === null ? missing : live.players.rows.length ? live.players.rows.slice(0, 4).map((row) => <Person row={row} key={text(row.actor_id)} />) : live.players && <p className="muted">Nobody is online right now.</p>}</div></>,
    memory: value(live.memory, live.memory?.length ? <div className="sp-home-memory">{live.memory.slice(0, 6).map((row) => <MemoryRow row={row} key={row.container} />)}</div> : <p className="muted">No Map Is Running</p>),
    restart: <>{big.restart}<div className="sp-home-foot">{restartAction}</div></>,
    load: <div className="sp-home-load">{big.load}<TrendChart values={trend} label="CPU Load" height={104} max={Math.max(50, ...trend)} /></div>,
    backup: <>{big.backup}<div className="sp-home-foot">{createBackup}</div></>,
    readiness: <ul className="sp-home-ready">{readiness.map((item) => <li key={item.id}><span className={item.tone === "pass" ? "sp-ok" : item.tone === "fail" ? "sp-bad" : "sp-warn"}>{item.tone === "pass" ? <Check size={15} aria-hidden="true" /> : item.tone === "fail" ? <X size={15} aria-hidden="true" /> : <Minus size={15} aria-hidden="true" />}</span>{item.label}</li>)}</ul>,
    tanks: null,
    version: <>{big.version}<div className="sp-home-foot">{live.game?.latest && <span className="sp-badge warn">Update Available</span>}</div></>
  };
  const total = live.memory?.reduce((sum, row) => sum + row.usedBytes, 0) || 0;
  const tightest = live.memory?.slice().sort((a, b) => b.percent - a.percent)[0];
  const detail: Record<TileId, { width?: number; height: number; body: () => ReactNode }> = {
    players: { height: 560, body: () => <><div className="sp-rows sp-home-plain">{live.players?.rows.map((row) => <div className="sp-row" style={{ "--sp-cols": "minmax(0,1.6fr) 1fr 90px auto" } as React.CSSProperties} key={text(row.actor_id)}><Person row={row} note={text(row.guild_name || row.guild)} /><span className="muted hide-s">{friendlyMapName(text(row.map))}</span><span className="sp-num hide-s">{row.level != null && <>Level {text(row.level)}</>}</span>{onNavigate && <button type="button" className="sp-btn sm" onClick={() => go("Players")}>Open Player</button>}</div>)}</div><div className="sp-flex">{link("Players", "All Players")}</div></> },
    memory: { height: 640, body: () => <><div className="sp-grid" style={{ "--sp-min": "150px" } as React.CSSProperties}><Stat label="All Maps" value={`${gb(total)} GB`} />{performance && <Stat label="Whole Host" value={`${gb(performance.memory.usedBytes)} GB`} note={`of ${gb(performance.memory.totalBytes)} GB`} />}{tightest && <Stat label="Tightest Map" value={friendlyMapName(tightest.map)} note={`${Math.round(tightest.percent)}% of its limit`} />}</div>
      <div className="sp-rows sp-home-plain">{live.memory?.map((row) => <div className="sp-row" style={{ "--sp-cols": "minmax(0,13rem) minmax(0,34rem) 120px" } as React.CSSProperties} key={row.container}><strong className="sp-home-map">{friendlyMapName(row.map)}</strong><span className="hide-s"><Meter value={row.percent} tone={row.percent >= 90 ? "bad" : ""} label={friendlyMapName(row.map)} /></span><span className="sp-num muted right">{gb(row.usedBytes)} / {gb(row.limitBytes)} GB</span></div>)}</div><div className="sp-flex">{link("Maps", "Open Maps")}</div></> },
    restart: { width: 620, height: 480, body: () => <>{restartAt && <ol className="sp-home-plan">{restart?.kind === "daily" && restart.notify > 0 && <li><b className="sp-num">{clock(restartAt - restart.notify * 60000)}</b><span>Players see a warning in the chat</span></li>}<li><b className="sp-num">{clock(restartAt)}</b><span>The Battlegroup restarts and players are disconnected</span></li></ol>}<div className="sp-flex">{restartAction}</div></> },
    load: { height: 640, body: () => <LoadDetail live={live} fallback={cpuTrend}>{props.performanceDetail}</LoadDetail> },
    backup: { width: 640, height: 540, body: () => <><div className="sp-rows sp-home-plain">{backups?.slice(0, 5).map((row) => <div className="sp-row" style={{ "--sp-cols": "minmax(0,16rem) minmax(0,1fr)" } as React.CSSProperties} key={text(row.name)}><div className="sp-cell"><div><strong className="sp-num">{text(row.created)}</strong><small>{text(row.type)}</small></div></div><span className="sp-num muted">{text(row.size)}</span></div>)}</div><div className="sp-flex">{createBackup}{link("Backups", "All Backups")}</div></> },
    readiness: { width: 680, height: 560, body: () => <>{props.readinessDetail}<div className="sp-flex"><RunButton className="sp-btn" busyLabel="Checking…" doneLabel="Checked" run={props.onCheck}>Run Checks</RunButton>{link("Server Control", "Server Control")}</div></> },
    tanks: { width: 780, height: 640, body: () => <>{props.highlights}<div className="sp-flex">{onNavigate && <button type="button" className="sp-btn primary" onClick={() => go("Experimental Features")}>Open Experimental Features</button>}{link("Players", "Open Players")}</div></> },
    version: { width: 600, height: 480, body: () => <><Facts items={[["Console", live.console ? `v${live.console.replace(/^v/i, "")}` : ""], ["Installed Game Build", live.game?.installed], ["Available Game Build", live.game?.latest], ...facts]} />{onNavigate && <div className="sp-flex"><button type="button" className={`sp-btn ${live.game?.latest ? "primary" : ""}`} onClick={() => go("Updates")}>{live.game?.latest ? "Review Update" : "Open Updates"}</button></div>}</> }
  };
  const head = (id: TileId) => id === "tanks" ? <><img src="/images/features/regis-tank.jpg" alt="Regis Tanks in Hagga Basin" /><div className="sp-home-tankbar"><div><h2>Regis Tanks</h2><p>Six Tier 6 presets for Hagga Basin</p></div><span className="sp-badge warn">Experimental</span></div></>
    : <div><h2>{TITLES[id]}</h2>{["players", "restart", "load", "backup", "version"].includes(id) && big[id as keyof typeof big]}</div>;
  const shown = order.filter((id) => !hidden.includes(id));

  return <>
    <SortableGrid items={shown.map((id) => ({ id }))} onOrder={(ids) => onOrder([...ids, ...hidden])} className="sp-home-bento" itemClassName={floating ? (item) => SIZE[item.id] || "" : undefined} handleLabel={(item) => `Move ${TITLES[item.id]}`}
      render={({ id }, handle) => <article className={`sp-card sp-home-tile ${id}`} {...openable((origin) => setOpen({ id, origin }), `Open ${TITLES[id]}`)}>
        {id === "tanks" ? <><img src="/images/features/regis-tank.jpg" alt="Regis Tanks in Hagga Basin" /><div className="sp-home-tankbar"><div><h2>Regis Tanks</h2><p>Six Tier 6 presets for Hagga Basin</p></div><span className="sp-badge warn">Experimental</span>{handle}</div></>
          : <><div className="sp-home-tilehead"><h2>{TITLES[id]}</h2>{handle}</div>{body[id]}</>}
      </article>} />
    {open && <Expand inline origin={open.origin} label={TITLES[open.id]} header={head(open.id)} width={detail[open.id].width || 760} height={detail[open.id].height} className={`sp-home-view ${open.id}`} onClose={() => setOpen(null)}>{detail[open.id].body()}</Expand>}
  </>;
}

const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function Person({ row, note }: { row: Row; note?: string }) {
  const name = text(row.character_name) || "Unknown";
  return <div className="sp-cell"><Avatar name={name} /><div><strong className="sp-home-name" title={name} data-no-translate>{name}</strong><small>{note ?? friendlyMapName(text(row.map))}</small></div></div>;
}
function MemoryRow({ row }: { row: LiveMapMemoryRow }) {
  const name = friendlyMapName(row.map);
  return <div><span className="sp-home-map" title={name}>{name}</span><Meter value={row.percent} tone={row.percent >= 90 ? "bad" : ""} label={name} /><span className="sp-num muted">{gb(row.usedBytes)} GB</span></div>;
}
/** Ticks between polls so a running countdown does not jump. */
function Countdown({ seconds = 0, until }: { seconds?: number; until?: number }) {
  const [left, setLeft] = useState(() => until === undefined ? seconds : Math.max(0, Math.round((until - Date.now()) / 1000)));
  useEffect(() => {
    const end = until ?? Date.now() + seconds * 1000;
    const tick = () => setLeft(Math.max(0, Math.round((end - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [seconds, until]);
  return <>{formatDuration(left)}</>;
}
function LoadDetail({ live, fallback, children }: { live: HomeLive; fallback: number[]; children: ReactNode }) {
  const [metric, setMetric] = useState<"cpu" | "memory">("cpu");
  const samples = live.history?.samples || [], recorded = samples.length > 2;
  const values = metric === "cpu" ? recorded ? samples.map((entry) => entry.cpuPercent) : fallback : samples.map((entry) => entry.memoryUsedBytes / 2 ** 30);
  const unit = metric === "cpu" ? "%" : " GB";
  return <>
    {recorded && <Segments items={[{ id: "cpu", label: "CPU" }, { id: "memory", label: "Memory" }]} value={metric} onChange={setMetric} label="Metric" />}
    {values.length > 1 && <figure className="sp-home-trend"><TrendChart values={values} label={metric === "cpu" ? "CPU" : "Memory"} height={190} /><figcaption className="sp-num"><span>{recorded ? clock(Date.parse(samples[0].at)) : "Since Opening This Page"}</span><span>Peak {Math.round(Math.max(...values))}{unit}, average {Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)}{unit}</span><span>Now</span></figcaption></figure>}
    {children}
  </>;
}
