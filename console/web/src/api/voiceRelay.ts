import { api, post } from "./client";

// Voice relay (console/api/src/services/voiceRelay.js). The fingerprint is public by design:
// players compare or pin it in their client file.
export type VoiceRelayStatus = {
  available: boolean;
  enabled: boolean;
  running: boolean;
  state: string;
  health: string;
  port: number;
  maxRange: number;
  fingerprint: string;
  // The Director container is up (false while the battlegroup is stopped).
  directorRunning: boolean;
  // A Director restart would apply a pending change, or load the signed-token library.
  restartNeeded: boolean;
  // The running Director loads the signed-token library; without it the relay refuses its tokens.
  signedTokens: boolean;
  // Paused with `dune voice-relay pause`: voice is off for players, no Director restart needed.
  paused: boolean;
  tokenTtlHours: number;
  // The server's BattlEye setting is on (globally or for a map/partition): the relay can't run.
  battleye: boolean;
  // "battleye" when the relay was stopped because BattlEye was turned on.
  stoppedReason: string;
  busy: string;
  // Whether kicks, bans and voice blocks reach the relay: the presence feed's last database read.
  presence?: "live" | "stale" | "stopped";
};

export type VoiceRelayConfig = { enabled: boolean; port?: number; maxRange?: number };

// Minutes a voice block lasts; null = until removed.
export type VoiceBlockMinutes = 15 | 60 | 1440 | 10080 | null;
export const VOICE_BLOCK_REASON_LENGTH = 200;

export type VoiceBlock = { flsId: string; characterName: string; funcomId: string; reason: string; by: string; createdAt: string; until: string };
// enforced: the relay's rules were updated. notice: what became of the whisper to the player.
export type VoiceBlockResult = { ok: boolean; block?: VoiceBlock; wasBlocked?: boolean; enforced: boolean; notice: "sent" | "deferred" | "offline" | "failed" | "none" };

export function voiceBlockUntil(block: { until?: string }) {
  return block.until ? `Until ${new Date(block.until).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : "Until removed";
}

const playerVoiceBlock = (playerId: string) => `/api/players/${encodeURIComponent(playerId)}/voice-block`;

export const voiceBlocksApi = {
  list: () => api<{ blocks: VoiceBlock[] }>("/api/players/voice-blocks", { cache: "no-store" }),
  block: (playerId: string, durationMinutes: VoiceBlockMinutes, reason: string) => post<VoiceBlockResult>(playerVoiceBlock(playerId), { durationMinutes, reason }),
  unblock: (playerId: string) => api<VoiceBlockResult>(playerVoiceBlock(playerId), { method: "DELETE" }),
  removeByAccount: (flsId: string) => api<VoiceBlockResult>(`/api/players/voice-blocks/${encodeURIComponent(flsId)}`, { method: "DELETE" })
};

export type JoinedMode = "off" | "first" | "every";
export type VoiceNoticeSettings = { joined: JoinedMode; tipEnabled: boolean; tipText: string; url: string };
export type VoiceNotices = { settings: VoiceNoticeSettings; defaults: VoiceNoticeSettings; maxTipLength: number; tipsSent: number; optedOut: number; canReply: boolean };

export const voiceNoticesApi = {
  get: () => api<VoiceNotices>("/api/settings/voice-relay/notices", { cache: "no-store" }),
  save: (settings: VoiceNoticeSettings) => post<VoiceNotices>("/api/settings/voice-relay/notices", { settings }),
  resetTips: () => post<VoiceNotices>("/api/settings/voice-relay/notices", { resetTips: true }),
  clearOptOuts: () => post<VoiceNotices>("/api/settings/voice-relay/notices", { clearOptOuts: true })
};

export const voiceRelayApi = {
  status: () => api<VoiceRelayStatus>("/api/settings/voice-relay", { cache: "no-store" }),
  configure: (body: VoiceRelayConfig) => post<VoiceRelayStatus>("/api/settings/voice-relay", body),
  rotateKey: () => post<VoiceRelayStatus>("/api/settings/voice-relay/rotate-key", { confirmed: true })
};
