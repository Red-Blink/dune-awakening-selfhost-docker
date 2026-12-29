import { LoadingStatus } from "../../spatial/LoadingStatus";
import { isTerminalTask } from "../../lib/tasks";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Activity, ArrowRight, Bookmark, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Code, Columns3, Copy, Download, Info, Key, Pencil, Play, RefreshCw, Save, Search, Table, Terminal } from "lucide-react";
import { PageTabBar, usePageTabs, type PageTab } from "../../components/common/PageTabs";
import { databaseApi, type ColumnFilterTerm, type ColumnFilterTree, type DatabaseRoutine, type DatabaseRoutineDefinition } from "../../api/database";
import { setupApi, type Task } from "../../api/setup";
import { SecretInput } from "../../components/SecretInput";
import { DataTable, useSortableRows } from "../../components/common/DataTable";
import { formatUiSentence } from "../../lib/display";
import { conciseTaskError } from "../../lib/taskDisplay";
import { serializeEditableDbValue, parseEditableDbValue } from "../../lib/dbValues";
import { copyText } from "../../lib/clipboard";
import { DatabaseSchemaBrowser } from "./DatabaseSchemaBrowser";
import { JsonValueEditor } from "./JsonValueEditor";
import { loadDatabaseRestartTaskId, persistDatabaseRestartTaskId } from "./databaseRestartState";
import { LayoutWidget, LayoutZone } from "../../skins/LayoutZone";
import { hasDefaultPage } from "../../skins/skinEngine";
import { useSkinConfig } from "../../skins/useSkinConfig";
import { DataGrid, shownValue, SqlText, sqlWrites, useSqlTimer } from "./DataGrid";
import { Actions, CheckDraw, Dialog, Empty, Expand, Facts, HoldButton, MenuButton, PageHead, RunButton, SearchExpand, toast } from "../../spatial";
import "./spatial.css";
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
  { id: "tables", label: "Tables", icon: Table, widgets: ["database.tables", "database.search"] },
  { id: "sql", label: "SQL Console", icon: Terminal, widgets: ["database.sql"] },
  { id: "status", label: "Access", icon: Key, widgets: ["database.controls"] }
];

// Written against the system catalog and the player table, which every server has.
const EXAMPLES = [
  { title: "Player State", sql: "select * from dune.player_state limit 25" },
  { title: "Largest Tables", sql: "select relname as table_name, n_live_tup as row_count\nfrom pg_stat_user_tables\nwhere schemaname = 'dune'\norder by n_live_tup desc\nlimit 25" },
  { title: "Tables With the Most Columns", sql: "select table_name, count(*) as columns\nfrom information_schema.columns\nwhere table_schema = 'dune'\ngroup by table_name\norder by columns desc\nlimit 25" }
];

