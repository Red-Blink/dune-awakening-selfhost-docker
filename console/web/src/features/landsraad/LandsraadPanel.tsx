import { PermissionGate } from "../../lib/consoleAccess";
import { useEffect, useMemo, useRef, useState } from "react";
import { adminApi, type LandsraadMilestonePreset, type LandsraadOverview, type LandsraadReward, type LandsraadTask } from "../../api/admin";
import { mapsApi } from "../../api/maps";
import { playersApi } from "../../api/players";
import { serverApi } from "../../api/server";
import { runGatedRestart, type RestartGate } from "../server/restartQueueGuard";
import { setupApi, type Task } from "../../api/setup";
import { DataTable } from "../../components/common/DataTable";
import { GamePicture } from "../../components/common/GamePicture";
import { InlineActionResult, type InlineActionResultState } from "../../components/common/InlineActionResult";
import { decreePicture, housePicture } from "../../lib/gamePictures";
import { resetSubmittedDraft, useFormSubmission } from "../../lib/formSubmission";
import { conciseTaskError } from "../../lib/taskDisplay";
import { friendlyInlineError } from "../players/playerAdminUtils";
import { friendlyColumnName } from "../../lib/display";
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

export function LandsraadPanel({ confirmAction, onError, restartGate }: LandsraadAdminSectionProps) {
  const [loading, setLoading] = useState(false);
  const [overview, setOverview] = useState<LandsraadOverview | null>(null);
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
  const resultTimer = useRef<number | null>(null);
  const loadRequest = useRef(0);
  const loadedTerm = useRef<string | undefined>(undefined);
  const { pending: saving, run: submit } = useFormSubmission();

  const taskOptions = overview?.tasks || [];
  const taskNameById = useMemo(() => new Map(taskOptions.map((task) => [task.task_id, task.display_name || task.house_name || `Task ${task.task_id}`])), [taskOptions]);
  const houseNameByTaskId = useMemo(() => new Map(taskOptions.map((task) => [task.task_id, task.house_name])), [taskOptions]);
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
      const [nextOverview, nextPlayers, presetResponse] = await Promise.all([
        adminApi.landsraad(),
        playersApi.listAll().catch(() => ({ rows: [] })),
        adminApi.landsraadMilestonePreset()
      ]);
      if (request !== loadRequest.current) return;
      const nextTerm = String(nextOverview.term?.term_id ?? "");
      const changedTerm = loadedTerm.current !== nextTerm;
      loadedTerm.current = nextTerm;
      setOverview(nextOverview);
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
      if (!(await confirmAction("Save these global Landsraad modifiers? A battlegroup restart is required before they take effect.", { title: "Save Landsraad Modifiers", confirmLabel: "Save Changes" }))) return;
      if (resultTimer.current) window.clearTimeout(resultTimer.current);
      setResult({ key: "persistent-rules", text: "Saving Landsraad Modifiers", tone: "neutral", pending: true });
      onError("");
      try {
        const values = Object.fromEntries(changedFields.map((field) => [field.id, persistentStoredValue(field, persistentDraft[field.id])]));
        const response = await mapsApi.saveUserSettings({ scope: "global", values, restart: false });
        if (!response.task) throw new Error("Saving the modifiers did not start a task.");
        const final = await waitForTask(response.task);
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
        const final = await waitForTask(gated.task);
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

  function run(key: string, pendingText: string, action: () => Promise<unknown>, successText: string, onSaved?: () => void, confirm?: () => Promise<boolean>) {
    return submit(async () => {
      if (confirm && !(await confirm())) return;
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
      () => setBulkGoal((current) => resetSubmittedDraft(current, bulkGoal, "")),
      () => confirmAction(`Set every current Landsraad task goal to ${value}?`, { title: "Update Landsraad Goals", confirmLabel: "Update Goals" }));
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
      () => setMilestoneEdits((current) => resetSubmittedDraft(current, milestoneEdits, null)),
      () => confirmAction(
        `Apply the ${thresholds.length}-level milestone preset to every house in the current Landsraad term?`,
        { title: "Apply Landsraad Milestones", confirmLabel: "Save And Apply" }
      )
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

  async function saveContribution() {
    const amount = Number(contribution.amount);
    if (!contribution.player || !contribution.task || !contribution.amount.trim() || !Number.isFinite(amount) || amount < 0) {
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

  function renderTaskCell(row: Record<string, unknown>, column: string) {
    const task = row as unknown as LandsraadTask;
    if (column === "goal_amount") {
      return <input aria-label={friendlyColumnName(column)} className="landsraad-number-input" type="number" min="0" step="1" value={goalDrafts[task.task_id] ?? String(task.goal_amount ?? "")} onChange={(event) => setGoalDrafts((current) => ({ ...current, [task.task_id]: event.target.value }))} />;
    }
    if (column === "progress") return `${Math.floor(Number(task.faction_progress || 0))} / ${task.goal_amount}`;
    if (column === "completed") return task.completed ? "Yes" : "No";
    if (column === "sysselraad") return task.sysselraad ? "Yes" : "No";
    if (column === "winning_faction") return task.winning_faction || "None";
    if (column === "display_name") return <span className="landsraad-house-cell"><GamePicture glyph src={housePicture(task.house_name)} /><span>{String(row[column] ?? "")}</span></span>;
    return String(row[column] ?? "");
  }

  function renderRewardCell(row: Record<string, unknown>, column: string) {
    const reward = row as unknown as LandsraadReward;
    const key = rewardKey(reward);
    const draft = rewardDrafts[key] || { threshold: String(reward.threshold), templateId: reward.template_id, amount: String(reward.amount) };
    if (column === "threshold") return <input aria-label={friendlyColumnName(column)} className="landsraad-number-input" type="number" min="0" step="1" value={draft.threshold} onChange={(event) => setRewardDrafts((current) => ({ ...current, [key]: { ...draft, threshold: event.target.value } }))} />;
    if (column === "template_id") return <input aria-label={friendlyColumnName(column)} className="landsraad-template-input" value={draft.templateId} onChange={(event) => setRewardDrafts((current) => ({ ...current, [key]: { ...draft, templateId: event.target.value } }))} />;
    if (column === "amount") return <input aria-label={friendlyColumnName(column)} className="landsraad-number-input" type="number" min="0" step="1" value={draft.amount} onChange={(event) => setRewardDrafts((current) => ({ ...current, [key]: { ...draft, amount: event.target.value } }))} />;
    if (column === "task") return <span className="landsraad-house-cell"><GamePicture glyph src={housePicture(houseNameByTaskId.get(reward.task_id))} /><span>{String(row[column] ?? "")}</span></span>;
    return String(row[column] ?? "");
  }

  return <section className="panel landsraad-panel">
    <div className="panel-title">
      <h2>Landsraad</h2>
    </div>
    <div className="landsraad-admin-body">
      <div className="panel-title schedule-panel-title">
        <h4>Current Term</h4>
        <button disabled={loading || saving} onClick={() => void load()}>{loading ? "Loading..." : "Reload"}</button>
      </div>
      {(Object.keys(goalDrafts).length > 0 || Object.keys(rewardDrafts).length > 0 || milestoneEdits ||
        persistentDraftChanged(persistentRules, persistentDraft)) && <p className="muted" role="status">You have unsaved Landsraad changes.</p>}
      {!overview && <p className="muted">{loading ? "Loading Landsraad data..." : "Open this section to load Landsraad data."}</p>}
      {overview?.term && <div className="landsraad-summary-grid">
        <span><strong>Term</strong>{String(overview.term.term_id)}</span>
        <span><strong>Starts</strong>{formatLandsraadTime(overview.term.start_time)}</span>
        <span><strong>Ends</strong>{formatLandsraadTime(overview.term.end_time)}</span>
        <span><strong>Active Decree</strong><DecreeValue name={overview.term.active_decree} /></span>
        <span><strong>Elected Decree</strong><DecreeValue name={overview.term.elected_decree} /></span>
        <span><strong>Winning Faction</strong>{overview.term.winning_faction || "None"}</span>
      </div>}
      {overview && !overview.term && <p className="empty">No Landsraad term found in the database.</p>}

      <PermissionGate action="landsraad:write"><section className="landsraad-persistent-settings">
        <div className="landsraad-persistent-heading">
          <div className="landsraad-persistent-copy">
            <h4>Landsraad Modifiers</h4>
            <p className="muted">Global rules apply after a battlegroup restart. Changing the cycle preserves the current term’s end date.</p>
          </div>
          <div className="landsraad-persistent-status">
            {persistentRestartPending && <span className="badge badge-warn">Pending Restart</span>}
            <InlineActionResult result={result} resultKey="persistent-rules" format={false} />
          </div>
        </div>
        <div className="landsraad-modifier-groups">
          {(["Cycle", "Contracts", "Tasks And Control", "Voting"] as const).map((group) => <fieldset key={group} className="landsraad-modifier-group">
            <legend>{group}</legend>
            <div className="landsraad-modifier-grid">{PERSISTENT_FIELDS.filter((field) => field.group === group && showPersistentField(field, persistentDraft)).map((field) => <PersistentSettingControl
              key={field.id}
              field={field}
              disabled={persistentLoading || saving}
              value={persistentDraft[field.id] ?? ""}
              onChange={(value) => setPersistentDraft((current) => ({ ...current, [field.id]: value }))}
            />)}</div>
            {group === "Cycle" && !persistentLoading && <CycleTiming draft={persistentDraft} />}
          </fieldset>)}
        </div>
        <div className="landsraad-persistent-actions">
          <span className="muted">The tables below edit the live term immediately.</span>
          <div>
            {persistentRestartPending && <PermissionGate action="server:restart"><button className="secondary" disabled={saving} onClick={() => void restartForPersistentRules()}>Restart Battlegroup</button></PermissionGate>}
            <button disabled={persistentLoading || saving || !persistentDraftChanged(persistentRules, persistentDraft)} onClick={() => void savePersistentRules()}>{persistentLoading ? "Loading..." : "Save Changes"}</button>
          </div>
        </div>
      </section></PermissionGate>

      <div className="section-divider landsraad-section-divider" />

      <PermissionGate action="landsraad:write"><section className="landsraad-milestone-preset">
        <div className="landsraad-milestone-heading">
          <div>
            <h4>Milestone Preset</h4>
            <p className="muted">Set the goal and reward thresholds for every house. Reward items and quantities are preserved.</p>
          </div>
          <div className="landsraad-milestone-heading-actions">
            {milestonePreset?.lastAppliedTermId && <span className="landsraad-preset-status">Applied To Term {milestonePreset.lastAppliedTermId}</span>}
            {milestoneTierMismatch && <button className="secondary" onClick={() => setMilestoneDraft((current) => ({ ...current, thresholds: currentTermThresholds.map(String) }))}>Use Current Term Levels</button>}
          </div>
        </div>
        {milestoneDraft.thresholds.length ? <>
          <div className="landsraad-milestone-fields">
            <label>Overall Goal<input type="number" min="0" step="1" value={milestoneDraft.goalAmount} onChange={(event) => setMilestoneDraft((current) => ({ ...current, goalAmount: event.target.value }))} /></label>
            {milestoneDraft.thresholds.map((threshold, index) => <label key={index}>Level {index + 1} Reward Threshold<input type="number" min="1" step="1" value={threshold} onChange={(event) => setMilestoneDraft((current) => ({ ...current, thresholds: current.thresholds.map((value, thresholdIndex) => thresholdIndex === index ? event.target.value : value) }))} /></label>)}
          </div>
          <div className="landsraad-milestone-actions">
            <label className={`switch-checkbox landsraad-cycle-toggle ${milestoneDraft.enabled ? "enabled" : "disabled"}`}><input type="checkbox" checked={milestoneDraft.enabled} onChange={(event) => setMilestoneDraft((current) => ({ ...current, enabled: event.target.checked }))} /><span className="switch-label">Apply Automatically Each Cycle</span><strong className="switch-state">{milestoneDraft.enabled ? "ON" : "OFF"}</strong></label>
            <div className="landsraad-milestone-result"><InlineActionResult result={result} resultKey="milestone-preset" format={false} /></div>
            <PermissionGate action="landsraad:write"><button disabled={saving} onClick={() => void saveMilestonePreset()}>Save And Apply</button></PermissionGate>
          </div>
        </> : <p className="empty">Reward levels will appear after the current Landsraad term generates its milestones.</p>}
      </section></PermissionGate>

      <div className="section-divider landsraad-section-divider" />

      {overview?.term && <PermissionGate action="landsraad:write"><div className="landsraad-bulk-row">
        <label className="compact-select">Set All Current Goals<input type="number" min="0" step="1" value={bulkGoal} onChange={(event) => setBulkGoal(event.target.value)} /></label>
        <PermissionGate action="landsraad:write"><button disabled={saving} onClick={() => void saveAllGoals()}>Apply To Term</button></PermissionGate>
        <InlineActionResult result={result} resultKey="bulk-goal" format={false} />
      </div></PermissionGate>}

      {overview?.tasks?.length ? <DataTable
        rows={overview.tasks as unknown as Record<string, unknown>[]}
        columns={["board_index", "display_name", "progress", "goal_amount", "completed", "sysselraad", "winning_faction"]}
        tableClassName="landsraad-task-table"
        renderCell={renderTaskCell}
        actionClassName="landsraad-actions-cell"
        action={(row) => {
          const task = row as unknown as LandsraadTask;
          return <div className="landsraad-row-actions"><PermissionGate action="landsraad:write"><button disabled={saving} onClick={() => void saveGoal(task)}>Save</button></PermissionGate><InlineActionResult result={result} resultKey={`goal:${task.task_id}`} format={false} /></div>;
        }}
      /> : overview && <div className="empty">No current Landsraad tasks found.</div>}

      {overview?.capabilities?.rewards && <div className="section-divider" />}
      {overview?.capabilities?.rewards && <div className="landsraad-reward-card">
        <h4>Reward Milestones</h4>
        {rewardRows.length ? <DataTable
          rows={rewardRows as unknown as Record<string, unknown>[]}
          columns={["task", "threshold", "template_id", "amount"]}
          tableClassName="landsraad-reward-table"
          renderCell={renderRewardCell}
          actionClassName="landsraad-actions-cell"
          action={(row) => {
            const reward = row as unknown as LandsraadReward;
            return <div className="landsraad-row-actions"><PermissionGate action="landsraad:write"><button disabled={saving} onClick={() => void saveReward(reward)}>Save</button></PermissionGate><InlineActionResult result={result} resultKey={`reward:${rewardKey(reward)}`} format={false} /></div>;
          }}
        /> : <div className="empty">No current reward milestones found.</div>}
      </div>}

      {overview?.capabilities?.playerContributions && <div className="section-divider" />}
      {overview?.capabilities?.playerContributions && <div className="landsraad-contribution-card">
        <h4>Player Contribution</h4>
        <div className="landsraad-contribution-row">
          <label className="landsraad-contribution-player">Player<select value={contribution.player} onChange={(event) => setContribution((current) => ({ ...current, player: event.target.value, amount: "" }))}>
            {players.map((player) => <option key={playerActorId(player)} value={playerActorId(player)}>{playerLabel(player)}</option>)}
          </select></label>
          <label className="landsraad-contribution-task">Task<select value={contribution.task} onChange={(event) => setContribution((current) => ({ ...current, task: event.target.value, amount: "" }))}>
            {taskOptions.map((task) => <option key={task.task_id} value={task.task_id}>{task.display_name || task.house_name || `Task ${task.task_id}`}</option>)}
          </select></label>
          <label className="landsraad-contribution-amount">Contribution<input type="number" min="0" step="1" value={contribution.amount} onChange={(event) => setContribution((current) => ({ ...current, amount: event.target.value }))} /></label>
          <PermissionGate action="landsraad:write"><button disabled={saving || !contribution.amount.trim()} onClick={() => void saveContribution()}>Save</button></PermissionGate>
          <InlineActionResult result={result} resultKey="contribution" format={false} />
        </div>
      </div>}
    </div>
  </section>;
}

// A decree's id with its game picture beside it; "None" (no decree set) has no picture.
function DecreeValue({ name }: { name?: string | null }) {
  if (!name) return <>None</>;
  return <span className="landsraad-decree-value"><GamePicture wide src={decreePicture(name)} /><span>{name}</span></span>;
}

function PersistentSettingControl({ field, value, disabled, onChange }: { field: PersistentField; value: string; disabled: boolean; onChange: (value: string) => void }) {
  const inputId = `landsraad-modifier-${field.id}`;
  return <label className="landsraad-modifier-field" htmlFor={inputId}>
    <span>{field.label}{field.suffix ? <small>{field.suffix}</small> : null}</span>
    {field.type === "boolean"
      ? <select id={inputId} disabled={disabled} value={value || "True"} onChange={(event) => onChange(event.target.value)}>
          <option value="True">Enabled</option>
          <option value="False">Disabled</option>
        </select>
      : <input id={inputId} disabled={disabled} type="number" min={field.min} max={field.max} step={field.step || 1} value={value} onChange={(event) => onChange(event.target.value)} />}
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

async function waitForTask(task: Task) {
  let current = task;
  for (let i = 0; i < 3600 && !["succeeded", "failed", "cancelled"].includes(current.status); i += 1) {
    await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 1000));
    current = (await setupApi.task(current.id)).task;
  }
  return current;
}

function formatLandsraadTime(value: unknown) {
  const raw = String(value || "").trim();
  if (!raw) return "Unknown";
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?/);
  if (match && !/[zZ]|[+-]\d\d:?\d\d$/.test(raw)) {
    const [, year, month, day, hour, minute] = match;
    const date = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    }).format(date);
  }
  const isoLike = raw.includes("T") ? raw : raw.replace(" ", "T");
  const date = new Date(isoLike);
  if (Number.isNaN(date.getTime())) return raw;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}
