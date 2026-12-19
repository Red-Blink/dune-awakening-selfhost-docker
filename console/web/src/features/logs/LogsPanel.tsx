import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { logsApi } from "../../api/logs";
import { mapsApi } from "../../api/maps";
import { Download, Pause, Play, Radio, RefreshCw, Search, Square, Trash2 } from "lucide-react";
import { LogViewer } from "../../components/LogViewer";
import { browserTimeZone, convertUtcLogTimestamps } from "../../lib/logTime";
import { friendlyServiceName } from "../../lib/serviceDisplay";
import { NamedInput } from "../../components/common/accessibility";
type LogSietchRow = { partitionId: string; dimension: string; displayName: string };
const LOCAL_TIME_STORAGE_KEY = "dune.logs.showLocalTime";
const MAX_LOG_LINES = 5000;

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
  const [services, setServices] = useState<string[]>([]);
  const [sietchRows, setSietchRows] = useState<LogSietchRow[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [paused, setPaused] = useState(false);
  const [filter, setFilter] = useState("");
  const [serviceFilter, setServiceFilter] = useState("");
  const [showLocalTime, setShowLocalTime] = useState(savedLocalTimePreference);
  const localTimeZone = browserTimeZone();

  const loadSelectedLogs = useCallback(async (service = selectedService) => {
    onError("");
    try {
      setText((current) => current ? current : "Loading logs...");
      setText(capLogLines((await logsApi.get(service)).stdout));
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }, [onError, selectedService, setText]);

  useEffect(() => {
    logsApi.services().then((result) => setServices(result.services)).catch(() => undefined);
    Promise.all([mapsApi.sietchDimensions("Survival_1"), mapsApi.sietchDimensions("Survival_1", true)])
      .then(([dimensions, ids]) => setSietchRows(parseLogSietchRows(dimensions.stdout || "", ids.stdout || "")))
      .catch(() => setSietchRows([]));
  }, []);

  useEffect(() => {
    let active = true;
    onError("");
    setText("Loading logs...");
    logsApi.get(selectedService).then((result) => {
      if (active) setText(capLogLines(result.stdout));
    }).catch((error) => {
      if (active) onError(error instanceof Error ? error.message : String(error));
    });
    return () => { active = false; };
  }, [selectedService, onError, setText]);

  useEffect(() => {
    if (!streaming) return;
    const source = new EventSource(logsApi.streamUrl(selectedService), { withCredentials: true });
    source.onmessage = (event) => {
      if (paused) return;
      const data = JSON.parse(event.data) as { line: string };
      setText((current) => capLogLines(`${current}${data.line}`));
    };
    source.onerror = () => source.close();
    return () => source.close();
  }, [streaming, paused, selectedService, setText]);

  const displayText = useMemo(
    () => (showLocalTime ? convertUtcLogTimestamps(text, localTimeZone) : text),
    [text, showLocalTime, localTimeZone]
  );
  const shown = useMemo(() => {
    if (!filter) return displayText;
    const lowerFilter = filter.toLowerCase();
    return displayText.split(/\r?\n/).filter((line) => line.toLowerCase().includes(lowerFilter)).join("\n");
  }, [displayText, filter]);

  function updateLocalTimePreference(enabled: boolean) {
    setShowLocalTime(enabled);
    try {
      window.localStorage.setItem(LOCAL_TIME_STORAGE_KEY, String(enabled));
    } catch {
      // The viewer still works when browser storage is unavailable.
    }
  }

  const serviceNames = services.map((service) => ({ service, name: friendlyLogServiceName(service, sietchRows) }));
  const visibleServices = serviceFilter
    ? serviceNames.filter(({ service, name }) => `${name} ${service}`.toLowerCase().includes(serviceFilter.toLowerCase()))
    : serviceNames;
  const selectedName = friendlyLogServiceName(selectedService, sietchRows);

  // Services on the left to click through, the selected service's log on the
  // right. On a phone the list becomes a scrollable strip above the log.
  return (
    <section className="panel logs-panel">
      <header className="logs-heading">
        <h2>Logs</h2>
        <label className={`switch-checkbox logs-timezone-toggle ${showLocalTime ? "enabled" : "disabled"}`} title={`Display recognized UTC timestamps in ${localTimeZone}. Downloads remain unchanged in UTC.`}>
          <input type="checkbox" checked={showLocalTime} onChange={(event) => updateLocalTimePreference(event.target.checked)} />
          <span className="switch-label">Local Time <small>{localTimeZone}</small></span>
          <strong className="switch-state">{showLocalTime ? "ON" : "OFF"}</strong>
        </label>
      </header>
      <div className="logs-layout">
        <nav className="logs-services" aria-label="Services">
          <label className="logs-service-filter">
            <Search size={15} aria-hidden="true" />
            <input value={serviceFilter} onChange={(event) => setServiceFilter(event.target.value)} placeholder="Filter services" aria-label="Filter services" />
          </label>
          <ul className="logs-service-list">
            {visibleServices.map(({ service, name }) => <li key={service}>
              <button type="button" className={service === selectedService ? "active" : ""} aria-current={service === selectedService ? "true" : undefined}
                title={service} onClick={() => setSelectedService(service)}>
                <span className="logs-service-dot" aria-hidden="true" />{name}
              </button>
            </li>)}
            {!visibleServices.length && <li className="muted logs-service-empty">{services.length ? "No service matches." : "Loading services..."}</li>}
          </ul>
        </nav>
        <div className="logs-main">
          <header className="logs-main-head">
            <div className="logs-main-title">
              <strong>{selectedName}</strong>
              {streaming && <span className={`logs-live-badge${paused ? " paused" : ""}`}>{paused ? "Paused" : "Live"}</span>}
            </div>
            <div className="action-row logs-action-row">
              <button onClick={() => loadSelectedLogs()}><RefreshCw size={15} aria-hidden="true" /> Refresh Logs</button>
              <button onClick={() => setStreaming(!streaming)}>{streaming ? <Square size={15} aria-hidden="true" /> : <Radio size={15} aria-hidden="true" />} {streaming ? "Stop Stream" : "Live Stream"}</button>
              <button onClick={() => setPaused(!paused)}>{paused ? <Play size={15} aria-hidden="true" /> : <Pause size={15} aria-hidden="true" />} {paused ? "Resume" : "Pause"}</button>
              <a className="button-link" href={logsApi.downloadUrl(selectedService)}><Download size={15} aria-hidden="true" /> Download</a>
              <button className="logs-clear-button" onClick={() => setText("")}><Trash2 size={15} aria-hidden="true" /> Clear</button>
            </div>
          </header>
          <NamedInput className="logs-search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Search Logs" />
          <LogViewer text={shown} />
        </div>
      </div>
    </section>
  );
}

function friendlyLogServiceName(name: string, sietches: LogSietchRow[] = []) {
  const partitionId = survivalLogPartitionId(name);
  if (!partitionId) return friendlyServiceName(name);
  const sietch = sietches.find((row) => row.partitionId === partitionId) || (partitionId === "1" ? sietches.find((row) => String(row.dimension) === "0") : undefined);
  const displayName = sietch?.displayName?.trim();
  return displayName ? `${partitionId === "1" ? "Survival_1" : `Survival_1 ${partitionId}`} (${displayName})` : friendlyServiceName(name);
}

function survivalLogPartitionId(name: string) {
  const raw = String(name || "").trim();
  if (/^(survival|survival-1|dune-server-survival-1)$/i.test(raw)) return "1";
  const match = raw.match(/^dune-server-survival-1-(\d+)$/i);
  return match?.[1] || "";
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
