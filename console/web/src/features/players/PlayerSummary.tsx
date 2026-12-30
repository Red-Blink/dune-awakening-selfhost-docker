import { useEffect, useRef, useState, type ReactNode } from "react";
import { Brain, Coins, Copy, Crosshair, Droplets, Gem, HeartPulse, Landmark, type LucideIcon, Shield, Skull, Snowflake, Sparkles, Star, Sun, Swords, TrendingUp, Wallet, Wind, Zap } from "lucide-react";
import { combatApi, type CombatStats } from "../../api/combat";
import { Facts, Meter, toast } from "../../spatial";
import "./overview.css";
import { firstDefined } from "../../lib/display";
import { playersApi } from "../../api/players";
import type { DungeonRun } from "../../api/players";
import { DataTable, useSortableRows } from "../../components/common/DataTable";
import { dungeonDisplayName, formatDungeonDuration } from "./dungeonNames";

type CurrencyRow = { currency_id: number | string; balance: number; label?: string };
type FactionRow = { faction_id: number; faction_name?: string; reputation_amount: number; component_reputation_amount?: number | null; reputation_in_sync?: boolean; estimated_rank?: number; current_rank_limit?: number | null; rank_limited_by_progression?: boolean; progression_repair_available?: boolean; progression_repair_target?: number | null };
type FactionRepairResult = { tone: "success" | "danger" | "neutral"; text: string; pending?: boolean };
type Progression = { level?: number; xp?: number; totalSkillPoints?: number; unspentSkillPoints?: number };
type DungeonRuns = { runs: DungeonRun[]; totalRuns: number; truncated: boolean };
type Vitals = { currentHealth: number | null; maxHealth: number; maxHealthEstimated: boolean; hydration: number | null; maxHydration: number; spiceAddictionLevel: number | null; maxSpiceAddictionLevel: number; heatExhaustion: number | null; maxHeatExhaustion: number; sunstroke: boolean | null; coldLevel: number | null; maxColdLevel: number; maxColdLevelEstimated: boolean; frostbiteStage: number | null; frostbiteStageName: string | null };
const PLAYER_STATS_REFRESH_MS = 30_000;
const BEST_TIME_CHIP_LIMIT = 8;
const DUNGEON_RUNS_PREVIEW_LIMIT = 5;

const RANKS = 20;

const WALLET_ICONS: Record<string, LucideIcon> = { "Solari Credit": Wallet, "Solari Coin": Coins, "Processed Ice": Gem, "House Credit": Landmark };

/** A titled box of the overview. */
function Box({ title, icon: Icon, side, className = "", children }: { title: string; icon: LucideIcon; side?: ReactNode; className?: string; children: ReactNode }) {
  return <section className={`sp-ov-box ${className}`} aria-label={title}>
    <header><Icon size={17} aria-hidden="true" /><h3>{title}</h3>{side}</header>
    {children}
  </section>;
}

/** Icon, value and its name as one unit. */
function Figure({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: ReactNode }) {
  return <div className="sp-ov-figure"><Icon size={18} aria-hidden="true" /><span>{label}</span><strong className="sp-num" data-no-translate>{value}</strong></div>;
}

function Vital({ label, icon: Icon, value, max, tone = "", note = "" }: { label: string; icon: LucideIcon; value: number | null; max: number; tone?: "" | "ok" | "bad" | "info"; note?: string }) {
  const percent = value === null || max <= 0 ? 0 : Math.max(0, Math.min(100, value / max * 100));
  return <div className={`sp-ov-vital ${tone}`}><Icon size={20} aria-hidden="true" /><span>{label} <small>{value === null ? "" : `${Math.round(value).toLocaleString()} / ${max.toLocaleString()}`}{note}</small></span><strong className="sp-num">{value === null ? "—" : `${Math.round(percent)} %`}</strong><Meter value={percent} tone={tone} label={label} /></div>;
}

