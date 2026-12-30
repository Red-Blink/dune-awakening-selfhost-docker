import { Fragment, useEffect, useRef, useState } from "react";
import { ArchiveRestore, Check as CheckIcon, Clock, Copy, Download, ExternalLink, Gamepad2, Github, Globe, HardDrive, House, Info, KeyRound, ListChecks, Monitor, Network, PartyPopper, Pencil, RefreshCw, Router, Server, ShieldAlert, TriangleAlert, X } from "lucide-react";
import { setupApi, type Check, type CommunityStats, type Task } from "../api/setup";
import { SecretInput } from "./SecretInput";
import { TaskProgress } from "./TaskProgress";
import { Facts } from "../spatial";
import "./setup.css";
import { RestoreChecklist, buildRestoreRows, installProgressDetail, installedAssetsSummary, type RestoreStepId } from "./RestoreChecklist";
import { getServerPorts, getAdminPort } from "../api/serverPorts";
import { backupsApi } from "../api/backups";
import { serverApi } from "../api/server";
import { updatesApi } from "../api/updates";
import { apiUpload } from "../api/client";
import { copyText as copyToClipboard } from "../lib/clipboard";

type StepId = "welcome" | "host" | "identity" | "token" | "ports" | "review" | "install" | "archive" | "passphrase" | "restore" | "finish";
type SetupPath = "deploy" | "restore";
type SetupStep = { id: StepId; label: string; hint?: string };
// The Docker and runtime-location pages only restated what the installer had
// already done, so their content now lives in the host check.
const firstRunSteps: SetupStep[] = [
  { id: "welcome", label: "Welcome", hint: "Choose Your Path" },
  { id: "host", label: "Host Check", hint: "Runs Automatically" },
  { id: "identity", label: "Server Identity", hint: "Name, Region, Visibility" },
  { id: "token", label: "Funcom Token", hint: "Connect to Funcom" },
  { id: "ports", label: "Ports", hint: "Forward Game Ports" },
  { id: "review", label: "Review", hint: "Summary" },
  { id: "install", label: "Install", hint: "Deploy the Server" },
  { id: "finish", label: "Finish" }
];
const redeploySteps: SetupStep[] = [
  { id: "identity", label: "Server Identity", hint: "Name, Region, Visibility" },
  { id: "token", label: "Funcom Token", hint: "Connect to Funcom" },
  { id: "review", label: "Review", hint: "Summary" },
  { id: "install", label: "Install", hint: "Redeploy the Server" },
  { id: "finish", label: "Finish" }
];
// The restore path shares the informational steps and then diverges: identity,
// token, ports and review all collect things the archive already carries, so
// asking for them would mean typing values the restore overwrites minutes later.
const restoreSteps: SetupStep[] = [
  { id: "welcome", label: "Welcome", hint: "Choose Your Path" },
  { id: "host", label: "Host Check", hint: "Runs Automatically" },
  { id: "archive", label: "Backup Archive", hint: "Upload the Backup" },
  { id: "passphrase", label: "Passphrase", hint: "Unlock the Archive" },
  { id: "restore", label: "Restore", hint: "Apply the Backup" },
  { id: "finish", label: "Finish" }
];
// Survives a reload so a refresh mid-restore comes back to the wizard rather
// than to whichever screen the console decides to show. Deliberately holds no
// passphrase: that is asked for again if the sequence has not reached apply.
const RESTORE_PROGRESS_KEY = "arrakis.setupRestore";
const restoreOperations = new Set(["updateInstallAssets", "backupSystemRestore"]);
const restoreStageLabels: Record<RestoreStepId, string> = {
  assets: "Installing game files",
  verify: "Checking the archive",
  apply: "Restoring",
  start: "Starting the Battlegroup",
  reload: "Restarting the console"
};

function restoreStageLabel(stage: RestoreStepId) {
  return restoreStageLabels[stage];
}

function stepForOperation(operation: string): RestoreStepId | null {
  return operation === "updateInstallAssets" ? "assets" : null;
}

function storedRestoreStep(stage: string | undefined): RestoreStepId | null {
  return stage && stage in restoreStageLabels ? stage as RestoreStepId : null;
}

function restoreChecklistTitle(step: RestoreStepId | null, done: boolean, failed: boolean) {
  if (done) return "Restore Complete";
  if (failed) return "Restore Stopped";
  return step ? "Restoring" : "Restore Steps";
}
const DUNE_DOCKER_REPOSITORY_URL = "https://github.com/Red-Blink/dune-awakening-selfhost-docker";
const DUNE_DOCKER_DISCORD_URL = "https://discord.gg/duneawakeningdocker";
const DUNE_DOCKER_SERVERS_URL = "https://dunedocker.app/#servers";

function formatCount(value: number | undefined) {
  return new Intl.NumberFormat().format(value || 0);
}

