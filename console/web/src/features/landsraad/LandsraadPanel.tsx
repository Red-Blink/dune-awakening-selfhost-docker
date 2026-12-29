import { finishedTask } from "../../lib/tasks";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { adminApi, type LandsraadBoard as LandsraadBoardData, type LandsraadDecreePool, type LandsraadMilestonePreset, type LandsraadOverview, type LandsraadReward, type LandsraadTask, type LandsraadTerm } from "../../api/admin";
import { mapsApi } from "../../api/maps";
import { playersApi } from "../../api/players";
import { serverApi } from "../../api/server";
import { runGatedRestart, type RestartGate } from "../server/restartQueueGuard";
import { setupApi, type Task } from "../../api/setup";
import { InlineActionResult, type InlineActionResultState } from "../../components/common/InlineActionResult";
import { decreePicture } from "../../lib/gamePictures";
import { resetSubmittedDraft, useFormSubmission } from "../../lib/formSubmission";
import { conciseTaskError } from "../../lib/taskDisplay";
import { friendlyInlineError } from "../players/playerAdminUtils";
import { CatalogItemThumb } from "../../components/common/ItemCatalog";
import { Clock, Flag, Landmark, List, RefreshCw, RotateCw, Save, SlidersHorizontal } from "lucide-react";
import { Actions, Avatar, Dialog, Empty, Facts, Meter, PageHead, PulseButton, Segments, Setting, Skeleton } from "../../spatial";
import { LandsraadBoard, sideClass, type FactionAmounts } from "./LandsraadBoard";
import "./spatial.css";
type ConfirmAction = (message: string, options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }) => Promise<boolean>;

type LandsraadAdminSectionProps = {
  confirmAction: ConfirmAction;
  onError: (text: string) => void;
  restartGate: RestartGate;
};

type PersistentField = {
  id: string;
  label: string;
  group: "Cycle" | "Contracts" | "Tasks And Control" | "Voting";
  type?: "boolean";
  scale?: number;
  suffix?: string;
  min?: number;
  max?: number;
  step?: number;
};

const PERSISTENT_FIELDS: PersistentField[] = [
  { id: "landsraad_enabled", label: "Landsraad System", group: "Cycle", type: "boolean" },
  { id: "landsraad_follow_coriolis", label: "Follow Coriolis Schedule", group: "Cycle", type: "boolean" },
  { id: "landsraad_cycle_duration_seconds", label: "Cycle Duration", group: "Cycle", scale: 86400, suffix: "Days", min: 2, max: 365, step: 0.25 },
  { id: "landsraad_voting_period_seconds", label: "Voting Period", group: "Cycle", scale: 60, suffix: "Minutes", min: 1, max: 100800, step: 1 },
  { id: "landsraad_suspended_period_seconds", label: "Suspended Period", group: "Cycle", scale: 60, suffix: "Minutes", min: 0, max: 10080, step: 1 },
  { id: "landsraad_term_retention_weeks", label: "Term History Retention", group: "Cycle", suffix: "Weeks", min: 1, max: 52, step: 1 },
  { id: "landsraad_contracts_per_voting_block", label: "Contracts Per Voting Block", group: "Contracts", min: 1, max: 100, step: 1 },
  { id: "landsraad_max_active_contracts", label: "Maximum Active Contracts", group: "Contracts", min: 1, max: 100, step: 1 },
  { id: "landsraad_contract_repeat_cooldown_seconds", label: "Contract Repeat Cooldown", group: "Contracts", scale: 3600, suffix: "Hours", min: 0, max: 720, step: 0.25 },
  { id: "landsraad_contract_abandon_cooldown_seconds", label: "Contract Abandon Cooldown", group: "Contracts", suffix: "Seconds", min: 0, max: 604800, step: 1 },
  { id: "landsraad_daily_contract_bonus", label: "Daily Contract Bonus", group: "Contracts", min: 0, max: 1000000, step: 1 },
  { id: "landsraad_max_daily_contract_bonus", label: "Maximum Daily Bonus", group: "Contracts", min: 0, max: 1000000, step: 1 },
  { id: "landsraad_daily_bonus_refresh_seconds", label: "Daily Bonus Refresh", group: "Contracts", scale: 3600, suffix: "Hours", min: 1 / 60, max: 720, step: 0.25 },
  { id: "landsraad_task_goal_amount", label: "Default Task Goal", group: "Tasks And Control", min: 1, max: 2147483647, step: 1 },
  { id: "landsraad_first_task_reveal_delay_seconds", label: "First Task Reveal Delay", group: "Tasks And Control", scale: 60, suffix: "Minutes", min: 0, max: 10080, step: 1 },
  { id: "landsraad_task_reveal_minute_difference", label: "Task Reveal Spacing", group: "Tasks And Control", suffix: "Minutes", min: 0, max: 10080, step: 1 },
  { id: "landsraad_task_progress_update_seconds", label: "Task Progress Update", group: "Tasks And Control", suffix: "Seconds", min: 1, max: 3600, step: 1 },
  { id: "landsraad_task_daily_reveal_frequency", label: "Task Reveal Frequency", group: "Tasks And Control", min: 1, max: 10080, step: 1 },
  { id: "landsraad_control_points_per_cycle", label: "Control Points Per Cycle", group: "Tasks And Control", min: 0, max: 1000000, step: 1 },
  { id: "landsraad_player_voting_enabled", label: "Player Voting", group: "Voting", type: "boolean" },
  { id: "landsraad_territory_control_enabled", label: "Territory Control", group: "Voting", type: "boolean" },
  { id: "landsraad_decrees_to_nominate", label: "Decrees To Nominate", group: "Voting", min: 1, max: 20, step: 1 },
  { id: "landsraad_highscore_guilds", label: "Guilds In Highscore List", group: "Voting", min: 1, max: 100, step: 1 }
];

const RULE_TABS = [
  { id: "goals", label: "Goals" },
  { id: "Cycle", label: "Cycle" },
  { id: "Tasks And Control", label: "Tasks" },
  { id: "Contracts", label: "Contracts" },
  { id: "Voting", label: "Voting" }
] as const;

