import type { ScheduledMapMessage } from "../api/admin";

export function browserTimezone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function supportedTimezones() {
  const supportedValuesOf = (Intl as typeof Intl & { supportedValuesOf?: (key: "timeZone") => string[] }).supportedValuesOf;
  return [...new Set(["UTC", browserTimezone(), ...(supportedValuesOf ? supportedValuesOf("timeZone") : [])])];
}

export function lastResultLabel(schedule: ScheduledMapMessage) {
  if (schedule.lastStatus === "never") return "Not sent yet";
  if (schedule.lastStatus === "sent") return `Sent to ${schedule.lastRecipients} player${schedule.lastRecipients === 1 ? "" : "s"}`;
  if (schedule.lastStatus === "skipped") return "No players online";
  if (schedule.lastStatus === "missed") return "Missed while offline";
  return schedule.lastStatus === "running" ? "Sending..." : "Delivery failed";
}
