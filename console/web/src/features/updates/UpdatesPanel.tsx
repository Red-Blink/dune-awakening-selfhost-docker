import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, CircleAlert, CircleCheck, Copy, Download, ExternalLink, Gamepad2, LogIn, LogOut, RefreshCw, RotateCcw, ShieldCheck, SquareTerminal, Wrench } from "lucide-react";
import { copyText } from "../../lib/clipboard";
import { fetchConsoleAuthState } from "../../api/client";
import { setupApi, type Task } from "../../api/setup";
import { updatesApi, type QaBuild, type QaStatus, type StackUpdateProgress as StackUpdateRunProgress } from "../../api/updates";
import { StatusPill } from "../../components/common/DisplayPrimitives";
import { formatUiSentence, stripAnsi } from "../../lib/display";
import { conciseTaskError } from "../../lib/taskDisplay";
import { AutoGameUpdates } from "./AutoGameUpdates";
import { UpdateHandoff } from "./UpdateHandoff";
import {
  canApplyUpdateStatus,
  gameAssetsMissing,
  gameUpdateBlockReason,
  firstVersionMatch,
  formatStackVersionLabel,
  GAME_UPDATE_TASK_KEY,
  loadPersistedUpdateTask,
  normalizeUpdateVersion,
  sameUpdateVersion,
  parseUpdateTask,
  persistUpdateTask,
  stackReleaseNotesUrl,
  STACK_UPDATE_TASK_KEY,
  UPDATE_RESULT_DISMISS_MS,
  updateDisplayValue,
  withInstalledVersion
} from "./updateUtils";

const STACK_UPDATE_REFRESH_SECONDS = 5;
type ConsoleUpdateTask = Task & { failureProgress?: Pick<StackUpdateRunProgress, "percent" | "events"> };
const STACK_UPDATE_EXPECTED_VERSION_KEY = "arrakis.stackUpdateExpectedVersion";

type UpdatesPanelProps = {
  // Incremented by a failure elsewhere that needs the game files installed.
  // 0 means nothing has asked, so a fresh mount never auto-starts a download.
  installGameFilesRequest?: number;
  onInstallGameFilesHandled?: () => void;
  // Keeps the sidebar version badge in step with checks made here.
  onStackStatus?: (status: Record<string, string>) => void;
  installedConsoleVersion?: string;
  confirmAction: (message: string) => Promise<boolean>;
  waitForTask: (task: Task) => Promise<Task>;
  parseKeyValueText: (text: string) => Record<string, string>;
  formatTimerStatus: (value: string) => string;
  commandStatusSummary: (result: { stdout?: string; stderr?: string; exitCode?: number } | null) => { status: string; reason: string };
  taskTechnicalDetails: (task: Task) => string;
  formatResultTitle: (value: unknown, pending?: boolean) => string;
  formatResultMessage: (value: unknown) => string;
};