function DiscordLogo({ size = 18 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path fill="currentColor" d="M20.3 4.4A18.4 18.4 0 0 0 15.8 3l-.2.4a13.1 13.1 0 0 1 4 2 14.2 14.2 0 0 0-5-1.5 14.8 14.8 0 0 0-5.2 0 14.2 14.2 0 0 0-5 1.5 13.1 13.1 0 0 1 4-2L8.2 3a18.4 18.4 0 0 0-4.5 1.4C.9 8.5.1 12.5.5 16.5A18.7 18.7 0 0 0 6 19.2l.7-.9a11.6 11.6 0 0 1-1.8-.9l.4-.3a13.2 13.2 0 0 0 13.4 0l.4.3a11.6 11.6 0 0 1-1.8.9l.7.9a18.7 18.7 0 0 0 5.5-2.7c.5-4.6-.8-8.5-3.2-12.1ZM8.4 14.2c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Zm7.2 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Z" />
  </svg>;
}

// What needs attention comes first.
const CHECK_ORDER: Record<Check["status"], number> = { fail: 0, warn: 1, info: 2, pass: 3 };
const regions = ["Europe", "North America", "South America", "Asia", "Oceania", "Africa"];
type SetupConfig = { SERVER_TITLE: string; SERVER_REGION: string; SERVER_IP: string; SERVER_IP_MODE: string; HOST_DATACENTER_ID: string; STEAM_APP_ID: string };
const terminalStatuses = new Set(["succeeded", "failed", "cancelled"]);
// The restore ends by restarting the console, which takes the page away, so
// this is the window the operator has to read the result at all.
const completionRedirectSeconds = 15;
const defaultSetupConfig: SetupConfig = { SERVER_TITLE: "My Dune Server", SERVER_REGION: "Europe", SERVER_IP: "auto", SERVER_IP_MODE: "public", HOST_DATACENTER_ID: "dune-docker", STEAM_APP_ID: "4754530" };
const datacenterIdPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
export const DATACENTER_ID_GUIDANCE = "Recommended for server-browser ping: enter a hostname whose IPv4 A record points directly to the Server IP. Enter only the hostname—without https://, a port, or a path. Short IDs remain supported, but may not give Funcom a resolvable ping target. A Battlegroup restart applies this change; Funcom may still display ping intermittently.";
export const DIRECT_LISTING_PING_GUIDANCE = "To let DuneDocker.app measure your server directly, allow or forward UDP 32000–32015 to this Docker host through the host firewall and any internet-to-DMZ firewall or router. This is optional: if the range is closed, the public listing automatically uses the ping relay instead.";

function CheckGrid({ checks }: { checks: Check[] }) {
  return <div className="setup-check-grid">{[...checks].sort((a, b) => CHECK_ORDER[a.status] - CHECK_ORDER[b.status]).map((check) => <article key={check.name} className={`setup-check ${check.status}`}>
    <span className="setup-check-icon" aria-hidden="true">{check.status === "pass" ? <CheckIcon size={14} strokeWidth={3} /> : check.status === "fail" ? <X size={14} strokeWidth={3} /> : check.status === "warn" ? "!" : <Info size={14} />}</span>
    <div>
      <strong>{check.name}</strong>
      <p>{check.message}</p>
    </div>
  </article>)}</div>;
}

export function SetupWizard({ initialStep = 0, jumpNonce = 0, mode = "redeploy", onSetupComplete }: { initialStep?: number; jumpNonce?: number; mode?: "first-run" | "redeploy"; onSetupComplete?: () => void }) {
  const [path, setPath] = useState<SetupPath>("deploy");
  const steps = mode !== "first-run" ? redeploySteps : path === "restore" ? restoreSteps : firstRunSteps;
  // Real, resolved ports for this instance (see api/serverPorts.ts) --
  // never hardcode Instance-1 stock values here, they'll be wrong on
  // any deployment running non-default configured ports.
  const wizardPorts = getServerPorts();
  const adminPort = getAdminPort();
  const [step, setStep] = useState(initialStep);
  const [maxUnlockedStep, setMaxUnlockedStep] = useState(initialStep);
  const [checks, setChecks] = useState<Check[]>([]);
  const [checksRunning, setChecksRunning] = useState(false);
  const [portsTab, setPortsTab] = useState<"router" | "ufw" | "cloud">("router");
  const [copied, setCopied] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // A ref, not state: StrictMode runs the effect twice before state updates.
  const preflightStartedRef = useRef(false);
  const [communityStats, setCommunityStats] = useState<CommunityStats | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [redirectCountdown, setRedirectCountdown] = useState<number | null>(null);
  const [token, setToken] = useState("");
  const [existingToken, setExistingToken] = useState(false);
  const [config, setConfig] = useState<SetupConfig>(defaultSetupConfig);
  const [archiveName, setArchiveName] = useState("");
  const [archiveError, setArchiveError] = useState("");
  const [uploadPercent, setUploadPercent] = useState(-1);
  const [passphrase, setPassphrase] = useState("");
  const [restoreStep, setRestoreStep] = useState<RestoreStepId | null>(null);
  const [restoreError, setRestoreError] = useState("");
  const [restoreDone, setRestoreDone] = useState(false);
  const [assetsSummary, setAssetsSummary] = useState("");
  const [startWarning, setStartWarning] = useState("");
  const onSetupCompleteRef = useRef(onSetupComplete);
  // Set once a restore has been resumed, so the step clamp above stops steering.
  const resumedRef = useRef(false);

  useEffect(() => {
    onSetupCompleteRef.current = onSetupComplete;
  }, [onSetupComplete]);

  useEffect(() => {
    // Choosing the restore path changes steps.length, which re-fires this and
    // would otherwise throw away the position a resumed restore just set.
    if (resumedRef.current) {
      setStep((current) => Math.min(current, steps.length - 1));
      return;
    }
    const next = Math.max(0, Math.min(initialStep, steps.length - 1));
    setStep(next);
    setMaxUnlockedStep((current) => Math.max(current, next));
  }, [initialStep, jumpNonce, steps.length]);

  // Optional encouragement on the welcome step; a failure just hides the panel.
  useEffect(() => {
    if (mode !== "first-run") return;
    let cancelled = false;
    setupApi.communityStats?.().then((stats) => {
      if (!cancelled && stats?.available) setCommunityStats(stats);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [mode]);

  useEffect(() => {
    let cancelled = false;
    setupApi.state().then((state) => {
      if (cancelled) return;
      setExistingToken(Boolean(state.files?.token));
      setConfig(configFromSetupState(state.serverConfig));
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { tasks } = await setupApi.tasks();
      if (cancelled) return;
      // A refresh mid-restore must come back here, not to the full console.
      const latestRestore = tasks.find((item) => restoreOperations.has(item.operation) && !terminalStatuses.has(item.status));
      let storedRestore: { archive?: string; stage?: string } | null = null;
      try {
        storedRestore = JSON.parse(window.localStorage.getItem(RESTORE_PROGRESS_KEY) || "null");
      } catch {
        storedRestore = null;
      }
      // The hint lives in the browser, so it outlives the host it describes:
      // a rebuilt server, or one whose archive was deleted, still had it and
      // dropped the operator onto the passphrase step of a restore that could
      // not happen -- past the welcome step where the path is chosen. A running
      // task is proof on its own; a bare hint has to name an archive that is
      // still there.
      if (!latestRestore && storedRestore?.archive && !(await archiveStillExists(storedRestore.archive))) {
        clearRestoreProgress();
        storedRestore = null;
      }
      if (cancelled) return;
      // Only first-run setup has a restore path. A redeploy renders a shorter,
      // different step list, so resuming into restoreSteps there sets a step
      // index past its end: no stepper entry is active and Next is inert, which
      // reads as a broken wizard rather than a stale hint.
      if (mode === "first-run" && (latestRestore || storedRestore?.archive)) {
        resumedRef.current = true;
        setPath("restore");
        if (storedRestore?.archive) setArchiveName(storedRestore.archive);
        const resumeStep = restoreSteps.findIndex((item) => item.id === (latestRestore ? "restore" : "passphrase"));
        if (resumeStep >= 0) {
          setStep(resumeStep);
          setMaxUnlockedStep((current) => Math.max(current, resumeStep));
        }
        if (latestRestore) {
          setTask(latestRestore);
          // Dry run and apply share an operation, so only the stored stage
          // can tell them apart.
          const storedStage = storedRestoreStep(storedRestore?.stage);
          const resumedStep = stepForOperation(latestRestore.operation) || storedStage || "apply";
          setRestoreStep(resumedStep);
          // Watching is not enough: without a terminal handler the row stays
          // spinning forever once the task ends, and the rest of the sequence
          // never runs. A rejected poll would kill the loop just as silently --
          // the sequence's own call is inside a try/catch, this one is not.
          void watchTaskToEnd(latestRestore.id).then(async (final) => {
            if (final.status !== "succeeded") {
              setRestoreError(final.errorMessage || `${restoreStageLabel(resumedStep)} did not finish.`);
              return;
            }
            // Only a run that had already reached apply can finish by itself:
            // the passphrase is never persisted, so an earlier stage cannot
            // issue the calls that remain. Gated on the STORED stage, not on
            // resumedStep, whose "apply" fallback is a guess -- acting on that
            // would report a restore complete when only the dry run had run.
            if (storedStage === "apply") {
              await completeRestoreAfterApply();
              return;
            }
            setRestoreError("This restore was interrupted before it finished. Enter the passphrase again to start it over.");
          }).catch((error) => {
            setRestoreError(error instanceof Error ? error.message : String(error));
          });
        }
        return;
      }
      const latestInit = tasks.find((item) => item.operation === "init" && !terminalStatuses.has(item.status));
      if (!latestInit) return;
      setTask(latestInit);
      const installStep = stepIndex("install");
      setStep(installStep);
      setMaxUnlockedStep((current) => Math.max(current, installStep));
      if (!terminalStatuses.has(latestInit.status)) void watchInitTask(latestInit.id);
    })().catch(() => undefined);
    return () => { cancelled = true; };
  }, [mode]);

  useEffect(() => {
    // The restore starts its own countdown and its final task is not an init,
    // so the branch below would otherwise cancel it.
    if (restoreDone) return;
    if (task?.operation !== "init" || task.status !== "succeeded" || mode !== "first-run" || steps[step]?.id !== "finish") {
      setRedirectCountdown(null);
      return;
    }
    setRedirectCountdown(completionRedirectSeconds);
  }, [mode, restoreDone, task?.id, task?.operation, task?.status, steps[step]?.id]);

  useEffect(() => {
    if (redirectCountdown === null) return;
    if (redirectCountdown <= 0) {
      // A restore restarts the console instead of opening it: the restored
      // .env is only read at startup.
      if (restoreDone) void serverApi.reloadConsole().catch(() => undefined);
      else onSetupCompleteRef.current?.();
      return;
    }
    const id = window.setTimeout(() => setRedirectCountdown((current) => current === null ? null : current - 1), 1000);
    return () => window.clearTimeout(id);
  }, [redirectCountdown]);

  async function runPreflight() {
    setChecksRunning(true);
    try {
      const result = await setupApi.preflight();
      setChecks(result.checks);
    } finally {
      setChecksRunning(false);
    }
  }

  async function saveConfig() {
    await setupApi.writeConfig(config);
    if (token) await setupApi.saveToken(token);
  }

  async function init() {
    await saveConfig();
    const result = await setupApi.init();
    setTask(result.task);
    void watchInitTask(result.task.id);
  }

  // The server is the real gate, reading the archive's OpenPGP packet. This
  // only explains the refusal before a possibly large upload rather than after.
  function rejectReasonForArchive(file: File) {
    if (/\.(backup|dump|sql)$/i.test(file.name)) {
      return "That is a Funcom database backup, not a system backup. It restores game data onto a server that already exists, so it cannot set this host up. Look for dune-system-*.tar on the old server's Backups page, under System Backups (Encrypted).";
    }
    if (!/\.(tar|enc)$/i.test(file.name)) {
      return "Expected the .tar downloaded from the old server's System Backups, or its .tar.gz.enc archive.";
    }
    return "";
  }

  async function uploadArchive(file: File) {
    const reason = rejectReasonForArchive(file);
    if (reason) {
      setArchiveError(reason);
      setArchiveName("");
      return;
    }
    setArchiveError("");
    setUploadPercent(0);
    try {
      // Always rename on a name collision: the first-run shell renders no
      // confirm dialog, so there is nothing to ask the operator with.
      const result = await apiUpload(backupsApi.importSystemUrl(file.name, "rename"), file, { onProgress: setUploadPercent });
      if (result.status !== 200) {
        setArchiveError(String(result.body.error || `Upload failed (${result.status}).`));
        setArchiveName("");
        return;
      }
      // The name to restore by is the one the server stored it under, not the
      // one on this machine: import renames anything that does not match the
      // dune-system-*.tar.gz.enc shape every later route validates, and a .tar
      // bundle is unwrapped into that archive.
      const stored = String(result.body.backup || "");
      if (!stored) {
        setArchiveError("The upload succeeded but the server did not name the stored archive.");
        setArchiveName("");
        return;
      }
      setArchiveName(stored);
      persistRestoreProgress(stored, "uploaded");
    } catch (error) {
      setArchiveError(error instanceof Error ? error.message : String(error));
      setArchiveName("");
    } finally {
      setUploadPercent(-1);
    }
  }

  // Unreachable listing (no session yet, the API down) returns true: refusing
  // to resume because the check itself failed would be worse than resuming.
  async function archiveStillExists(archive: string) {
    try {
      const { rows } = await backupsApi.listSystem();
      return rows.some((row) => row.name === archive);
    } catch {
      return true;
    }
  }

  function persistRestoreProgress(archive: string, stage: string) {
    try {
      window.localStorage.setItem(RESTORE_PROGRESS_KEY, JSON.stringify({ archive, stage }));
    } catch {
      // A restore still works without a resume hint.
    }
  }

  function clearRestoreProgress() {
    try {
      window.localStorage.removeItem(RESTORE_PROGRESS_KEY);
    } catch {
      // Nothing to clean up if storage is unavailable.
    }
  }

  async function runRestoreTask(stage: RestoreStepId, start: () => Promise<{ task: Task }>) {
    setRestoreStep(stage);
    persistRestoreProgress(archiveName, stage);
    const started = (await start()).task;
    setTask(started);
    const final = await watchTaskToEnd(started.id);
    if (final.status !== "succeeded") {
      throw new Error(final.errorMessage || `${restoreStageLabel(stage)} did not finish.`);
    }
    return final;
  }

  // The dry run is a step rather than an implementation detail: it is what
  // stops a wrong passphrase reaching anything destructive.
  async function runRestoreSequence() {
    setRestoreError("");
    try {
      const assets = await runRestoreTask("assets", () => updatesApi.installAssets());
      setAssetsSummary(installedAssetsSummary((assets.logLines || []).map((row) => row.line)));
      await runRestoreTask("verify", () => backupsApi.restoreSystem(archiveName, { passphrase, apply: false }));
      await runRestoreTask("apply", () => backupsApi.restoreSystem(archiveName, {
        passphrase,
        apply: true,
        identityMode: "adopt-backup",
        auditLogMode: "adopt-backup"
      }));

      await completeRestoreAfterApply();
    } catch (error) {
      // Keep the failed step: the checklist row is what says where it stopped.
      setRestoreError(error instanceof Error ? error.message : String(error));
    }
  }

  // Everything after the archive has been applied. Split out because a restore
  // resumed after a page reload rejoins the flow here: the destructive step is
  // already done, and neither of these needs the passphrase -- which is
  // deliberately never persisted.
  async function completeRestoreAfterApply() {
    // The restore is already done at this point, so a Battlegroup that will not
    // come up is reported rather than thrown: it is recoverable from Home, and
    // failing the whole restore over it would misdescribe what happened.
    try {
      await runRestoreTask("start", () => serverApi.start());
    } catch (error) {
      setStartWarning(error instanceof Error ? error.message : String(error));
    }
    setRestoreStep("reload");
    setRestoreDone(true);
    clearRestoreProgress();
    const finishStep = stepIndex("finish");
    setMaxUnlockedStep((value) => Math.max(value, finishStep));
    setStep(finishStep);
    // Deferred to the countdown so the finish screen is readable.
    setRedirectCountdown(completionRedirectSeconds);
  }

  async function watchTaskToEnd(taskId: string) {
    let current = (await setupApi.task(taskId)).task;
    setTask(current);
    while (!terminalStatuses.has(current.status)) {
      await new Promise((resolve) => window.setTimeout(resolve, 2500));
      current = (await setupApi.task(current.id)).task;
      setTask(current);
    }
    return current;
  }

  async function watchInitTask(taskId: string) {
    let current = (await setupApi.task(taskId)).task;
    setTask(current);
    while (!["succeeded", "failed", "cancelled"].includes(current.status)) {
      await new Promise((resolve) => window.setTimeout(resolve, 2500));
      current = (await setupApi.task(current.id)).task;
      setTask(current);
    }
    if (current.status === "succeeded") {
      const finishStep = stepIndex("finish");
      setMaxUnlockedStep((value) => Math.max(value, finishStep));
    }
  }

  const hasToken = Boolean(token.trim() || existingToken);
  const datacenterIdValid = validDatacenterId(config.HOST_DATACENTER_ID);
  const configReady = Boolean(config.SERVER_TITLE.trim() && config.SERVER_REGION && config.SERVER_IP.trim() && config.SERVER_IP_MODE && datacenterIdValid && config.STEAM_APP_ID.trim());
  const checksReady = checks.length > 0 && checks.every((check) => check.status !== "fail");
  const deploymentSucceeded = task?.status === "succeeded";
  const deploymentRunning = Boolean(task && !terminalStatuses.has(task.status));
  // Mirrors the route's own rule, so a passphrase that cannot work never
  // starts a multi-gigabyte install.
  const passphraseReady = passphrase.length >= 12 && new Set(passphrase).size >= 5;
  const taskLogLines = (task?.logLines || []).map((row) => row.line);
  const stepReadyById: Record<StepId, boolean> = {
    welcome: true,
    host: checksReady,
    identity: configReady,
    token: hasToken,
    ports: true,
    review: configReady && hasToken,
    install: deploymentSucceeded,
    archive: Boolean(archiveName),
    passphrase: passphraseReady,
    restore: restoreDone,
    finish: true
  };
  const activeStep = steps[step]?.id || steps[0].id;
  const activeStepReady = stepReadyById[activeStep];

  // The check used to wait for a button press even though nothing else on the
  // step could happen first, so it now starts when the step opens.
  useEffect(() => {
    if (activeStep !== "host" || preflightStartedRef.current) return;
    preflightStartedRef.current = true;
    void runPreflight().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStep]);

  // Server IP, Datacenter ID and Steam App ID live in a collapsed section but
  // gate Next, so a problem with any of them has to open it. It is never
  // forced closed: that would collapse the field the operator is typing in.
  const serverIpMissing = !config.SERVER_IP.trim();
  const steamAppIdMissing = !config.STEAM_APP_ID.trim();
  const advancedProblem = !datacenterIdValid || serverIpMissing || steamAppIdMissing;
  useEffect(() => {
    if (advancedProblem) setAdvancedOpen(true);
  }, [advancedProblem]);

  // The two paths are different step lists, so progress through one says
  // nothing about the other: without re-locking, walking the restore path and
  // then switching unlocked a deploy step that was never satisfied.
  function choosePath(next: SetupPath) {
    if (next !== path) setMaxUnlockedStep(step);
    setPath(next);
    // Choosing to deploy is the operator saying what they want; the stored
    // restore hint must not drag them back here after a reload.
    if (next === "deploy") clearRestoreProgress();
  }

  function stepIndex(id: StepId) {
    return Math.max(0, steps.findIndex((item) => item.id === id));
  }

  function nextStep() {
    if (!activeStepReady || step >= steps.length - 1) return;
    const next = step + 1;
    setMaxUnlockedStep((current) => Math.max(current, next));
    setStep(next);
  }

  const checkProblems = checks.filter((check) => check.status === "fail" || check.status === "warn");
  const checkCounts = {
    pass: checks.filter((check) => check.status === "pass").length,
    warn: checks.filter((check) => check.status === "warn").length,
    fail: checks.filter((check) => check.status === "fail").length,
    info: checks.filter((check) => check.status === "info").length
  };
  const gamePortRange = `${wizardPorts.clientBase}-${wizardPorts.clientBase + wizardPorts.worldPortOffset}`;
  const forwardRules: { port: string; protocol: "UDP" | "TCP"; purpose: string }[] = [
    { port: gamePortRange, protocol: "UDP", purpose: "Game Traffic (One Port per Running Map)" },
    { port: String(wizardPorts.rmqGame), protocol: "TCP", purpose: "RabbitMQ Game Messaging Endpoint" },
    { port: String(wizardPorts.rmqGameHttp), protocol: "TCP", purpose: "RabbitMQ Game HTTP Endpoint" }
  ];
  // One rule per RabbitMQ port: they are configurable and need not be adjacent,
  // so a range between them could open unrelated ports or be inverted.
  const ufwCommands = [
    `sudo ufw allow ${wizardPorts.clientBase}:${wizardPorts.clientBase + wizardPorts.worldPortOffset}/udp`,
    `sudo ufw allow ${wizardPorts.rmqGame}/tcp`,
    `sudo ufw allow ${wizardPorts.rmqGameHttp}/tcp`
  ].join("\n");
  const consoleUrl = typeof window !== "undefined" ? window.location.origin : "";
  const isPublic = config.SERVER_IP_MODE !== "local";

  // The shared helper falls back to a selection copy, which plain HTTP LAN
  // addresses need: the Clipboard API only exists in secure contexts.
  async function copyText(key: string, text: string) {
    let result = key;
    try {
      await copyToClipboard(text);
    } catch {
      result = `${key}:failed`;
    }
    setCopied(result);
    window.setTimeout(() => setCopied((current) => current === result ? "" : current), 2400);
  }

  function copyLabel(key: string) {
    if (copied === key) return "Copied";
    if (copied === `${key}:failed`) return "Copy Failed";
    return "Copy";
  }

  function goToStep(id: StepId) {
    const index = steps.findIndex((item) => item.id === id);
    if (index >= 0 && index <= maxUnlockedStep) setStep(index);
  }

  return (
    <>
    {mode === "first-run" && <header className="setup-banner"><img src="/images/features/five_survivors.png" alt="" /><p><img src="/dune-docker-logo.png" alt="" /><span><strong>Dune Docker Console</strong><small>Guided Setup</small></span></p></header>}
    <section className={`setup-flow ${mode}`}>
      <nav className="setup-stepper" aria-label="Setup steps">
        <ol>
          {steps.map((item, index) => {
            const state = index < step ? "done" : index === step ? "current" : "upcoming";
            return <li key={item.id} className={`setup-step ${state}`}>
              <button type="button" aria-label={`${index + 1}. ${item.label}`} aria-current={index === step ? "step" : undefined} disabled={index > maxUnlockedStep} onClick={() => setStep(index)}>
                <span className="setup-step-dot" aria-hidden="true">{index < step ? <CheckIcon size={14} strokeWidth={3} /> : index + 1}</span>
                <span className="setup-step-label" aria-hidden="true">
                  <strong>{item.label}</strong>
                  {item.hint && <small>{item.hint}</small>}
                </span>
              </button>
            </li>;
          })}
        </ol>
      </nav>
      <div className="setup-stage">
        {mode === "first-run" && <p className="setup-kicker">Step {step + 1} of {steps.length}</p>}
        {activeStep === "welcome" && <>
          <div className="setup-welcome">
            <img className="setup-welcome-logo" src="/dune-docker-logo.png" alt="Dune Docker Console logo" />
            <div className="setup-welcome-copy">
              <p className="setup-welcome-eyebrow">Community Project · Led by RedBlink</p>
              <h2>Welcome to Dune Docker Console</h2>
              <p className="setup-intro">Run and manage your Dune: Awakening self-hosted Docker server from a browser. The console guides the first setup, then gives you the tools to manage maps, players, updates, backups, and admin work in one place.</p>
              <div className="setup-welcome-links">
                <a className="setup-community-link github" href={DUNE_DOCKER_REPOSITORY_URL} target="_blank" rel="noreferrer noopener"><Github size={17} aria-hidden="true" /> GitHub</a>
                <a className="setup-community-link discord" href={DUNE_DOCKER_DISCORD_URL} target="_blank" rel="noreferrer noopener"><DiscordLogo size={17} /> Discord</a>
              </div>
            </div>
          </div>
          {mode === "first-run" && <div className="setup-card setup-path-choice">
            <h3>What Should This Host Do?</h3>
            <p className="setup-card-sub">Switching later sends you back to this step.</p>
            <div className="setup-tiles">
              <button type="button" className={`setup-tile${path === "deploy" ? " selected" : ""}`} aria-pressed={path === "deploy"} onClick={() => choosePath("deploy")}>
                <span className="setup-tile-tag">Recommended</span>
                <span className="setup-tile-radio" aria-hidden="true" />
                <span className="setup-tile-icon"><Server size={18} aria-hidden="true" /></span>
                <strong>Deploy a New Server</strong>
                <span>Creates a fresh world and a new Battlegroup identity.</span>
              </button>
              <button type="button" className={`setup-tile${path === "restore" ? " selected" : ""}`} aria-pressed={path === "restore"} onClick={() => choosePath("restore")}>
                <span className="setup-tile-radio" aria-hidden="true" />
                <span className="setup-tile-icon"><ArchiveRestore size={18} aria-hidden="true" /></span>
                <strong>Restore a Dune Docker System Backup</strong>
                <span>Moves an existing server here with its configuration, secrets and database. Encrypted archive named dune-system-*.tar.</span>
              </button>
            </div>
          </div>}
          <details className="setup-advanced setup-requirements-details" open>
            <summary>Before You Start</summary>
            <ul className="requirements setup-requirements">
              <li>Best experience: run it directly on a Linux server.</li>
              <li>Also possible: Docker Desktop on Windows/WSL2 or a virtual machine.</li>
              <li>You will need your <a href="https://account.duneawakening.com/" target="_blank" rel="noreferrer noopener">Funcom self-host token</a> and a server with enough CPU, memory, disk, and open game ports.</li>
            </ul>
          </details>
          <div className="setup-welcome-features">
            <div><ListChecks size={18} aria-hidden="true" /><strong>Guided Setup</strong><span>Checks this host and walks you through every value.</span></div>
            <div><Network size={18} aria-hidden="true" /><strong>Maps and Players</strong><span>Start maps, manage players and admin work in one place.</span></div>
            <div><ArchiveRestore size={18} aria-hidden="true" /><strong>Backups and Updates</strong><span>Encrypted system backups and one-click updates.</span></div>
          </div>
          {communityStats && <section className="setup-community-stats" aria-label="Servers running Dune Docker">
            <header>
              <span className="setup-live-dot" aria-hidden="true" />
              <h3>Live from the Dune Docker Community</h3>
              <a href={communityStats.directoryUrl || DUNE_DOCKER_SERVERS_URL} target="_blank" rel="noreferrer noopener">See All Servers <ExternalLink size={12} aria-hidden="true" /></a>
            </header>
            <div className="setup-stat-row">
              <div><strong>{formatCount(communityStats.total)}</strong><span>Servers Running Dune Docker</span></div>
              <div><strong>{formatCount(communityStats.online)}</strong><span>Online Right Now</span></div>
              <div><strong>{formatCount(communityStats.playersOnline)}</strong><span>Players Online</span></div>
              <div><strong>{formatCount(Object.keys(communityStats.regions || {}).length)}</strong><span>Regions</span></div>
            </div>
            {(communityStats.featured || []).length > 0 && <ul className="setup-featured-servers">
              {(communityStats.featured || []).map((server) => <li key={`${server.name}-${server.region}`}>
                <span className="setup-featured-name">{server.name}</span>
                <span className="setup-featured-meta">{server.region}</span>
                <span className="setup-featured-players">{server.playersOnline}{server.capacity ? `/${server.capacity}` : ""}</span>
              </li>)}
            </ul>}
            {communityStats.counted !== undefined && communityStats.total !== undefined && communityStats.counted < communityStats.total && <p className="setup-community-hint">Online, player and region numbers cover the first {formatCount(communityStats.counted)} servers.</p>}
            <p className="setup-community-hint">Your server can appear here too once it is deployed and listed on DuneDocker.app.</p>
          </section>}
          <p className="setup-welcome-note">Dune Docker is a free, open-source community project led by RedBlink and built together with contributors from the community. It is unofficial and not affiliated with, endorsed by, or supported by Funcom.</p>
        </>}
        {activeStep === "archive" && <>
          <h2>Backup Archive</h2>
          <p className="setup-intro">The encrypted archive this console produced on the old server, downloaded from its Backups page.</p>
          <div className="setup-card">
            <p className="danger-note">A Funcom database backup (.backup) is a different thing and cannot be restored here: it holds the game database only, with no configuration and no credentials. Import one from Backups after setup finishes.</p>
            <input type="file" accept=".tar,.enc,.gz" aria-label="System backup archive" disabled={uploadPercent >= 0} onChange={(event) => {
              const file = event.target.files?.[0];
              // Clear the input, or picking the same file again after a rejection
              // fires no change event at all and the step looks frozen.
              event.target.value = "";
              if (file) void uploadArchive(file);
            }} />
            {uploadPercent >= 0 && <p className="muted">Uploading... {uploadPercent}%</p>}
            {archiveName && <p>Stored as <code>{archiveName}</code>. Nothing is applied until you confirm.</p>}
            {archiveError && <p className="danger-note">{archiveError}</p>}
          </div>
        </>}
        {activeStep === "passphrase" && <>
          <h2>Passphrase</h2>
          <p className="setup-intro">The passphrase set when this archive was created. There is no way to open it without that passphrase.</p>
          <div className="setup-card">
            <SecretInput value={passphrase} onChange={(event) => setPassphrase(event.target.value)} placeholder="Archive passphrase" aria-label="Archive passphrase" />
            {passphrase.length > 0 && !passphraseReady && <p className="danger-note">At least 12 characters and 5 different characters.</p>}
          </div>
        </>}
        {activeStep === "restore" && <>
          <h2>Restore</h2>
          <p className="setup-intro">Installs the game files this host is missing, checks the passphrase, then replaces this host's configuration, credentials and database with the archive's.</p>
          {/* Offered again after a failure. The failed step stays on the
              checklist, so without this the button is gone, Next is still
              disabled on restoreDone, and the wizard is a dead end that only a
              page reload escapes -- which restarts at the passphrase and
              re-runs the whole asset install. */}
          {(!restoreStep || restoreError) && !restoreDone && <button type="button" className="sp-btn primary setup-go" disabled={!archiveName || !passphraseReady} onClick={() => void runRestoreSequence()}>{restoreError ? "Retry Restore" : "Start Restore"}</button>}
          {/* Rendered before the run too, so the four tasks and their order are
              known going in rather than revealed one line at a time. */}
          <RestoreChecklist
            title={restoreChecklistTitle(restoreStep, restoreDone, Boolean(restoreError))}
            rows={buildRestoreRows({
              current: restoreStep,
              finished: restoreDone,
              failed: Boolean(restoreError),
              // Counting while it runs, total size once it is done.
              details: { assets: restoreStep === "assets" ? installProgressDetail(taskLogLines) : assetsSummary }
            })}
            note="The archive's admin password replaces this one. You may need to sign in again."
          />
          {restoreError && <p className="danger-note">{restoreError}</p>}
          {task && <TaskProgress task={task} />}
        </>}
        {activeStep === "host" && <>
          <h2>Host Check</h2>
          <p className="setup-intro">We check whether this host is ready. The installer already set up Docker; this confirms it from inside the console.</p>
          {checksRunning && checks.length === 0 && <p className="muted loading-dots">Checking This Host</p>}
          {checks.length > 0 && <div className={`setup-check-summary ${checkCounts.fail ? "failed" : checkCounts.warn ? "warned" : "passed"}`}>
            <span className="setup-check-summary-icon" aria-hidden="true">{checkCounts.fail ? <X size={20} /> : checkCounts.warn ? <TriangleAlert size={20} /> : <CheckIcon size={20} />}</span>
            <div>
              <strong>{checkCounts.fail ? "Fix the Failed Checks Before Continuing" : checkCounts.warn ? "Ready, with Warnings" : "Everything Is Ready"}</strong>
              <span>{checkCounts.pass} passed · {checkCounts.warn} warnings · {checkCounts.fail} failed{checkCounts.info ? ` · ${checkCounts.info} set up later` : ""}</span>
            </div>
            <button type="button" className="sp-btn sm" disabled={checksRunning} onClick={() => void runPreflight()}><RefreshCw size={14} aria-hidden="true" /> Run Checks</button>
          </div>}
          {checks.length === 0 && !checksRunning && <button type="button" className="sp-btn setup-go" onClick={() => void runPreflight()}><RefreshCw size={16} aria-hidden="true" />Run Checks</button>}
          {checkProblems.length > 0 && <CheckGrid checks={checkProblems} />}
          {checks.length > checkProblems.length && <details className="setup-advanced"><summary>Checks Without Problems</summary><CheckGrid checks={checks.filter((check) => !checkProblems.includes(check))} /></details>}
        </>}
        {activeStep === "identity" && <>
          <h2>Server Identity</h2>
          <p className="setup-intro">This is how players will see your server.</p>
          <div className="setup-card">
            <label className="setup-field">Server Title<input value={config.SERVER_TITLE} maxLength={64} onChange={(event) => setConfig({ ...config, SERVER_TITLE: event.target.value })} /></label>
            <div className="setup-field">
              <span id="setup-region-label">Region</span>
              <div className="setup-chips" role="radiogroup" aria-labelledby="setup-region-label">
                {regions.map((region) => <button type="button" key={region} role="radio" aria-checked={config.SERVER_REGION === region} className={`setup-chip${config.SERVER_REGION === region ? " selected" : ""}`} onClick={() => setConfig({ ...config, SERVER_REGION: region })}>{region}</button>)}
              </div>
            </div>
            <div className="setup-field">
              <span>Server Browser Preview</span>
              <div className="setup-browser-preview">
                <span className="setup-browser-thumb" aria-hidden="true"><img src="/images/features/five_survivors.png" alt="" /></span>
                <div>
                  <strong>{config.SERVER_TITLE.trim() || "Unnamed Server"}</strong>
                  <span>{config.SERVER_REGION} · Dune Docker · {isPublic ? "Public" : "Local Network Only"}</span>
                </div>
              </div>
            </div>
          </div>
          <div className="setup-card">
            <h3 id="setup-mode-label">Who Should Be Able to Join?</h3>
            <p className="setup-card-sub">Sets the address your server announces.</p>
            <div className="setup-tiles setup-tiles-narrow" role="radiogroup" aria-labelledby="setup-mode-label">
              <button type="button" role="radio" aria-checked={isPublic} aria-label="Install Mode: Public" className={`setup-tile${isPublic ? " selected" : ""}`} onClick={() => setConfig({ ...config, SERVER_IP_MODE: "public" })}>
                <span className="setup-tile-radio" aria-hidden="true" />
                <span className="setup-tile-icon"><Globe size={18} aria-hidden="true" /></span>
                <strong>Everyone on the Internet</strong>
                <span>Listed publicly. You forward game ports on your router next.</span>
              </button>
              <button type="button" role="radio" aria-checked={!isPublic} aria-label="Install Mode: Local" className={`setup-tile${!isPublic ? " selected" : ""}`} onClick={() => setConfig({ ...config, SERVER_IP_MODE: "local" })}>
                <span className="setup-tile-radio" aria-hidden="true" />
                <span className="setup-tile-icon"><House size={18} aria-hidden="true" /></span>
                <strong>Only My Network</strong>
                <span>For LAN parties and testing. No port forwarding needed.</span>
              </button>
            </div>
          </div>
          <details className="setup-advanced" open={advancedOpen} onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}>
            <summary>Advanced Settings</summary>
            <div className="setup-form-grid">
              <label className="setup-field">Server IP<input value={config.SERVER_IP} onChange={(event) => setConfig({ ...config, SERVER_IP: event.target.value })} /><small>Leave on <code>auto</code> to detect it.</small></label>
              <label className="setup-field">Server Hostname (Datacenter ID)<input placeholder="game.example.com" value={config.HOST_DATACENTER_ID} onChange={(event) => setConfig({ ...config, HOST_DATACENTER_ID: event.target.value })} /></label>
              <label className="setup-field">Steam App ID<input value={config.STEAM_APP_ID} onChange={(event) => setConfig({ ...config, STEAM_APP_ID: event.target.value })} /></label>
            </div>
            <p className="muted">{DATACENTER_ID_GUIDANCE}</p>
          </details>
          {!config.SERVER_TITLE.trim() && <p className="danger-note">Enter a server title.</p>}
          {serverIpMissing && <p className="danger-note">Enter the Server IP, or auto to detect it.</p>}
          {!datacenterIdValid && <p className="danger-note">Enter a valid hostname or short ID using only letters, numbers, dots, and hyphens.</p>}
          {steamAppIdMissing && <p className="danger-note">Enter the Steam App ID.</p>}
        </>}
        {activeStep === "token" && <>
          <h2>Funcom Token</h2>
          <p className="setup-intro">Funcom needs a key so your server shows up in the official server browser. When you continue, the console saves it securely on this server and keeps it out of logs.</p>
          <div className="setup-card setup-token-card">
            <div>
              <h3>How to Get One</h3>
              <ol className="setup-howto">
                <li>Open <a href="https://account.duneawakening.com/" target="_blank" rel="noreferrer noopener">account.duneawakening.com</a> and sign in.</li>
                <li>Go to self-hosting and create a token.</li>
                <li>Copy the token and paste it here.</li>
              </ol>
            </div>
            <div>
              <label className="setup-field">Token<SecretInput value={token} onChange={(event) => setToken(event.target.value)} placeholder="Paste token" /></label>
              {existingToken && !token && <p className="setup-pill ok"><CheckIcon size={12} aria-hidden="true" /> Existing Token Already Saved</p>}
              {existingToken && !token && <p className="muted">Paste a new one only if you want to replace it.</p>}
              {token && <p className="setup-pill ok"><KeyRound size={12} aria-hidden="true" /> Ready to Save</p>}
              {!hasToken && <p className="theme-note">Paste your Funcom self-host token to continue to deployment.</p>}
            </div>
          </div>
        </>}
        {activeStep === "ports" && <>
          <h2>Ports and Firewall</h2>
          <p className="setup-intro">{isPublic ? "For players to reach you, these three rules have to point at this Docker host." : "Local network mode needs no port forwarding. Keep this list for when you go public."}</p>
          <div className="setup-card">
            <div className="setup-net-diagram" aria-hidden="true">
              <div className="setup-net-node"><Gamepad2 size={20} /><strong>Players</strong><small>Internet</small></div>
              <span className="setup-net-wire" />
              <div className="setup-net-node"><Router size={20} /><strong>Router / Firewall</strong><small>Forward Here</small></div>
              <span className="setup-net-wire" />
              <div className="setup-net-node target"><Monitor size={20} /><strong>This Host</strong><small>Docker</small></div>
            </div>
            <div className="setup-port-list">
              {forwardRules.map((rule) => <div className="setup-port-row" key={rule.port}>
                <span className="setup-port"><strong>{rule.protocol} {rule.port}</strong></span>
                <span className="setup-port-purpose">{rule.purpose}</span>
                <button type="button" className="sp-btn sm" onClick={() => void copyText(rule.port, `${rule.port}/${rule.protocol.toLowerCase()}`)}><Copy size={13} aria-hidden="true" /> {copyLabel(rule.port)}</button>
              </div>)}
            </div>
          </div>
          <div className="setup-card">
            <h3>Instructions for Your Setup</h3>
            <div className="setup-tabs" role="tablist">
              {([["router", "Home Router"], ["ufw", "ufw (Linux)"], ["cloud", "Cloud Firewall"]] as const).map(([key, label]) => <button type="button" role="tab" key={key} aria-selected={portsTab === key} className={portsTab === key ? "selected" : ""} onClick={() => setPortsTab(key)}>{label}</button>)}
            </div>
            {portsTab === "router" && <p className="muted">Open your router's admin page, find port forwarding, and add one rule per line above that points at this Docker host's local IP address.</p>}
            {portsTab === "ufw" && <div className="setup-snippet"><pre>{ufwCommands}</pre><button type="button" className="sp-btn sm" onClick={() => void copyText("ufw", ufwCommands)}><Copy size={13} aria-hidden="true" /> {copyLabel("ufw")}</button></div>}
            {portsTab === "cloud" && <p className="muted">Open your provider's firewall (Hetzner, OVH, AWS and similar) and add inbound rules for the three lines above, targeting this server.</p>}
          </div>
          <div className="setup-private-warning">
            <ShieldAlert size={18} aria-hidden="true" />
            <div><strong>Do Not Publicly Expose</strong> the Dune Docker Console ({adminPort}/TCP), Postgres, Director, TextRouter, RabbitMQ Admin, the local RabbitMQ management mirror, or the internal map ports starting at {wizardPorts.igwBase}/UDP. Use LAN access, VPN, an SSH tunnel, or a protected reverse proxy for the console.</div>
          </div>
          <details className="setup-advanced">
            <summary>More About Ports</summary>
            <div className="action-sections">
              <section className="action-section">
                <h4>Game Map Ports</h4>
                <p>Game UDP ports start at {wizardPorts.clientBase} and increase as maps are started. Overmap commonly uses {wizardPorts.clientBase} and Survival_1 commonly uses {wizardPorts.clientBaseSecondary}. The {gamePortRange} range covers normal map growth.</p>
              </section>
              <section className="action-section">
                <h4>Optional Direct Listing Ping</h4>
                <p>{DIRECT_LISTING_PING_GUIDANCE}</p>
              </section>
              <section className="action-section">
                <h4>Internal Map Traffic</h4>
                <p>IGW/S2S UDP ports start at {wizardPorts.igwBase} for map-to-map traffic inside the console. Do not forward these publicly for a normal single-host Docker setup.</p>
              </section>
            </div>
          </details>
        </>}
        {activeStep === "review" && <>
          <h2>Review</h2>
          <p className="setup-intro">One last look, then the deployment starts.</p>
          <div className="setup-review-grid">
            <section className="setup-card">
              <header><h3>Server Identity</h3><button type="button" className="sp-btn ghost sm" onClick={() => goToStep("identity")}><Pencil size={12} aria-hidden="true" /> Edit</button></header>
              <ReviewFacts items={[
                ["Title", config.SERVER_TITLE],
                ["Region", config.SERVER_REGION],
                ["Mode", titleCase(config.SERVER_IP_MODE)],
                ["Server IP", config.SERVER_IP],
                ["Server Hostname (Datacenter ID)", config.HOST_DATACENTER_ID],
                ["Steam App ID", config.STEAM_APP_ID]
              ]} />
            </section>
            <section className="setup-card">
              <header><h3>Network / Ports</h3><button type="button" className="sp-btn ghost sm" onClick={() => goToStep("ports")}><Pencil size={12} aria-hidden="true" /> Edit</button></header>
              <ReviewFacts items={[
                ["Public Game UDP", `${gamePortRange}/UDP`],
                ["Public RabbitMQ Game", `${wizardPorts.rmqGame}/TCP`],
                ["Public RabbitMQ Game HTTP", `${wizardPorts.rmqGameHttp}/TCP`],
                ["Optional Direct Listing Ping", "32000–32015/UDP"],
                ["Admin Panel", `${adminPort}/TCP Private Only`],
                ["Internal Services", "Don't Expose Publicly"]
              ]} />
            </section>
            <section className="setup-card">
              <header><h3>Auth / Token</h3><button type="button" className="sp-btn ghost sm" onClick={() => goToStep("token")}><Pencil size={12} aria-hidden="true" /> Edit</button></header>
              <ReviewFacts items={[
                ["Funcom Token", token ? "Ready to Save" : "Not entered in this session"],
                ["Admin Auth", "Enabled Unless ADMIN_AUTH_DISABLED is Set"],
                ["Secret Storage", "Saved Privately on Server"]
              ]} />
            </section>
            <section className="setup-card setup-warning-card">
              <header><h3>Warnings / Missing Values</h3></header>
              <ul className="requirements">
                {!token && <li>Funcom Token was not entered in this wizard session. Existing token file may still be used if present.</li>}
                {config.SERVER_IP === "auto" && <li>Server IP is set to auto. Confirm Home readiness after setup to verify advertised IP.</li>}
                <li>Deployment starts a fresh local world and keeps a backup of existing local setup files when they exist.</li>
              </ul>
            </section>
          </div>
          <div className="setup-estimate">
            <span><Download size={14} aria-hidden="true" /> Downloads the Game Server Files</span>
            <span><Clock size={14} aria-hidden="true" /> First Deployment Can Take a While</span>
            <span><HardDrive size={14} aria-hidden="true" /> Keep Enough Free Disk Space</span>
          </div>
          <details className="technical-details setup-advanced">
            <summary>Advanced Review Data</summary>
            <pre className="mini-output">{JSON.stringify(config, null, 2)}</pre>
          </details>
        </>}
        {activeStep === "install" && <>
          <h2>{mode === "first-run" ? "Deploy Server" : "Redeploy Server"}</h2>
          <p className="setup-intro">{mode === "first-run"
            ? "This starts the Dune Docker deployment. The console will prepare local settings, download required server assets, update the database, and start the game services. The deployment keeps running on the server if you close this page."
            : "This reapplies your server identity and Funcom Token settings, then restarts the deployment flow so the console uses the updated values. Keep this page open while the progress updates."}</p>
          <button type="button" className="sp-btn primary setup-go" disabled={deploymentRunning || deploymentSucceeded} onClick={init}>
            {deploymentSucceeded
              ? mode === "first-run" ? "Deployment Complete" : "Redeploy Complete"
              : deploymentRunning
                ? mode === "first-run" ? "Deploying..." : "Redeploying..."
                : mode === "first-run" ? "Start Deployment" : "Start Redeploy"}
          </button>
          <TaskProgress task={task} />
        </>}
        {activeStep === "finish" && <div className="setup-finish">
          <div className="setup-finish-badge" aria-hidden="true"><PartyPopper size={34} /></div>
          <h2>Congratulations</h2>
          <p className="setup-intro">{restoreDone
            ? "The system backup was restored. This host now carries the archive's configuration, credentials and database."
            : mode === "first-run" ? "The server was installed successfully. The full console is ready to open." : "Setup completed successfully. The server has been redeployed and the full console is still available."}</p>
          {consoleUrl && <div className="setup-console-link">
            <span>Dune Docker Console</span>
            <a href={consoleUrl}>{consoleUrl} <ExternalLink size={13} aria-hidden="true" /></a>
            <button type="button" className="sp-btn sm" onClick={() => void copyText("console", consoleUrl)}><Copy size={13} aria-hidden="true" /> {copyLabel("console")}</button>
          </div>}
          {consoleUrl && <p className="muted setup-console-hint">Bookmark it. From outside your network, open it through a VPN or SSH tunnel.</p>}
          {mode === "first-run" && <>
            <p className="success-note setup-success-countdown">{restoreDone ? "Restarting the console in " : "Redirecting to the full console in "}<strong>{redirectCountdown ?? completionRedirectSeconds}</strong> seconds.</p>
            {!restoreDone && <p className="success-note setup-open-console-row">Ready to Explore? <button type="button" className="setup-open-console" onClick={() => { setRedirectCountdown(null); onSetupCompleteRef.current?.(); }}>Open the Console Now</button></p>}
          </>}
          {restoreDone && <p className="muted">The archive's admin password is now this host's, so you may be asked to sign in again.</p>}
          {startWarning && <p className="danger-note">The Battlegroup did not start: {startWarning} Start it from Home once the console is back.</p>}
          <p className="muted">Game services can take several minutes to warm up, and the in-game browser can take a little longer to show the server.</p>
        </div>}
        <div className="setup-controls">
          <button type="button" className="sp-btn" disabled={step === 0} onClick={() => setStep(step - 1)}>Back</button>
          <button type="button" className="sp-btn primary" disabled={step === steps.length - 1 || !activeStepReady} onClick={nextStep}>Next</button>
        </div>
      </div>
    </section>
    </>
  );
}

export function configFromSetupState(values: Record<string, unknown> | undefined): SetupConfig {
  const next = { ...defaultSetupConfig };
  for (const key of Object.keys(next) as Array<keyof SetupConfig>) {
    const value = values?.[key];
    if (value !== undefined && String(value).trim()) next[key] = String(value);
  }
  if (values?.HOST_DATACENTER_ID === undefined && String(values?.SERVER_PROVIDER || "").trim()) {
    next.HOST_DATACENTER_ID = String(values?.SERVER_PROVIDER);
  }
  return next;
}

export function validDatacenterId(value: string) {
  return value.length <= 253 && datacenterIdPattern.test(value);
}

function ReviewFacts({ items }: { items: [string, string][] }) {
  // Long constants like ADMIN_AUTH_DISABLED may only wrap at their underscores.
  return <Facts items={items.map(([label, value]) => [label, (value || "Not set").split("_").map((part, index) => index === 0 ? part : <Fragment key={index}>_<wbr />{part}</Fragment>)])} />;
}

function titleCase(value: string) {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}
