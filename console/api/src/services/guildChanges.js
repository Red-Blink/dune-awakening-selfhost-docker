import { open } from "node:fs/promises";

// The audit log grows without bound, so only its end is read. Older changes stay
// in the log; the Guilds page shows the recent ones.
const TAIL_BYTES = 4 * 1024 * 1024;
const MAX_CHANGES = 50;

const PLAYER_ID = /^\/api\/guilds\/[^/]+\/members\/([^/]+)/;

// Without a guild id the changes of all guilds are returned.
export async function readGuildChanges(file, guildId, { tailBytes = TAIL_BYTES } = {}) {
  let handle;
  try {
    handle = await open(file, "r");
  } catch (error) {
    if (error.code === "ENOENT") return { rows: [] };
    throw error;
  }
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - tailBytes);
    const buffer = Buffer.alloc(size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    const lines = buffer.toString("utf8", 0, bytesRead).split("\n");
    if (start > 0) lines.shift(); // cut in the middle
    const rows = [];
    for (let index = lines.length - 1; index >= 0 && rows.length < MAX_CHANGES; index -= 1) {
      if (!lines[index].includes('"action":"guilds.')) continue;
      const row = parse(lines[index]);
      if (typeof row?.action !== "string" || !row.action.startsWith("guilds.") || row.detail?.supported !== true || (guildId !== null && String(row.detail.guildId) !== String(guildId))) continue;
      const result = row.detail.result || {};
      const single = result.playerId ?? row.detail.playerId ?? PLAYER_ID.exec(row.path || "")?.[1];
      rows.push({
        at: row.timestamp,
        ...(guildId === null ? { guildId: String(row.detail.guildId ?? "") } : {}),
        action: row.action.slice("guilds.".length),
        playerIds: (Array.isArray(result.playerIds) ? result.playerIds : single === undefined ? [] : [single]).map(String),
        roleId: Number(result.roleId ?? result.newRoleId) || 0,
        previousName: result.previousName || "",
        guildName: result.guildName || ""
      });
    }
    return { rows };
  } finally {
    await handle.close();
  }
}

function parse(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