export function UpdatesPanel({
  installGameFilesRequest = 0,
  onInstallGameFilesHandled,
  onStackStatus,
  installedConsoleVersion = "",
  confirmAction,
  waitForTask,
  parseKeyValueText,
  formatTimerStatus,
  commandStatusSummary,
  taskTechnicalDetails,
  formatResultTitle,
  formatResultMessage
}: UpdatesPanelProps) {
  const [gameUpdateTask, setGameUpdateTask] = useState<Task | null>(() => loadPersistedUpdateTask(GAME_UPDATE_TASK_KEY));
  const [stackUpdateTask, setStackUpdateTask] = useState<ConsoleUpdateTask | null>(() => loadPersistedUpdateTask(STACK_UPDATE_TASK_KEY));
  const [gameStatus, setGameStatus] = useState<Record<string, string>>(() => gameUpdateTask && !isTerminalTask(gameUpdateTask.status) ? { status: "Updating", current: "", latest: "", reason: "Game update is running." } : { status: "Not checked", current: "", latest: "", reason: "" });
  const [stackStatus, setStackStatus] = useState<Record<string, string>>(() => stackUpdateTask && !isTerminalTask(stackUpdateTask.status) ? { status: "Updating", current: "", latest: "", reason: "Console update is running." } : { status: "Not checked", current: "", latest: "", reason: "" });
  const [gameRepairing, setGameRepairing] = useState(false);
  const [gameRepairError, setGameRepairError] = useState("");
  const mountedRef = useRef(true);
  const [stackUpdateNow, setStackUpdateNow] = useState(() => Date.now());
  const [stackUpdateExpectedVersion, setStackUpdateExpectedVersion] = useState(() => loadStackUpdateExpectedVersion());
  const [stackUpdateReadyAt, setStackUpdateReadyAt] = useState<number | null>(null);
  const [stackHelperProgress, setStackHelperProgress] = useState<StackUpdateRunProgress | null>(null);
  const [qaStatus, setQaStatus] = useState<QaStatus | null>(null);
  const [qaBuild, setQaBuild] = useState<QaBuild | null>(null);
  const [qaBusy, setQaBusy] = useState(false);
  const [qaError, setQaError] = useState("");
  const [lastChecked, setLastChecked] = useState<Date | null>(null);

  async function checkGame(options: { fresh?: boolean } = {}) {
    setGameStatus({ status: "Checking...", current: "", latest: "", reason: "" });
    const final = await waitForTask((await updatesApi.checkGame(options)).task);
    setGameStatus(parseUpdateTask(final));
    setLastChecked(new Date());
  }

  async function refreshGameStatus(options: { fresh?: boolean } = {}) {
    try {
      await checkGame(options);
    } catch (error) {
      setGameStatus({ status: "Check Failed", current: "", latest: "", reason: error instanceof Error ? error.message : String(error) });
    }
  }

  async function checkStack() {
    setStackStatus({ status: "Checking...", current: "", latest: "", reason: "" });
    const final = await waitForTask((await updatesApi.checkStack()).task);
    const parsed = parseUpdateTask(final);
    setStackStatus(parsed);
    setLastChecked(new Date());
    if (parsed.current || parsed.latest) onStackStatus?.(parsed);
  }

  async function refreshStackStatus() {
    try {
      await checkStack();
    } catch (error) {
      setStackStatus({ status: "Check Failed", current: "", latest: "", reason: error instanceof Error ? error.message : String(error) });
    }
  }

  async function applyGameUpdate() {
    if (!(await confirmAction("Apply the game server update now? The game servers stop during the update, and online players are disconnected."))) return;
    await startGameUpdate();
  }

  async function startGameUpdate() {
    setGameRepairError("");
    const response = await updatesApi.applyGame();
    setGameUpdateTask(response.task);
    persistUpdateTask(GAME_UPDATE_TASK_KEY, response.task);
    setGameStatus((current) => ({ ...current, status: "Updating", reason: "Game update is running." }));
  }

  async function installGameAssets() {
    if (!(await confirmAction(
      "Download and install the game files now? This is several GB and can take a long time. It installs game files and images only -- the database is not touched."
    ))) return;
    await startGameAssetsInstall();
  }

  async function startGameAssetsInstall() {
    setGameRepairError("");
    const response = await updatesApi.installAssets();
    setGameUpdateTask(response.task);
    persistUpdateTask(GAME_UPDATE_TASK_KEY, response.task);
    setGameStatus((current) => ({ ...current, status: "Installing", reason: "Installing game files." }));
  }

  async function fixSteamcmdAndRetry() {
    const installing = gameUpdateTask?.operation === "updateInstallAssets";
    if (!(await confirmAction(installing
      ? "Reset the SteamCMD download cache and install the game files again?"
      : "Reset the SteamCMD download cache and retry the game update? The game servers stop during the update, and online players are disconnected."))) return;
    setGameRepairError("");
    setGameRepairing(true);
    try {
      const repair = await waitForLongTask((await updatesApi.fixSteamcmd()).task);
      if (repair.status !== "succeeded") {
        setGameRepairError(conciseTaskError(repair));
        return;
      }
      // Leaving the page cancels the retry: nothing would show it starting.
      if (!mountedRef.current) return;
      if (installing) await startGameAssetsInstall();
      else await startGameUpdate();
    } catch (error) {
      setGameRepairError(error instanceof Error ? error.message : String(error));
    } finally {
      setGameRepairing(false);
    }
  }

  async function confirmConsoleUpdate(message: string, reinstall = false) {
    try {
      const state = await fetchConsoleAuthState();
      const channelWarning = reinstall && (state?.config?.qaPreviewSha || qaStatus?.channel.channel === "qa")
        ? "\n\nThis will switch the Console from QA Preview to the public release."
        : "";
      const warning = state?.config?.consoleAccessReviewRequired
        ? "\n\nConsole IP restrictions await confirmation. This update preserves current access; review the restrictions in Settings before activating them. Keep SSH access available for recovery."
        : "";
      return await confirmAction(message + channelWarning + warning);
    } catch (error) {
      setStackStatus((current) => ({ ...current, status: "Check Failed", reason: error instanceof Error ? error.message : String(error) }));
      return false;
    }
  }

  async function applyStackUpdate(reinstall = false) {
    const message = reinstall
      ? "Reinstall the latest public Console release? The Console will briefly restart. Your server configuration and data will be preserved."
      : "Apply the latest console update now?";
    if (!(await confirmConsoleUpdate(message, reinstall))) return;
    try {
      const response = await updatesApi.applyStack();
      const expectedVersion = String(stackStatus.latest || "").trim();
      saveStackUpdateExpectedVersion(expectedVersion);
      setStackUpdateExpectedVersion(expectedVersion);
      setStackUpdateReadyAt(null);
      setStackHelperProgress(null);
      setStackUpdateTask(response.task);
      persistUpdateTask(STACK_UPDATE_TASK_KEY, response.task);
      setStackStatus((current) => ({ ...current, status: "Updating", reason: "Console update is running." }));
    } catch (error) {
      setStackStatus((current) => ({ ...current, status: "Update Failed", reason: error instanceof Error ? error.message : String(error) }));
    }
  }

  async function loadQaStatus(refresh = false) {
    const next = await updatesApi.qaStatus(refresh);
    setQaStatus(next);
    if (next.authenticated) setQaBuild(await updatesApi.qaBuild());
    else setQaBuild(null);
    return next;
  }

  async function loginQa() {
    const popup = window.open("about:blank", "dune-qa-login", "popup,width=620,height=760");
    setQaBusy(true);
    setQaError("");
    try {
      const started = await updatesApi.qaLogin();
      if (popup) popup.location.replace(started.authorizeUrl);
      else throw new Error("Your browser blocked the Discord login window. Allow popups and try again.");
      setQaStatus((current) => ({ ...(current || { authenticated: false, channel: { channel: "release", label: "Public Release", commitSha: "", shortSha: "" } }), authenticated: false, status: "pending", requestId: started.requestId }));
      for (let attempt = 0; attempt < 150; attempt += 1) {
        await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 2000));
        const next = await loadQaStatus(true);
        if (next.authenticated) { popup?.close(); setQaError(""); return; }
        if (next.status === "denied" || next.status === "signed_out") throw new Error(next.reason || "QA authorization was not approved.");
        if (popup?.closed) {
          await updatesApi.qaLogout();
          await loadQaStatus();
          setQaError("");
          return;
        }
      }
      throw new Error("QA authorization expired. Try logging in again.");
    } catch (error) {
      popup?.close();
      setQaError(error instanceof Error ? error.message : String(error));
    } finally {
      setQaBusy(false);
    }
  }

  async function logoutQa() {
    setQaBusy(true);
    try { await updatesApi.qaLogout(); await loadQaStatus(); }
    finally { setQaBusy(false); }
  }

  async function applyQaUpdate() {
    if (!(await confirmConsoleUpdate(`Apply QA pre-release ${qaBuild?.shortSha || "build"} and rebuild the Console?`))) return;
    saveStackUpdateExpectedVersion(String(stackStatus.current || ""));
    setStackUpdateExpectedVersion(String(stackStatus.current || ""));
    setStackUpdateReadyAt(null);
    setStackHelperProgress(null);
    const response = await updatesApi.applyQa();
    setStackUpdateTask(response.task);
    persistUpdateTask(STACK_UPDATE_TASK_KEY, response.task);
    setStackStatus((current) => ({ ...current, status: "Updating", reason: "QA pre-release is being installed." }));
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (!gameUpdateTask || isTerminalTask(gameUpdateTask.status)) refreshGameStatus();
    if (!stackUpdateTask || isTerminalTask(stackUpdateTask.status)) refreshStackStatus();
    loadQaStatus().catch((error) => setQaError(error instanceof Error ? error.message : String(error)));
  }, []);

  // Another panel sent the operator here to install the game files. It still
  // raises its own confirm dialog -- arriving on this tab must not start a
  // multi-gigabyte download on its own. Skips 0 so a plain mount does nothing.
  useEffect(() => {
    if (!installGameFilesRequest) return;
    // Report it handled before doing the work. This panel is rendered only
    // while its tab is open, so it unmounts on every tab change; a request left
    // standing re-ran on each return and offered another download.
    onInstallGameFilesHandled?.();
    void installGameAssets();
  }, [installGameFilesRequest]);

  useEffect(() => {
    if (!gameUpdateTask || isTerminalTask(gameUpdateTask.status)) {
      persistUpdateTask(GAME_UPDATE_TASK_KEY, gameUpdateTask);
      if (gameUpdateTask && gameUpdateBlockReason(gameUpdateTask)) {
        void refreshGameStatus();
      } else if (gameUpdateTask?.status === "failed" || gameUpdateTask?.status === "cancelled") {
        setGameStatus((current) => gameUpdateTerminalStatus(gameUpdateTask, current));
      }
      return;
    }
    let cancelled = false;
    persistUpdateTask(GAME_UPDATE_TASK_KEY, gameUpdateTask);
    setGameStatus((current) => ({ ...current, status: "Updating", reason: "Game update is running." }));
    void (async () => {
      let current = gameUpdateTask;
      for (let i = 0; i < 3600 && !cancelled && !isTerminalTask(current.status); i += 1) {
        await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 1000));
        if (cancelled) return;
        current = (await setupApi.task(current.id)).task;
        setGameUpdateTask(current);
        persistUpdateTask(GAME_UPDATE_TASK_KEY, current);
      }
      if (!cancelled && current.status === "succeeded") refreshGameStatus({ fresh: true });
    })().catch(() => {
      if (cancelled) return;
      persistUpdateTask(GAME_UPDATE_TASK_KEY, null);
      setGameUpdateTask(null);
      refreshGameStatus();
    });
    return () => { cancelled = true; };
  }, [gameUpdateTask?.id, gameUpdateTask?.status]);

  useEffect(() => {
    if (stackUpdateTask && isDetachedStackUpdateTask(stackUpdateTask)) {
      persistUpdateTask(STACK_UPDATE_TASK_KEY, stackUpdateTask);
      return;
    }
    if (!stackUpdateTask || isTerminalTask(stackUpdateTask.status)) {
      persistUpdateTask(STACK_UPDATE_TASK_KEY, stackUpdateTask);
      return;
    }
    let cancelled = false;
    persistUpdateTask(STACK_UPDATE_TASK_KEY, stackUpdateTask);
    setStackStatus((current) => ({ ...current, status: "Updating", reason: "Console update is running." }));
    void (async () => {
      let current = stackUpdateTask;
      for (let i = 0; i < 3600 && !cancelled && !isTerminalTask(current.status); i += 1) {
        await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 1000));
        if (cancelled) return;
        current = (await setupApi.task(current.id)).task;
        setStackUpdateTask(current);
        persistUpdateTask(STACK_UPDATE_TASK_KEY, current);
        if (isDetachedStackUpdateTask(current)) return;
      }
      if (!cancelled && current.status === "succeeded") refreshStackStatus();
    })().catch(() => {
      if (cancelled) return;
      persistUpdateTask(STACK_UPDATE_TASK_KEY, null);
      setStackUpdateTask(null);
      refreshStackStatus();
    });
    return () => { cancelled = true; };
  }, [stackUpdateTask?.id, stackUpdateTask?.status, stackUpdateTask?.currentStep]);

  useEffect(() => {
    if (!stackUpdateTask || !isDetachedStackUpdateTask(stackUpdateTask) || ["failed", "cancelled"].includes(stackUpdateTask.status)) return;
    let cancelled = false;
    void (async () => {
      while (!cancelled) {
        try {
          const progress = await updatesApi.stackProgress(stackUpdateTask.id, stackUpdateTask.startedAt);
          if (cancelled) return;
          setStackHelperProgress(progress);
          if (progress.state === "failed") {
            const failedTask: ConsoleUpdateTask = {
              ...stackUpdateTask,
              status: "failed",
              failureProgress: { percent: progress.percent, events: progress.events },
              currentStep: progress.stage || "Failed",
              progressMessage: progress.message || "Console update failed.",
              errorMessage: progress.message || "Console update failed.",
              finishedAt: progress.finishedAt || new Date().toISOString()
            };
            setStackUpdateTask(failedTask);
            persistUpdateTask(STACK_UPDATE_TASK_KEY, failedTask);
            setStackStatus((current) => ({ ...current, status: "Update Failed", reason: failedTask.errorMessage || "Console update failed." }));
            return;
          }
          if (progress.state === "succeeded") return;
        } catch {
          // The old console can disappear briefly while the replacement starts.
        }
        await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 2000));
      }
    })();
    return () => { cancelled = true; };
  }, [stackUpdateTask?.id, stackUpdateTask?.status, stackUpdateTask?.currentStep]);

  useEffect(() => {
    if (!gameUpdateTask || (gameUpdateTask.status !== "succeeded" && !gameUpdateBlockReason(gameUpdateTask))) return;
    const id = window.setTimeout(() => setGameUpdateTask(null), UPDATE_RESULT_DISMISS_MS);
    return () => window.clearTimeout(id);
  }, [gameUpdateTask?.id, gameUpdateTask?.status]);

  useEffect(() => {
    if (!stackUpdateTask || stackUpdateTask.status !== "succeeded") return;
    if (isDetachedStackUpdateTask(stackUpdateTask)) return;
    refreshStackStatus();
    const id = window.setTimeout(() => setStackUpdateTask(null), UPDATE_RESULT_DISMISS_MS);
    return () => window.clearTimeout(id);
  }, [stackUpdateTask?.id, stackUpdateTask?.status, stackUpdateTask?.currentStep]);

  useEffect(() => {
    if (!stackUpdateTask || !isDetachedStackUpdateTask(stackUpdateTask)) return;
    setStackUpdateNow(Date.now());
    const id = window.setInterval(() => setStackUpdateNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [stackUpdateTask?.id, stackUpdateTask?.status, stackUpdateTask?.currentStep]);

  useEffect(() => {
    if (!stackUpdateTask || !isDetachedStackUpdateTask(stackUpdateTask) || stackUpdateReadyAt !== null || stackHelperProgress?.state !== "succeeded") return;
    let cancelled = false;
    const startedAt = Date.now();
    const expectedVersion = stackUpdateExpectedVersion || stackStatus.latest || "";
    void (async () => {
      while (!cancelled) {
        const state = await fetchConsoleAuthState().catch(() => null);
        const runningVersion = String(state?.config?.version || "").trim();
        if (isUpdatedConsoleReady(stackHelperProgress, runningVersion, expectedVersion)) {
          const completedTask: Task = {
            ...stackUpdateTask,
            status: "succeeded",
            currentStep: "Finished",
            progressMessage: "Console update completed successfully.",
            errorMessage: null,
            finishedAt: stackHelperProgress.finishedAt || new Date().toISOString()
          };
          setStackUpdateTask(completedTask);
          persistUpdateTask(STACK_UPDATE_TASK_KEY, completedTask);
          saveStackUpdateExpectedVersion("");
          setStackUpdateExpectedVersion("");
          setStackUpdateReadyAt(Date.now());
          return;
        }
        const elapsed = Date.now() - startedAt;
        await new Promise((resolvePromise) => window.setTimeout(resolvePromise, elapsed < 30000 ? 2000 : 5000));
      }
    })();
    return () => { cancelled = true; };
  }, [stackUpdateTask?.id, stackUpdateTask?.status, stackUpdateTask?.currentStep, stackUpdateExpectedVersion, stackStatus.latest, stackUpdateReadyAt, stackHelperProgress?.state]);

  const stackUpdateRefreshCountdown = stackUpdateTask && isDetachedStackUpdateTask(stackUpdateTask) && stackUpdateReadyAt !== null
    ? Math.max(0, STACK_UPDATE_REFRESH_SECONDS - Math.floor((stackUpdateNow - stackUpdateReadyAt) / 1000))
    : null;

  useEffect(() => {
    if (stackUpdateRefreshCountdown !== 0) return;
    window.location.reload();
  }, [stackUpdateRefreshCountdown]);

  const gameUpdateRunning = gameRepairing || Boolean(gameUpdateTask && !isTerminalTask(gameUpdateTask.status));
  const gameCanApply = canApplyUpdateStatus(gameStatus) && !gameUpdateRunning;
  const assetsMissing = gameAssetsMissing(gameStatus);
  const stackUpdateRunning = Boolean(stackUpdateTask && !["failed", "cancelled"].includes(stackUpdateTask.status) && (!isTerminalTask(stackUpdateTask.status) || isDetachedStackUpdateTask(stackUpdateTask)));
  const stackCanApply = canApplyUpdateStatus(stackStatus) && !stackUpdateRunning;
  const stackReleaseNotes = stackReleaseNotesUrl(stackStatus);

  const qaAuthenticated = qaStatus?.authenticated === true;
  const qaApplyReason = !qaBuild ? "Checking the latest QA build." : !qaBuild.ready ? qaBuild.reason || "The latest main build has not passed all checks." : !qaBuild.updateAvailable ? "This Console already has the latest QA build." : "";

  const gameChecking = /checking/i.test(gameStatus.status);
  const stackChecking = /checking/i.test(stackStatus.status);
  const installedStack = withInstalledVersion(stackStatus, installedConsoleVersion);
  const gameNote = assetsMissing ? "" : gameCanApply ? "The game servers stop during the update and start again on the new build." : gameStatus.status === "Latest" ? "Your server runs the latest game build." : "";
  const stackNote = stackCanApply ? "The Console restarts briefly. Your server configuration and data are preserved." : stackStatus.status === "Latest" && qaStatus?.channel.channel !== "qa" ? "You are using the latest public release." : "";

  return <section className="panel updates-panel">
    <div className="updates-heading">
      <h2>Updates</h2>
      <p>{gameChecking || stackChecking ? "Checking for updates..." : lastChecked ? <>Last checked at {lastChecked.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</> : ""}</p>
      <div className="qa-login-actions">{qaAuthenticated ? <><span className="qa-authenticated"><ShieldCheck size={17} aria-hidden="true" /><span>{qaStatus.user?.username || "Discord User"}</span><span className="qa-auth-role">{qaStatus.user?.role || "QA Tester"}</span></span><button disabled={qaBusy || stackUpdateRunning} onClick={() => void logoutQa()}><LogOut size={16} aria-hidden="true" />Logout</button></> : <button className="qa-login-button" disabled={qaBusy} onClick={() => void loginQa()}><LogIn size={14} aria-hidden="true" />{qaBusy || qaStatus?.status === "pending" ? "Waiting for Discord..." : "QA Tester Login"}</button>}</div>
      <button disabled={gameChecking || stackChecking || gameUpdateRunning || stackUpdateRunning} onClick={() => { void refreshGameStatus({ fresh: true }); void refreshStackStatus(); }}><RefreshCw size={16} aria-hidden="true" />Check for Updates</button>
    </div>
    {qaError && <div className="qa-login-feedback"><p className="danger-note qa-login-error">{qaError}</p></div>}
    <div className="updates-cards">
      <section className={`updates-card ${gameCanApply ? "available" : ""}`} aria-label="Game Update">
        <div className="updates-card-title"><h3><Gamepad2 size={19} aria-hidden="true" />Game Update</h3><UpdateStatus status={assetsMissing ? "Not Installed" : gameStatus.status} /></div>
        <UpdateHandoff checking={gameChecking} hasAction={gameCanApply || assetsMissing}>
          {!assetsMissing && <UpdateVersions installedLabel="Installed Build" latestLabel="New Build" installed={updateDisplayValue(gameStatus, "current")} latest={gameStatus.latest && !sameUpdateVersion(gameStatus.current, gameStatus.latest) ? gameStatus.latest : ""} />}
          {gameStatus.status === "Check Failed" && gameStatus.reason && !assetsMissing && <p className="danger-note">{gameStatus.reason}</p>}
          {gameStatus.status === "Version details unavailable" && <p className="muted">{gameStatus.reason}</p>}
          {assetsMissing && <p className="danger-note">The game files are not installed on this host, so nothing that needs the database or the game images can run. Install them to continue.</p>}
          {gameNote && <p>{gameNote}</p>}
          {gameCanApply && <button className="updates-primary" onClick={applyGameUpdate}><Download size={16} aria-hidden="true" />Apply Game Update</button>}
          {/* Never gated on an update being available: the case this exists for
              is a host with no game files at all, where the Steam check itself
              fails and every "Update Available" condition is false. */}
          {assetsMissing && <button className="updates-primary" disabled={gameUpdateRunning} onClick={installGameAssets}><Download size={16} aria-hidden="true" />Install Game Files</button>}
        </UpdateHandoff>
        {gameUpdateTask && <GameUpdateProgress task={gameUpdateTask} repairing={gameRepairing} repairError={gameRepairError} onDismiss={() => { setGameUpdateTask(null); setGameRepairError(""); void refreshGameStatus(); }} onRetry={gameUpdateTask.operation === "updateInstallAssets" ? installGameAssets : applyGameUpdate} onFixSteamcmd={fixSteamcmdAndRetry} formatResultTitle={formatResultTitle} formatResultMessage={formatResultMessage} />}
        <div className="updates-card-links">
          <button disabled={gameUpdateRunning || gameChecking} onClick={() => void refreshGameStatus({ fresh: true })}><RefreshCw size={15} aria-hidden="true" />Check Game Only</button>
          {!assetsMissing && <button disabled={gameUpdateRunning} onClick={installGameAssets}><RotateCcw size={15} aria-hidden="true" />Reinstall Game Files</button>}
        </div>
      </section>
      <section className={`updates-card ${stackCanApply ? "available" : ""}`} aria-label="Console Update">
        <div className="updates-card-title"><h3><SquareTerminal size={19} aria-hidden="true" />Console Update</h3><UpdateStatus status={stackStatus.status} /></div>
        <UpdateHandoff checking={stackChecking} hasAction={stackCanApply}>
          <UpdateVersions installedLabel="Installed Version" latestLabel="New Version" installed={updateDisplayValue(installedStack, "current", formatStackVersionLabel)} latest={stackStatus.latest && !sameUpdateVersion(installedStack.current, stackStatus.latest) ? formatStackVersionLabel(stackStatus.latest) : ""} />
          {(stackStatus.status === "Check Failed" || (stackStatus.status === "Update Failed" && stackUpdateTask?.status !== "failed")) && stackStatus.reason && <p className="danger-note">{stackStatus.reason}</p>}
          {stackStatus.status === "Version details unavailable" && <p className="muted">{stackStatus.reason}</p>}
          {stackNote && <p>{stackNote}</p>}
          {stackCanApply && <button className="updates-primary" onClick={() => void applyStackUpdate()}><Download size={16} aria-hidden="true" />Apply Console Update</button>}
        </UpdateHandoff>
        {stackUpdateTask && <StackUpdateProgress task={stackUpdateTask} helperProgress={stackHelperProgress} refreshCountdown={stackUpdateRefreshCountdown} onDismiss={() => { setStackUpdateTask(null); void refreshStackStatus(); }} onRetry={stackUpdateTask.operation === "selfUpdateQaApply" ? applyQaUpdate : applyStackUpdate} formatResultTitle={formatResultTitle} formatResultMessage={formatResultMessage} />}
        <div className="updates-card-footer">
          <div className="updates-channel"><span>Update Channel</span><strong>{qaStatus?.channel.label || "Public Release"}</strong></div>
          {qaAuthenticated && <div className="qa-build-row"><div><strong>Latest GitHub Pre-Release</strong><span>{qaBuild ? `${qaBuild.shortSha} · ${qaBuild.status}` : "Checking..."}</span>{qaBuild?.reason && !qaBuild.ready && <small>{qaBuild.reason}</small>}{qaBuild?.commitUrl && <a href={qaBuild.commitUrl} target="_blank" rel="noreferrer">View Commit</a>}</div><button className="qa-apply-button" disabled={stackUpdateRunning || !qaBuild?.ready || !qaBuild.updateAvailable} title={qaApplyReason} onClick={() => void applyQaUpdate()}>Apply Pre-Release</button></div>}
          <div className="updates-card-links">
            <button disabled={stackUpdateRunning || stackChecking} onClick={() => void refreshStackStatus()}><RefreshCw size={15} aria-hidden="true" />Check Console Only</button>
            <button disabled={stackUpdateRunning} onClick={() => void applyStackUpdate(true)}><RotateCcw size={15} aria-hidden="true" />Reinstall Console Files</button>
            {stackReleaseNotes && <a href={stackReleaseNotes} target="_blank" rel="noreferrer"><ExternalLink size={15} aria-hidden="true" />Patch Notes</a>}
          </div>
        </div>
      </section>
    </div>
    <AutoGameUpdates waitForTask={waitForTask} parseKeyValueText={parseKeyValueText} formatTimerStatus={formatTimerStatus} commandStatusSummary={commandStatusSummary} taskTechnicalDetails={taskTechnicalDetails} formatResultTitle={formatResultTitle} />
  </section>;
}

function UpdateStatus({ status }: { status: string }) {
  let tone = "";
  let icon: ReactNode = null;
  if (/checking|updating|installing/i.test(status)) { tone = "running"; icon = <RefreshCw size={15} aria-hidden="true" />; }
  else if (status === "Latest") { tone = "ok"; icon = <CircleCheck size={15} aria-hidden="true" />; }
  else if (status === "Update Available") { tone = "available"; icon = <Download size={15} aria-hidden="true" />; }
  else if (/failed|not installed/i.test(status)) { tone = "failed"; icon = <CircleAlert size={15} aria-hidden="true" />; }
  return <span className={`updates-status ${tone}`} role="status"><span key={status}>{icon}{status === "Latest" ? "Up to Date" : status}</span></span>;
}

function UpdateVersions({ installedLabel, latestLabel, installed, latest }: { installedLabel: string; latestLabel: string; installed: string; latest: string }) {
  return <div className={`updates-versions ${latest ? "has-new" : ""}`}>
    <div><span>{installedLabel}</span><strong>{installed}</strong></div>
    {latest && <><ArrowRight size={18} aria-hidden="true" /><div><span>{latestLabel}</span><strong>{latest}</strong></div></>}
  </div>;
}

function GameUpdateProgress({
  task,
  repairing,
  repairError,
  onRetry,
  onFixSteamcmd,
  onDismiss,
  formatResultTitle,
  formatResultMessage
}: { task: Task; repairing: boolean; repairError: string; onRetry: () => Promise<void>; onFixSteamcmd: () => Promise<void>; onDismiss: () => void; formatResultTitle: (value: unknown, pending?: boolean) => string; formatResultMessage: (value: unknown) => string }) {
  const blockedReason = gameUpdateBlockReason(task);
  if (blockedReason) return <div key={task.id} className="game-update-blocked-notice" role="status" style={{ animationDuration: `${UPDATE_RESULT_DISMISS_MS}ms` }}>
    <ShieldCheck size={18} aria-hidden="true" />
    <div><strong>Game Update Paused</strong><p>{blockedReason}</p></div>
  </div>;
  const progress = summarizeGameUpdateProgress(task);
  const running = !isTerminalTask(task.status);
  const repairable = task.status === "failed" && isSteamcmdManifestFailure(task);
  const updateLog = task.logLines.slice(-160).map((line) => line.line).join("\n").trim();
  return <div className={`result-panel game-update-progress result-${task.status === "succeeded" ? "ok" : task.status === "failed" ? "fail" : "running"}`} aria-live="polite">
    <div className="panel-title">
      <h4 className={running ? "loading-dots" : ""}>{formatResultTitle(progress.title, running)}</h4>
      <StatusPill value={task.status === "failed" ? "Failed" : task.status === "cancelled" ? "Cancelled" : task.status === "succeeded" ? "Succeeded" : "Running"} />
    </div>
    <div className="progress-row">
      <div className="progress-track" aria-label={`Game update progress ${progress.percent}%`}>
        <div className="progress-fill" style={{ width: `${progress.percent}%` }} />
      </div>
      <strong>{progress.percent}%</strong>
    </div>
    <p>{formatResultMessage(progress.message)}</p>
    {repairing && <p className="muted loading-dots">{formatUiSentence("Fixing SteamCMD", true)}</p>}
    {repairError && <p className="danger-note" role="alert"><strong>The game update was not retried.</strong> <span>{repairError}</span></p>}
    {task.status === "failed" && <div className="action-line">
      {repairable && <button className="updates-primary" disabled={repairing} onClick={onFixSteamcmd}><Wrench size={16} aria-hidden="true" />Fix SteamCMD and Retry</button>}
      <button disabled={repairing} onClick={onRetry}>Retry Game Update</button>
      <button disabled={repairing} onClick={onDismiss}>Dismiss</button>
    </div>}
    {task.status === "cancelled" && <div className="action-line"><button onClick={onDismiss}>Dismiss</button></div>}
    <details className="task-technical-details update-log-details">
      <summary>Update Log</summary>
      <pre className="log-box">{updateLog || "Waiting for game update output..."}</pre>
    </details>
  </div>;
}

function summarizeGameUpdateProgress(task: Task) {
  const text = task.logLines.map((line) => line.line).join("\n");
  const latestLine = [...task.logLines].reverse().map((line) => line.line.trim()).find(Boolean) || task.progressMessage || task.currentStep || "";
  if (task.status === "succeeded") {
    // install-assets deliberately starts nothing and touches no database, so
    // the game-update wording ("coming back up now") would be wrong twice.
    if (task.operation === "updateInstallAssets") {
      return { title: "Game Files Installed", percent: 100, message: "Game files and images are installed. The database was not touched." };
    }
    return { title: "Update Complete", percent: 100, message: "The game server update is complete. The server is coming back up now." };
  }
  if (task.status === "failed") {
    return { title: "Update Failed", percent: Math.max(5, gameUpdatePercent(text)), message: conciseTaskError(task) };
  }
  if (task.status === "cancelled") {
    return { title: "Update Cancelled", percent: gameUpdatePercent(text), message: "The game update was cancelled. Review the update log before retrying." };
  }

  if (text.includes("DUNE_GAME_ASSETS_PHASE=Checking Regis Tank compatibility") &&
      !text.includes("Regis Tank image verified.")) {
    return { title: "Checking Tank Compatibility", percent: 5, message: "Preparing the new game files and verifying the Tank patch before shutdown." };
  }

  const fixIndex = text.lastIndexOf("Detected a common SteamCMD cache error");
  const attemptIndexes = [...text.matchAll(/SteamCMD install attempt\s+\d+\/\d+/gi)].map((match) => match.index || 0);
  const latestAttemptIndex = attemptIndexes.length ? attemptIndexes[attemptIndexes.length - 1] : -1;
  if (fixIndex >= 0 && fixIndex > latestAttemptIndex) {
    return { title: "Fixing SteamCMD", percent: Math.max(45, gameUpdatePercent(text)), message: "Detected a common Steam download error. Applying the automatic SteamCMD fix, then retrying the update." };
  }
  if (!isSteamcmdUpdateActive(text)) {
    return { title: "Updating", percent: gameUpdatePercent(text), message: friendlyGameUpdateMessage(text, latestLine) };
  }
  const retryMatches = [...text.matchAll(/Retrying(?: app install)? in (\d+)s/gi)];
  const retryMatch = retryMatches[retryMatches.length - 1];
  const retryIndex = retryMatch?.index ?? -1;
  if (retryMatch && retryIndex > latestAttemptIndex) {
    return { title: "Updating", percent: Math.max(45, gameUpdatePercent(text)), message: `Steam download hit a temporary problem. Retrying in ${retryMatch[1]} seconds.` };
  }
  const attemptMatch = text.match(/SteamCMD install attempt\s+(\d+)\/(\d+)/i);
  const steamcmdStage = summarizeSteamcmdStage(task.logLines.map((line) => line.line), attemptMatch);
  if (steamcmdStage) {
    return { title: steamcmdStage.title, percent: Math.max(42, gameUpdatePercent(text), steamcmdStage.percent), message: steamcmdStage.message };
  }
  if (attemptMatch) {
    return { title: "Updating", percent: Math.max(42, gameUpdatePercent(text)), message: `Downloading server files with SteamCMD. Attempt ${attemptMatch[1]} of ${attemptMatch[2]}.` };
  }
  return { title: "Updating", percent: gameUpdatePercent(text), message: friendlyGameUpdateMessage(text, latestLine) };
}

export function gameUpdateTerminalStatus(task: Task, previous: Record<string, string> = {}) {
  if (task.status === "failed") {
    return { ...previous, status: "Update Failed", reason: conciseTaskError(task) };
  }
  if (task.status === "cancelled") {
    return { ...previous, status: "Update Cancelled", reason: task.errorMessage || "The game update was cancelled." };
  }
  return previous;
}

function isSteamcmdUpdateActive(text: string) {
  const clean = stripAnsi(text);
  const steamStart = clean.lastIndexOf("=== Download/update server files with SteamCMD ===");
  if (steamStart < 0) return false;
  const laterText = clean.slice(steamStart);
  return !/===\s+(Load updated Funcom image tarballs|Detect loaded image tags|Run database update\/migration|Refresh generated map catalogs|Restarting Dune stack)\s+===/i.test(laterText);
}

function summarizeSteamcmdStage(lines: string[], attemptMatch: RegExpMatchArray | null) {
  const attemptText = attemptMatch ? ` Attempt ${attemptMatch[1]} of ${attemptMatch[2]}.` : "";
  const cleanLines = lines.flatMap((line) => stripAnsi(line).split(/\r+/).map((part) => part.trim()).filter(Boolean));

  for (const line of [...cleanLines].reverse()) {
    const progressMatches = [...line.matchAll(/Update state\s+\([^)]+\)\s+([^,]+),\s+progress:\s+([0-9.]+)/gi)];
    const progressMatch = progressMatches[progressMatches.length - 1];
    if (progressMatch) {
      const state = progressMatch[1].trim().toLowerCase();
      const steamPercent = Math.max(0, Math.min(100, Number(progressMatch[2]) || 0));
      const scaledPercent = 42 + Math.round(steamPercent * 0.18);
      if (/download/i.test(state)) return { title: "Downloading Server Files", percent: scaledPercent, message: `SteamCMD is downloading updated server files (${steamPercent.toFixed(1)}%).${attemptText}` };
      if (/verif/i.test(state)) return { title: "Verifying Server Files", percent: Math.max(56, scaledPercent), message: `SteamCMD is verifying downloaded server files (${steamPercent.toFixed(1)}%).${attemptText}` };
      if (/install|commit|staging|reconfig/i.test(state)) return { title: "Installing Server Files", percent: Math.max(48, scaledPercent), message: `SteamCMD is ${state} (${steamPercent.toFixed(1)}%).${attemptText}` };
      return { title: "Updating Server Files", percent: scaledPercent, message: `SteamCMD update state: ${state} (${steamPercent.toFixed(1)}%).${attemptText}` };
    }

    if (/Success!\s+App\s+'?\d+'?.*fully installed/i.test(line)) return { title: "Server Files Installed", percent: 62, message: `SteamCMD finished installing the server files.${attemptText}` };
    if (/Validating|validation/i.test(line)) return { title: "Validating Server Files", percent: 56, message: `SteamCMD is validating the installed server files.${attemptText}` };
    if (/Downloading item|download item|download depot|downloading/i.test(line)) return { title: "Downloading Server Files", percent: 46, message: `SteamCMD is downloading server file content.${attemptText}` };
    if (/Connecting anonymously|Connecting to Steam/i.test(line)) return { title: "Connecting To Steam", percent: 43, message: `SteamCMD is connecting to Steam.${attemptText}` };
    if (/Waiting for (client config|user info)/i.test(line)) return { title: "Loading Steam Metadata", percent: 44, message: `SteamCMD is loading Steam account and depot metadata.${attemptText}` };
    if (/Logging in user|login anonymous|Logged in OK/i.test(line)) return { title: "Logging In To Steam", percent: 44, message: `SteamCMD is logging in anonymously to Steam.${attemptText}` };
    if (/Loading Steam API/i.test(line)) return { title: "Starting SteamCMD", percent: 42, message: `SteamCMD is starting and loading the Steam API.${attemptText}` };
  }

  return null;
}

function gameUpdatePercent(text: string) {
  const stages: [RegExp, number][] = [
    [/Pre-flight: check Steam/i, 8],
    [/Update is available/i, 15],
    [/Check Docker volume free space/i, 22],
    [/Stop game servers before update/i, 30],
    [/Download\/update server files with SteamCMD/i, 40],
    [/SteamCMD install attempt\s+2\//i, 52],
    [/SteamCMD install attempt\s+3\//i, 60],
    [/Load updated Funcom image tarballs/i, 70],
    [/Detect loaded image tags/i, 78],
    [/Run database update\/migration/i, 86],
    [/Refresh generated map catalogs/i, 94],
    [/Restarting Dune stack/i, 98]
  ];
  let percent = 3;
  for (const [pattern, value] of stages) {
    if (pattern.test(text)) percent = Math.max(percent, value);
  }
  return percent;
}

function friendlyGameUpdateMessage(text: string, latestLine: string) {
  if (/Restarting Dune stack/i.test(text)) return "Restarting the Dune server with the updated build.";
  if (/Refresh generated map catalogs/i.test(text)) return "Refreshing generated map catalogs.";
  if (/Run database update\/migration/i.test(text)) return "Running database migrations for the updated build.";
  if (/Detect loaded image tags/i.test(text)) return "Detecting updated image versions.";
  if (/Load updated Funcom image tarballs/i.test(text)) return "Loading updated game container images.";
  if (/Download\/update server files with SteamCMD/i.test(text)) return "Downloading updated game server files.";
  if (/Stop game servers before update/i.test(text)) return "Stopping game servers before replacing server files.";
  if (/Check Docker volume free space/i.test(text)) return "Checking available disk space before downloading files.";
  if (/Pre-flight: check Steam/i.test(text)) return "Checking Steam for the latest available server build.";
  return latestLine && !/^\s*Task started/i.test(latestLine) ? friendlyGameUpdateLine(latestLine) : "Preparing the game update.";
}

function friendlyGameUpdateLine(line: string) {
  if (/^Running updateApply$/i.test(line)) return "Preparing the game update.";
  if (/^Task started$/i.test(line)) return "Preparing the game update.";
  if (/Steam app id:/i.test(line)) return "Preparing Steam update metadata.";
  return "Working on the game update.";
}

function isSteamcmdManifestFailure(task: Task) {
  const text = stripAnsi(task.logLines.map((line) => line.line).join("\n"));
  return /SteamCMD failed|App\s+'[^']+'\s+state is\s+0x6|appmanifest_\d+\.acf|SteamCMD cache\/metadata is stale/i.test(text);
}

function StackUpdateProgress({
  task,
  helperProgress,
  refreshCountdown,
  onRetry,
  onDismiss,
  formatResultTitle,
  formatResultMessage
}: { task: ConsoleUpdateTask; helperProgress: StackUpdateRunProgress | null; refreshCountdown: number | null; onRetry: () => Promise<void>; onDismiss: () => void; formatResultTitle: (value: unknown, pending?: boolean) => string; formatResultMessage: (value: unknown) => string }) {
  const progress = summarizeStackUpdateProgress(task, helperProgress, refreshCountdown);
  const [copyState, setCopyState] = useState("");
  if (task.status === "failed" && isDetachedStackUpdateTask(task)) {
    const failure = helperProgress?.state === "failed" ? helperProgress : task.failureProgress;
    const stage = task.currentStep === "interrupted" ? "" : stackUpdateStageTitle(task.currentStep);
    const step = [stage, failure && `${failure.percent}%`].filter(Boolean).join(" · ");
    const logPath = "runtime/generated/web-self-update.log";
    const message = progress.message.startsWith("Console update failed. Review runtime/")
      ? "Check the server log in Update Details before retrying."
      : progress.message;
    const events = failure?.events || [];
    const report = [progress.title, step, task.finishedAt, ...events, message, logPath].filter(Boolean).join("\n");
    return <div className="result-panel stack-update-progress result-fail console-update-failure" role="alert">
      <div className="panel-title">
        <h4><CircleAlert size={19} aria-hidden="true" />{progress.title}</h4>
        {step && <strong>{step}</strong>}
      </div>
      <p>{formatResultMessage(message)}</p>
      <div className="action-line">
        {task.currentStep !== "interrupted" && <button onClick={() => void onRetry()}>Retry Console Update</button>}
        <button onClick={onDismiss}>Dismiss</button>
      </div>
      <details className="task-technical-details">
        <summary>Update Details</summary>
        {events.length > 0 && <ul>{events.map(event => <li key={event}>{event}</li>)}</ul>}
        <div className="update-diagnostics">
          <div>
            {task.finishedAt && <time dateTime={task.finishedAt}>{new Date(task.finishedAt).toLocaleString()}</time>}
            <span>Server Log</span>
            <code dir="ltr">{logPath}</code>
          </div>
          <button onClick={async () => {
            try { await copyText(report); setCopyState("Copied"); }
            catch { setCopyState("Copy Failed"); }
          }}><Copy size={16} aria-hidden="true" />{copyState || "Copy Details"}</button>
        </div>
      </details>
    </div>;
  }
  const running = !["failed", "cancelled"].includes(task.status) && (!isTerminalTask(task.status) || (isDetachedStackUpdateTask(task) && refreshCountdown === null));
  const resultState = task.status === "failed" ? "fail" : refreshCountdown !== null || (task.status === "succeeded" && !isDetachedStackUpdateTask(task)) ? "ok" : "running";
  return <div className={`result-panel stack-update-progress result-${resultState}`} aria-live="polite">
    <div className="panel-title">
      <h4 className={running ? "loading-dots" : ""}>{formatResultTitle(progress.title, running)}</h4>
      <StatusPill value={task.status === "failed" ? "Failed" : task.status === "cancelled" ? "Cancelled" : refreshCountdown !== null ? "Succeeded" : "Running"} />
    </div>
    {task.currentStep !== "interrupted" && <div className="progress-row">
      <div className="progress-track" aria-label={`Console update progress ${progress.percent}%`}>
        <div className="progress-fill" style={{ width: `${progress.percent}%` }} />
      </div>
      <strong>{progress.percent}%</strong>
    </div>}
    <p>{formatResultMessage(progress.message)}</p>
    {refreshCountdown !== null && <div className="action-line"><button onClick={() => window.location.reload()}>Refresh Now</button></div>}
    {refreshCountdown === null && helperProgress?.state === "succeeded" && <div className="action-line stack-update-refresh-line"><button onClick={() => window.location.reload()}>Refresh Now</button><span className="muted">The update helper finished. Refresh manually if this page does not detect it shortly.</span></div>}
    {task.status === "succeeded" && !isDetachedStackUpdateTask(task) && <div className="action-line"><button onClick={() => window.location.reload()}>Refresh Console</button></div>}
    {task.status === "failed" && <div className="action-line">{task.currentStep !== "interrupted" && <button onClick={() => void onRetry()}>Retry Console Update</button>}<button onClick={onDismiss}>Dismiss</button></div>}
    {task.status === "cancelled" && <div className="action-line"><button onClick={onDismiss}>Dismiss</button></div>}
    <details className="task-technical-details update-log-details">
      <summary>Update Log</summary>
      <pre className="log-box">{task.logLines.slice(-160).map((line) => line.line).join("\n").trim() || "Waiting for Console update output..."}</pre>
    </details>
  </div>;
}

export function summarizeStackUpdateProgress(task: Task, helperProgress: StackUpdateRunProgress | null = null, refreshCountdown: number | null = null) {
  const text = task.logLines.map((line) => line.line).join("\n");
  const latestLine = [...task.logLines].reverse().map((line) => line.line.trim()).find(Boolean) || task.progressMessage || task.currentStep || "";
  if (task.status === "failed") {
    const interrupted = task.currentStep === "interrupted";
    return { title: interrupted ? "Console Update Interrupted" : "Console Update Failed", percent: Math.max(5, helperProgress?.percent || stackUpdatePercent(text)), message: helperProgress?.message || conciseTaskError(task) };
  }
  if (task.status === "cancelled") {
    return { title: "Console Update Cancelled", percent: stackUpdatePercent(text), message: "The Console update was cancelled. Review the update log before retrying." };
  }
  if (isDetachedStackUpdateTask(task)) {
    if (refreshCountdown !== null) {
      return { title: "Console Update Complete", percent: 100, message: `The console update is complete. This browser will refresh in ${refreshCountdown} second${refreshCountdown === 1 ? "" : "s"}. You may need to sign in again.` };
    }
    const percent = Math.max(1, Math.min(99, helperProgress?.percent || 1));
    return {
      title: helperProgress?.state === "succeeded" ? "Waiting for Updated Console" : stackUpdateStageTitle(helperProgress?.stage),
      percent,
      message: helperProgress?.state === "succeeded"
        ? "The update helper finished successfully. Waiting for the updated web console to answer."
        : helperProgress?.message || "Waiting for the update helper to start."
    };
  }
  if (task.status === "succeeded") {
    const installedVersion = firstVersionMatch(text, [/Installed stack version:\s*([^\n]+)/i]);
    return { title: "Console Update Complete", percent: 100, message: installedVersion ? `Console files were updated to ${installedVersion}. Refresh this page to load the new Web UI. You may need to sign in again.` : "Console files were updated. Refresh this page to load the new Web UI. You may need to sign in again." };
  }
  const stackStage = summarizeStackUpdateStage(task.logLines.map((line) => line.line));
  if (stackStage) return stackStage;
  return { title: "Updating Console", percent: stackUpdatePercent(text), message: friendlyStackUpdateMessage(text, latestLine) };
}

export function isDetachedStackUpdateTask(task: Task) {
  return ["selfUpdateApply", "selfUpdateQaApply"].includes(task.operation) && /Update helper started/i.test(task.logLines.map((line) => line.line).join("\n"));
}

export function isUpdatedConsoleReady(progress: StackUpdateRunProgress | null, runningVersion: string, expectedVersion: string) {
  const running = normalizeUpdateVersion(runningVersion);
  if (!running) return false;
  const expected = normalizeUpdateVersion(expectedVersion);
  return progress?.consoleReplaced === true || !expected || running === expected;
}

function stackUpdateStageTitle(stage?: string) {
  const titles: Record<string, string> = {
    launching: "Launching Console Update",
    preparing: "Preparing Console Update",
    downloading: "Downloading Console Release",
    backup: "Backing Up Console Files",
    installing: "Installing Console Release",
    installed: "Verifying Console Release",
    building: "Building Web Console",
    restarting: "Restarting Web Console",
    busy: "Console Update Already Running"
  };
  return titles[String(stage || "")] || "Updating Console";
}

function loadStackUpdateExpectedVersion() {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(STACK_UPDATE_EXPECTED_VERSION_KEY) || "";
  } catch {
    return "";
  }
}

function saveStackUpdateExpectedVersion(value: string) {
  if (typeof window === "undefined") return;
  try {
    const clean = String(value || "").trim();
    if (clean) window.localStorage.setItem(STACK_UPDATE_EXPECTED_VERSION_KEY, clean);
    else window.localStorage.removeItem(STACK_UPDATE_EXPECTED_VERSION_KEY);
  } catch {
    // The visible update flow still works if localStorage is unavailable.
  }
}


function stackUpdatePercent(text: string) {
  const stages: [RegExp, number][] = [
    [/Running selfUpdateApply/i, 5],
    [/Downloading stack release/i, 20],
    [/Backing up current stack files/i, 42],
    [/Installing stack release into/i, 66],
    [/Installed stack version/i, 88],
    [/Previous stack files backup/i, 94],
    [/Rebuilding Dune Docker Console|Dune Docker Console was rebuilt/i, 98]
  ];
  let percent = 3;
  for (const [pattern, value] of stages) {
    if (pattern.test(text)) percent = Math.max(percent, value);
  }
  return percent;
}

function friendlyStackUpdateMessage(text: string, latestLine: string) {
  if (/Downloading stack release/i.test(text)) return "Downloading the selected console release.";
  if (/Backing up current stack files/i.test(text)) return "Backing up the current console files before replacing them.";
  if (/Installing stack release into/i.test(text)) return "Installing the downloaded console release files.";
  if (/Installed stack version/i.test(text)) return "Verifying the installed console version.";
  if (/Rebuilding Dune Docker Console/i.test(text)) return "Rebuilding and restarting the web console container.";
  if (/Dune Docker Console was rebuilt/i.test(text)) return "The web console container was rebuilt successfully.";
  if (/Previous stack files backup/i.test(text)) return "Finishing the console update and recording the backup location.";
  return latestLine && !/^\s*Task started/i.test(latestLine) ? friendlyStackUpdateLine(latestLine) : "Preparing the console update.";
}

function summarizeStackUpdateStage(lines: string[]) {
  const cleanLines = lines.map((line) => stripAnsi(line).replace(/\s+$/g, "")).filter((line) => line.trim());
  const latestIndex = (pattern: RegExp) => {
    for (let index = cleanLines.length - 1; index >= 0; index -= 1) {
      if (pattern.test(cleanLines[index].trim())) return index;
    }
    return -1;
  };
  const backupIndex = latestIndex(/^Backing up current stack files to:/i);
  const installIndex = latestIndex(/^Installing stack release into:/i);
  const installedIndex = latestIndex(/^Installed stack version:\s*/i);
  const backupDoneIndex = latestIndex(/^Previous stack files backup:/i);
  const downloadIndex = latestIndex(/^Downloading stack release:\s*/i);
  const dirtyIndex = latestIndex(/^Local repo has uncommitted tracked changes\./i);

  if (backupDoneIndex >= 0) {
    const backupFile = nextIndentedLine(cleanLines, backupDoneIndex);
    return { title: "Finishing Console Update", percent: 94, message: backupFile ? `Recorded backup at ${backupFile}.` : "Recording the previous console backup location." };
  }
  if (installedIndex >= 0) {
    const version = cleanLines[installedIndex].trim().replace(/^Installed stack version:\s*/i, "").trim();
    return { title: "Verifying Console Version", percent: 88, message: version ? `Installed console version ${version}. Verifying the update before finishing.` : "Verifying the installed console version." };
  }
  if (installIndex >= 0) {
    const target = nextIndentedLine(cleanLines, installIndex);
    return { title: "Installing Console Release", percent: 66, message: target ? `Installing the downloaded console release into ${target}.` : "Installing the downloaded console release files." };
  }
  if (backupIndex >= 0) {
    const backupDir = nextIndentedLine(cleanLines, backupIndex);
    return { title: "Backing Up Console Files", percent: 42, message: backupDir ? `Backing up current console files to ${backupDir}.` : "Backing up the current console files before replacing them." };
  }
  if (downloadIndex >= 0) {
    const tag = cleanLines[downloadIndex].trim().replace(/^Downloading stack release:\s*/i, "").trim();
    return { title: "Downloading Console Release", percent: 20, message: tag ? `Downloading console release ${tag} from GitHub.` : "Downloading the selected console release." };
  }
  if (dirtyIndex >= 0) {
    return { title: "Preparing Console Backup", percent: 12, message: "Local tracked changes were detected; the updater will back up the current console files first." };
  }
  return null;
}

function nextIndentedLine(lines: string[], index: number) {
  const next = lines[index + 1] || "";
  return /^\S/.test(next) ? "" : next.trim();
}

function friendlyStackUpdateLine(line: string) {
  if (/^Running selfUpdateApply$/i.test(line)) return "Preparing the console update.";
  if (/^Task started$/i.test(line)) return "Preparing the console update.";
  if (/Could not|failed|denied|rate-limited/i.test(line)) return line;
  return "Working on the console update.";
}

async function waitForLongTask(task: Task) {
  let current = task;
  for (let i = 0; i < 3600 && !isTerminalTask(current.status); i += 1) {
    await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 1000));
    current = (await setupApi.task(current.id)).task;
  }
  return current;
}

function isTerminalTask(status: string) {
  return ["succeeded", "failed", "cancelled"].includes(status);
}
