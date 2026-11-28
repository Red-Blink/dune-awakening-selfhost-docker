import { api, post } from "./client";

// Outgoing webhooks (console/api/src/services/webhookNotifier.js). Stored URLs
// and signing secrets are secrets: the API returns only `hasUrl` / `urlHint`
// and `hasSigningSecret`. Saving a webhook without `url` or `signingSecret`
// keeps the stored value; `signingSecret: ""` removes it.
export type WebhookEvent = "serverRestart" | "gameUpdate" | "consoleUpdate";
export type WebhookType = "discord" | "generic";

export type WebhookDelivery = { at: string; event: string; ok: boolean; status: number; error: string };

export type Webhook = {
  id: string;
  name: string;
  type: WebhookType;
  enabled: boolean;
  events: WebhookEvent[];
  includeMapRestarts: boolean;
  hasUrl: boolean;
  urlHint: string;
  hasSigningSecret: boolean;
  lastDelivery: WebhookDelivery | null;
};

export type WebhookSettings = {
  updateCheckMinutes: number;
  webhooks: Webhook[];
  limits: { maxWebhooks: number; updateCheckMinutes: { min: number; max: number } };
};

export type WebhookDraft = Omit<Webhook, "id" | "hasUrl" | "urlHint" | "hasSigningSecret" | "lastDelivery"> & { id?: string; url?: string; signingSecret?: string };

export const webhooksApi = {
  settings: () => api<WebhookSettings>("/api/settings/webhooks", { cache: "no-store" }),
  save: (updateCheckMinutes: number, webhooks: WebhookDraft[]) =>
    post<WebhookSettings>("/api/settings/webhooks", { updateCheckMinutes, webhooks }),
  test: (id: string) => post<{ ok: boolean; status: number; error: string }>("/api/settings/webhooks/test", { id })
};
