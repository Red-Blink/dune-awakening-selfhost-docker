import { Fragment, useEffect, useState, type ReactNode } from "react";
import { DEFAULT_SOURCE, SYNC_CATEGORIES, SYNC_CATEGORY_LABELS, baseOwnerAvailable, defaultBasePlan, defaultPlan, metres, serverTransferApi } from "../../api/serverTransfer";
import type { BasePlan, PlayerPlan, SyncCategory, SyncCount, TransferAnalysis, TransferBase, TransferDatabases, TransferDatabaseState, TransferPlan, TransferPlayer, TransferReport, TransferSource, TransferSsh } from "../../api/serverTransfer";
import { ApiError, friendlyApiError } from "../../api/client";
import { StatusPill } from "../../components/common/DisplayPrimitives";
import { InlineActionResult, type InlineActionResultState } from "../../components/common/InlineActionResult";
import { SettingSwitch } from "../../components/common/SettingSwitch";
import { Avatar, CheckDraw, Facts, MenuButton } from "../../spatial";
import type { ConfirmAction } from "./BackupsPanel";

type ServerTransferImportProps = {
  confirmAction: ConfirmAction;
  disabled?: boolean;
};

const STATUS_KEY = "server-transfer";
const SOURCE_UNREACHABLE = "The source database cannot be reached. AMP's database only listens on 127.0.0.1 of the AMP host: enter 127.0.0.1 as Source Host (not the public IP) and the DUNE_PG_PORT value from duneawakening/server/state/ports.env as Port. The port changes when AMP restarts the instance.";
const EMPTY_SSH: TransferSsh = { host: "", port: 22, user: "root", privateKey: "", password: "", instance: "" };
const TARGET_UNAVAILABLE = "This server's own game database is not running, so there is nothing to import into. Start the server under Server Control, then analyze again.";
const STEPS = ["Connect", "Choose", "Dry Run", "Import"];
type ConnectionMode = "direct" | "ssh";

function errorDatabases(error: unknown): TransferDatabases | null {
  const body = error instanceof ApiError ? (error.body as { code?: string; databases?: TransferDatabases }) : undefined;
  return body?.code === "databases_unavailable" && body.databases ? body.databases : null;
}

function transferError(error: unknown) {
  const body = error instanceof ApiError ? (error.body as { code?: string } | undefined) : undefined;
  if (body?.code === "databases_unavailable") return "Not every database is available. See the status of both databases below.";
  if (body?.code === "source_unreachable") return SOURCE_UNREACHABLE;
  if (body?.code === "target_unavailable") return TARGET_UNAVAILABLE;
  return friendlyApiError(error);
}
const status = (tone: InlineActionResultState["tone"], text: string, pending = false): InlineActionResultState => ({ key: STATUS_KEY, tone, text, pending });