const RULE_NOTES: Record<PersistentField["group"], string> = {
  Cycle: "How long a term lasts and when voting opens. Changing the cycle preserves the current term’s end date.",
  "Tasks And Control": "When houses are revealed and how often progress updates.",
  Contracts: "Limits and bonuses for player contracts.",
  Voting: "Who may vote and on how many decrees."
};
const HOUSE_TABS = [{ id: "people", label: "Contributions" }, { id: "rewards", label: "Rewards" }, { id: "goal", label: "Goal" }] as const;

export function LandsraadPanel({ onError, restartGate }: LandsraadAdminSectionProps) {
  const [loading, setLoading] = useState(false);
  const [overview, setOverview] = useState<LandsraadOverview | null>(null);
  const [board, setBoard] = useState<LandsraadBoardData | null>(null);
  const [pool, setPool] = useState<LandsraadDecreePool | null>(null);
  const [houseTab, setHouseTab] = useState<(typeof HOUSE_TABS)[number]["id"]>("people");
  const [players, setPlayers] = useState<Record<string, unknown>[]>([]);
  const [goalDrafts, setGoalDrafts] = useState<Record<string, string>>({});
  const [rewardDrafts, setRewardDrafts] = useState<Record<string, { threshold: string; templateId: string; amount: string }>>({});
  const [bulkGoal, setBulkGoal] = useState("");
  const [milestonePreset, setMilestonePreset] = useState<LandsraadMilestonePreset | null>(null);
  const [milestoneEdits, setMilestoneEdits] = useState<{ enabled: boolean; goalAmount: string; thresholds: string[] } | null>(null);
  const [contribution, setContribution] = useState({ player: "", task: "", amount: "" });
  const [persistentRules, setPersistentRules] = useState<Record<string, string>>({});
  const [persistentDraft, setPersistentDraft] = useState<Record<string, string>>({});
  const [persistentLoading, setPersistentLoading] = useState(false);
  const [persistentRestartPending, setPersistentRestartPending] = useState(false);
  const [result, setResult] = useState<InlineActionResultState | null>(null);
  const [ruleTab, setRuleTab] = useState<(typeof RULE_TABS)[number]["id"]>("goals");
  const resultTimer = useRef<number | null>(null);
  const loadRequest = useRef(0);
  const loadedTerm = useRef<string | undefined>(undefined);
  const { pending: saving, run: submit } = useFormSubmission();

  const taskOptions = overview?.tasks || [];
  const taskNameById = useMemo(() => new Map(taskOptions.map((task) => [task.task_id, task.display_name || task.house_name || `Task ${task.task_id}`])), [taskOptions]);
  const rewardRows = useMemo(() => (overview?.rewards || []).map((reward) => ({
    ...reward,
    task: taskNameById.get(reward.task_id) || `Task ${reward.task_id}`
  })), [overview, taskNameById]);
  const currentTermThresholds = useMemo(() => overview ? detectedMilestoneThresholds(overview) : [], [overview]);
  const savedThresholds = milestonePreset?.thresholds || [];
  const savedMilestone = {
    enabled: milestonePreset?.enabled ?? false,
    goalAmount: String(savedThresholds.length ? milestonePreset?.goalAmount ?? 0 : overview?.tasks?.[0]?.goal_amount ?? ""),
    thresholds: (savedThresholds.length ? savedThresholds : currentTermThresholds).map(String)
  };
  const milestoneDraft = milestoneEdits ?? savedMilestone;
  const milestoneTierMismatch = currentTermThresholds.length > 0 && currentTermThresholds.length !== milestoneDraft.thresholds.length;

  function setMilestoneDraft(update: (draft: typeof savedMilestone) => typeof savedMilestone) {
    setMilestoneEdits((current) => update(current ?? savedMilestone));
  }

  useEffect(() => {
    void load();
    void loadPersistentRules();
  }, []);

  useEffect(() => {
    return () => {
      if (resultTimer.current) window.clearTimeout(resultTimer.current);
    };
  }, []);

  async function load() {
    const request = ++loadRequest.current;
    setLoading(true);
    onError("");
    try {
      const [nextOverview, nextPlayers, presetResponse, nextBoard, nextPool] = await Promise.all([
        adminApi.landsraad(),
        playersApi.listAll().catch(() => ({ rows: [] })),
        adminApi.landsraadMilestonePreset(),
        // The page works without these two; only their parts stay empty.
        adminApi.landsraadBoard().catch(() => null),
        adminApi.landsraadDecrees().catch(() => null)
      ]);
      if (request !== loadRequest.current) return;
      const nextTerm = String(nextOverview.term?.term_id ?? "");
      const changedTerm = loadedTerm.current !== nextTerm;
      loadedTerm.current = nextTerm;
      setOverview(nextOverview);
      setBoard(nextBoard && nextBoard.termId === nextTerm ? nextBoard : null);
      setPool(nextPool);
      setPlayers(nextPlayers.rows || []);
      const tasks = nextOverview.tasks || [];
      setGoalDrafts((current) => changedTerm ? {} : Object.fromEntries(
        tasks.filter((task) => Object.hasOwn(current, task.task_id)).map((task) => [task.task_id, current[task.task_id]])
      ));
      setRewardDrafts((current) => changedTerm ? {} : Object.fromEntries(
        (nextOverview.rewards || []).map(rewardKey).filter((key) => Object.hasOwn(current, key)).map((key) => [key, current[key]])
      ));
      setMilestonePreset(presetResponse.preset);
      setContribution((current) => {
        const player = nextPlayers.rows?.some((row) => playerActorId(row) === current.player)
          ? current.player : nextPlayers.rows?.[0] ? playerActorId(nextPlayers.rows[0]) : "";
        const task = !changedTerm && tasks.some((entry) => entry.task_id === current.task) ? current.task : tasks[0]?.task_id ?? "";
        return !changedTerm && player === current.player && task === current.task ? current : { player, task, amount: "" };
      });
    } catch (error) {
      if (request === loadRequest.current) onError(friendlyInlineError(error));
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  }

  async function loadPersistentRules() {
    setPersistentLoading(true);
    try {
      const [valuesResponse, restartStatus] = await Promise.all([
        mapsApi.userSettingsValues("global"),
        mapsApi.userSettingsRestartPending().catch(() => ({ pending: false }))
      ]);
      const values = parseUserSettingsMap(valuesResponse.stdout || "");
      setPersistentRules(values);
      setPersistentDraft(persistentDisplayValues(values));
      setPersistentRestartPending(restartStatus.pending);
    } catch (error) {
      onError(friendlyInlineError(error));
    } finally {
      setPersistentLoading(false);
    }
  }

  async function savePersistentRules() {
    const displayRules = persistentDisplayValues(persistentRules);
    const changedFields = changedPersistentFields(displayRules, persistentDraft);
    if (!changedFields.length) return;
    const validationError = validatePersistentDraft(persistentDraft, changedFields);
    if (validationError) {
      setResult({ key: "persistent-rules", text: validationError, tone: "danger" });
      return;
    }
    await submit(async () => {
      if (resultTimer.current) window.clearTimeout(resultTimer.current);
      setResult({ key: "persistent-rules", text: "Saving Landsraad Modifiers", tone: "neutral", pending: true });
      onError("");
      try {
        const values = Object.fromEntries(changedFields.map((field) => [field.id, persistentStoredValue(field, persistentDraft[field.id])]));
        const response = await mapsApi.saveUserSettings({ scope: "global", values, restart: false });
        if (!response.task) throw new Error("Saving the modifiers did not start a task.");
        const final = await finishedTask(response.task, 3600);
        if (final.status !== "succeeded") throw new Error(conciseTaskError(final));
        await loadPersistentRules();
        setPersistentRestartPending(true);
        setResult({ key: "persistent-rules", text: "Saved - Pending Restart", tone: "success" });
      } catch (error) {
        setResult({ key: "persistent-rules", text: friendlyInlineError(error), tone: "danger" });
      }
      resultTimer.current = window.setTimeout(() => setResult(null), 6500);
    });
  }

  function restartForPersistentRules() {
    return submit(async () => {
      if (resultTimer.current) window.clearTimeout(resultTimer.current);
      setResult({ key: "persistent-rules", text: "Restarting Battlegroup", tone: "neutral", pending: true });
      try {
        const gated = await runGatedRestart({ restartGate, label: "battlegroup", dispatch: (opts) => serverApi.restart(opts) });
        if (gated.outcome === "cancelled") { setResult(null); return; }
        if (gated.outcome === "queued") {
          setResult({ key: "persistent-rules", text: "Restart Queued", tone: "success" });
          resultTimer.current = window.setTimeout(() => setResult(null), 4500);
          return;
        }
        if (!gated.task) { setResult(null); return; }
        const final = await finishedTask(gated.task, 3600);
        if (final.status !== "succeeded") throw new Error(conciseTaskError(final));
        setPersistentRestartPending(false);
        setResult({ key: "persistent-rules", text: "Modifiers Applied", tone: "success" });
        resultTimer.current = window.setTimeout(() => setResult(null), 4500);
      } catch (error) {
        setResult({ key: "persistent-rules", text: friendlyInlineError(error), tone: "danger" });
        resultTimer.current = window.setTimeout(() => setResult(null), 6500);
      }
    });
  }

  function run(key: string, pendingText: string, action: () => Promise<unknown>, successText: string, onSaved?: () => void) {
    return submit(async () => {
      if (resultTimer.current) window.clearTimeout(resultTimer.current);
      resultTimer.current = null;
      setResult({ key, text: pendingText, tone: "neutral", pending: true });
      onError("");
      try {
        await action();
        onSaved?.();
        await load();
        setResult({ key, text: successText, tone: "success" });
        resultTimer.current = window.setTimeout(() => setResult(null), 4500);
      } catch (error) {
        setResult({ key, text: friendlyInlineError(error), tone: "danger" });
        resultTimer.current = window.setTimeout(() => setResult(null), 6500);
      }
    });
  }

  async function saveGoal(task: LandsraadTask) {
    const submitted = goalDrafts[task.task_id] ?? String(task.goal_amount);
    const value = Number(submitted);
    if (!submitted.trim() || !Number.isInteger(value) || value < 0) {
      setResult({ key: `goal:${task.task_id}`, text: "Goal must be a whole number at or above zero.", tone: "danger" });
      return;
    }
    await run(`goal:${task.task_id}`, "Saving goal", () => adminApi.setLandsraadTaskGoal(task.task_id, value), "Goal Saved", () => {
      setGoalDrafts((current) => {
        if (current[task.task_id] !== submitted) return current;
        const next = { ...current };
        delete next[task.task_id];
        return next;
      });
    });
  }

  async function saveAllGoals() {
    const termId = overview?.term?.term_id;
    const value = Number(bulkGoal);
    if (!termId || !bulkGoal.trim() || !Number.isInteger(value) || value < 0) {
      setResult({ key: "bulk-goal", text: "Enter a whole current-term goal at or above zero.", tone: "danger" });
      return;
    }
    await run("bulk-goal", "Saving all goals", () => adminApi.setLandsraadTermTaskGoals(termId, value), "All Current-Term Task Goals Saved",
      () => setBulkGoal((current) => resetSubmittedDraft(current, bulkGoal, "")));
  }

  async function saveMilestonePreset() {
    const goalAmount = Number(milestoneDraft.goalAmount);
    const thresholds = milestoneDraft.thresholds.map(Number);
    if (!milestoneDraft.goalAmount.trim() || !Number.isInteger(goalAmount) || goalAmount < 0 || !thresholds.length || thresholds.some((value) => !Number.isInteger(value) || value < 1)) {
      setResult({ key: "milestone-preset", text: "Enter a whole goal at or above zero and reward thresholds greater than zero.", tone: "danger" });
      return;
    }
    if (thresholds.some((value, index) => index > 0 && value <= thresholds[index - 1])) {
      setResult({ key: "milestone-preset", text: "Reward thresholds must increase from one level to the next.", tone: "danger" });
      return;
    }
    const responseRef: { current: Awaited<ReturnType<typeof adminApi.saveLandsraadMilestonePreset>> | null } = { current: null };
    await run(
      "milestone-preset",
      "Applying milestones",
      async () => { responseRef.current = await adminApi.saveLandsraadMilestonePreset({ enabled: milestoneDraft.enabled, goalAmount, thresholds }); },
      "Milestone Preset Saved",
      () => setMilestoneEdits((current) => resetSubmittedDraft(current, milestoneEdits, null))
    );
    if (responseRef.current && !responseRef.current.result.applied) {
      setResult({ key: "milestone-preset", text: responseRef.current.result.reason || "Preset saved and waiting for the current term.", tone: "neutral" });
      resultTimer.current = window.setTimeout(() => setResult(null), 6500);
    }
  }

  async function saveReward(reward: LandsraadReward) {
    const draft = rewardDrafts[rewardKey(reward)];
    const threshold = Number(draft?.threshold ?? reward.threshold);
    const amount = Number(draft?.amount ?? reward.amount);
    const templateId = String(draft?.templateId ?? reward.template_id).trim();
    if (draft && (!draft.threshold.trim() || !draft.amount.trim()) || !Number.isInteger(threshold) || threshold < 0 || !Number.isInteger(amount) || amount < 0 || !templateId) {
      setResult({ key: `reward:${rewardKey(reward)}`, text: "Reward threshold, template, and amount are required.", tone: "danger" });
      return;
    }
    await run(
      `reward:${rewardKey(reward)}`,
      "Saving reward",
      () => adminApi.setLandsraadRewardTier({ rowLocator: reward.row_locator, taskId: reward.task_id, threshold: reward.threshold, newThreshold: threshold, templateId, amount }),
      "Reward Saved",
      () => setRewardDrafts((current) => {
        const key = rewardKey(reward);
        if (current[key] !== draft) return current;
        const next = { ...current };
        delete next[key];
        return next;
      })
    );
  }

  async function saveContribution(taskId: string) {
    const amount = Number(contribution.amount);
    if (!contribution.player || contribution.task !== taskId || !contribution.amount.trim() || !Number.isFinite(amount) || amount < 0) {
      setResult({ key: "contribution", text: "Choose a player, choose a task, and enter a contribution at or above zero.", tone: "danger" });
      return;
    }
    await run(
      "contribution",
      "Saving contribution",
      () => adminApi.setLandsraadPlayerContribution({ playerId: contribution.player, taskId: contribution.task, amount }),
      "Contribution Saved And Totals Recalculated",
      () => setContribution((current) => resetSubmittedDraft(current, contribution, { ...contribution, amount: "" }))
    );
  }

  const amounts = useMemo(() => {
    const byTask = new Map<string, FactionAmounts>();
    for (const row of board?.factions || []) {
      const entry = byTask.get(row.taskId) || { atreides: 0, harkonnen: 0 };
      if (row.faction === "Atreides") entry.atreides = row.amount; else if (row.faction === "Harkonnen") entry.harkonnen = row.amount;
      byTask.set(row.taskId, entry);
    }
    // Houses nobody has worked for yet still race from zero.
    if (board?.factions.length) for (const task of overview?.tasks || []) if (!byTask.has(task.task_id)) byTask.set(task.task_id, { atreides: 0, harkonnen: 0 });
    return byTask;
  }, [board, overview]);

  function renderReward(reward: LandsraadReward, name = "") {
    const key = rewardKey(reward), changed = Object.hasOwn(rewardDrafts, key);
    const draft = rewardDrafts[key] || { threshold: String(reward.threshold), templateId: reward.template_id, amount: String(reward.amount) };
    const change = (patch: Partial<typeof draft>) => setRewardDrafts((current) => ({ ...current, [key]: { ...draft, ...patch } }));
    return <div className="sp-landsraad-reward" key={key}>
      {name && <strong className="sp-landsraad-reward-name">{name}</strong>}
      <CatalogItemThumb small item={{ id: draft.templateId, itemId: draft.templateId, name: draft.templateId, image: "" }} />
      <input aria-label="Template Id" value={draft.templateId} onChange={(event) => change({ templateId: event.target.value })} />
      <span className="sp-landsraad-unit"><input aria-label="Amount" type="number" min="0" step="1" value={draft.amount} onChange={(event) => change({ amount: event.target.value })} /><i>×</i></span>
      <label className="sp-landsraad-from"><span>from</span><input aria-label="Threshold" type="number" min="0" step="1" value={draft.threshold} onChange={(event) => change({ threshold: event.target.value })} /></label>
      <button type="button" className="sp-btn sm" disabled={saving || !changed} onClick={() => void saveReward(reward)}>Save</button>
      <InlineActionResult result={result} resultKey={`reward:${key}`} format={false} />
    </div>;
  }

  function renderHouse(task: LandsraadTask) {
    const rewards = (overview?.rewards || []).filter((reward) => reward.task_id === task.task_id);
    const givers = (board?.contributors || []).filter((row) => row.taskId === task.task_id), most = givers[0]?.amount || 1;
    const race = amounts.get(task.task_id);
    const tabs = HOUSE_TABS.filter((tab) => tab.id !== "rewards" || overview?.capabilities?.rewards).map((tab) => tab.id === "rewards" ? { ...tab, count: rewards.length } : tab);
    return <>
      <div className="sp-landsraad-sum">
        {race ? <><div><span><span className="sp-landsraad-swatch atre" />Atreides</span><strong>{Math.floor(race.atreides).toLocaleString()}</strong></div><div><span><span className="sp-landsraad-swatch hark" />Harkonnen</span><strong>{Math.floor(race.harkonnen).toLocaleString()}</strong></div></>
          : <div><span>Progress</span><strong>{Math.floor(Number(task.faction_progress) || 0).toLocaleString()}</strong></div>}
        <div><span>{task.sysselraad ? "Goal, Sysselraad" : "Goal"}</span><strong>{Number(task.goal_amount).toLocaleString()}</strong></div>
      </div>
      <Segments label="House Details" idPrefix="landsraad-house" panelId="landsraad-house-panel" value={houseTab} onChange={setHouseTab} items={tabs} />
      <div role="tabpanel" id="landsraad-house-panel" aria-labelledby={`landsraad-house-${houseTab}`} className="sp-stack">
        {houseTab === "people" ? <>
          {givers.length ? <div className="sp-landsraad-givers">{givers.map((row) => <div className="sp-landsraad-giver" key={row.playerId}><Avatar name={row.name || "?"} /><div><div><strong>{row.name || `Player ${row.playerId}`}</strong><span className="sp-num">{Math.floor(row.amount).toLocaleString()}</span></div>
            <div className={`sp-landsraad-track ${sideClass(row.faction)}`} title={row.faction}><i style={{ width: `${row.amount / most * 100}%` }} /></div></div></div>)}</div> : <p className="muted">No player has contributed to this house yet.</p>}
          {overview?.capabilities?.playerContributions && <form className="sp-landsraad-give" onSubmit={(event) => { event.preventDefault(); void saveContribution(task.task_id); }}>
            <h3>Set a Contribution</h3>
            <div className="sp-form" data-stage="">
              <label className="sp-field"><span>Player</span><select value={contribution.player} onChange={(event) => setContribution((current) => ({ ...current, player: event.target.value, amount: "" }))}>{players.map((player) => <option key={playerActorId(player)} value={playerActorId(player)}>{playerLabel(player)}</option>)}</select></label>
              <label className="sp-field"><span>Contribution</span><input type="number" min="0" step="1" value={contribution.task === task.task_id ? contribution.amount : ""} onChange={(event) => setContribution((current) => ({ ...current, task: task.task_id, amount: event.target.value }))} /></label>
            </div>
            <div className="sp-flex"><button className="sp-btn primary" disabled={saving || contribution.task !== task.task_id || !contribution.amount.trim()}>Set Contribution</button><InlineActionResult result={result} resultKey="contribution" format={false} /></div>
          </form>}
        </> : houseTab === "rewards" ? <>
          {rewards.length ? <div>{rewards.map((reward) => renderReward(reward))}</div> : <p className="muted">No current reward milestones found.</p>}
        </> : <div className="sp-stack sp-landsraad-goal">
          <label className="sp-field"><span>Goal of This House</span><input type="number" min="0" step="1" value={goalDrafts[task.task_id] ?? String(task.goal_amount ?? "")} onChange={(event) => setGoalDrafts((current) => ({ ...current, [task.task_id]: event.target.value }))} /><small>The faction that reaches the goal first wins the house.</small></label>
          <div className="sp-flex"><button type="button" className="sp-btn primary" disabled={saving} onClick={() => void saveGoal(task)}><Save size={16} aria-hidden="true" />Save Goal</button><InlineActionResult result={result} resultKey={`goal:${task.task_id}`} format={false} /></div>
        </div>}
      </div>
    </>;
  }

  const unsavedHouse = (task: LandsraadTask) => Object.hasOwn(goalDrafts, task.task_id)
    || (overview?.rewards || []).some((reward) => reward.task_id === task.task_id && Object.hasOwn(rewardDrafts, rewardKey(reward)));
  const rulesChanged = persistentDraftChanged(persistentRules, persistentDraft);
  const unsaved = Object.keys(goalDrafts).length > 0 || Object.keys(rewardDrafts).length > 0 || Boolean(milestoneEdits) || rulesChanged;
  // Rewards of a task the board does not list would otherwise be unreachable.
  const looseRewards = overview?.capabilities?.rewards ? rewardRows.filter((reward) => !taskNameById.has(reward.task_id)) : [];
  const term = overview?.term;
  const votingOn = persistentRules.landsraad_player_voting_enabled !== "False";
  const votingSeconds = votingOn ? Number(persistentRules.landsraad_voting_period_seconds) || 0 : 0;
  const controls = PERSISTENT_FIELDS.filter((field) => field.group === ruleTab && showPersistentField(field, persistentDraft)).map((field) => ({ field, control: <PersistentSettingControl
    key={field.id}
    field={field}
    disabled={persistentLoading || saving}
    value={persistentDraft[field.id] ?? ""}
    onChange={(value) => setPersistentDraft((current) => ({ ...current, [field.id]: value }))}
  /> }));
  const switches = controls.filter(({ field }) => field.type === "boolean"), numbers = controls.filter(({ field }) => field.type !== "boolean");

  return <>
    <PageHead title="Landsraad" intro="Follow the current term, its houses and the next decree.">
      <Actions more={[
        { label: "Goals and Rules", icon: SlidersHorizontal, run: () => document.getElementById("landsraad-rules")?.scrollIntoView?.({ behavior: "smooth" }) },
        { label: loading ? "Loading" : "Refresh", busy: loading, refresh: true, icon: RefreshCw, disabled: loading || saving, run: () => void load() }
      ]} />
    </PageHead>
    {unsaved && <p className="sp-note" role="status">You have unsaved Landsraad changes.</p>}
    {!overview && (loading ? <Skeleton kinds={["chart", "split"]} label="Loading Landsraad Data" /> : <div className="sp-card"><Empty icon={Landmark} title="Landsraad Data Is Not Available"><button type="button" className="sp-btn" onClick={() => void load()}>Try Again</button></Empty></div>)}
    {term && <TermCard term={term} startsAt={board?.startsAt} endsAt={board?.endsAt} votingSeconds={votingSeconds} />}
    {overview && !term && <div className="sp-card"><Empty icon={Landmark} title="No Term Yet">No Landsraad term found in the database.</Empty></div>}

    {overview && <div className="sp-cols sp-landsraad-main">
      <LandsraadBoard tasks={overview.tasks || []} amounts={amounts} unsaved={unsavedHouse} details={renderHouse} />
      <DecreeCard overview={overview} pool={pool} board={board} endsAt={board?.endsAt} votingSeconds={votingSeconds} />
    </div>}
    {looseRewards.length > 0 && <section className="sp-card sp-stack-s"><h2>Other Rewards</h2><div>{looseRewards.map((reward) => renderReward(reward, reward.task))}</div></section>}

    {overview && <section className="sp-card" id="landsraad-rules">
      <div className="sp-card-head"><h2>Goals and Rules</h2><div className="sp-push"><Segments label="Goals and Rules" idPrefix="landsraad-rules" panelId="landsraad-rules-panel" value={ruleTab} onChange={setRuleTab} items={RULE_TABS} /></div></div>
      {persistentRestartPending && <div className="sp-note sp-landsraad-pending"><Clock size={17} aria-hidden="true" /><span>Saved rules wait for a Battlegroup restart.</span><button type="button" className="sp-btn sm" disabled={saving} onClick={() => void restartForPersistentRules()}><RotateCw size={15} aria-hidden="true" />Restart Battlegroup</button></div>}
      <div role="tabpanel" id="landsraad-rules-panel" aria-labelledby={`landsraad-rules-${ruleTab}`}>
        {ruleTab === "goals" ? <div className="sp-cols sp-landsraad-goals">
          <section className="sp-stack">
            <p className="muted">Set the goal and reward thresholds for every house. Reward items and quantities are preserved.</p>
            {milestoneDraft.thresholds.length ? <>
              <div className="sp-landsraad-ladder"><div className="line" />
                {milestoneDraft.thresholds.map((threshold, index) => <label key={index}><span className="dot">{index + 1}</span><input type="number" min="1" step="1" aria-label={`Reward Level ${index + 1}`} value={threshold} onChange={(event) => setMilestoneDraft((current) => ({ ...current, thresholds: current.thresholds.map((value, thresholdIndex) => thresholdIndex === index ? event.target.value : value) }))} /><small>Level {index + 1}</small></label>)}
                <label className="last"><span className="dot"><Flag size={15} aria-hidden="true" /></span><input type="number" min="0" step="1" aria-label="House Goal" value={milestoneDraft.goalAmount} onChange={(event) => setMilestoneDraft((current) => ({ ...current, goalAmount: event.target.value }))} /><small>House Goal</small></label>
              </div>
              <div className="sp-flex">
                <PulseButton className="sp-btn primary" ask="Apply to Every House?" disabled={saving} onConfirm={() => void saveMilestonePreset()}><Save size={16} aria-hidden="true" />Save and Apply</PulseButton>
                {milestoneTierMismatch && <button type="button" className="sp-btn" onClick={() => setMilestoneDraft((current) => ({ ...current, thresholds: currentTermThresholds.map(String) }))}>Use Current Term Levels</button>}
                {result?.key === "milestone-preset" ? <InlineActionResult result={result} resultKey="milestone-preset" format={false} /> : term && <span className="muted sp-small">Applies to all {overview.tasks?.length || 0} houses in Term {String(term.term_id)} right away.</span>}
              </div>
            </> : <p className="muted">Reward levels will appear after the current Landsraad term generates its milestones.</p>}
          </section>
          <section>
            {milestoneDraft.thresholds.length > 0 && <Setting id="landsraad-apply-each-cycle" title="Apply to Future Terms" note="New terms start with the same levels." checked={milestoneDraft.enabled} onChange={(enabled) => setMilestoneDraft((current) => ({ ...current, enabled }))} />}
            <Facts items={[["Last Applied", milestonePreset?.lastAppliedTermId ? `Term ${milestonePreset.lastAppliedTermId}` : "Not Yet"], ["Applied On", milestonePreset?.lastAppliedAt ? formatLandsraadTime(milestonePreset.lastAppliedAt) : ""]]} />
            {term && <details className="sp-more sp-landsraad-bulk"><summary>Change Only the Goals</summary><div><label className="sp-field"><span>Set All Current Goals</span><input type="number" min="0" step="1" value={bulkGoal} onChange={(event) => setBulkGoal(event.target.value)} /></label>
              <PulseButton ask="Update Every Goal?" disabled={saving} onConfirm={() => void saveAllGoals()}>Apply To Term</PulseButton>
              <InlineActionResult result={result} resultKey="bulk-goal" format={false} /></div></details>}
          </section>
        </div> : <fieldset className={`sp-cols sp-landsraad-rules ${switches.length ? "" : "few"}`} aria-label={ruleTab}>
          <section><p className="muted">{RULE_NOTES[ruleTab]}</p>{switches.map(({ control }) => control)}</section>
          <section className="sp-stack">
            <div className="sp-form" data-stage="">{numbers.map(({ control }) => control)}</div>
            {ruleTab === "Cycle" && !persistentLoading && <CycleTiming draft={persistentDraft} />}
            <div className="sp-flex">
              <PulseButton className="sp-btn primary" ask="Save Global Rules?" disabled={persistentLoading || saving || !rulesChanged} onConfirm={() => void savePersistentRules()}><Save size={16} aria-hidden="true" />{persistentLoading ? <span className="loading-dots">Loading</span> : "Save Changes"}</PulseButton>
              {result?.key === "persistent-rules" ? <InlineActionResult result={result} resultKey="persistent-rules" format={false} /> : <span className="muted sp-small">Takes effect after a Battlegroup restart.</span>}
            </div>
          </section>
        </fieldset>}
      </div>
    </section>}
  </>;
}

/** "ExperienceRateIncrease" reads as "Experience Rate Increase"; the id stays in the tooltip. */
function decreeName(id: string) {
  return id.replaceAll("_", " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").trim();
}

const shortDate = (time: number) => new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(time));

