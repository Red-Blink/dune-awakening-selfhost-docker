import { errorText } from "../../lib/display";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Timer } from "lucide-react";
import { dungeonsApi } from "../../api/dungeons";
import type { DungeonLeaderboardEntry } from "../../api/dungeons";
import { playersApi } from "../../api/players";
import type { DungeonRun } from "../../api/players";
import { Empty, SearchExpand, Segments } from "../../spatial";
import { dungeonDisplayName, formatDungeonDuration } from "./dungeonNames";

type DungeonView = "leaderboard" | "runs";
type PartyMember = DungeonRun["party"][number];
type ResolvedPlayer = { actorId: string; name: string };

const RUN_COLUMNS = { "--sp-cols": "44px 1.2fr 100px 1.6fr 1fr 80px" } as CSSProperties;
const RUN_PAGE_SIZES = [25, 50, 100, 200] as const;

// A number is taken as an actor id; anything else must name exactly one
// character (an exact name match wins over a partial one).
async function resolvePlayer(text: string): Promise<ResolvedPlayer | string> {
  const query = text.trim();
  if (/^\d+$/.test(query)) return { actorId: query, name: query };
  const result = await playersApi.list({ q: query, page: 0, pageSize: 200, status: "all", sortColumn: "character_name", sortDirection: "asc" });
  const rows = result.rows || [];
  const exact = rows.filter((row) => String(row.character_name || "").toLowerCase() === query.toLowerCase());
  const match = exact.length === 1 ? exact[0] : rows.length === 1 ? rows[0] : null;
  if (match) return { actorId: String(match.actor_id), name: String(match.character_name || match.actor_id) };
  return rows.length === 0 ? "No player matches that name." : "More than one player matches. Enter the full character name or actor ID.";
}

