import { api } from "./client";
import { giveRoute } from "./giveRoute";

export const worldDataApi = {
  storage: () => api<{ rows: Record<string, unknown>[]; capabilities: Record<string, unknown>; reason?: string }>("/api/storage"),
  storageItems: (id: string) => api<{ rows: Record<string, unknown>[]; capabilities: Record<string, unknown>; reason?: string }>(`/api/storage/${encodeURIComponent(id)}/items`),
  storageGiveItem: (id: string, body: { itemName: string; quantity: number; confirmation: string }) => giveRoute<{ supported: boolean; result?: Record<string, unknown>; reason?: string }>({ mode: "give", target: { type: "storage", actorId: id }, items: [{ itemName: body.itemName, quantity: body.quantity }], confirmation: body.confirmation }),
  storageExportUrl: (id: string) => `/api/storage/${encodeURIComponent(id)}/export`
};
