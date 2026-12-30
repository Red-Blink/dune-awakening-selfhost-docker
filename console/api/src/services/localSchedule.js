// Recurring local times ("HH:MM" in an IANA timezone), for scheduled in-game
// messages and the daily report of webhooks.
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const formatterCache = new Map();

export function nextScheduledRun(schedule, after = new Date(), excludedLocalDate = "") {
  const [wantedHour, wantedMinute] = String(schedule.time || "").split(":").map(Number);
  const start = Math.floor(after.getTime() / 60_000) * 60_000 + 60_000;
  const limit = start + 9 * 24 * 60 * 60_000;
  for (let timestamp = start; timestamp <= limit; timestamp += 60_000) {
    const parts = localDateParts(new Date(timestamp), schedule.timezone);
    if (parts.hour !== wantedHour || parts.minute !== wantedMinute) continue;
    if (excludedLocalDate && parts.date === excludedLocalDate) continue;
    if (schedule.frequency === "weekly" && !schedule.daysOfWeek.includes(parts.weekday)) continue;
    return new Date(timestamp).toISOString();
  }
  throw new Error("Could not determine the next scheduled delivery for this timezone.");
}

export function localDateParts(date, timezone) {
  let formatter = formatterCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    formatterCache.set(timezone, formatter);
  }
  const values = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    weekday: WEEKDAYS.indexOf(values.weekday),
    hour: Number(values.hour),
    minute: Number(values.minute)
  };
}

export function validateTimezone(value) {
  const timezone = String(value || "").trim();
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone }).format();
  } catch {
    throw new Error("Timezone must be a valid IANA timezone, such as UTC or America/New_York.");
  }
  return timezone;
}

export function validateTime(value) {
  const time = String(value || "").trim();
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("Time must use the 24-hour HH:MM format.");
  return time;
}
