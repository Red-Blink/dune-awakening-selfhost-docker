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
};

export type VoiceRelayConfig = { enabled: boolean; port?: number; maxRange?: number };

export const voiceRelayApi = {
  status: () => api<VoiceRelayStatus>("/api/settings/voice-relay", { cache: "no-store" }),
  configure: (body: VoiceRelayConfig) => post<VoiceRelayStatus>("/api/settings/voice-relay", body),
  rotateKey: () => post<VoiceRelayStatus>("/api/settings/voice-relay/rotate-key", { confirmed: true })
};
