import { PermissionGate, useConsoleAccess } from "../../lib/consoleAccess";
import { useEffect, useId, useRef, useState } from "react";
import { LockKeyhole, Search, SquareTerminal, Table } from "lucide-react";
import { PageTabBar, usePageTabs, type PageTab } from "../../components/common/PageTabs";
import { databaseApi, type ColumnFilterTerm, type ColumnFilterTree } from "../../api/database";
import { setupApi, type Task } from "../../api/setup";
import { SecretInput } from "../../components/SecretInput";
import { DataTable, useSortableRows } from "../../components/common/DataTable";
import { KeyValueGrid, StatusPill } from "../../components/common/DisplayPrimitives";
import { formatUiSentence } from "../../lib/display";
import { conciseTaskError } from "../../lib/taskDisplay";
import { serializeEditableDbValue, parseEditableDbValue } from "../../lib/dbValues";
import { copyText } from "../../lib/clipboard";
import { DatabaseSchemaBrowser } from "./DatabaseSchemaBrowser";
import { JsonValueEditor } from "./JsonValueEditor";
import { loadDatabaseRestartTaskId, persistDatabaseRestartTaskId } from "./databaseRestartState";
import { LayoutWidget, LayoutZone } from "../../skins/LayoutZone";
import { NamedInput } from "../../components/common/accessibility";
type HomeTaskResult = { status: "running" | "succeeded" | "failed" | "stopped"; title: string; message?: string; details?: string };
type DatabasePasswordState = { taskId?: string; result: HomeTaskResult | null };

const DATABASE_PREVIEW_PAGE_SIZES = [100, 200, 500] as const;
const DATABASE_PREVIEW_DEFAULT_PAGE_SIZE = 100;

function formatResultTitle(value: unknown, pending = false) {
  return formatUiSentence(value, pending);
}

function formatResultMessage(value: unknown) {
  return formatUiSentence(value, false);
}

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function isTerminalTask(status: string) {
  return ["succeeded", "failed", "cancelled"].includes(status);
}