function when(value: string | null | undefined) {
  if (!value) return "unknown";
  const date = new Date(String(value).replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

function countText(count: SyncCount | undefined) {
  if (!count) return "—";
  const parts = [];
  if (count.added) parts.push(`${count.added} new`);
  if (count.updated) parts.push(`${count.updated} older here`);
  if (count.kept) parts.push(`${count.kept} up to date`);
  return parts.length ? parts.join(", ") : "nothing on the source";
}

function position(point: { x: number; y: number; z: number }) {
  return <code>{`${Math.round(point.x)}, ${Math.round(point.y)}, ${Math.round(point.z)}`}</code>;
}

export function ServerTransferImport({ confirmAction, disabled = false }: ServerTransferImportProps) {
  const [source, setSource] = useState<TransferSource>(DEFAULT_SOURCE);
  const [mode, setMode] = useState<ConnectionMode>("direct");
  const [ssh, setSsh] = useState<TransferSsh>(EMPTY_SSH);
  const [step, setStep] = useState(0);
  // Over SSH an empty port means "read DUNE_PG_PORT from the AMP instance".
  const [sshPort, setSshPort] = useState("");
  const viaSsh = mode === "ssh";
  const requestSource = (): TransferSource => viaSsh ? { ...source, host: "127.0.0.1", port: Number(sshPort) || 0 } : source;
  // Only one credential is sent: a private key goes before the password.
  const requestSsh = (): TransferSsh | null => viaSsh
    ? { host: ssh.host, port: ssh.port, user: ssh.user, instance: ssh.instance, ...(ssh.privateKey?.trim() ? { privateKey: ssh.privateKey } : { password: ssh.password }) }
    : null;
  const sshSecret = ssh.password || ssh.privateKey?.trim();
  const canAnalyze = viaSsh ? Boolean(ssh.host && ssh.user && sshSecret) : Boolean(source.host);
  const [analysis, setAnalysis] = useState<TransferAnalysis | null>(null);
  const [plan, setPlan] = useState<TransferPlan | null>(null);
  const [report, setReport] = useState<TransferReport | null>(null);
  const [result, setResult] = useState<InlineActionResultState | null>(null);
  const [working, setWorking] = useState(false);
  const [databases, setDatabases] = useState<TransferDatabases | null>(null);
  const busy = disabled || working;

  useEffect(() => {
    serverTransferApi.defaults()
      .then((result) => setSource((current) => ({ ...current, ...result.source })))
      .catch(() => { /* keep the AMP defaults */ });
  }, []);

  // After an import the analysis is refreshed quietly: the report and its
  // status stay on screen.
  async function analyze(quiet = false) {
    setWorking(true);
    if (!quiet) {
      setReport(null);
      setResult(status("neutral", "Reading both server databases", true));
    }
    try {
      const result = await serverTransferApi.analyze(requestSource(), requestSsh());
      setDatabases(result.databases || null);
      setAnalysis(result);
      setPlan(defaultPlan(result));
      if (!quiet) { setStep(1); setResult(status("success", `Found ${result.summary.players} player(s) and ${result.summary.bases} base(s) on the source server.`)); }
    } catch (error) {
      setAnalysis(null);
      setPlan(null);
      setDatabases(errorDatabases(error));
      setResult(status("danger", transferError(error)));
    } finally {
      setWorking(false);
    }
  }

  async function execute(dryRun: boolean) {
    if (!analysis || !plan) return;
    if (!dryRun) {
      const players = plan.players.filter((p) => p.mode !== "skip").length;
      const ok = await confirmAction("The selected players and bases are written into this server's game database. A database safety backup is created first.", {
        title: "Run Server Transfer Import?",
        confirmLabel: "Import Now",
        danger: true,
        details: [
          { label: "Players", value: String(players) },
          { label: "Bases", value: String(plan.bases.length) },
          { label: "Source", value: `${source.host}:${source.port}/${source.database}` }
        ]
      });
      if (!ok) return;
    }
    setWorking(true);
    setResult(status("neutral", dryRun ? "Running a dry run (nothing is saved)" : "Importing into this server", true));
    try {
      const result = await serverTransferApi.apply(requestSource(), { ...plan, dryRun }, requestSsh(), false);
      setReport(result);
      setStep(dryRun ? 2 : 3);
      setResult(status("success", dryRun ? "Dry run finished. Nothing was saved." : "Server transfer import finished."));
      if (!dryRun) await analyze(true);
    } catch (error) {
      setResult(status("danger", transferError(error)));
    } finally {
      setWorking(false);
    }
  }

  function updatePlayer(fls: string, change: (p: PlayerPlan) => PlayerPlan) {
    setPlan((current) => current && { ...current, players: current.players.map((p) => p.fls === fls ? change(p) : p) });
  }

  function updateBase(totemId: string, change: Partial<BasePlan>) {
    setPlan((current) => current && { ...current, bases: current.bases.map((b) => b.totemId === totemId ? { ...b, ...change } : b) });
  }

  function setBasesOwner(bases: TransferBase[], owner: BasePlan["owner"]) {
    const ids = new Set(bases.map((b) => b.totemId));
    setPlan((current) => current && { ...current, bases: current.bases.map((b) => ids.has(b.totemId) ? { ...b, owner } : b) });
  }

  function toggleBase(base: TransferBase, included: boolean) {
    setPlan((current) => {
      if (!current) return current;
      const rest = current.bases.filter((b) => b.totemId !== base.totemId);
      return { ...current, bases: included ? [...rest, defaultBasePlan(base)] : rest };
    });
  }

  const field = (label: string, input: ReactNode) => <label className="sp-field"><span>{label}</span>{input}</label>;
  const chosenPlayers = plan?.players.filter((player) => player.mode !== "skip").length || 0;
  const sourceName = viaSsh ? ssh.host : source.host;
  const back = (to: number) => <button type="button" className="sp-btn ghost" disabled={busy} onClick={() => { setStep(to); setResult(null); }}>Back</button>;
  const importButton = <button type="button" className="sp-btn danger" disabled={busy || !analysis?.compatibility.compatible} onClick={() => execute(false)}>Run Import</button>;

  return <section className="sp-card sp-transfer server-transfer" data-preview-interactive aria-label="Server Transfer">
    <ol className="sp-transfer-steps">{STEPS.map((title, index) => { const past = index < step || step === 3; return <li key={title} className={past ? "past" : index === step ? "now" : ""} aria-current={index === step ? "step" : undefined}><span>{past ? <CheckDraw /> : index + 1}</span>{title}</li>; })}</ol>
    <div className="sp-stack sp-transfer-body" key={step}>
      {step === 0 && <form className="sp-stack" onSubmit={(event) => { event.preventDefault(); if (canAnalyze && !busy) void analyze(); }}>
        <p className="muted">Copies players and bases from another Dune server, for example CubeCoders AMP. The other server is only read, never changed.</p>
        <div className="sp-form">
          {field("Location", <select value={mode} disabled={busy} onChange={(event) => setMode(event.target.value as ConnectionMode)}><option value="ssh">On Another Server (SSH)</option><option value="direct">On This Host</option></select>)}
          {viaSsh ? <>
            {field("SSH Host", <input value={ssh.host} placeholder="AMP server IP or hostname" disabled={busy} onChange={(e) => setSsh({ ...ssh, host: e.target.value.trim() })} />)}
            {field("SSH User", <input value={ssh.user} disabled={busy} onChange={(e) => setSsh({ ...ssh, user: e.target.value.trim() })} />)}
            {field("SSH Password", <input type="password" autoComplete="off" placeholder="Or use a key below" value={ssh.password || ""} disabled={busy} onChange={(e) => setSsh({ ...ssh, password: e.target.value })} />)}
          </> : <>
            {field("Source Host", <input value={source.host} disabled={busy} onChange={(e) => setSource({ ...source, host: e.target.value })} />)}
            {field("Port", <input type="number" value={source.port} disabled={busy} onChange={(e) => setSource({ ...source, port: Number(e.target.value) })} />)}
          </>}
        </div>
        <details className="sp-more"><summary>{viaSsh ? "Private Key, Port and Database" : "Database Login"}</summary><div className="sp-stack sp-transfer-more"><div className="sp-form">
          {viaSsh && <>
            {field("SSH Port", <input type="number" value={ssh.port} disabled={busy} onChange={(e) => setSsh({ ...ssh, port: Number(e.target.value) })} />)}
            {field("Database Port", <input type="number" value={sshPort} placeholder="Automatic" disabled={busy} onChange={(e) => setSshPort(e.target.value)} />)}
          </>}
          {field("Database", <input value={source.database} disabled={busy} onChange={(e) => setSource({ ...source, database: e.target.value })} />)}
          {field("Database User", <input value={source.user} disabled={busy} onChange={(e) => setSource({ ...source, user: e.target.value })} />)}
          {field("Database Password", <input type="password" autoComplete="off" placeholder="Empty for trust authentication" value={source.password || ""} disabled={busy} onChange={(e) => setSource({ ...source, password: e.target.value })} />)}
          {viaSsh && field("AMP Instance", <input value={ssh.instance || ""} placeholder="Only if there are several" disabled={busy} onChange={(e) => setSsh({ ...ssh, instance: e.target.value.trim() })} />)}
        </div>
          {viaSsh && field("SSH Private Key", <textarea className="sp-mono" rows={5} spellCheck={false} autoComplete="off" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" value={ssh.privateKey || ""} disabled={busy} onChange={(e) => setSsh({ ...ssh, privateKey: e.target.value })} />)}
          {viaSsh && <p className="muted">The Console opens an SSH tunnel for the analysis and the import and closes it afterwards. The password or key is only used for this request and is never stored. A key is used instead of the password when both are filled in.</p>}
        </div></details>
        <div className="sp-flex sp-transfer-end"><button type="submit" className="sp-btn primary" disabled={busy || !canAnalyze}>{working ? <><span className="sp-spinner" aria-hidden="true" />Reading Server…</> : "Analyze Server"}</button></div>
      </form>}
      <p role="status" className="sp-transfer-status"><InlineActionResult result={result} resultKey={STATUS_KEY} format={false} /></p>
      {step < 2 && databases && <DatabaseStatus databases={databases} viaSsh={viaSsh} />}

      {step === 1 && analysis && plan && <>
        <CompatibilityNote analysis={analysis} source={sourceName} />
        {analysis.connection?.mode === "ssh" && <p className="muted">Connected over SSH to {analysis.connection.sshUser}@{analysis.connection.sshHost}{analysis.connection.ampInstance ? <>, AMP instance <code>{analysis.connection.ampInstance}</code></> : null}, database port <code>{analysis.connection.databasePort}</code>.</p>}
        {!analysis.players.length && <p className="muted">The source server has no active characters.</p>}
        {/* Conflicts need decisions, so they stay expanded; new players are one row each. */}
        {analysis.players.filter((player) => player.existing).map((player) => {
          const playerPlan = plan.players.find((p) => p.fls === player.fls)!;
          const ownedBases = analysis.bases.filter((b) => b.owner?.fls === player.fls);
          return <PlayerCard key={player.fls} player={player} playerPlan={playerPlan} ownedBases={ownedBases} plan={plan} busy={busy}
            onChange={(change) => updatePlayer(player.fls, change)} onOwnedBasesOwner={(owner) => setBasesOwner(ownedBases, owner)} />;
        })}
        <NewPlayersTable players={analysis.players.filter((player) => !player.existing)} bases={analysis.bases} plan={plan} busy={busy}
          onModes={(flsIds, mode) => setPlan((current) => current && { ...current, players: current.players.map((p) => flsIds.includes(p.fls) ? { ...p, mode } : p) })} />

        {!analysis.bases.length && <p className="muted">The source server has no placed bases.</p>}
        {analysis.bases.length > 0 && <BasesTable bases={analysis.bases} plan={plan} players={analysis.players} busy={busy}
          onToggle={toggleBase} onChange={updateBase} />}
        <details className="sp-more"><summary>What the Analysis Found</summary><Facts items={[
          ["Players on source", analysis.summary.players],
          ["Already on this server", analysis.summary.existingPlayers],
          ["New players", analysis.summary.newPlayers],
          ["Players transferred before", analysis.summary.previouslyTransferredPlayers ?? 0],
          ["Bases on source", analysis.summary.bases],
          ["Bases with overlap", analysis.summary.overlappingBases],
          ["Bases transferred before", analysis.summary.previouslyTransferredBases ?? 0]
        ]} /></details>
        <div className="sp-flex between">{back(0)}<div className="sp-flex">
          <MenuButton text="More Import Actions" label="More Import Actions" items={[{ label: "Import Without a Dry Run", danger: true, disabled: busy || !analysis.compatibility.compatible, run: () => { void execute(false); } }]} />
          <button type="button" className="sp-btn primary" disabled={busy} onClick={() => execute(true)}>{working ? <><span className="sp-spinner" aria-hidden="true" />Testing the Import…</> : "Start Dry Run"}</button></div></div>
      </>}

      {step >= 2 && report && <>
        <div className="sp-transfer-finish">{!report.warnings.length || step === 3 ? <CheckDraw big /> : null}<h2>{step === 3 ? "The Import Is Finished" : "The Dry Run Worked"}</h2>
          <p className="muted">{step === 3 ? "Restart the maps with new bases so the bases appear there." : <>Nothing was saved. The import would transfer {chosenPlayers} {chosenPlayers === 1 ? "player" : "players"} and {plan?.bases.length || 0} {plan?.bases.length === 1 ? "base" : "bases"}.</>}</p></div>
        <TransferReportCard report={report} />
        {step === 2 ? <div className="sp-flex between">{back(1)}{importButton}</div> : <div className="sp-flex sp-transfer-end"><button type="button" className="sp-btn" disabled={busy} onClick={() => { setStep(0); setReport(null); setResult(null); }}>Start Another Transfer</button></div>}
      </>}
    </div>
  </section>;
}

function targetStatusText(state: TransferDatabaseState) {
  if (state.state === "ok") return "Running and reachable";
  return "Not running. Start Dune Docker under Server Control: the import writes into this database.";
}

function sourceStatusText(state: TransferDatabaseState, viaSsh: boolean) {
  if (state.state === "ok") return "Reachable";
  if (state.state === "ssh_failed") return "The SSH connection to the AMP server failed.";
  if (state.state === "amp_instance") return "No usable AMP Dune instance was found on the SSH host.";
  if (state.state === "unreachable") {
    return viaSsh
      ? "The SSH connection works, but the AMP database does not answer. Check that the AMP instance is running, or enter its database port by hand."
      : SOURCE_UNREACHABLE;
  }
  return "Not reachable.";
}

// One line per database, so it is clear which side is down.
function DatabaseStatus({ databases, viaSsh }: { databases: TransferDatabases; viaSsh: boolean }) {
  const rows: [string, TransferDatabaseState, string][] = [
    ["Dune Docker database (target)", databases.target, targetStatusText(databases.target)],
    ["AMP database (source)", databases.source, sourceStatusText(databases.source, viaSsh)]
  ];
  return <div className="server-transfer-databases">
    {rows.map(([label, state, text]) => <div key={label} className={`server-transfer-db ${state.state === "ok" ? "is-ok" : "is-down"}`}>
      <strong>{label}</strong>
      <StatusPill value={state.state === "ok" ? "Available" : "Not available"} />
      <span>{text}</span>
      {state.state !== "ok" && state.detail && <code className="server-transfer-db-detail" data-no-translate>{state.detail}</code>}
    </div>)}
  </div>;
}

function CompatibilityNote({ analysis, source }: { analysis: TransferAnalysis; source: string }) {
  const { compatibility } = analysis;
  if (compatibility.compatible) {
    return <p className="sp-note ok"><span>Connected to <span data-no-translate>{source}</span>. Both servers run the same game database patch level ({compatibility.target.appliedPatches} patches), so an import is possible.</span></p>;
  }
  return <p className="sp-note bad">The servers run different game database patch levels (source {compatibility.source.appliedPatches}, this server {compatibility.target.appliedPatches}). Update both to the same game build before importing.</p>;
}

type PlayerCardProps = {
  player: TransferPlayer;
  playerPlan: PlayerPlan;
  ownedBases: TransferBase[];
  plan: TransferPlan;
  busy: boolean;
  onChange: (change: (p: PlayerPlan) => PlayerPlan) => void;
  onOwnedBasesOwner: (owner: BasePlan["owner"]) => void;
};

function PlayerCard({ player, playerPlan, ownedBases, plan, busy, onChange, onOwnedBasesOwner }: PlayerCardProps) {
  const existing = player.existing;
  const items = player.items || [];
  const selected = new Set(playerPlan.merge.itemIds);
  const groups = new Map<string, typeof items>();
  for (const item of items) groups.set(item.inventory, [...(groups.get(item.inventory) || []), item]);
  const ownedPlans = plan.bases.filter((b) => ownedBases.some((base) => base.totemId === b.totemId));
  const ownedOwner = ownedPlans.length && ownedPlans.every((b) => b.owner === "unassigned") ? "unassigned" : "player";
  const setMerge = (change: Partial<PlayerPlan["merge"]>) => onChange((p) => ({ ...p, merge: { ...p.merge, ...change } }));
  const setItems = (ids: string[], checked: boolean) => {
    const next = new Set(selected);
    for (const id of ids) { if (checked) next.add(id); else next.delete(id); }
    setMerge({ itemIds: [...next] });
  };

  return <div className="server-transfer-card">
    <div className="server-transfer-card-head">
      <div>
        <strong>{player.characterName || player.fls}</strong> <code>{player.fls}</code>
        {player.online && <> <StatusPill value="Online on source" /></>}
      </div>
      <StatusPill value="Already exists" />
    </div>

    <label className="server-transfer-inline">Action
      <select value={playerPlan.mode} disabled={busy} onChange={(e) => onChange((p) => ({ ...p, mode: e.target.value as PlayerPlan["mode"] }))}>
        <option value="sync" disabled={player.online}>Sync selected data that is missing or older here</option>
        <option value="merge">Give selected data to the existing character</option>
        <option value="skip">Skip this player</option>
      </select>
    </label>
    {player.previousTransfer && <p className="muted">Already transferred from this source server on {when(player.previousTransfer.at)} ({player.previousTransfer.mode || "transfer"}{player.transferredItems ? `, ${player.transferredItems} item(s) recorded` : ""}).</p>}

    {existing && <>
      <p className="sp-note sp-transfer-note">A player with the same FLS ID already exists on this server: <strong>{existing.characterName || existing.pawnId}</strong>{existing.online ? " (online — must log out before the import)" : ""}. The source character is not created again; choose below what is given to the existing character.</p>

      {ownedBases.length > 0 && <fieldset className="server-transfer-question" disabled={busy}>
        <legend>This player owns {ownedBases.length} base(s) on the source server. Who should own them here?</legend>
        <label><input type="radio" name={`owner-${player.fls}`} checked={ownedOwner === "player"} onChange={() => onOwnedBasesOwner("player")} /> Assign to the existing character {existing.characterName}</label>
        <label><input type="radio" name={`owner-${player.fls}`} checked={ownedOwner === "unassigned"} onChange={() => onOwnedBasesOwner("unassigned")} /> Transfer without an owner and assign them manually later</label>
      </fieldset>}

      {playerPlan.mode === "sync" && <SyncPanel player={player} playerPlan={playerPlan} busy={busy} onChange={onChange} />}

      {playerPlan.mode === "merge" && <div className="server-transfer-merge">
        <div className="panel-title"><h5>Transfer Overview</h5></div>
        {player.progression && <div className="server-transfer-options">
          <label><input type="checkbox" checked={playerPlan.merge.progression} disabled={busy} onChange={(e) => setMerge({ progression: e.target.checked })} /> Skills, XP and Intel <span className="muted">(level XP {player.progression.xp}, {player.progression.skillPoints} skill points, {player.progression.skillsLearned} skills, {player.progression.intel} Intel — replaces the current values)</span></label>
          <label><input type="checkbox" checked={playerPlan.merge.specializations} disabled={busy} onChange={(e) => setMerge({ specializations: e.target.checked })} /> Specializations <span className="muted">({player.progression.specializations.length} tracks, {player.progression.keystones} keystones — replaces the current values)</span></label>
          <label><input type="checkbox" checked={playerPlan.merge.buildingSets} disabled={busy} onChange={(e) => setMerge({ buildingSets: e.target.checked })} /> Learned building sets <span className="muted">({player.progression.buildingSets} sets — added to the current ones)</span></label>
        </div>}
        <div className="action-row">
          <button disabled={busy || !items.length} onClick={() => setItems(items.map((i) => i.id), true)}>Select All Items</button>
          <button disabled={busy || !selected.size} onClick={() => setMerge({ itemIds: [] })}>Clear Items</button>
          <span className="muted">{selected.size} of {items.length} items selected</span>
        </div>
        {[...groups].map(([inventory, list]) => <div className="table-wrap server-transfer-items" key={inventory}>
          <table>
            <thead><tr>
              <th><input type="checkbox" aria-label={`Select all ${inventory}`} disabled={busy} checked={list.every((i) => selected.has(i.id))} onChange={(e) => setItems(list.map((i) => i.id), e.target.checked)} /></th>
              <th>{inventory}</th><th>Amount</th><th>Quality</th>
            </tr></thead>
            <tbody>{list.map((item) => <tr key={item.id}>
              <td><input type="checkbox" aria-label={`Transfer ${item.templateId}`} disabled={busy} checked={selected.has(item.id)} onChange={(e) => setItems([item.id], e.target.checked)} /></td>
              <td data-no-translate>{item.templateId}</td><td>{item.stackSize}</td><td>{item.quality}</td>
            </tr>)}</tbody>
          </table>
        </div>)}
      </div>}
    </>}
  </div>;
}

type SyncPanelProps = {
  player: TransferPlayer;
  playerPlan: PlayerPlan;
  busy: boolean;
  onChange: (change: (p: PlayerPlan) => PlayerPlan) => void;
};

// Sync: one row per category with what the analysis found. Nothing newer on
// this server is overwritten, and items or bases transferred before are not
// copied again.
function SyncPanel({ player, playerPlan, busy, onChange }: SyncPanelProps) {
  const chosen = new Set(playerPlan.sync.categories);
  const setCategories = (categories: SyncCategory[]) => onChange((p) => ({ ...p, sync: { categories: SYNC_CATEGORIES.filter((c) => categories.includes(c)) } }));
  const toggle = (category: SyncCategory, checked: boolean) => setCategories(checked ? [...chosen, category] : [...chosen].filter((c) => c !== category));
  const preview = player.sync;
  const progressCategories = SYNC_CATEGORIES.filter((category) => category !== "items");
  return <div className="server-transfer-merge">
    <div className="panel-title"><h5>Sync Overview</h5></div>
    <p className="muted server-transfer-hint">The sync adds missing progress and applies more advanced progress from the source. Intel and currencies follow the character that logged in last{preview ? `: ${preview.sourceNewer ? "the source server" : "this server"}` : ""}.</p>
    <p className="muted server-transfer-hint">Select Items after checking previous imports. Only items recorded by the transfer ledger are skipped.</p>
    <div className="action-row">
      <button disabled={busy || progressCategories.every((category) => chosen.has(category))} onClick={() => setCategories([...chosen, ...progressCategories])}>Select All Progress</button>
      <button disabled={busy || !chosen.size} onClick={() => setCategories([])}>Clear</button>
      {preview && <span className="muted">{preview.changes} change(s) found</span>}
    </div>
    <div className="table-wrap server-transfer-items">
      <table>
        <thead><tr><th className="col-check" /><th>Data</th><th>Compared With This Server</th></tr></thead>
        <tbody>{SYNC_CATEGORIES.map((category) => <tr key={category} className={chosen.has(category) ? "" : "is-skipped"}>
          <td className="col-check"><input type="checkbox" aria-label={`Sync ${SYNC_CATEGORY_LABELS[category]}`} disabled={busy} checked={chosen.has(category)} onChange={(e) => toggle(category, e.target.checked)} /></td>
          <td>{SYNC_CATEGORY_LABELS[category]}</td>
          <td>{countText(preview?.summary[category])}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </div>;
}

function matches(query: string, ...values: (string | null | undefined)[]) {
  const q = query.trim().toLowerCase();
  return !q || values.some((value) => String(value || "").toLowerCase().includes(q));
}

type NewPlayersTableProps = {
  players: TransferPlayer[];
  bases: TransferBase[];
  plan: TransferPlan;
  busy: boolean;
  onModes: (flsIds: string[], mode: PlayerPlan["mode"]) => void;
};

// New players: one compact row each, with search and bulk selection.
function NewPlayersTable({ players, bases, plan, busy, onModes }: NewPlayersTableProps) {
  const [query, setQuery] = useState("");
  if (!players.length) return null;
  const modeOf = (fls: string) => plan.players.find((p) => p.fls === fls)?.mode || "skip";
  const basesOf = (fls: string) => bases.filter((b) => b.owner?.fls === fls).length;
  const visible = players.filter((p) => matches(query, p.characterName, p.fls));
  const importable = (list: TransferPlayer[]) => list.filter((p) => !p.online).map((p) => p.fls);
  const selected = players.filter((p) => modeOf(p.fls) === "create").length;
  return <div className="server-transfer-block">
    <div className="server-transfer-block-head">
      <h5>New players <span className="muted">{selected} of {players.length} selected</span></h5>
      <div className="server-transfer-toolbar">
        <input type="search" placeholder="Search name or FLS ID" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search new players" />
        <button disabled={busy} title="Select all visible players" onClick={() => onModes(importable(visible), "create")}>All</button>
        <button disabled={busy} title="Deselect all visible players" onClick={() => onModes(visible.map((p) => p.fls), "skip")}>None</button>
      </div>
    </div>
    <p className="muted server-transfer-hint">Selected players are created with the game's own character transfer: inventory, progression, research, recipes, journeys, map areas, lore, dialogue, faction, specializations, vehicles and picked-up bases. Mnemonic lessons are added afterwards. Players who are online on the source can be imported after they log out.</p>
    <div className="sp-rows sp-transfer-players">
      <div className="sp-rows-head"><span>Player</span><span>FLS ID</span><span>Bases</span><span>Status</span><span /></div>
      {visible.map((player) => {
        const mode = modeOf(player.fls), name = player.characterName || player.fls;
        return <div className="sp-row" key={player.fls}>
          <div className="sp-cell"><Avatar name={name} /><div><strong data-no-translate>{name}</strong>{player.previousTransfer && <small>transferred before on {when(player.previousTransfer.at)}</small>}</div></div>
          <span className="sp-mono muted hide-s sp-backups-file" data-no-translate>{player.fls}</span><span className="sp-num hide-s">{basesOf(player.fls)}</span>
          <span className="hide-s"><span className={`sp-badge ${player.online ? "warn" : ""}`}>{player.online ? "Online on Source" : mode === "create" ? "New Here" : "Skipped"}</span></span>
          <span className="right"><span className="sr-only" id={`transfer-${player.fls}`}>Import {name}</span><SettingSwitch labelledBy={`transfer-${player.fls}`} disabled={busy || player.online} checked={mode === "create"} onChange={(checked) => onModes([player.fls], checked ? "create" : "skip")} /></span>
        </div>;
      })}
    </div>
    {!visible.length && <p className="muted">No player matches the search.</p>}
  </div>;
}

type BasesTableProps = {
  bases: TransferBase[];
  plan: TransferPlan;
  players: TransferPlayer[];
  busy: boolean;
  onToggle: (base: TransferBase, included: boolean) => void;
  onChange: (totemId: string, change: Partial<BasePlan>) => void;
};

function baseStatus(base: TransferBase) {
  if (base.previousTransfer) return <StatusPill value="Transferred before" />;
  if (!base.exportable) return <StatusPill value="No owner" />;
  if (base.overlaps.length) return base.suggested ? <StatusPill value="Overlap" /> : <StatusPill value="No free spot" />;
  return <StatusPill value="Free" />;
}

// Bases: one compact row each; overlap and placement notes only where needed.
function BasesTable({ bases, plan, players, busy, onToggle, onChange }: BasesTableProps) {
  const [query, setQuery] = useState("");
  const [onlyIssues, setOnlyIssues] = useState(false);
  const planOf = (totemId: string) => plan.bases.find((b) => b.totemId === totemId) || null;
  const hasIssue = (b: TransferBase) => b.overlaps.length > 0 || !b.exportable || !b.targetPartition;
  const visible = bases.filter((b) => matches(query, b.name, b.owner?.name, b.owner?.fls, b.map) && (!onlyIssues || hasIssue(b)));
  const selected = bases.filter((b) => planOf(b.totemId)).length;
  return <div className="server-transfer-block">
    <div className="server-transfer-block-head">
      <h5>Bases <span className="muted">{selected} of {bases.length} selected</span></h5>
      <div className="server-transfer-toolbar">
        <input type="search" placeholder="Search base or owner" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search bases" />
        <label className="server-transfer-toggle"><input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} /> Only with notes</label>
        <button disabled={busy} title="Select all visible bases" onClick={() => visible.filter((b) => b.exportable && !b.previousTransfer && !planOf(b.totemId)).forEach((b) => onToggle(b, true))}>All</button>
        <button disabled={busy} title="Deselect all visible bases" onClick={() => visible.filter((b) => planOf(b.totemId)).forEach((b) => onToggle(b, false))}>None</button>
      </div>
    </div>
    <div className="table-wrap server-transfer-table">
      <table>
        <thead><tr><th className="col-check" /><th>Base</th><th>Owner</th><th>Map</th><th>Building pieces</th><th>Status</th><th>Owner here</th><th>Placement</th></tr></thead>
        <tbody>{visible.map((base) => {
          const basePlan = planOf(base.totemId);
          const ownerAvailable = baseOwnerAvailable(base, plan, players);
          const notes: ReactNode[] = [];
          if (base.overlaps.length) {
            notes.push(base.suggested
              ? <>Overlaps {base.overlaps.map((o) => o.name).join(", ")}: will be moved {metres(base.suggested.moved)} m to {position(base.suggested)}. The height is kept.</>
              : <>Overlaps {base.overlaps.map((o) => o.name).join(", ")} and no free spot was found nearby: import it as a base backup.</>);
          }
          if (!base.exportable) notes.push("No owner on the source server, so the game cannot export it.");
          if (!base.targetPartition) notes.push(<>No map partition for {base.partitionMap || base.map} here: only as a base backup.</>);
          if (basePlan?.owner === "player" && !ownerAvailable) notes.push("The owner is not on this server: select the owner's character too, or choose no owner.");
          if (base.previousTransfer) {
            notes.push(<>Already transferred from this source server on {when(base.previousTransfer.at)}.{basePlan && <> <label className="server-transfer-toggle"><input type="checkbox" checked={Boolean(basePlan.repeat)} disabled={busy}
              onChange={(e) => onChange(base.totemId, { repeat: e.target.checked })} /> Create A Second Copy</label></>}</>);
          }
          return <Fragment key={base.totemId}>
            <tr className={basePlan ? "" : "is-skipped"}>
              <td className="col-check"><input type="checkbox" aria-label={`Import base ${base.name}`} checked={Boolean(basePlan)} disabled={busy || !base.exportable} onChange={(e) => onToggle(base, e.target.checked)} /></td>
              <td data-no-translate>{base.name}</td>
              <td data-no-translate>{base.owner?.name || "—"}</td>
              <td data-no-translate>{base.map}</td>
              <td>{base.pieces}</td>
              <td>{baseStatus(base)}</td>
              <td>{basePlan && <select aria-label={`Owner of ${base.name}`} value={basePlan.owner} disabled={busy} onChange={(e) => onChange(base.totemId, { owner: e.target.value as BasePlan["owner"] })}>
                <option value="player" disabled={!ownerAvailable}>Owner's character</option>
                <option value="unassigned">No owner yet</option>
              </select>}</td>
              <td>{basePlan && <select aria-label={`Placement of ${base.name}`} value={basePlan.placement} disabled={busy} onChange={(e) => onChange(base.totemId, { placement: e.target.value as BasePlan["placement"] })}>
                <option value="world" disabled={!base.targetPartition || !base.suggested}>In the world</option>
                <option value="backup">As base backup</option>
              </select>}</td>
            </tr>
            {notes.length > 0 && <tr className="server-transfer-note-row"><td /><td colSpan={7}>{notes.map((note, i) => <div key={i}>{note}</div>)}</td></tr>}
          </Fragment>;
        })}</tbody>
      </table>
    </div>
    {!visible.length && <p className="muted">No base matches the filter.</p>}
  </div>;
}

function SyncReportText({ entry, prefix = "synced:" }: { entry: TransferReport["players"][number]; prefix?: string }) {
  const summary = entry.sync?.summary || {};
  const changed = SYNC_CATEGORIES.filter((c) => (summary[c]?.added || 0) + (summary[c]?.updated || 0) > 0);
  return <>
    {changed.length
      ? <>{prefix} {changed.map((c) => `${SYNC_CATEGORY_LABELS[c]} (${countText({ ...summary[c]!, kept: 0 })})`).join(", ")}</>
      : "already up to date, nothing was copied"}
    {entry.items?.transferred.length ? `, ${entry.items.transferred.length} item(s) transferred` : ""}
    {entry.sync?.notes.length ? <ul>{entry.sync.notes.map((note, i) => <li key={i}>{note}</li>)}</ul> : null}
  </>;
}

function TransferReportCard({ report }: { report: TransferReport }) {
  return <section className="sp-inset sp-transfer-report">
    <h3>{report.dryRun ? "Dry Run Result" : "Import Result"}</h3>
    {report.backupCreated && <p className="muted">A database safety backup was created before the import.</p>}
    <ul className="server-transfer-report">
      {report.players.map((p) => <li key={p.fls}>
        <strong>{p.characterName || p.fls}</strong>: {p.action === "created" ? <>character created{p.supplement ? <SyncReportText entry={{ ...p, sync: { changes: 0, ...p.supplement } }} prefix=", then added" /> : null}</> : p.action === "synced" ? <SyncReportText entry={p} /> : <>
          {p.items?.transferred.length || 0} item(s) transferred{p.items?.skipped.length ? `, ${p.items.skipped.length} skipped` : ""}
          {p.progression ? ", skills and XP replaced" : ""}
          {p.specializations ? ", specializations replaced" : ""}
          {p.buildingSets && !p.buildingSets.skipped ? ", building sets added" : ""}
        </>}
        {p.items?.skipped.length ? <ul>{p.items.skipped.map((s, i) => <li key={i}><span data-no-translate>{s.templateId || "?"}</span>: {s.reason}</li>)}</ul> : null}
      </li>)}
      {report.bases.map((b) => <li key={b.totemId}>
        <strong data-no-translate>{b.name}</strong>: {b.placement === "world" ? <>placed in the world at {b.position ? position(b.position) : "?"}</> : <>imported as base backup</>}, {b.owner === "player" ? "owned by the player" : "no owner yet"}
        {b.warnings.length ? <ul>{b.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul> : null}
      </li>)}
    </ul>
    {report.warnings.length > 0 && <ul className="server-transfer-report">{report.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
  </section>;
}
