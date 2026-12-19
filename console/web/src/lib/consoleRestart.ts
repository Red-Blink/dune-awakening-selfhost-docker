import { ApiError, post } from "../api/client";
import { askToRestartConsole, setRestartPending } from "./consoleRestartWindow";

type ConsoleState = { instanceId?: string; config?: Record<string, unknown> };
async function readState(): Promise<ConsoleState> {
  const response = await fetch("/api/auth/state", { cache: "no-store", signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("The Console is reconnecting.");
  return response.json();
}

// A restart is ready only when a different API process reports the saved
// configuration. The old process and proxy error pages cannot complete it.
type RestartOptions = { onRestarting?: () => void; onTimeout?: (message: string) => void; restartToken?: string };

// The restart request. With a restartToken (handed back by a save that ended
// the caller's session, such as disabling Discord sign in) it needs no session.
async function requestRestart(restartToken?: string) {
  if (!restartToken) { await post("/api/setup/discord-restart", {}); return; }
  const response = await fetch("/api/setup/discord-restart", { method: "POST", headers: { "content-type": "application/json", "x-console-restart-token": restartToken }, body: "{}" });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    throw new ApiError(body.error || "The Console could not be restarted.", response.status, body);
  }
}

export async function restartConsoleAndReload(
  matchConfig: (config: Record<string, unknown>) => boolean,
  { onRestarting, onTimeout, restartToken }: RestartOptions = {}
): Promise<void> {
  const before = await readState();
  if (!before.instanceId) throw new Error("Reload the Console before restarting it.");
  onRestarting?.();
  try {
    await requestRestart(restartToken);
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) throw error;
    // The helper may have started even if its response was interrupted.
  }
  const deadline = Date.now() + 10 * 60 * 1000;
  for (let i = 0; i < 300 && Date.now() < deadline; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const state = await readState();
      if (state.instanceId && state.instanceId !== before.instanceId && matchConfig(state.config || {})) {
        window.location.replace("/");
        return;
      }
    } catch { /* container mid-recreate; keep polling */ }
  }
  onTimeout?.("The Console is taking longer than expected to rebuild. Check the server, then reload this page when the Console is ready.");
}

// A saved setting needs a restart: show the shared window (10 s countdown,
// Restart now, Later). "later" leaves the restart-pending banner up and
// restarts nothing; otherwise this is restartConsoleAndReload.
export async function offerConsoleRestart(
  matchConfig: (config: Record<string, unknown>) => boolean,
  { reason, ...options }: RestartOptions & { reason: string }
): Promise<"restarted" | "later"> {
  setRestartPending({ since: new Date().toISOString(), reason, restartToken: options.restartToken });
  const choice = await askToRestartConsole(reason);
  if (choice === "later") return "later";
  await restartConsoleAndReload(matchConfig, options);
  return "restarted";
}