export function DatabasePanel({ embeddedWidgetId }: { embeddedWidgetId?: string }) {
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
  const [skin, layoutEditMode] = useSkinConfig();
  const plain = !embeddedWidgetId && hasDefaultPage(skin, "Database") && !layoutEditMode;
  const statusTimer = useSqlTimer(), queryTimer = useSqlTimer();
  const [detail, setDetail] = useState<"" | "connection" | "columns" | "objects">("");
  const [columnHits, setColumnHits] = useState<Record<string, unknown>[]>([]);
  const [routines, setRoutines] = useState<DatabaseRoutine[]>([]);
  const [routine, setRoutine] = useState<{ item: DatabaseRoutine; definition: DatabaseRoutineDefinition | null } | null>(null);
  const previewRequest = useRef(0);
  const [tunnelLocalPort, setTunnelLocalPort] = useState("15432");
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
  // The row an edit was opened from; the edit view grows out of it.
  const editOrigin = useRef<HTMLElement | null>(null);
  const sqlEditorRef = useRef<HTMLTextAreaElement | null>(null);
  const statusRequest = useRef(0);
  const databasePasswordResult = databasePasswordState.result;
  const selectedRef = useRef("");
  async function loadTables() {
    const list = await databaseApi.tables(schema);
    setTables(list);
    return list;
  }
  useEffect(() => {
    let active = true;
    loadTables().then((list) => {
      if (!active || selectedRef.current || !list.length || (embeddedWidgetId && embeddedWidgetId !== "database.tables")) return;
      // Start on the table admins look up most, or on the first one.
      void open(String((list.find((table) => /^player(s|_state)$/.test(table.name)) || list[0]).name), false);
    }).catch(() => undefined);
    if (!embeddedWidgetId || embeddedWidgetId === "database.controls") void loadDatabaseStatus();
    if (!embeddedWidgetId || embeddedWidgetId === "database.sql") void Promise.resolve().then(() => databaseApi.routines(schema)).then((list) => { if (active) setRoutines(list || []); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  // The left field finds tables by name at once and by column name through the server.
  useEffect(() => {
    const term = tableSearch.trim();
    setColumnHits([]);
    if (term.length < 2) return undefined;
    let active = true;
    const timer = window.setTimeout(() => { void Promise.resolve().then(() => databaseApi.search(term)).then((rows) => { if (active && Array.isArray(rows)) setColumnHits(rows); }).catch(() => undefined); }, 300);
    return () => { active = false; window.clearTimeout(timer); };
  }, [tableSearch]);
  useEffect(() => {
    if (!selected) return undefined;
    const next = buildColumnFilterTree(columnSearch);
    if (JSON.stringify(next) === JSON.stringify(previewFilter)) return undefined;
    const timer = window.setTimeout(() => { void applyRowSearch(next); }, 400);
    return () => window.clearTimeout(timer);
  }, [columnSearch, selected]);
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
  async function open(table: string, reveal = true) {
    selectedRef.current = table;
    setSelected(table);
    setEditRow(null);
    setEditResult(null);
    setPreview(null);
    setColumns([]);
    setCount("");
    setTableTotalCount("");
    setPreviewPage(0);
    setPreviewError("");
    previewSort.reset();
    setColumnSearch("");
    setPreviewFilter(null);
    void databaseApi.count(schema, table).then((result) => setTableTotalCount(String(result.count))).catch(() => undefined);
    await refreshTablePreview(table, 0, previewPageSize, null);
    if (reveal) window.setTimeout(() => {
      // Beside the table list nothing has to move; below it (phones) the preview comes into view.
      const heading = previewRef.current;
      if (heading && heading.getBoundingClientRect().top > window.innerHeight * .6) heading.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
  }
  async function refreshTablePreview(table: string, page = previewPage, pageSize = previewPageSize, filter = previewFilter) {
    const request = ++previewRequest.current;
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
      // Another table or search was asked for meanwhile.
      if (request !== previewRequest.current) return;
      setPreview(nextPreview);
      setColumns(nextColumns);
      setCount(String(nextCount.count));
      setPreviewPage(safePage);
      setPreviewPageSize(safePageSize);
    } catch (error) {
      if (request !== previewRequest.current) return;
      setPreview(null);
      setColumns([]);
      setPreviewError(error instanceof Error ? error.message : String(error));
    } finally {
      if (request === previewRequest.current) setPreviewLoading(false);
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
  async function applyRowSearch(nextFilter: ColumnFilterTree | null) {
    setPreviewFilter(nextFilter);
    setPreviewPage(0);
    previewSort.reset();
    await refreshTablePreview(selected, 0, previewPageSize, nextFilter);
  }
  async function loadDatabaseStatus() {
    const request = ++statusRequest.current;
    setDatabaseStatusLoading(true);
    setDatabaseStatusError("");
    try {
      const status = await statusTimer.time(() => databaseApi.status());
      if (request === statusRequest.current) setDatabaseStatus(status);
      return status.connected === true;
    } catch (error) {
      if (request !== statusRequest.current) return false;
      setDatabaseStatus(null);
      setDatabaseStatusError(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      if (request === statusRequest.current) setDatabaseStatusLoading(false);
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
  function startEdit(row: Record<string, unknown>, origin: HTMLElement) {
    editOrigin.current = origin;
    setEditRow(row);
    setEditResult(null);
    setEditValues(Object.fromEntries(databasePreviewColumns(preview).map((column) => [column, serializeEditableDbValue(row[column])])));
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
      setQueryResult(await queryTimer.time(() => databaseApi.query(sql)));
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
      const result = await queryTimer.time(() => databaseApi.export(sql));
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
    setDetail("");
    if (!embeddedWidgetId) databaseTabs.select("sql");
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
  const hitsOf = (name: string) => tableSearchTerm ? columnHits.filter((hit) => hit.schema === schema && hit.table === name && String(hit.column).toLowerCase().includes(tableSearchTerm)).map((hit) => String(hit.column)) : [];
  const filteredTables = tableSearchTerm
    ? tables.filter((table) => `${String(table.schema || "")}.${String(table.name || "")}`.toLowerCase().includes(tableSearchTerm) || hitsOf(String(table.name)).length > 0)
    : tables;
  // Column names of other schemas, for example public: they open as a query.
  const foreignHits = tableSearchTerm ? [...new Set(columnHits.filter((hit) => hit.schema !== schema).map((hit) => `${String(hit.schema)}.${String(hit.table)}`))].slice(0, 12) : [];
  const tablesSort = useSortableRows(filteredTables);
  const previewSort = useSortableRows(previewRows);
  const searchSort = useSortableRows(searchRows);
  const querySort = useSortableRows(queryRows);
  const databaseTabs = usePageTabs("arrakis.databaseTab", DATABASE_TABS);
  const shows = (widgetId: string) => embeddedWidgetId ? widgetId === embeddedWidgetId : databaseTabs.shows(widgetId);
  const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
  const canQuery = !embeddedWidgetId;
  const types = Object.fromEntries(columns.map((column) => [String(column.name), String(column.data_type || "")]));
  const asJson = (row: Record<string, unknown>) => JSON.stringify(omitInternalRowFields(row), null, 2);
  const copy = (text: string, done: string) => { void copyText(text).then(() => toast(done), () => toast("Copy Failed", { tone: "danger" })); };
  const passwordRunning = databasePasswordResult?.status === "running";
  const editChanged = Boolean(editRow && previewColumns.some((column) => editValues[column] !== serializeEditableDbValue(editRow[column])));
  const writes = sqlWrites(sql);
  const runFromKeyboard = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    // Statements that change data are only started from their button, which has to be held.
    if (!writes) void runQuery();
  };
  const version = String(databaseServer?.version || "").match(/PostgreSQL\s+[\d.]+/)?.[0] || String(databaseServer?.version || "");
  const connectionFacts: [string, ReactNode][] = [["Host", databaseConfig?.host], ["Port", databaseConfig?.port], ["Database", databaseServer?.current_database || databaseConfig?.database], ["User", databaseServer?.current_user || databaseConfig?.user], ["Version", databaseServer?.version], ["Reachable From", tunnelAccess?.loopbackOnly ? "This Server Only" : ""]].map(([label, value]) => [String(label), value === undefined || value === null ? "" : String(value)]);
  const passwordNote = databasePasswordResult && <p className={`${databasePasswordResult.status === "failed" ? "sp-note bad" : databasePasswordResult.status === "succeeded" ? "sp-note ok" : "muted"}`} role={databasePasswordResult.status === "failed" ? "alert" : "status"}><strong className={passwordRunning ? "loading-dots" : ""}>{formatResultTitle(databasePasswordResult.title, passwordRunning)}</strong>{databasePasswordResult.message && <span> {formatResultMessage(databasePasswordResult.message)}</span>}</p>;

  return <>
    {!embeddedWidgetId && <PageHead title="Database" intro="Look up and correct game data. Changes to online players may need a relog.">
      <Actions secondary={<RunButton busyLabel="Checking…" doneLabel="Connected" run={loadDatabaseStatus}><Activity size={16} aria-hidden="true" />Check Connection</RunButton>} more={[
        { icon: Info, label: "Connection Details", disabled: !databaseStatus, run: () => setDetail("connection") },
        { icon: RefreshCw, label: "Refresh Tables", run: () => { void loadTables().catch(() => undefined); } }
      ]} /></PageHead>}
    <LayoutZone page="Database" className="sp-database">
    {!embeddedWidgetId && <div className="sp-flex between sp-database-top">
      {!databaseTabs.layoutEditMode && <PageTabBar tabs={DATABASE_TABS} active={databaseTabs.active} onSelect={databaseTabs.select} label="Database sections" idPrefix="database-tab" />}
      <section className="sp-database-health" aria-label="Database Status">{databaseStatusLoading ? <span role="status"><span className="sp-spinner" aria-hidden="true" /> Checking</span> : <>
        <span role="status" className={databaseConnected ? "sp-ok" : "sp-bad"}>{databaseConnected && <CheckDraw />}<strong>{databaseConnected ? "Connected" : "Disconnected"}</strong></span>
        {databaseConnected ? <>{version && <span data-no-translate>{version}</span>}<span><span className="sp-num">{String(databaseStatus?.duneTableCount ?? "–")}</span> tables</span><span data-no-translate>{String(databaseServer?.current_database || databaseConfig?.database || "")}</span>{statusTimer.took !== null && <span className="sp-num">Answers in {statusTimer.took} ms</span>}</>
          : <span>{connectionError || "The Console could not connect to the database."}</span>}</>}</section>
    </div>}
    {shows("database.tables") && <LayoutWidget id="database.tables" widgetTitle="Tables & Row Preview">
    <div className="sp-database-browser">
      <section className="sp-card sp-database-side" aria-label="Tables">
        <div className="sp-database-find"><Search size={16} aria-hidden="true" /><input type="search" value={tableSearch} aria-label="Search Tables and Columns" placeholder="Tables and Columns" onChange={(event) => setTableSearch(event.target.value)} /></div>
        <div className="sp-database-tables">{tablesSort.sortedRows.map((row) => { const name = String(row.name), hits = hitsOf(name); return <button type="button" key={`${String(row.schema)}.${name}`} aria-current={selected === name || undefined} onClick={() => void open(name)} data-no-translate><Table size={16} aria-hidden="true" /><span><strong>{String(row.schema) !== schema && `${String(row.schema)}.`}{name}</strong>{hits.length > 0 && <small>{hits.join(", ")}</small>}</span><small className="sp-num">{String(row.row_count ?? "")}</small></button>; })}
          {canQuery && foreignHits.map((name) => <button type="button" key={name} title="Open as a Query" onClick={() => createSqlQuery(`select *\nfrom ${name.split(".").map(quote).join(".")}\nlimit 25`)} data-no-translate><Code size={16} aria-hidden="true" /><span><strong>{name}</strong></span></button>)}
          {!filteredTables.length && !foreignHits.length && <Empty icon={Search} title="Nothing Found">No table or column has this name.</Empty>}</div>
      </section>
      <section className="sp-card flush sp-database-main" aria-busy={previewLoading}>
        <div className="sp-card-head"><h2 ref={previewRef} data-no-translate={selected ? "" : undefined}>{selected || "Table Preview"}</h2><span className="sp-push sp-flex">
          {selected && <SearchExpand value={columnSearch} onChange={setColumnSearch} label="Search Rows, or column='value' and/or ..." width={300} />}
          <MenuButton text="Table Actions" label="Table Actions" items={[
            { icon: Columns3, label: "Show Columns", disabled: !columns.length, run: () => setDetail("columns") },
            canQuery && { icon: Code, label: "Query This Table", disabled: !selected, run: () => createSqlQuery(`select *\nfrom ${quote(schema)}.${quote(selected)}\nlimit 25`) },
            { icon: Download, label: "Export This Page as JSON", disabled: !previewRows.length, run: () => downloadText(`${selected}.json`, JSON.stringify(previewRows.map(omitInternalRowFields), null, 2)) },
            { icon: RefreshCw, label: "Refresh Tables", run: () => { void loadTables().catch(() => undefined); } },
            { heading: "Rows per Page" },
            ...DATABASE_PREVIEW_PAGE_SIZES.map((size) => ({ label: String(size), checked: previewPageSize === size, run: () => { void changePreviewPageSize(String(size)); } })),
            { heading: "Sort Tables" },
            ...[["name", "Name"], ["row_count", "Rows"]].map(([column, label]) => ({ label, note: tablesSort.sortColumn === column ? tablesSort.sortDirection === "desc" ? "Descending" : "Ascending" : undefined, checked: tablesSort.sortColumn === column, run: () => tablesSort.onSort(column) }))
          ]} /></span></div>
        {editResult && !editRow && <p className={`sp-note ${editResult.status === "failed" ? "bad" : "ok"}`} role="status"><strong>{formatResultTitle(editResult.title)}</strong>{editResult.message && <span>{formatResultMessage(editResult.message)}</span>}</p>}
        {previewError ? <p className="sp-note bad" role="alert">Preview failed: {formatResultMessage(previewError)}</p>
          : !selected ? <Empty icon={Table} title="No Table Selected">Select a table to preview and edit rows.</Empty>
          : !preview ? <div className="sp-database-wait"><LoadingStatus label="Loading Table Rows" />{Array.from({ length: 7 }, (_, index) => <span className="sp-sk" key={index} />)}</div>
          : previewRows.length ? <DataGrid columns={previewColumns} rows={previewSort.sortedRows} types={types} label={`Rows of ${selected}`} sort={previewSort} onOpen={startEdit} items={(row, origin) => [
              { icon: Pencil, label: "Edit Row", run: () => startEdit(row, origin) },
              { icon: Copy, label: `Copy ${previewColumns[0]}`, run: () => copy(shownValue(row[previewColumns[0]]), "Value Copied") },
              { icon: Code, label: "Copy as JSON", run: () => copy(asJson(row), "Row Copied") }
            ]} />
          : <Empty icon={Search} title={previewFilter ? "No Matching Rows" : "This Table Is Empty"}>{previewFilter ? "Try another word, or write column='value'." : "This table has no rows to preview."}</Empty>}
        {selected && preview && <div className="sp-database-pager"><span className="muted sp-num">{previewRowCount ? <>{previewStartRow.toLocaleString()} to {previewEndRow.toLocaleString()} of {previewRowCount.toLocaleString()} rows</> : "0 rows"}{previewFilter && tableTotalCount && <>, {Number(tableTotalCount).toLocaleString()} in the table</>}</span><div className="sp-flex">
          {previewTotalPages > 2 && <button type="button" className="sp-btn square sm" aria-label="First Page" disabled={!previewHasPreviousPage || previewLoading} onClick={() => void goToPreviewPage(0)}><ChevronsLeft size={16} aria-hidden="true" /></button>}
          <button type="button" className="sp-btn square sm" aria-label="Previous Page" disabled={!previewHasPreviousPage || previewLoading} onClick={() => void goToPreviewPage(previewPage - 1)}><ChevronLeft size={16} aria-hidden="true" /></button>
          <button type="button" className="sp-btn square sm" aria-label="Next Page" disabled={!previewHasNextPage || previewLoading} onClick={() => void goToPreviewPage(previewPage + 1)}><ChevronRight size={16} aria-hidden="true" /></button>
          {previewTotalPages > 2 && <button type="button" className="sp-btn square sm" aria-label="Last Page" disabled={!previewHasNextPage || previewLoading} onClick={() => void goToPreviewPage(previewTotalPages - 1)}><ChevronsRight size={16} aria-hidden="true" /></button>}</div></div>}
      </section>
    </div>
    {editRow && <Expand inline origin={editOrigin.current} label="Edit Row" width={720} height={Math.min(760, 230 + Math.ceil(previewColumns.length / 3) * 100 + previewColumns.filter((column) => isJsonDatabaseColumn(columns, column)).length * 130)} onClose={() => { setEditRow(null); setEditResult(null); }}
      header={<div className="sp-database-edithead"><h2 data-no-translate>{selected}</h2><span className="muted sp-num" data-no-translate>{previewColumns[0]} {shownValue(editRow[previewColumns[0]])}</span></div>}>
      <form className="sp-stack" onSubmit={(event) => { event.preventDefault(); void saveEditedRow(); }}>
        <div className="sp-form" data-stage="">{previewColumns.filter((column) => !isJsonDatabaseColumn(columns, column)).map((column) => {
          const long = /\n/.test(serializeEditableDbValue(editRow[column])) || serializeEditableDbValue(editRow[column]).length > 120;
          const change = (value: string) => setEditValues({ ...editValues, [column]: value });
          return <label className="sp-field" key={column}><span data-no-translate>{column}</span>{long ? <textarea rows={3} value={editValues[column] || ""} onChange={(event) => change(event.target.value)} /> : <input value={editValues[column] || ""} onChange={(event) => change(event.target.value)} />}<small data-no-translate>{types[column]}</small></label>;
        })}</div>
        {previewColumns.filter((column) => isJsonDatabaseColumn(columns, column)).map((column) => <div className="sp-field" key={column}><span className="sp-flex between"><label htmlFor={`edit-${column}`} data-no-translate>{column}</label><button type="button" className="sp-btn ghost sm" onClick={() => setJsonEditorColumn(column)}>Open Large JSON Editor</button></span><textarea id={`edit-${column}`} className="sp-mono" rows={4} value={editValues[column] || ""} onChange={(event) => setEditValues({ ...editValues, [column]: event.target.value })} /><small data-no-translate>{types[column]}</small></div>)}
        <p className="muted">Database edits may require relog or map/server restart.</p>
        {editResult?.status === "failed" && <p className="sp-note bad" role="alert"><strong>{formatResultTitle(editResult.title)}</strong> <span>{editResult.message && formatResultMessage(editResult.message)}</span></p>}
        <div className="sp-flex between"><button type="button" className="sp-btn" onClick={() => copy(asJson(editRow), "Row Copied")}><Copy size={16} aria-hidden="true" />Copy as JSON</button>
          <button type="submit" className="sp-btn primary" disabled={editResult?.status === "running" || !editChanged}>{editResult?.status === "running" ? <><span className="sp-spinner" aria-hidden="true" />Saving…</> : <><Save size={16} aria-hidden="true" />Save Row</>}</button></div>
      </form></Expand>}
    {jsonEditorColumn && <JsonValueEditor
      column={jsonEditorColumn}
      value={editValues[jsonEditorColumn] || ""}
      onApply={(value) => setEditValues((current) => ({ ...current, [jsonEditorColumn]: value }))}
      onClose={() => setJsonEditorColumn("")}
    />}
    </LayoutWidget>}
    {!plain && shows("database.search") && <LayoutWidget id="database.search" widgetTitle="Global Column Search">
      <form className="sp-card sp-stack-s" onSubmit={(event) => { event.preventDefault(); void searchColumns(); }}>
        <h2>Search Tables and Columns</h2>
        <div className="sp-flex"><input type="search" aria-label="Table or Column" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Tables and Columns" /><button type="submit" className="sp-btn">Search</button></div>
        {searchRan && (searchRows.length ? <DataTable rows={searchSort.sortedRows} sortColumn={searchSort.sortColumn} sortDirection={searchSort.sortDirection} onSort={searchSort.onSort} /> : <p className="muted">No matching tables or columns found.</p>)}
      </form>
    </LayoutWidget>}
    {shows("database.sql") && <LayoutWidget id="database.sql" widgetTitle="Database Objects & SQL Console">
    <div className="sp-cols" style={{ "--sp-a": "2.3fr", "--sp-b": "1fr" } as CSSProperties}>
      <div className="sp-stack">
        <section className="sp-card flush sp-database-editor" aria-label="SQL Console">
          <div className="sp-database-code"><pre aria-hidden="true"><SqlText sql={sql} /></pre><textarea aria-label="SQL Query" spellCheck={false} ref={sqlEditorRef} value={sql} onChange={(event) => setSql(event.target.value)} onKeyDown={runFromKeyboard} /></div>
          <div className="sp-database-foot"><span className="muted">{writes ? "This changes data. A safety backup is created first." : "Reads data only."}</span><span className="sp-push sp-flex"><button type="button" className="sp-btn ghost" aria-label="Export Query JSON" disabled={Boolean(queryBusy)} onClick={exportQueryJson}><Download size={16} aria-hidden="true" />Export JSON</button>
            {writes && queryBusy !== "query" ? <HoldButton disabled={Boolean(queryBusy)} onConfirm={() => { void runQuery(); }}>Hold to Run</HoldButton>
              : <button type="button" className="sp-btn primary" aria-label={queryBusy === "query" ? undefined : "Run Query"} disabled={Boolean(queryBusy)} onClick={runQuery}>{queryBusy === "query" ? <><span className="sp-spinner" aria-hidden="true" />Running…</> : <><Play size={16} aria-hidden="true" />Run Query<kbd>⌘↵</kbd></>}</button>}</span></div>
        </section>
        <section className="sp-card flush sp-database-result" aria-label="Query Result" aria-live="polite">
          {queryRan && queryError ? <><div className="sp-card-head"><h2>Query Failed</h2></div><p className="sp-note bad" role="alert">{formatResultMessage(`Query failed: ${queryError}`)}</p></>
            : queryRan && queryResult ? <><div className="sp-card-head"><h2>{queryRows.length ? <><span className="sp-num">{queryRows.length.toLocaleString()}</span> {queryRows.length === 1 ? "Row" : "Rows"}</> : "Query Finished"}</h2>{queryTimer.took !== null && <span className="muted sp-num">{queryTimer.took} ms</span>}</div>
              {queryRows.length ? <DataGrid columns={queryColumns?.length ? queryColumns : Object.keys(queryRows[0])} rows={querySort.sortedRows} label="Rows of the Query" sort={querySort} /> : <p className="sp-database-done muted">Query completed. Rows affected: {queryAffectedRows}.</p>}</>
            : <Empty icon={Terminal} title={queryBusy ? "Running" : "No Result Yet"}>{queryBusy ? "The database is working on it." : "Run a query to see its rows here."}</Empty>}
        </section>
      </div>
      <aside className="sp-stack">
        <section className="sp-card"><div className="sp-card-head"><Bookmark size={18} aria-hidden="true" /><h2>Examples</h2></div><div className="sp-database-picks">{EXAMPLES.map((example) => <button type="button" key={example.title} onClick={() => setSql(example.sql)}>{example.title}<ArrowRight size={15} aria-hidden="true" /></button>)}</div></section>
        <section className="sp-card"><div className="sp-card-head"><Code size={18} aria-hidden="true" /><h2>Functions</h2></div><div className="sp-database-picks">{routines.slice(0, 6).map((item) => <button type="button" className="sp-mono" key={item.oid} data-no-translate onClick={() => {
          setRoutine({ item, definition: null });
          void databaseApi.routineDefinition(item.oid).then((definition) => setRoutine((current) => current?.item.oid === item.oid ? { item, definition } : current)).catch(() => undefined);
        }}>{item.name}<ArrowRight size={15} aria-hidden="true" /></button>)}<button type="button" onClick={() => setDetail("objects")}>All Database Objects<ArrowRight size={15} aria-hidden="true" /></button></div></section>
      </aside>
    </div>
    </LayoutWidget>}
    {shows("database.controls") && <LayoutWidget id="database.controls" widgetTitle="Database Access">
    <div className="sp-cols" style={{ "--sp-a": "1.5fr", "--sp-b": "1fr" } as CSSProperties}>
      <section className="sp-card sp-stack"><div className="sp-card-head"><Terminal size={18} aria-hidden="true" /><h2>Connect DBeaver or Another App</h2></div>
        <p className="muted">The database only listens on the server itself. An SSH tunnel brings it to your computer without opening a port.</p>
        {databaseStatusLoading ? <p className="muted">Checking the database listener...</p>
          : !databaseConnected ? <p className="sp-note bad">{connectionError || "The Console could not connect to the database."}</p>
          : tunnelAccess?.available !== true ? <p className="sp-note bad">The console is using a non-loopback database connection, so tunnel instructions are unavailable. No public binding will be created automatically.</p> : <>
          {databaseStatus?.usesDefaultPassword !== false && <p className="sp-note bad">Change the default database password before connecting an external database tool.</p>}
          <ol className="sp-database-how">
            <li><div><strong>Pick a Free Port on Your Computer</strong><input className="sp-num" inputMode="numeric" aria-label="Local Port" value={tunnelLocalPort} onChange={(event) => setTunnelLocalPort(event.target.value.replace(/\D/g, "").slice(0, 5))} /><small>Keep 15432 unless another application already uses it.</small></div></li>
            <li><div><strong>Run This on Your Computer</strong><div className="sp-database-cmd"><input readOnly value={tunnelCommand} aria-label="SSH tunnel command" dir="ltr" onFocus={(event) => event.currentTarget.select()} /><RunButton className="sp-btn sm" busyLabel="Copying…" doneLabel="Copied" run={() => copyText(tunnelCommand)} onError={() => toast("Copy failed. Select the command manually.", { tone: "danger" })}><Copy size={15} aria-hidden="true" />Copy</RunButton></div>
              <small>Replace <code>your-user</code> and <code>your-server</code> with the SSH login of this server. Characters do not appear while you type the password. Keep the terminal open: a blank terminal means the tunnel is active, and Ctrl+C closes it.</small></div></li>
            <li><div><strong>Create a PostgreSQL Connection</strong><Facts items={[["Host", "127.0.0.1"], ["Port", safeTunnelLocalPort], ["Database", tunnelDatabase], ["User", tunnelUser], ["Password", "Your Dune Database Password"]]} /><small>Leave the SSH tab of DBeaver disabled, the terminal already provides the tunnel.</small></div></li>
          </ol>
          <details className="sp-more"><summary>Test the Tunnel and Connect From Outside</summary><div className="sp-stack-s"><p className="muted">Optional Windows check: <code>Test-NetConnection 127.0.0.1 -Port {safeTunnelLocalPort}</code></p><p className="muted">From outside your network use a VPN address or an SSH-reachable public hostname. Never forward or expose PostgreSQL port <code>{tunnelRemotePort}</code> on your router.</p></div></details>
        </>}</section>
      <form className="sp-card sp-stack" onSubmit={(event) => { event.preventDefault(); void changeDatabasePassword(); }}><div className="sp-card-head"><Key size={18} aria-hidden="true" /><h2>Database Password</h2></div>
        <p className="muted">All services restart once to use the new password.{showDefaultDatabasePasswordNote && <> <span>The default password is "dune".</span></>}</p>
        <label className="sp-field"><span>New Password</span><SecretInput value={databasePassword} onChange={(event) => setDatabasePassword(event.target.value)} /><small>At least 4 characters.</small></label>
        <label className="sp-field"><span>Repeat Password</span><SecretInput value={databasePasswordConfirm} onChange={(event) => setDatabasePasswordConfirm(event.target.value)} /></label>
        {passwordNote}
        <button type="submit" className="sp-btn" disabled={passwordRunning || !databasePassword}>Change Password</button></form>
    </div>
    </LayoutWidget>}
    </LayoutZone>
    {detail === "connection" && <Dialog title="Connection Details" onClose={() => setDetail("")}><Facts items={connectionFacts} /></Dialog>}
    {detail === "columns" && <Dialog title={`Columns of ${selected}`} width={620} onClose={() => setDetail("")}><div className="sp-rows sp-database-columns">{columns.map((column) => <div className="sp-row" key={String(column.name)}><span className="sp-mono" data-no-translate>{String(column.name)}</span><span className="muted" data-no-translate title={column.column_default ? String(column.column_default) : undefined}>{String(column.data_type || "")}</span><span className="right">{/^NO$/i.test(String(column.is_nullable)) && <span className="sp-badge">Required</span>}</span></div>)}</div></Dialog>}
    {detail === "objects" && <Dialog title="Database Objects" width={980} onClose={() => setDetail("")}><DatabaseSchemaBrowser schema={schema} tables={tables} onCreateQuery={createSqlQuery} /></Dialog>}
    {routine && <Dialog title={routine.item.name} width={680} onClose={() => setRoutine(null)} footer={<button type="button" className="sp-btn primary" onClick={() => { setRoutine(null); createSqlQuery(`${routine.item.kind === "procedure" ? "call" : "select"} ${quote(routine.item.schema)}.${quote(routine.item.name)}(${routine.item.arguments ? `/* ${routine.item.arguments} */` : ""})`); }}>Use in Query</button>}>
      {routine.item.description && <p className="muted">{routine.item.description}</p>}<Facts items={[["Arguments", routine.item.arguments || "None"], ["Returns", routine.item.result_type || "Nothing"], ["Language", routine.item.language], ["Owner", routine.item.owner]]} />
      <pre className="sp-database-def">{routine.definition ? routine.definition.definition : <span className="loading-dots">Loading Definition</span>}</pre></Dialog>}
  </>;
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
