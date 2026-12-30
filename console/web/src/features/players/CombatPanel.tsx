import { useEffect, useState } from "react";
import { ArrowRight, Crosshair, MapPin, RefreshCw, ShieldCheck, Skull, Swords, TrendingUp, Trophy } from "lucide-react";
import { combatApi, type CombatHistory, type CombatRowLimit } from "../../api/combat";
import { formatAbsoluteDateTime, formatRelativeAge } from "../../lib/display";
import { Avatar, Empty, Meter } from "../../spatial";
import { friendlyMapName } from "../maps/mapNames";

// hideTitle: the player dossier already names this section in its own header.
export function CombatPanel({ controllerId, playerName, hideTitle = false }: { controllerId?: string; playerName?: string; hideTitle?: boolean }) {
  const scope = controllerId || "global";
  const [response, setResponse] = useState<{ scope: string; data: CombatHistory } | null>(null);
  const data = response?.scope === scope ? response.data : null;
  const [leaderboardLimit, setLeaderboardLimit] = useState<CombatRowLimit>(10);
  const [killsLimit, setKillsLimit] = useState<CombatRowLimit>(10);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    setLoading(true); setError("");
    async function load() {
      try {
        const result = await combatApi.history(controllerId, { leaderboardLimit, killsLimit });
        if (active) { setResponse({ scope, data: result }); setError(""); }
      } catch {
        if (active) setError("Combat history could not be loaded. Try again.");
      } finally {
        if (active) { setLoading(false); timer = setTimeout(() => { void load(); }, 30_000); }
      }
    }
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [controllerId, refresh, scope, leaderboardLimit, killsLimit]);

  const personal = Boolean(controllerId || data?.selfOnly);
  const statistics = personal ? data?.leaderboard.find(row => !controllerId || row.controllerId === controllerId) : null;
  const rankedPlayers = data?.leaderboard.map((row, index) => ({ ...row, rank: index + 1 })) || [];
  const ratio = (value: number | null) => value == null ? "—" : value.toFixed(2);
  const status = data?.status === "recording" ? "Recording" : data?.status === "starting" ? "Starting" : data?.status === "paused" ? "Recording Paused" : "Not Available";

  // The design of the PvP tab: a ranked board beside the latest kills. A single character keeps the detailed panel below.
  if (!personal) {
    const top = Math.max(1, ...rankedPlayers.map(({ kills }) => kills));
    const limit = (label: string, value: CombatRowLimit, onChange: (value: CombatRowLimit) => void) => <select className="sp-pl-limit" aria-label={label} value={value} onChange={(event) => onChange(event.target.value === "all" ? "all" : Number(event.target.value) as CombatRowLimit)}><option value="10">Top 10</option><option value="20">Top 20</option><option value="50">Top 50</option><option value="all">All</option></select>;
    return <section className="sp-stack" aria-label="PvP" aria-busy={loading}>
      {error && <p role="alert" className="sp-note bad">{error}</p>}
      {data?.reason && <p className="sp-note">{data.reason}</p>}
      {data?.supported && <div className="sp-cols"><section className="sp-card" aria-label="Leaderboard"><div className="sp-card-head"><Swords size={18} aria-hidden="true" /><h2>Leaderboard</h2><span className="sp-push" />{limit("Leaderboard Rows", leaderboardLimit, setLeaderboardLimit)}</div>
        {rankedPlayers.length ? <ol className="sp-pl-board">{rankedPlayers.map((row) => <li key={row.controllerId}><span className="sp-num sp-pl-rank">{row.rank}</span><Avatar name={row.name} /><div><div className="sp-flex between"><strong data-no-translate>{row.name}</strong><span className="sp-num"><strong>{row.kills}</strong> <span className="muted">kills · {row.deaths} deaths · <span>{ratio(row.kd)}</span> K/D</span></span></div><Meter value={row.kills / top * 100} label={`Kills of ${row.name}`} /></div></li>)}</ol>
          : <Empty icon={Trophy} title="No Combat Recorded">No combat events have been recorded yet.</Empty>}</section>
        <section className="sp-card" aria-label="Recent Kills"><div className="sp-card-head"><Skull size={18} aria-hidden="true" /><h2>Recent Kills</h2><span className="sp-push" />{limit("Recent Kills Rows", killsLimit, setKillsLimit)}</div>
          {data.recentKills.length ? <ol className="sp-pl-kills">{data.recentKills.map((kill) => <li key={kill.id}><div><strong data-no-translate>{kill.killer}</strong> <span className="muted">defeated</span> <strong data-no-translate>{kill.victim}</strong></div><small className="sp-pl-faint">{kill.map || "Unknown Map"} · <time dateTime={kill.time} title={formatAbsoluteDateTime(kill.time)}>{formatRelativeAge(new Date(kill.time))} ago</time></small></li>)}</ol>
            : <Empty icon={Crosshair} title="No Recent Kills">No PvP kills have been recorded yet.</Empty>}</section></div>}
      <div className="sp-flex between sp-pl-history">{data ? <details className="sp-pl-about"><summary>About This History</summary><div>
        {data.recordingStartedAt && <p>Recording since {formatAbsoluteDateTime(data.recordingStartedAt)}</p>}{data.recordedSince && <p>Available history from {formatAbsoluteDateTime(data.recordedSince)}.</p>}
        <p>Includes available game history. Self-deaths do not affect PvP K/D. Events removed by the game before collection cannot be recovered.</p></div></details> : loading ? <p className="muted loading-dots" role="status">Loading Combat History</p> : <span />}
        <div className="sp-flex">{data && <span className={`sp-badge ${data.status === "recording" ? "ok" : data.status === "unavailable" ? "bad" : ""}`}>{status}</span>}<button type="button" className="sp-btn ghost sm" disabled={loading} onClick={() => setRefresh((value) => value + 1)}><RefreshCw size={15} aria-hidden="true" />Refresh</button></div></div>
    </section>;
  }

  return <section className="combat-panel" aria-label={playerName ? `${playerName} Combat` : "Combat"} aria-busy={loading}>
    <div className="combat-heading">
      <div className={hideTitle ? "combat-title sr-only" : "combat-title"}><span className="combat-title-icon"><Swords size={22} aria-hidden="true" /></span><div><h3>Combat</h3><p>Player kills, deaths and K/D.</p></div></div>
      <div className="combat-toolbar">
        {data && <span className={`combat-status combat-status-${data.status}`}><span aria-hidden="true" />{status}</span>}
        <button className="combat-refresh" disabled={loading} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={15} aria-hidden="true" />Refresh</button>
      </div>
    </div>
    {error && <p role="alert" className="error-banner">{error}</p>}
    {data && <>
      {data.reason && <p className="attention-text">{data.reason}</p>}
      {data.supported && <div className="combat-layout combat-layout-personal">
        <section className="combat-surface combat-standings" aria-label="Combat Summary">
          <div className="combat-surface-heading"><h4><ShieldCheck size={17} aria-hidden="true" />{data.selfOnly ? "Your PvP Statistics" : "Combat Summary"}</h4></div>
          {statistics ? <>
            <dl className="combat-metrics">
              <div><dt><Swords size={15} aria-hidden="true" />Kills</dt><dd>{statistics.kills}</dd></div>
              <div><dt><Skull size={15} aria-hidden="true" />PvP Deaths</dt><dd>{statistics.deaths}</dd></div>
              <div><dt><TrendingUp size={15} aria-hidden="true" />K/D</dt><dd>{ratio(statistics.kd)}</dd></div>
            </dl>
            <dl className="combat-secondary-metrics">
              <div><dt>Self-Deaths</dt><dd>{statistics.selfDeaths}</dd></div>
              {statistics.npcDeaths != null && <div><dt>NPC Deaths</dt><dd>{statistics.npcDeaths}</dd></div>}
              <div><dt>Other Deaths</dt><dd>{statistics.otherDeaths - (statistics.npcDeaths ?? 0)}</dd></div>
              <div><dt>Unclassified Deaths</dt><dd>{statistics.unknownDeaths}</dd></div>
            </dl>
          </> : <div className="combat-empty"><span className="combat-empty-icon"><Trophy size={26} aria-hidden="true" /></span><strong>No Combat Recorded</strong><p>No combat events have been recorded yet.</p></div>}
        </section>
        {data.recentNpcDeaths && <section className="combat-surface combat-activity" aria-label="Recent NPC Deaths">
          <div className="combat-surface-heading"><h4><Skull size={17} aria-hidden="true" />Recent NPC Deaths</h4></div>
          {data.recentNpcDeaths.length ? <ol className="combat-kill-feed">{data.recentNpcDeaths.map(death => <li key={death.id}>
            <div className="combat-feed-content"><div className="combat-kill-meta">
              <span><MapPin size={12} aria-hidden="true" />{death.map ? friendlyMapName(death.map) : "Unknown Map"}</span>
              <time dateTime={death.time}>{formatAbsoluteDateTime(death.time)}</time>
            </div></div>
          </li>)}</ol> : <p className="combat-list-footer">No NPC deaths have been recorded yet.</p>}
          {data.recordedSince && <div className="combat-list-footer"><span>Available history from {formatAbsoluteDateTime(data.recordedSince)}.</span></div>}
        </section>}
        <section className="combat-surface combat-activity" aria-label="Recent Kills">
          <div className="combat-surface-heading"><h4><Crosshair size={17} aria-hidden="true" />Recent Kills</h4><label className="combat-row-control"><span>Show</span><select aria-label="Recent Kills Rows" value={killsLimit} onChange={event => setKillsLimit(event.target.value === "all" ? "all" : Number(event.target.value) as CombatRowLimit)}><option value="10">10</option><option value="20">20</option><option value="50">50</option><option value="all">All</option></select></label></div>
          {data.recentKills.length ? <ol className="combat-kill-feed">{data.recentKills.map(kill => <li key={kill.id}>
            <span className="combat-feed-marker" aria-hidden="true"><Swords size={15} /></span>
            <div className="combat-feed-content"><div className="combat-kill-names"><strong>{kill.killer}</strong><span className="combat-kill-arrow"><ArrowRight size={14} aria-hidden="true" /><span className="sr-only">killed</span></span><span>{kill.victim}</span></div>
            <div className="combat-kill-meta"><span><MapPin size={12} aria-hidden="true" />{kill.map || "Unknown Map"}</span><time dateTime={kill.time} title={formatAbsoluteDateTime(kill.time)}>{formatRelativeAge(new Date(kill.time))}</time></div></div>
          </li>)}</ol> : <div className="combat-empty"><span className="combat-empty-icon"><Crosshair size={26} aria-hidden="true" /></span><strong>No Recent Kills</strong><p>No PvP kills have been recorded yet.</p></div>}
          <div className="combat-list-footer"><span>Latest First</span><span>{data.recentKills.length} <span>Kills Shown</span></span></div>
        </section>
      </div>}
      <div className="combat-footer">
        <details className="combat-history-details"><summary>About This History</summary><div>
          {data.recordingStartedAt && <p>Recording since {formatAbsoluteDateTime(data.recordingStartedAt)}</p>}
          {data.recordedSince && <p>Available history from {formatAbsoluteDateTime(data.recordedSince)}.</p>}
          <p>Includes available game history. Self-deaths do not affect PvP K/D. Events removed by the game before collection cannot be recovered.</p>
          <p>Choose how many rows to show in each panel. All includes every available recorded entry.</p>
        </div></details>
        {data.lastCapturedAt && <span>Updated {formatRelativeAge(new Date(data.lastCapturedAt))}</span>}
      </div>
    </>}
    {!data && loading && <div className="loading-panel"><span className="spinner" aria-hidden="true" /><span className="loading-dots" role="status">Loading Combat History</span></div>}
  </section>;
}