function parseColumnEqualityFilter(term: string): { column: string; value: string } | null {
  const match = term.match(/^['"]?([^'"=\s]+)['"]?\s*=\s*['"]?(.*?)['"]?$/);
  return match ? { column: match[1], value: match[2] } : null;
}

function stripOuterQuotes(term: string): string {
  const match = term.match(/^(['"])([\s\S]*)\1$/);
  return match ? match[2] : term;
}

function splitTopLevelKeyword(term: string, keyword: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: string | null = null;
  let i = 0;
  while (i < term.length) {
    const ch = term[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === "\"") {
      quote = ch;
      current += ch;
      i += 1;
      continue;
    }
    const slice = term.slice(i, i + keyword.length).toLowerCase();
    const before = i === 0 ? " " : term[i - 1];
    const after = term[i + keyword.length] || " ";
    if (slice === keyword && /\s/.test(before) && /\s/.test(after)) {
      parts.push(current.trim());
      current = "";
      i += keyword.length;
      continue;
    }
    current += ch;
    i += 1;
  }
  parts.push(current.trim());
  return parts.filter((part) => part.length > 0);
}

function buildColumnFilterTree(query: string): ColumnFilterTree | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const orGroups = splitTopLevelKeyword(trimmed, "or");
  return orGroups.map((group) => {
    const andTerms = splitTopLevelKeyword(group, "and");
    return andTerms.map((rawTerm): ColumnFilterTerm => {
      const filter = parseColumnEqualityFilter(rawTerm);
      if (filter) return { type: "column", column: filter.column, value: filter.value };
      return { type: "text", value: stripOuterQuotes(rawTerm) };
    });
  });
}

function loadDatabasePasswordState(): DatabasePasswordState {
  const taskId = loadDatabaseRestartTaskId();
  return taskId
    ? { taskId, result: { status: "running", title: "Restarting Server..." } }
    : { result: null };
}

function persistDatabasePasswordState(state: DatabasePasswordState) {
  persistDatabaseRestartTaskId(state.result?.status === "running" ? state.taskId : undefined);
}

async function pollDatabasePasswordRestart(
  taskId: string,
  setState: (state: DatabasePasswordState) => void,
  onFinished: () => Promise<void>
) {
  let current: Task;
  try {
    current = (await setupApi.task(taskId)).task;
    for (let i = 0; i < 3600 && !isTerminalTask(current.status); i += 1) {
      const runningState = { taskId, result: { status: "running", title: "Restarting Server..." } satisfies HomeTaskResult };
      persistDatabasePasswordState(runningState);
      setState(runningState);
      await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 1000));
      current = (await setupApi.task(taskId)).task;
    }
  } catch (error) {
    const failed = { result: { status: "failed", title: "Password Change Failed", message: error instanceof Error ? error.message : String(error) } satisfies HomeTaskResult };
    persistDatabasePasswordState(failed);
    setState(failed);
    return;
  }
  const next = current.status === "succeeded"
    ? { result: { status: "succeeded", title: "Password Changed Successfully" } satisfies HomeTaskResult }
    : { result: { status: "failed", title: "Password Change Failed", message: conciseTaskError(current) } satisfies HomeTaskResult };
  persistDatabasePasswordState(next);
  setState(next);
  await onFinished().catch(() => undefined);
}

// Database sections as page tabs (components/common/PageTabs.tsx).
const DATABASE_TABS: PageTab[] = [
  { id: "tables", label: "Tables", icon: Table, widgets: ["database.tables"] },
  { id: "status", label: "Access", icon: LockKeyhole, widgets: ["database.controls"] },
  { id: "search", label: "Column Search", icon: Search, widgets: ["database.search"] },
  { id: "sql", label: "SQL Console", icon: SquareTerminal, widgets: ["database.sql"] }
];

export function DatabasePanel({ embeddedWidgetId }: { embeddedWidgetId?: string }) {
  const access = useConsoleAccess();
  const [schema, setSchema] = useState("dune");
  const [tables, setTables] = useState<Record<string, unknown>[]>([]);
  const [selected, setSelected] = useState("");
  const [preview, setPreview] = useState<{ columns?: { name: string }[]; rows?: Record<string, unknown>[] } | null>(null);
  const [columns, setColumns] = useState<Record<string, unknown>[]>([]);
  const [count, setCount] = useState("");
  const [tableTotalCount, setTableTotalCount] = useState("");
  const [previewPage, setPreviewPage] = useState(0);
  const [previewPageSize, setPreviewPageSize] = useState(DATABASE_PREVIEW_DEFAULT_PAGE_SIZE);
  const [previewError, setPreviewError] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [sql, setSql] = useState("select * from dune.player_state limit 25");
  const [queryResult, setQueryResult] = useState<{ columns?: { name: string }[]; rows?: Record<string, unknown>[]; rowCount?: number; command?: string } | null>(null);
  const [queryError, setQueryError] = useState("");
  const [queryRan, setQueryRan] = useState(false);
  // One SQL request at a time. Run Query can be a write (the server takes a safety backup before destructive SQL), so a
  // second click must not send it again. The ref is the synchronous guard, the state only drives the disabled buttons.
  const queryInFlight = useRef(false);
  const [queryBusy, setQueryBusy] = useState<"" | "query" | "export">("");
  const [databaseStatus, setDatabaseStatus] = useState<Record<string, unknown> | null>(null);
  const [databaseStatusError, setDatabaseStatusError] = useState("");
  const [databaseStatusLoading, setDatabaseStatusLoading] = useState(true);
  const [tunnelPanelOpen, setTunnelPanelOpen] = useState(false);
  const [tunnelLocalPort, setTunnelLocalPort] = useState("15432");
  const [tunnelCopyResult, setTunnelCopyResult] = useState("");
  const [passwordPanelOpen, setPasswordPanelOpen] = useState(false);
  const [databasePassword, setDatabasePassword] = useState("");
  const [databasePasswordConfirm, setDatabasePasswordConfirm] = useState("");
  const [databasePasswordState, setDatabasePasswordState] = useState<DatabasePasswordState>(() => loadDatabasePasswordState());
  const [tableSearch, setTableSearch] = useState("");
  const [columnSearch, setColumnSearch] = useState("");
  const [previewFilter, setPreviewFilter] = useState<ColumnFilterTree | null>(null);
  const [search, setSearch] = useState("");
  const [searchRows, setSearchRows] = useState<Record<string, unknown>[]>([]);
  const [searchRan, setSearchRan] = useState(false);
  const [editRow, setEditRow] = useState<Record<string, unknown> | null>(null);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [editResult, setEditResult] = useState<HomeTaskResult | null>(null);
  const [jsonEditorColumn, setJsonEditorColumn] = useState("");
  const previewRef = useRef<HTMLHeadingElement | null>(null);
  const editRef = useRef<HTMLElement | null>(null);
  const sqlEditorRef = useRef<HTMLTextAreaElement | null>(null);
  const statusRequest = useRef(0);
  const databaseStatusTitleId = useId();
  const databasePasswordResult = databasePasswordState.result;
  async function loadTables() { setTables(await databaseApi.tables(schema)); }
  useEffect(() => {
    loadTables().catch(() => undefined);
    if (!embeddedWidgetId || embeddedWidgetId === "database.controls") void loadDatabaseStatus();
    if (import.meta.env.VITE_CONSOLE_PREVIEW === "true") void open("players");
  }, []);
  useEffect(() => {
    let cancelled = false;
    if (!databasePasswordState.taskId || databasePasswordState.result?.status !== "running") return undefined;
    void pollDatabasePasswordRestart(databasePasswordState.taskId, (next) => {
      if (!cancelled) setDatabasePasswordState(next);
    }, async () => {
      if (!cancelled) await loadDatabaseStatus();
    });
    return () => {
      cancelled = true;
    };
  }, [databasePasswordState.taskId, databasePasswordState.result?.status]);
  useEffect(() => {
    if (!editResult || editResult.status === "running") return undefined;
    const timer = window.setTimeout(() => setEditResult(null), 5000);
    return () => window.clearTimeout(timer);
  }, [editResult]);
  useEffect(() => {
    if (!queryRan || (!queryError && !queryResult)) return undefined;
    if (!queryError && Array.isArray(queryResult?.rows) && queryResult.rows.length > 0) return undefined;
    const timer = window.setTimeout(() => {
      setQueryRan(false);
      setQueryError("");
      setQueryResult(null);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [queryRan, queryError, queryResult]);
  function updateDatabasePasswordState(next: DatabasePasswordState) {
    setDatabasePasswordState(next);
    persistDatabasePasswordState(next);
  }
  async function open(table: string) {
    setSelected(table);
    setEditRow(null);
    setEditResult(null);
    setPreview(null);
    setColumns([]);
    setCount("");
    setTableTotalCount("");
    setPreviewPage(0);
    setPreviewError("");
    columnsSort.reset();
    previewSort.reset();
    setColumnSearch("");
    setPreviewFilter(null);
    void databaseApi.count(schema, table).then((result) => setTableTotalCount(String(result.count))).catch(() => undefined);
    await refreshTablePreview(table, 0, previewPageSize, null);
    window.setTimeout(() => previewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }
  async function refreshTablePreview(table: string, page = previewPage, pageSize = previewPageSize, filter = previewFilter) {
    setPreviewLoading(true);
    setPreviewError("");
    try {
      const [nextColumns, nextCount] = await Promise.all([
        databaseApi.columns(schema, table),
        databaseApi.count(schema, table, filter)
      ]);
      const rowCount = Math.max(0, Number(nextCount.count) || 0);
      const safePageSize = normalizeDatabasePreviewPageSize(pageSize);
      const totalPages = Math.max(1, Math.ceil(rowCount / safePageSize));
      const safePage = Math.max(0, Math.min(page, totalPages - 1));
      const nextPreview = rowCount > 0 ? await databaseApi.preview(schema, table, safePageSize, safePage * safePageSize, filter) : { columns: [], rows: [] };
      setPreview(nextPreview);
      setColumns(nextColumns);
      setCount(String(nextCount.count));
      setPreviewPage(safePage);
      setPreviewPageSize(safePageSize);
    } catch (error) {
      setPreview(null);
      setColumns([]);
      setPreviewError(error instanceof Error ? error.message : String(error));
    } finally {
      setPreviewLoading(false);
    }
  }
  async function goToPreviewPage(page: number) {
    if (!selected || previewLoading) return;
    previewSort.reset();
    await refreshTablePreview(selected, page, previewPageSize);
  }
  async function changePreviewPageSize(value: string) {
    const nextPageSize = normalizeDatabasePreviewPageSize(Number(value));
    setPreviewPageSize(nextPageSize);
    setPreviewPage(0);
    previewSort.reset();
    if (selected) await refreshTablePreview(selected, 0, nextPageSize);
  }
  async function runColumnSearch() {
    if (!selected || previewLoading) return;
    const nextFilter = buildColumnFilterTree(columnSearch);
    setPreviewFilter(nextFilter);
    setPreviewPage(0);
    previewSort.reset();
    await refreshTablePreview(selected, 0, previewPageSize, nextFilter);
  }
  async function clearColumnSearch() {
    setColumnSearch("");
    if (!previewFilter) return;
    setPreviewFilter(null);
    setPreviewPage(0);
    previewSort.reset();
    if (selected) await refreshTablePreview(selected, 0, previewPageSize, null);
  }
  async function loadDatabaseStatus() {
    const request = ++statusRequest.current;
    setDatabaseStatusLoading(true);
    setDatabaseStatusError("");
    try {
      const status = await databaseApi.status();
      if (request === statusRequest.current) setDatabaseStatus(status);
    } catch (error) {
      if (request !== statusRequest.current) return;
      setDatabaseStatus(null);
      setDatabaseStatusError(error instanceof Error ? error.message : String(error));
    } finally {
      if (request === statusRequest.current) setDatabaseStatusLoading(false);
    }
  }
  function toggleTunnelPanel() {
    const nextOpen = !tunnelPanelOpen;
    setTunnelPanelOpen(nextOpen);
    setTunnelCopyResult("");
    if (nextOpen && databaseStatus?.connected !== true && !databaseStatusLoading) void loadDatabaseStatus();
  }
  async function copyTunnelCommand(command: string) {
    try {
      await copyText(command);
      setTunnelCopyResult("Copied");
    } catch {
      setTunnelCopyResult("Copy failed. Select the command manually.");
    }
  }
  async function changeDatabasePassword() {
    if (databasePassword.length < 4) {
      updateDatabasePasswordState({ result: { status: "failed", title: "Password Change Failed", message: "Database password must be at least 4 characters." } });
      return;
    }
    if (databasePassword !== databasePasswordConfirm) {
      updateDatabasePasswordState({ result: { status: "failed", title: "Password Change Failed", message: "Passwords do not match." } });
      return;
    }
    updateDatabasePasswordState({ result: { status: "running", title: "Changing Password..." } });
    try {
      const response = await databaseApi.changePassword(databasePassword);
      setDatabasePassword("");
      setDatabasePasswordConfirm("");
      const runningState = { taskId: response.task.id, result: { status: "running", title: "Restarting Server..." } satisfies HomeTaskResult };
      updateDatabasePasswordState(runningState);
      setDatabaseStatus((current) => current ? { ...current, usesDefaultPassword: false } : current);
    } catch (error) {
      updateDatabasePasswordState({ result: { status: "failed", title: "Password Change Failed", message: error instanceof Error ? error.message : String(error) } });
    }
  }
  function startEdit(row: Record<string, unknown>) {
    setEditRow(row);
    setEditResult(null);
    setEditValues(Object.fromEntries(databasePreviewColumns(preview).map((column) => [column, serializeEditableDbValue(row[column])])));
    window.setTimeout(() => editRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }
  async function saveEditedRow() {
    if (!selected || !editRow) return;
    const rowId = String(editRow.__rowid || "");
    setEditResult({ status: "running", title: "Saving Row..." });
    try {
      const originalValues = Object.fromEntries(databasePreviewColumns(preview).map((column) => [column, editRow[column]]));
      const nextValues = Object.fromEntries(Object.entries(editValues).map(([key, value]) => {
        if (isJsonDatabaseColumn(columns, key)) {
          if (/^NULL$/i.test(value.trim())) return [key, null];
          try {
            return [key, JSON.parse(value)];
          } catch (error) {
            throw new Error(`${key} contains invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        return [key, parseEditableDbValue(value, originalValues[key])];
      }));
      const result = await databaseApi.updateRow(schema, selected, rowId, nextValues);
      await refreshTablePreview(selected, previewPage, previewPageSize);
      setEditRow(null);
      setEditResult(result.updatedRows > 0
        ? { status: "succeeded", title: "Row Saved Successfully", message: result.message }
        : { status: "failed", title: "Row Save Failed", message: "The row was not updated. Refresh the table and try again." });
    } catch (error) {
      setEditResult({ status: "failed", title: "Row Save Failed", message: error instanceof Error ? error.message : String(error) });
    }
  }
  async function runQuery() {
    if (queryInFlight.current) return;
    queryInFlight.current = true;
    setQueryBusy("query");
    setQueryRan(true);
    setQueryError("");
    // Clearing the old result also cancels its 5-second hide timer, so it cannot hide this run's own result.
    setQueryResult(null);
    try {
      setQueryResult(await databaseApi.query(sql));
    } catch (error) {
      setQueryResult(null);
      setQueryError(error instanceof Error ? error.message : String(error));
    } finally {
      queryInFlight.current = false;
      setQueryBusy("");
    }
  }
  async function exportQueryJson() {
    if (queryInFlight.current) return;
    queryInFlight.current = true;
    setQueryBusy("export");
    setQueryRan(true);
    setQueryError("");
    setQueryResult(null);
    try {
      const result = await databaseApi.export(sql);
      setQueryResult(result);
      downloadText("query-export.json", JSON.stringify(result, null, 2));
    } catch (error) {
      setQueryResult(null);
      setQueryError(error instanceof Error ? error.message : String(error));
    } finally {
      queryInFlight.current = false;
      setQueryBusy("");
    }
  }
  async function searchColumns() {
    setSearchRan(true);
    setSearchRows(await databaseApi.search(search));
  }
  function createSqlQuery(query: string) {
    setSql(query);
    window.requestAnimationFrame(() => {
      sqlEditorRef.current?.focus();
      const cursor = query.length;
      sqlEditorRef.current?.setSelectionRange(cursor, cursor);
    });
  }
  const databaseServer = databaseStatus?.server as Record<string, unknown> | undefined;
  const databaseConfig = databaseStatus?.config as Record<string, unknown> | undefined;
  const databaseConnected = databaseStatus?.connected === true;
  const connectionError = databaseStatusError || (typeof databaseStatus?.error === "string" ? databaseStatus.error : "");
  const tunnelAccess = databaseStatus?.sshTunnelAccess as Record<string, unknown> | undefined;
  const tunnelRemotePort = Number(tunnelAccess?.port || databaseConfig?.port || 15432);
  const safeTunnelLocalPort = /^\d{1,5}$/.test(tunnelLocalPort) && Number(tunnelLocalPort) > 0 && Number(tunnelLocalPort) <= 65535 ? tunnelLocalPort : "15432";
  const tunnelCommand = `ssh -N -o ExitOnForwardFailure=yes -L ${safeTunnelLocalPort}:127.0.0.1:${tunnelRemotePort} your-user@your-server`;
  const tunnelDatabase = String(tunnelAccess?.database || databaseConfig?.database || "dune");
  const tunnelUser = String(tunnelAccess?.user || databaseConfig?.user || "dune");
  const showDefaultDatabasePasswordNote = !databaseStatus || databaseStatus.usesDefaultPassword !== false;
  const previewColumns = databasePreviewColumns(preview);
  const previewRows = preview?.rows || [];
  const previewRowCount = Number(count || 0);
  const previewTotalPages = Math.max(1, Math.ceil(previewRowCount / previewPageSize));
  const previewStartRow = previewRowCount > 0 ? previewPage * previewPageSize + 1 : 0;
  const previewEndRow = previewRowCount > 0 ? Math.min(previewStartRow + previewRows.length - 1, previewRowCount) : 0;
  const previewHasPreviousPage = previewPage > 0;
  const previewHasNextPage = previewPage + 1 < previewTotalPages;
  const queryColumns = queryResult?.columns?.map((column) => column.name).filter((name) => name !== "__rowid");
  const queryRows = (queryResult?.rows || []).map((row) => omitInternalRowFields(row));
  const queryAffectedRows = Number(queryResult?.rowCount ?? queryRows.length);
  const tableSearchTerm = tableSearch.trim().toLowerCase();
  const filteredTables = tableSearchTerm
    ? tables.filter((table) => `${String(table.schema || "")}.${String(table.name || "")}`.toLowerCase().includes(tableSearchTerm))
    : tables;
  const columnSearchTerm = columnSearch.trim().toLowerCase();
  const filteredColumnsMeta = columnSearchTerm
    ? columns.filter((column) => String(column.name || "").toLowerCase().includes(columnSearchTerm))
    : columns;
  const tablesSort = useSortableRows(filteredTables);
  const columnsSort = useSortableRows(filteredColumnsMeta);
  const previewSort = useSortableRows(previewRows);
  const searchSort = useSortableRows(searchRows);
  const querySort = useSortableRows(queryRows);
  const databaseTabs = usePageTabs("arrakis.databaseTab", DATABASE_TABS);
  const shows = (widgetId: string) => embeddedWidgetId ? widgetId === embeddedWidgetId : databaseTabs.shows(widgetId);
  return <LayoutZone page="Database" className="panel">
    {!embeddedWidgetId && <h2 className="wide">Database Browser</h2>}
    {!embeddedWidgetId && <section className="action-section database-connection-card wide" aria-labelledby={databaseStatusTitleId}>
      <div className="panel-title">
        <div className="database-connection-heading">
          <h3 id={databaseStatusTitleId}>Database Status</h3>
          <span role="status"><StatusPill value={databaseStatusLoading ? "Checking" : databaseConnected ? "Connected" : "Disconnected"} /></span>
        </div>
        {databaseConnected && <div className="database-connection-summary"><KeyValueGrid items={[
          ["Database", databaseServer?.current_database || databaseConfig?.database || "Unknown"],
          ["Dune Tables", databaseStatus?.duneTableCount ?? "Unknown"]
        ]} /></div>}
        <button disabled={databaseStatusLoading} onClick={() => void loadDatabaseStatus()}>Refresh Status</button>
      </div>
      {!databaseStatusLoading && !databaseConnected && <p className="danger-note">{connectionError || "The Console could not connect to the database."}</p>}
      {databaseConnected && <details className="technical-details">
        <summary>Connection Details</summary>
        <KeyValueGrid items={[
          ["User", databaseServer?.current_user || databaseConfig?.user],
          ["Host", databaseConfig?.host],
          ["Port", databaseConfig?.port],
          ["PostgreSQL Version", databaseServer?.version]
        ]} />
      </details>}
    </section>}
    {!embeddedWidgetId && !databaseTabs.layoutEditMode && <PageTabBar tabs={DATABASE_TABS} active={databaseTabs.active} onSelect={databaseTabs.select} label="Database sections" idPrefix="database-tab" />}
    {shows("database.controls") && <LayoutWidget id="database.controls" widgetTitle="Database Access">
    <div className="action-row"><PermissionGate action="database:write-config"><button onClick={() => setPasswordPanelOpen((open) => !open)}>Change Password</button></PermissionGate><button onClick={toggleTunnelPanel}>SSH Tunnel Access</button></div>
    {passwordPanelOpen && <PermissionGate action="database:write-config"><section className="result-panel database-password-panel">
      <div className="panel-title database-status-title"><strong>Change Database Password</strong><StatusPill value={databasePasswordResult?.status === "failed" ? "Failed" : databasePasswordResult?.status === "succeeded" ? "Saved" : "Info"} /></div>
      {showDefaultDatabasePasswordNote && <p className="muted">The default password is "dune".</p>}
      <div className="action-line">
        <label className="wide-field">New Password<SecretInput value={databasePassword} onChange={(event) => setDatabasePassword(event.target.value)} placeholder="New password" /></label>
        <label className="wide-field">Confirm Password<SecretInput value={databasePasswordConfirm} onChange={(event) => setDatabasePasswordConfirm(event.target.value)} placeholder="Confirm password" /></label>
        <PermissionGate action="database:write-config"><button disabled={databasePasswordResult?.status === "running"} onClick={changeDatabasePassword}>Save Password</button></PermissionGate>
      </div>
      {databasePasswordResult && <span className={`inline-task-result result-${databasePasswordResult.status === "succeeded" ? "ok" : databasePasswordResult.status === "failed" ? "fail" : "running"}`}>
        <strong className={databasePasswordResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(databasePasswordResult.title, databasePasswordResult.status === "running")}</strong>
        {databasePasswordResult.message && <span className="inline-task-message">{formatResultMessage(databasePasswordResult.message)}</span>}
      </span>}
    </section></PermissionGate>}
    {tunnelPanelOpen && <PermissionGate action="database:read"><section className="result-panel database-tunnel-panel">
      <div className="panel-title database-status-title"><strong>SSH Tunnel Access</strong><StatusPill value={databaseStatusLoading ? "Checking" : tunnelAccess?.available ? "Loopback Only" : "Unavailable"} /></div>
      <p>Connect DBeaver or another PostgreSQL application without exposing the database to your network. PostgreSQL remains bound to the server loopback interface, and the encrypted SSH connection carries database traffic.</p>
      {databaseStatusLoading && <p className="muted">Checking the database listener...</p>}
      {!databaseStatusLoading && !databaseConnected && <p className="danger-note">{connectionError || "The Console could not connect to the database."}</p>}
      {!databaseStatusLoading && databaseConnected && tunnelAccess?.available === true && <>
        {databaseStatus?.usesDefaultPassword !== false && <p className="danger-note">Change the default database password before connecting an external database tool.</p>}
        <ol className="database-tunnel-steps">
          <li><div><strong>Choose a port on your computer</strong><p>Keep <code>15432</code> unless another application on your computer already uses it. This does not change the server’s database port.</p></div>
            <label>Local Port<input inputMode="numeric" value={tunnelLocalPort} onChange={(event) => setTunnelLocalPort(event.target.value.replace(/\D/g, "").slice(0, 5))} /></label>
          </li>
          <li><div><strong>Run the command on the computer running DBeaver</strong><p>Do not run it inside the Dune server’s SSH terminal. Replace <code>your-user</code> with the server’s SSH username and <code>your-server</code> with its LAN IP, VPN address, hostname, or public SSH address.</p></div>
            <div className="database-tunnel-command"><div className="database-tunnel-command-control"><input readOnly value={tunnelCommand} aria-label="SSH tunnel command" onFocus={(event) => event.currentTarget.select()} /><button onClick={() => void copyTunnelCommand(tunnelCommand)}>Copy</button></div></div>
          </li>
          <li><div><strong>Authenticate and keep the terminal open</strong><p>Enter the server’s SSH password when prompted. Password characters will not appear while typing. A blank terminal after login means the tunnel is active; close it with <code>Ctrl+C</code> when finished.</p></div>
            <div className="database-tunnel-check"><span>Optional Windows check</span><code>Test-NetConnection 127.0.0.1 -Port {safeTunnelLocalPort}</code></div>
          </li>
          <li><div><strong>Connect DBeaver to PostgreSQL</strong><p>Select PostgreSQL and use these values. Leave DBeaver’s built-in SSH tab disabled because the separate terminal already provides the tunnel.</p></div>
            <KeyValueGrid items={[
              ["Host", "127.0.0.1"],
              ["Port", safeTunnelLocalPort],
              ["Database", tunnelDatabase],
              ["Username", tunnelUser],
              ["Password", "Your Dune database password"]
            ]} />
          </li>
        </ol>
        <p className="database-tunnel-security-note"><strong>External access:</strong> use a VPN address or an SSH-reachable public hostname. Never forward or expose PostgreSQL port <code>{tunnelRemotePort}</code> on your router.</p>
        {tunnelCopyResult && <span className="muted" role="status">{tunnelCopyResult}</span>}
      </>}
      {!databaseStatusLoading && databaseConnected && tunnelAccess?.available !== true && <p className="danger-note">The console is using a non-loopback database connection, so tunnel instructions are unavailable. No public binding will be created automatically.</p>}
    </section></PermissionGate>}
    </LayoutWidget>}
    {shows("database.tables") && <LayoutWidget id="database.tables" widgetTitle="Tables & Row Preview">
    <h3>Tables</h3>
    <div className="action-row database-table-search-row">
      <NamedInput value={tableSearch} onChange={(event) => setTableSearch(event.target.value)} placeholder="Search table names" />
      {tableSearch && <button onClick={() => setTableSearch("")}>Clear</button>}
      <button onClick={() => void loadTables().catch(() => undefined)}>Refresh Tables</button>
    </div>
    {filteredTables.length
      ? <DataTable rows={tablesSort.sortedRows} columns={["schema", "name", "row_count"]} onRowClick={(row) => open(String(row.name))} sortColumn={tablesSort.sortColumn} sortDirection={tablesSort.sortDirection} onSort={tablesSort.onSort} rowKey={(row) => `${String(row.schema)}.${String(row.name)}`} />
      : <div className="empty database-empty">No matching tables found.</div>}
    <h3 ref={previewRef}>{selected ? `${schema}.${selected} (${tableTotalCount} rows)` : "Table Preview"}</h3>
    {!selected && <div className="empty database-empty">No table selected. Select a table to preview and edit rows.</div>}
    {selected && <section className="database-table-panel">
      {previewLoading && <div className="empty database-empty">Loading table page...</div>}
      {previewError && <div className="empty database-empty danger-note">Preview failed: {formatResultMessage(previewError)}</div>}
{!previewLoading && !previewError && <div className="action-row database-table-search-row">
  <NamedInput value={columnSearch} onChange={(event) => setColumnSearch(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void runColumnSearch(); }} placeholder="Search columns, or column='value' and/or ..." />
  <button disabled={previewLoading} onClick={() => void runColumnSearch()}>Search</button>
  {columnSearch && <button onClick={() => void clearColumnSearch()}>Clear</button>}
</div>}
{!previewLoading && !previewError && <div className="database-preview-toolbar">
  <p className="muted database-preview-count">
    Showing {previewStartRow.toLocaleString()}-{previewEndRow.toLocaleString()} of {previewRowCount.toLocaleString()} rows.
  </p>
  <div className="database-pagination-controls">
    <label className="compact-select">Rows<select value={String(previewPageSize)} onChange={(event) => { void changePreviewPageSize(event.target.value); }}>
      {DATABASE_PREVIEW_PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
    </select></label>
    <button disabled={!previewHasPreviousPage || previewLoading} onClick={() => void goToPreviewPage(0)}>First</button>
    <button disabled={!previewHasPreviousPage || previewLoading} onClick={() => void goToPreviewPage(previewPage - 1)}>Previous</button>
    <span className="muted database-page-indicator">Page {(previewPage + 1).toLocaleString()} of {previewTotalPages.toLocaleString()}</span>
    <button disabled={!previewHasNextPage || previewLoading} onClick={() => void goToPreviewPage(previewPage + 1)}>Next</button>
    <button disabled={!previewHasNextPage || previewLoading} onClick={() => void goToPreviewPage(previewTotalPages - 1)}>Last</button>
  </div>
</div>}
      <details className="technical-details">
        <summary>Columns</summary>
        <DataTable rows={columnsSort.sortedRows} emptyMessage={columnSearchTerm ? "No matching columns found." : "No columns found."} sortColumn={columnsSort.sortColumn} sortDirection={columnsSort.sortDirection} onSort={columnsSort.onSort} />
      </details>
      {!previewLoading && !previewError && (previewRows.length
        ? <DataTable rows={previewSort.sortedRows} columns={previewColumns} action={access.can("database:mutate") ? (row) => <button onClick={(event) => { event.stopPropagation(); startEdit(row); }}>Edit</button> : undefined} actionClassName="database-preview-actions" tableClassName="database-preview-table" sortColumn={previewSort.sortColumn} sortDirection={previewSort.sortDirection} onSort={previewSort.onSort} rowKey={(row) => String(row.__rowid)} />
        : <div className="empty database-empty">{previewFilter ? "No matching rows found." : "This table has no rows to preview."}</div>)}
      {!editRow && editResult && <section className={`result-panel ${editResult.status === "running" ? "" : "transient-result"} ${editResult.status === "succeeded" ? "result-ok" : editResult.status === "failed" ? "result-fail" : "result-running"}`}>
        <div className="panel-title"><strong>{formatResultTitle(editResult.title, editResult.status === "running")}</strong><StatusPill value={editResult.status === "succeeded" ? "Saved" : editResult.status === "failed" ? "Failed" : "Saving"} /></div>
        {editResult.message && <p>{formatResultMessage(editResult.message)}</p>}
      </section>}
      {editRow && <PermissionGate action="database:mutate" ><section ref={editRef} className="result-panel database-edit-panel">
        <div className="panel-title"><strong>Edit Row</strong><StatusPill value={editResult?.status === "failed" ? "Failed" : editResult?.status === "succeeded" ? "Saved" : "Editing"} /></div>
        <p className="muted">Database edits may require relog or map/server restart.</p>
        <div className="database-edit-grid">
          {previewColumns.map((column) => {
            const jsonColumn = isJsonDatabaseColumn(columns, column);
            return <label className={jsonColumn ? "database-json-field" : ""} key={column}>
              <span className="database-edit-label">{column}{jsonColumn && <small>JSON</small>}</span>
              <textarea rows={jsonColumn ? 5 : 2} value={editValues[column] || ""} onChange={(event) => setEditValues({ ...editValues, [column]: event.target.value })} />
              {jsonColumn && <button type="button" onClick={() => setJsonEditorColumn(column)}>Open Large JSON Editor</button>}
            </label>;
          })}
        </div>
        <div className="action-line">
          <PermissionGate action="database:mutate"><button disabled={editResult?.status === "running"} onClick={saveEditedRow}>Save Row</button></PermissionGate>
          <button onClick={() => setEditRow(null)}>Cancel</button>
        </div>
        {editResult && <span className={`inline-task-result result-${editResult.status === "succeeded" ? "ok" : editResult.status === "failed" ? "fail" : "running"}`}>
          <strong className={editResult.status === "running" ? "loading-dots" : ""}>{formatResultTitle(editResult.title, editResult.status === "running")}</strong>
          {editResult.message && <span className="inline-task-message">{formatResultMessage(editResult.message)}</span>}
        </span>}
      </section></PermissionGate>}
      {jsonEditorColumn && <JsonValueEditor
        column={jsonEditorColumn}
        value={editValues[jsonEditorColumn] || ""}
        onApply={(value) => setEditValues((current) => ({ ...current, [jsonEditorColumn]: value }))}
        onClose={() => setJsonEditorColumn("")}
      />}
    </section>}
    </LayoutWidget>}
    {shows("database.search") && <LayoutWidget id="database.search" widgetTitle="Global Column Search">
    <h3>Search Tables and Columns</h3>
    <div className="action-row"><NamedInput value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search tables or columns" /><button onClick={searchColumns}>Search</button></div>
    {searchRan && (searchRows.length ? <DataTable rows={searchSort.sortedRows} sortColumn={searchSort.sortColumn} sortDirection={searchSort.sortDirection} onSort={searchSort.onSort} /> : <div className="empty database-empty">No matching tables or columns found.</div>)}
    </LayoutWidget>}
    {shows("database.sql") && <LayoutWidget id="database.sql" widgetTitle="Database Objects & SQL Console">
    <div className="database-sql-layout">
      <PermissionGate anyOf={["database:query","database:export"]}><section className="action-section database-advanced-section">
        <h3>SQL Console</h3>
        <textarea aria-label="SQL Query" ref={sqlEditorRef} value={sql} onChange={(event) => setSql(event.target.value)} rows={5} />
        <div className="action-row"><PermissionGate action="database:query"><button disabled={Boolean(queryBusy)} onClick={runQuery}>{queryBusy === "query" ? "Running…" : "Run Query"}</button></PermissionGate><PermissionGate action="database:export"><button disabled={Boolean(queryBusy)} onClick={exportQueryJson}>Export Query JSON</button></PermissionGate></div>
        {queryRan && queryError && <div className="empty database-empty danger-note">{formatResultMessage(`Query failed: ${queryError}`)}</div>}
        {queryRan && !queryError && queryResult && (queryRows.length
          ? <DataTable rows={querySort.sortedRows} columns={queryColumns} sortColumn={querySort.sortColumn} sortDirection={querySort.sortDirection} onSort={querySort.onSort} />
          : <div className="result-panel transient-result result-ok database-query-result">Query completed. Rows affected: {queryAffectedRows}.</div>)}
      </section></PermissionGate>
      <section className="action-section database-schema-section">
        <h3>Database Objects</h3>
        <DatabaseSchemaBrowser schema={schema} tables={tables} onCreateQuery={createSqlQuery} />
      </section>
    </div>
    </LayoutWidget>}
  </LayoutZone>;
}

function normalizeDatabasePreviewPageSize(value: unknown) {
  const numeric = Number(value);
  return DATABASE_PREVIEW_PAGE_SIZES.includes(numeric as typeof DATABASE_PREVIEW_PAGE_SIZES[number])
    ? numeric
    : DATABASE_PREVIEW_DEFAULT_PAGE_SIZE;
}

function databasePreviewColumns(preview: { columns?: { name: string }[] } | null) {
  return (preview?.columns || []).map((column) => column.name).filter((name) => name !== "__rowid");
}

function omitInternalRowFields(row: Record<string, unknown>) {
  const { __rowid, ...visible } = row;
  void __rowid;
  return visible;
}

function isJsonDatabaseColumn(columns: Record<string, unknown>[], columnName: string) {
  const column = columns.find((entry) => String(entry.name) === columnName);
  const type = String(column?.data_type || "").toLowerCase();
  return type === "json" || type === "jsonb";
}