/** The term as one bar: the contest up to the vote, then the vote, with a marker at now. */
function TermCard({ term, startsAt, endsAt, votingSeconds }: { term: LandsraadTerm; startsAt?: string | null; endsAt?: string | null; votingSeconds: number }) {
  const start = landsraadInstant(startsAt || term.start_time), end = landsraadInstant(endsAt || term.end_time), now = Date.now();
  const known = start !== undefined && end !== undefined && end > start;
  const vote = known && votingSeconds > 0 && votingSeconds * 1000 < end - start ? end - votingSeconds * 1000 : undefined;
  const minutes = end === undefined ? 0 : Math.max(0, Math.floor((end - now) / 60_000));
  const left = [Math.floor(minutes / 1440) && `${Math.floor(minutes / 1440)} d`, `${Math.floor(minutes / 60) % 24} h`, minutes < 1440 && `${minutes % 60} min`].filter(Boolean).join(" ");
  const art = decreePicture(term.active_decree);
  const part = (from: number, to: number) => Math.max(0, Math.min(100, (now - from) / (to - from) * 100));
  const phase = (label: string, from: number, to: number) => <div className={`sp-landsraad-phase ${now >= from && now < to ? "now" : ""}`} style={{ flexGrow: to - from }}><span>{label}</span>{now > from && <i style={{ width: `${part(from, to)}%` }} />}</div>;
  return <section className="sp-card sp-landsraad-term">
    <div className="sp-landsraad-art">{art ? <img src={art} alt="" /> : <Landmark size={52} strokeWidth={1.2} aria-hidden="true" />}</div>
    <div className="sp-landsraad-term-main">
      <div className="sp-flex between"><div><h2>Term {String(term.term_id)}</h2><p className="muted">Active decree: <strong title={term.active_decree || undefined}>{term.active_decree ? decreeName(term.active_decree) : "None"}</strong></p></div>
        {known && <div className="sp-landsraad-left"><strong className="sp-num">{minutes ? left : "Ended"}</strong><small className="muted">until the term ends</small></div>}</div>
      {known ? <>
        <div className="sp-landsraad-phases" role="img" aria-label="Term Progress">{phase("Contest", start, vote ?? end)}{vote !== undefined && phase("Voting", vote, end)}</div>
        <div className="sp-landsraad-ends"><span>{shortDate(start)}</span>{vote !== undefined && <span className="vote" style={{ insetInlineStart: `${(vote - start) / (end - start) * 100}%` }}>{shortDate(vote)}</span>}<span>{shortDate(end)}</span></div>
      </> : <>
        <div className="sp-landsraad-phases"><div className="sp-landsraad-phase" style={{ flexGrow: 1 }}><span>Contest</span></div></div>
        <div className="sp-landsraad-ends"><span>{formatLandsraadTime(term.start_time)}</span><span>{formatLandsraadTime(term.end_time)}</span></div>
      </>}
    </div>
  </section>;
}

