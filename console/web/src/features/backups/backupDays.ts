type Row = Record<string, unknown>;
/** One archive in a list, whichever kind of backup it is. */
export type BackupEntry = { name: string; created: string; source: string; size: string; row: Row };
const pad = (value: number) => String(value).padStart(2, "0");
const dayKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** The server prints local times without a zone; ISO times are moved to this browser's clock. */
export function backupMoment(created: string) {
  const plain = created.match(/(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::\d{2})?(.*)$/);
  if (!plain) return null;
  if (!/\dT\d/.test(created)) return { day: plain[1], time: plain[2] };
  const date = new Date(created);
  return Number.isNaN(date.getTime()) ? null : { day: dayKey(date), time: `${pad(date.getHours())}:${pad(date.getMinutes())}` };
}

/** "Today, 17:00", "Yesterday, 05:00" or "Thu, 24 Dec, 18:02". A text without a date stays as it is. */
export function momentLabel(created: string, now = new Date()) {
  const moment = backupMoment(created);
  if (!moment) return created;
  const near = (offset: number) => dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)) === moment.day;
  const [year, month, date] = moment.day.split("-").map(Number);
  const day = near(0) ? "Today" : near(-1) ? "Yesterday" : near(1) ? "Tomorrow" : new Date(year, month - 1, date).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  return `${day}, ${moment.time}`;
}

/** Always the last seven days, oldest first, with what was backed up on each. */
export function backupWeek(entries: BackupEntry[], now = new Date()) {
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6 + index), day = dayKey(date);
    return { day, date, today: index === 6, entries: entries.filter((entry) => backupMoment(entry.created)?.day === day).reverse() };
  });
}

/** Why the archive exists, in the words of the list. */
export function backupSource(type: unknown) {
  const text = String(type || "");
  if (/automatic/i.test(text)) return "Scheduled";
  if (/pre-update/i.test(text)) return "Before Update";
  if (/restore safety/i.test(text)) return "Before Restore";
  return text.replace(/\s+Backup$/i, "") || "Unknown";
}
