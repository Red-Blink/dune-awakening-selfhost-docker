import { finishedTask } from "../../lib/tasks";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowLeftRight, Calendar, ChevronRight, CircleCheck, Clock, Droplets, Gift, Globe, History, Hourglass, LogIn, LogOut, Mail, Megaphone, MessageCircle, MessageSquare, Power, RotateCw, Save, Settings, Trash2, TriangleAlert, type LucideIcon } from "lucide-react";
import { adminApi } from "../../api/admin";
import { liveMapApi } from "../../api/liveMap";
import { mapsApi } from "../../api/maps";
import { playersApi } from "../../api/players";
import { serverApi } from "../../api/server";
import type { RestartMessages, RestartQueueResponse } from "../../api/server";
import { BroadcastFlow, GiveFlow, type MapChatOption } from "./AdminTasks";
import { LoginMessageFlow, useLoginMessages } from "./PlayerLoginMessages";
import { RestartMessagesFlow } from "./RestartMessagesModal";
import { PlannedMessages, ScheduleFlow, useMapSchedules } from "./ScheduledMapMessages";
import { TaskHead, TaskIcon } from "./TaskFlow";
import { SettingSwitch } from "../../components/common/SettingSwitch";
import { itemPictureUrl } from "../players/researchRowPictures";
import { hasDefaultPage } from "../../skins/skinEngine";
import { useSkinConfig } from "../../skins/useSkinConfig";
import { LayoutWidget, LayoutZone } from "../../skins/LayoutZone";
import { setupApi, type Task } from "../../api/setup";
import { DataTable } from "../../components/common/DataTable";
import { TechnicalDetails } from "../../components/common/DisplayPrimitives";
import { adminTaskFailureDetail, friendlyInlineError, titleCaseWords } from "../players/playerAdminUtils";
import { cachedInstanceNames, resolveInstanceNames } from "../maps/instanceNames";
import { formatUiSentence, stripAnsi, titleCase, parseKeyValueText } from "../../lib/display";
import { Actions, Dialog, Empty, Expand, Facts, HoldButton, PageHead, PulseButton, Setting, openable, toast } from "../../spatial";
import "./spatial.css";
import type { CharacterTransferSettings, ScheduledMapMessage, IncomingCharacterTransferPolicy, MessageOfTheDaySettings, MessageOfTheDayStatus, PlayerAnnouncementSettings } from "../../api/admin";

type HomeTaskResult = { status: "running" | "succeeded" | "failed" | "stopped"; title: string; message?: string; details?: string };
type ConfirmAction = (message: string, options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }) => Promise<boolean>;
type TransferResult = { status: "idle" | "running" | "succeeded" | "failed"; title: string; details?: string };

type AdminToolsPanelProps = {
  onError: (text: string) => void;
  confirmAction: ConfirmAction;
};

const DEFAULT_PLAYER_JOIN_MESSAGE = "{playerName} has entered {mapName}, their trail fresh upon the sands.";
const DEFAULT_PLAYER_LEAVE_MESSAGE = "{playerName} has vanished from {mapName}, their tracks swallowed by the dunes.";

type TaskId = "give" | "broadcast" | "login" | "schedule" | "restart";
const TASKS: { id: TaskId; icon: LucideIcon; title: string; text: string }[] = [
  { id: "give", icon: Gift, title: "Give Items", text: "Send items to one player, a few or everyone online." },
  { id: "broadcast", icon: Megaphone, title: "Broadcast", text: "Show a banner in the game right now." },
  { id: "login", icon: Mail, title: "Login Message", text: "Leave a private note that waits for the next login." },
  { id: "schedule", icon: Calendar, title: "Scheduled Message", text: "Repeat a map message every day or week." },
  { id: "restart", icon: RotateCw, title: "Restart Messages", text: "Choose the words players read before a restart." }
];
// Real items for the picture row of the first card.
const SHOWCASE = ["MelangeSpice", "ChoamSda2", "FuelCanister", "SteelBar", "Stillsuit_Choam_01_Top"];

type AutoId = "motd" | "join" | "daily" | "queue" | "transfer" | "ipChange" | "shutdown";
type Automation = { id: AutoId; icon: LucideIcon; name: string; summary: string; state?: "warn" | "bad"; toggle?: { checked: boolean; disabled: boolean; note?: string; onChange: (next: boolean) => unknown }; body: ReactNode };