/** The decrees of the next vote, and how the last one ended. */
function DecreeCard({ overview, pool, board, endsAt, votingSeconds }: { overview: LandsraadOverview; pool: LandsraadDecreePool | null; board: LandsraadBoardData | null; endsAt?: string | null; votingSeconds: number }) {
  const [tab, setTab] = useState<"next" | "last">("next");
  const [showAll, setShowAll] = useState(false);
  const term = overview.term, elected = term?.elected_decree || "", rotation = pool?.rotation || [];
  const all = pool?.decrees || overview.decrees.map((row) => ({ name: String(row.name || ""), weight: Number(row.weight) || 0, disabled: row.disabled === true, inRotation: false, active: row.name === term?.active_decree, elected: row.name === elected }));
  const end = landsraadInstant(endsAt || term?.end_time), opens = end !== undefined && votingSeconds > 0 ? end - votingSeconds * 1000 : undefined;
  const votes = board?.lastVote, total = votes?.decrees.reduce((sum, row) => sum + row.votes, 0) || 0;
  const note = (name: string) => { const entry = all.find((row) => row.name === name); return [name === term?.active_decree && "Active now", name === elected && "Elected", entry?.disabled && "Disabled", entry && `Weight ${entry.weight}`].filter(Boolean).join(", "); };
  const row = (name: string, body: ReactNode, share?: number) => <div className="sp-landsraad-decree" key={name}>{decreePicture(name) ? <img src={decreePicture(name)!} alt="" loading="lazy" /> : <span className="none"><Landmark size={26} aria-hidden="true" /></span>}<div><div><strong title={name}>{decreeName(name)}</strong>{share !== undefined && <b className="sp-num">{Math.round(share)}%</b>}</div>{body}</div></div>;
  // Without a recorded vote the elected and the active decree are the result that counts.
  const results = [...new Set([elected, term?.active_decree || ""].filter(Boolean))];
  return <section className="sp-card">
    <div className="sp-card-head"><h2>Decree</h2><div className="sp-push"><Segments label="Vote" value={tab} onChange={setTab} items={[{ id: "next", label: "Next Vote" }, { id: "last", label: "Last Vote" }]} /></div></div>
    <div className="sp-stack">
      {tab === "next" ? <>
        <p className="muted sp-small">{opens === undefined ? "Player voting is turned off or its time is not known." : opens > Date.now() ? `Voting opens on ${shortDate(opens)}. One of these decrees is chosen.` : "Voting is open. One of these decrees is chosen."}</p>
        {rotation.length ? <div className="sp-landsraad-ballot">{rotation.map((name) => row(name, <small>{note(name)}</small>))}</div> : <p className="muted">No decrees are nominated yet.</p>}
        <div><button type="button" className="sp-btn" disabled={!all.length} onClick={() => setShowAll(true)}><List size={16} aria-hidden="true" />View All Decrees</button></div>
      </> : votes && total ? <>
        <p className="muted sp-small">Term {votes.termId}, {total.toLocaleString()} votes.</p>
        <div className="sp-landsraad-ballot">{votes.decrees.map((entry) => row(entry.name, <Meter label={decreeName(entry.name)} value={entry.votes / total * 100} />, entry.votes / total * 100))}</div>
      </> : <>
        <p className="muted sp-small">No votes are recorded. These decrees came out of the last terms.</p>
        {results.length ? <div className="sp-landsraad-ballot">{results.map((name) => row(name, <small>{note(name)}</small>))}</div> : <p className="muted">No decree has been elected yet.</p>}
      </>}
    </div>
    {showAll && <Dialog title="All Decrees" width={620} onClose={() => setShowAll(false)}><div className="sp-landsraad-pool">{all.map((entry) => <div key={entry.name} className={entry.inRotation ? "on" : ""}>{decreePicture(entry.name) ? <img src={decreePicture(entry.name)!} alt="" loading="lazy" /> : <span className="none"><Landmark size={30} aria-hidden="true" /></span>}<strong title={entry.name}>{decreeName(entry.name)}</strong><small>{note(entry.name)}</small></div>)}</div></Dialog>}
  </section>;
}

