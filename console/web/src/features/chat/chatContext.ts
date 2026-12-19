import type { ChatRow } from "../../api/chat";
import { friendlyMapName } from "../maps/mapNames";

const squash = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export function chatContextLines(row: Pick<ChatRow, "channel" | "context"> & Partial<Pick<ChatRow, "contextName">>): string[] {
  if (!row.context) return [];
  if (row.channel === "Guild") {
    const id = `Guild ${row.context}`;
    return row.contextName ? [row.contextName, id] : [id];
  }
  const region = row.context.replace(/\.[0-9]+$/, "");
  const map = friendlyMapName(region);
  // Single-instance labels carry the dimension and often repeat the map ("Arrakeen_0").
  const name = (row.contextName ?? "").replace(/_[0-9]+$/, "");
  const label = squash(name) !== squash(region) ? name : "";
  return [label ? `${map} · ${label}` : map, row.context];
}
