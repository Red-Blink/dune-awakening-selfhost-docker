import { api, post } from "./client";

// Outgoing webhooks (console/api/src/services/webhookNotifier.js). Stored URLs
// and signing secrets are secrets: the API returns only `hasUrl` / `urlHint`
// and `hasSigningSecret`. Saving a webhook without `url` or `signingSecret`
// keeps the stored value; `signingSecret: ""` removes it.
export type WebhookEvent = "serverRestart" | "mapStarted" | "mapStopped" | "gameUpdate" | "consoleUpdate" | "dailyReport";
export type WebhookType = "discord" | "generic";
export type RestartScope = "battlegroup" | "map" | "service";
export type TriggerKind = "manual" | "automatic";
export type MentionMode = "never" | "failures" | "always";

export type WebhookDelivery = { at: string; event: string; ok: boolean; status: number; error: string };

export type Webhook = {
  id: string;
  name: string;
  type: WebhookType;
  enabled: boolean;
  events: WebhookEvent[];
  restartScopes: RestartScope[];
  restartTriggers: TriggerKind[];
  restartFailuresOnly: boolean;
  mapCategories: string[];
  mapTriggers: TriggerKind[];
  dailyReportTime: string;
  dailyReportTimezone: string;
  discordMentionRoleId: string;
  discordMentionOn: MentionMode;
  hasUrl: boolean;
  urlHint: string;
  hasSigningSecret: boolean;
  lastDelivery: WebhookDelivery | null;
};

export type MapCategoryOption = { id: string; label: string };

export type WebhookSettings = {
  updateCheckMinutes: number;
  webhooks: Webhook[];
  limits: { maxWebhooks: number; updateCheckMinutes: { min: number; max: number } };
  mapCategories: MapCategoryOption[];
};

export type WebhookDraft = Omit<Webhook, "id" | "hasUrl" | "urlHint" | "hasSigningSecret" | "lastDelivery"> & { id?: string; url?: string; signingSecret?: string };

export const webhooksApi = {
  settings: () => api<WebhookSettings>("/api/settings/webhooks", { cache: "no-store" }),
  save: (updateCheckMinutes: number, webhooks: WebhookDraft[]) =>
    post<WebhookSettings>("/api/settings/webhooks", { updateCheckMinutes, webhooks }),
  test: (id: string) => post<{ ok: boolean; status: number; error: string }>("/api/settings/webhooks/test", { id })
};