function PersistentSettingControl({ field, value, disabled, onChange }: { field: PersistentField; value: string; disabled: boolean; onChange: (value: string) => void }) {
  const inputId = `landsraad-modifier-${field.id}`;
  if (field.type === "boolean") return <Setting id={inputId} title={field.label} checked={value !== "False"} disabled={disabled} onChange={(checked) => onChange(checked ? "True" : "False")} />;
  return <label className="sp-field" htmlFor={inputId}><span>{field.label}</span>
    <span className="sp-landsraad-unit wide"><input id={inputId} disabled={disabled} type="number" min={field.min} max={field.max} step={field.step || 1} value={value} onChange={(event) => onChange(event.target.value)} />{field.suffix && <i>{field.suffix}</i>}</span>
  </label>;
}

function showPersistentField(field: PersistentField, draft: Record<string, string>) {
  return field.id !== "landsraad_cycle_duration_seconds" || draft.landsraad_follow_coriolis === "False";
}

function changedPersistentFields(original: Record<string, string>, draft: Record<string, string>) {
  return PERSISTENT_FIELDS.filter((field) => showPersistentField(field, draft) && draft[field.id] !== original[field.id]);
}

function CycleTiming({ draft }: { draft: Record<string, string> }) {
  const linked = draft.landsraad_follow_coriolis !== "False";
  const voting = Number(draft.landsraad_voting_period_seconds);
  const pause = Number(draft.landsraad_suspended_period_seconds);
  const minutes = voting + (linked ? pause : 0);
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  const offset = [hours && `${hours}h`, remainder && `${remainder}m`].filter(Boolean).join(" ");
  return <div className="landsraad-cycle-timing muted">
    {linked
      ? <span>Disable Follow Coriolis Schedule to set an independent cycle length.</span>
      : <span>The independent cycle uses the Landsraad reference date. The first term can vary in length.</span>}
    {draft.landsraad_player_voting_enabled !== "False" && Number.isInteger(minutes) && voting >= 1 && pause >= 0 &&
      <span>Voting opens <strong>{offset}</strong> {linked ? "before the next Coriolis cycle." : "before the term ends."}</span>}
  </div>;
}

