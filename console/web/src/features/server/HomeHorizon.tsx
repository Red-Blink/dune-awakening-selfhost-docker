import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Archive, RotateCw } from "lucide-react";
import { api } from "../../api/client";
import type { PerformanceHistory, PerformanceSnapshot, RestartHistoryRow } from "../../api/server";
import { AHEAD_HOURS, BACK_HOURS, HOUR, playersOverTime, restartsWithin, valueAt, type RecordedSession, type TimelinePoint } from "./homeTimelineData";

export type HorizonEvent = { kind: "backup" | "restart"; at: number; run: () => void };
const SPAN = BACK_HOURS + AHEAD_HOURS, FOOT = 14, TOP = 26;
const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** The day as dunes: players in front, CPU and memory behind, all from recorded readings. Right of the sun only scheduled events are shown. */
export function HomeHorizon({ playersOnline, performance, history, restarts, events, running }: {
  playersOnline: number | null; performance: PerformanceSnapshot | null; history: PerformanceHistory | null; restarts: RestartHistoryRow[]; events: HorizonEvent[]; running: boolean;
}) {
  const root = useRef<HTMLElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const [sessions, setSessions] = useState<RecordedSession[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [size, setSize] = useState({ width: 0, height: 212 });
  const [picked, setPicked] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      if (document.hidden) return;
      setNow(Date.now());
      try {
        const result = await api<{ sessions?: RecordedSession[] }>("/api/server-activity?view=sessions&account=0&q=", { signal: controller.signal });
        if (!controller.signal.aborted) setSessions(Array.isArray(result?.sessions) ? result.sessions : []);
      } catch { /* No permission or no recording: the player dune stays flat. */ }
    }
    void load();
    const timer = window.setInterval(() => { void load(); }, 60000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, []);
  useLayoutEffect(() => {
    const element = area.current;
    if (!element) return undefined;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight || 212 });
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const start = now - BACK_HOURS * HOUR;
  const layers = useMemo(() => {
    const samples = (history?.samples || []).map((entry) => ({ ...entry, time: Date.parse(entry.at) })).filter((entry) => entry.time >= start && entry.time <= now);
    const total = performance?.memory.totalBytes || 0;
    return {
      players: playersOverTime(sessions, now),
      cpu: samples.map((entry): TimelinePoint => ({ at: entry.time, value: entry.cpuPercent })),
      memory: samples.map((entry): TimelinePoint => ({ at: entry.time, value: entry.memoryUsedBytes })),
      total
    };
  }, [sessions, history, now, start, performance?.memory.totalBytes]);

  const { width, height } = size;
  const x = (at: number) => (at - start) / (SPAN * HOUR) * width;
  const nowX = x(now);
  const topPlayers = Math.max(4, playersOnline || 0, ...layers.players.map((point) => point.value)) * 1.15;
  const y = (share: number) => height - FOOT - Math.max(0, Math.min(1, share)) * (height - TOP - FOOT);
  // Following the pointer moves only the sun and the numbers, not the dunes.
  const { memory, cpu, players } = useMemo(() => {
    const shape = (points: TimelinePoint[], share: (value: number) => number) => {
      if (points.length < 2) return null;
      const soft = soften(points.map((point) => point.value));
      const crest = points.map((point, index) => `${x(point.at).toFixed(1)} ${y(share(soft[index])).toFixed(1)}`).join("L");
      // It starts where recording started. Behind the sun it only runs out: that side is unlit ground, not a forecast.
      const first = Math.max(0, x(points[0].at)), foot = first > 4 ? `M${(first - 26).toFixed(1)} ${height}L` : `M0 ${height}L`;
      const end = y(share(soft[soft.length - 1])), ground = height - FOOT, lee = Math.min(190, width * .2);
      return { crest: `M${crest}`, body: `${foot}${crest}L${nowX.toFixed(1)} ${height}Z`, lee: `M${nowX} ${height}V${end}h${lee * .16}c${lee * .3} 0 ${lee * .42} ${ground - end} ${lee * .84} ${ground - end}V${height}Z` };
    };
    const memory = layers.total ? shape(layers.memory, (value) => value / layers.total) : null;
    const topCpu = Math.max(62, ...layers.cpu.map((point) => point.value));
    const cpu = shape(layers.cpu, (value) => value / topCpu);
    const players = shape(layers.players, (value) => value / topPlayers);
    return { memory, cpu, players };
  }, [layers, width, height, start, now, topPlayers]);
  const at = now + picked * HOUR, live = Math.abs(picked) < .26, ahead = picked >= .26;
  const online = live ? running ? playersOnline : 0 : ahead ? null : valueAt(layers.players, at);
  const load = live ? performance?.cpuPercent ?? null : ahead ? null : valueAt(layers.cpu, at);
  const used = live ? performance?.memory.usedBytes ?? null : ahead ? null : valueAt(layers.memory, at);
  const softPlayers = useMemo(() => { const soft = soften(layers.players.map((point) => point.value)); return layers.players.map((point, index) => ({ at: point.at, value: soft[index] })); }, [layers.players]);
  const sunY = y((valueAt(softPlayers, Math.min(at, now)) ?? 0) / topPlayers) - 26;
  const shown = { players: online === null ? "–" : String(online), cpu: load === null ? "–" : `${Math.round(load)}%`, memory: used === null ? "–" : `${Math.round(used / 2 ** 30)} GB` };
  const time = live ? "Now" : clock(at);
  const pick = (hours: number) => setPicked(Math.max(-BACK_HOURS, Math.min(AHEAD_HOURS, hours)));
  const hours: number[] = [];
  const first = new Date(start); first.setMinutes(0, 0, 0);
  for (let hour = first.getTime(); hour <= now + AHEAD_HOURS * HOUR; hour += HOUR) if (hour >= start && new Date(hour).getHours() % 4 === 0) hours.push(hour);

  return <section ref={root} className="sp-home-horizon" aria-label="Last 20 Hours and Next 8 Hours" dir="ltr" onPointerLeave={() => setPicked(0)}>
    <div className="sp-home-readout"><strong className="sp-num">{time}</strong>
      <span className="r-players"><b className="sp-num">{shown.players}</b><small>Players</small></span><span className="r-cpu"><b className="sp-num">{shown.cpu}</b><small>CPU</small></span><span className="r-memory"><b className="sp-num">{shown.memory}</b><small>Memory</small></span></div>
    <div ref={area} className="sp-home-dunes" onPointerMove={(event) => { const box = event.currentTarget.getBoundingClientRect(); if (box.width) pick((event.clientX - box.left) / box.width * SPAN - BACK_HOURS); }}>
      <svg width={width} height={height} aria-hidden="true">{memory && <g className="d-memory"><path className="lee" d={memory.lee} /><path className="body" d={memory.body} /><path className="crest" d={memory.crest} /></g>}{cpu && <g className="d-cpu"><path className="lee" d={cpu.lee} /><path className="body" d={cpu.body} /><path className="crest" d={cpu.crest} /></g>}</svg>
      <i className="sp-home-sun" style={{ transform: `translate(${x(at)}px, ${sunY}px)` }} aria-hidden="true" />
      <svg width={width} height={height} aria-hidden="true"><path className="ground" d={`M0 ${height - FOOT}H${width}V${height}H0Z`} />{players ? <g className="d-players"><path className="lee" d={players.lee} /><path className="body" d={players.body} /><path className="crest" d={players.crest} /></g> : <path className="flat" d={`M0 ${height - FOOT}H${nowX}`} />}</svg>
      <i className="sp-home-sunline" style={{ transform: `translateX(${x(at)}px)` }} aria-hidden="true" />
      <input type="range" min={-BACK_HOURS} max={AHEAD_HOURS} step="0.5" value={Math.round(picked * 2) / 2} aria-label="Time of Day" aria-valuetext={`${time}: ${shown.players} players, CPU ${shown.cpu}, memory ${shown.memory}`} onChange={(event) => pick(Number(event.target.value))} onBlur={() => setPicked(0)} />
      {restartsWithin(restarts, start, now).map(({ row, at: done }) => { const label = `${row.scope === "battlegroup" ? "Battlegroup Restart" : "Map Restart"} ${clock(done)}`; return <span key={row.id} className={`sp-home-past ${row.result === "Failed" ? "bad" : ""}`} style={{ left: x(done) }} role="img" aria-label={label} title={label}><RotateCw size={13} aria-hidden="true" /></span>; })}
      {events.filter((event) => event.at > now && event.at <= now + AHEAD_HOURS * HOUR)
        .sort((a, b) => a.at - b.at)
        .map((event, index) => {
          // The last marker can face inward. Give the next backup and restart separate rows
          // so their labels never collide, even at the same time or in longer translations.
          const label = `${event.kind === "backup" ? "Backup" : "Restart"} ${clock(event.at)}`;
          const Icon = event.kind === "backup" ? Archive : RotateCw;
          const left = `clamp(44px, ${100 * (event.at - start) / (SPAN * HOUR)}%, 100% - 44px)`;
          return <button type="button" key={event.kind}
            className={`sp-home-mark ${x(event.at) > width - 120 ? "end" : ""} ${index === 1 ? "raised" : ""}`}
            style={{ left }} aria-label={label} onClick={event.run}>
            <Icon size={15} aria-hidden="true" /><span className="word">{event.kind === "backup" ? "Backup" : "Restart"}</span><span data-no-translate>{clock(event.at)}</span>
          </button>;
        })}
    </div>
    <div className="sp-home-hours sp-num" aria-hidden="true">{hours.filter((hour) => x(hour) > 24 && x(hour) < width - 24).map((hour) => <span key={hour} style={{ left: String(100 * x(hour) / Math.max(1, width)) + "%" }}>{clock(hour)}</span>)}</div>
  </section>;
}

// The crest averages neighbours so single logins read as a slope; the readout is always the recorded value.
function soften(values: number[]) {
  let list = values;
  for (let pass = 0; pass < 3; pass += 1) list = list.map((_, index) => { const near = list.slice(Math.max(0, index - 3), index + 4); return near.reduce((sum, value) => sum + value, 0) / near.length; });
  return list;
}
