import { ADMIN_TOOLS_TAB_ACTIONS, PermissionGate, PermissionFields, useConsoleAccess } from "../../lib/consoleAccess";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeftRight, Bell, CalendarClock, ChevronDown, ChevronUp, History, Megaphone, MessageSquare, Radio } from "lucide-react";
import { SegmentedControl } from "../../components/common/SegmentedControl";
import { PageTabBar, usePageTabs, type PageTab } from "../../components/common/PageTabs";
import { adminApi } from "../../api/admin";
import { liveMapApi } from "../../api/liveMap";
import { mapsApi } from "../../api/maps";
import { playersApi } from "../../api/players";
import { serverApi } from "../../api/server";
import type { RestartMessages, RestartQueueResponse } from "../../api/server";
import { RestartMessagesModal } from "./RestartMessagesModal";
import { ScheduledMapMessages } from "./ScheduledMapMessages";
import { PlayerLoginMessages } from "./PlayerLoginMessages";
import { LayoutWidget, LayoutZone } from "../../skins/LayoutZone";
import { setupApi, type Task } from "../../api/setup";
import { DataTable } from "../../components/common/DataTable";
import { KeyValueGrid, TechnicalDetails } from "../../components/common/DisplayPrimitives";
import { InlineActionResult } from "../../components/common/InlineActionResult";
import { adminTaskFailureDetail, friendlyInlineError, titleCaseWords } from "../players/playerAdminUtils";
import { cachedInstanceNames, resolveInstanceNames } from "../maps/instanceNames";
import { formatUiSentence, stripAnsi, titleCase } from "../../lib/display";
import type { CharacterTransferSettings, IncomingCharacterTransferPolicy, MessageOfTheDaySettings, MessageOfTheDayStatus, PlayerAnnouncementSettings } from "../../api/admin";

type HomeTaskResult = { status: "running" | "succeeded" | "failed" | "stopped"; title: string; message?: string; details?: string };
type ConfirmAction = (message: string, options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }) => Promise<boolean>;
type InlineResult = { key: string; tone: "success" | "danger" | "neutral"; text: string; pending?: boolean };
type MapChatOption = { key: string; label: string; chatRegion: string; dimension: number; status: string; players: number };
type TransferResult = { status: "idle" | "running" | "succeeded" | "failed"; title: string; details?: string };

type AdminToolsPanelProps = {
  onError: (text: string) => void;
  confirmAction: ConfirmAction;
};

const DEFAULT_PLAYER_JOIN_MESSAGE = "{playerName} has entered {mapName}, their trail fresh upon the sands.";
const DEFAULT_PLAYER_LEAVE_MESSAGE = "{playerName} has vanished from {mapName}, their tracks swallowed by the dunes.";

const LIVE_TOOL_GROUPS = [
  { id: "private", label: "Private Messages", icon: MessageSquare },
  { id: "broadcasts", label: "Broadcasts", icon: Megaphone },
  { id: "announcements", label: "Announcements", icon: Bell }
] as const;

// Admin Tools sections as page tabs (components/common/PageTabs.tsx).
const ADMIN_TOOLS_TABS: PageTab[] = [
  { id: "live", label: "Live Tools", icon: Radio, widgets: ["admin.liveTools"], needs: ADMIN_TOOLS_TAB_ACTIONS.live },
  { id: "schedule", label: "Restart Schedule", icon: CalendarClock, widgets: ["admin.schedule"], needs: ADMIN_TOOLS_TAB_ACTIONS.schedule },
  { id: "transfer", label: "Character Transfer", icon: ArrowLeftRight, widgets: ["admin.transfer"], needs: ADMIN_TOOLS_TAB_ACTIONS.transfer },
  { id: "history", label: "Command History", icon: History, widgets: ["admin.history"], needs: ADMIN_TOOLS_TAB_ACTIONS.history }
];

