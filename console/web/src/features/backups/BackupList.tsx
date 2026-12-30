import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Archive, Database, Download, History, Lock, Trash2 } from "lucide-react";
import { Empty, Expand, MenuButton, RowActions, openable, Skeleton, useContextMenu, type MenuItem } from "../../spatial";
import { useFloatingFrame } from "../../skins/frame";
import { backupWeek, momentLabel, type BackupEntry } from "./backupDays";

/** The archives of one kind. Rows open into their own detail view, where a restore is reviewed first. */
/** Rows of the list before the rest is asked for. */
const PREVIEW = 10;

export function BackupList({ kind, entries, loading, busy, week = false, selecting, selected, onSelect, onSelectAll, downloadUrl, onDelete, holdDelete = false, onOpen, onClose, aside, children }: {
  kind: "database" | "system"; entries: BackupEntry[]; loading: boolean; busy: boolean;
  /** Seven days above the list, each of them filters the list. */
  week?: boolean;
  selecting: boolean; selected: Set<string>; onSelect: (name: string, checked: boolean) => void; onSelectAll: (names: string[]) => void;
  downloadUrl: (name: string) => string; onDelete: (entry: BackupEntry) => void; holdDelete?: boolean;
  /** Beside the list, below the week. */
  aside?: ReactNode;
  onOpen?: (entry: BackupEntry) => void; onClose?: () => void;
  children: (entry: BackupEntry, close: () => void) => ReactNode;
}) {
  const floating = useFloatingFrame();
  const [picked, setPicked] = useState("");
  const [open, setOpen] = useState<{ name: string; origin: HTMLElement } | null>(null);
  const menu = useContextMenu();
  const days = week ? backupWeek(entries) : [];
  const [long, setLong] = useState(false);
  // The newest backups of all days come first. A day in the strip narrows the list, and a second click widens it again.
  const day = days.some((item) => item.day === picked) ? picked : "";
  const matching = day ? [...(days.find((item) => item.day === day)?.entries || [])].reverse() : entries;
  const shown = week && !long && matching.length > PREVIEW ? matching.slice(0, PREVIEW) : matching;
  const names = shown.map((entry) => entry.name);
  const current = open && entries.find((entry) => entry.name === open.name);
  const system = kind === "system", Icon = system ? Lock : Database;
  const gone = Boolean(open && !current);
  // The archive was deleted while it was open.
  useEffect(() => { if (gone) { setOpen(null); onClose?.(); } }, [gone]);

  const show = (entry: BackupEntry, origin: HTMLElement) => { onOpen?.(entry); setOpen({ name: entry.name, origin }); };
  const head = (entry: BackupEntry) => <div className="sp-cell"><span className="sp-backups-mark"><Icon size={18} aria-hidden="true" /></span><div><strong className="sp-num">{momentLabel(entry.created) || entry.name}</strong><small>{entry.source}</small></div></div>;
  const label = (entry: BackupEntry) => `${system ? "System backup" : "Backup"} ${system ? entry.name : entry.created || entry.name}`;
  const items = (entry: BackupEntry): MenuItem[] => [
    { icon: Download, label: "Download", note: entry.size, href: downloadUrl(entry.name) },
    { icon: History, label: "Restore", note: "Review first", disabled: busy, run: (trigger) => {
      const row = trigger?.closest<HTMLElement>(".sp-row") || [...document.querySelectorAll<HTMLElement>(".sp-backups-rows .sp-row")].find((item) => item.dataset.name === entry.name);
      if (row) show(entry, row);
    } },
    "-",
    { icon: Trash2, label: "Delete Backup", danger: true, hold: holdDelete, disabled: busy, run: () => onDelete(entry) }
  ];
  const strip = week && <div className="sp-backups-week" role="group" aria-label="Restore Points by Day">{days.map((item) => <button type="button" key={item.day} aria-pressed={day === item.day} onClick={() => setPicked(day === item.day ? "" : item.day)}>
    <span className="sp-backups-bars" aria-hidden="true">{item.entries.slice(-12).map((entry) => <i key={entry.name} className={entry.source === "Scheduled" ? "" : "special"} />)}</span>
    <strong>{item.today ? "Today" : item.date.toLocaleDateString(undefined, { weekday: "short" })}</strong><small>{item.date.toLocaleDateString(undefined, { day: "numeric", month: "short" })}<span className="sr-only">, {item.entries.length}</span></small>
  </button>)}</div>;

  const list = <div className="sp-card flush sp-backups-list">{!entries.length && loading ? <Skeleton kinds={["rows"]} label="Loading Backups" />
      : !shown.length ? <Empty icon={Archive} title={entries.length ? "No Backups Here" : "No Backups Yet"}>{entries.length ? "Pick another day, or create a backup now." : system ? "Create a system backup to protect settings and credentials too." : "No database backups have been created yet."}</Empty>
      : <div className={`sp-rows sp-backups-rows ${selecting ? "selecting" : ""}`}>
        <div className="sp-rows-head">{selecting && <label className="sp-backups-check"><input type="checkbox" aria-label={system ? "Select all system backups" : "Select all backups"} disabled={busy} checked={names.length > 0 && names.every((name) => selected.has(name))} onChange={(event) => onSelectAll(event.target.checked ? names : [])} />{!floating && <span>Select All</span>}</label>}<span>Created</span><span>File</span><span>Size</span><span /></div>
        {shown.map((entry) => <div className="sp-row" data-name={entry.name} key={entry.name} {...openable((origin) => show(entry, origin), label(entry))} onContextMenu={(event) => menu.open(items(entry))(event)}>
          {selecting && <label className="sp-backups-check"><input type="checkbox" aria-label={`Select ${system ? "system " : ""}backup ${entry.name}`} disabled={busy} checked={selected.has(entry.name)} onChange={(event) => onSelect(entry.name, event.target.checked)} /></label>}
          {head(entry)}<span className={`sp-mono sp-backups-file ${floating ? "hide-s" : ""}`} data-no-translate title={entry.name}>{entry.name}</span><span className={floating ? "sp-num hide-s" : "sp-num sp-backups-size"} data-no-translate>{entry.size}</span>
          <span className="right">{floating ? <MenuButton className="ghost sm" label={`Actions for ${entry.name}`} items={items(entry)} /> : <RowActions label={`Actions for ${entry.name}`} items={items(entry)} />}</span>
        </div>)}
        {shown.length < matching.length && <button type="button" className="sp-btn ghost sp-backups-all" onClick={() => setLong(true)}>Show All {matching.length} Backups</button>}
      </div>}</div>;
  return <>
    {strip}
    {aside ? <div className="sp-cols" style={{ "--sp-a": "2.1fr", "--sp-b": "1fr" } as CSSProperties}>{list}{aside}</div> : list}
    {menu.element}
    {open && current && <Expand inline origin={open.origin} label={current.name} header={head(current)} width={720} height={system ? 640 : 560} className="sp-backups-view" onClose={() => { setOpen(null); onClose?.(); }}>{(close) => children(current, close)}</Expand>}
  </>;
}
