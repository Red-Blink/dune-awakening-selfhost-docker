import { memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { ArrowDown } from "lucide-react";
import type { LogLine } from "../features/logs/logParser";

export type LogViewerHandle = { find: (direction: 1 | -1) => { index: number; total: number }; show: (id: number) => void };

// Enough for reading; older lines are one click away and never slow the stream.
const PAGE = 600;
const LEVEL_LABELS = { info: "Info", warning: "Warning", error: "Error", debug: "Debug", "": "" } as const;
const clock = (at: number, local: boolean) => local ? new Date(at).toLocaleTimeString("en-GB") : new Date(at).toISOString().slice(11, 19);

function marked(text: string, query: string): ReactNode {
  const lower = text.toLowerCase(), needle = query.toLowerCase();
  // Lowercasing changes the length of a few characters; show those lines unmarked.
  if (!needle || lower.length !== text.length || !lower.includes(needle)) return text;
  const parts: ReactNode[] = [];
  let from = 0;
  for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, from)) {
    parts.push(text.slice(from, at), <mark key={at}>{text.slice(at, at + needle.length)}</mark>);
    from = at + needle.length;
  }
  return [...parts, text.slice(from)];
}

const Line = memo(function Line({ line, query, local, fresh }: { line: LogLine; query: string; local: boolean; fresh: boolean }) {
  return <div className={`sp-logs-line ${line.level} ${fresh ? "fresh" : ""}`} data-line={line.id} title={line.raw}>
    <time>{line.at === null ? "" : clock(line.at, local)}</time><b>{LEVEL_LABELS[line.level]}</b><span className="src">{marked(line.source, query)}</span><span className="msg">{marked(line.message, query)}</span>
  </div>;
});

export function LogViewer({ lines, query = "", local = false, empty, onLine, ref }: { lines: LogLine[]; query?: string; local?: boolean; empty: ReactNode; onLine?: (line: LogLine, event: React.MouseEvent) => void; ref?: Ref<LogViewerHandle> }) {
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [away, setAway] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [selected, setSelected] = useState(0);
  const current = useRef<Element | null>(null);
  const last = lines.at(-1)?.id || 0;
  const seen = useRef(last);
  const unread = away ? lines.filter((line) => line.id > seen.current).length : 0;
  const shown = lines.length > limit ? lines.slice(-limit) : lines;
  // Lines that were there first do not flash, those that arrive later do. A new first id means the log was read again.
  const known = useRef({ first: lines[0]?.id, last });
  if (known.current.first === undefined || (lines[0]?.id || 0) > known.current.last) known.current = { first: lines[0]?.id, last };

  useLayoutEffect(() => {
    const el = box.current;
    if (el && stick.current) { el.scrollTop = el.scrollHeight; seen.current = last; }
  }, [last, shown.length, query]);
  useEffect(() => { current.current = null; }, [query]);
  useEffect(() => { if (selected) box.current?.querySelector(`[data-line="${selected}"]`)?.scrollIntoView?.({ block: "center" }); }, [selected]);

  useImperativeHandle(ref, () => ({
    find(direction) {
      const all = [...(box.current?.querySelectorAll("mark") || [])];
      if (!all.length) return { index: 0, total: 0 };
      const at = current.current ? all.indexOf(current.current as HTMLElement) : -1;
      const next = at < 0 ? (direction > 0 ? 0 : all.length - 1) : (at + direction + all.length) % all.length;
      current.current?.classList.remove("now");
      current.current = all[next];
      all[next].classList.add("now");
      all[next].scrollIntoView?.({ block: "center" });
      return { index: next + 1, total: all.length };
    },
    show(id) { stick.current = false; setLimit(Number.MAX_SAFE_INTEGER); setSelected(id); }
  }), []);

  return <>
    <div ref={box} className="sp-logs-lines" role="log" aria-live="off" aria-label="Log Output" tabIndex={0} data-no-translate
      onScroll={(event) => { const el = event.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 40; if (stick.current) seen.current = last; setAway(!stick.current); }}
      onClick={(event) => pick(event)} onContextMenu={(event) => pick(event)}>
      {shown.length < lines.length && <button type="button" className="sp-btn sm ghost sp-logs-earlier" onClick={() => setLimit(limit + PAGE)}>Show Earlier Lines</button>}
      {shown.length ? shown.map((line) => <Line key={line.id} line={line} query={query} local={local} fresh={line.id > known.current.last} />) : empty}
    </div>
    {away && unread > 0 && <button type="button" className="sp-btn sm sp-logs-jump" onClick={() => { const el = box.current; el?.scrollTo?.({ top: el.scrollHeight, behavior: "smooth" }); }}><ArrowDown size={15} aria-hidden="true" />{unread} New {unread === 1 ? "Line" : "Lines"}</button>}
  </>;

  function pick(event: React.MouseEvent) {
    const row = (event.target as Element).closest("[data-line]");
    const line = row && lines.find((item) => item.id === Number(row.getAttribute("data-line")));
    // Marking text with the mouse is not a click on the line.
    if (!line || !onLine || window.getSelection()?.toString()) return;
    onLine(line, event);
  }
}