export function AdminToolsPanel({ onError, confirmAction }: AdminToolsPanelProps) {
  const adminTabs = usePageTabs("arrakis.adminToolsTab", ADMIN_TOOLS_TABS);
  const scheduleVisible = adminTabs.shows("admin.schedule");
  const access = useConsoleAccess();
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
  const [queueMessagesOpen, setQueueMessagesOpen] = useState(false);
  const [queueMessagesSaving, setQueueMessagesSaving] = useState(false);
  const [queueMessagesError, setQueueMessagesError] = useState("");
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
  const [liveTool, setLiveTool] = useState<(typeof LIVE_TOOL_GROUPS)[number]["id"]>("private");
  const [canReadPrivateMessages, setCanReadPrivateMessages] = useState(true);
  const [broadcastDraft, setBroadcastDraft] = useState({ title: "", body: "", duration: "30" });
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
  const [mapChatDraft, setMapChatDraft] = useState({ target: defaultMapChatOptions()[0]?.key || "HaggaBasin|0", body: "" });
  const [sendNowPending, setSendNowPending] = useState(false);
  const sendNowInFlight = useRef(false);
  const [composeStyle, setComposeStyle] = useState<"broadcast" | "mapChat">("broadcast");
  const [openAnnouncement, setOpenAnnouncement] = useState<"motd" | "join" | "leave" | null>(null);
  const [openScheduleRow, setOpenScheduleRow] = useState<ScheduleRowId | null | undefined>(undefined);
  const [history, setHistory] = useState("");
  const [actionResult, setActionResult] = useState<InlineResult | null>(null);
  const resultTimer = useRef<number | null>(null);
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
  const queueDefaultCountdownLabel = queueSettings ? `${Math.round(queueSettings.defaultCountdownMinutes)} Minutes` : "";
  const queueCheckpointsLabel = queueSettings && queueSettings.broadcastCheckpoints.length ? `${queueSettings.broadcastCheckpoints.join(", ")} Min` : "";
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
  const hidePrivateMessages = useCallback(() => {
    setCanReadPrivateMessages(false);
    setLiveTool((current) => current === "private" ? "broadcasts" : current);
  }, []);
  // Each Live Tools group is offered only to a role that holds at least one of
  // its actions; the open group falls back to the first one the role can use.
  const visibleLiveToolGroups = LIVE_TOOL_GROUPS.filter(({ id }) => {
    if (id === "private") return canReadPrivateMessages && access.can("admin:player-login-messages:read");
    if (id === "announcements") return access.can("admin:motd:read") || access.can("admin:announcements:read");
    return access.can("admin:broadcast") || access.can("admin:map-chat");
  });
  const activeLiveTool = visibleLiveToolGroups.some(({ id }) => id === liveTool) ? liveTool : visibleLiveToolGroups[0]?.id;
  // Send Now offers a style only to a role that holds its action; a role with one falls back to it.
  const canBroadcast = access.can("admin:broadcast");
  const canMapChat = access.can("admin:map-chat");
  const activeComposeStyle = canBroadcast && canMapChat ? composeStyle : canMapChat ? "mapChat" : "broadcast";

  async function run(action: () => Promise<unknown>) {
    onError("");
    try { await action(); } catch (error) { onError(error instanceof Error ? error.message : String(error)); }
  }

  function showActionResult(key: string, text: string, tone: InlineResult["tone"] = "success", pending = false) {
    setActionResult({ key, text, tone, pending });
    if (resultTimer.current) window.clearTimeout(resultTimer.current);
    resultTimer.current = null;
    if (!pending) resultTimer.current = window.setTimeout(() => setActionResult(null), 5000);
  }

  async function runAdminAction(key: string, pendingText: string, action: () => Promise<unknown>, successText: string, successTone: "success" | "danger" = "success", failureText?: string | ((error: unknown) => string)) {
    showActionResult(key, pendingText, "neutral", true);
    try {
      await action();
      showActionResult(key, successText, successTone);
    } catch (error) {
      showActionResult(key, typeof failureText === "function" ? failureText(error) : failureText || friendlyInlineError(error), "danger");
    }
  }

  async function loadHistory() {
    if (!access.can("admin:history:read")) return;
    setHistory((await adminApi.history()).stdout || "");
  }

  async function clearHistory() {
    if (!(await confirmAction("Clear command history?"))) return;
    await adminApi.clearHistory("admin-tools");
    setHistory("");
  }

  async function runInlineTask(taskFactory: () => Promise<{ task: Task }>) {
    const response = await taskFactory();
    const final = await waitForTaskSilently(response.task);
    if (final.status !== "succeeded") {
      await loadHistory().catch(() => undefined);
      throw new Error(adminTaskFailureDetail(final) || final.errorMessage || final.progressMessage || "Admin action failed.");
    }
    await loadHistory();
    return final;
  }

  async function loadRestartSchedule() {
    if (!access.can("server:read") || !access.can("server:write-config")) return;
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
      const final = await waitForTaskSilently((await serverApi.saveRestartSchedule({ enabled: requestedEnabled, time: sanitizedTime, notifyMinutes })).task);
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
    if (!access.can("maps:read")) return;
    try {
      setDeferredRestartPending(await mapsApi.deferredRestartPending());
    } catch {
      // Leave the previous state -- a transient fetch failure shouldn't flip
      // a real pending indicator off.
    }
  }

  async function loadRestartQueue(options: { showLoading?: boolean; syncControls?: boolean } = {}) {
    if (!access.can("server:read") || !access.any(["server:restart", "server:write-config"])) return;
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
    setQueueMessagesSaving(true);
    setQueueMessagesError("");
    try {
      const response = await serverApi.saveRestartQueue({ messages: next.messages, broadcastDurationSec: next.broadcastDurationSec });
      setRestartQueue((current) => current ? { ...current, settings: response.settings, defaults: response.defaults, state: response.state } : current);
      setQueueMessagesOpen(false);
      setQueueResult({ status: "succeeded", title: "Restart Messages Saved" });
    } catch (error) {
      setQueueMessagesError(error instanceof Error ? error.message : String(error));
    } finally {
      setQueueMessagesSaving(false);
    }
  }

  async function cancelQueueEntry(id: string) {
    if (!(await confirmAction("Cancel this queued restart? Players will not be restarted.", { title: "Cancel Restart", confirmLabel: "Cancel Restart", danger: true }))) return;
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
    if (!(await confirmAction("Restart now and skip the remaining countdown?", { title: "Restart Now", confirmLabel: "Restart Now", danger: true }))) return;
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
    if (!access.can("server:read") || !access.can("server:write-credentials")) return;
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
      const final = await waitForTaskSilently((await serverApi.saveIpChangeRestart({ enabled: requestedEnabled, intervalMinutes, notifyMinutes })).task);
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
      const final = await waitForTaskSilently((await serverApi.checkIpChangeRestartNow()).task);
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
    if (!access.can("server:read") || !access.can("server:write-config")) return;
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
      const final = await waitForTaskSilently((await serverApi.saveShutdownProtection({ enabled: requestedEnabled })).task);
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
    if (!(await confirmAction("Remove the Linux shutdown protection systemd service from this host?", { title: "Remove Shutdown Protection", confirmLabel: "Remove", danger: true }))) return;
    setShutdownProtectionResult({ status: "running", title: "Removing Shutdown Protection" });
    onError("");
    try {
      const final = await waitForTaskSilently((await serverApi.removeShutdownProtection()).task);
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
    if (!access.can("admin:transfer-settings:read")) return;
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
    if (!access.can("admin:motd:read")) return;
    const result = await adminApi.messageOfTheDay();
    setMessageOfTheDay(result.settings);
    setMessageOfTheDayOriginal(result.settings);
    setMessageOfTheDayStatus(result.status);
    setMessageOfTheDayReady(true);
  }

  async function loadPlayerAnnouncements() {
    if (!access.can("admin:announcements:read")) return;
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
    if (access.can("players:read")) playersApi.listAll().then((result) => setPlayers(result.rows || [])).catch(() => undefined);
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
    return () => {
      if (resultTimer.current) window.clearTimeout(resultTimer.current);
    };
  }, [access]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.hidden || ipChangeResult?.status === "running") return;
      loadIpChangeRestart({ showLoading: false, syncControls: false }).catch(() => undefined);
    }, 30000);
    return () => window.clearInterval(id);
  }, [access, ipChangeResult?.status]);

  useEffect(() => {
    if (!scheduleResult || scheduleResult.status === "running") return;
    const id = window.setTimeout(() => setScheduleResult(null), 10400);
    return () => window.clearTimeout(id);
  }, [scheduleResult?.status, scheduleResult?.title]);

  useEffect(() => {
    if (!scheduleVisible) return undefined;
    const id = window.setInterval(() => {
      if (document.hidden || queueResult?.status === "running") return;
      loadRestartQueue({ showLoading: false, syncControls: false }).catch(() => undefined);
      loadDeferredRestartPending().catch(() => undefined);
    }, 10000);
    return () => window.clearInterval(id);
  }, [access, scheduleVisible, queueResult?.status]);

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
      showActionResult("global", "No players are currently online.", "neutral");
      return;
    }
    if (!(await confirmAction(`Hydrate all ${targets.length} online player${targets.length === 1 ? "" : "s"}?`))) return;
    await runAdminAction("global", `Hydrating ${targets.length} online player${targets.length === 1 ? "" : "s"}`, async () => {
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
      showActionResult("global", "No players are currently online.", "neutral");
      return;
    }
    if (!(await confirmAction(`Kick ${onlineCount} online player${onlineCount === 1 ? "" : "s"}?`))) return;
    await runAdminAction("global", `Kicking ${onlineCount} online player${onlineCount === 1 ? "" : "s"}`, () => runInlineTask(() => adminApi.kickAllOnline("KICK ALL ONLINE PLAYERS")), "All online players were kicked.", "danger");
  }

  async function sendNow(action: () => Promise<void>) {
    if (sendNowInFlight.current) return;
    sendNowInFlight.current = true;
    setSendNowPending(true);
    try {
      await action();
    } finally {
      sendNowInFlight.current = false;
      setSendNowPending(false);
    }
  }

  async function sendBroadcast() {
    const submitted = broadcastDraft;
    await sendNow(() => runAdminAction("broadcast", "Sending broadcast message", async () => {
      await adminApi.broadcast(submitted.title, submitted.body, Number(submitted.duration || 30));
      setBroadcastDraft((current) => current === submitted ? { title: "", body: "", duration: "30" } : current);
      await loadHistory();
    }, "Broadcast message was sent successfully."));
  }

  async function updateMessageOfTheDay(
    pendingText: string,
    request: () => Promise<{ settings: MessageOfTheDaySettings; status: MessageOfTheDayStatus }>,
    successText: string,
    updateDraft: (current: MessageOfTheDaySettings, saved: MessageOfTheDaySettings) => MessageOfTheDaySettings
  ) {
    if (!messageOfTheDayReady || messageOfTheDaySaveInFlight.current) return;
    messageOfTheDaySaveInFlight.current = true;
    setMessageOfTheDaySaving(true);
    try {
      await runAdminAction("message-of-the-day", pendingText, async () => {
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
    return updateMessageOfTheDay("Saving Message of the Day", () => adminApi.saveMessageOfTheDay(submitted),
      submitted.enabled ? messageOfTheDaySaveConfirmation(submitted.deliveryMode) : "Message of the Day was saved successfully.",
      (current, saved) => current === submitted ? saved : current);
  }

  function toggleMessageOfTheDay(enabled: boolean) {
    const next = { ...messageOfTheDayOriginal, enabled };
    return updateMessageOfTheDay(enabled ? "Enabling Message of the Day" : "Disabling Message of the Day", () => adminApi.saveMessageOfTheDay(next),
      enabled ? messageOfTheDaySaveConfirmation(next.deliveryMode) : "Message of the Day disabled.",
      (current, saved) => ({ ...current, enabled: saved.enabled }));
  }

  async function restoreMessageOfTheDay() {
    const submitted = messageOfTheDay;
    if (!(await confirmAction("Restore the Message of the Day defaults?", { title: "Restore Message of the Day", confirmLabel: "Restore Defaults" }))) return;
    await updateMessageOfTheDay("Restoring Message of the Day", () => adminApi.restoreMessageOfTheDay(),
      "Message of the Day defaults were restored.", (current, saved) => current === submitted ? saved : current);
  }

  async function runPlayerAnnouncementsAction(pendingText: string, save: () => Promise<void>, successText: string) {
    if (playerAnnouncementsSaveInFlight.current) return;
    playerAnnouncementsSaveInFlight.current = true;
    setPlayerAnnouncementsSaving(true);
    try {
      await runAdminAction("player-announcements", pendingText, async () => {
        await save();
        await loadHistory().catch(() => undefined);
      }, successText);
    } finally {
      playerAnnouncementsSaveInFlight.current = false;
      setPlayerAnnouncementsSaving(false);
    }
  }

  async function savePlayerAnnouncements() {
    await runPlayerAnnouncementsAction("Saving player announcements", async () => {
      const result = await adminApi.savePlayerAnnouncements(playerAnnouncements);
      setPlayerAnnouncements(result.settings);
      setPlayerAnnouncementsOriginal(result.settings);
    }, "Player announcements were saved successfully.");
  }

  // Toggling saves only the enabled flag; unsaved message edits stay as a draft.
  async function togglePlayerAnnouncement(key: "joinEnabled" | "leaveEnabled", nextEnabled: boolean) {
    await runPlayerAnnouncementsAction(nextEnabled ? "Enabling player announcements" : "Disabling player announcements", async () => {
      const result = await adminApi.savePlayerAnnouncements({ ...playerAnnouncementsOriginal, [key]: nextEnabled });
      setPlayerAnnouncements((current) => ({ ...current, [key]: result.settings[key] }));
      setPlayerAnnouncementsOriginal(result.settings);
    }, nextEnabled ? "Player announcements enabled." : "Player announcements disabled.");
  }

  async function restorePlayerAnnouncements() {
    if (!(await confirmAction("Restore the join and leave announcement defaults?", { title: "Restore Player Announcements", confirmLabel: "Restore Defaults" }))) return;
    await runPlayerAnnouncementsAction("Restoring player announcements", async () => {
      const result = await adminApi.restorePlayerAnnouncements();
      setPlayerAnnouncements(result.settings);
      setPlayerAnnouncementsOriginal(result.settings);
    }, "Player announcement defaults were restored.");
  }

  async function sendMapChat() {
    const submitted = mapChatDraft;
    const target = mapChatOptions.find((option) => option.key === submitted.target) || mapChatOptions[0] || defaultMapChatOptions()[0];
    await sendNow(() => runAdminAction("map-chat", "Sending map chat message", async () => {
      await adminApi.mapChat(target.chatRegion, target.dimension, submitted.body);
      setMapChatDraft((current) => current === submitted ? { ...current, body: "" } : current);
      await loadHistory();
    }, "Map chat message was sent successfully."));
  }

  async function loadMapChatOptions() {
    if (!access.can("server:read") || !access.can("admin:map-chat")) return;
    const result = await liveMapApi.services();
    const options = await buildNamedMapChatOptions(result.rows || []);
    if (!options.length) return;
    setMapChatOptions(options);
    setMapChatDraft((current) => options.some((option) => option.key === current.target) ? current : { target: options[0].key, body: "" });
  }

  const historyRows = parseHistoryRows(history, players, "admin-tools");
  const transferBooleanRow = (key: keyof CharacterTransferSettings, label: string) => {
    const value = Boolean(transferSettings?.[key]);
    return <label className="character-transfer-row character-transfer-boolean-row">
      <span>{label}</span>
      <strong>{value ? "True" : "False"}</strong>
      <input type="checkbox" disabled={transferSaving || !access.can("admin:transfer-settings:write")} checked={value} onChange={(event) => updateTransferSetting(key, event.target.checked as CharacterTransferSettings[typeof key])} />
    </label>;
  };

  type AnnouncementStatus = { label: string; tone: "ok" | "off" | "warn" | "fail" };
  type RowToggle = { checked: boolean; label: string; disabled?: boolean; onChange: (next: boolean) => void };
  const settingsRow = (domId: string, open: boolean, onToggleOpen: () => void, title: string, summary: string, status: AnnouncementStatus, toggle: RowToggle, body: ReactNode, result?: ReactNode) =>
    <div className={`live-announcement ${open ? "open" : ""}`}>
      <div className="live-announcement-head">
        <label className={`switch-checkbox ${toggle.checked ? "enabled" : "disabled"}`}><input type="checkbox" aria-label={toggle.label} disabled={toggle.disabled} checked={toggle.checked} onChange={(event) => toggle.onChange(event.target.checked)} /><strong className="switch-state">{toggle.checked ? "ON" : "OFF"}</strong></label>
        <button type="button" className="live-announcement-summary" aria-expanded={open} aria-controls={domId} onClick={onToggleOpen}>
          <strong>{title}</strong>
          <span data-no-translate>{summary}</span>
        </button>
        <span className={`live-announcement-status tone-${status.tone}`}>{status.label}</span>
        <button type="button" className="live-announcement-chevron" aria-label={open ? "Collapse" : "Edit"} aria-expanded={open} aria-controls={domId} onClick={onToggleOpen}>{open ? <ChevronUp size={18} /> : <ChevronDown size={18} />}</button>
      </div>
      {open && <div className="live-announcement-body" id={domId}>{body}</div>}
      {result && <div className="live-announcement-result">{result}</div>}
    </div>;
  const announcementRow = (id: "motd" | "join" | "leave", title: string, summary: string, status: AnnouncementStatus, toggle: RowToggle, body: ReactNode) =>
    settingsRow(`live-announcement-${id}`, openAnnouncement === id, () => setOpenAnnouncement(openAnnouncement === id ? null : id), title, summary, status, toggle, body);
  // Rows start closed, except one whose last check failed, until the admin opens or closes one.
  const scheduleRowError: Record<ScheduleRowId, boolean> = {
    daily: Boolean(commandStatusSummary(restartSchedule).reason),
    queue: false,
    ipChange: Boolean(commandStatusSummary(ipChangeRestart).reason),
    shutdown: Boolean(commandStatusSummary(shutdownProtection).reason),
  };
  const openScheduleRowId = openScheduleRow !== undefined ? openScheduleRow : (SCHEDULE_ROW_IDS.find((id) => scheduleRowError[id]) ?? null);
  const scheduleRow = (id: ScheduleRowId, title: string, summary: string, status: AnnouncementStatus, toggle: RowToggle, body: ReactNode, result?: ReactNode) =>
    settingsRow(`restart-schedule-${id}`, openScheduleRowId === id, () => setOpenScheduleRow(openScheduleRowId === id ? null : id), title, summary, status, toggle, body, result);
  const savedRestartTime = restartScheduleValues.restart_time && restartScheduleValues.restart_time !== "unset" ? toHourMinuteTime(restartScheduleValues.restart_time) : "";
  const savedRestartNotify = String(restartScheduleValues.notify_players_before || "").match(/\d+/)?.[0] || "";
  const dailyDirty = scheduleLoaded && ((savedRestartTime !== "" && restartTime !== savedRestartTime) || (savedRestartNotify !== "" && restartNotifyMinutes !== savedRestartNotify));
  const dailySummary = `Daily at ${savedRestartTime || restartTime} · ${savedRestartNotify || restartNotifyMinutes} min notice`;
  const dailyStatus: AnnouncementStatus = dailyDirty ? { label: "Unsaved", tone: "warn" }
    : scheduleRowError.daily ? { label: "Failed", tone: "fail" }
    : !scheduleLoaded ? { label: "Checking", tone: "off" }
    : scheduleDisplayActive ? { label: "Enabled", tone: "ok" } : { label: "Disabled", tone: "off" };
  const savedCheckpoints = queueSettings ? queueSettings.broadcastCheckpoints.join(", ") : "";
  const queueDirty = Boolean(queueSettings) && (queueCountdownMinutes !== String(Math.round(queueSettings?.defaultCountdownMinutes ?? 0)) || normalizeCheckpointList(queueCheckpoints) !== savedCheckpoints);
  const queueSummary = queueSettings ? `${Math.round(queueSettings.defaultCountdownMinutes)} min countdown · warnings at ${savedCheckpoints || "none"}${savedCheckpoints ? " min" : ""}` : "";
  const queueRowStatus: AnnouncementStatus = queueDirty ? { label: "Unsaved", tone: "warn" }
    : queueEntries.some((entry) => entry.status === "restarting") ? { label: "Restarting", tone: "warn" }
    : queueEntries.length ? { label: "Queued", tone: "warn" }
    : !queueLoaded ? { label: "Checking", tone: "off" }
    : queueEnabled ? { label: "Enabled", tone: "ok" } : { label: "Disabled", tone: "off" };
  const savedIpInterval = String(ipChangeValues.check_interval || "").match(/\d+/)?.[0] || "";
  const savedIpNotify = String(ipChangeValues.in_game_notice || "").match(/\d+/)?.[0] || "";
  const ipChangeDirty = ipChangeLoaded && ((savedIpInterval !== "" && ipChangeIntervalMinutes !== savedIpInterval) || (savedIpNotify !== "" && ipChangeNotifyMinutes !== savedIpNotify));
  const ipChangeSummary = `Every ${savedIpInterval || ipChangeIntervalMinutes} min · last IP ${ipChangeValues.last_known_public_ip || "unavailable"}`;
  const ipChangeRowStatus: AnnouncementStatus = ipChangeDirty ? { label: "Unsaved", tone: "warn" }
    : scheduleRowError.ipChange ? { label: "Failed", tone: "fail" }
    : !ipChangeLoaded ? { label: "Checking", tone: "off" }
    : ipChangeDisplayActive ? { label: "Enabled", tone: "ok" } : { label: "Disabled", tone: "off" };
  const shutdownSummary = `systemd ${shutdownProtectionServiceLabel.toLowerCase()} · ${shutdownProtectionValues.timeout || "240 seconds"} timeout`;
  const shutdownRowStatus: AnnouncementStatus = scheduleRowError.shutdown ? { label: "Failed", tone: "fail" }
    : !shutdownProtectionLoaded ? { label: "Checking", tone: "off" }
    : shutdownProtectionDisplayActive ? { label: "Enabled", tone: "ok" } : { label: "Disabled", tone: "off" };
  const motdStatus: AnnouncementStatus = messageOfTheDayDirty ? { label: "Unsaved", tone: "warn" }
    : messageOfTheDayStatus.lastScanError ? { label: "Failed", tone: "fail" }
    : !messageOfTheDay.enabled ? { label: "Disabled", tone: "off" }
    : messageOfTheDayStatus.lastAttemptAt ? (messageOfTheDayStatus.lastFailed > 0 ? { label: "Failed", tone: "fail" } : { label: "Sent", tone: "ok" })
    : { label: "Enabled", tone: "ok" };
  const announcementStatus = (enabled: boolean, messageKey: "joinMessage" | "leaveMessage"): AnnouncementStatus =>
    playerAnnouncements[messageKey] !== playerAnnouncementsOriginal[messageKey] ? { label: "Unsaved", tone: "warn" }
    : enabled ? { label: "Enabled", tone: "ok" } : { label: "Disabled", tone: "off" };

  const shows = adminTabs.shows;
  return <LayoutZone page="Admin Tools" className="panel admin-tools-panel">
    <h2 className="wide">Admin Tools</h2>
    {!adminTabs.layoutEditMode && <PageTabBar tabs={adminTabs.tabs} active={adminTabs.active} onSelect={adminTabs.select} label="Admin Tools sections" idPrefix="admin-tools-tab" />}
    {shows("admin.liveTools") && <PermissionGate anyOf={ADMIN_TOOLS_TAB_ACTIONS.live}><LayoutWidget id="admin.liveTools" widgetTitle="Live Tools">
      <div className="global-live-tools">
        <section className="live-player-actions" aria-labelledby="live-player-actions-title">
          <div className="live-player-action-row">
            <h4 id="live-player-actions-title" className="live-tool-section-title">Player Actions</h4>
            <PermissionGate anyOf={["players:kick-all", "players:give-item"]}><div className="action-line">
              <PermissionGate action="players:give-item"><button type="button" className="success" onClick={() => run(hydrateOnlinePlayers)}>Hydrate All</button></PermissionGate>
              <PermissionGate action="players:kick-all"><button type="button" className="danger" onClick={() => run(kickAllPlayers)}>Kick All</button></PermissionGate>
            </div></PermissionGate>
          </div>
          <InlineActionResult result={actionResult} resultKey="global" />
        </section>
        <nav className="live-tools-nav" aria-label="Live Tools Sections">
          {visibleLiveToolGroups.map(({ id, label, icon: Icon }) => <button type="button" key={id} aria-pressed={activeLiveTool === id}
            aria-controls={`live-tools-${id}`} onClick={() => setLiveTool(id)}>
            <Icon size={17} aria-hidden="true" />
            <span>{label}</span>
          </button>)}
        </nav>
        <div className="live-tools-group" id="live-tools-private" hidden={activeLiveTool !== "private"}>
          <PermissionGate action="admin:player-login-messages:read"><PlayerLoginMessages active={activeLiveTool === "private"} onAccessDenied={hidePrivateMessages} /></PermissionGate>
        </div>
        <div className="live-tools-group" id="live-tools-announcements" hidden={activeLiveTool !== "announcements"}>
          <section className="live-announcements" aria-label="Announcements">
            <InlineActionResult result={actionResult} resultKey="message-of-the-day" />
            <InlineActionResult result={actionResult} resultKey="player-announcements" />
            {access.can("admin:motd:read") && announcementRow("motd", "Message of the Day", messageOfTheDay.message, motdStatus,
              { checked: messageOfTheDay.enabled, label: "Message of the Day", disabled: !access.can("admin:motd:write") || !messageOfTheDayReady || messageOfTheDaySaving, onChange: (next) => run(() => toggleMessageOfTheDay(next)) },
              <>
                <p className="muted">Private message shown {messageOfTheDayDeliveryDescription(messageOfTheDay.deliveryMode)}. Use <code>{"{playerName}"}</code> for the character's name.</p>
                {messageOfTheDayStatus.lastScanError && <p className="danger-note">Last MOTD scan was interrupted: {messageOfTheDayStatus.lastScanAt ? new Date(messageOfTheDayStatus.lastScanAt).toLocaleString() : "time unavailable"} ({messageOfTheDayStatus.lastScanError}). It will retry automatically.</p>}
                {messageOfTheDayStatus.lastAttemptAt && <p className={messageOfTheDayStatus.lastFailed > 0 ? "danger-note" : "muted"}>Last delivery attempt: {new Date(messageOfTheDayStatus.lastAttemptAt).toLocaleString()} — sent {messageOfTheDayStatus.lastSent}, failed {messageOfTheDayStatus.lastFailed}{messageOfTheDayStatus.lastError ? ` (${messageOfTheDayStatus.lastError})` : ""}.</p>}
                <PermissionFields writeAction="admin:motd:write"><div className="live-field">
                  <span className="live-field-label">Delivery</span>
                  <SegmentedControl name="live-motd-delivery" ariaLabel="Delivery" value={messageOfTheDay.deliveryMode} onChange={(value) => setMessageOfTheDay((current) => ({ ...current, deliveryMode: value }))} options={[{ value: "login", label: "Once Per Login" }, { value: "daily", label: "Once Per Day" }, { value: "map", label: "Every Map Transfer" }]} disabled={!messageOfTheDayReady} />
                </div>
                <label className="broadcast-message">Message<textarea rows={3} value={messageOfTheDay.message} disabled={!messageOfTheDayReady} onChange={(event) => setMessageOfTheDay((current) => ({ ...current, message: event.target.value }))} placeholder="Message shown to players" /></label></PermissionFields>
                <div className="broadcast-controls-row">
                  <PermissionGate action="admin:motd:write"><button disabled={!messageOfTheDayReady || messageOfTheDaySaving || !messageOfTheDayDirty} onClick={() => run(saveMessageOfTheDay)}>Save MOTD</button></PermissionGate>
                  <PermissionGate action="admin:motd:write"><button disabled={!messageOfTheDayReady || messageOfTheDaySaving} onClick={() => run(restoreMessageOfTheDay)}>Restore Defaults</button></PermissionGate>
                </div>
              </>)}
            {access.can("admin:announcements:read") && announcementRow("join", "Join Message", playerAnnouncements.joinMessage, announcementStatus(playerAnnouncements.joinEnabled, "joinMessage"),
              { checked: playerAnnouncements.joinEnabled, label: "Enable Join Announcements", disabled: playerAnnouncementsSaving || !access.can("admin:announcements:write"), onChange: (next) => run(() => togglePlayerAnnouncement("joinEnabled", next)) },
              <>
                <PermissionFields writeAction="admin:announcements:write"><label className="broadcast-message">Join Message<textarea rows={2} disabled={playerAnnouncementsSaving} value={playerAnnouncements.joinMessage} onChange={(event) => setPlayerAnnouncements((current) => ({ ...current, joinMessage: event.target.value }))} placeholder={DEFAULT_PLAYER_JOIN_MESSAGE} /></label></PermissionFields>
                <div className="broadcast-controls-row">
                  <PermissionGate action="admin:announcements:write"><button disabled={playerAnnouncementsSaving || !playerAnnouncementsDirty} onClick={() => run(savePlayerAnnouncements)}>Save</button></PermissionGate>
                  <PermissionGate action="admin:announcements:write"><button disabled={playerAnnouncementsSaving} onClick={() => run(restorePlayerAnnouncements)}>Restore Defaults</button></PermissionGate>
                </div>
              </>)}
            {access.can("admin:announcements:read") && announcementRow("leave", "Leave Message", playerAnnouncements.leaveMessage, announcementStatus(playerAnnouncements.leaveEnabled, "leaveMessage"),
              { checked: playerAnnouncements.leaveEnabled, label: "Enable Leave Announcements", disabled: playerAnnouncementsSaving || !access.can("admin:announcements:write"), onChange: (next) => run(() => togglePlayerAnnouncement("leaveEnabled", next)) },
              <>
                <PermissionFields writeAction="admin:announcements:write"><label className="broadcast-message">Leave Message<textarea rows={2} disabled={playerAnnouncementsSaving} value={playerAnnouncements.leaveMessage} onChange={(event) => setPlayerAnnouncements((current) => ({ ...current, leaveMessage: event.target.value }))} placeholder={DEFAULT_PLAYER_LEAVE_MESSAGE} /></label></PermissionFields>
                <div className="broadcast-controls-row">
                  <PermissionGate action="admin:announcements:write"><button disabled={playerAnnouncementsSaving || !playerAnnouncementsDirty} onClick={() => run(savePlayerAnnouncements)}>Save</button></PermissionGate>
                  <PermissionGate action="admin:announcements:write"><button disabled={playerAnnouncementsSaving} onClick={() => run(restorePlayerAnnouncements)}>Restore Defaults</button></PermissionGate>
                </div>
              </>)}
          </section>
        </div>
        <div className="live-tools-group" id="live-tools-broadcasts" hidden={activeLiveTool !== "broadcasts"}>
          <PermissionGate anyOf={["admin:broadcast", "admin:map-chat"]}><section className="broadcast-line live-compose">
            <h4 className="live-tool-section-title">Send Now</h4>
            {canBroadcast && canMapChat && <SegmentedControl name="live-compose-style" ariaLabel="Send Now" value={composeStyle} onChange={setComposeStyle} options={[{ value: "broadcast", label: "Server Broadcast" }, { value: "mapChat", label: "Map Chat" }]} />}
            {activeComposeStyle === "broadcast" ? <>
              <label className="broadcast-title">Broadcast Title<input value={broadcastDraft.title} onChange={(event) => setBroadcastDraft({ ...broadcastDraft, title: event.target.value })} placeholder="Title shown in-game" /></label>
              <label className="broadcast-message">Broadcast Body<textarea rows={3} value={broadcastDraft.body} onChange={(event) => setBroadcastDraft({ ...broadcastDraft, body: event.target.value })} placeholder="Message shown to online players" /></label>
              <div className="broadcast-controls-row">
                <label className="inline-field">Duration Seconds<input type="number" min="1" max="3600" value={broadcastDraft.duration} onChange={(event) => setBroadcastDraft({ ...broadcastDraft, duration: event.target.value })} /></label>
                <PermissionGate action="admin:broadcast"><button disabled={sendNowPending} onClick={() => run(sendBroadcast)}>Send Broadcast</button></PermissionGate>
                <InlineActionResult result={actionResult} resultKey="broadcast" />
              </div>
            </> : <>
              <label className="broadcast-title">Choose Map<select value={mapChatDraft.target} onChange={(event) => setMapChatDraft({ target: event.target.value, body: "" })}>
                {mapChatOptions.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
              </select></label>
              <label className="broadcast-message">Message<textarea rows={3} value={mapChatDraft.body} onChange={(event) => setMapChatDraft({ ...mapChatDraft, body: event.target.value })} placeholder="Message shown in this map chat" /></label>
              <div className="broadcast-controls-row">
                <PermissionGate action="admin:map-chat"><button disabled={sendNowPending} onClick={() => run(sendMapChat)}>Send Message</button></PermissionGate>
                <InlineActionResult result={actionResult} resultKey="map-chat" />
              </div>
            </>}
          </section></PermissionGate>
          <PermissionGate action="admin:map-chat"><section className="broadcast-line map-chat-line">
            <ScheduledMapMessages mapOptions={mapChatOptions} confirmAction={confirmAction} onDelivery={() => loadHistory()} />
          </section></PermissionGate>
        </div>
      </div>
    </LayoutWidget></PermissionGate>}
    {shows("admin.schedule") && <PermissionGate anyOf={ADMIN_TOOLS_TAB_ACTIONS.schedule}><LayoutWidget id="admin.schedule" widgetTitle="Schedule Server Restart & Queue">
    <div className="playerAdmin_box admin-tools-section">
        {queueEntries.length > 0 && <div className="restart-queue-active">{queueEntries.map((entry) => {
          const restartAtMs = Number(entry.restartAt) || (queueNow + Math.max(0, Number(entry.remainingSeconds) || 0) * 1000);
          const remainingSeconds = entry.status === "restarting" ? 0 : Math.max(0, Math.round((restartAtMs - queueNow) / 1000));
          const nextCheckpoint = nextQueueCheckpoint(queueSettings?.broadcastCheckpoints || [], entry.sentCheckpoints || [], remainingSeconds);
          const header = entry.target === "battlegroup"
            ? "Battlegroup Restart · All Maps"
            : entry.target === "service"
              ? `Service Restart · ${entry.mapLabel}`
              : `Map Restart · ${entry.mapLabel}`;
          const subtext = entry.status === "restarting"
            ? "Restart in progress · maps are cycling."
            : nextCheckpoint != null
              ? `Next in-game warning at ${nextCheckpoint} min remaining.`
              : "All warnings sent · restart imminent.";
          const warningsSent = (entry.sentCheckpoints || []).length ? `${entry.sentCheckpoints.join(", ")} min` : "None";
          return <div key={entry.id} className="restart-queue-banner">
            <div className="panel-title schedule-panel-title"><h4>{header}</h4><strong className="switch-state" style={{ marginLeft: "auto", fontVariantNumeric: "tabular-nums", fontSize: "1.05rem" }}>{entry.status === "restarting" ? "Restarting" : formatCountdownClock(remainingSeconds)}</strong></div>
            <p className="muted">{subtext}</p>
            <KeyValueGrid items={[["Players Online", queuePlayersLabel], ["Warnings Sent", warningsSent], ["Requested By", entry.requestedBy || "Unknown"]]} />
            <div className="action-line schedule-action-line">
              <PermissionGate action="server:restart"><button disabled={entry.status === "restarting"} onClick={() => restartQueueEntryNow(entry.id)}>Restart Now</button></PermissionGate>
              <PermissionGate action="server:restart"><button className="danger" disabled={entry.status === "restarting"} onClick={() => cancelQueueEntry(entry.id)}>Cancel Restart</button></PermissionGate>
            </div>
          </div>;
        })}</div>}
        <div className="live-announcements restart-schedule-rows">
          {access.can("server:write-config") && scheduleRow("daily", "Daily Restart", dailySummary, dailyStatus,
            { checked: restartEnabled, label: "Service Status", disabled: scheduleLoading || scheduleSaving, onChange: (next) => run(() => saveSchedule(next)) },
            <>
              <KeyValueGrid items={[["Current Status", scheduleStatusLabel], ["Restart Time (Local Server Time)", toHourMinuteTime(restartScheduleValues.restart_time || restartTime)], ["In-Game Notice Before", `${restartNotifyMinutes} minutes`], ["Timer", scheduleDisplayTimerLabel]]} />
              {commandStatusSummary(restartSchedule).reason && <p className="danger-note">{commandStatusSummary(restartSchedule).reason}</p>}
              <div className="action-line schedule-action-line">
                <label className="compact-select">Daily Restart Time<input type="time" step="60" pattern="[0-2][0-9]:[0-5][0-9]" disabled={scheduleSaving} value={restartTime} onChange={(event) => setRestartTime(sanitizeTimeInput(event.target.value))} placeholder="05:00" /></label>
                <label className="compact-select schedule-notify-field">In-Game Notice Before (Min)<input type="number" min="1" max="1440" step="1" disabled={scheduleSaving} value={restartNotifyMinutes} onChange={(event) => setRestartNotifyMinutes(event.target.value)} /></label>
                <button disabled={scheduleSaving || scheduleLoading} onClick={() => saveSchedule()}>Save Schedule</button>
              </div>
            </>,
            scheduleResult && <span className={`inline-task-result result-${scheduleResult.status === "succeeded" ? "ok" : scheduleResult.status === "failed" ? "fail" : "running"}`}><strong className={scheduleResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(scheduleResult.title, scheduleResult.status === "running")}</strong></span>)}
          {access.any(["server:restart", "server:write-config"]) && scheduleRow("queue", "Restart Queue", queueSummary, queueRowStatus,
            { checked: queueEnabled, label: "Queue Status", disabled: queueLoading || queueSaving || !access.can("server:write-config"), onChange: (next) => run(() => saveRestartQueue(next)) },
            <>
              <p className="muted">When enabled and players are online, restart requests hold in a countdown queue with in-game warnings before the server cycles. Restarts requested while no players are online run immediately.</p>
              {!queueEntries.length && <KeyValueGrid items={[["Current Status", queueStatusLabel], ["Players Online", queuePlayersLabel], ["Active Queue", "None"], ["Default Countdown", queueDefaultCountdownLabel], ["Broadcast At", queueCheckpointsLabel], ["Settings Pending", deferredRestartPending.pending ? `Yes — ${deferredRestartPending.label || "settings"} awaiting restart` : "No"]]} />}
              <PermissionGate action="server:write-config"><div className="action-line schedule-action-line">
                <label className="compact-select schedule-notify-field">Default Countdown (Min)<input type="number" min="1" max="1440" step="1" disabled={queueSaving} value={queueCountdownMinutes} onChange={(event) => setQueueCountdownMinutes(event.target.value)} /></label>
                <label className="compact-select schedule-checkpoints-field">Broadcast Checkpoints (Min)<input type="text" disabled={queueSaving} value={queueCheckpoints} onChange={(event) => setQueueCheckpoints(event.target.value)} placeholder="15, 10, 5, 1" /></label>
                <button disabled={queueSaving || queueLoading} onClick={() => saveRestartQueue()}>Save Queue</button>
                <button disabled={queueLoading || !queueSettings} onClick={() => setQueueMessagesOpen(true)}>Edit Messages</button>
              </div></PermissionGate>
            </>,
            queueResult && <span className={`inline-task-result result-${queueResult.status === "succeeded" ? "ok" : queueResult.status === "failed" ? "fail" : "running"}`}><strong className={queueResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(queueResult.title, queueResult.status === "running")}</strong></span>)}
          {access.can("server:write-credentials") && scheduleRow("ipChange", "Restart On Public IP Change", ipChangeSummary, ipChangeRowStatus,
            { checked: ipChangeEnabled, label: "IP Monitor", disabled: ipChangeLoading || ipChangeSaving, onChange: (next) => run(() => saveIpChangeRestart(next)) },
            <>
              <KeyValueGrid items={[["Current Status", ipChangeStatusLabel], ["Check Interval", `${ipChangeIntervalMinutes} minutes`], ["In-Game Notice", `${ipChangeNotifyMinutes} minutes`], ["Last Public IP", ipChangeValues.last_known_public_ip || "Unavailable"], ["Last Check", ipChangeValues.last_check || "Unavailable"], ["Last Restart", ipChangeValues.last_restart || "Unavailable"], ["Timer", ipChangeDisplayTimerLabel]]} />
              {commandStatusSummary(ipChangeRestart).reason && <p className="danger-note">{commandStatusSummary(ipChangeRestart).reason}</p>}
              <p className="muted">For public servers on dynamic IPs. When the public IP changes, the console updates SERVER_IP and restarts the console so the new address is advertised.</p>
              <div className="action-line schedule-action-line">
                <label className="compact-select schedule-notify-field">Check Every (Min)<input type="number" min="1" max="1440" step="1" disabled={ipChangeSaving} value={ipChangeIntervalMinutes} onChange={(event) => setIpChangeIntervalMinutes(event.target.value)} /></label>
                <label className="compact-select schedule-notify-field">In-Game Notice (Min)<input type="number" min="0" max="60" step="1" disabled={ipChangeSaving} value={ipChangeNotifyMinutes} onChange={(event) => setIpChangeNotifyMinutes(event.target.value)} /></label>
                <button disabled={ipChangeSaving || ipChangeLoading} onClick={() => saveIpChangeRestart()}>Save IP Monitor</button>
                <button disabled={ipChangeSaving || ipChangeLoading} onClick={() => checkIpChangeNow()}>Check Now</button>
              </div>
            </>,
            ipChangeResult && <span className={`inline-task-result result-${ipChangeResult.status === "succeeded" ? "ok" : ipChangeResult.status === "failed" ? "fail" : "running"}`}><strong className={ipChangeResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(ipChangeResult.title, ipChangeResult.status === "running")}</strong></span>)}
          {access.can("server:write-config") && scheduleRow("shutdown", "Host Shutdown Protection", shutdownSummary, shutdownRowStatus,
            { checked: shutdownProtectionEnabled, label: "Clean Stop", disabled: shutdownProtectionLoading || shutdownProtectionSaving, onChange: (next) => run(() => saveShutdownProtection(next)) },
            <>
              <KeyValueGrid items={[["Current Status", shutdownProtectionStatusLabel], ["Systemd Service", shutdownProtectionServiceLabel], ["Systemd Enabled", shutdownProtectionEnabledValue ? formatTimerStatus(shutdownProtectionEnabledValue) : "Not Installed"], ["Timeout", shutdownProtectionValues.timeout || "240 seconds"]]} />
              {commandStatusSummary(shutdownProtection).reason && <p className="danger-note">{commandStatusSummary(shutdownProtection).reason}</p>}
              <p className="muted">Optional Linux host integration. When the host shuts down or reboots, systemd runs the console clean-stop flow before Docker terminates containers. This is not required for Unraid, WSL, or custom environments that manage shutdown another way.</p>
              {shutdownProtectionInstalled && <div className="action-line schedule-action-line">
                <button className="danger" disabled={shutdownProtectionSaving || shutdownProtectionLoading} onClick={() => removeShutdownProtection()}>Remove Service</button>
              </div>}
              {shutdownProtectionResult?.status === "failed" && shutdownProtectionValues.manual_install_command && <p className="danger-note">If automatic install is not available in this environment, run this on the Linux host: <code>{shutdownProtectionValues.manual_install_command}</code></p>}
            </>,
            shutdownProtectionResult && <span className={`inline-task-result result-${shutdownProtectionResult.status === "succeeded" ? "ok" : shutdownProtectionResult.status === "failed" ? "fail" : "running"}`}><strong className={shutdownProtectionResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(shutdownProtectionResult.title, shutdownProtectionResult.status === "running")}</strong></span>)}
        </div>
        {access.can("server:write-config") && queueMessagesOpen && queueSettings && restartQueue?.defaults && <RestartMessagesModal
          messages={queueSettings.messages}
          defaults={restartQueue.defaults.messages}
          durationSec={queueSettings.broadcastDurationSec}
          defaultDurationSec={restartQueue.defaults.broadcastDurationSec}
          saving={queueMessagesSaving}
          error={queueMessagesError}
          onSave={saveRestartMessages}
          onClose={() => { setQueueMessagesOpen(false); setQueueMessagesError(""); }}
        />}
    </div>
    </LayoutWidget></PermissionGate>}
    {shows("admin.transfer") && <PermissionGate action="admin:transfer-settings:read"><LayoutWidget id="admin.transfer" widgetTitle="Character Transfer Settings">
    <div className="playerAdmin_box admin-tools-section">
        {transferDirty && <p className="dirty-note">Unsaved changes: Character Transfer Settings</p>}
        <p className="muted">Saving applies these transfer rules immediately without restarting Director or game maps. Settings are also saved for future starts.</p>
        {transferNeedsApply && !transferSaving && !transferDirty && <p className="dirty-note">Live settings are not confirmed. Save to apply the saved settings again.</p>}
        {transferSettings && <div className="character-transfer-grid">
          {transferBooleanRow("ShouldDeleteOriginCharactersDuringTransfers", "Delete origin character after transfer")}
          <label className="character-transfer-row"><span>Incoming character transfer policy</span><select disabled={transferSaving || !access.can("admin:transfer-settings:write")} value={transferSettings.IncomingCharacterTransfers} onChange={(event) => updateTransferSetting("IncomingCharacterTransfers", Number(event.target.value))}>{transferPolicies.map((policy) => <option key={policy.value} value={policy.value}>{policy.label}</option>)}</select><span className="character-transfer-spacer" /></label>
          {transferBooleanRow("AcceptOutgoingCharacterTransfers", "Accept outgoing character transfers")}
          <label className="character-transfer-row"><span>Export timeout, seconds</span><input type="number" min="1" step="1" disabled={transferSaving || !access.can("admin:transfer-settings:write")} value={transferSettings.ExportCharacterTimeout} onChange={(event) => updateTransferSetting("ExportCharacterTimeout", Number(event.target.value))} /><span className="character-transfer-spacer" /></label>
          <label className="character-transfer-row"><span>Import timeout, seconds</span><input type="number" min="1" step="1" disabled={transferSaving || !access.can("admin:transfer-settings:write")} value={transferSettings.ImportCharacterTimeout} onChange={(event) => updateTransferSetting("ImportCharacterTimeout", Number(event.target.value))} /><span className="character-transfer-spacer" /></label>
          {transferBooleanRow("FreeToTransferCharactersFrom", "Free transfers from this server")}
          {transferBooleanRow("FreeToTransferCharactersTo", "Free transfers to this server")}
          <label className="character-transfer-row"><span>Validate-before-import timeout, seconds</span><input type="number" min="1" step="1" disabled={transferSaving || !access.can("admin:transfer-settings:write")} value={transferSettings.ValidateBeforeImportCharacterTimeout} onChange={(event) => updateTransferSetting("ValidateBeforeImportCharacterTimeout", Number(event.target.value))} /><span className="character-transfer-spacer" /></label>
          {transferBooleanRow("ForceIsWorldClosed", "Force world closed")}
          {transferBooleanRow("ForceIsWorldClosingSoon", "Force world closing soon")}
        </div>}
        <div className="action-line schedule-action-line">
          <PermissionGate action="admin:transfer-settings:write"><button disabled={transferLoading || transferSaving || !transferSettings || (!transferDirty && !transferNeedsApply)} onClick={() => saveTransferSettings()}>Save</button></PermissionGate>
          <PermissionGate action="admin:transfer-settings:write"><button disabled={transferLoading || transferSaving || !transferDefaults} onClick={() => restoreTransferDefaults()}>Restore Defaults</button></PermissionGate>
          {transferResult && <span className={`inline-task-result result-${transferResult.status === "succeeded" ? "ok" : transferResult.status === "failed" ? "fail" : "running"}`}>
            <strong className={transferResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(transferResult.title, transferResult.status === "running")}</strong>
          </span>}
        </div>
        {transferResult?.status === "failed" && transferResult.details && <p className="danger-note" role="alert">{transferResult.details}</p>}
    </div>
    </LayoutWidget></PermissionGate>}
    {shows("admin.history") && <PermissionGate action="admin:history:read"><LayoutWidget id="admin.history" widgetTitle="Admin Command History">
    <div className="playerAdmin_box admin-tools-section admin-history-panel">
      <div className="admin-history-content">
        {historyRows.length > 0 && <div className="action-row admin-history-actions"><PermissionGate action="admin:history:clear"><button onClick={() => run(clearHistory)}>Clear</button></PermissionGate></div>}
        {historyRows.length ? <div className="admin-history-table"><DataTable rows={historyRows} columns={["time", "action", "target", "status", "summary"]} tableClassName="admin-history-grid" /></div> : <div className="admin-history-empty">Command history will appear here after an admin action runs.</div>}
        {history && <TechnicalDetails title="Advanced history output" text={history} />}
      </div>
    </div>
    </LayoutWidget></PermissionGate>}
  </LayoutZone>;
}

function formatResultTitle(value: unknown, pending = false) {
  return formatUiSentence(value, pending);
}

function parseKeyValueText(text: string) {
  const out: Record<string, string> = {};
  for (const rawLine of stripAnsi(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = line.match(/^([^:=]{2,80}):\s*(.*)$/);
    if (!match) continue;
    out[match[1].trim().toLowerCase().replace(/\s+/g, "_")] = match[2].trim();
  }
  return out;
}

type ScheduleRowId = "daily" | "queue" | "ipChange" | "shutdown";
const SCHEDULE_ROW_IDS: ScheduleRowId[] = ["daily", "queue", "ipChange", "shutdown"];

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

async function waitForTaskSilently(task: Task) {
  let current = task;
  for (let i = 0; i < 180 && !isTerminalTask(current.status); i += 1) {
    await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 1000));
    current = (await setupApi.task(current.id)).task;
  }
  return current;
}

function isTerminalTask(status: string) {
  return ["succeeded", "failed", "cancelled"].includes(status);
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
