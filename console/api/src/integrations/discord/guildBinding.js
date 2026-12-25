import { createAuditLimiter } from "./audit.js";

export const GUILD_MISMATCH_ROWS_PER_MINUTE = 10;
export const guildMismatchAuditLimiter = createAuditLimiter({ limit: GUILD_MISMATCH_ROWS_PER_MINUTE });
