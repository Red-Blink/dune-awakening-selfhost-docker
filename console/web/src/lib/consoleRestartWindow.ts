// One "the Console needs to restart" window for every setting that needs it
// (#1786): a 10 second countdown with Restart now and Later, and, after Later,
// a banner that stays until the Console has restarted. The pieces that draw it
// live in ConsoleRestartHost; this module is only the shared state, so any
// panel can ask without being passed a prop.

export const RESTART_COUNTDOWN_SECONDS = 10;

export type RestartPending = { since: string; reason: string; restartToken?: string };
export type RestartChoice = "now" | "later";
type Offer = { reason: string; settle: (choice: RestartChoice) => void; promise: Promise<RestartChoice> };

const listeners = new Set<() => void>();
let offer: Offer | null = null;
let pending: RestartPending | null = null;
let hostCount = 0;
const emit = () => listeners.forEach((listener) => listener());

export const subscribeRestartWindow = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const currentRestartOffer = () => offer;
export const currentRestartPending = () => pending;

// The host registers while it is mounted. With none (a panel rendered on its
// own) a request restarts at once, as before.
export function registerRestartHost(): () => void {
  hostCount += 1;
  return () => { hostCount = Math.max(0, hostCount - 1); };
}

export function setRestartPending(next: RestartPending | null) {
  pending = next;
  emit();
}

export function askToRestartConsole(reason: string): Promise<RestartChoice> {
  if (!hostCount) return Promise.resolve("now");
  if (offer) return offer.promise;
  let settle: (choice: RestartChoice) => void = () => {};
  const promise = new Promise<RestartChoice>((resolve) => { settle = resolve; });
  offer = { reason, promise, settle: (choice) => { offer = null; emit(); settle(choice); } };
  emit();
  return promise;
}

export function settleRestartOffer(choice: RestartChoice) {
  offer?.settle(choice);
}