function persistentDisplayValues(values: Record<string, string>) {
  const display = { ...values };
  for (const field of PERSISTENT_FIELDS) {
    const raw = values[field.id] ?? "";
    if (!field.scale || raw === "") continue;
    const converted = Number(raw) / field.scale;
    display[field.id] = Number.isFinite(converted) ? formatEditableNumber(converted) : raw;
  }
  return display;
}

function persistentStoredValue(field: PersistentField, value: string) {
  if (field.type === "boolean") return value === "False" ? "False" : "True";
  const number = Number(value);
  const stored = field.scale ? number * field.scale : number;
  return Number.isInteger(stored) ? String(stored) : formatEditableNumber(stored);
}

function persistentDraftChanged(rules: Record<string, string>, draft: Record<string, string>) {
  const displayRules = persistentDisplayValues(rules);
  return changedPersistentFields(displayRules, draft).length > 0;
}

function validatePersistentDraft(draft: Record<string, string>, fields: PersistentField[]) {
  for (const field of fields) {
    if (field.type === "boolean") continue;
    const value = Number(draft[field.id]);
    if (!draft[field.id]?.trim() || !Number.isFinite(value)) return `${field.label} must be a valid number.`;
    if (field.min !== undefined && value < field.min) return `${field.label} must be at least ${formatEditableNumber(field.min)}.`;
    if (field.max !== undefined && value > field.max) return `${field.label} must be at most ${formatEditableNumber(field.max)}.`;
    if (field.id === "landsraad_cycle_duration_seconds" && !Number.isInteger(value * 24)) return "Set the cycle length in whole hours, for example 7.5 days.";
    if ((field.step || 1) === 1 && !Number.isInteger(value)) return `${field.label} must be a whole number.`;
  }
  if (draft.landsraad_follow_coriolis === "False" &&
      fields.some(({ group }) => group === "Cycle") &&
      Number(draft.landsraad_voting_period_seconds) + Number(draft.landsraad_suspended_period_seconds) >= Number(draft.landsraad_cycle_duration_seconds) * 1440) {
    return "Leave time for competition. Voting and suspension together must be shorter than the cycle.";
  }
  return "";
}

