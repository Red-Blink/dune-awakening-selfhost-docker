import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { ChevronDown, Clock3, Copy, Download, FileText, List, ListFilter, Pause, Play, RefreshCw, Search, Trash2 } from "lucide-react";
import { logsApi } from "../../api/logs";
import { mapsApi } from "../../api/maps";
import { serverApi } from "../../api/server";
import { LogViewer, type LogViewerHandle } from "../../components/LogViewer";
import { copyText } from "../../lib/clipboard";
import { browserTimeZone } from "../../lib/logTime";
import { Actions, Empty, PageHead, SearchExpand, Segments, toast, useContextMenu } from "../../spatial";
import { emptyLogBuffer, readLogBuffer, type LogLevel, type LogLine } from "./logParser";
import { logService, runningContainers, sortLogServices, type LogSietchRow } from "./logServices";
import { useFloatingFrame } from "../../skins/frame";
import "./spatial.css";

const LOCAL_TIME_STORAGE_KEY = "dune.logs.showLocalTime";
const MAX_LOG_LINES = 5000;
const FLUSH_MS = 120;
// A stream that ran this long ended on its own (the server closes it after 30 minutes): open the next one.
const STABLE_STREAM_MS = 30_000;

function capLogLines(text: string, maxLines = MAX_LOG_LINES): string {
  if (!text) return "";
  let newlines = 0;
  for (let i = text.length - 1; i >= 0; i -= 1) {
    if (text.charCodeAt(i) === 10) {
      newlines += 1;
      if (newlines > maxLines) {
        return text.slice(i + 1);
      }
    }
  }
  return text;
}

