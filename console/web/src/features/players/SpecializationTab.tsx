import { useEffect, useRef, useState } from "react";
import { Award, KeyRound, Plus, RefreshCw, RotateCcw, Star, Trophy } from "lucide-react";
import { playersApi } from "../../api/players";
import { InlineActionResult } from "../../components/common/InlineActionResult";
import { specializationPicture } from "../../lib/gamePictures";
import { Box } from "./PlayerBoxes";
import { MenuButton, Meter } from "../../spatial";
import { resetSubmittedDraft } from "../../lib/formSubmission";

type SpecializationTrackRow = {
  trackType: string;
  xp: number;
  level: number;
  keystone: boolean;
  keystoneOwned: number;
  keystoneTotal: number;
};

type ConfirmAction = (message: string, options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean; details?: { label: string; value: string; tone?: "accent" | "success" | "danger" }[] }) => Promise<boolean>;

type ActionResult = { key: string; tone: "success" | "danger" | "neutral"; text: string; pending?: boolean };

const DEFAULT_XP_AMOUNT = "1000";
const KEYSTONE_RESULT_KEY = "specKeystones";

function trackResultKey(trackType: string) {
  return `spec_${trackType}`;
}

function pluralKeystones(count: number) {
  return count === 1 ? "keystone" : "keystones";
}

// Keystone mutations report how many rows they touched; a zero count means the action
// succeeded but changed nothing, which needs different wording from a real change.
function countFromResult(response: { result?: Record<string, unknown> } | undefined, field: string) {
  return Math.max(0, Math.floor(Number(response?.result?.[field] ?? 0) || 0));
}

type SpecializationTabProps = {
  dbPlayerId: string;
  playerName: string;
  isOnline: boolean;
  onError: (text: string) => void;
  confirmAction: ConfirmAction;
  onSkillBaselineChange?: (baseline: Record<string, number>) => void;
  onActionLog?: (actionType: string, target: string, amount: string, notes: string) => void;
};

// The last level of the game's own XP table.
const MAX_LEVEL = 100;