export function AdminToolsPanel({ onError, confirmAction }: AdminToolsPanelProps) {
  const [skin, layoutEditMode] = useSkinConfig();
  // The design itself; an own skin arranges the same cards as widgets.
  const plain = hasDefaultPage(skin, "Admin Tools") && !layoutEditMode;
  const [task, setTask] = useState<{ id: TaskId; origin: HTMLElement | null; schedule?: ScheduledMapMessage } | null>(null);
  const [openAuto, setOpenAuto] = useState<{ id: AutoId; origin: HTMLElement } | null>(null);
  const [showFinished, setShowFinished] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const login = useLoginMessages();
  const schedules = useMapSchedules();
  const [players, setPlayers] = useState<Record<string, unknown>[]>([]);
  const [restartSchedule, setRestartSchedule] = useState<{ stdout?: string; stderr?: string; exitCode?: number } | null>(null);
  const [scheduleLoading, setScheduleLoading] = useState(true);
  const [restartEnabled, setRestartEnabled] = useState(false);
  const [restartTime, setRestartTime] = useState("05:00");
  const [restartNotifyMinutes, setRestartNotifyMinutes] = useState("15");
  const [scheduleResult, setScheduleResult] = useState<HomeTaskResult | null>(null);
  const [restartQueue, setRestartQueue] = useState<RestartQueueResponse | null>(null);
  const [deferredRestartPending, setDeferredRestartPending] = useState<{ pending: boolean; since?: string; label?: string }>({ pending: false });
  const [queueLoading, setQueueLoading] = useState(true);
  const [queueCountdownMinutes, setQueueCountdownMinutes] = useState("30");
  const [queueCheckpoints, setQueueCheckpoints] = useState("15, 10, 5, 1");
  const [queueResult, setQueueResult] = useState<HomeTaskResult | null>(null);
  const [queueNow, setQueueNow] = useState(() => Date.now());
  const [ipChangeRestart, setIpChangeRestart] = useState<{ stdout?: string; stderr?: string; exitCode?: number } | null>(null);
  const [ipChangeLoading, setIpChangeLoading] = useState(true);
  const [ipChangeEnabled, setIpChangeEnabled] = useState(false);
  const [ipChangeIntervalMinutes, setIpChangeIntervalMinutes] = useState("5");
  const [ipChangeNotifyMinutes, setIpChangeNotifyMinutes] = useState("1");
  const [ipChangeResult, setIpChangeResult] = useState<HomeTaskResult | null>(null);
  const [shutdownProtection, setShutdownProtection] = useState<{ stdout?: string; stderr?: string; exitCode?: number } | null>(null);
  const [shutdownProtectionLoading, setShutdownProtectionLoading] = useState(true);
  const [shutdownProtectionEnabled, setShutdownProtectionEnabled] = useState(false);
  const [shutdownProtectionResult, setShutdownProtectionResult] = useState<HomeTaskResult | null>(null);
  const [transferLoading, setTransferLoading] = useState(true);
  const [transferSettings, setTransferSettings] = useState<CharacterTransferSettings | null>(null);
  const [transferOriginal, setTransferOriginal] = useState<CharacterTransferSettings | null>(null);
  const [transferDefaults, setTransferDefaults] = useState<CharacterTransferSettings | null>(null);
  const [transferPolicies, setTransferPolicies] = useState<IncomingCharacterTransferPolicy[]>([]);
  const [transferResult, setTransferResult] = useState<TransferResult | null>(null);
  const [transferNeedsApply, setTransferNeedsApply] = useState(false);
  const [messageOfTheDay, setMessageOfTheDay] = useState<MessageOfTheDaySettings>({ enabled: false, title: "", message: "", deliveryMode: "login" });
  const [messageOfTheDayOriginal, setMessageOfTheDayOriginal] = useState<MessageOfTheDaySettings>({ enabled: false, title: "", message: "", deliveryMode: "login" });
  const [messageOfTheDayStatus, setMessageOfTheDayStatus] = useState<MessageOfTheDayStatus>({ lastAttemptAt: "", lastSent: 0, lastFailed: 0, lastError: "", lastScanAt: "", lastScanError: "" });
  const [messageOfTheDayReady, setMessageOfTheDayReady] = useState(false);
  const [messageOfTheDaySaving, setMessageOfTheDaySaving] = useState(false);
  const messageOfTheDaySaveInFlight = useRef(false);
  const [playerAnnouncements, setPlayerAnnouncements] = useState<PlayerAnnouncementSettings>({ joinEnabled: false, joinMessage: DEFAULT_PLAYER_JOIN_MESSAGE, leaveEnabled: false, leaveMessage: DEFAULT_PLAYER_LEAVE_MESSAGE });
  const [playerAnnouncementsOriginal, setPlayerAnnouncementsOriginal] = useState<PlayerAnnouncementSettings>({ joinEnabled: false, joinMessage: DEFAULT_PLAYER_JOIN_MESSAGE, leaveEnabled: false, leaveMessage: DEFAULT_PLAYER_LEAVE_MESSAGE });
  const [playerAnnouncementsSaving, setPlayerAnnouncementsSaving] = useState(false);
  const playerAnnouncementsSaveInFlight = useRef(false);
  const [mapChatOptions, setMapChatOptions] = useState<MapChatOption[]>(defaultMapChatOptions());
  const [history, setHistory] = useState("");
  const scheduleSaving = scheduleResult?.status === "running";
  const restartScheduleValues = parseKeyValueText(restartSchedule?.stdout || "");
  const scheduleTimerValue = restartScheduleValues.systemd_timer || "";
  const scheduleTimerLabel = scheduleTimerValue ? formatTimerStatus(scheduleTimerValue) : "Not Installed";
  const scheduleTimerActive = /^active$/i.test(scheduleTimerValue);
  const scheduleActive = restartEnabled && scheduleTimerActive;
  const scheduleLoaded = Boolean(restartSchedule);
  const scheduleDisplayActive = scheduleSaving ? restartEnabled : scheduleActive;
  const scheduleStatusLabel = !scheduleLoaded && !scheduleSaving ? "Checking" : scheduleDisplayActive ? "Enabled" : "Disabled";
  const scheduleDisplayTimerLabel = !scheduleLoaded && !scheduleSaving ? "Checking" : scheduleSaving ? restartEnabled ? "Activating" : "Deactivating" : restartEnabled ? scheduleTimerLabel : "Inactive";
  const queueSettings = restartQueue?.settings || null;
  const queueEntries = restartQueue?.state.entries || [];
  const queueEnabled = Boolean(queueSettings?.enabled);
  const queueSaving = queueResult?.status === "running";
  const queuePlayersSupported = restartQueue?.playersOnlineSupported ?? false;
  const queuePlayersOnline = restartQueue?.playersOnline ?? null;
  const queuePlayersLabel = queuePlayersSupported ? `${Math.max(0, Math.round(queuePlayersOnline ?? 0))} Online` : "Unavailable";
  const queueLoaded = Boolean(restartQueue);
  const queueStatusLabel = !queueLoaded && queueLoading ? "Checking" : queueEnabled ? "Idle · Monitoring" : "Disabled";
  const ipChangeValues = parseKeyValueText(ipChangeRestart?.stdout || "");
  const ipChangeTimerValue = ipChangeValues.systemd_timer || "";
  const ipChangeTimerLabel = ipChangeTimerValue ? formatTimerStatus(ipChangeTimerValue) : "Not Installed";
  const ipChangeTimerActive = /^active$/i.test(ipChangeTimerValue);
  const ipChangeSaving = ipChangeResult?.status === "running";
  const ipChangeLoaded = Boolean(ipChangeRestart);
  const ipChangeDisplayActive = ipChangeSaving ? ipChangeEnabled : ipChangeEnabled && ipChangeTimerActive;
  const ipChangeStatusLabel = !ipChangeLoaded && !ipChangeSaving ? "Checking" : ipChangeDisplayActive ? "Enabled" : "Disabled";
  const ipChangeDisplayTimerLabel = !ipChangeLoaded && !ipChangeSaving ? "Checking" : ipChangeSaving ? ipChangeEnabled ? "Activating" : "Deactivating" : ipChangeEnabled ? ipChangeTimerLabel : "Inactive";
  const shutdownProtectionValues = parseKeyValueText(shutdownProtection?.stdout || "");
  const shutdownProtectionServiceValue = shutdownProtectionValues.systemd_service || "";
  const shutdownProtectionEnabledValue = shutdownProtectionValues.systemd_enabled || "";
  const shutdownProtectionSaving = shutdownProtectionResult?.status === "running";
  const shutdownProtectionLoaded = Boolean(shutdownProtection);
  const shutdownProtectionServiceActive = /^active$/i.test(shutdownProtectionServiceValue);
  const shutdownProtectionSystemdEnabled = /^enabled$/i.test(shutdownProtectionEnabledValue);
  const shutdownProtectionDisplayActive = shutdownProtectionSaving ? shutdownProtectionEnabled : shutdownProtectionEnabled && shutdownProtectionServiceActive && shutdownProtectionSystemdEnabled;
  const shutdownProtectionStatusLabel = !shutdownProtectionLoaded && !shutdownProtectionSaving ? "Checking" : shutdownProtectionDisplayActive ? "Enabled" : "Disabled";
  const shutdownProtectionServiceLabel = !shutdownProtectionLoaded && !shutdownProtectionSaving ? "Checking" : shutdownProtectionSaving ? shutdownProtectionEnabled ? "Activating" : "Deactivating" : shutdownProtectionServiceValue ? formatTimerStatus(shutdownProtectionServiceValue) : "Not Installed";
  const shutdownProtectionInstalled = Boolean(shutdownProtectionServiceValue && !/^not installed$/i.test(shutdownProtectionServiceValue));
  const transferDirty = Boolean(transferSettings && transferOriginal && !sameTransferSettings(transferSettings, transferOriginal));
  const transferSaving = transferResult?.status === "running";
  const messageOfTheDayDirty = !sameMessageOfTheDay(messageOfTheDay, messageOfTheDayOriginal);
  const playerAnnouncementsDirty = !samePlayerAnnouncements(playerAnnouncements, playerAnnouncementsOriginal);
  async function run(action: () => Promise<unknown>) {
    onError("");
    try { await action(); } catch (error) { onError(error instanceof Error ? error.message : String(error)); }
  }

  // Every action ends in one message in the corner; the reason of a failure stays readable there.
  function showResult(text: string, tone: "success" | "danger" | "info" = "success") { toast(text, { tone }); }

  async function runAdminAction(action: () => Promise<unknown>, successText: string) {
    try {
      await action();
      showResult(successText);
      return true;
    } catch (error) {
      showResult(friendlyInlineError(error), "danger");
      return false;
    }
  }

  async function loadHistory() {
    setHistory((await adminApi.history()).stdout || "");
  }

  async function clearHistory() {
    await adminApi.clearHistory("admin-tools");
    setHistory("");
  }

  async function runInlineTask(taskFactory: () => Promise<{ task: Task }>) {
    const response = await taskFactory();
    const final = await finishedTask(response.task);
    if (final.status !== "succeeded") {
      await loadHistory().catch(() => undefined);
      throw new Error(adminTaskFailureDetail(final) || final.errorMessage || final.progressMessage || "Admin action failed.");
    }
    await loadHistory();
    return final;
  }

  async function loadRestartSchedule() {
    setScheduleLoading(true);
    try {
      const result = await serverApi.restartSchedule();
      setRestartSchedule(result);
      const values = parseKeyValueText(result.stdout || "");
      const timerActive = /^active$/i.test(values.systemd_timer || "");
      setRestartEnabled(/^true$/i.test(values.scheduled_restart_enabled || "") && timerActive);
      if (values.restart_time && values.restart_time !== "unset") setRestartTime(toHourMinuteTime(values.restart_time));
      const notifyMatch = String(values.notify_players_before || "").match(/\d+/);
      if (notifyMatch) setRestartNotifyMinutes(notifyMatch[0]);
    } finally {
      setScheduleLoading(false);
    }
  }

  async function saveSchedule(nextEnabled = restartEnabled) {
    const sanitizedTime = toHourMinuteTime(restartTime);
    const notifyMinutes = Number(restartNotifyMinutes);
    if (nextEnabled && !isValidHourMinuteTime(sanitizedTime)) {
      setScheduleResult({ status: "failed", title: "Schedule Save Failed", message: "Restart time must be a valid 24-hour time, for example 05:00 or 23:30." });
      return;
    }
    if (nextEnabled && (!Number.isInteger(notifyMinutes) || notifyMinutes < 1 || notifyMinutes > 1440)) {
      setScheduleResult({ status: "failed", title: "Schedule Save Failed", message: "Notification time must be between 1 and 1440 minutes." });
      return;
    }
    setRestartTime(sanitizedTime);
    setRestartNotifyMinutes(String(Number.isInteger(notifyMinutes) ? notifyMinutes : 15));
    setScheduleResult({ status: "running", title: "Saving Schedule" });
    const requestedEnabled = nextEnabled;
    setRestartEnabled(requestedEnabled);
    onError("");
    try {
      const final = await finishedTask((await serverApi.saveRestartSchedule({ enabled: requestedEnabled, time: sanitizedTime, notifyMinutes })).task);
      const details = taskTechnicalDetails(final);
      const nextSchedule = await serverApi.restartSchedule();
      setRestartSchedule(nextSchedule);
      const nextValues = parseKeyValueText(nextSchedule.stdout || "");
      const timerActive = /^active$/i.test(nextValues.systemd_timer || "");
      const timerInactive = /^inactive$/i.test(nextValues.systemd_timer || "");
      if (requestedEnabled && !timerActive) setRestartEnabled(false);
      if (!requestedEnabled && timerInactive) setRestartEnabled(false);
      const notifyMatch = String(nextValues.notify_players_before || "").match(/\d+/);
      if (notifyMatch) setRestartNotifyMinutes(notifyMatch[0]);
      setScheduleResult(final.status === "succeeded" && (!requestedEnabled ? timerInactive : timerActive)
        ? { status: "succeeded", title: "Schedule Saved Successfully", details }
        : { status: "failed", title: requestedEnabled ? "Timer Install Failed" : "Schedule Save Failed", details: details || nextSchedule.stdout || nextSchedule.stderr || "" });
    } catch (error) {
      setRestartEnabled(!requestedEnabled);
      setScheduleResult({ status: "failed", title: "Schedule Save Failed", details: error instanceof Error ? error.message : String(error) });
    }
  }

  async function loadDeferredRestartPending() {
    try {
      setDeferredRestartPending(await mapsApi.deferredRestartPending());
    } catch {
      // Leave the previous state -- a transient fetch failure shouldn't flip
      // a real pending indicator off.
    }
  }

  async function loadRestartQueue(options: { showLoading?: boolean; syncControls?: boolean } = {}) {
    const showLoading = options.showLoading ?? true;
    const syncControls = options.syncControls ?? true;
    if (showLoading) setQueueLoading(true);
    try {
      const result = await serverApi.restartQueue();
      setRestartQueue(result);
      if (syncControls) {
        setQueueCountdownMinutes(String(Math.round(result.settings.defaultCountdownMinutes)));
        setQueueCheckpoints(result.settings.broadcastCheckpoints.join(", "));
      }
    } finally {
      if (showLoading) setQueueLoading(false);
    }
  }

  async function saveRestartQueue(nextEnabled = queueEnabled) {
    const countdown = Number(queueCountdownMinutes);
    if (!Number.isInteger(countdown) || countdown < 1 || countdown > 1440) {
      setQueueResult({ status: "failed", title: "Default countdown must be 1 to 1440 minutes", message: "Default countdown must be between 1 and 1440 minutes." });
      return;
    }
    // A checkpoint later than the countdown itself would never fire -- the
    // remaining time never counts back up to reach it -- so block the save
    // rather than silently accepting a warning that can't happen.
    const overLimitCheckpoint = parseCheckpointMinutes(queueCheckpoints).find((minutes) => minutes > countdown);
    if (overLimitCheckpoint !== undefined) {
      setQueueResult({ status: "failed", title: "Broadcast checkpoints must not exceed the default countdown", message: `${overLimitCheckpoint} min is later than the ${countdown}-minute default countdown, so that warning could never fire. Lower the checkpoint or raise the countdown.` });
      return;
    }
    setQueueCountdownMinutes(String(countdown));
    setQueueResult({ status: "running", title: "Saving Restart Queue" });
    onError("");
    try {
      const response = await serverApi.saveRestartQueue({ enabled: nextEnabled, defaultCountdownMinutes: countdown, broadcastCheckpoints: queueCheckpoints });
      setRestartQueue((current) => current ? { ...current, settings: response.settings, defaults: response.defaults, state: response.state } : current);
      setQueueCountdownMinutes(String(Math.round(response.settings.defaultCountdownMinutes)));
      setQueueCheckpoints(response.settings.broadcastCheckpoints.join(", "));
      await loadRestartQueue({ showLoading: false, syncControls: false });
      setQueueResult({ status: "succeeded", title: nextEnabled ? "Restart Queue Enabled" : "Restart Queue Saved" });
    } catch (error) {
      setQueueResult({ status: "failed", title: "Restart Queue Save Failed", details: error instanceof Error ? error.message : String(error) });
    }
  }

  // Sends only `messages`/`broadcastDurationSec` -- the backend merges this
  // onto the currently persisted settings, so the countdown/checkpoint fields
  // above are untouched.
  async function saveRestartMessages(next: { messages: RestartMessages; broadcastDurationSec: number }) {
    const response = await serverApi.saveRestartQueue({ messages: next.messages, broadcastDurationSec: next.broadcastDurationSec });
    setRestartQueue((current) => current ? { ...current, settings: response.settings, defaults: response.defaults, state: response.state } : current);
  }

  async function cancelQueueEntry(id: string) {
    onError("");
    try {
      const response = await serverApi.cancelRestartQueue({ id });
      setRestartQueue((current) => current ? { ...current, state: response.state } : current);
      await loadRestartQueue({ showLoading: false, syncControls: false });
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  async function restartQueueEntryNow(id: string) {
    onError("");
    try {
      const response = await serverApi.restartQueueRestartNow({ id });
      setRestartQueue((current) => current ? { ...current, state: response.state } : current);
      await loadRestartQueue({ showLoading: false, syncControls: false });
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  async function loadIpChangeRestart(options: { showLoading?: boolean; syncControls?: boolean } = {}) {
    const showLoading = options.showLoading ?? true;
    const syncControls = options.syncControls ?? true;
    if (showLoading) setIpChangeLoading(true);
    try {
      const result = await serverApi.ipChangeRestart();
      setIpChangeRestart(result);
      const values = parseKeyValueText(result.stdout || "");
      const timerActive = /^active$/i.test(values.systemd_timer || "");
      setIpChangeEnabled(/^true$/i.test(values.public_ip_change_restart_enabled || "") && timerActive);
      if (syncControls) {
        const intervalMatch = String(values.check_interval || "").match(/\d+/);
        if (intervalMatch) setIpChangeIntervalMinutes(intervalMatch[0]);
        const notifyMatch = String(values.in_game_notice || "").match(/\d+/);
        if (notifyMatch) setIpChangeNotifyMinutes(notifyMatch[0]);
      }
    } finally {
      if (showLoading) setIpChangeLoading(false);
    }
  }

  async function saveIpChangeRestart(nextEnabled = ipChangeEnabled) {
    const intervalMinutes = Number(ipChangeIntervalMinutes);
    const notifyMinutes = Number(ipChangeNotifyMinutes);
    if (nextEnabled && (!Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 1440)) {
      setIpChangeResult({ status: "failed", title: "IP Monitor Save Failed", message: "Check interval must be between 1 and 1440 minutes." });
      return;
    }
    if (nextEnabled && (!Number.isInteger(notifyMinutes) || notifyMinutes < 0 || notifyMinutes > 60)) {
      setIpChangeResult({ status: "failed", title: "IP Monitor Save Failed", message: "In-game notice must be between 0 and 60 minutes." });
      return;
    }
    setIpChangeIntervalMinutes(String(Number.isInteger(intervalMinutes) ? intervalMinutes : 5));
    setIpChangeNotifyMinutes(String(Number.isInteger(notifyMinutes) ? notifyMinutes : 1));
    setIpChangeResult({ status: "running", title: "Saving IP Monitor" });
    const requestedEnabled = nextEnabled;
    setIpChangeEnabled(requestedEnabled);
    onError("");
    try {
      const final = await finishedTask((await serverApi.saveIpChangeRestart({ enabled: requestedEnabled, intervalMinutes, notifyMinutes })).task);
      const details = taskTechnicalDetails(final);
      const nextStatus = await serverApi.ipChangeRestart();
      setIpChangeRestart(nextStatus);
      const nextValues = parseKeyValueText(nextStatus.stdout || "");
      const timerActive = /^active$/i.test(nextValues.systemd_timer || "");
      const timerInactive = /^inactive$|^not installed$/i.test(nextValues.systemd_timer || "");
      if (requestedEnabled && !timerActive) setIpChangeEnabled(false);
      if (!requestedEnabled && timerInactive) setIpChangeEnabled(false);
      const intervalMatch = String(nextValues.check_interval || "").match(/\d+/);
      if (intervalMatch) setIpChangeIntervalMinutes(intervalMatch[0]);
      const notifyMatch = String(nextValues.in_game_notice || "").match(/\d+/);
      if (notifyMatch) setIpChangeNotifyMinutes(notifyMatch[0]);
      setIpChangeResult(final.status === "succeeded" && (!requestedEnabled ? timerInactive : timerActive)
        ? { status: "succeeded", title: "IP Monitor Saved Successfully", details }
        : { status: "failed", title: requestedEnabled ? "IP Monitor Timer Failed" : "IP Monitor Save Failed", details: details || nextStatus.stdout || nextStatus.stderr || "" });
    } catch (error) {
      setIpChangeEnabled(!requestedEnabled);
      setIpChangeResult({ status: "failed", title: "IP Monitor Save Failed", details: error instanceof Error ? error.message : String(error) });
    }
  }

  async function checkIpChangeNow() {
    setIpChangeResult({ status: "running", title: "Checking Public IP" });
    onError("");
    try {
      const final = await finishedTask((await serverApi.checkIpChangeRestartNow()).task);
      const nextStatus = await serverApi.ipChangeRestart();
      setIpChangeRestart(nextStatus);
      setIpChangeResult(final.status === "succeeded"
        ? { status: "succeeded", title: "Public IP Check Complete", details: taskTechnicalDetails(final) }
        : { status: "failed", title: "Public IP Check Failed", details: taskTechnicalDetails(final) || final.errorMessage || "" });
    } catch (error) {
      setIpChangeResult({ status: "failed", title: "Public IP Check Failed", details: error instanceof Error ? error.message : String(error) });
    }
  }

  async function loadShutdownProtection() {
    setShutdownProtectionLoading(true);
    try {
      const result = await serverApi.shutdownProtection();
      setShutdownProtection(result);
      const values = parseKeyValueText(result.stdout || "");
      const active = /^active$/i.test(values.systemd_service || "");
      const enabled = /^enabled$/i.test(values.systemd_enabled || "");
      setShutdownProtectionEnabled(/^true$/i.test(values.shutdown_protection_enabled || "") && active && enabled);
    } finally {
      setShutdownProtectionLoading(false);
    }
  }

  async function saveShutdownProtection(nextEnabled = shutdownProtectionEnabled) {
    setShutdownProtectionResult({ status: "running", title: "Saving Shutdown Protection" });
    const requestedEnabled = nextEnabled;
    setShutdownProtectionEnabled(requestedEnabled);
    onError("");
    try {
      const final = await finishedTask((await serverApi.saveShutdownProtection({ enabled: requestedEnabled })).task);
      const details = taskTechnicalDetails(final);
      const nextStatus = await serverApi.shutdownProtection();
      setShutdownProtection(nextStatus);
      const nextValues = parseKeyValueText(nextStatus.stdout || "");
      const active = /^active$/i.test(nextValues.systemd_service || "");
      const enabled = /^enabled$/i.test(nextValues.systemd_enabled || "");
      const inactive = /^inactive$|^not installed$/i.test(nextValues.systemd_service || "");
      if (requestedEnabled && (!active || !enabled)) setShutdownProtectionEnabled(false);
      if (!requestedEnabled && inactive) setShutdownProtectionEnabled(false);
      setShutdownProtectionResult(final.status === "succeeded" && (!requestedEnabled ? inactive || !enabled : active && enabled)
        ? { status: "succeeded", title: "Shutdown Protection Saved", details }
        : { status: "failed", title: requestedEnabled ? "Shutdown Protection Install Failed" : "Shutdown Protection Save Failed", details: details || nextStatus.stdout || nextStatus.stderr || "" });
    } catch (error) {
      setShutdownProtectionEnabled(!requestedEnabled);
      setShutdownProtectionResult({ status: "failed", title: "Shutdown Protection Save Failed", details: error instanceof Error ? error.message : String(error) });
    }
  }

  async function removeShutdownProtection() {
    setShutdownProtectionResult({ status: "running", title: "Removing Shutdown Protection" });
    onError("");
    try {
      const final = await finishedTask((await serverApi.removeShutdownProtection()).task);
      const details = taskTechnicalDetails(final);
      const nextStatus = await serverApi.shutdownProtection();
      setShutdownProtection(nextStatus);
      setShutdownProtectionEnabled(false);
      setShutdownProtectionResult(final.status === "succeeded"
        ? { status: "succeeded", title: "Shutdown Protection Removed", details }
        : { status: "failed", title: "Shutdown Protection Remove Failed", details: details || nextStatus.stdout || nextStatus.stderr || "" });
    } catch (error) {
      setShutdownProtectionResult({ status: "failed", title: "Shutdown Protection Remove Failed", details: error instanceof Error ? error.message : String(error) });
    }
  }

  async function loadTransferSettings() {
    setTransferLoading(true);
    try {
      const result = await adminApi.characterTransferSettings();
      setTransferSettings(result.settings);
      setTransferOriginal(result.settings);
      setTransferDefaults(result.defaults);
      setTransferPolicies(result.policies);
      setTransferNeedsApply(result.applied !== true);
    } finally {
      setTransferLoading(false);
    }
  }

  async function loadMessageOfTheDay() {
    const result = await adminApi.messageOfTheDay();
    setMessageOfTheDay(result.settings);
    setMessageOfTheDayOriginal(result.settings);
    setMessageOfTheDayStatus(result.status);
    setMessageOfTheDayReady(true);
  }

  async function loadPlayerAnnouncements() {
    const result = await adminApi.playerAnnouncements();
    setPlayerAnnouncements(result.settings);
    setPlayerAnnouncementsOriginal(result.settings);
  }

  function updateTransferSetting<K extends keyof CharacterTransferSettings>(key: K, value: CharacterTransferSettings[K]) {
    setTransferSettings((current) => current ? { ...current, [key]: value } : current);
  }

  async function saveTransferSettings() {
    if (!transferSettings) return;
    setTransferResult({ status: "running", title: "Saving Character Transfer Settings" });
    onError("");
    try {
      const response = await adminApi.saveCharacterTransferSettings(transferSettings);
      setTransferSettings(response.settings);
      setTransferOriginal(response.settings);
      setTransferNeedsApply(false);
      setTransferResult({ status: "succeeded", title: "Character Transfer Settings Applied" });
    } catch (error) {
      setTransferNeedsApply(true);
      setTransferResult({ status: "failed", title: "Character Transfer Save Failed", details: error instanceof Error ? error.message : String(error) });
    }
  }

  async function restoreTransferDefaults() {
    if (!(await confirmAction("Restore official character transfer defaults and apply them immediately? No services will be restarted.", { title: "Restore Character Transfer Defaults", confirmLabel: "Restore Defaults" }))) return;
    setTransferSettings(transferDefaults);
    setTransferResult({ status: "running", title: "Restoring Character Transfer Defaults" });
    onError("");
    try {
      const response = await adminApi.restoreCharacterTransferSettings();
      setTransferSettings(response.settings);
      setTransferOriginal(response.settings);
      setTransferNeedsApply(false);
      setTransferResult({ status: "succeeded", title: "Character Transfer Defaults Applied" });
    } catch (error) {
      setTransferNeedsApply(true);
      setTransferResult({ status: "failed", title: "Character Transfer Restore Failed", details: error instanceof Error ? error.message : String(error) });
    }
  }

  useEffect(() => {
    playersApi.listAll().then((result) => setPlayers(result.rows || [])).catch(() => undefined);
    loadMapChatOptions().catch(() => undefined);
    loadMessageOfTheDay().catch(() => undefined);
    loadPlayerAnnouncements().catch(() => undefined);
    loadHistory().catch(() => undefined);
    loadRestartSchedule().catch((error) => onError(error instanceof Error ? error.message : String(error)));
    loadRestartQueue().catch((error) => onError(error instanceof Error ? error.message : String(error)));
    loadDeferredRestartPending().catch(() => undefined);
    loadIpChangeRestart().catch((error) => onError(error instanceof Error ? error.message : String(error)));
    loadShutdownProtection().catch((error) => onError(error instanceof Error ? error.message : String(error)));
    loadTransferSettings().catch((error) => onError(error instanceof Error ? error.message : String(error)));
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.hidden || ipChangeResult?.status === "running") return;
      loadIpChangeRestart({ showLoading: false, syncControls: false }).catch(() => undefined);
    }, 30000);
    return () => window.clearInterval(id);
  }, [ipChangeResult?.status]);

  useResultToast(scheduleResult);
  useResultToast(queueResult);
  useResultToast(ipChangeResult);
  useResultToast(shutdownProtectionResult);
  useResultToast(transferResult);

  useEffect(() => {
    if (!scheduleResult || scheduleResult.status === "running") return;
    const id = window.setTimeout(() => setScheduleResult(null), 10400);
    return () => window.clearTimeout(id);
  }, [scheduleResult?.status, scheduleResult?.title]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.hidden || queueResult?.status === "running") return;
      loadRestartQueue({ showLoading: false, syncControls: false }).catch(() => undefined);
      loadDeferredRestartPending().catch(() => undefined);
    }, 10000);
    return () => window.clearInterval(id);
  }, [queueResult?.status]);

  useEffect(() => {
    if (!queueEntries.length) return undefined;
    setQueueNow(Date.now());
    const id = window.setInterval(() => setQueueNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [queueEntries.length]);

  useEffect(() => {
    if (!queueResult || queueResult.status === "running") return;
    const id = window.setTimeout(() => setQueueResult(null), 10400);
    return () => window.clearTimeout(id);
  }, [queueResult?.status, queueResult?.title]);

  useEffect(() => {
    if (!ipChangeResult || ipChangeResult.status === "running") return;
    const id = window.setTimeout(() => setIpChangeResult(null), 10400);
    return () => window.clearTimeout(id);
  }, [ipChangeResult?.status, ipChangeResult?.title]);

  useEffect(() => {
    if (!shutdownProtectionResult || shutdownProtectionResult.status === "running") return;
    const id = window.setTimeout(() => setShutdownProtectionResult(null), 10400);
    return () => window.clearTimeout(id);
  }, [shutdownProtectionResult?.status, shutdownProtectionResult?.title]);

  useEffect(() => {
    if (!transferResult || transferResult.status === "running") return;
    const id = window.setTimeout(() => setTransferResult(null), 10400);
    return () => window.clearTimeout(id);
  }, [transferResult?.status, transferResult?.title]);

  async function hydrateOnlinePlayers() {
    const response = await playersApi.online();
    const targets = (response.rows || []).map((player) => String(player.action_player_id || player.funcom_id || player.fls_id || "")).filter(Boolean);
    if (!targets.length) {
      showResult("No players are currently online.", "info");
      return;
    }
    // The count is read now, so the admin sees who is affected before anything happens.
    if (!(await confirmAction(`Hydrate all ${targets.length} online player${targets.length === 1 ? "" : "s"}?`))) return;
    await runAdminAction(async () => {
      const results = await Promise.allSettled(targets.map((target) => playersApi.giveItems(target, [{ itemId: "WaterPack_Consumable", quantity: 10, durability: 1 }], { historyScope: "admin-tools", historyFriendly: "Hydrate All" })));
      const failed = results.filter((result) => result.status === "rejected" || (result.status === "fulfilled" && result.value.ok === false)).length;
      await loadHistory();
      if (failed) throw new Error(`Hydration completed with ${failed} failed player${failed === 1 ? "" : "s"}.`);
    }, `Hydrated ${targets.length} online player${targets.length === 1 ? "" : "s"} successfully.`);
  }

  async function kickAllPlayers() {
    const response = await playersApi.online();
    const onlineCount = (response.rows || []).filter((player) => String(player.action_player_id || player.funcom_id || player.fls_id || "")).length;
    if (!onlineCount) {
      showResult("No players are currently online.", "info");
      return;
    }
    if (!(await confirmAction(`Kick ${onlineCount} online player${onlineCount === 1 ? "" : "s"}?`, { title: "Kick All", confirmLabel: "Hold to Kick All", danger: true }))) return;
    await runAdminAction(() => runInlineTask(() => adminApi.kickAllOnline("KICK ALL ONLINE PLAYERS")), "All online players were kicked.");
  }

  async function updateMessageOfTheDay(
    request: () => Promise<{ settings: MessageOfTheDaySettings; status: MessageOfTheDayStatus }>,
    successText: string,
    updateDraft: (current: MessageOfTheDaySettings, saved: MessageOfTheDaySettings) => MessageOfTheDaySettings
  ) {
    if (!messageOfTheDayReady || messageOfTheDaySaveInFlight.current) return;
    messageOfTheDaySaveInFlight.current = true;
    setMessageOfTheDaySaving(true);
    try {
      await runAdminAction(async () => {
        const result = await request();
        setMessageOfTheDay((current) => updateDraft(current, result.settings));
        setMessageOfTheDayOriginal(result.settings);
        setMessageOfTheDayStatus(result.status);
        await loadHistory().catch(() => undefined);
      }, successText);
    } finally {
      messageOfTheDaySaveInFlight.current = false;
      setMessageOfTheDaySaving(false);
    }
  }

  function saveMessageOfTheDay() {
    const submitted = messageOfTheDay;
    return updateMessageOfTheDay(() => adminApi.saveMessageOfTheDay(submitted),
      submitted.enabled ? messageOfTheDaySaveConfirmation(submitted.deliveryMode) : "Message of the Day was saved successfully.",
      (current, saved) => current === submitted ? saved : current);
  }

  function toggleMessageOfTheDay(enabled: boolean) {
    const next = { ...messageOfTheDayOriginal, enabled };
    return updateMessageOfTheDay(() => adminApi.saveMessageOfTheDay(next),
      enabled ? messageOfTheDaySaveConfirmation(next.deliveryMode) : "Message of the Day disabled.",
      (current, saved) => ({ ...current, enabled: saved.enabled }));
  }

  async function restoreMessageOfTheDay() {
    const submitted = messageOfTheDay;
    await updateMessageOfTheDay(() => adminApi.restoreMessageOfTheDay(),
      "Message of the Day defaults were restored.", (current, saved) => current === submitted ? saved : current);
  }

  async function runPlayerAnnouncementsAction(save: () => Promise<void>, successText: string) {
    if (playerAnnouncementsSaveInFlight.current) return;
    playerAnnouncementsSaveInFlight.current = true;
    setPlayerAnnouncementsSaving(true);
    try {
      await runAdminAction(async () => {
        await save();
        await loadHistory().catch(() => undefined);
      }, successText);
    } finally {
      playerAnnouncementsSaveInFlight.current = false;
      setPlayerAnnouncementsSaving(false);
    }
  }

  async function savePlayerAnnouncements() {
    await runPlayerAnnouncementsAction(async () => {
      const result = await adminApi.savePlayerAnnouncements(playerAnnouncements);
      setPlayerAnnouncements(result.settings);
      setPlayerAnnouncementsOriginal(result.settings);
    }, "Player announcements were saved successfully.");
  }

  // Toggling saves only the enabled flag; unsaved message edits stay as a draft.
  async function togglePlayerAnnouncements(keys: ("joinEnabled" | "leaveEnabled")[], nextEnabled: boolean) {
    await runPlayerAnnouncementsAction(async () => {
      const result = await adminApi.savePlayerAnnouncements({ ...playerAnnouncementsOriginal, ...Object.fromEntries(keys.map((key) => [key, nextEnabled])) });
      setPlayerAnnouncements((current) => ({ ...current, joinEnabled: result.settings.joinEnabled, leaveEnabled: result.settings.leaveEnabled }));
      setPlayerAnnouncementsOriginal(result.settings);
    }, nextEnabled ? "Player announcements enabled." : "Player announcements disabled.");
  }

  async function restorePlayerAnnouncements() {
    await runPlayerAnnouncementsAction(async () => {
      const result = await adminApi.restorePlayerAnnouncements();
      setPlayerAnnouncements(result.settings);
      setPlayerAnnouncementsOriginal(result.settings);
    }, "Player announcement defaults were restored.");
  }

  async function loadMapChatOptions() {
    const result = await liveMapApi.services();
    const options = await buildNamedMapChatOptions(result.rows || []);
    if (!options.length) return;
    setMapChatOptions(options);
  }

  const historyRows = parseHistoryRows(history, players, "admin-tools");
  const savedRestartTime = restartScheduleValues.restart_time && restartScheduleValues.restart_time !== "unset" ? toHourMinuteTime(restartScheduleValues.restart_time) : "";
  const savedRestartNotify = String(restartScheduleValues.notify_players_before || "").match(/\d+/)?.[0] || "";
  const dailyDirty = scheduleLoaded && ((savedRestartTime !== "" && restartTime !== savedRestartTime) || (savedRestartNotify !== "" && restartNotifyMinutes !== savedRestartNotify));
  const savedCheckpoints = queueSettings ? queueSettings.broadcastCheckpoints.join(", ") : "";
  const queueDirty = Boolean(queueSettings) && (queueCountdownMinutes !== String(Math.round(queueSettings?.defaultCountdownMinutes ?? 0)) || normalizeCheckpointList(queueCheckpoints) !== savedCheckpoints);
  const savedIpInterval = String(ipChangeValues.check_interval || "").match(/\d+/)?.[0] || "";
  const savedIpNotify = String(ipChangeValues.in_game_notice || "").match(/\d+/)?.[0] || "";
  const ipChangeDirty = ipChangeLoaded && ((savedIpInterval !== "" && ipChangeIntervalMinutes !== savedIpInterval) || (savedIpNotify !== "" && ipChangeNotifyMinutes !== savedIpNotify));
  const failure = { daily: commandStatusSummary(restartSchedule).reason, ipChange: commandStatusSummary(ipChangeRestart).reason, shutdown: commandStatusSummary(shutdownProtection).reason };
  // What the row says: a problem first, then an open draft, then the setting itself.
  const say = (on: boolean, text: string, { dirty = false, failed = false, loading = false } = {}): Pick<Automation, "summary" | "state"> =>
    failed ? { summary: "Check Failed", state: "bad" } : dirty ? { summary: "Unsaved", state: "warn" } : { summary: loading ? "Checking..." : on ? text : "Off" };
  const saveButton = (saving: boolean, disabled: boolean, onSave: () => unknown, label = "Save") => <button type="button" className="sp-btn primary" disabled={saving || disabled} onClick={() => void run(async () => { await onSave(); })}><Save size={16} aria-hidden="true" />{saving ? "Saving..." : label}</button>;
  const resultNote = (result: { status: string; title: string; message?: string; details?: string } | null) => result && result.status !== "running" && <p className={`sp-note ${result.status === "succeeded" ? "ok" : "bad"}`} role={result.status === "succeeded" ? "status" : "alert"}><span>{formatResultTitle(result.title)}{result.status !== "succeeded" && (result.message || result.details) ? ` ${result.message || result.details}` : ""}</span></p>;
  const status = (items: [string, ReactNode][]) => <details className="sp-more"><summary>Status</summary><Facts items={items} /></details>;
  const transferSwitch = (key: keyof CharacterTransferSettings, title: string, note?: string) => <Setting id={`transfer-${key}`} title={title} note={note} checked={Boolean(transferSettings?.[key])} disabled={transferSaving || !transferSettings} onChange={(next) => updateTransferSetting(key, next as CharacterTransferSettings[typeof key])} />;
  const transferNumber = (key: "ExportCharacterTimeout" | "ImportCharacterTimeout" | "ValidateBeforeImportCharacterTimeout", label: string) => <label className="sp-field"><span>{label}</span><input type="number" min="1" step="1" disabled={transferSaving} value={transferSettings?.[key] ?? ""} onChange={(event) => updateTransferSetting(key, Number(event.target.value))} /></label>;
  const announcing = playerAnnouncements.joinEnabled || playerAnnouncements.leaveEnabled;

  const automations: Automation[] = [
    { id: "motd", icon: MessageCircle, name: "Message of the Day", ...say(messageOfTheDay.enabled, DELIVERY[messageOfTheDayOriginal.deliveryMode] || "On", { dirty: messageOfTheDayDirty, failed: Boolean(messageOfTheDayStatus.lastScanError), loading: !messageOfTheDayReady }),
      toggle: { checked: messageOfTheDay.enabled, disabled: !messageOfTheDayReady || messageOfTheDaySaving, onChange: (next) => run(() => toggleMessageOfTheDay(next)) }, body: <>
        <label className="sp-field"><span>Shown</span><select value={messageOfTheDay.deliveryMode} disabled={!messageOfTheDayReady} onChange={(event) => setMessageOfTheDay((current) => ({ ...current, deliveryMode: event.target.value as MessageOfTheDaySettings["deliveryMode"] }))}>{Object.entries(DELIVERY).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><small>Private message shown {messageOfTheDayDeliveryDescription(messageOfTheDay.deliveryMode)}.</small></label>
        <label className="sp-field"><span>Message</span><textarea rows={4} value={messageOfTheDay.message} disabled={!messageOfTheDayReady} placeholder="Message shown to players" onChange={(event) => setMessageOfTheDay((current) => ({ ...current, message: event.target.value }))} /><small>{"{playerName}"} becomes the character's name.</small></label>
        {messageOfTheDayStatus.lastScanError && <p className="sp-note bad">Last MOTD scan was interrupted: {messageOfTheDayStatus.lastScanAt ? new Date(messageOfTheDayStatus.lastScanAt).toLocaleString() : "time unavailable"} ({messageOfTheDayStatus.lastScanError}). It will retry automatically.</p>}
        {messageOfTheDayStatus.lastAttemptAt && <p className={messageOfTheDayStatus.lastFailed > 0 ? "sp-note bad" : "muted sp-small"}>Last delivery attempt: {new Date(messageOfTheDayStatus.lastAttemptAt).toLocaleString()} — sent {messageOfTheDayStatus.lastSent}, failed {messageOfTheDayStatus.lastFailed}{messageOfTheDayStatus.lastError ? ` (${messageOfTheDayStatus.lastError})` : ""}.</p>}
        <div className="sp-flex">{saveButton(messageOfTheDaySaving, !messageOfTheDayReady || !messageOfTheDayDirty, saveMessageOfTheDay)}<PulseButton disabled={!messageOfTheDayReady || messageOfTheDaySaving} onConfirm={() => void run(restoreMessageOfTheDay)}>Restore Defaults</PulseButton></div></> },
    { id: "join", icon: LogIn, name: "Join and Leave Announcements", ...say(announcing, playerAnnouncements.joinEnabled && playerAnnouncements.leaveEnabled ? "Join and leave" : playerAnnouncements.joinEnabled ? "Join only" : "Leave only", { dirty: playerAnnouncementsDirty }),
      toggle: { checked: announcing, disabled: playerAnnouncementsSaving, note: "Switches both messages.", onChange: (next) => run(() => togglePlayerAnnouncements(["joinEnabled", "leaveEnabled"], next)) }, body: <>
        <Setting id="announce-join" title="Announce Joining" checked={playerAnnouncements.joinEnabled} disabled={playerAnnouncementsSaving} onChange={(next) => void run(() => togglePlayerAnnouncements(["joinEnabled"], next))} />
        <label className="sp-field"><span>Join Message</span><textarea rows={2} disabled={playerAnnouncementsSaving} value={playerAnnouncements.joinMessage} placeholder={DEFAULT_PLAYER_JOIN_MESSAGE} onChange={(event) => setPlayerAnnouncements((current) => ({ ...current, joinMessage: event.target.value }))} /></label>
        <Setting id="announce-leave" title="Announce Leaving" checked={playerAnnouncements.leaveEnabled} disabled={playerAnnouncementsSaving} onChange={(next) => void run(() => togglePlayerAnnouncements(["leaveEnabled"], next))} />
        <label className="sp-field"><span>Leave Message</span><textarea rows={2} disabled={playerAnnouncementsSaving} value={playerAnnouncements.leaveMessage} placeholder={DEFAULT_PLAYER_LEAVE_MESSAGE} onChange={(event) => setPlayerAnnouncements((current) => ({ ...current, leaveMessage: event.target.value }))} /></label>
        <div className="sp-flex">{saveButton(playerAnnouncementsSaving, !playerAnnouncementsDirty, savePlayerAnnouncements)}<PulseButton disabled={playerAnnouncementsSaving} onConfirm={() => void run(restorePlayerAnnouncements)}>Restore Defaults</PulseButton></div></> },
    { id: "daily", icon: Clock, name: "Daily Restart", ...say(scheduleDisplayActive, `At ${savedRestartTime || restartTime}`, { dirty: dailyDirty, failed: Boolean(failure.daily), loading: !scheduleLoaded && scheduleLoading }),
      toggle: { checked: restartEnabled, disabled: scheduleLoading || scheduleSaving, onChange: (next) => run(() => saveSchedule(next)) }, body: <>
        <div className="sp-form"><label className="sp-field"><span>Restart Time</span><input type="time" step="60" pattern="[0-2][0-9]:[0-5][0-9]" disabled={scheduleSaving} value={restartTime} onChange={(event) => setRestartTime(sanitizeTimeInput(event.target.value))} placeholder="05:00" /><small>Local time of the server.</small></label>
          <label className="sp-field"><span>In-Game Notice in Minutes</span><input type="number" min="1" max="1440" step="1" disabled={scheduleSaving} value={restartNotifyMinutes} onChange={(event) => setRestartNotifyMinutes(event.target.value)} /></label></div>
        {failure.daily && <p className="sp-note bad" role="alert">{failure.daily}</p>}{resultNote(scheduleResult)}
        <div className="sp-flex">{saveButton(scheduleSaving, scheduleLoading, () => saveSchedule())}</div>
        {status([["Current Status", scheduleStatusLabel], ["Restart Time", toHourMinuteTime(restartScheduleValues.restart_time || restartTime)], ["Timer", scheduleDisplayTimerLabel]])}</> },
    { id: "queue", icon: Hourglass, name: "Restart Countdown", ...say(queueEnabled, queueEntries.length ? "Counting down" : queueSettings ? `${Math.round(queueSettings.defaultCountdownMinutes)} min` : "On", { dirty: queueDirty, loading: !queueLoaded && queueLoading }),
      toggle: { checked: queueEnabled, disabled: queueLoading || queueSaving, onChange: (next) => run(() => saveRestartQueue(next)) }, body: <>
        <p className="muted">With players online, a restart waits in a countdown with in-game warnings. Without players online, restarts run right away.</p>
        <div className="sp-form"><label className="sp-field"><span>Countdown in Minutes</span><input type="number" min="1" max="1440" step="1" disabled={queueSaving} value={queueCountdownMinutes} onChange={(event) => setQueueCountdownMinutes(event.target.value)} /></label>
          <label className="sp-field"><span>Reminders at Minutes</span><input disabled={queueSaving} value={queueCheckpoints} placeholder="15, 10, 5, 1" onChange={(event) => setQueueCheckpoints(event.target.value)} /></label></div>
        {resultNote(queueResult)}<div className="sp-flex">{saveButton(queueSaving, queueLoading, () => saveRestartQueue())}</div>
        {status([["Current Status", queueStatusLabel], ["Players Online", queuePlayersLabel], ["Active Restarts", queueEntries.length ? String(queueEntries.length) : "None"], ["Settings Pending", deferredRestartPending.pending ? `Yes, ${deferredRestartPending.label || "settings"} awaiting restart` : "No"]])}</> },
    { id: "transfer", icon: ArrowLeftRight, name: "Character Transfer", ...say(true, transferPolicies.find(({ value }) => value === transferOriginal?.IncomingCharacterTransfers)?.label || "Unknown", { dirty: transferDirty || transferNeedsApply, loading: transferLoading }), body: <>
      <p className="muted">Saving applies these rules immediately, without restarting Director or game maps.</p>
      {transferNeedsApply && !transferSaving && !transferDirty && <p className="sp-note">Live settings are not confirmed. Save to apply the saved settings again.</p>}
      <label className="sp-field"><span>Incoming Characters</span><select disabled={transferSaving || !transferSettings} value={transferSettings?.IncomingCharacterTransfers ?? ""} onChange={(event) => updateTransferSetting("IncomingCharacterTransfers", Number(event.target.value))}>{transferPolicies.map((policy) => <option key={policy.value} value={policy.value}>{policy.label}</option>)}</select></label>
      <div>{transferSwitch("AcceptOutgoingCharacterTransfers", "Accept Outgoing Transfers")}{transferSwitch("ShouldDeleteOriginCharactersDuringTransfers", "Delete Origin Character", "Removes the character here after a transfer.")}{transferSwitch("FreeToTransferCharactersFrom", "Free Transfers From This Server")}{transferSwitch("FreeToTransferCharactersTo", "Free Transfers to This Server")}</div>
      <details className="sp-more"><summary>Timeouts and World State</summary><div className="sp-stack"><div className="sp-form">{transferNumber("ExportCharacterTimeout", "Export in Seconds")}{transferNumber("ImportCharacterTimeout", "Import in Seconds")}{transferNumber("ValidateBeforeImportCharacterTimeout", "Validation in Seconds")}</div><div>{transferSwitch("ForceIsWorldClosed", "Force World Closed")}{transferSwitch("ForceIsWorldClosingSoon", "Force World Closing Soon")}</div></div></details>
      {resultNote(transferResult)}
      <div className="sp-flex">{saveButton(transferSaving, transferLoading || !transferSettings || (!transferDirty && !transferNeedsApply), saveTransferSettings)}<button type="button" className="sp-btn" disabled={transferLoading || transferSaving || !transferDefaults} onClick={() => void run(restoreTransferDefaults)}>Restore Defaults</button></div></> },
    { id: "ipChange", icon: Globe, name: "Public IP Monitor", ...say(ipChangeDisplayActive, `Every ${savedIpInterval || ipChangeIntervalMinutes} min`, { dirty: ipChangeDirty, failed: Boolean(failure.ipChange), loading: !ipChangeLoaded && ipChangeLoading }),
      toggle: { checked: ipChangeEnabled, disabled: ipChangeLoading || ipChangeSaving, onChange: (next) => run(() => saveIpChangeRestart(next)) }, body: <>
        <div className="sp-form"><label className="sp-field"><span>Check Every Minutes</span><input type="number" min="1" max="1440" step="1" disabled={ipChangeSaving} value={ipChangeIntervalMinutes} onChange={(event) => setIpChangeIntervalMinutes(event.target.value)} /></label>
          <label className="sp-field"><span>In-Game Notice in Minutes</span><input type="number" min="0" max="60" step="1" disabled={ipChangeSaving} value={ipChangeNotifyMinutes} onChange={(event) => setIpChangeNotifyMinutes(event.target.value)} /></label></div>
        <p className="muted">For public servers on dynamic IPs. When the public IP changes, the console updates SERVER_IP and restarts itself so the new address is advertised.</p>
        {failure.ipChange && <p className="sp-note bad" role="alert">{failure.ipChange}</p>}{resultNote(ipChangeResult)}
        <div className="sp-flex">{saveButton(ipChangeSaving, ipChangeLoading, () => saveIpChangeRestart())}<button type="button" className="sp-btn" disabled={ipChangeSaving || ipChangeLoading} onClick={() => void checkIpChangeNow()}>Check Now</button></div>
        {status([["Current Status", ipChangeStatusLabel], ["Last Public IP", ipChangeValues.last_known_public_ip || "Unavailable"], ["Last Check", ipChangeValues.last_check || "Unavailable"], ["Last Restart", ipChangeValues.last_restart || "Unavailable"], ["Timer", ipChangeDisplayTimerLabel]])}</> },
    { id: "shutdown", icon: Power, name: "Clean Stop on Host Shutdown", ...say(shutdownProtectionDisplayActive, "Installed", { failed: Boolean(failure.shutdown), loading: !shutdownProtectionLoaded && shutdownProtectionLoading }),
      toggle: { checked: shutdownProtectionEnabled, disabled: shutdownProtectionLoading || shutdownProtectionSaving, onChange: (next) => run(() => saveShutdownProtection(next)) }, body: <>
        <p className="muted">When the Linux host shuts down or reboots, systemd stops the Battlegroup cleanly before Docker ends the containers. Not needed on Unraid, WSL or where shutdown is managed another way.</p>
        {failure.shutdown && <p className="sp-note bad" role="alert">{failure.shutdown}</p>}{resultNote(shutdownProtectionResult)}
        {shutdownProtectionResult?.status === "failed" && shutdownProtectionValues.manual_install_command && <p className="sp-note">If automatic install is not available in this environment, run this on the Linux host: <code>{shutdownProtectionValues.manual_install_command}</code></p>}
        <Facts items={[["Current Status", shutdownProtectionStatusLabel], ["Systemd Service", shutdownProtectionServiceLabel], ["Systemd Enabled", shutdownProtectionEnabledValue ? formatTimerStatus(shutdownProtectionEnabledValue) : "Not Installed"], ["Timeout", shutdownProtectionValues.timeout || "240 seconds"]]} />
        {shutdownProtectionInstalled && <div><PulseButton className="sp-btn danger" disabled={shutdownProtectionSaving || shutdownProtectionLoading} onConfirm={() => void removeShutdownProtection()}>Remove Service</PulseButton></div>}</> }
  ];
  const automation = automations.find(({ id }) => id === openAuto?.id);

  const autoRows = (list: Automation[]) => <div className="sp-rows">{list.map((auto) => <div className="sp-row sp-at-auto" style={AUTO_COLUMNS} key={auto.id} {...openable((origin) => setOpenAuto({ id: auto.id, origin }), `${auto.name} Settings`)}>
    <div className="sp-cell"><TaskIcon icon={auto.icon} /><div><strong id={`auto-${auto.id}`}>{auto.name}</strong><small className={`sp-at-only-m ${auto.state ? `sp-${auto.state}` : ""}`}>{auto.summary}</small></div></div><span className={`sp-small hide-s ${auto.state ? `sp-${auto.state}` : "muted"}`}>{auto.summary}</span>
    {auto.toggle ? <SettingSwitch labelledBy={`auto-${auto.id}`} checked={auto.toggle.checked} disabled={auto.toggle.disabled} onChange={(next) => void auto.toggle?.onChange(next)} /> : <span className="sp-at-open"><ChevronRight size={18} aria-hidden="true" /></span>}</div>)}</div>;
  const autoCard = (list: Automation[]) => <section className="sp-card flush"><div className="sp-card-head"><Settings size={18} aria-hidden="true" /><h2>Running Automatically</h2></div>{autoRows(list)}</section>;

  const queueBanners = queueEntries.map((entry) => {
    const restartAtMs = Number(entry.restartAt) || (queueNow + Math.max(0, Number(entry.remainingSeconds) || 0) * 1000);
    const remainingSeconds = entry.status === "restarting" ? 0 : Math.max(0, Math.round((restartAtMs - queueNow) / 1000));
    const nextCheckpoint = nextQueueCheckpoint(queueSettings?.broadcastCheckpoints || [], entry.sentCheckpoints || [], remainingSeconds);
    const subtext = entry.status === "restarting" ? "Restart in progress, maps are cycling." : nextCheckpoint != null ? `Next in-game warning at ${nextCheckpoint} min remaining.` : "All warnings sent, restart imminent.";
    return <section key={entry.id} className="sp-card sp-at-countdown" aria-label="Queued Restart"><strong className="sp-num">{entry.status === "restarting" ? "Restarting" : formatCountdownClock(remainingSeconds)}</strong>
      <div><h2>{entry.target === "battlegroup" ? "Battlegroup Restart · All Maps" : entry.target === "service" ? `Service Restart · ${entry.mapLabel}` : `Map Restart · ${entry.mapLabel}`}</h2><p className="muted">{subtext} Players: {queuePlayersLabel}. Warnings sent: {(entry.sentCheckpoints || []).length ? `${entry.sentCheckpoints.join(", ")} min` : "none"}. Requested by {entry.requestedBy || "unknown"}.</p></div>
      <div className="sp-flex"><PulseButton disabled={entry.status === "restarting"} onConfirm={() => void cancelQueueEntry(entry.id)}>Cancel Restart</PulseButton><HoldButton disabled={entry.status === "restarting"} title="Skips the remaining countdown" onConfirm={() => void restartQueueEntryNow(entry.id)}>Restart Now</HoldButton></div></section>;
  });

  const openTask = (id: TaskId, origin: HTMLElement | null, schedule?: ScheduledMapMessage) => setTask({ id, origin, schedule });
  const available = (id: TaskId) => id === "login" ? login.available : id === "restart" ? Boolean(queueSettings?.messages && restartQueue?.defaults) : true;
  const tiles = <div className="sp-at-tiles">{TASKS.filter(({ id }) => id !== "login" || login.available).map(({ id, icon, title, text }) => <article className={`sp-card sp-at-tile ${id === "give" ? "big" : ""}`} key={id} data-task={id} aria-disabled={!available(id) || undefined} {...openable((origin) => { if (available(id)) openTask(id, origin); else showResult("Restart messages are not available right now.", "info"); }, title)}>
    <TaskHead icon={icon} title={title} text={text} />{id === "give" && <div className="sp-at-pics" aria-hidden="true">{SHOWCASE.map((item) => <img key={item} src={itemPictureUrl(item)} alt="" onError={(event) => { event.currentTarget.hidden = true; }} />)}</div>}</article>)}</div>;
  const finished = (login.messages || []).filter(({ status }) => status === "sent" || status === "cancelled").length;
  const planned = <section className="sp-card"><div className="sp-card-head"><Calendar size={18} aria-hidden="true" /><h2>Planned Messages</h2></div>
    <PlannedMessages schedules={schedules.schedules} scheduleError={schedules.error} busy={schedules.busy} login={login.available ? login.messages || [] : []} loginError={login.available ? login.error : ""} mapOptions={mapChatOptions} showFinished={showFinished} onSave={schedules.save} onRemove={schedules.remove}
      onSend={async (id) => { await schedules.send(id); await loadHistory(); }} onEdit={(schedule) => openTask("schedule", document.querySelector<HTMLElement>(`[data-task="schedule"]`), schedule)} onCancelLogin={login.cancel} /></section>;
  const historyCard = <section className="sp-card"><div className="sp-card-head"><History size={18} aria-hidden="true" /><h2>Command History</h2></div>
    {historyRows.length ? <div className="sp-stack">{historyRows.slice(0, 6).map((row, index) => <div className="sp-at-log" key={index}><HistoryIcon action={row.action} /><span>{row.summary}{row.target !== "-" && <> · <span data-no-translate>{row.target}</span></>}</span>{/fail|error/i.test(row.status) ? <span className="sp-badge bad">Failed</span> : <small>{row.time}</small>}</div>)}
      {historyRows.length > 6 && <button type="button" className="sp-btn ghost sm sp-at-all" onClick={() => setHistoryOpen(true)}>Show All</button>}</div> : <Empty icon={History} title="Nothing Yet">Command history will appear here after an admin action runs.</Empty>}</section>;

  return <>
    <PageHead title="Admin Tools" intro="Pick what you want to do. Each task takes three short steps.">
      <Actions secondary={<button type="button" className="sp-btn" onClick={() => void run(hydrateOnlinePlayers)}><Droplets size={16} aria-hidden="true" />Hydrate Everyone</button>}
        more={[(finished > 0 || showFinished) && { label: showFinished ? "Hide Finished Messages" : "Show Finished Messages", note: "Login messages that were sent or canceled", icon: CircleCheck, run: () => setShowFinished(!showFinished) },
          { label: "Show Full Command History", icon: History, disabled: !history, run: () => setHistoryOpen(true) },
          { label: "Clear Command History", icon: Trash2, danger: true, hold: true, disabled: !historyRows.length, run: () => void run(clearHistory) }, "-",
          { label: "Kick Everyone", note: "Disconnects every online player", icon: LogOut, danger: true, run: () => void run(kickAllPlayers) }]} />
    </PageHead>
    <LayoutZone page="Admin Tools" className="sp-stack sp-at">
      {plain ? <>{queueBanners}{tiles}<div className="sp-cols" style={{ "--sp-a": "1fr" } as CSSProperties}>{autoCard(automations)}<div className="sp-stack">{planned}{historyCard}</div></div></> : <>
        <LayoutWidget id="admin.liveTools" widgetTitle="Live Tools"><div className="sp-stack">{tiles}{planned}</div></LayoutWidget>
        <LayoutWidget id="admin.schedule" widgetTitle="Schedule Server Restart & Queue"><div className="sp-stack">{queueBanners}{autoCard(automations.filter(({ id }) => id !== "transfer"))}</div></LayoutWidget>
        <LayoutWidget id="admin.transfer" widgetTitle="Character Transfer Settings"><section className="sp-card flush">{autoRows(automations.filter(({ id }) => id === "transfer"))}</section></LayoutWidget>
        <LayoutWidget id="admin.history" widgetTitle="Admin Command History">{historyCard}</LayoutWidget></>}
    </LayoutZone>

    {automation && openAuto && <Expand origin={openAuto.origin} label={automation.name} width={600} height={620} className="sp-at" onClose={() => setOpenAuto(null)} header={<div className="sp-cell"><TaskIcon icon={automation.icon} /><div><h2>{automation.name}</h2></div></div>}>
      {automation.toggle && <Setting id={`active-${automation.id}`} title="Active" note={automation.toggle.note || "Changes apply without a restart."} checked={automation.toggle.checked} disabled={automation.toggle.disabled} onChange={(next) => void automation.toggle?.onChange(next)} />}{automation.body}</Expand>}
    {historyOpen && <Dialog title="Command History" width={1000} onClose={() => setHistoryOpen(false)} footer={<HoldButton disabled={!historyRows.length} onConfirm={() => void run(clearHistory)}>Hold to Clear</HoldButton>}>
      {historyRows.length ? <DataTable rows={historyRows} columns={["time", "action", "target", "status", "summary"]} /> : <p className="muted">No commands are recorded.</p>}{history && <TechnicalDetails title="Advanced history output" text={history} />}</Dialog>}
    {task?.id === "give" && <GiveFlow origin={task.origin} onClose={() => setTask(null)} onDone={() => loadHistory().catch(() => undefined)} confirmAction={confirmAction} />}
    {task?.id === "broadcast" && <BroadcastFlow origin={task.origin} onClose={() => setTask(null)} onDone={() => loadHistory().catch(() => undefined)} maps={mapChatOptions} />}
    {task?.id === "login" && <LoginMessageFlow origin={task.origin} onClose={() => setTask(null)} onQueue={login.queue} />}
    {task?.id === "schedule" && <ScheduleFlow schedule={task.schedule} mapOptions={mapChatOptions} origin={task.origin} onSave={schedules.save} onClose={() => setTask(null)} />}
    {task?.id === "restart" && queueSettings && restartQueue?.defaults && <RestartMessagesFlow messages={queueSettings.messages} defaults={restartQueue.defaults.messages} durationSec={queueSettings.broadcastDurationSec} defaultDurationSec={restartQueue.defaults.broadcastDurationSec ?? queueSettings.broadcastDurationSec} origin={task.origin} onSave={saveRestartMessages} onClose={() => setTask(null)} />}
  </>;
}

const DELIVERY: Record<MessageOfTheDaySettings["deliveryMode"], string> = { login: "Once Per Login", daily: "Once Per Day", map: "Every Map Transfer" };
const AUTO_COLUMNS = { "--sp-cols": "minmax(0, 18rem) minmax(0, 9rem) 54px" } as CSSProperties;

function HistoryIcon({ action }: { action: string }) {
  const Icon = /broadcast/i.test(action) ? Megaphone : /chat|message|motd/i.test(action) ? MessageSquare : /kick/i.test(action) ? LogOut : /hydrate|water/i.test(action) ? Droplets : /give|grant|package/i.test(action) ? Gift : /fail/i.test(action) ? TriangleAlert : History;
  return <Icon size={18} aria-hidden="true" />;
}

// A schedule can be switched while its settings are closed, so the outcome is announced as well.
function useResultToast(result: { status: string; title: string; message?: string; details?: string } | null) {
  useEffect(() => {
    if (!result || (result.status !== "succeeded" && result.status !== "failed")) return;
    toast(formatResultTitle(result.title), { tone: result.status === "failed" ? "danger" : "success", text: result.status === "failed" ? (result.message || result.details || "").slice(0, 240) : undefined });
  }, [result]);
}

function formatResultTitle(value: unknown, pending = false) {
  return formatUiSentence(value, pending);
}


function normalizeCheckpointList(value: string) {
  return value.split(",").map((part) => part.trim()).filter(Boolean).join(", ");
}

function commandStatusSummary(result: { stdout?: string; stderr?: string; exitCode?: number } | null) {
  if (!result) return { status: "Loading", reason: "" };
  if (Number(result.exitCode || 0) === 0) return { status: "Checked", reason: "" };
  return { status: "Check Failed", reason: result.stderr || result.stdout || "Command failed" };
}

function formatTimerStatus(value: string) {
  const text = String(value || "").trim();
  if (/^not installed$/i.test(text)) return "Not Installed";
  return titleCase(text);
}

function toHourMinuteTime(value: unknown) {
  const text = String(value || "").trim();
  if (!text || /^unset$/i.test(text)) return "Unset";
  const match = text.match(/^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
  return match ? `${match[1]}:${match[2]}` : text;
}

function sanitizeTimeInput(value: string) {
  return value.replace(/[^\d:]/g, "").slice(0, 5);
}

function formatCountdownClock(totalSeconds: number) {
  const clamped = Math.max(0, Math.round(totalSeconds));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function nextQueueCheckpoint(checkpoints: number[], sent: number[], remainingSeconds: number) {
  const remainingMinutes = remainingSeconds / 60;
  const pending = checkpoints.filter((checkpoint) => !sent.includes(checkpoint) && checkpoint <= remainingMinutes).sort((a, b) => b - a);
  return pending.length ? pending[0] : null;
}

// Mirrors the backend's checkpoint parsing (restartQueue.js normalizeCheckpoints)
// closely enough to validate the raw text field before it's ever sent: a
// comma/whitespace-separated list of 1-1440 integers.
function parseCheckpointMinutes(value: string): number[] {
  return value
    .split(/[\s,]+/)
    .map((item) => Number(item.trim()))
    .filter((minutes) => Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440);
}

function isValidHourMinuteTime(value: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function taskTechnicalDetails(task: Task) {
  return task.logLines.map((line) => line.line).filter(Boolean).join("\n") || task.errorMessage || "";
}

function sameTransferSettings(a: CharacterTransferSettings, b: CharacterTransferSettings) {
  return Object.keys(a).every((key) => a[key as keyof CharacterTransferSettings] === b[key as keyof CharacterTransferSettings]);
}

function sameMessageOfTheDay(a: MessageOfTheDaySettings, b: MessageOfTheDaySettings) {
  return a.enabled === b.enabled && a.message === b.message && a.deliveryMode === b.deliveryMode;
}

function messageOfTheDaySaveConfirmation(deliveryMode: MessageOfTheDaySettings["deliveryMode"]) {
  if (deliveryMode === "daily") return "Message of the Day saved. Players already online will become eligible again after 24 hours.";
  if (deliveryMode === "map") return "Message of the Day saved. Players already online will receive it after their next map transfer or login.";
  return "Message of the Day saved. Players already online will receive it after their next login.";
}

function messageOfTheDayDeliveryDescription(deliveryMode: MessageOfTheDaySettings["deliveryMode"]) {
  if (deliveryMode === "daily") return "at most once per player every 24 hours";
  if (deliveryMode === "map") return "when a player logs in and whenever they transfer to another map";
  return "once per player login; map transitions remain part of the same session";
}

function samePlayerAnnouncements(a: PlayerAnnouncementSettings, b: PlayerAnnouncementSettings) {
  return a.joinEnabled === b.joinEnabled
    && a.joinMessage === b.joinMessage
    && a.leaveEnabled === b.leaveEnabled
    && a.leaveMessage === b.leaveMessage;
}

export async function buildNamedMapChatOptions(rows: Record<string, unknown>[]) {
  // Only Hagga Basin has Sietches. Other map labels come from their own map
  // identity/service metadata and must never inherit a "Sietch ..." label.
  const maps = rows.some((row) => String(row.map || "").trim() === "Survival_1") ? ["Survival_1"] : [];
  const instanceNames = maps.length
    ? cachedInstanceNames(maps) || await resolveInstanceNames(maps) || new Map<string, string>()
    : new Map<string, string>();
  return buildMapChatOptions(rows, instanceNames);
}

export function buildMapChatOptions(rows: Record<string, unknown>[], instanceNames = new Map<string, string>()) {
  const candidates = rows.map((row) => {
    const map = String(row.map || "").trim();
    if (!map) return null;
    const dimension = Number(row.dimension_index || 0);
    const alive = Boolean(row.alive);
    const ready = Boolean(row.ready);
    const players = Number(row.connected_players || 0);
    const chatRegion = chatRegionForMap(map);
    const status = ready ? "Ready" : alive ? "Warming" : "Offline";
    const destinationName = mapChatDestinationName(row, map, instanceNames);
    return {
      key: `${chatRegion}|${dimension}`,
      label: `${destinationName} (${status}, ${players} Online)`,
      chatRegion,
      dimension,
      status,
      players,
      alive,
      ready
    };
  }).filter((option): option is MapChatOption & { alive: boolean; ready: boolean } => Boolean(option));

  const running = candidates.filter((option) => option.alive || option.ready);
  const source = running.length ? running : candidates;
  const seen = new Set<string>();
  return source.sort((a, b) => Number(b.ready) - Number(a.ready) || Number(b.alive) - Number(a.alive) || a.chatRegion.localeCompare(b.chatRegion) || a.dimension - b.dimension).filter((option) => {
    if (seen.has(option.key)) return false;
    seen.add(option.key);
    return true;
  }).map(({ alive, ready, ...option }) => option);
}

function defaultMapChatOptions(): MapChatOption[] {
  return [
    { key: "HaggaBasin|0", label: "Survival Sietch (Default, 0 Online)", chatRegion: "HaggaBasin", dimension: 0, status: "Default", players: 0 },
    { key: "Overland|0", label: "Overland (Default, 0 Online)", chatRegion: "Overland", dimension: 0, status: "Default", players: 0 },
    { key: "DeepDesert|0", label: "Deep Desert (Default, 0 Online)", chatRegion: "DeepDesert", dimension: 0, status: "Default", players: 0 }
  ];
}

function mapChatDestinationName(row: Record<string, unknown>, map: string, instanceNames: Map<string, string>) {
  if (map === "Survival_1") {
    const partitionId = String(row.partition_id || "").trim();
    const instanceName = partitionId ? instanceNames.get(`${map}:${partitionId}`) : "";
    if (instanceName) return instanceName;
  }
  if (map === "Overmap") return "Overland";
  const name = String(row.name || "").trim();
  return name || friendlyMapChatName(map);
}

function chatRegionForMap(map: string) {
  const value = String(map || "").trim();
  const aliases: Record<string, string> = {
    Survival_1: "HaggaBasin",
    Overmap: "Overland",
    DeepDesert_1: "DeepDesert",
    SH_Arrakeen: "Arrakeen",
    SH_HarkoVillage: "HarkoVillage"
  };
  if (aliases[value]) return aliases[value];
  return value.replace(/^SH_/, "").replace(/^CB_Story_/, "").replace(/^CB_Dungeon_/, "").replace(/^DLC_Story_/, "");
}

function friendlyMapChatName(map: string) {
  return chatRegionForMap(map).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ");
}

function parseHistoryRows(text: string, players: Record<string, unknown>[] = [], scope: "all" | "admin-tools" = "all") {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).filter((line) => !/^time\s+/i.test(line) && !/^no admin command history found\.?$/i.test(line)).map((line) => {
    const parts = line.split(/\t/);
    if (parts.length >= 6) {
      if (!adminHistoryLineMatchesScope(parts[1], parts[2], scope)) return null;
      return { time: formatAdminHistoryTime(parts[0]), action: friendlyAdminHistoryAction(parts[1]), target: friendlyAdminHistoryTarget(parts[2], players), status: friendlyAdminHistoryValue(parts[5]), summary: friendlyAdminHistorySummary(parts[3], parts[4], parts.slice(6).join(" "), parts[1]) };
    }
    const loose = line.split(/\s{2,}/).filter(Boolean);
    if (!adminHistoryLineMatchesScope(loose[1] || "", loose[2] || "", scope)) return null;
    return { time: formatAdminHistoryTime(loose[0] || ""), action: friendlyAdminHistoryAction(loose[1] || ""), target: friendlyAdminHistoryTarget(loose[2] || "", players), status: friendlyAdminHistoryValue(loose[5] || ""), summary: friendlyAdminHistorySummary(loose[3] || "", loose[4] || "", loose.slice(6).join(" "), loose[1] || "") };
  }).filter((row): row is { time: string; action: string; target: string; status: string; summary: string } => Boolean(row && (row.action || row.summary))).reverse();
}

function adminHistoryLineMatchesScope(command: string, target: string, scope: "all" | "admin-tools") {
  if (scope === "all") return true;
  const rawCommand = String(command || "").trim();
  const rawTarget = String(target || "").trim();
  if (/^(?:web-(?:broadcast|shutdown-broadcast|map-chat|hydrate-all)|scheduled-map-chat(?:-now)?)$/i.test(rawCommand)) return true;
  if (/^KickPlayer$/i.test(rawCommand) && /^(all|\*)$/i.test(rawTarget)) return true;
  return false;
}

function formatAdminHistoryTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function friendlyAdminHistoryValue(value: string) {
  const text = String(value || "-").replace(/^web[-_]/i, "").replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  if (!text || text === "-") return "-";
  return titleCaseWords(text);
}

function friendlyAdminHistoryAction(value: string) {
  const raw = String(value || "").trim();
  const labels: Record<string, string> = { "web-hydrate-all": "Hydrate All", AddItemToInventory: "Grant Item", AwardXP: "Award XP", UpdateAllWaterFillables: "Refill Container", KickPlayer: "Kick Player", GrantTemplate: "Grant Template", SkillsSetUnspentSkillPoints: "Set Skill Points", SkillsSetModuleLevel: "Set Skill Module", CleanPlayerInventory: "Clean Inventory", ResetProgression: "Reset Progression", TeleportTo: "Teleport Player", SpawnVehicleAt: "Spawn Vehicle", SpecializationXP: "Specialization XP" };
  labels["web-map-chat"] = "Map Chat";
  labels["scheduled-map-chat"] = "Scheduled Map Message";
  labels["scheduled-map-chat-now"] = "Scheduled Map Message (Send Now)";
  if (labels[raw]) return labels[raw];
  const cleaned = raw.replace(/^web[-_]/i, "").replace(/[-_]+/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/\bXP\b/i, "XP").replace(/\s+/g, " ").trim();
  return cleaned ? titleCaseWords(cleaned).replace(/\bXp\b/g, "XP") : "-";
}

function friendlyAdminHistoryTarget(value: string, players: Record<string, unknown>[]) {
  const text = String(value || "-").trim();
  if (!text || text === "-") return "-";
  if (/^(all|\*)$/i.test(text)) return "All";
  const row = players.find((player) => adminHistoryTargetCandidates(player).some((candidate) => matchesAdminHistoryTarget(candidate, text)));
  return row ? String(row.character_name || text) : friendlyAdminHistoryValue(text);
}

function adminHistoryTargetCandidates(player: Record<string, unknown>) {
  return [player.action_player_id, player.funcom_id, player.fls_id, player.account_id, player.actor_id, player.player_pawn_id, player.id].map((candidate) => String(candidate || "").trim()).filter(Boolean);
}

function matchesAdminHistoryTarget(candidate: string, target: string) {
  const normalizedCandidate = candidate.toLowerCase();
  const normalizedTarget = target.toLowerCase();
  if (normalizedCandidate === normalizedTarget) return true;
  const masked = normalizedTarget.match(/^(.{4,})\.\.\.(.{4,})$/);
  if (!masked) return false;
  return normalizedCandidate.startsWith(masked[1]) && normalizedCandidate.endsWith(masked[2]);
}

function friendlyAdminHistorySummary(friendly: string, path: string, payload: string, command = "") {
  const label = String(friendly || "").replace(/\bpublish test\b/gi, "").replace(/\s+/g, " ").trim();
  const parsed = parseJsonMaybe(payload) as { messagePreview?: unknown } | null;
  const message = parsed?.messagePreview;
  const messageText = typeof message === "string" && message.trim() ? `: "${message.trim().slice(0, 80)}${message.trim().length > 80 ? "..." : ""}"` : "";
  if (/^(?:web-map-chat|scheduled-map-chat(?:-now)?)$/i.test(String(command || ""))) return `Map chat${messageText}`;
  if (/broadcast/i.test(label) || /^web-(broadcast|shutdown-broadcast)$/i.test(String(command || ""))) return `Broadcast${messageText}`;
  if (/hydrate/i.test(label) || /^web-hydrate-all$/i.test(String(command || ""))) return "Hydrated online players";
  if (/kick/i.test(label)) return "Kick command";
  if (/grant/i.test(label)) return label || "Grant command";
  if (label) return label;
  if (/rmq/i.test(path)) return "RabbitMQ command";
  return "Admin command";
}

function parseJsonMaybe(text: string) {
  if (!text.trim().startsWith("{") && !text.trim().startsWith("[")) return null;
  try { return JSON.parse(text); } catch { return null; }
}