export function DungeonRunsPanel({ onOpenPlayer, onError }: {
  onOpenPlayer: (member: { actorId: number; characterName: string | null }) => void;
  onError: (text: string) => void;
}) {
  const [view, setView] = useState<DungeonView>("leaderboard");
  const [supported, setSupported] = useState<boolean | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [allEntries, setAllEntries] = useState<DungeonLeaderboardEntry[]>([]);
  const [playerEntries, setPlayerEntries] = useState<DungeonLeaderboardEntry[] | null>(null);
  const [playerBoardFailed, setPlayerBoardFailed] = useState(false);
  const [dungeonId, setDungeonId] = useState("");
  const [difficulty, setDifficulty] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [player, setPlayer] = useState<ResolvedPlayer | null>(null);
  const [playerError, setPlayerError] = useState("");
  const [runs, setRuns] = useState<DungeonRun[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalRuns, setTotalRuns] = useState(0);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<number>(50);
  const [loading, setLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const runsRequest = useRef(0);
  const playerSearchRequest = useRef(0);

  useEffect(() => {
    let active = true;
    setLoadFailed(false);
    dungeonsApi.leaderboard().then((result) => {
      if (!active) return;
      setSupported(result.capabilities?.dungeons === true);
      setAllEntries(result.entries || []);
    }).catch((error) => {
      if (!active) return;
      setLoadFailed(true);
      onError(errorText(error));
    });
    return () => { active = false; };
  }, [onError, refreshKey]);

  useEffect(() => {
    // Clear first so the previous player's board never shows under the new name.
    setPlayerEntries(null);
    setPlayerBoardFailed(false);
    if (!player) return undefined;
    let active = true;
    dungeonsApi.leaderboard({ playerId: player.actorId }).then((result) => {
      if (active) setPlayerEntries(result.entries || []);
    }).catch((error) => {
      if (!active) return;
      setPlayerBoardFailed(true);
      onError(errorText(error));
    });
    return () => { active = false; };
  }, [player, onError, refreshKey]);

  useEffect(() => {
    if (view !== "runs" || supported !== true) return;
    const request = ++runsRequest.current;
    setLoading(true);
    dungeonsApi.runs({ dungeonId, difficulty, playerId: player?.actorId, page, pageSize }).then((result) => {
      if (request !== runsRequest.current) return;
      const nextTotal = result.totalCount ?? 0;
      const lastPage = Math.max(0, Math.ceil(nextTotal / pageSize) - 1);
      if (page > lastPage) { setPage(lastPage); return; }
      setRuns(result.runs || []);
      setTotalCount(nextTotal);
      setTotalRuns(result.totalRuns ?? 0);
    }).catch((error) => {
      if (request === runsRequest.current) onError(errorText(error));
    }).finally(() => {
      if (request === runsRequest.current) setLoading(false);
    });
  }, [view, supported, dungeonId, difficulty, player, page, pageSize, onError, refreshKey]);

  const dungeonOptions = useMemo(() => [...new Set(allEntries.map((entry) => entry.best.dungeonId))]
    .map((id) => ({ id, name: dungeonDisplayName(id) }))
    .sort((a, b) => a.name.localeCompare(b.name)), [allEntries]);
  const difficultyOptions = useMemo(() => [...new Set(allEntries
    .filter((entry) => !dungeonId || entry.best.dungeonId === dungeonId)
    .map((entry) => entry.best.difficulty))].sort((a, b) => a - b), [allEntries, dungeonId]);

  const playerBoardLoading = Boolean(player) && playerEntries === null && !playerBoardFailed;
  const leaderboardRows = (player ? playerEntries ?? [] : allEntries)
    .filter((entry) => (!dungeonId || entry.best.dungeonId === dungeonId) && (difficulty === null || entry.best.difficulty === difficulty))
    .map((entry) => ({
      key: `${entry.best.dungeonId}:${entry.best.difficulty}`,
      dungeonId: entry.best.dungeonId,
      dungeon: dungeonDisplayName(entry.best.dungeonId),
      difficulty: entry.best.difficulty,
      best: entry.best.durationMs,
      party: entry.best.playerCount,
      members: entry.best.party,
      runs: entry.runCount
    }))
    .sort((a, b) => b.difficulty - a.difficulty || a.best - b.best);
  // `total` and `count` are names the i18n extractor treats as numbers, so the
  // summary templates below are extracted with placeholders.
  const total = leaderboardRows.reduce((sum, row) => sum + row.runs, 0);
  const count = totalRuns;

  const runRows = runs.map((run) => ({
    completionId: run.completionId,
    dungeonId: run.dungeonId,
    dungeon: dungeonDisplayName(run.dungeonId),
    difficulty: run.difficulty,
    duration: run.durationMs,
    party: run.playerCount,
    members: run.party
  }));
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const filtered = Boolean(dungeonId || difficulty !== null || player);

  function changeDungeon(next: string) {
    setDungeonId(next);
    setDifficulty(null);
    setPage(0);
  }

  function changeDifficulty(next: string) {
    setDifficulty(next === "" ? null : Number(next));
    setPage(0);
  }

  async function submitPlayer() {
    if (!q.trim()) { clearPlayer(); return; }
    const request = ++playerSearchRequest.current;
    setPlayerError("");
    try {
      const resolved = await resolvePlayer(q);
      if (request !== playerSearchRequest.current) return;
      // A failed lookup drops the old filter so the results match what's typed.
      if (typeof resolved === "string") { setPlayerError(resolved); setPlayer(null); setPage(0); return; }
      setPlayer(resolved);
      setPage(0);
    } catch (error) {
      if (request === playerSearchRequest.current) onError(errorText(error));
    }
  }

  function clearPlayer() {
    ++playerSearchRequest.current;
    setQ("");
    setPlayer(null);
    setPlayerError("");
    setPage(0);
  }

  function renderParty(members: PartyMember[]) {
    return <>{members.map((member, index) => <span key={member.controllerId}>{index > 0 && ", "}{!member.characterName?.trim()
      ? <span title={`Controller ID: ${member.controllerId}`}>Unknown Character</span>
      : member.actorId !== null
        ? <button type="button" className="sp-pl-link" data-no-translate onClick={() => onOpenPlayer({ actorId: member.actorId as number, characterName: member.characterName })}>{member.characterName}</button>
        : <span data-no-translate>{member.characterName}</span>}</span>)}</>;
  }

  if (supported === false) return <section className="sp-card"><p className="muted">Dungeon runs aren't available on this database version.</p></section>;
  if (loadFailed && supported === null) return <section className="sp-card"><div className="sp-flex between"><p className="sp-bad">Dungeon runs couldn't be loaded.</p><button type="button" className="sp-btn sm" onClick={() => setRefreshKey((key) => key + 1)}>Refresh</button></div></section>;

  const best = view === "leaderboard", waiting = best ? supported === null || playerBoardLoading : loading;
  const summary = best ? `${leaderboardRows.length.toLocaleString()} dungeon and difficulty pairs · ${total.toLocaleString()} runs`
    : filtered ? `${totalCount.toLocaleString()} of ${count.toLocaleString()} runs · Newest First` : `${count.toLocaleString()} runs · Newest First`;
  const rows = best ? leaderboardRows.map((row, index) => ({ ...row, rank: index + 1, time: row.best, note: `${row.runs.toLocaleString()} run${row.runs === 1 ? "" : "s"}` }))
    : runRows.map((row) => ({ ...row, key: String(row.completionId), rank: 0, time: row.duration, note: `${row.party} player${row.party === 1 ? "" : "s"}` }));
  return <section className="sp-card flush" aria-label="Dungeon Runs">
    <div className="sp-pl-tools"><Segments items={[{ id: "leaderboard", label: "Best Times" }, { id: "runs", label: "All Runs", count: totalRuns ? totalRuns.toLocaleString() : allEntries.length ? allEntries.reduce((sum, entry) => sum + entry.runCount, 0).toLocaleString() : undefined }]} value={view} onChange={setView} label="Dungeon Runs View" />
      <div className="sp-flex sp-push"><select aria-label="Dungeon" value={dungeonId} onChange={(event) => changeDungeon(event.target.value)}><option value="">All Dungeons</option>{dungeonOptions.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}</select>
        <select aria-label="Difficulty" value={difficulty === null ? "" : String(difficulty)} onChange={(event) => changeDifficulty(event.target.value)}><option value="">All Difficulties</option>{difficultyOptions.map((value) => <option key={value} value={value}>{value}</option>)}</select>
        <SearchExpand value={q} label="Filter by Character Name or Actor ID" width={290} onChange={(value) => { if (!value) { clearPlayer(); return; } ++playerSearchRequest.current; setQ(value); }} onKeyDown={(event) => { if (event.key === "Enter") void submitPlayer(); }} /></div></div>
    {playerError && <p className="sp-note bad sp-pl-note" role="status">{playerError}</p>}
    {player && <p className="muted sp-pl-note">Showing runs for <strong data-no-translate>{player.name}</strong></p>}
    <div className="sp-rows" style={RUN_COLUMNS} role="table" aria-label={best ? "Best Times" : "All Runs"}><div className="sp-rows-head" role="row"><span /><span role="columnheader">Dungeon</span><span role="columnheader">Difficulty</span><span role="columnheader">Party</span><span role="columnheader">{best ? "Recorded" : "Size"}</span><span className="right" role="columnheader">Time</span></div>
      {best && playerBoardFailed ? <div className="sp-pl-empty"><p className="sp-bad">Dungeon runs couldn't be loaded.</p><button type="button" className="sp-btn sm" onClick={() => setRefreshKey((key) => key + 1)}>Refresh</button></div>
        : waiting && (best || !rows.length) ? <p className="muted sp-pl-loading loading-dots" role="status">Loading Dungeon Runs</p>
          : rows.length ? rows.map((row) => <div className="sp-row" role="row" key={row.key}><span className="sp-pl-rank sp-num hide-s">{row.rank || <Timer size={18} aria-hidden="true" />}</span>
            <div className="sp-cell" role="cell"><div><strong title={row.dungeonId} data-no-translate>{row.dungeon}</strong><small className="sp-pl-only-m">Difficulty {row.difficulty} · {renderParty(row.members)}</small></div></div>
            <span className="hide-s" role="cell"><span className={`sp-badge ${row.difficulty > 4 ? "warn" : ""}`}>Level {row.difficulty}</span></span><span className="hide-s" role="cell">{renderParty(row.members)}</span><span className="muted hide-s" role="cell">{row.note}</span><strong className="sp-num right" role="cell" data-no-translate>{formatDungeonDuration(row.time)}</strong></div>)
            : <Empty icon={Timer} title="No Runs Found">{filtered ? "No runs match these filters." : "No dungeon runs recorded."}</Empty>}</div>
    {!waiting && !(best && playerBoardFailed) && <div className="sp-pl-foot"><span className="muted sp-small">{summary}</span>{!best && totalCount > RUN_PAGE_SIZES[0] && <div className="sp-flex sp-push"><label className="sp-flex sp-small muted">Rows<select value={String(pageSize)} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(0); }}>{RUN_PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}</select></label>
      <button type="button" className="sp-btn sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button><span className="muted sp-small">Page {page + 1} of {totalPages}</span><button type="button" className="sp-btn sm" disabled={page >= totalPages - 1} onClick={() => setPage(page + 1)}>Next</button></div>}</div>}
  </section>;
}