function friendlyInlineError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function SpecializationTab({
  dbPlayerId,
  playerName,
  isOnline,
  onError,
  confirmAction,
  onSkillBaselineChange,
  onActionLog
}: SpecializationTabProps) {
  const [rows, setRows] = useState<SpecializationTrackRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [xpAmounts, setXpAmounts] = useState<Record<string, string>>({});
  const [openTracks, setOpenTracks] = useState<string[]>([]);
  const addingXp = useRef(new Set<string>());
  const [actionResults, setActionResults] = useState<Record<string, ActionResult>>({});
  const resultTimers = useRef<Record<string, number>>({});
  const loadRequest = useRef(0);
  const activePlayerId = useRef(dbPlayerId);
  activePlayerId.current = dbPlayerId;

  useEffect(() => {
    clearResults();
    setXpAmounts({});
    void load();
  }, [dbPlayerId]);

  useEffect(() => () => clearResultTimers(), []);

  function clearResultTimers() {
    Object.values(resultTimers.current).forEach((timer) => window.clearTimeout(timer));
    resultTimers.current = {};
  }

  function clearResults() {
    clearResultTimers();
    setActionResults({});
  }

  function showResult(key: string, text: string, tone: "success" | "danger" | "neutral" = "success", pending = false) {
    setActionResults((current) => ({ ...current, [key]: { key, text, tone, pending } }));
    if (resultTimers.current[key]) window.clearTimeout(resultTimers.current[key]);
    delete resultTimers.current[key];
    if (pending) return;
    resultTimers.current[key] = window.setTimeout(() => {
      delete resultTimers.current[key];
      setActionResults((current) => {
        if (!current[key]) return current;
        const next = { ...current };
        delete next[key];
        return next;
      });
    }, 8000);
  }

  function isActivePlayer(playerId: string) {
    return activePlayerId.current === playerId;
  }

  async function load(playerId = dbPlayerId) {
    const request = ++loadRequest.current;
    if (!playerId) {
      setRows([]);
      setError("");
      setLoading(false);
      onSkillBaselineChange?.({});
      return;
    }
    setLoading(true);
    setError("");
    try {
      const response = await playersApi.specs(playerId);
      if (request !== loadRequest.current || !isActivePlayer(playerId)) return;
      setRows((response.rows || []).map((row) => ({
        trackType: String(row.track_type || row.trackType || ""),
        xp: Number(row.xp_amount ?? row.xp ?? 0),
        level: Math.max(0, Math.floor(Number(row.level ?? 0) || 0)),
        keystone: Boolean(row.keystone || row.has_keystone),
        keystoneOwned: Math.max(0, Math.floor(Number(row.keystone_count ?? 0) || 0)),
        keystoneTotal: Math.max(0, Math.floor(Number(row.keystone_total ?? 0) || 0))
      })).filter((row) => row.trackType));
      const learnedRows = Array.isArray(response.skillModules) ? response.skillModules as Record<string, unknown>[] : [];
      const baseline = Object.fromEntries(learnedRows.map((row) => {
        const moduleId = String(row.module_id || row.moduleId || row.id || "");
        const level = Number(row.level ?? row.rank ?? row.skill_points_spent ?? row.skillPointsSpent ?? 0);
        return [moduleId, Math.max(0, level)];
      }).filter(([moduleId, level]) => moduleId && Number(level) > 0));
      onSkillBaselineChange?.(baseline);
    } catch (err) {
      if (request !== loadRequest.current || !isActivePlayer(playerId)) return;
      setRows([]);
      setError(friendlyInlineError(err));
      onSkillBaselineChange?.({});
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  }

  async function addXp(trackType: string) {
    const playerId = dbPlayerId;
    const submitted = xpAmounts[trackType] ?? DEFAULT_XP_AMOUNT;
    const amount = Number(submitted) || 0;
    if (!amount) {
      showResult(trackResultKey(trackType), "Enter an XP amount first.", "danger");
      return;
    }
    if (isOnline) {
      showResult(trackResultKey(trackType), "The player must be offline for specialization changes.", "danger");
      return;
    }
    const key = JSON.stringify([playerId, trackType]);
    if (addingXp.current.has(key)) return;
    addingXp.current.add(key);
    onError("");
    showResult(trackResultKey(trackType), "Updating XP", "neutral", true);
    try {
      await playersApi.addSpecializationXp(playerId, { trackType, amount, confirmation: "ADD SPECIALIZATION XP" });
      onActionLog?.("Add Specialization XP", trackType, String(amount), "Succeeded");
      if (!isActivePlayer(playerId)) return;
      setXpAmounts((current) => ({
        ...current,
        [trackType]: resetSubmittedDraft(current[trackType] ?? DEFAULT_XP_AMOUNT, submitted, DEFAULT_XP_AMOUNT)
      }));
      showResult(trackResultKey(trackType), "XP updated. Relog required.", "success");
      await load(playerId);
    } catch (err) {
      const message = friendlyInlineError(err);
      onActionLog?.("Add Specialization XP", trackType, String(amount), `Failed: ${message}`);
      if (isActivePlayer(playerId)) showResult(trackResultKey(trackType), message, "danger");
    } finally {
      addingXp.current.delete(key);
    }
  }

  async function grantMax(trackType: string) {
    const playerId = dbPlayerId;
    if (isOnline) {
      showResult(trackResultKey(trackType), "The player must be offline for specialization changes.", "danger");
      return;
    }
    if (!(await confirmAction(`Grant max level for ${trackType} to ${playerName}? This is a high-impact action.`, {
      title: "Grant Max Specialization",
      confirmLabel: "Grant Max",
      danger: true,
      details: [{ label: "Track", value: trackType, tone: "accent" }, { label: "Player", value: playerName }]
    }))) return;
    if (!isActivePlayer(playerId)) return;
    onError("");
    showResult(trackResultKey(trackType), "Granting max level", "neutral", true);
    try {
      await playersApi.grantMaxSpecialization(playerId, { trackType, confirmation: "GRANT MAX SPECIALIZATION" });
      onActionLog?.("Grant Max Specialization", trackType, "1", "Succeeded");
      if (!isActivePlayer(playerId)) return;
      showResult(trackResultKey(trackType), "Max level granted. Relog required.", "success");
      await load(playerId);
    } catch (err) {
      const message = friendlyInlineError(err);
      onActionLog?.("Grant Max Specialization", trackType, "1", `Failed: ${message}`);
      if (isActivePlayer(playerId)) showResult(trackResultKey(trackType), message, "danger");
    }
  }

  async function resetTrack(trackType: string) {
    const playerId = dbPlayerId;
    if (isOnline) {
      showResult(trackResultKey(trackType), "The player must be offline for specialization changes.", "danger");
      return;
    }
    if (!(await confirmAction(`Reset ${trackType} specialization for ${playerName}?`, {
      title: "Reset Specialization",
      danger: true,
      details: [{ label: "Track", value: trackType, tone: "danger" }]
    }))) return;
    if (!isActivePlayer(playerId)) return;
    onError("");
    showResult(trackResultKey(trackType), "Resetting track", "neutral", true);
    try {
      await playersApi.resetSpecialization(playerId, { trackType, confirmation: "RESET SPECIALIZATION" });
      onActionLog?.("Reset Specialization", trackType, "1", "Succeeded");
      if (!isActivePlayer(playerId)) return;
      showResult(trackResultKey(trackType), "Track reset. Relog required.", "success");
      await load(playerId);
    } catch (err) {
      const message = friendlyInlineError(err);
      onActionLog?.("Reset Specialization", trackType, "1", `Failed: ${message}`);
      if (isActivePlayer(playerId)) showResult(trackResultKey(trackType), message, "danger");
    }
  }

  async function grantAllKeystones() {
    const playerId = dbPlayerId;
    if (isOnline) {
      showResult(KEYSTONE_RESULT_KEY, "The player must be offline for specialization changes.", "danger");
      return;
    }
    if (!(await confirmAction(`Grant all specialization keystones to ${playerName}? This is a high-impact action that affects all tracks.`, {
      title: "Grant All Keystones",
      confirmLabel: "Grant All",
      danger: true,
      details: [{ label: "Player", value: playerName, tone: "accent" }]
    }))) return;
    if (!isActivePlayer(playerId)) return;
    onError("");
    showResult(KEYSTONE_RESULT_KEY, "Granting keystones", "neutral", true);
    try {
      const response = await playersApi.grantAllSpecializationKeystones(playerId, "GRANT ALL KEYSTONES");
      const granted = countFromResult(response, "insertedRows");
      onActionLog?.("Grant All Keystones", playerName, String(granted), "Succeeded");
      if (!isActivePlayer(playerId)) return;
      showResult(
        KEYSTONE_RESULT_KEY,
        granted ? `${granted} ${pluralKeystones(granted)} granted. Relog required.` : "All keystones were already granted.",
        granted ? "success" : "neutral"
      );
      await load(playerId);
    } catch (err) {
      const message = friendlyInlineError(err);
      onActionLog?.("Grant All Keystones", playerName, "1", `Failed: ${message}`);
      if (isActivePlayer(playerId)) showResult(KEYSTONE_RESULT_KEY, message, "danger");
    }
  }

  async function resetAllKeystones() {
    const playerId = dbPlayerId;
    if (isOnline) {
      showResult(KEYSTONE_RESULT_KEY, "The player must be offline for specialization changes.", "danger");
      return;
    }
    if (!(await confirmAction(`Reset all specialization keystones for ${playerName}?`, {
      title: "Reset All Keystones",
      danger: true,
      details: [{ label: "Player", value: playerName, tone: "danger" }]
    }))) return;
    if (!isActivePlayer(playerId)) return;
    onError("");
    showResult(KEYSTONE_RESULT_KEY, "Resetting keystones", "neutral", true);
    try {
      const response = await playersApi.resetAllSpecializationKeystones(playerId, "RESET ALL KEYSTONES");
      const removed = countFromResult(response, "deletedRows");
      onActionLog?.("Reset All Keystones", playerName, String(removed), "Succeeded");
      if (!isActivePlayer(playerId)) return;
      showResult(
        KEYSTONE_RESULT_KEY,
        removed ? `${removed} ${pluralKeystones(removed)} reset. Relog required.` : "This player had no keystones to reset.",
        removed ? "success" : "neutral"
      );
      await load(playerId);
    } catch (err) {
      const message = friendlyInlineError(err);
      onActionLog?.("Reset All Keystones", playerName, "1", `Failed: ${message}`);
      if (isActivePlayer(playerId)) showResult(KEYSTONE_RESULT_KEY, message, "danger");
    }
  }

  // Keystone actions touch every track, so they block (and are blocked by) all rows.
  // A per-track action only locks its own row.
  const keystoneBusy = Boolean(actionResults[KEYSTONE_RESULT_KEY]?.pending);
  const anyBusy = Object.values(actionResults).some((result) => result.pending);
  const canAct = Boolean(dbPlayerId) && !isOnline;

  return <Box title="Specializations" icon={Trophy}>
    {isOnline && <p className="sp-note">The player must be offline for all specialization changes. A relog is required to see changes in-game.</p>}
    {error && <p className="sp-note bad" role="alert">{error}</p>}
    <InlineActionResult result={actionResults[KEYSTONE_RESULT_KEY] ?? null} resultKey={KEYSTONE_RESULT_KEY} />
    {!rows.length ? !error && <p className="muted">{loading ? <span className="loading-dots">Loading Specializations</span> : "No specialization tracks were found."}</p> : <div className="sp-pl-tracks">{rows.map((row) => {
      const resultKey = trackResultKey(row.trackType), rowBusy = keystoneBusy || Boolean(actionResults[resultKey]?.pending), picture = specializationPicture(row.trackType), locked = !canAct || rowBusy;
      return <div className="sp-pl-track" key={row.trackType} role="group" aria-label={row.trackType}>{picture ? <img src={picture} alt="" /> : <span className="sp-pl-asset-ic"><Trophy size={22} aria-hidden="true" /></span>}
        <div><div className="sp-flex between"><strong>{row.trackType}</strong><span className="sp-num muted"><span>{row.level}</span> / {MAX_LEVEL}</span></div><Meter value={row.level / MAX_LEVEL * 100} label={`${row.trackType} level`} />
          <small className="sp-pl-faint">{row.keystoneTotal > 0 ? `${row.keystoneOwned} of ${row.keystoneTotal} keystones` : row.keystone ? "All keystones" : "No keystones"} · <span>{row.xp.toLocaleString()}</span> XP</small></div>
        <MenuButton className="sm" text="Actions" label={`Actions for ${row.trackType}`} items={[
          { label: "Add XP…", icon: Plus, run: () => setOpenTracks((current) => current.includes(row.trackType) ? current.filter((track) => track !== row.trackType) : [...current, row.trackType]) }, { label: "Set to Maximum", icon: Star, disabled: locked, run: () => void grantMax(row.trackType) },
          { label: "Grant All Keystones", icon: Award, note: "Every track", disabled: !canAct || anyBusy, run: () => void grantAllKeystones() }, { label: "Reload", icon: RefreshCw, disabled: loading, run: () => void load() }, "-",
          { label: "Reset Track", icon: RotateCcw, danger: true, disabled: locked, run: () => void resetTrack(row.trackType) }, { label: "Reset All Keystones", icon: KeyRound, note: "Every track", danger: true, disabled: !canAct || anyBusy, run: () => void resetAllKeystones() }]} />
        {openTracks.includes(row.trackType) && <div className="sp-flex sp-pl-track-xp"><input className="sp-num" type="number" min="0" value={xpAmounts[row.trackType] ?? DEFAULT_XP_AMOUNT} onChange={(event) => setXpAmounts((current) => ({ ...current, [row.trackType]: event.target.value }))} disabled={locked} aria-label={`XP amount for ${row.trackType}`} />
          <button type="button" className="sp-btn sm" disabled={locked} aria-label={`Add XP to ${row.trackType}`} onClick={() => void addXp(row.trackType)}>Add XP</button></div>}
        <InlineActionResult result={actionResults[resultKey] ?? null} resultKey={resultKey} /></div>;
    })}</div>}
  </Box>;
}