function formatEditableNumber(value: number) {
  return String(Number(value.toFixed(6)));
}

function rewardKey(reward: LandsraadReward) {
  return reward.row_locator;
}

function detectedMilestoneThresholds(overview: LandsraadOverview) {
  const firstTaskId = overview.tasks?.[0]?.task_id;
  if (!firstTaskId) return [];
  return overview.rewards
    .filter((reward) => reward.task_id === firstTaskId)
    .map((reward) => Number(reward.threshold))
    .filter((threshold) => Number.isInteger(threshold) && threshold >= 0)
    .sort((left, right) => left - right);
}

function playerActorId(player: Record<string, unknown>) {
  return String(player.actor_id || player.actorId || "");
}

function playerLabel(player: Record<string, unknown>) {
  return String(player.character_name || player.name || player.actor_id || player.actorId || "Unknown Player");
}

function parseUserSettingsMap(stdout: string) {
  const values: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [key, value = ""] = line.split("\t");
    if (key) values[key] = value;
  }
  return values;
}

/** The exact moment, or undefined when the database value names no time zone: a countdown would only be a guess. */
function landsraadInstant(value: unknown): number | undefined {
  const raw = String(value || "").trim();
  if (!/(?:[zZ]|[+-]\d\d(?::?\d\d)?)$/.test(raw.slice(10))) return undefined;
  const time = Date.parse(raw.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"));
  return Number.isNaN(time) ? undefined : time;
}

/** Null when the value is missing or not a date. Values without a zone are read as they are printed. */
function landsraadDate(value: unknown): Date | null {
  const raw = String(value || "").trim();
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?/);
  if (match && !/[zZ]|[+-]\d\d:?\d\d$/.test(raw)) {
    const [, year, month, day, hour, minute] = match;
    return new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
  }
  const date = new Date(raw.includes("T") ? raw : raw.replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatLandsraadTime(value: unknown) {
  const date = landsraadDate(value);
  if (!date) return String(value || "").trim() || "Unknown";
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}