export function PlayerSummary({
  detail,
  fallback,
  dbPlayerId,
  refreshKey = 0,
  onRepairFactionReputation,
  factionRepairDisabled = false,
  factionRepairResult,
  children
}: {
  detail: Record<string, unknown> | null;
  fallback: Record<string, unknown>;
  dbPlayerId: string;
  refreshKey?: number;
  onRepairFactionReputation?: () => void | Promise<void>;
  factionRepairDisabled?: boolean;
  factionRepairResult?: FactionRepairResult | null;
  /** More sections below the design's own, such as the combat history. */
  children?: ReactNode;
}) {
  const player = ((detail?.player as Record<string, unknown> | undefined) || fallback) as Record<string, unknown>;
  const [currencyRows, setCurrencyRows] = useState<CurrencyRow[]>([]);
  const [factionRows, setFactionRows] = useState<FactionRow[] | null>(null);
  const [progression, setProgression] = useState<Progression | null>(null);
  const [intel, setIntel] = useState<number | null>(null);
  const [solarisCoinTotal, setSolarisCoinTotal] = useState<number | null>(null);
  const [processedIceTotal, setProcessedIceTotal] = useState<number | null>(null);
  const [vitals, setVitals] = useState<Vitals | null>(null);
  const [dungeonRuns, setDungeonRuns] = useState<DungeonRuns | null>(null);
  const [showAllBestTimes, setShowAllBestTimes] = useState(false);
  const [showAllDungeonRuns, setShowAllDungeonRuns] = useState(false);
  const [showIdentity, setShowIdentity] = useState(false);
  const [combat, setCombat] = useState<CombatStats | null | undefined>(undefined);
  useEffect(() => {
    setShowAllBestTimes(false);
    setShowAllDungeonRuns(false);
    setShowIdentity(false);
  }, [dbPlayerId]);
  const loadRequest = useRef(0);

  useEffect(() => {
    if (!dbPlayerId) {
      setCurrencyRows([]);
      setFactionRows(null);
      setProgression(null);
      setIntel(null);
      setSolarisCoinTotal(null);
      setProcessedIceTotal(null);
      setVitals(null);
      setDungeonRuns(null);
      return;
    }
    let active = true;
    let loading = false;
    const loadStats = async () => {
      if (loading) return;
      loading = true;
      const request = ++loadRequest.current;
      try {
        const [currency, factions, progressionResult, intelResult, solarisCoinResult, processedIceResult, vitalsResult, dungeonsResult] = await Promise.allSettled([
          playersApi.currency(dbPlayerId),
          playersApi.factions(dbPlayerId),
          playersApi.progression(dbPlayerId),
          playersApi.intel(dbPlayerId),
          playersApi.solarisCoin(dbPlayerId),
          playersApi.processedIce(dbPlayerId),
          playersApi.vitals(dbPlayerId),
          playersApi.dungeons(dbPlayerId)
        ]);
        if (!active || request !== loadRequest.current) return;
        setCurrencyRows(currency.status === "fulfilled" ? ((currency.value.rows || []) as CurrencyRow[]) : []);
        setFactionRows(
          factions.status === "fulfilled" && factions.value.capabilities?.factions === true
            ? ((factions.value.rows || []) as FactionRow[])
            : null
        );
        setProgression(progressionResult.status === "fulfilled" && progressionResult.value.capabilities?.progression ? progressionResult.value : null);
        setIntel(intelResult.status === "fulfilled" && intelResult.value.capabilities?.intel ? (intelResult.value.intel ?? null) : null);
        setSolarisCoinTotal(solarisCoinResult.status === "fulfilled" && solarisCoinResult.value.capabilities?.solarisCoin ? (solarisCoinResult.value.total ?? null) : null);
        setProcessedIceTotal(processedIceResult.status === "fulfilled" && processedIceResult.value.capabilities?.processedIce ? (processedIceResult.value.total ?? null) : null);
        setVitals(vitalsResult.status === "fulfilled" && vitalsResult.value.capabilities?.vitals
          ? {
              currentHealth: vitalsResult.value.currentHealth ?? null,
              maxHealth: vitalsResult.value.maxHealth ?? 0,
              maxHealthEstimated: vitalsResult.value.maxHealthEstimated ?? true,
              hydration: vitalsResult.value.hydration ?? null,
              maxHydration: vitalsResult.value.maxHydration ?? 0,
              spiceAddictionLevel: vitalsResult.value.spiceAddictionLevel ?? null,
              maxSpiceAddictionLevel: vitalsResult.value.maxSpiceAddictionLevel ?? 0,
              heatExhaustion: vitalsResult.value.heatExhaustion ?? null,
              maxHeatExhaustion: vitalsResult.value.maxHeatExhaustion ?? 100,
              sunstroke: vitalsResult.value.sunstroke ?? null,
              coldLevel: vitalsResult.value.coldLevel ?? null,
              maxColdLevel: vitalsResult.value.maxColdLevel ?? 100,
              maxColdLevelEstimated: vitalsResult.value.maxColdLevelEstimated ?? false,
              frostbiteStage: vitalsResult.value.frostbiteStage ?? null,
              frostbiteStageName: vitalsResult.value.frostbiteStageName ?? null
            }
          : null);
        setDungeonRuns(dungeonsResult.status === "fulfilled" && dungeonsResult.value.capabilities?.dungeons
          ? { runs: dungeonsResult.value.runs || [], totalRuns: dungeonsResult.value.totalRuns ?? 0, truncated: dungeonsResult.value.truncated === true }
          : null);
      } finally {
        loading = false;
      }
    };

    void loadStats();
    const timer = window.setInterval(() => { void loadStats(); }, PLAYER_STATS_REFRESH_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [dbPlayerId, refreshKey]);

  const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value));
  const idText = (value: unknown): string => {
    const resolved = text(value);
    return resolved === "0" ? "" : resolved;
  };
  const funcomId = text(firstDefined(player.funcom_id, fallback.funcom_id));
  const map = text(firstDefined(player.map, player.world, fallback.map)) || "—";
  const guild = text(player.guild).trim();
  const showGuild = Boolean(guild) && !/^(?:—|unavailable)$/i.test(guild);
  const faction = text(firstDefined(player.faction, fallback.faction)) || "Neutral";
  const flsId = text(player.fls_id).trim() || text(fallback.fls_id).trim() || "—";
  const accountId = idText(firstDefined(player.account_id, fallback.account_id));
  const controllerId = idText(firstDefined(player.player_controller_id, fallback.player_controller_id));
  const playerStateId = idText(player.player_state_id);
  const platformId = text(player.platform_id);
  const platformName = text(player.platform_name);

  // Kills and deaths come from the recorded history. Without a record the numbers stay open instead of reading zero.
  useEffect(() => {
    setCombat(undefined);
    if (!Number(controllerId)) return undefined;
    let current = true;
    const read = () => combatApi.history(controllerId, { leaderboardLimit: 10, killsLimit: 10 }).then((history) => { if (current) setCombat(history.supported ? history.leaderboard.find((row) => row.controllerId === controllerId) ?? null : undefined); }).catch(() => undefined);
    void read();
    const timer = window.setInterval(() => { if (!document.hidden) void read(); }, PLAYER_STATS_REFRESH_MS);
    return () => { current = false; window.clearInterval(timer); };
  }, [controllerId]);

  const platformLabel = platformName ? `${platformName} ID` : "Platform ID";
  const platformValue = platformId || "—";

  const identityRows: { label: string; value: string }[] = [
    { label: platformLabel, value: platformValue },
    { label: "Funcom ID", value: funcomId || "—" },
    { label: "FLS ID", value: flsId },
  ];
  const databaseIdRows: { label: string; value: string }[] = [
    { label: "DB Player", value: dbPlayerId || "missing" },
    { label: "Account", value: accountId || "—" },
    { label: "Player Controller", value: controllerId || "—" },
    { label: "Player State", value: playerStateId || "—" }
  ];

  const currencyItems: { label: string; value: string }[] = [];
  currencyRows
    .filter((row) => row.label === "Solari Credit")
    .forEach((row) => currencyItems.push({ label: "Solari Credit", value: Number(row.balance).toLocaleString() }));
  if (solarisCoinTotal !== null) currencyItems.push({ label: "Solari Coin", value: solarisCoinTotal.toLocaleString() });
  if (processedIceTotal !== null) currencyItems.push({ label: "Processed Ice", value: processedIceTotal.toLocaleString() });
  currencyRows
    .filter((row) => row.label !== "Solari Credit")
    .forEach((row) => currencyItems.push({ label: row.label || `Currency ${row.currency_id}`, value: Number(row.balance).toLocaleString() }));

  const dungeonRows = (dungeonRuns?.runs || []).map((run) => ({
    completionId: run.completionId,
    dungeonId: run.dungeonId,
    dungeon: dungeonDisplayName(run.dungeonId),
    difficulty: run.difficulty,
    duration: run.durationMs,
    party: run.playerCount,
    partyMembers: run.party
  }));
  const recentDungeonRows = showAllDungeonRuns ? dungeonRows : dungeonRows.slice(0, DUNGEON_RUNS_PREVIEW_LIMIT);
  const dungeonSort = useSortableRows(recentDungeonRows);
  type DungeonRow = (typeof dungeonRows)[number];
  const bestDungeonTimes = Object.values(dungeonRows.reduce<Record<string, DungeonRow>>((best, row) => {
    const key = `${row.dungeonId}:${row.difficulty}`;
    if (!best[key] || row.duration < best[key].duration) best[key] = row;
    return best;
  }, {}));
  // One row of best-time chips per dungeon, by difficulty; the dungeon's fastest is highlighted.
  const bestByDungeon = Object.values(bestDungeonTimes.reduce<Record<string, { dungeonId: string; dungeon: string; entries: DungeonRow[] }>>((groups, row) => {
    (groups[row.dungeonId] ??= { dungeonId: row.dungeonId, dungeon: row.dungeon, entries: [] }).entries.push(row);
    return groups;
  }, {}))
    .map((group) => {
      const entries = [...group.entries].sort((a, b) => a.difficulty - b.difficulty);
      const fastest = entries.reduce((best, row) => (row.duration < best.duration ? row : best), entries[0]);
      return { ...group, entries, fastestDifficulty: fastest.difficulty };
    })
    .sort((a, b) => a.dungeon.localeCompare(b.dungeon));
  const hasHiddenChips = bestByDungeon.some((group) => group.entries.length > BEST_TIME_CHIP_LIMIT);
  const hardest = bestDungeonTimes.reduce<DungeonRow | null>((top, row) => (!top || row.difficulty > top.difficulty || (row.difficulty === top.difficulty && row.duration < top.duration) ? row : top), null);
  const fastestClear = bestDungeonTimes.reduce<DungeonRow | null>((top, row) => (!top || row.duration < top.duration ? row : top), null);
  const showCurrency = currencyRows.length > 0 || solarisCoinTotal !== null || processedIceTotal !== null;
  const hasDungeonCard = Boolean(dungeonRuns && dungeonRuns.totalRuns > 0);

  const kd = combat ? combat.kd : null;
  const copy = async (value: string, name: string) => { try { await navigator.clipboard.writeText(value); toast(`${name} Copied`, { text: value, tone: "info" }); } catch { toast(name, { text: value, tone: "info" }); } };
  const id = (row: { label: string; value: string }): [string, ReactNode] => [row.label, <span key={row.label} className="sp-mono" data-no-translate>{row.label === "FLS ID" && row.value !== "—" ? <button type="button" className="sp-pl-copy" aria-label="Copy FLS ID" onClick={() => void copy(row.value, "FLS ID")}>{row.value}<Copy size={14} aria-hidden="true" /></button> : row.value}</span>];

  return <div className="sp-stack sp-pl-overview">
    <div className="sp-ov">
      <Box title="Vitals" icon={HeartPulse} className="wide">{vitals ? <div className="sp-ov-vitals">
        <Vital label="Health" icon={HeartPulse} value={vitals.currentHealth} max={vitals.maxHealth} tone="ok" note={vitals.currentHealth !== null && vitals.maxHealthEstimated ? " (Estimated Max)" : ""} />
        <Vital label="Hydration" icon={Droplets} value={vitals.hydration} max={vitals.maxHydration} tone="info" />
        <Vital label="Spice Addiction" icon={Wind} value={vitals.spiceAddictionLevel} max={vitals.maxSpiceAddictionLevel} />
        {(vitals.heatExhaustion !== null || vitals.sunstroke !== null) && <Vital label="Sunstroke" icon={Sun} value={vitals.heatExhaustion} max={vitals.maxHeatExhaustion} tone={vitals.sunstroke || (vitals.heatExhaustion ?? 0) > vitals.maxHeatExhaustion * .3 ? "bad" : ""} note={vitals.sunstroke ? " (Active)" : ""} />}
        {vitals.coldLevel !== null && <Vital label="Frostbite" icon={Snowflake} value={vitals.coldLevel} max={vitals.maxColdLevel} note={`${vitals.maxColdLevelEstimated ? " (Estimated Max)" : ""}${vitals.frostbiteStageName && vitals.frostbiteStage ? ` (${vitals.frostbiteStageName})` : ""}`} />}
      </div> : <p className="muted">No saved vitals.</p>}</Box>
      <Box title="Wallet" icon={Wallet}>{showCurrency ? <div className="sp-ov-figures">{currencyItems.map(({ label, value }) => <Figure key={label} icon={WALLET_ICONS[label] || Coins} label={label} value={value} />)}</div> : <p className="muted">No balance is stored.</p>}</Box>
      <Box title="Growth" icon={TrendingUp}>{progression || intel !== null ? <div className="sp-ov-figures">
        {progression && <><Figure icon={Star} label="Level" value={String(progression.level ?? 0)} />
          <Figure icon={Sparkles} label="XP" value={(progression.xp ?? 0).toLocaleString()} />
          <Figure icon={Zap} label="Free Skill Points" value={`${progression.unspentSkillPoints ?? 0} / ${progression.totalSkillPoints ?? 0}`} /></>}
        {intel !== null && <Figure icon={Brain} label="Intel" value={intel.toLocaleString()} />}
      </div> : <p className="muted">No progress is stored.</p>}</Box>
      <Box title="Allegiance" icon={Shield} side={<><span className="sp-badge">{faction}</span>{showGuild && <span className="sp-badge sp-pl-guild"><Shield size={13} aria-hidden="true" /><span data-no-translate>{guild}</span></span>}</>}>
        {factionRows === null ? <p className="muted">Faction standings are not available.</p> : factionRows.length ? <div className="sp-ov-standings">{factionRows.map((row) => {
          const name = row.faction_name || `Faction ${row.faction_id}`;
          return <div key={row.faction_id} role="group" aria-label={`${name} reputation`}>
            <div className="sp-flex"><span>{name}</span>{row.estimated_rank !== undefined && <strong className="sp-num">{`Rank ${row.estimated_rank}`}</strong>}</div>
            <Meter value={(row.estimated_rank ?? 0) / RANKS * 100} label={`${name} rank`} />
            <small><span>{Number(row.reputation_amount).toLocaleString()}</span> reputation{row.rank_limited_by_progression && row.current_rank_limit != null && `, the story limits the rank to ${row.current_rank_limit}`}</small>
            {(row.reputation_in_sync === false || row.progression_repair_available) && onRepairFactionReputation && <button type="button" className="sp-btn sm" disabled={factionRepairDisabled || factionRepairResult?.pending}
              title={factionRepairDisabled ? "The player must be fully offline before their faction state can be repaired." : "Restore earned faction progression and synchronize reputation."} onClick={() => void onRepairFactionReputation()}>{factionRepairResult?.pending ? "Repairing..." : factionRepairDisabled ? "Player Must Be Offline" : "Repair Faction"}</button>}</div>;
        })}</div> : <p className="muted">No standing with a House yet.</p>}
        {factionRepairResult && <p className={`sp-note ${factionRepairResult.tone === "danger" ? "bad" : factionRepairResult.tone === "success" ? "ok" : ""}`} role="status" aria-live="polite">{factionRepairResult.text}</p>}
      </Box>
      <Box title="Combat" icon={Swords}><div className="sp-ov-figures"><Figure icon={Crosshair} label="Kills" value={combat ? combat.kills : "–"} /><Figure icon={Skull} label="Deaths" value={combat ? combat.deaths : "–"} /><Figure icon={Swords} label="K/D" value={kd == null ? "–" : kd.toFixed(2)} /></div>{combat === null && <p className="muted sp-small">No fight has been recorded for this character.</p>}</Box>
    </div>
    <div>
      <details className="sp-more" onToggle={(event) => setShowIdentity(event.currentTarget.open)}><summary>Identity</summary>{showIdentity && <Facts items={[...identityRows.map(id), ...databaseIdRows.map(id), ["Map", map]]} />}</details>
      {dungeonRuns && hasDungeonCard && <details className="sp-more sp-pl-tool"><summary>Dungeon Runs<span className="muted sp-num sp-pl-sum">{dungeonRuns.totalRuns.toLocaleString()}</span></summary><div className="summary-dungeons">
        <div className="summary-mini-stats">
          <div className="summary-mini-stat"><span>Dungeons</span><strong data-no-translate>{bestByDungeon.length.toLocaleString()}</strong></div>
          {hardest && <div className="summary-mini-stat"><span>Highest Difficulty</span><strong data-no-translate>{hardest.difficulty}</strong><small data-no-translate>{hardest.dungeon}</small></div>}
          {fastestClear && <div className="summary-mini-stat"><span>Fastest Clear</span><strong data-no-translate>{formatDungeonDuration(fastestClear.duration)}</strong><small data-no-translate>{`${fastestClear.dungeon} · ${fastestClear.difficulty}`}</small></div>}
        </div>
        {dungeonRuns.truncated && <p className="summary-dungeons-truncated">{`Showing the latest ${dungeonRows.length.toLocaleString()} runs.`}</p>}

        <div className="summary-block-label summary-sublabel">Best Time by Difficulty</div>
        <div className="summary-best-list">
          {bestByDungeon.map((group) => {
            const fastestIndex = group.entries.findIndex((row) => row.difficulty === group.fastestDifficulty);
            const visible = showAllBestTimes ? group.entries : group.entries.filter((_, index) =>
              fastestIndex < BEST_TIME_CHIP_LIMIT
                ? index < BEST_TIME_CHIP_LIMIT
                : index < BEST_TIME_CHIP_LIMIT - 1 || index === fastestIndex);
            const hidden = group.entries.length - visible.length;
            return <div className="summary-best-row" key={group.dungeonId}>
              <span className="summary-best-name" title={group.dungeonId} data-no-translate>{group.dungeon}</span>
              <div className="summary-chips" data-no-translate>
                {visible.map((row) => <span
                  key={row.difficulty}
                  className={`summary-chip${row.difficulty === group.fastestDifficulty ? " summary-chip-best" : ""}`}
                  title={`Difficulty ${row.difficulty}`}
                ><span className="summary-chip-difficulty">{row.difficulty}</span> <strong>{formatDungeonDuration(row.duration)}</strong></span>)}
                {hidden > 0 && <button type="button" className="summary-chip summary-chip-more" onClick={() => setShowAllBestTimes(true)}>{`+${hidden}`}</button>}
              </div>
            </div>;
          })}
        </div>
        {hasHiddenChips && showAllBestTimes && <button type="button" className="summary-dungeons-show-all" onClick={() => setShowAllBestTimes(false)}>Show Fewer Items</button>}

        <div className="summary-block-label summary-sublabel">Recent Runs</div>
        <DataTable
          rows={dungeonSort.sortedRows}
          columns={["dungeon", "difficulty", "duration", "party"]}
          columnLabels={{ dungeon: "Dungeon", difficulty: "Difficulty", duration: "Duration", party: "Party" }}
          sortColumn={dungeonSort.sortColumn}
          sortDirection={dungeonSort.sortDirection}
          onSort={dungeonSort.onSort}
          tableClassName="summary-dungeons-table"
          rowKey={(row) => String(row.completionId)}
          renderCell={(row, col) =>
            col === "dungeon" ? <span title={String(row.dungeonId)} data-no-translate>{String(row.dungeon)}</span> :
            col === "duration" ? <span data-no-translate>{formatDungeonDuration(Number(row.duration))}</span> :
            col === "party" ? <span><span data-no-translate>{`${row.party} · `}</span>{(row.partyMembers as DungeonRun["party"]).map((member, index) => <span key={member.controllerId}>
              {index > 0 && ", "}
              {member.characterName?.trim()
                ? <span data-no-translate>{member.characterName}</span>
                : <span title={`Controller ID: ${member.controllerId}`}>Unknown Character</span>}
            </span>)}</span> :
            <span data-no-translate>{String(row[col])}</span>
          }
        />
        {dungeonRows.length > DUNGEON_RUNS_PREVIEW_LIMIT && <button
          type="button"
          className="summary-dungeons-show-all"
          onClick={() => setShowAllDungeonRuns(!showAllDungeonRuns)}
        >{showAllDungeonRuns ? "Show Fewer Items" : `Show All ${dungeonRows.length.toLocaleString()} Items`}</button>}
      </div></details>}
      {children}
    </div>
  </div>;
}