function savedLocalTimePreference() {
  try {
    return window.localStorage.getItem(LOCAL_TIME_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function LogsPanel({ selectedService, setSelectedService, text, setText, onError }: { selectedService: string; setSelectedService: (service: string) => void; text: string; setText: Dispatch<SetStateAction<string>>; onError: (text: string) => void }) {
  const floating = useFloatingFrame();
  const [services, setServices] = useState<string[]>([]);
  const [sietchRows, setSietchRows] = useState<LogSietchRow[]>([]);
  const [running, setRunning] = useState<Set<string> | null>(null);
  const [live, setLive] = useState(true);
  const [connection, setConnection] = useState(0);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("");
  const [level, setLevel] = useState<"all" | Exclude<LogLevel, "debug">>("all");
  const [match, setMatch] = useState<{ index: number; total: number } | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [serviceFilter, setServiceFilter] = useState("");
  const [showLocalTime, setShowLocalTime] = useState(savedLocalTimePreference);
  const viewer = useRef<LogViewerHandle>(null);
  // The stream repeats the recent lines, so its first line replaces what was loaded.
  const streamed = useRef(false);
  const lineMenu = useContextMenu();
  const localTimeZone = browserTimeZone();

  const loadSelectedLogs = useCallback(async (service: string, active: () => boolean = () => true) => {
    onError("");
    setLoading(true);
    try {
      const result = await logsApi.get(service);
      if (active() && !streamed.current) setText(capLogLines(result.stdout));
    } catch (error) {
      if (active()) onError(error instanceof Error ? error.message : String(error));
    } finally {
      if (active()) setLoading(false);
    }
  }, [onError, setText]);

  useEffect(() => {
    logsApi.services().then((result) => setServices(result.services)).catch(() => undefined);
    serverApi.services().then((result) => setRunning(runningContainers(result.stdout || ""))).catch(() => setRunning(null));
    Promise.all([mapsApi.sietchDimensions("Survival_1"), mapsApi.sietchDimensions("Survival_1", true)])
      .then(([dimensions, ids]) => setSietchRows(parseLogSietchRows(dimensions.stdout || "", ids.stdout || "")))
      .catch(() => setSietchRows([]));
  }, []);

  useEffect(() => {
    let active = true;
    streamed.current = false;
    setText("");
    void loadSelectedLogs(selectedService, () => active);
    return () => { active = false; };
  }, [selectedService, loadSelectedLogs, setText]);

  useEffect(() => {
    if (!live) return undefined;
    streamed.current = false;
    const opened = Date.now();
    const source = new EventSource(logsApi.streamUrl(selectedService), { withCredentials: true });
    let waiting = "";
    let timer = 0;
    let closed = false;
    const flush = () => {
      timer = 0;
      const added = waiting, first = !streamed.current;
      waiting = "";
      streamed.current = true;
      setText((current) => capLogLines(first ? added : `${current}${added}`));
    };
    source.onmessage = (event) => {
      if (closed) return;
      waiting += (JSON.parse(event.data) as { line: string }).line;
      timer ||= window.setTimeout(flush, FLUSH_MS);
    };
    source.onerror = () => {
      source.close();
      if (Date.now() - opened > STABLE_STREAM_MS) { setConnection((count) => count + 1); return; }
      // It does not come back by itself, so it must not keep reading "Live".
      setLive(false);
      toast("Live Log Stopped", { text: "The connection to this log was lost. Press Resume to try again.", tone: "danger" });
    };
    return () => { closed = true; source.close(); window.clearTimeout(timer); };
  }, [live, connection, selectedService, setText]);

  const buffer = useRef(emptyLogBuffer);
  const lines = useMemo(() => { buffer.current = readLogBuffer(buffer.current, text); return buffer.current.lines; }, [text]);
  const counts = useMemo(() => ({ warning: lines.filter((line) => line.level === "warning").length, error: lines.filter((line) => line.level === "error").length }), [lines]);
  const shown = useMemo(() => {
    if (!filter && level === "all") return lines;
    const words = filter.toLowerCase();
    return lines.filter((line) => (level === "all" || line.level === level) && `${line.source} ${line.message}`.toLowerCase().includes(words));
  }, [lines, filter, level]);

  function updateLocalTimePreference(enabled: boolean) {
    setShowLocalTime(enabled);
    try {
      window.localStorage.setItem(LOCAL_TIME_STORAGE_KEY, String(enabled));
    } catch {
      // The viewer still works when browser storage is unavailable.
    }
  }

  const known = useMemo(() => sortLogServices(services.map((service) => logService(service, sietchRows))), [services, sietchRows]);
  const words = serviceFilter.toLowerCase();
  const visible = words ? known.filter(({ service, name, container }) => `${name} ${service} ${container}`.toLowerCase().includes(words)) : known;
  const selected = logService(selectedService, sietchRows);
  const isRunning = (container: string) => running === null ? undefined : running.has(container);
  const asleep = isRunning(selected.container) === false;

  function choose(service: string) {
    setSelectedService(service);
    setPickerOpen(false);
    setMatch(null);
  }
  function copy(value: string, done: string) {
    copyText(value).then(() => toast(done, { ms: 2200 }), () => toast("Copy Failed", { tone: "danger", text: "Could not copy automatically. Select the value and copy it manually." }));
  }
  function openLineMenu(line: LogLine, event: React.MouseEvent) {
    lineMenu.open([
      { label: "Copy Line", icon: Copy, run: () => copy(line.raw, "Line Copied") },
      ...(line.source ? [{ label: `Only ${line.source}`, icon: ListFilter, run: () => { setFilter(line.source); setMatch(null); } }] : []),
      ...(filter || level !== "all" ? [{ label: "Show in Context", note: "Clears the filters", icon: List, run: () => { setFilter(""); setLevel("all"); window.setTimeout(() => viewer.current?.show(line.id)); } }] : [])
    ])(event);
  }

  return (
    <section className="sp-stack sp-logs">
      <PageHead title="Logs" intro="Watch what every map and service is writing right now.">
        <div className="sp-flex sp-push" style={floating ? { display: "contents" } : undefined}>
        <Actions
          primary={<a className="sp-btn primary" href={logsApi.downloadUrl(selectedService)}><Download size={16} aria-hidden="true" />Download Log</a>}
          more={[
            { label: "Refresh Logs", icon: RefreshCw, run: () => { streamed.current = false; if (live) setConnection((count) => count + 1); void loadSelectedLogs(selectedService); } },
            floating && { label: "Local Time", note: `${localTimeZone}. Downloads stay in UTC.`, icon: Clock3, checked: showLocalTime, run: () => updateLocalTimePreference(!showLocalTime) },
            { label: "Copy Visible Lines", icon: Copy, disabled: !shown.length, run: () => copy(shown.map((line) => line.raw).join("\n"), "Lines Copied") },
            { label: "Filter Services", icon: Search, checked: filterOpen, run: () => { setFilterOpen(!filterOpen); setServiceFilter(""); } },
            ...(floating ? ["-" as const, { label: "Clear View", note: "The log file is not touched", icon: Trash2, run: () => setText("") }] : [])
          ]}
        />
        {!floating && <button type="button" className="sp-btn" role="switch" aria-checked={showLocalTime} title={localTimeZone} onClick={() => updateLocalTimePreference(!showLocalTime)}>
          <Clock3 size={16} aria-hidden="true" /> Local Time
        </button>}
        </div>
      </PageHead>
      <div className="sp-logs-layout">
        <nav className={`sp-card sp-logs-services ${pickerOpen ? "open" : ""}`} aria-label="Services">
          {filterOpen && <input value={serviceFilter} onChange={(event) => setServiceFilter(event.target.value)} placeholder="Filter services" aria-label="Filter services" />}
          {(["Maps", "Services"] as const).map((group) => {
            const rows = visible.filter((row) => row.group === group);
            return rows.length > 0 && <div key={group}><h3>{group}</h3>{rows.map(({ service, name, container }) => {
              const up = isRunning(container), errors = service === selectedService ? counts.error : 0;
              return <button type="button" key={service} aria-current={service === selectedService ? "true" : undefined} title={up === false ? `${container} · Not Running` : container} onClick={() => choose(service)}>
                <span className={`sp-dot ${up ? "ok" : ""}`} aria-hidden="true" /><span>{name}</span>{errors > 0 && <small aria-hidden="true">{errors}</small>}
              </button>;
            })}</div>;
          })}
          {!visible.length && <p>{services.length ? "No service matches." : <span className="loading-dots">Loading Services</span>}</p>}
        </nav>
        <div className="sp-card flush sp-logs-view">
          <header>
            <div className="sp-logs-who">
              <div><h2>{selected.name}</h2><small data-no-translate>{selected.container}</small></div>
              <button type="button" className="sp-btn" aria-expanded={pickerOpen} onClick={() => setPickerOpen(!pickerOpen)}>{selected.name}<ChevronDown size={15} aria-hidden="true" /></button>
              <span className={`sp-badge ${asleep ? "" : live ? "ok" : "warn"}`} role="status">{!asleep && live && <span className="sp-dot ok" aria-hidden="true" />}{asleep ? "Not Running" : live ? "Live" : "Paused"}</span>
            </div>
            <div className="sp-logs-tools">
              <Segments label="Log Level" value={level} onChange={(next) => { setLevel(next); setMatch(null); }} items={[{ id: "all", label: "All" }, { id: "info", label: "Info" }, { id: "warning", label: "Warnings", count: counts.warning }, { id: "error", label: "Errors", count: counts.error }]} />
              <SearchExpand label="Search Log" width={230} value={filter} onChange={(value) => { setFilter(value); setMatch(null); }} onKeyDown={(event) => { if (event.key === "Enter" && filter) { event.preventDefault(); setMatch(viewer.current?.find(event.shiftKey ? -1 : 1) || null); } }} />
              <button type="button" className="sp-btn square" aria-label={live ? "Pause Live Log" : "Resume Live Log"} title={live ? "Pause Live Log" : "Resume Live Log"} onClick={() => setLive(!live)}>{live ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}</button>
              {!floating && <button type="button" className="sp-btn" title="The log file is not touched" onClick={() => setText("")}><Trash2 size={16} aria-hidden="true" /> Clear</button>}
            </div>
          </header>
          {filter && <p className="sp-logs-hits" role="status">{match?.total ? <span>Match {match.index} of {match.total}</span> : <span>{shown.length} {shown.length === 1 ? "line" : "lines"}</span>}<span>Enter jumps to the next match</span></p>}
          <LogViewer ref={viewer} key={selectedService} lines={shown} query={filter} local={showLocalTime} onLine={openLineMenu}
            empty={<Empty icon={lines.length ? Search : FileText} title={lines.length ? "No Matching Lines" : loading ? <span className="loading-dots">Loading Logs</span> : "No logs loaded."}>{lines.length ? "Try another word, or show all levels." : loading ? undefined : live ? "New lines appear as the service writes them." : "Resume the live log to see new lines."}</Empty>} />
        </div>
      </div>
      {lineMenu.element}
    </section>
  );
}

function parseLogSietchRows(text: string, idsText = ""): LogSietchRow[] {
  const idByDimension = new Map<string, string>();
  for (const rawLine of idsText.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = line.match(/^(\d+)\s*[|:]\s*(\d+)/);
    if (match) idByDimension.set(match[2], match[1]);
  }
  const rows: LogSietchRow[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^dimension\b/i.test(line)) continue;
    const parts = line.split("|").map((part) => part.trim());
    if (parts.length >= 2 && /^\d+$/.test(parts[0])) {
      rows.push({ dimension: parts[0], partitionId: idByDimension.get(parts[0]) || parts[0], displayName: parts[1] || `Sietch ${parts[0]}` });
    }
  }
  return rows;
}
