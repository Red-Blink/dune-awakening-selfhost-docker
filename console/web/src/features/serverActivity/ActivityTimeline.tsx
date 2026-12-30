import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { openable } from "../../spatial";

export type TimelineEntry = {
  id: string;
  at: string;
  icon: LucideIcon;
  tone?: "ok" | "warn" | "bad" | "";
  who: ReactNode;
  what?: ReactNode;
  meta?: ReactNode;
  side?: ReactNode;
  /** Opens the entry in place. Entries without it are plain text. */
  open?: (origin: HTMLElement) => void;
};

const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });
const clockFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

export function TimelineHead({ entry }: { entry: TimelineEntry }) {
  const Icon = entry.icon, at = new Date(entry.at);
  return <>
    <time dateTime={entry.at} title={at.toLocaleString()} data-no-translate>{clockFormat.format(at)}</time>
    <span className={`sp-activity-node ${entry.tone || ""}`} aria-hidden="true"><Icon size={16} /></span>
    <div><strong>{entry.who}</strong>{entry.what && <> <span className="sp-activity-what">{entry.what}</span></>}{entry.meta && <small>{entry.meta}</small>}</div>
    <div className="sp-activity-side">{entry.side}</div>
  </>;
}

function groupOf(at: Date, now: number): { key: string; label: ReactNode } {
  const today = new Date(now), yesterday = new Date(now);
  yesterday.setDate(today.getDate() - 1);
  if (now - at.getTime() < 3_600_000) return { key: "hour", label: "Last Hour" };
  if (at.toDateString() === today.toDateString()) return { key: "today", label: "Earlier Today" };
  if (at.toDateString() === yesterday.toDateString()) return { key: "yesterday", label: "Yesterday" };
  return { key: at.toDateString(), label: <span data-no-translate>{dayFormat.format(at)}</span> };
}

/** Entries, newest first, grouped by time on one rail. */
export function ActivityTimeline({ label, entries, now }: { label: string; entries: TimelineEntry[]; now: number }) {
  const groups: { key: string; label: ReactNode; entries: TimelineEntry[] }[] = [];
  for (const entry of entries) {
    const group = groupOf(new Date(entry.at), now);
    if (groups.at(-1)?.key !== group.key) groups.push({ ...group, entries: [] });
    groups.at(-1)!.entries.push(entry);
  }
  return <div className="sp-activity-timeline" role="list" aria-label={label}>{groups.map((group) => <div className="sp-activity-day" role="presentation" key={group.key}>
    <h3>{group.label}</h3>
    {group.entries.map((entry) => <div className="sp-activity-item" role="listitem" key={entry.id}>
      <div className="sp-activity-row" {...(entry.open ? { ...openable(entry.open), "aria-haspopup": "dialog" as const } : {})}><TimelineHead entry={entry} /></div>
    </div>)}
  </div>)}</div>;
}
